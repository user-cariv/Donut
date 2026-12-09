using System;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Navigation;
using System.Windows.Threading;
using Microsoft.Win32;
using DonutBlocker.Services;

namespace DonutBlocker;

public partial class MainWindow : Window
{
    private readonly ProtectionController _pc;
    private readonly ObservableCollection<string> _recent = new();
    private readonly DispatcherTimer _uiTimer = new() { Interval = TimeSpan.FromMilliseconds(700) };
    private readonly DispatcherTimer _updateTimer = new() { Interval = TimeSpan.FromMinutes(1) };
    private UpdateInfo? _update;
    private bool _checkingForUpdates;

    public bool AllowClose { get; set; }

    private readonly Donut.Analytics.WindowsUsage _usageAnalytics;
    private readonly Donut.Analytics.DonutAccountSession _account;

    private void UsageAnalytics_Click(object sender, System.Windows.RoutedEventArgs e) => _usageAnalytics.Configure(this);

    private void Account_Click(object sender, RoutedEventArgs e) => _account.ShowDialog(this, darkTheme: true);

    private void RefreshAccountUi()
    {
        if (_account.IsSignedIn)
        {
            SidebarAccountBtn.Content = _account.ShortLabel;
            BtnSettingsAccount.Content = "Manage account";
            AccountSettingsStatus.Text = $"Signed in as {_account.DisplayName} ({_account.Email})";
        }
        else
        {
            SidebarAccountBtn.Content = "Sign in";
            BtnSettingsAccount.Content = "Sign in";
            AccountSettingsStatus.Text = "Sign in or create an account to sync across Donut Studio apps.";
        }
    }

    public MainWindow(ProtectionController pc)
    {
        InitializeComponent();
        _usageAnalytics = new Donut.Analytics.WindowsUsage(this, "ad-blocker", AppPaths.Root);
        _account = new Donut.Analytics.DonutAccountSession(this, "ad-blocker", UpdateService.Current.ToString(3));
        _account.AccountChanged += RefreshAccountUi;
        _pc = pc;

        RecentList.ItemsSource = _recent;
        VersionText.Text = "Version " + UpdateService.Current.ToString(3);
        VersionLine.Text = "v" + UpdateService.Current.ToString(3);
        RefreshAccountUi();

        LoadSettingsIntoUi();
        WireSettingEvents();

        _pc.StateChanged += () => Dispatcher.BeginInvoke(new Action(RefreshState));
        RefreshState();

        _uiTimer.Tick += (_, _) => RefreshLive();
        _uiTimer.Start();
        RefreshLive();

        // Check shortly after startup and frequently while the app remains open.
        _updateTimer.Tick += async (_, _) => await CheckForUpdatesAsync(false);
        _updateTimer.Start();
        _ = Task.Delay(TimeSpan.FromSeconds(3)).ContinueWith(
            _ => Dispatcher.BeginInvoke(new Action(async () => await CheckForUpdatesAsync(false))));
    }

    // ---------- Loading and wiring ----------

    private void LoadSettingsIntoUi()
    {
        var s = _pc.S;
        SwStevenBlack.IsChecked = s.UseStevenBlack;
        SwAdGuard.IsChecked = s.UseAdGuard;
        SwStartup.IsChecked = s.StartWithWindows;
        SwMinimized.IsChecked = s.StartMinimized;
        AllowBox.Text = string.Join(Environment.NewLine, s.Allowed);
        CustomBox.Text = string.Join(Environment.NewLine, s.Custom);
        UpSystem.IsChecked = s.Upstream == "System";
        UpCloud.IsChecked = s.Upstream == "Cloudflare";
        UpGoogle.IsChecked = s.Upstream == "Google";
        UpQuad9.IsChecked = s.Upstream == "Quad9";
        if (!(UpSystem.IsChecked == true || UpCloud.IsChecked == true || UpGoogle.IsChecked == true || UpQuad9.IsChecked == true))
            UpSystem.IsChecked = true;
    }

