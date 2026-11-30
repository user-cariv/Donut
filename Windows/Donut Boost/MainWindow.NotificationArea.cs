using System.Drawing;
using System.IO;
using Microsoft.Win32;
using Forms = System.Windows.Forms;

namespace DonutBoost;

public partial class MainWindow
{
    private Forms.NotifyIcon? _notificationIcon;
    private Forms.ContextMenuStrip? _notificationMenu;
    private Icon? _notificationGlyph;
    private Forms.ToolStripMenuItem? _trayMergeStatus;
    private string? _mergeTrayReport;
    private const string StartupKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    internal void HideToNotificationArea()
    {
        if (EnsureNotificationArea()) Hide();
        else if (!IsVisible) Show();
    }

    internal bool EnsureNotificationArea()
    {
        try
        {
            if (_notificationIcon is null)
            {
                _notificationGlyph = System.Drawing.Icon.ExtractAssociatedIcon(
                    Path.Combine(AppContext.BaseDirectory, "DonutBoost.exe")) ?? (Icon)SystemIcons.Application.Clone();
                _notificationMenu = new Forms.ContextMenuStrip();
                _trayMergeStatus = new Forms.ToolStripMenuItem("Starting System Merge") { Enabled = false };
                _notificationMenu.Items.Add(_trayMergeStatus);
                var links = new Forms.ToolStripMenuItem("Connection details");
                _notificationMenu.Items.Add(links);
                var startup = new Forms.ToolStripMenuItem("Open tray at Windows sign-in");
                startup.Click += (_, _) => SetTrayStartup(!startup.Checked);
                _notificationMenu.Items.Add(startup);
                _notificationMenu.Items.Add(new Forms.ToolStripSeparator());
                _notificationMenu.Items.Add("Open Donut Boost", null, (_, _) => RestoreFromBackground());
                _notificationMenu.Items.Add("Exit Donut Boost", null, (_, _) => Close());
                _notificationMenu.Opening += (_, _) =>
                {
                    UpdateTrayMergeStatus();
                    startup.Checked = ReadTrayStartup();
                    foreach (var item in links.DropDownItems.Cast<Forms.ToolStripItem>().ToArray())
                    {
                        links.DropDownItems.Remove(item);
                        item.Dispose();
                    }
                    var details = _mergeTrayReport?.Split('\n').Skip(1).ToArray();
                    if (details is { Length: > 0 })
                    {
                        foreach (string detail in details)
                            links.DropDownItems.Add(new Forms.ToolStripMenuItem(detail) { Enabled = false });
                    }
                    else
                    {
                        foreach (var adapter in _bondingManager.Adapters.Where(adapter => adapter.IsOnline))
                            links.DropDownItems.Add(new Forms.ToolStripMenuItem($"{adapter.PreviewDisplayName} · {adapter.SpeedMbps:F1} Mbps received") { Enabled = false });
                    }
                    links.Enabled = links.DropDownItems.Count > 0;
                };
                _notificationIcon = new Forms.NotifyIcon
                {
                    Icon = _notificationGlyph,
                    Text = "Donut Boost is running in the background",
                    ContextMenuStrip = _notificationMenu,
                    Visible = true
                };
                _notificationIcon.MouseDoubleClick += (_, args) =>
                {
                    if (args.Button == Forms.MouseButtons.Left) RestoreFromBackground();
                };
            }

            return true;
        }
        catch (Exception ex)
        {
            DisposeNotificationArea();
            OnLogReceived($"Could not open the notification area: {ex.Message}");
            return false;
        }
    }

    private void UpdateTrayMergeStatus()
    {
        string message = _mergeTrayReport?.Split('\n', 2)[0] ?? "Starting System Merge";
        SystemMergeStatus.Text = message;
        SystemMergeStatus.ToolTip = _mergeTrayReport ?? message;
        if (_trayMergeStatus is { } status) status.Text = message;
        if (_notificationIcon is { } icon) icon.Text = message.Length > 63 ? message[..63] : message;
    }

    private static bool ReadTrayStartup()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(StartupKey);
            return key?.GetValue("DonutBoost") is string command && command.EndsWith(" --tray", StringComparison.Ordinal);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return false;
        }
    }

    private void SetTrayStartup(bool enabled)
    {
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(StartupKey);
            if (enabled && Environment.ProcessPath is { } executable)
                key.SetValue("DonutBoost", $"\"{executable}\" --tray");
            else if (!enabled)
                key.DeleteValue("DonutBoost", throwOnMissingValue: false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            RestoreFromBackground();
            OnLogReceived($"Could not change sign-in startup: {ex.Message}");
        }
    }

    internal void RestoreFromBackground()
    {
        if (_windowClosed) return;
        if (!IsVisible) Show();
        if (WindowState == System.Windows.WindowState.Minimized)
            WindowState = System.Windows.WindowState.Normal;
        Activate();
    }

    private void DisposeNotificationArea()
    {
        _notificationIcon?.Dispose();
        _notificationIcon = null;
        _notificationMenu?.Dispose();
        _notificationMenu = null;
        _trayMergeStatus = null;
        _notificationGlyph?.Dispose();
        _notificationGlyph = null;
    }
}
