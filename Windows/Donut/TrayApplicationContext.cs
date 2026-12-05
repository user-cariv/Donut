using System.IO;
using System.ComponentModel;
using System.Diagnostics;
using System.Net.Http;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using Forms = System.Windows.Forms;
using System.Runtime.InteropServices;

namespace Donut;

public sealed class TrayApplicationContext : IDisposable
{
    private readonly Forms.NotifyIcon notifyIcon;
    private readonly HwndSource hotKeySource;
    private readonly Forms.ToolStripItem updateItem;
    private MainWindow? window;
    private const int HotKeyId = 7001;
    private const int WmHotKey = 0x0312;

    public TrayApplicationContext()
    {
        notifyIcon = new Forms.NotifyIcon
        {
            Icon = new System.Drawing.Icon(
                Path.Combine(AppContext.BaseDirectory, "Donut.ico")),
            Visible = true,
            Text = "Donut Convert"
        };
        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add("Open Donut Convert", null, (_, _) => ShowHud());
        menu.Items.Add(
            "Change shortcut",
            null,
            (_, _) => ConfigureShortcut());
        updateItem = menu.Items.Add("Check for Updates", null, async (_, _) => await CheckForUpdatesAsync());
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add(
            "Quit Donut Convert",
            null,
            (_, _) => System.Windows.Application.Current.Shutdown());
        notifyIcon.ContextMenuStrip = menu;
        notifyIcon.DoubleClick += (_, _) => ShowHud();


        var parameters = new HwndSourceParameters("DonutHotKey")
        {
            Width = 0,
            Height = 0,
            WindowStyle = 0x800000
        };
        hotKeySource = new HwndSource(parameters);
        hotKeySource.AddHook(HotKeyHook);
    }

    private async Task CheckForUpdatesAsync()
    {
        const string title = "Donut Convert Updates";
        updateItem.Enabled = false;
        updateItem.Text = "Checking for updates…";
        try
        {
            var update = await WindowsUpdate.FindAsync();
            if (update is null)
            {
                System.Windows.MessageBox.Show("You have the latest version of Donut Convert.", title);
                return;
            }

            var choice = System.Windows.MessageBox.Show(
                $"Donut Convert {update.Version} is available. Download it and open Windows Setup?",
                title, MessageBoxButton.YesNo, MessageBoxImage.Information);
            if (choice != MessageBoxResult.Yes)
                return;

            updateItem.Text = "Downloading update…";
            string installer = await update.DownloadAsync();
            try
            {
                if (window?.IsBusy == true)
                {
                    System.Windows.MessageBox.Show("A conversion is in progress. Try updating again when it finishes.", title);
                    return;
                }

                using var setup = Process.Start(new ProcessStartInfo(installer) { UseShellExecute = true })
                    ?? throw new InvalidOperationException("Windows Setup could not be started.");
                updateItem.Text = "Update installer open";
                await setup.WaitForExitAsync();
            }
            finally
            {
                WindowsUpdate.DeleteInstaller(installer);
            }
        }
        catch (Win32Exception ex) when (ex.NativeErrorCode == 1223)
        {
            // The user declined Windows elevation.
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException
            or OperationCanceledException or InvalidOperationException or Win32Exception
            or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            System.Windows.MessageBox.Show($"The update could not be completed.\n\n{ex.Message}",
                title, MessageBoxButton.OK, MessageBoxImage.Warning);
        }
        finally
        {
            updateItem.Text = "Check for Updates";
            updateItem.Enabled = true;
        }
    }

    public void RegisterShortcut()
    {
        ShortcutBinding binding = ShortcutSettings.Load();
        if (!RegisterHotKey(hotKeySource.Handle, HotKeyId, binding.Modifiers, binding.Key))
            System.Windows.MessageBox.Show(
                $"The shortcut {binding.DisplayName} is already in use. Open Donut Convert from the tray to choose another shortcut.",
                "Donut Convert shortcut unavailable",
                MessageBoxButton.OK,
                MessageBoxImage.Information);
    }

    private void ConfigureShortcut()
    {
        UnregisterHotKey(hotKeySource.Handle, HotKeyId);
        var setup = new ShortcutSetupWindow();
        if (window is not null)
            setup.Owner = window;

        if (setup.ShowDialog() == true)
            RegisterShortcut();
        else
            RegisterShortcut();
    }

    private IntPtr HotKeyHook(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (message == WmHotKey && wParam.ToInt32() == HotKeyId)
        {
            ShowHud();
            handled = true;
        }
        return IntPtr.Zero;
    }

    public void ShowHud()
    {
        if (window is null)
        {
            window = new MainWindow(ConfigureShortcut);
            window.Closed += (_, _) => window = null;
        }

        window.ShowForDrop();
    }

    public void Dispose()
    {
        UnregisterHotKey(hotKeySource.Handle, HotKeyId);
        hotKeySource.RemoveHook(HotKeyHook);
        hotKeySource.Dispose();
        notifyIcon.Visible = false;
        notifyIcon.Dispose();
        window?.Close();
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
}
