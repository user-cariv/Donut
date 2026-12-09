using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Microsoft.Win32;
using Windows.Media.Control;
using Application = System.Windows.Application;
using Color = System.Windows.Media.Color;
using ContextMenu = System.Windows.Controls.ContextMenu;
using MenuItem = System.Windows.Controls.MenuItem;
using MouseEventArgs = System.Windows.Input.MouseEventArgs;
using Rectangle = System.Windows.Shapes.Rectangle;

namespace WinIsland;

/// <summary>Damped spring - gives the slight overshoot + settle of iOS animations.</summary>
internal sealed class Spring
{
    public double Value, Target, Velocity;
    public double Stiffness = 260, Damping = 22;
    public Spring(double v) { Value = Target = v; }

    public void Step(double dt)
    {
        double accel = -Stiffness * (Value - Target) - Damping * Velocity;
        Velocity += accel * dt;
        Value += Velocity * dt;
    }

    public bool Settled => Math.Abs(Value - Target) < 0.01 && Math.Abs(Velocity) < 0.05;
}

public partial class MainWindow : Window
{
    // The numeric value of each mode is also its index in _layers / _o
    private enum Mode { Compact = 0, Media = 1, Notif = 2, Hud = 3 }

    private static (double w, double h, double r) Dims(Mode m) => m switch
    {
        Mode.Compact => (160, 30, 15),
        Mode.Media => (400, 146, 32),
        Mode.Notif => (400, 80, 30),
        _ => (330, 56, 28), // Hud
    };

    private Mode _mode = Mode.Compact;
    private readonly Spring _w = new(160), _h = new(30), _r = new(15);
    private bool _springActive, _renderOn, _menuOpen, _callActive, _seeking, _isTucked, _tuckPending;
    private bool _paused;
    private (int Left, int Top, int Right, int Bottom, int Diameter)? _overlayRegion;
    private DateTime _last = DateTime.UtcNow;

    private UIElement[] _layers = Array.Empty<UIElement>();
    private readonly double[] _o = { 1, 0, 0, 0 }; // layer opacities

    private readonly DispatcherTimer _expandDelay = new() { Interval = TimeSpan.FromMilliseconds(110) };
    private readonly DispatcherTimer _collapseDelay = new() { Interval = TimeSpan.FromMilliseconds(220) };
    private readonly DispatcherTimer _noteTimer = new();
    private readonly DispatcherTimer _hudTimer = new() { Interval = TimeSpan.FromMilliseconds(1600) };
    private readonly DispatcherTimer _idleTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    private readonly DispatcherTimer _progressTimer = new() { Interval = TimeSpan.FromMilliseconds(250) };
    private readonly DispatcherTimer _barTimer = new() { Interval = TimeSpan.FromMilliseconds(40) };
    private readonly DispatcherTimer _pickTimer = new() { Interval = TimeSpan.FromMilliseconds(1500) };
    private readonly DispatcherTimer _watchTimer = new() { Interval = TimeSpan.FromSeconds(2) };
    private readonly DispatcherTimer _powerTimer = new() { Interval = TimeSpan.FromSeconds(4) };
    private readonly DispatcherTimer _calTimer = new() { Interval = TimeSpan.FromMinutes(2) };
    private readonly DispatcherTimer _calTick = new() { Interval = TimeSpan.FromSeconds(30) };

    private GlobalSystemMediaTransportControlsSessionManager? _manager;
    private GlobalSystemMediaTransportControlsSession? _session;
    private bool _isPlaying;
    private int _mediaVersion;
    private double _phase;
    private Rectangle[] _bars = Array.Empty<Rectangle>();

    private readonly NotificationService _notifs = new();
    private readonly GoogleCalendarService _cal = new();
    private readonly PrivacyMonitor _privacy = new();
    private readonly AppUpdateService _updates = new();
    private readonly DispatcherTimer _updateTimer = new() { Interval = TimeSpan.FromMinutes(30) };
    private AvailableUpdate? _availableUpdate;
    private bool _updateBusy, _isUpdateNote, _closing;
    private readonly CancellationTokenSource _updateCancellation = new();
    private readonly VolumeService _volume = new();
    private System.Windows.Forms.NotifyIcon? _trayIcon;
    private System.Windows.Forms.ContextMenuStrip? _trayMenu;
    private System.Drawing.Icon? _trayIconImage;
    private NextEvent? _next;
    private string? _alertedEventId;
    private string? _noteUrl;

    // battery
    private bool _powerInit, _lastPlugged;
    private int _lastPct = -1;

    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    private readonly Donut.Analytics.WindowsUsage _usageAnalytics;
    private readonly Donut.Analytics.DonutAccountSession _account;

    private void UsageAnalytics_Click(object sender, System.Windows.RoutedEventArgs e) => _usageAnalytics.Configure(this);

    private void Account_Click(object sender, RoutedEventArgs e) => _account.ShowDialog(this, darkTheme: true);

    private void RefreshAccountUi()
    {
        AccountMenuItem.Header = _account.IsSignedIn
            ? $"Donut Account ({_account.ShortLabel})"
            : "Sign in to Donut Account";
    }

