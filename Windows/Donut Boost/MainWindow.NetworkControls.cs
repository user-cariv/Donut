using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using DonutBoost.Models;

namespace DonutBoost;

public partial class MainWindow
{
    private EventWaitHandle? _stopSystemMerge;
    private MemoryMappedViewAccessor? _systemMergeWifiLimit;

    private void UpdateSystemMergeWifiLimit(double mbps) =>
        _systemMergeWifiLimit?.Write(0, (long)Math.Round(mbps * 1000));

    internal async Task StartSystemMergeAsync()
    {
        if (_windowClosed || _stopSystemMerge is not null) return;
        try
        {
            await RunSystemMergeAsync();
        }
        catch (Win32Exception ex) when (ex.NativeErrorCode == 1223)
        {
            if (!_windowClosed)
            {
                _mergeTrayReport = "System Merge needs administrator approval";
                UpdateTrayMergeStatus();
                OnLogReceived("Windows administrator approval for System Merge was declined.");
            }
        }
        catch (Exception ex)
        {
            if (!_windowClosed)
            {
                OnLogReceived($"System merge: {ex.Message}");
                _mergeTrayReport = $"System Merge unavailable\n{ex.Message}";
                UpdateTrayMergeStatus();
            }
        }
    }

    private async Task RunSystemMergeAsync()
    {
        string session = Guid.NewGuid().ToString("N");
        using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, $@"Local\DonutBoostMerge-{session}-Ready");
        using var stop = new EventWaitHandle(false, EventResetMode.ManualReset, $@"Local\DonutBoostMerge-{session}-Stop");
        using var report = MemoryMappedFile.CreateNew($@"Local\DonutBoostMerge-{session}-Report", 4096, MemoryMappedFileAccess.ReadWrite);
        using var view = report.CreateViewAccessor(0, 4096, MemoryMappedFileAccess.Read);
        using var wifiLimit = MemoryMappedFile.CreateNew($@"Local\DonutBoostMerge-{session}-WifiLimit", sizeof(long));
        using var wifiLimitView = wifiLimit.CreateViewAccessor(0, sizeof(long), MemoryMappedFileAccess.Write);
        int lastReport = 0;
        string? latestReport = null;
        string? lastLoggedStatus = null;
        const string protocolRatePrefix = "@protocol-rates ";
        const string destinationFailoverPrefix = "@destination-failovers ";
        const string mergedReceivePrefix = "@merged-receive ";
        string? lastLoggedMergedReceive = null;
        long lastMergedReceiveLog = 0;
        ulong lastDestinationFailovers = 0;
        string? lastLoggedProtocolRate = null;
        long lastProtocolLog = 0;
        void ReadWorkerReport()
        {
            int sequence = view.ReadInt32(0);
            int length = view.ReadInt32(4);
            if (sequence == lastReport || (sequence & 1) != 0 || length is <= 0 or > 4088) return;
            var bytes = new byte[length];
            view.ReadArray(8, bytes, 0, length);
            if (view.ReadInt32(0) != sequence) return;
            lastReport = sequence;
            latestReport = Encoding.UTF8.GetString(bytes);
            var lines = latestReport.Split('\n');
            string? protocolRates = lines.FirstOrDefault(line => line.StartsWith(protocolRatePrefix, StringComparison.Ordinal));
            string? destinationFailovers = lines.FirstOrDefault(line => line.StartsWith(destinationFailoverPrefix, StringComparison.Ordinal));
            string? mergedReceive = lines.FirstOrDefault(line => line.StartsWith(mergedReceivePrefix, StringComparison.Ordinal));
            _mergeTrayReport = string.Join('\n', lines.Where(line =>
                !line.StartsWith(protocolRatePrefix, StringComparison.Ordinal) &&
                !line.StartsWith(mergedReceivePrefix, StringComparison.Ordinal) &&
                !line.StartsWith(destinationFailoverPrefix, StringComparison.Ordinal)));
            UpdateTrayMergeStatus();
            if (mergedReceive is null)
            {
                lastLoggedMergedReceive = null;
            }
            else if (mergedReceive != lastLoggedMergedReceive &&
                     (lastMergedReceiveLog == 0 || Stopwatch.GetElapsedTime(lastMergedReceiveLog) >= TimeSpan.FromSeconds(5)))
            {
                lastLoggedMergedReceive = mergedReceive;
                lastMergedReceiveLog = Stopwatch.GetTimestamp();
                OnLogReceived($"System Merge · {mergedReceive[mergedReceivePrefix.Length..]}");
            }
            if (destinationFailovers is not null &&
                ulong.TryParse(destinationFailovers.AsSpan(destinationFailoverPrefix.Length), out ulong count) &&
                count > lastDestinationFailovers)
            {
                ulong recovered = count - lastDestinationFailovers;
                lastDestinationFailovers = count;
                OnLogReceived($"System Merge rerouted {recovered} TCP connection(s) after the destination failed on another link. That link is temporarily deprioritized for the affected destination.");
            }
            string status = latestReport.Split('\n', 2)[0].Split(" · ", 2)[0];
            if (status != lastLoggedStatus)
            {
                lastLoggedStatus = status;
                OnLogReceived($"System Merge: {status}");
            }
            if (protocolRates is null)
            {
                lastLoggedProtocolRate = null;
            }
            else if (protocolRates != lastLoggedProtocolRate &&
                     (lastLoggedProtocolRate is null || Stopwatch.GetElapsedTime(lastProtocolLog) >= TimeSpan.FromSeconds(5)))
            {
                lastLoggedProtocolRate = protocolRates;
                lastProtocolLog = Stopwatch.GetTimestamp();
                OnLogReceived($"System Merge traffic · {protocolRates[protocolRatePrefix.Length..]}");
            }
        }

