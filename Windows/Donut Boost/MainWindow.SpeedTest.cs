using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Windows;
using System.Windows.Threading;

namespace DonutBoost;

public partial class MainWindow
{
    private CancellationTokenSource? _speedTestCancellation;
    private readonly DispatcherTimer _speedTestResultTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    private bool _showingSpeedTest;
    private double _liveGaugeMbps;
    private double _shownTestMbps;
    private double _targetTestMbps;
    private bool _hasTestReading;

    private async void SpeedTestButton_Click(object sender, RoutedEventArgs e)
    {
        if (_speedTestCancellation is not null)
        {
            RestoreLiveSpeedGauge();
            return;
        }
        if (_runningTransfer || _updateCancellation != null)
        {
            MessageBox.Show(this, "Finish the current Donut transfer before running a speed test.", "Speed test");
            return;
        }
        var adapters = _bondingManager.GetActiveEnabledAdapters();
        if (adapters.Count == 0)
        {
            MessageBox.Show(this, MissingDownloadLinkMessage(), "Speed test");
            return;
        }

        _speedTestResultTimer.Stop();
        using var cancellation = new CancellationTokenSource();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(50));
        ShowPreviewDownloads_Click(sender, e);
        _speedTestCancellation = cancellation;
        _showingSpeedTest = true;
        SpeedTestButton.Content = "Cancel test";
        SpeedGaugeHeading.Text = "D O W N L O A D  T E S T";
        LiveSpeedGaugeDetail.Visibility = Visibility.Collapsed;
        SpeedTestGaugeDetail.Visibility = Visibility.Visible;
        SpeedTestGaugeDetail.Text = "Connecting…";
        _targetWifi = _targetMobile = 0;
        _shownTestMbps = _targetTestMbps = 0;
        _hasTestReading = false;
        CombinedSpeedTextBlock.Text = "—";
        CombinedSpeedUnitTextBlock.Text = "MBPS";

        long received = 0;
        long lastBytes = 0;
        var sampleClock = Stopwatch.StartNew();
        var progressTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        progressTimer.Tick += (_, _) =>
        {
            if (_speedTestCancellation != cancellation) return;
            double seconds = sampleClock.Elapsed.TotalSeconds;
            sampleClock.Restart();
            long bytes = Interlocked.Read(ref received);
            if (bytes == 0) return;
            SpeedTestGaugeDetail.Text = "Measuring…";
            UpdateSpeedTestTarget((bytes - lastBytes) * 8.0 / seconds / 1_000_000);
            lastBytes = bytes;
        };
        progressTimer.Start();

        try
        {
            var clients = adapters.Select(adapter => _bondingManager.GetOrCreateClient(adapter)).ToArray();
            var result = await MeasureConnectionsAsync(clients, deadline.Token, bytes => Interlocked.Add(ref received, bytes));
            if (cancellation.IsCancellationRequested) return;
            UpdateSpeedTestTarget(result.Mbps);
            SpeedTestGaugeDetail.Visibility = result.Connections == clients.Length ? Visibility.Collapsed : Visibility.Visible;
            SpeedTestGaugeDetail.Text = $"{result.Connections} of {clients.Length} connections measured";
            OnLogReceived($"Speed test complete: {result.Mbps:F1} Mbps across {result.Connections} of {clients.Length} selected connection(s).");
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (Exception ex) when (ex is HttpRequestException or IOException or OperationCanceledException)
        {
            if (cancellation.IsCancellationRequested) return;
            _hasTestReading = false;
            _targetWifi = _targetMobile = 0;
            if (!_previewRendering) RenderPreviewGauge(0, 0);
            CombinedSpeedTextBlock.Text = "—";
            CombinedSpeedUnitTextBlock.Text = "MBPS";
            SpeedTestGaugeDetail.Text = "Could not finish test";
            OnLogReceived($"Speed test failed: {ex.Message}");
        }
        finally
        {
            progressTimer.Stop();
            if (_speedTestCancellation == cancellation)
            {
                _speedTestCancellation = null;
                if (!_windowClosed && _showingSpeedTest)
                {
                    SpeedTestButton.Content = "Test again";
                    _speedTestResultTimer.Start();
                }
            }
        }
    }

    private void RestoreLiveSpeedGauge()
    {
        _speedTestResultTimer.Stop();
        if (!_showingSpeedTest) return;
        _speedTestCancellation?.Cancel();
        _speedTestCancellation = null;
        _showingSpeedTest = false;
        SpeedTestButton.Content = "Speed test";
        SpeedTestGaugeDetail.Visibility = Visibility.Collapsed;
        LiveSpeedGaugeDetail.Visibility = Visibility.Visible;
        ShowCurrentLiveGauge();
    }

    private void ShowCurrentLiveGauge()
    {
        if (_showingSpeedTest) return;

        if (_steamGaugeRate is { } steamRate)
        {
            int unitStart = 0;
            while (unitStart < steamRate.Length &&
                   (char.IsDigit(steamRate[unitStart]) || steamRate[unitStart] is '.' or ','))
                unitStart++;
            if (unitStart > 0 && unitStart < steamRate.Length)
            {
                string steamHeading = _steamGaugeLive ? "STEAM DOWNLOAD SPEED" : "STEAM REPORTED SPEED";
                string value = steamRate[..unitStart];
                string unit = steamRate[unitStart..].Trim();
                if (SpeedGaugeHeading.Text != steamHeading) SpeedGaugeHeading.Text = steamHeading;
                if (CombinedSpeedTextBlock.Text != value) CombinedSpeedTextBlock.Text = value;
                if (CombinedSpeedUnitTextBlock.Text != unit) CombinedSpeedUnitTextBlock.Text = unit;
                LiveSpeedGaugeDetail.Visibility = Visibility.Collapsed;
                return;
            }
        }
        const string heading = "TOTAL NETWORK RECEIVE";
        if (SpeedGaugeHeading.Text != heading) SpeedGaugeHeading.Text = heading;
        LiveSpeedGaugeDetail.Visibility = Visibility.Visible;
        SetSpeedGaugeValue(_liveGaugeMbps);
    }