    public MainWindow()
    {
        InitializeComponent();
        _usageAnalytics = new Donut.Analytics.WindowsUsage(this, "island", System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DonutIsland"));
        _account = new Donut.Analytics.DonutAccountSession(this, "island", typeof(MainWindow).Assembly.GetName().Version?.ToString(3));
        _account.AccountChanged += RefreshAccountUi;
        RefreshAccountUi();
        InitializeTrayIcon();
        _bars = new[] { Bar1, Bar2, Bar3, Bar4 };
        _layers = new UIElement[] { CompactLayer, MediaLayer, NotifLayer, HudLayer };

        // never steal focus, hide from Alt+Tab
        SourceInitialized += (_, _) => Native.MakeOverlay(this);
        LayoutUpdated += (_, _) => UpdateOverlayRegion();
        PillOffset.Changed += (_, _) => UpdateOverlayRegion();
        DpiChanged += (_, _) => Dispatcher.BeginInvoke(UpdateOverlayRegion);

        // re-center when resolution / monitors / DPI change
        SystemEvents.DisplaySettingsChanged += OnDisplayChanged;
        Closed += (_, _) =>
        {
            SystemEvents.DisplaySettingsChanged -= OnDisplayChanged;
            _volume.Dispose();
            _closing = true;
            _updateTimer.Stop();
            _updateCancellation.Cancel();
            _updateCancellation.Dispose();
            _updates.Dispose();
            _trayIcon?.Dispose();
            _trayMenu?.Dispose();
            _trayIconImage?.Dispose();
        };

        _expandDelay.Tick += (_, _) =>
        {
            _expandDelay.Stop();
            if (Pill.IsMouseOver && _mode == Mode.Compact) SetMode(Mode.Media);
        };
        _collapseDelay.Tick += (_, _) =>
        {
            _collapseDelay.Stop();
            if (_mode == Mode.Media && !_menuOpen && !_isPlaying)
            {
                SetMode(Mode.Compact);
                StartIdleTimer();
            }
        };
        _noteTimer.Tick += (_, _) =>
        {
            _noteTimer.Stop();
            _callActive = false;
            if (_mode == Mode.Notif)
            {
                SetMode(_isPlaying || Pill.IsMouseOver ? Mode.Media : Mode.Compact);
                StartIdleTimer();
            }
        };
        _hudTimer.Tick += (_, _) =>
        {
            _hudTimer.Stop();
            if (_mode == Mode.Hud)
            {
                SetMode(_isPlaying || Pill.IsMouseOver ? Mode.Media : Mode.Compact);
                StartIdleTimer();
            }
        };
        _idleTimer.Tick += (_, _) => TuckAway();
        _progressTimer.Tick += (_, _) => UpdateProgress();
        _barTimer.Tick += (_, _) => AnimateBars();
        _pickTimer.Tick += (_, _) => RepickSession();
        _watchTimer.Tick += (_, _) => WatchScreenState();
        _powerTimer.Tick += (_, _) => CheckPower();
        _calTimer.Tick += async (_, _) => await RefreshCalendarAsync();
        _calTick.Tick += (_, _) => UpdateCalendarText();

        _updateTimer.Tick += async (_, _) => await CheckForUpdatesAsync();

        Loaded += async (_, _) =>
        {
            Center();
            _progressTimer.Start();
            _watchTimer.Start();
            _powerTimer.Start();
            StartIdleTimer();

            _privacy.Changed += UpdatePrivacyDots;
            _privacy.Start();

            if (_volume.Init())
                _volume.Changed += (v, m) => Dispatcher.BeginInvoke(() => ShowHud(v, m));

            _ = InitMediaAsync();         // Spotify + any player (Windows media session)
            _ = InitNotificationsAsync(); // Phone Link calls & messages, WhatsApp, etc.
            _ = InitCalendarAsync();      // Google Calendar
            _updateTimer.Start();
            await CheckForUpdatesAsync();
        };
    }

    private async Task CheckForUpdatesAsync(bool manual = false)
    {
        if (_updateBusy) return;
        _updateBusy = true;
        try
        {
            var update = await _updates.CheckLatestAsync(
                typeof(MainWindow).Assembly.GetName().Version
                    ?? throw new InvalidOperationException("Donut Island version information is missing."),
                _updateCancellation.Token);
            if (_closing) return;

            bool newlyAvailable = update != null && update.Version != _availableUpdate?.Version;
            _availableUpdate = update;
            if (update != null && (newlyAvailable || manual))
            {
                if (!_paused && !_callActive && IsVisible && !Native.FullscreenAppActive())
                    ShowNote(new IslandNote("Donut Island", $"Update {update.Version} available",
                        "Installs and restarts Donut Island", NoteKind.Update));
                else
                    ShowUpdateStatus($"Update {update.Version} available. Choose Install update from the tray.");
            }
            else if (manual && update == null)
            {
                ShowUpdateStatus("You're up to date.");
            }
        }
        catch (OperationCanceledException) when (_closing)
        {
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException
                                   or InvalidDataException or OperationCanceledException)
        {
            if (!_closing)
            {
                if (manual)
                    ReportUpdateIssue("Couldn't check for updates. Try again from the tray.", ex);
                else
                    Trace.TraceWarning("Automatic Donut Island update check failed: {0}", ex);
            }
        }
        finally
        {
            _updateBusy = false;
        }
    }

    private async Task InstallUpdateAsync()
    {
        if (_updateBusy || _availableUpdate is not { } update) return;
        _updateBusy = true;
        string? installerPath = null;
        try
        {
            ShowUpdateStatus("Downloading update. Donut Island will restart after installation.");
            installerPath = await _updates.DownloadAsync(update, _updateCancellation.Token);
            if (_closing) return;

            using var installer = Process.Start(new ProcessStartInfo
            {
                FileName = installerPath,
                Arguments = "/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /ISLANDUPDATE=1",
                UseShellExecute = true
            }) ?? throw new InvalidOperationException("The update installer could not be started.");

            installerPath = null; // The installer is running and still needs the file.
            Application.Current.Shutdown();
        }
        catch (OperationCanceledException) when (_closing)
        {
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or CryptographicException
                                   or InvalidDataException or OperationCanceledException
                                   or UnauthorizedAccessException or InvalidOperationException
                                   or System.ComponentModel.Win32Exception)
        {
            if (!_closing)
                ReportUpdateIssue("Couldn't install the update. Try again from the tray.", ex);
        }
        finally
        {
            _updateBusy = false;
            if (installerPath != null)
            {
                try { File.Delete(installerPath); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    Trace.TraceWarning("Couldn't remove the Donut Island installer: {0}", ex.Message);
                }
            }
        }
    }

    private void ShowUpdateStatus(string message) =>
        _trayIcon?.ShowBalloonTip(4000, "Donut Island update", message, System.Windows.Forms.ToolTipIcon.Info);

    private void ReportUpdateIssue(string message, Exception? exception)
    {
        if (exception != null)
            Trace.TraceError("Donut Island update: {0}", exception);
        _trayIcon?.ShowBalloonTip(4000, "Donut Island update", message, System.Windows.Forms.ToolTipIcon.Warning);
    }

    // =====================  WINDOW HOUSEKEEPING  =====================
    private void Center()
    {
        Left = (SystemParameters.PrimaryScreenWidth - Width) / 2;
        Top = 0;
    }

    private void Reveal()
    {
        _idleTimer.Stop();
        _tuckPending = false;
        SetTucked(false);
    }

    private void StartIdleTimer()
    {
        if (_paused || _callActive || _menuOpen || Pill.IsMouseOver
            || _mode == Mode.Notif || _mode == Mode.Hud)
            return;

        _idleTimer.Stop();
        _idleTimer.Start();
    }

    private void TuckAway()
    {
        _idleTimer.Stop();
        if (_paused || _callActive || _menuOpen || Pill.IsMouseOver
            || _mode == Mode.Notif || _mode == Mode.Hud)
            return;

        if (_mode != Mode.Compact || _springActive)
        {
            _tuckPending = true;
            if (_mode != Mode.Compact) SetMode(Mode.Compact);
            return;
        }

        SetTucked(true);
    }

    private void SetTucked(bool tucked)
    {
        if (_isTucked == tucked) return;
        _isTucked = tucked;
        var animation = new DoubleAnimation(PillOffset.Y, tucked ? -32 : 0, TimeSpan.FromMilliseconds(260))
        {
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseInOut }
        };
        PillOffset.BeginAnimation(TranslateTransform.YProperty, animation);
    }

