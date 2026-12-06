using System;
using System.Linq;
using System.Threading;
using System.Windows;
using DonutBlocker.Services;

namespace DonutBlocker;

public partial class App : Application
{
    private Mutex? _mutex;
    private System.Windows.Forms.NotifyIcon? _tray;
    private System.Windows.Forms.ToolStripItem? _trayToggle;
    private bool _exiting;

    public ProtectionController Controller { get; private set; } = null!;
    private MainWindow? Window { get; set; }
    private const string InstanceName = "Global\\DonutBlocker.SingleInstance";
    private const string ExitName = "Global\\DonutBlocker.ExitForMaintenance";
    private EventWaitHandle? _maintenanceExit;
    private RegisteredWaitHandle? _maintenanceWait;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        if (e.Args.Contains("--enable-startup"))
        {
            Shutdown(StartupTask.Set(true) ? 0 : 1);
            return;
        }

        // Used by the uninstaller and the "Fix Internet" button: put DNS back and quit.
        if (e.Args.Contains("--restore-dns") || e.Args.Contains("--maintenance"))
        {
            try
            {
                using var instance = new Mutex(false, InstanceName);
                if (EventWaitHandle.TryOpenExisting(ExitName, out var stop))
                {
                    using (stop) stop.Set();
                }
                try
                {
                    if (!instance.WaitOne(TimeSpan.FromSeconds(45)))
                    {
                        Shutdown(1);
                        return;
                    }
                }
                catch (AbandonedMutexException) { }
                try { DnsConfigurator.RestoreAll(AppSettings.Load(required: true)); }
                finally { instance.ReleaseMutex(); }
                Shutdown();
            }
            catch { Shutdown(1); }
            return;
        }

        _mutex = new Mutex(false, InstanceName);
        try
        {
            if (!_mutex.WaitOne(0))
            {
                Shutdown();
                return;
            }
        }
        catch (AbandonedMutexException) { }
        _maintenanceExit = new EventWaitHandle(false, EventResetMode.AutoReset, ExitName);
        _maintenanceWait = ThreadPool.RegisterWaitForSingleObject(_maintenanceExit,
            (_, _) => Dispatcher.BeginInvoke(new Action(ExitApp)), null, Timeout.Infinite, true);

        var settings = AppSettings.Load();
        Controller = new ProtectionController(settings);
        Controller.Initialize();

        DispatcherUnhandledException += (_, args) =>
        {
            // Never leave the PC pointing at a DNS server that is no longer running.
            try { Controller.StopNow(false); } catch { }
        };
        // Windows is shutting down or signing out: restore DNS and really exit. Without this the hidden
        // window would cancel its own close and Windows would report "this app is preventing shutdown".
        SessionEnding += (_, _) => ExitApp();
        AppDomain.CurrentDomain.ProcessExit += (_, _) => { try { Controller.StopNow(false); } catch { } };

        Window = new MainWindow(Controller);
        CreateTray();
        if (e.Args.Contains("--extension-updated"))
        {
            _tray?.ShowBalloonTip(10000, "Donut Blocker extension updated",
                "Open Chrome extensions on Home, double-click Open Chrome Extensions, and load Extension\\browser-extension. Then click Reload in your browser's extension popup.",
                System.Windows.Forms.ToolTipIcon.Info);
        }

        bool minimized = e.Args.Contains("--minimized") || settings.StartMinimized;
        if (!minimized) Window.Show();

        if (settings.Protect)
        {
            _ = Controller.StartAsync();
        }
        else if (settings.DnsActive)
        {
            // The app was closed unexpectedly last time; make sure DNS is back to normal.
            _ = Controller.RestoreAsync();
        }
    }

    private void CreateTray()
    {
        var resource = GetResourceStream(new Uri("pack://application:,,,/Assets/icon.ico"));
        _tray = new System.Windows.Forms.NotifyIcon
        {
            Icon = new System.Drawing.Icon(resource.Stream),
            Text = "Donut Blocker",
            Visible = true
        };

        var menu = new System.Windows.Forms.ContextMenuStrip();
        menu.Items.Add("Open Donut Blocker", null, (_, _) => ShowMain());
        _trayToggle = menu.Items.Add("Turn protection off", null, async (_, _) =>
        {
            if (Controller.IsOn) await Controller.StopAsync(true);
            else await Controller.StartAsync();
        });
        menu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
        menu.Items.Add("Exit", null, (_, _) => ExitApp());
        _tray.ContextMenuStrip = menu;
        _tray.DoubleClick += (_, _) => ShowMain();
        _tray.BalloonTipClicked += (_, _) => ShowMain();

        Controller.StateChanged += () =>
        {
            try
            {
                Dispatcher.Invoke(() =>
                {
                    if (_trayToggle != null)
                        _trayToggle.Text = Controller.IsOn ? "Turn protection off" : "Turn protection on";
                    if (_tray != null)
                        _tray.Text = Controller.IsOn ? "Donut Blocker - protected" : "Donut Blocker - off";
                });
            }
            catch { }
        };
    }

    public void ShowMain()
    {
        if (Window == null) return;
        Window.Show();
        if (Window.WindowState == WindowState.Minimized) Window.WindowState = WindowState.Normal;
        Window.Activate();
    }

    public void NotifyUpdateAvailable(Version version)
    {
        _tray?.ShowBalloonTip(10000, "Donut Blocker update available",
            $"Version {version} is ready. Open Donut Blocker to install it.",
            System.Windows.Forms.ToolTipIcon.Info);
    }

    public void ExitApp()
    {
        if (_exiting) return;
        _exiting = true;
        try { Controller.StopNow(false); }
        catch
        {
            _exiting = false;
            return;
        }
        try
        {
            if (_tray != null)
            {
                _tray.Visible = false;
                _tray.Dispose();
            }
        }
        catch { }
        _maintenanceWait?.Unregister(null);
        _maintenanceExit?.Dispose();
        if (Window != null) Window.AllowClose = true;
        Shutdown();
    }
}