        var reportTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        reportTimer.Tick += (_, _) => ReadWorkerReport();
        _stopSystemMerge = stop;
        _mergeTrayReport = null;
        _systemMergeWifiLimit = wifiLimitView;
        UpdateTrayMergeStatus();
        try
        {
            UpdateSystemMergeWifiLimit(_downloader.Throttler.CurrentLimitMbps);
            string engineFolder = Path.Combine(AppContext.BaseDirectory, "system-merge");
            var appVersion = typeof(MainWindow).Assembly.GetName().Version;
            if (appVersion is { Revision: > 0 })
                engineFolder = Path.Combine(engineFolder, appVersion.ToString());

            string engine = Path.Combine(engineFolder, "DonutBoost.SystemMerge.exe");
            if (!File.Exists(engine) || !File.Exists(Path.Combine(engineFolder, "wintun.dll")))
                throw new InvalidOperationException("The System merge engine is missing. Install Donut Boost using the Windows installer.");

            var launch = new ProcessStartInfo(engine)
            {
                UseShellExecute = true,
                Verb = "runas",
                WorkingDirectory = engineFolder,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            launch.ArgumentList.Add(Environment.ProcessId.ToString(CultureInfo.InvariantCulture));
            launch.ArgumentList.Add(session);
            launch.ArgumentList.Add(Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(_systemMergeCaps)));
            using var worker = Process.Start(launch) ?? throw new InvalidOperationException("The System merge engine could not start.");
            reportTimer.Start();
            Task exited = worker.WaitForExitAsync();
            Task<bool> startup = Task.Run(() => WaitHandle.WaitAny(new[] { ready, stop }, TimeSpan.FromSeconds(45)) == 0);
            await Task.WhenAny(exited, startup);
            if (exited.IsCompleted) stop.Set();
            bool started = await startup;
            if (started && !worker.HasExited && !_windowClosed)
            {
                await exited;
            }
            else
            {
                stop.Set();
                await exited;
                ReadWorkerReport();
                if (!_windowClosed)
                    throw new InvalidOperationException(latestReport ?? "System merge could not start. Check your network adapters and reopen Donut Boost.");
            }
            ReadWorkerReport();
            if (!_windowClosed)
                throw new InvalidOperationException(worker.ExitCode != 0 && latestReport is not null
                    ? latestReport : "System Merge stopped unexpectedly.");
        }
        finally
        {
            reportTimer.Stop();
            stop.Set();
            _stopSystemMerge = null;
            _systemMergeWifiLimit = null;
            _mergeTrayReport = null;
            UpdateTrayMergeStatus();
        }
    }

    private void EditAdapterDataLimits_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { DataContext: NetworkAdapterInfo adapter } || adapter.IsWifi || adapter.IsMobilePhone)
            return;

        var panel = new StackPanel { Margin = new Thickness(20) };
        var dialog = new Window
        {
            Owner = this, Title = $"{adapter.Name} data limits", Width = 360,
            SizeToContent = SizeToContent.Height, ResizeMode = ResizeMode.NoResize,
            WindowStartupLocation = WindowStartupLocation.CenterOwner, ShowInTaskbar = false,
            Background = Background, Foreground = Foreground, Content = panel
        };
        TextBox AddField(string label, string value)
        {
            var input = new TextBox { Text = value, Padding = new Thickness(6), Margin = new Thickness(0, 0, 0, 10) };
            panel.Children.Add(new Label { Content = label, Target = input, Foreground = dialog.Foreground });
            panel.Children.Add(input);
            return input;
        }

        panel.Children.Add(new TextBlock
        {
            Text = "Data budgets apply to Donut downloads. Daily budgets reset at local midnight. The speed cap applies when System merge next starts. Enter 0 for unlimited.",
            TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8)
        });
        var transfer = AddField("Data per transfer (MB)", adapter.DownloadDataLimitMb.ToString());
        var daily = AddField("Data per day (MB)", adapter.DailyDownloadLimitMb.ToString());
        var mergeCap = AddField("System merge speed cap (Mbps)", _systemMergeCaps.GetValueOrDefault(adapter.Name).ToString(CultureInfo.CurrentCulture));
        var save = new Button { Content = "Save limits", IsDefault = true, Style = (Style)FindResource("SecondaryButtonStyle") };
        panel.Children.Add(save);
        save.Click += (_, _) =>
        {
            if (!ReadBudget(transfer, out long transferMb) || !ReadBudget(daily, out long dailyMb)) return;
            if (!double.TryParse(mergeCap.Text.Trim(), NumberStyles.AllowDecimalPoint, CultureInfo.CurrentCulture, out double cap) ||
                !IsValidNetworkSpeedLimit(cap))
            {
                MessageBox.Show(dialog, "Enter 0 for unlimited or a speed from 0.1 to 100,000 Mbps.", dialog.Title);
                mergeCap.Focus();
                return;
            }
            adapter.SetDownloadDataLimitMb(transferMb);
            adapter.SetDailyDownloadLimitMb(dailyMb);
            if (transferMb == 0) _savedAdapterDataLimits.Remove(adapter.Id);
            else _savedAdapterDataLimits[adapter.Id] = transferMb;
            if (dailyMb == 0) _dailyAdapterLimits.Remove(adapter.Id);
            else _dailyAdapterLimits[adapter.Id] = dailyMb;
            if (cap == 0) _systemMergeCaps.Remove(adapter.Name);
            else _systemMergeCaps[adapter.Name] = cap;
            SaveSpeedLimits();
            dialog.DialogResult = true;
        };
        dialog.Loaded += (_, _) => transfer.Focus();
        dialog.ShowDialog();

        bool ReadBudget(TextBox input, out long limit)
        {
            if (long.TryParse(input.Text.Trim(), NumberStyles.None, CultureInfo.CurrentCulture, out limit) &&
                limit is >= 0 and <= 10_000_000) return true;
            MessageBox.Show(dialog, "Enter a whole number from 0 to 10,000,000 MB.", dialog.Title);
            input.Focus();
            return false;
        }
    }
}