    private void OnDisplayChanged(object? s, EventArgs e) => Dispatcher.BeginInvoke(Center);

    /// <summary>Hide during fullscreen video/games; keep above other topmost windows otherwise.</summary>
    private void WatchScreenState()
    {
        bool full = _paused || Native.FullscreenAppActive();
        if (full)
        {
            if (Visibility == Visibility.Visible) Visibility = Visibility.Hidden;
        }
        else
        {
            if (Visibility != Visibility.Visible) Visibility = Visibility.Visible;
            Native.KeepOnTop(this);
        }
    }

    // ----- right-click menu -----
    private void Menu_Opened(object sender, RoutedEventArgs e)
    {
        _menuOpen = true;
        _account.ReloadFromDiskIfChanged();
        RefreshAccountUi();
        if (sender is ContextMenu m && m.Items[0] is MenuItem auto) auto.IsChecked = GetAutostart();
    }

    private void Menu_Closed(object sender, RoutedEventArgs e)
    {
        _menuOpen = false;
        if (!Pill.IsMouseOver && _mode == Mode.Media) _collapseDelay.Start();
        else StartIdleTimer();
    }

    private void AutoStart_Click(object sender, RoutedEventArgs e)
    {
        if (sender is MenuItem mi) SetAutostart(mi.IsChecked);
    }

    private void Quit_Click(object sender, RoutedEventArgs e) => Application.Current.Shutdown();

    private void InitializeTrayIcon()
    {
        var processPath = Environment.ProcessPath;
        if (string.IsNullOrEmpty(processPath))
            throw new InvalidOperationException("Could not determine the Donut Island executable path.");

        _trayIconImage = System.Drawing.Icon.ExtractAssociatedIcon(processPath)
            ?? throw new InvalidOperationException("Could not load the Donut Island application icon.");
        _trayMenu = new System.Windows.Forms.ContextMenuStrip();

        var pauseItem = new System.Windows.Forms.ToolStripMenuItem("Pause Donut Island");
        _trayMenu.Opening += (_, _) =>
            pauseItem.Text = _paused ? "Resume Donut Island" : "Pause Donut Island";
        pauseItem.Click += (_, _) => Dispatcher.BeginInvoke(TogglePause);

        var quitItem = new System.Windows.Forms.ToolStripMenuItem("Quit Donut Island");
        quitItem.Click += (_, _) => Dispatcher.BeginInvoke(() => Application.Current.Shutdown());

        var updateItem = new System.Windows.Forms.ToolStripMenuItem();
        _trayMenu.Opening += (_, _) =>
        {
            updateItem.Text = _availableUpdate is { } update
                ? $"Install update {update.Version}"
                : "Check for updates";
            updateItem.Enabled = !_updateBusy;
        };
        updateItem.Click += (_, _) => Dispatcher.BeginInvoke(new Action(async () =>
        {
            if (_availableUpdate != null)
                await InstallUpdateAsync();
            else
                await CheckForUpdatesAsync(manual: true);
        }));

        var accountItem = new System.Windows.Forms.ToolStripMenuItem("Sign in to Donut Account");
        _trayMenu.Opening += (_, _) =>
        {
            _account.ReloadFromDiskIfChanged();
            accountItem.Text = _account.IsSignedIn
                ? $"Donut Account ({_account.ShortLabel})"
                : "Sign in to Donut Account";
        };
        accountItem.Click += (_, _) => Dispatcher.BeginInvoke(() => _account.ShowDialog(this, darkTheme: true));

        _trayMenu.Items.Add(pauseItem);
        _trayMenu.Items.Add(accountItem);
        _trayMenu.Items.Add(updateItem);
        _trayMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
        _trayMenu.Items.Add(quitItem);

        _trayIcon = new System.Windows.Forms.NotifyIcon
        {
            Icon = _trayIconImage,
            Text = "Donut Island",
            ContextMenuStrip = _trayMenu,
            Visible = true
        };
        _trayIcon.DoubleClick += (_, _) => Dispatcher.BeginInvoke(TogglePause);
    }