    private void UpdateSpeedTestTarget(double mbps)
    {
        _targetTestMbps = mbps;
        _hasTestReading = true;
        if (!_previewRendering)
        {
            _shownTestMbps = mbps;
            SetSpeedGaugeValue(mbps);
        }
    }

    private void SetSpeedGaugeValue(double mbps)
    {
        string value = mbps >= 1000 ? $"{mbps / 1000:F2}" : $"{mbps:F1}";
        string unit = mbps >= 1000 ? "GBPS" : "MBPS";
        if (CombinedSpeedTextBlock.Text != value) CombinedSpeedTextBlock.Text = value;
        if (CombinedSpeedUnitTextBlock.Text != unit) CombinedSpeedUnitTextBlock.Text = unit;
    }

    internal static async Task<double> MeasureDownloadMbpsAsync(HttpClient client, CancellationToken token,
        Action<int>? onBytesReceived = null) =>
        (await MeasureConnectionsAsync(new[] { client }, token, onBytesReceived).ConfigureAwait(false)).Mbps;

    private sealed record SpeedTestResult(double Mbps, int Connections);

    private static async Task<SpeedTestResult> MeasureConnectionsAsync(IReadOnlyList<HttpClient> clients, CancellationToken token,
        Action<int>? onBytesReceived)
    {
        int streamCount = Math.Max(12, clients.Count);
        const int warmupBudget = 6 * 1024 * 1024;
        const int roundBudget = 96 * 1024 * 1024;
        string run = Guid.NewGuid().ToString("N");
        var warmups = await Task.WhenAll(Enumerable.Range(0, streamCount)
                .Select(index => TryDownloadAsync(index, index, StreamBytes(warmupBudget, index), null)))
            .ConfigureAwait(false);
        var clock = Stopwatch.StartNew();
        var samples = await Task.WhenAll(Enumerable.Range(0, streamCount)
            .Where(index => warmups[index] > 0).Select(MeasureStreamAsync)).ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        var measured = samples.Where(sample => sample.Bytes > 0).ToArray();
        if (measured.Length == 0)
            throw new IOException("No selected connection completed a speed test request.");
        double seconds = Math.Max(0.001, measured.Max(sample => sample.FinishedAt.TotalSeconds));
        return new SpeedTestResult(measured.Sum(sample => (long)sample.Bytes) * 8.0 / seconds / 1_000_000,
            measured.Select(sample => sample.Connection).Distinct().Count());

        int StreamBytes(int budget, int index) => budget / streamCount + (index < budget % streamCount ? 1 : 0);

        async Task<(int Connection, int Bytes, TimeSpan FinishedAt)> MeasureStreamAsync(int index)
        {
            int requestBytes = StreamBytes(roundBudget, index);
            int first = await TryDownloadAsync(index, index + streamCount, requestBytes, onBytesReceived).ConfigureAwait(false);
            var finished = clock.Elapsed;
            if (first == 0) return (index % clients.Count, 0, finished);
            int second = await TryDownloadAsync(index, index + 2 * streamCount, requestBytes, onBytesReceived).ConfigureAwait(false);
            return (index % clients.Count, first + second, second > 0 ? clock.Elapsed : finished);
        }

        async Task<int> TryDownloadAsync(int streamIndex, int requestIndex, int requestedBytes, Action<int>? onRead)
        {
            using var requestDeadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            requestDeadline.CancelAfter(TimeSpan.FromSeconds(12));
            try
            {
                return await DownloadAsync(clients[streamIndex % clients.Count], requestIndex, requestedBytes, onRead,
                    requestDeadline.Token).ConfigureAwait(false);
            }
            catch (Exception ex) when (!token.IsCancellationRequested &&
                ex is HttpRequestException or IOException or OperationCanceledException)
            {
                return 0;
            }
        }

        async Task<int> DownloadAsync(HttpClient client, int index, int requestedBytes, Action<int>? onRead,
            CancellationToken requestToken)
        {
            using var response = await client.GetAsync(
                $"https://speed.cloudflare.com/__down?bytes={requestedBytes}&run={run}&stream={index}",
                HttpCompletionOption.ResponseHeadersRead, requestToken).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            await using var stream = await response.Content.ReadAsStreamAsync(requestToken).ConfigureAwait(false);
            var buffer = new byte[64 * 1024];
            int received = 0;
            while (received < requestedBytes)
            {
                int read = await stream.ReadAsync(buffer.AsMemory(0, Math.Min(buffer.Length, requestedBytes - received)), requestToken)
                    .ConfigureAwait(false);
                if (read == 0) throw new EndOfStreamException("The test server returned less data than requested.");
                received += read;
                onRead?.Invoke(read);
            }
            return received;
        }
    }
}