    private void WireSettingEvents()
    {
        SwStevenBlack.Click += async (_, _) =>
        {
            _pc.S.UseStevenBlack = SwStevenBlack.IsChecked == true;
            _pc.S.Save();
            ListsMsg.Text = "Loading list…";
            await _pc.EnsureListsAsync();
            ListsMsg.Text = "";
        };
        SwAdGuard.Click += async (_, _) =>
        {
            _pc.S.UseAdGuard = SwAdGuard.IsChecked == true;
            _pc.S.Save();
            ListsMsg.Text = "Loading list…";
            await _pc.EnsureListsAsync();
            ListsMsg.Text = "";
        };
        SwStartup.Click += async (_, _) =>
        {
            bool on = SwStartup.IsChecked == true;
            bool ok = await Task.Run(() => StartupTask.Set(on));
            if (!ok)
            {
                SwStartup.IsChecked = false;
                MessageBox.Show(this,
                    "Start with Windows only works for the installed copy (in Program Files).\nInstall Donut Blocker with the installer and try again.",
                    "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            _pc.S.StartWithWindows = on;
            _pc.S.Save();
        };
        SwMinimized.Click += (_, _) =>
        {
            _pc.S.StartMinimized = SwMinimized.IsChecked == true;
            _pc.S.Save();
        };

        UpSystem.Checked += (_, _) => SetUpstream("System");
        UpCloud.Checked += (_, _) => SetUpstream("Cloudflare");
        UpGoogle.Checked += (_, _) => SetUpstream("Google");
        UpQuad9.Checked += (_, _) => SetUpstream("Quad9");
    }

    private void SetUpstream(string name)
    {
        if (_pc.S.Upstream == name) return;
        _pc.S.Upstream = name;
        _pc.S.Save();
        _pc.RefreshUpstream();
    }

    private void BtnOpenExtensionFolder_Click(object sender, RoutedEventArgs e)
    {
        var appDirectory = Path.GetFullPath(AppContext.BaseDirectory);
        var extensionManifest = Path.Combine(appDirectory, "Extension", "browser-extension", "manifest.json");
        if (!File.Exists(extensionManifest))
        {
            MessageBox.Show(this,
                "The browser extension files are missing. Repair or reinstall Donut Blocker to restore them.",
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = appDirectory,
                UseShellExecute = true
            });
        }
        catch (Win32Exception ex)
        {
            MessageBox.Show(this, "Couldn't open the browser extension folder: " + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch (InvalidOperationException ex)
        {
            MessageBox.Show(this, "Couldn't open the browser extension folder: " + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private void BtnOpenChromeExtensions_Click(object sender, RoutedEventArgs e)
    {
        OpenBrowserExtensionFolder();
    }

    private void BrowserExtensionsLink_RequestNavigate(object sender, RequestNavigateEventArgs e)
    {
        e.Handled = true;
        if (e.Uri.Scheme.Equals("chrome", StringComparison.OrdinalIgnoreCase))
            OpenBrowserExtensionFolder();
        else
            OpenBrowserExtensions(e.Uri.Scheme);
    }

    private void OpenBrowserExtensionFolder()
    {
        var extensionFolder = Path.Combine(AppContext.BaseDirectory, "Extension");
        var chromeLink = Path.Combine(extensionFolder, "Open Chrome Extensions.lnk");
        var extensionManifest = Path.Combine(extensionFolder, "browser-extension", "manifest.json");
        if (!Directory.Exists(extensionFolder) || !File.Exists(chromeLink) || !File.Exists(extensionManifest))
        {
            MessageBox.Show(this, "The browser extension files are missing. Repair or reinstall Donut Blocker to restore them.",
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo { FileName = extensionFolder, UseShellExecute = true });
        }
        catch (Win32Exception ex)
        {
            MessageBox.Show(this, "Couldn't open the Extension folder: " + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch (InvalidOperationException ex)
        {
            MessageBox.Show(this, "Couldn't open the Extension folder: " + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SecurityException)
        {
            MessageBox.Show(this, "Couldn't open the Extension folder: " + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private void OpenBrowserExtensions(string browser)
    {
        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var (browserName, executableName, extensionsUrl, candidates) = browser.ToLowerInvariant() switch
        {
            "edge" => ("Microsoft Edge", "msedge.exe", "edge://extensions/", new[]
            {
                Path.Combine(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(localAppData, "Microsoft", "Edge", "Application", "msedge.exe")
            }),
            "brave" => ("Brave", "brave.exe", "brave://extensions/", new[]
            {
                Path.Combine(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.Combine(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.Combine(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
            }),
            _ => throw new ArgumentOutOfRangeException(nameof(browser), browser, "Unsupported browser.")
        };

        try
        {
            var browserPath = FindBrowserExecutable(executableName, candidates);
            if (browserPath == null)
            {
                MessageBox.Show(this, $"Couldn't find {browserName}. Open {extensionsUrl} manually.",
                    "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            var browserDirectory = Path.GetDirectoryName(browserPath);
            if (browserDirectory == null)
                throw new InvalidOperationException($"{browserName}'s installation folder could not be determined.");

            var startInfo = new ProcessStartInfo
            {
                FileName = browserPath,
                WorkingDirectory = browserDirectory,
                UseShellExecute = false
            };
            startInfo.ArgumentList.Add("--no-first-run");
            startInfo.ArgumentList.Add("--no-default-browser-check");
            startInfo.ArgumentList.Add("--new-window");
            startInfo.ArgumentList.Add(extensionsUrl);
            Process.Start(startInfo);
        }
        catch (Win32Exception ex)
        {
            MessageBox.Show(this, $"Couldn't open {browserName}. Open {extensionsUrl} manually.\n\n" + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch (InvalidOperationException ex)
        {
            MessageBox.Show(this, $"Couldn't open {browserName}. Open {extensionsUrl} manually.\n\n" + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SecurityException)
        {
            MessageBox.Show(this, $"Couldn't open {browserName}. Open {extensionsUrl} manually.\n\n" + ex.Message,
                "Donut Blocker", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static string? FindBrowserExecutable(string executableName, string[] candidates)
    {
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        {
            foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            {
                using var root = RegistryKey.OpenBaseKey(hive, view);
                using var appPath = root.OpenSubKey($@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{executableName}");
                var registeredPath = appPath?.GetValue(null) as string;
                if (!string.IsNullOrWhiteSpace(registeredPath))
                {
                    var path = Environment.ExpandEnvironmentVariables(registeredPath.Trim().Trim('"'));
                    if (File.Exists(path)) return path;
                }
            }
        }

        return candidates.FirstOrDefault(File.Exists);
    }

    // ---------- Live state ----------

    private void RefreshState()
    {
        PowerButton.IsChecked = _pc.IsOn;
        if (_pc.Busy)
        {
            StatusTitle.Text = "Working…";
            StatusSub.Text = "";
        }
        else if (_pc.IsOn)
        {
            StatusTitle.Text = "Protected";
            StatusSub.Text = "Ads and trackers are blocked in every app on this PC.";
        }
        else
        {
            StatusTitle.Text = "Protection off";
            StatusSub.Text = _pc.LastError ?? "Turn on to block ads and trackers in every app on this PC.";
        }
    }

    private void RefreshLive()
    {
        var (today, total, queries) = _pc.Stats.Snapshot();
        StatToday.Text = today.ToString("N0");
        StatTotal.Text = total.ToString("N0");
        StatQueries.Text = queries.ToString("N0");
        StatDomains.Text = _pc.Engine.Count.ToString("N0");
        ListsCount.Text = _pc.Engine.Count.ToString("N0");
        ListsUpdated.Text = _pc.S.ListsUpdated.Year < 2000 ? "Never" : _pc.S.ListsUpdated.ToString("g");

        if (!IsVisible) return;
        var fresh = _pc.DrainRecent();
        foreach (var name in fresh)
            _recent.Insert(0, name);
        while (_recent.Count > 30) _recent.RemoveAt(_recent.Count - 1);
        RecentEmpty.Visibility = _recent.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    // ---------- Window chrome ----------

    private void Window_Closing(object? sender, CancelEventArgs e)
    {
        if (AllowClose) return;
        e.Cancel = true;      // closing the window keeps protection running in the tray
        Hide();
    }

    private void TitleBar_MouseDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState != MouseButtonState.Pressed) return;
        try { DragMove(); } catch { }
    }

    private void BtnMin_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void BtnClose_Click(object sender, RoutedEventArgs e) => Hide();

    private void Nav_Checked(object sender, RoutedEventArgs e)
    {
        if (PageHome == null || PageLists == null || PageSettings == null) return;
        var tag = (sender as FrameworkElement)?.Tag as string;
        PageHome.Visibility = tag == "Home" ? Visibility.Visible : Visibility.Collapsed;
        PageLists.Visibility = tag == "Lists" ? Visibility.Visible : Visibility.Collapsed;
        PageSettings.Visibility = tag == "Settings" ? Visibility.Visible : Visibility.Collapsed;
    }

    // ---------- Buttons ----------

    private async void Power_Click(object sender, RoutedEventArgs e)
    {
        PowerButton.IsChecked = _pc.IsOn;      // the button flips itself; show the real state until we know
        if (_pc.Busy) return;
        if (_pc.IsOn) await _pc.StopAsync(true);
        else await _pc.StartAsync();
    }

    private async void BtnUpdateLists_Click(object sender, RoutedEventArgs e)
    {
        BtnUpdateLists.IsEnabled = false;
        ListsMsg.Text = "Downloading…";
        ListsMsg.Text = await _pc.UpdateListsAsync();
        BtnUpdateLists.IsEnabled = true;
    }

    private async void BtnSaveRules_Click(object sender, RoutedEventArgs e)
    {
        string[] Lines(string text) => text.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(l => l.Trim()).Where(l => l.Length > 0).ToArray();

        _pc.S.Allowed = Lines(AllowBox.Text).ToList();
        _pc.S.Custom = Lines(CustomBox.Text).ToList();
        _pc.S.Save();
        await _pc.ReloadEngineAsync();
        RulesMsg.Text = "Saved.";
        await Task.Delay(2000);
        RulesMsg.Text = "";
    }

    private async void BtnFixDns_Click(object sender, RoutedEventArgs e)
    {
        BtnFixDns.IsEnabled = false;
        FixMsg.Text = "Restoring…";
        await _pc.RestoreAsync();
        FixMsg.Text = "Done. Your original DNS settings are back and protection is off.";
        BtnFixDns.IsEnabled = true;
    }

    // ---------- Updates ----------

    private async void BtnCheckUpdate_Click(object sender, RoutedEventArgs e)
    {
        BtnCheckUpdate.IsEnabled = false;
        UpdateMsg.Text = "Checking…";
        await CheckForUpdatesAsync(true);
        BtnCheckUpdate.IsEnabled = true;
    }

    private async Task CheckForUpdatesAsync(bool manual)
    {
        if (_checkingForUpdates)
        {
            if (manual) UpdateMsg.Text = "An update check is already in progress.";
            return;
        }

        _checkingForUpdates = true;
        try
        {
            if (!UpdateService.IsConfigured)
            {
                if (manual) UpdateMsg.Text = "Install Donut AdBlocker to receive automatic update checks.";
                return;
            }

            var info = await UpdateService.CheckAsync();
            if (info == null)
            {
                if (manual) UpdateMsg.Text = "You're up to date.";
                return;
            }

            _update = info;
            UpdateTitle.Text = "Update available · v" + info.Version.ToString();
            UpdateNotes.Text = string.IsNullOrWhiteSpace(info.Notes) ? "A new version of Donut Blocker is ready." : info.Notes;
            UpdateBanner.Visibility = Visibility.Visible;
            if (!manual && !string.Equals(_pc.S.LastNotifiedUpdateVersion, info.Version.ToString(), StringComparison.OrdinalIgnoreCase))
            {
                _pc.S.LastNotifiedUpdateVersion = info.Version.ToString();
                try
                {
                    _pc.S.Save(required: true);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SecurityException or System.Text.Json.JsonException)
                {
                    UpdateMsg.Text = $"Update notification history could not be saved: {ex.Message}";
                }

                if (Application.Current is App app)
                    app.NotifyUpdateAvailable(info.Version);
            }

            if (manual) UpdateMsg.Text = "Version " + info.Version.ToString() + " is available.";
        }
        finally
        {
            _checkingForUpdates = false;
        }
    }

    private async void BtnUpdateNow_Click(object sender, RoutedEventArgs e)
    {
        if (_update == null) return;
        BtnUpdateNow.IsEnabled = false;
        UpdateProgress.Visibility = Visibility.Visible;
        UpdateProgress.Value = 0;

        var progress = new Progress<double>(p => UpdateProgress.Value = p * 100);
        var path = await UpdateService.DownloadAsync(_update, progress);
        if (path == null)
        {
            UpdateNotes.Text = "Download failed. Check your connection and try again.";
            UpdateProgress.Visibility = Visibility.Collapsed;
            BtnUpdateNow.IsEnabled = true;
            return;
        }

        UpdateNotes.Text = "Installing… Donut Blocker will restart.";
        try
        {
            UpdateService.RunInstaller(path);
        }
        catch
        {
            UpdateNotes.Text = "Couldn't start the installer. Run it from your Temp folder: " + path;
            BtnUpdateNow.IsEnabled = true;
            return;
        }
        ((App)Application.Current).ExitApp();   // puts DNS back; the installer restarts the app afterwards
    }
}