    private void TogglePause()
    {
        _paused = !_paused;
        if (_paused)
        {
            WatchScreenState();
            _expandDelay.Stop();
            _collapseDelay.Stop();
            _idleTimer.Stop();
            _noteTimer.Stop();
            _hudTimer.Stop();
            _callActive = false;
            _tuckPending = false;
            SetMode(Mode.Compact);
            return;
        }

        Reveal();
        WatchScreenState();
        StartIdleTimer();
    }

    private void UpdateOverlayRegion()
    {
        if (Pill.ActualWidth <= 0 || Pill.ActualHeight <= 0 ||
            PresentationSource.FromVisual(this)?.CompositionTarget is not { } target)
            return;

        var origin = Pill.TranslatePoint(new System.Windows.Point(0, 0), this);
        var toPixels = target.TransformToDevice;
        var topLeft = toPixels.Transform(origin);
        var bottomRight = toPixels.Transform(origin + new Vector(Pill.ActualWidth, Pill.ActualHeight));
        var bounds = (
            Left: (int)Math.Floor(topLeft.X),
            Top: (int)Math.Floor(topLeft.Y),
            Right: (int)Math.Ceiling(bottomRight.X),
            Bottom: (int)Math.Ceiling(bottomRight.Y),
            Diameter: (int)Math.Round(Pill.CornerRadius.TopLeft * 2 * toPixels.M11));
        if (_overlayRegion != bounds && Native.SetOverlayRegion(this,
                bounds.Left, bounds.Top, bounds.Right, bounds.Bottom, bounds.Diameter))
            _overlayRegion = bounds;
    }

    private static bool GetAutostart()
    {
        using var k = Registry.CurrentUser.OpenSubKey(RunKey);
        return k?.GetValue("WinIsland") != null;
    }

    private static void SetAutostart(bool on)
    {
        using var k = Registry.CurrentUser.OpenSubKey(RunKey, true);
        if (k == null) return;
        if (on) k.SetValue("WinIsland", $"\"{Environment.ProcessPath}\"");
        else k.DeleteValue("WinIsland", false);
    }

