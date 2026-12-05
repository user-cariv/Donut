using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace WinIsland;

internal static class Native
{
    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOOLWINDOW = 0x00000080;   // hide from Alt+Tab
    private const long WS_EX_NOACTIVATE = 0x08000000;   // clicking the island never steals focus
    private static readonly IntPtr HWND_TOPMOST = new(-1);
    private const uint SWP_NOSIZE = 0x0001, SWP_NOMOVE = 0x0002, SWP_NOACTIVATE = 0x0010;

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

    [DllImport("shell32.dll")]
    private static extern int SHQueryUserNotificationState(out int state);

    [StructLayout(LayoutKind.Sequential)]
    private struct SYSTEM_POWER_STATUS
    {
        public byte ACLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public int BatteryLifeTime;
        public int BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);

    public static void MakeOverlay(Window w)
    {
        var h = new WindowInteropHelper(w).Handle;
        long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
        SetWindowLongPtr(h, GWL_EXSTYLE, (IntPtr)(ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE));
    }

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int width, int height);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern int SetWindowRgn(IntPtr window, IntPtr region, bool redraw);

    public static bool SetOverlayRegion(Window window, int left, int top, int right, int bottom, int diameter)
    {
        var region = CreateRoundRectRgn(left, top, right, bottom, diameter, diameter);
        if (region == IntPtr.Zero) return false;

        // Windows takes ownership of the region on success.
        if (SetWindowRgn(new WindowInteropHelper(window).Handle, region, true) != 0) return true;
        DeleteObject(region);
        return false;
    }

    /// <summary>Re-assert "always on top" (other topmost windows can push us down).</summary>
    public static void KeepOnTop(Window w)
    {
        var h = new WindowInteropHelper(w).Handle;
        SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }

    /// <summary>True while a fullscreen video/game/presentation is running.</summary>
    public static bool FullscreenAppActive()
    {
        if (SHQueryUserNotificationState(out int s) != 0) return false;
        return s == 2 || s == 3 || s == 4; // BUSY, RUNNING_D3D_FULL_SCREEN, PRESENTATION_MODE
    }

    /// <summary>Battery info. hasBattery is false on desktop PCs.</summary>
    public static (bool hasBattery, bool plugged, int percent) GetPower()
    {
        if (!GetSystemPowerStatus(out var s)) return (false, false, 0);
        bool has = s.BatteryFlag != 255 && (s.BatteryFlag & 128) == 0;
        int pct = s.BatteryLifePercent == 255 ? 0 : s.BatteryLifePercent;
        return (has, s.ACLineStatus == 1, pct);
    }
}
