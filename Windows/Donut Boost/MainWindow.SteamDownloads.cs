using System.Windows;
using System.Diagnostics;
using System.Windows.Threading;
using DonutBoost.Engine;
using DonutBoost.Models;

namespace DonutBoost;

public partial class MainWindow
{
    private readonly DispatcherTimer _steamDownloadTimer = new() { Interval = TimeSpan.FromSeconds(1) };
    private bool _readingSteam;
    private Task<SteamLiveDownload.Sample?>? _steamLiveRead;
    private string? _steamLiveGame;
    private long _steamLiveTotal;
    private DateTime _steamLiveReadStarted;
    private string[]? _steamOnlineLinks;
    private DateTime _steamLinksChangedAt;
    private string? _steamGaugeRate;
    private bool _steamGaugeLive;
    private (string Game, long Total, string Rate, long Timestamp)? _lastLiveSteamRate;

    private async void SteamDownloadTimer_Tick(object? sender, EventArgs e)
    {
        if (_readingSteam || _windowClosed || _runningTransfer) return;
        _readingSteam = true;
        try
        {
            var download = await Task.Run(SteamDownloads.ReadActiveDownload);
            if (download is not null)
                download = download with { Live = await ReadSteamLiveAsync(download.Name, download.TotalBytes) };
            if (!_windowClosed && !_runningTransfer) UpdateSteamTask(download);
        }
        finally
        {
            _readingSteam = false;
        }
    }

    private async Task<SteamLiveDownload.Sample?> ReadSteamLiveAsync(string gameName, long total)
    {
        if (_steamLiveRead is { IsCompleted: true } &&
            (_steamLiveGame != gameName || _steamLiveTotal != total ||
             DateTime.UtcNow - _steamLiveReadStarted > TimeSpan.FromSeconds(3)))
        {
            _steamLiveRead = null;
        }
        if (_steamLiveRead is null)
        {
            _steamLiveGame = gameName;
            _steamLiveTotal = total;
            _steamLiveReadStarted = DateTime.UtcNow;
            _steamLiveRead = Task.Run(() => SteamLiveDownload.Read(gameName, total));
        }
        if (_steamLiveGame != gameName || _steamLiveTotal != total) return null;
        try
        {
            var sample = await _steamLiveRead.WaitAsync(TimeSpan.FromMilliseconds(400));
            _steamLiveRead = null;
            return sample;
        }
        catch (TimeoutException) { return null; }
    }

    private void UpdateSteamTask(SteamDownloads.Download? download)
    {
        SteamTaskPanel.Visibility = download is null ? Visibility.Collapsed : Visibility.Visible;
        DonutTaskPanel.Visibility = download is null ? Visibility.Visible : Visibility.Collapsed;
        var onlineLinks = _bondingManager.Adapters.Where(adapter => adapter.IsOnline)
            .Select(adapter => $"{adapter.Id}:{adapter.LocalIp}:{adapter.GatewayIp}")
            .OrderBy(link => link, StringComparer.Ordinal).ToArray();
        if (_steamOnlineLinks is not null && !_steamOnlineLinks.SequenceEqual(onlineLinks))
        {
            _steamLinksChangedAt = DateTime.Now;
            _lastLiveSteamRate = null;
        }
        _steamOnlineLinks = onlineLinks;
        if (download is null)
        {
            _lastLiveSteamRate = null;
            SetSteamGaugeRate(null, live: false);
            return;
        }

        SteamGameName.Text = download.Name;
        DateTime now = DateTime.Now;
        var rate = download.RateSampleTime >= _steamLinksChangedAt ? download.RateMbps : null;
        string reportedRate = rate is > 0 ? $"Steam reported {rate:F1} Mbps" : string.Empty;
        bool recentRate = download.RateSampleTime is { } sampled && now >= sampled &&
            now - sampled < TimeSpan.FromSeconds(10);
        if (download.Live?.Rate is { } liveRate)
        {
            _lastLiveSteamRate = (download.Name, download.TotalBytes, liveRate, Stopwatch.GetTimestamp());
            SetSteamGaugeRate(liveRate, live: true);
        }
        else if (_lastLiveSteamRate is { } lastLive && lastLive.Game == download.Name &&
                 lastLive.Total == download.TotalBytes && Stopwatch.GetElapsedTime(lastLive.Timestamp) < TimeSpan.FromSeconds(3))
        {
            SetSteamGaugeRate(lastLive.Rate, live: true);
        }
        else
        {
            _lastLiveSteamRate = null;
            SetSteamGaugeRate(recentRate && rate is >= 0 ? $"{rate:F1} Mbps" : null, live: false);
        }

        if (download.Live is { } live)
        {
            SteamGameSize.Text = live.Size;
            SteamGameProgress.IsIndeterminate = false;
            SteamGameProgress.Value = live.Percent;
            SteamGameRate.Text = live.Rate ?? reportedRate;
            SteamGameEta.Text = live.Eta is { } eta ? $"ETA {eta}" : "ETA —";
            return;
        }
        bool recentProgress = download.BytesDownloaded > 0 &&
            now >= download.ProgressSampleTime && now - download.ProgressSampleTime < TimeSpan.FromSeconds(10);
        string total = DownloadSession.FormatBytes(download.TotalBytes);
        SteamGameSize.Text = recentProgress
            ? $"{DownloadSession.FormatBytes(download.BytesDownloaded)} / {total}"
            : download.BytesDownloaded > 0
                ? $"Last saved: {DownloadSession.FormatBytes(download.BytesDownloaded)} / {total}"
                : $"{total} total · Waiting for Steam progress";
        SteamGameProgress.IsIndeterminate = !recentProgress;
        SteamGameProgress.Value = 100.0 * download.BytesDownloaded / download.TotalBytes;
        SteamGameRate.Text = reportedRate;
        SteamGameEta.Text = recentProgress && recentRate && rate is > 0
            ? $"ETA {DownloadSession.FormatETAFromSeconds((download.TotalBytes - download.BytesDownloaded) * 8.0 / (rate.Value * 1_000_000))}"
            : "ETA —";
    }

    private void SetSteamGaugeRate(string? rate, bool live)
    {
        _steamGaugeRate = rate;
        _steamGaugeLive = live;
        ShowCurrentLiveGauge();
    }
}