    private static void OpenUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || (u.Scheme != "https" && u.Scheme != "http")) return;
        try { Process.Start(new ProcessStartInfo(u.ToString()) { UseShellExecute = true }); } catch { }
    }

    private void JoinNext_Click(object sender, RoutedEventArgs e) => OpenUrl(_next?.JoinUrl);
    private async void JoinNote_Click(object sender, RoutedEventArgs e)
    {
        if (_isUpdateNote)
            await InstallUpdateAsync();
        else
            OpenUrl(_noteUrl);
    }

    // =====================  MODES + SPRING  =====================
    private void SetMode(Mode m)
    {
        if (_mode == m) return;
        _mode = m;
        var (w, h, r) = Dims(m);
        bool grow = h > _h.Target || w > _w.Target;
        foreach (var sp in new[] { _w, _h, _r })
        {
            sp.Stiffness = grow ? 240 : 320;
            sp.Damping = grow ? 20 : 28;
        }
        _w.Target = w; _h.Target = h; _r.Target = r;
        _springActive = true;
        Wake();
    }

    private void Wake()
    {
        if (_renderOn) return;
        _renderOn = true;
        _last = DateTime.UtcNow;
        CompositionTarget.Rendering += OnFrame;
    }

    private void Pill_MouseEnter(object s, System.Windows.Input.MouseEventArgs e)
    {
        Reveal();
        _collapseDelay.Stop();
        if (_mode == Mode.Compact) _expandDelay.Start(); // hover intent: ignore mouse fly-bys
    }

    private void Pill_MouseLeave(object s, System.Windows.Input.MouseEventArgs e)
    {
        _expandDelay.Stop();
        if (_mode == Mode.Media && !_seeking && !_isPlaying) _collapseDelay.Start();
        else StartIdleTimer();
    }

    /// <summary>Scroll over the island to change the active media app's volume.</summary>
    private void Pill_MouseWheel(object sender, MouseWheelEventArgs e)
    {
        float delta = e.Delta > 0 ? 0.02f : -0.02f;
        if (_session == null)
        {
            ShowVolumeUnavailable("No Windows media session is active.");
        }
        else if (_volume.TryNudgeAppVolume(_session.SourceAppUserModelId, delta,
                     out float volume, out bool muted, out string error))
        {
            ShowHud(volume, muted);
        }
        else
        {
            ShowVolumeUnavailable(error);
        }
        e.Handled = true;
    }

    // A layer's opacity target is 1 only when it is the active mode AND every other layer has faded out
    private double Target(int i)
    {
        if ((int)_mode != i) return 0;
        for (int j = 0; j < _o.Length; j++)
            if (j != i && _o[j] >= 0.25) return 0;
        return 1;
    }

    private static void Fade(ref double cur, double target, double dt)
    {
        cur += (target - cur) * Math.Min(1, (target > cur ? 12 : 30) * dt);
        if (Math.Abs(cur - target) < 0.01) cur = target;
    }

    private void OnFrame(object? sender, EventArgs e)
    {
        var now = DateTime.UtcNow;
        double dt = Math.Min((now - _last).TotalSeconds, 1.0 / 30);
        _last = now;
        if (dt <= 0) return;

        if (_springActive)
        {
            for (int i = 0; i < 4; i++) { _w.Step(dt / 4); _h.Step(dt / 4); _r.Step(dt / 4); }
            if (_w.Settled && _h.Settled && _r.Settled)
            {
                _w.Value = _w.Target; _h.Value = _h.Target; _r.Value = _r.Target;
                _springActive = false;
            }
            Pill.Width = Math.Max(150, _w.Value);
            Pill.Height = Math.Max(28, _h.Value);
            Pill.CornerRadius = new CornerRadius(Math.Clamp(_r.Value, 4, Pill.Height / 2));
        }

        if (!_springActive && _tuckPending)
        {
            _tuckPending = false;
            TuckAway();
        }

        // layer cross-fade: outgoing layer fades first, then the incoming one
        for (int i = 0; i < _o.Length; i++)
        {
            Fade(ref _o[i], Target(i), dt);
            _layers[i].Opacity = _o[i];
        }
        MediaLayer.IsHitTestVisible = _o[(int)Mode.Media] > 0.8;
        NotifLayer.IsHitTestVisible = _o[(int)Mode.Notif] > 0.8;

        // idle -> stop the render loop (saves CPU/GPU)
        bool settled = !_springActive;
        for (int i = 0; i < _o.Length && settled; i++)
            if (_o[i] != Target(i)) settled = false;
        if (settled)
        {
            CompositionTarget.Rendering -= OnFrame;
            _renderOn = false;
        }
    }

    private void AnimateBars()
    {
        if (_o[(int)Mode.Compact] < 0.01 || !_isPlaying) return;
        _phase += 0.2;
        for (int i = 0; i < _bars.Length; i++)
            _bars[i].Height = 5 + 9 * (0.5 + 0.5 * Math.Sin(_phase * (1.0 + i * 0.35) + i * 1.7));
    }

    // =====================  MIC / CAMERA DOTS  =====================
    private void UpdatePrivacyDots()
    {
        MicDot.Visibility = _privacy.MicActive ? Visibility.Visible : Visibility.Collapsed;
        CamDot.Visibility = _privacy.CameraActive ? Visibility.Visible : Visibility.Collapsed;
    }

    // =====================  VOLUME HUD  =====================
    private void ShowHud(float vol, bool muted)
    {
        if (_paused) return;
        if (_callActive) return; // never cover an incoming call

        Reveal();
        HudTrack.Visibility = Visibility.Visible;
        HudPct.Width = 30;
        HudPct.ToolTip = null;
        double shown = muted ? 0 : vol;
        if (HudTrack.ActualWidth > 0) HudFill.Width = HudTrack.ActualWidth * shown;
        HudPct.Text = ((int)Math.Round(shown * 100)).ToString();
        HudIcon.Text = shown <= 0.001 ? "🔇" : shown < 0.34 ? "🔈" : shown < 0.67 ? "🔉" : "🔊";

        _collapseDelay.Stop();
        _expandDelay.Stop();
        SetMode(Mode.Hud);
        _hudTimer.Stop();
        _hudTimer.Start();
    }

    private void ShowVolumeUnavailable(string message)
        => ShowHudWarning("App volume unavailable", message);

    private void ShowHudWarning(string title, string message)
    {
        if (_paused) return;
        Reveal();
        HudIcon.Text = "⚠";
        HudTrack.Visibility = Visibility.Collapsed;
        HudPct.Text = title;
        HudPct.Width = 175;
        HudPct.ToolTip = message;

        _collapseDelay.Stop();
        _expandDelay.Stop();
        SetMode(Mode.Hud);
        _hudTimer.Stop();
        _hudTimer.Start();
    }

    // =====================  BATTERY  =====================
    private void CheckPower()
    {
        var (has, plugged, pct) = Native.GetPower();
        if (!has) return;

        if (!_powerInit)
        {
            _powerInit = true; _lastPlugged = plugged; _lastPct = pct;
            return;
        }

        if (plugged != _lastPlugged)
        {
            _lastPlugged = plugged;
            ShowNote(new IslandNote("Battery", plugged ? "Charging" : "Unplugged", $"{pct}%", NoteKind.Battery));
        }
        else if (!plugged && pct <= 10 && _lastPct > 10)
            ShowNote(new IslandNote("Battery", "Critical battery", $"{pct}% remaining", NoteKind.Battery));
        else if (!plugged && pct <= 20 && _lastPct > 20)
            ShowNote(new IslandNote("Battery", "Low battery", $"{pct}% remaining", NoteKind.Battery));

        _lastPct = pct;
    }

    // =====================  NOTIFICATION BANNER  =====================
    private void ShowNote(IslandNote n)
    {
        if (_paused) return;
        if (_callActive && !n.Ongoing) return; // don't replace a ringing call

        NotifApp.Text = n.App;
        NotifTitle.Text = n.Title;
        NotifBody.Text = n.Body;

        bool useAppIcon = n.Icon != null && n.Kind == NoteKind.Message;
        NotifIconImg.Source = useAppIcon ? n.Icon : null;
        NotifIconImg.Visibility = useAppIcon ? Visibility.Visible : Visibility.Collapsed;
        NotifIcon.Visibility = useAppIcon ? Visibility.Collapsed : Visibility.Visible;

        switch (n.Kind)
        {
            case NoteKind.Call:
                NotifIcon.Text = "📞"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0x30, 0xD1, 0x58)); break;
            case NoteKind.Calendar:
                NotifIcon.Text = "📅"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0xFF, 0x45, 0x3A)); break;
            case NoteKind.Battery:
                if (n.Title == "Charging") { NotifIcon.Text = "⚡"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0x30, 0xD1, 0x58)); }
                else if (n.Title == "Unplugged") { NotifIcon.Text = "🔌"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0x2C, 0x2C, 0x2E)); }
                else { NotifIcon.Text = "🔋"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0xFF, 0x45, 0x3A)); }
                break;
            case NoteKind.Update:
                NotifIcon.Text = "↓"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0x0A, 0x60, 0xC8)); break;
            default:
                NotifIcon.Text = "💬"; NotifIconBg.Background = new SolidColorBrush(Color.FromRgb(0x2C, 0x2C, 0x2E)); break;
        }

        _noteUrl = n.Url;
        _isUpdateNote = n.Kind == NoteKind.Update;
        JoinNoteBtn.Content = _isUpdateNote ? "Update" : "Join";
        JoinNoteBtn.Visibility = _isUpdateNote || !string.IsNullOrEmpty(n.Url)
            ? Visibility.Visible
            : Visibility.Collapsed;

        _callActive = n.Ongoing;
        _collapseDelay.Stop();
        _expandDelay.Stop();
        Reveal();
        SetMode(Mode.Notif);

        _noteTimer.Stop();
        // ringing call: stay up until the call notification disappears (60s safety cap)
        _noteTimer.Interval = TimeSpan.FromSeconds(n.Ongoing ? 60 : _isUpdateNote ? 20 : !string.IsNullOrEmpty(n.Url) ? 12 : 5);
        _noteTimer.Start();
    }

    private async Task InitNotificationsAsync()
    {
        _notifs.Received += n => Dispatcher.BeginInvoke(() => ShowNote(n));
        _notifs.CallEnded += () => Dispatcher.BeginInvoke(() =>
        {
            if (!_callActive) return;
            _callActive = false;
            _noteTimer.Stop();
            SetMode(_isPlaying || Pill.IsMouseOver ? Mode.Media : Mode.Compact);
            StartIdleTimer();
        });

        await _notifs.StartAsync();
        if (_notifs.Error != null)
            ShowNote(new IslandNote("WinIsland", "Notifications unavailable", _notifs.Error, NoteKind.Message));
    }

    // =====================  GOOGLE CALENDAR  =====================
    private async Task InitCalendarAsync()
    {
        CalText.Text = "Connecting calendar…";
        if (await _cal.InitAsync())
        {
            _calTimer.Start();
            _calTick.Start();
            await RefreshCalendarAsync();
        }
        else CalText.Text = "Calendar not connected (see SETUP.md)";
    }

    private async Task RefreshCalendarAsync()
    {
        _next = await _cal.GetNextAsync();
        if (_next == null && _cal.Error != null) { CalText.Text = "⚠ Calendar sync problem"; JoinBtn.Visibility = Visibility.Collapsed; return; }
        UpdateCalendarText();
    }

    private void UpdateCalendarText()
    {
        if (!_cal.Connected) return;
        if (_next == null)
        {
            CalText.Text = "No upcoming events";
            JoinBtn.Visibility = Visibility.Collapsed;
            return;
        }

        var nowT = DateTime.Now;
        if (_next.End <= nowT) { _ = RefreshCalendarAsync(); return; } // event finished -> fetch the next one

        bool hasUrl = !string.IsNullOrEmpty(_next.JoinUrl);

        if (_next.Start <= nowT)
        {
            CalText.Text = $"📅 Now: {_next.Title} (until {_next.End:h:mm tt})";
            JoinBtn.Visibility = hasUrl ? Visibility.Visible : Visibility.Collapsed;
            return;
        }

        double mins = (_next.Start - nowT).TotalMinutes;
        string when = mins < 1 ? "now"
            : mins < 60 ? $"in {(int)Math.Ceiling(mins)} min"
            : _next.Start.Date == DateTime.Today ? _next.Start.ToString("h:mm tt")
            : _next.Start.ToString("ddd h:mm tt");
        CalText.Text = $"📅 {_next.Title} · {when}";
        JoinBtn.Visibility = hasUrl && mins <= 10 ? Visibility.Visible : Visibility.Collapsed;

        // heads-up banner 5 minutes before (with a Join button if the event has a meeting link)
        if (mins <= 5 && _alertedEventId != _next.Id && _mode != Mode.Notif)
        {
            _alertedEventId = _next.Id;
            ShowNote(new IslandNote("Calendar", _next.Title, $"Starts in {(int)Math.Ceiling(mins)} min",
                NoteKind.Calendar, Url: _next.JoinUrl));
        }
    }

    // =====================  MUSIC (Spotify, YouTube, etc.)  =====================
    private async Task InitMediaAsync()
    {
        _manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        _manager.CurrentSessionChanged += (_, _) => Dispatcher.BeginInvoke(RepickSession);
        _manager.SessionsChanged += (_, _) => Dispatcher.BeginInvoke(RepickSession);
        AttachSession(PickSession());
        _pickTimer.Start();
    }

    /// <summary>Prefer the player that is actually playing (Spotify wins ties), not just "current".</summary>
    private GlobalSystemMediaTransportControlsSession? PickSession()
    {
        try
        {
            var all = _manager?.GetSessions();
            if (all == null || all.Count == 0) return null;

            GlobalSystemMediaTransportControlsSession? best = null;
            int bestScore = -1;
            string? current = _manager!.GetCurrentSession()?.SourceAppUserModelId;

            foreach (var s in all)
            {
                int score = 0;
                var st = s.GetPlaybackInfo()?.PlaybackStatus;
                if (st == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing) score += 10;
                else if (st == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused) score += 2;
                if (s.SourceAppUserModelId.Contains("Spotify", StringComparison.OrdinalIgnoreCase)) score += 1;
                if (s.SourceAppUserModelId == current) score += 1;
                if (score > bestScore) { best = s; bestScore = score; }
            }
            return best;
        }
        catch { return null; }
    }

    private void RepickSession()
    {
        var p = PickSession();
        if (p?.SourceAppUserModelId != _session?.SourceAppUserModelId) AttachSession(p);
    }

    private void AttachSession(GlobalSystemMediaTransportControlsSession? session)
    {
        if (_session != null)
        {
            _session.MediaPropertiesChanged -= OnMediaChanged;
            _session.PlaybackInfoChanged -= OnPlaybackChanged;
        }
        _session = session;
        if (_session != null)
        {
            _session.MediaPropertiesChanged += OnMediaChanged;
            _session.PlaybackInfoChanged += OnPlaybackChanged;
        }
        _ = RefreshMediaAsync();
        RefreshPlayState();
    }

    private void OnMediaChanged(GlobalSystemMediaTransportControlsSession s, object a)
        => Dispatcher.BeginInvoke(() => _ = RefreshMediaAsync());

    private void OnPlaybackChanged(GlobalSystemMediaTransportControlsSession s, object a)
        => Dispatcher.BeginInvoke(RefreshPlayState);

    private void RefreshPlayState()
    {
        bool wasPlaying = _isPlaying;
        bool canSeek = false;
        try
        {
            var info = _session?.GetPlaybackInfo();
            _isPlaying = info?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            canSeek = info?.Controls?.IsPlaybackPositionEnabled == true;
        }
        catch { _isPlaying = false; }

        SeekArea.IsEnabled = canSeek;
        SeekArea.Cursor = canSeek ? System.Windows.Input.Cursors.Hand : System.Windows.Input.Cursors.Arrow;

        if (_isPlaying)
        {
            if (!wasPlaying)
            {
                Reveal();
                if (_mode != Mode.Notif) SetMode(Pill.IsMouseOver ? Mode.Media : Mode.Compact);
                StartIdleTimer();
            }
        }
        else if (wasPlaying && _mode != Mode.Notif && _mode != Mode.Hud)
        {
            StartIdleTimer();
        }

        PlayIcon.Data = Geometry.Parse(_isPlaying
            ? "M3,2 L6.5,2 L6.5,14 L3,14 Z M9.5,2 L13,2 L13,14 L9.5,14 Z"
            : "M4,2 L14,8 L4,14 Z");

        CompactPlaybackIndicator.Visibility = _isPlaying ? Visibility.Visible : Visibility.Collapsed;
        MiniArtFrame.Visibility = _isPlaying && MiniArtImg.Source != null
            ? Visibility.Visible
            : Visibility.Collapsed;

        if (_isPlaying) _barTimer.Start();
        else { _barTimer.Stop(); foreach (var b in _bars) b.Height = 4; }
    }

    private async Task RefreshMediaAsync(bool retry = true)
    {
        int v = ++_mediaVersion; // drop results of older, slower calls
        var session = _session;
        if (session == null)
        {
            TitleText.Text = "Nothing playing"; ArtistText.Text = "";
            ArtImg.Source = MiniArtImg.Source = null;
            MiniArtFrame.Visibility = Visibility.Collapsed;
            ApplyAccent(null);
            return;
        }

        try
        {
            var props = await session.TryGetMediaPropertiesAsync();
            if (v != _mediaVersion) return;
            TitleText.Text = string.IsNullOrWhiteSpace(props.Title) ? "Unknown" : props.Title;
            ArtistText.Text = props.Artist;

            BitmapImage? bmp = null;
            if (props.Thumbnail != null)
            {
                try
                {
                    using var ras = await props.Thumbnail.OpenReadAsync();
                    using var stream = ras.AsStreamForRead();
                    var ms = new MemoryStream();
                    await stream.CopyToAsync(ms);
                    ms.Position = 0;
                    bmp = new BitmapImage();
                    bmp.BeginInit();
                    bmp.CacheOption = BitmapCacheOption.OnLoad;
                    bmp.DecodePixelWidth = 128;
                    bmp.StreamSource = ms;
                    bmp.EndInit();
                    bmp.Freeze();
                }
                catch { bmp = null; }
            }

            if (v != _mediaVersion) return;
            ArtImg.Source = MiniArtImg.Source = bmp;
            MiniArtFrame.Visibility = _isPlaying && bmp != null
                ? Visibility.Visible
                : Visibility.Collapsed;
            ApplyAccent(bmp == null ? null : DominantColor(bmp));

            // Spotify often announces the new track before its cover is ready: look once more
            if (bmp == null && retry)
            {
                await Task.Delay(700);
                if (v == _mediaVersion) await RefreshMediaAsync(false);
            }
        }
        catch { /* session went away mid-call */ }
    }

    // =====================  ALBUM-ART COLOUR GLOW  =====================
    private static Color? DominantColor(BitmapSource src)
    {
        try
        {
            var fc = new FormatConvertedBitmap(src, PixelFormats.Bgra32, null, 0);
            int w = fc.PixelWidth, h = fc.PixelHeight, stride = w * 4;
            var px = new byte[h * stride];
            fc.CopyPixels(px, stride, 0);

            double r = 0, g = 0, b = 0, total = 0;
            for (int y = 0; y < h; y += 3)
            {
                for (int x = 0; x < w; x += 3)
                {
                    int i = y * stride + x * 4;
                    double B = px[i], G = px[i + 1], R = px[i + 2];
                    double mx = Math.Max(R, Math.Max(G, B)), mn = Math.Min(R, Math.Min(G, B));
                    double sat = mx == 0 ? 0 : (mx - mn) / mx;
                    double wgt = sat * sat * (mx / 255.0) + 0.01; // favour vivid, bright pixels
                    r += R * wgt; g += G * wgt; b += B * wgt; total += wgt;
                }
            }
            if (total <= 0) return null;
            r /= total; g /= total; b /= total;

            double m = Math.Max(r, Math.Max(g, b));
            if (m < 1) return null;
            double scale = 230 / m; // brighten so it always looks like a glow, never muddy
            return Color.FromRgb(
                (byte)Math.Clamp(r * scale, 0, 255),
                (byte)Math.Clamp(g * scale, 0, 255),
                (byte)Math.Clamp(b * scale, 0, 255));
        }
        catch { return null; }
    }

    private void ApplyAccent(Color? c)
    {
        var color = c ?? Color.FromRgb(0x1E, 0xD7, 0x60);
        var brush = new SolidColorBrush(color);
        brush.Freeze();
        foreach (var b in _bars) b.Fill = brush;

        if (Pill.Effect is DropShadowEffect fx)
        {
            if (c != null) { fx.Color = color; fx.ShadowDepth = 0; fx.BlurRadius = 32; fx.Opacity = 0.55; }
            else { fx.Color = Colors.Black; fx.ShadowDepth = 4; fx.BlurRadius = 24; fx.Opacity = 0.45; }
        }
    }

    // =====================  PROGRESS + SEEK  =====================
    private void UpdateProgress()
    {
        if (_session == null || _mode != Mode.Media || _seeking) return;
        try
        {
            var t = _session.GetTimelineProperties();
            var end = t.EndTime - t.StartTime;
            if (end.TotalSeconds <= 0)
            {
                SeekArea.IsEnabled = false;
                SeekArea.Cursor = System.Windows.Input.Cursors.Arrow;
                Fill.Width = 0;
                PosText.Text = DurText.Text = "0:00";
                return;
            }

            bool canSeek = _session.GetPlaybackInfo()?.Controls?.IsPlaybackPositionEnabled == true;
            SeekArea.IsEnabled = canSeek;
            SeekArea.Cursor = canSeek ? System.Windows.Input.Cursors.Hand : System.Windows.Input.Cursors.Arrow;

            var pos = t.Position;
            if (_isPlaying) pos += DateTimeOffset.Now - t.LastUpdatedTime;
            pos = TimeSpan.FromSeconds(Math.Clamp(pos.TotalSeconds, 0, end.TotalSeconds));

            Fill.Width = Track.ActualWidth * (pos.TotalSeconds / end.TotalSeconds);
            PosText.Text = Fmt(pos);
            DurText.Text = Fmt(end);
        }
        catch { }
    }

    private double SeekRatio(MouseEventArgs e)
    {
        double w = Track.ActualWidth;
        return w <= 0 ? 0 : Math.Clamp(e.GetPosition(Track).X / w, 0, 1);
    }

    private void PreviewSeek(double ratio)
    {
        Fill.Width = Track.ActualWidth * ratio;
        try
        {
            if (_session == null) return;
            var t = _session.GetTimelineProperties();
            var end = t.EndTime - t.StartTime;
            PosText.Text = Fmt(TimeSpan.FromTicks((long)(end.Ticks * ratio)));
        }
        catch { }
    }

    private void Seek_Down(object sender, MouseButtonEventArgs e)
    {
        if (!SeekArea.IsEnabled) return;
        _seeking = true;
        SeekArea.CaptureMouse();
        PreviewSeek(SeekRatio(e));
    }

    private void Seek_Move(object sender, MouseEventArgs e)
    {
        if (_seeking) PreviewSeek(SeekRatio(e));
    }

    private async void Seek_Up(object sender, MouseButtonEventArgs e)
    {
        if (!_seeking) return;
        double ratio = SeekRatio(e);
        _seeking = false;
        SeekArea.ReleaseMouseCapture();
        try
        {
            var session = _session;
            if (session == null) return;
            var t = session.GetTimelineProperties();
            var end = t.EndTime - t.StartTime;
            if (end <= TimeSpan.Zero) return;
            var target = t.StartTime + TimeSpan.FromTicks((long)(end.Ticks * ratio));
            if (!await session.TryChangePlaybackPositionAsync(target.Ticks))
                ShowHudWarning("Seeking unavailable", "The player did not accept the seek command.");
        }
        catch (COMException ex) { ShowHudWarning("Seek failed", ex.Message); }
        catch (InvalidOperationException ex) { ShowHudWarning("Seek failed", ex.Message); }
        catch (UnauthorizedAccessException ex) { ShowHudWarning("Seek failed", ex.Message); }
        catch (ArgumentException ex) { ShowHudWarning("Seek failed", ex.Message); }
    }

    private static string Fmt(TimeSpan t) => $"{(int)t.TotalMinutes}:{t.Seconds:00}";

    private async void PlayPause_Click(object s, RoutedEventArgs e) { try { if (_session != null) await _session.TryTogglePlayPauseAsync(); } catch { } }
    private async void Next_Click(object s, RoutedEventArgs e) { try { if (_session != null) await _session.TrySkipNextAsync(); } catch { } }
    private async void Prev_Click(object s, RoutedEventArgs e) { try { if (_session != null) await _session.TrySkipPreviousAsync(); } catch { } }
}
