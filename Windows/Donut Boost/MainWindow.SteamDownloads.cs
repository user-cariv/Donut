using System.Windows;
using System.Windows.Threading;
using DonutBoost.Engine;
using DonutBoost.Models;

namespace DonutBoost;

public partial class MainWindow
{
    private readonly DispatcherTimer _steamDownloadTimer = new() { Interval = TimeSpan.FromSeconds(1) };
    private bool _readingSteam;
    private bool _steamGaugeActive;
    private double? _steamGaugeMbps;
    private bool _steamRateReported;
    private SteamDownloads.Download? _lastSteamDownload;
    private long _lastSteamSampleTicks;
    private string[]? _steamOnlineLinks;
    private DateTime _steamLinksChangedAt;

    private async void SteamDownloadTimer_Tick(object? sender, EventArgs e)
    {
        if (_readingSteam || _windowClosed || _runningTransfer) return;
        _readingSteam = true;
        try
        {
            var download = await Task.Run(SteamDownloads.ReadActiveDownload);
            if (!_windowClosed && !_runningTransfer) UpdateSteamTask(download);
        }
        finally
        {
            _readingSteam = false;
        }
    }

    private void UpdateSteamTask(SteamDownloads.Download? download)
    {
        SteamTaskPanel.Visibility = download is null ? Visibility.Collapsed : Visibility.Visible;
        DonutTaskPanel.Visibility = download is null ? Visibility.Visible : Visibility.Collapsed;
        var onlineLinks = _bondingManager.Adapters.Where(adapter => adapter.IsOnline)
            .Select(adapter => $"{adapter.Id}:{adapter.LocalIp}:{adapter.GatewayIp}")
            .OrderBy(link => link, StringComparer.Ordinal).ToArray();
        if (_steamOnlineLinks is not null && !_steamOnlineLinks.SequenceEqual(onlineLinks))
            _steamLinksChangedAt = DateTime.Now;
        _steamOnlineLinks = onlineLinks;
        _steamGaugeActive = download is not null;
        _steamGaugeMbps = null;
        if (download is null)
        {
            _lastSteamDownload = null;
            ShowCurrentLiveGauge();
            return;
        }

        SteamGameName.Text = download.Name;
        SteamGameSize.Text = $"{DownloadSession.FormatBytes(download.BytesDownloaded)} / {DownloadSession.FormatBytes(download.TotalBytes)}";
        SteamGameProgress.Value = 100.0 * download.BytesDownloaded / download.TotalBytes;
        long now = System.Diagnostics.Stopwatch.GetTimestamp();
        var rate = download.RateSampleTime >= _steamLinksChangedAt ? download.RateMbps : null;
        _steamRateReported = rate.HasValue;
        double seconds = System.Diagnostics.Stopwatch.GetElapsedTime(_lastSteamSampleTicks, now).TotalSeconds;
        if (rate is null && seconds is > 0.5 and < 3 && _lastSteamDownload is { } previous &&
            previous.AppId == download.AppId && previous.TotalBytes == download.TotalBytes &&
            download.BytesDownloaded > previous.BytesDownloaded)
            rate = (download.BytesDownloaded - previous.BytesDownloaded) * 8.0 / (seconds * 1_000_000);
        _lastSteamDownload = download;
        _lastSteamSampleTicks = now;
        _steamGaugeMbps = rate;
        ShowCurrentLiveGauge();
        SteamGameRate.Text = rate is { } mbps ? $"{mbps:F1} Mbps ({(_steamRateReported ? "Steam" : "estimate")})" : string.Empty;
        SteamGameEta.Text = rate is > 0
            ? $"ETA {DownloadSession.FormatETAFromSeconds((download.TotalBytes - download.BytesDownloaded) * 8.0 / (rate.Value * 1_000_000))}"
            : "ETA —";
    }
}
