using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;

namespace DonutBoost;

public partial class MainWindow
{
    private bool _compactWindowLayout;
    private bool _snapButtonPressed;

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) &&
            HwndSource.FromHwnd(new WindowInteropHelper(this).Handle) is { } source)
        {
            // WPF invokes the latest hook first, ahead of WindowChrome's hit test.
            source.AddHook(HandleSnapButton);
        }
    }

    private nint HandleSnapButton(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        const int nonClientHitTest = 0x0084;
        const int nonClientLeftButtonDown = 0x00A1;
        const int nonClientLeftButtonUp = 0x00A2;
        const int clientLeftButtonUp = 0x0202;
        const int cancelMode = 0x001F;
        const int maximizeButton = 9;

        // HTMAXBUTTON enables Snap Layouts, but routes mouse clicks around the WPF button.
        if (message == nonClientLeftButtonDown)
        {
            _snapButtonPressed = wParam == maximizeButton;
            handled = _snapButtonPressed;
            return 0;
        }

        if (message == nonClientLeftButtonUp)
        {
            bool clicked = _snapButtonPressed && wParam == maximizeButton;
            _snapButtonPressed = false;
            if (clicked)
            {
                handled = true;
                ToggleMaximize();
            }
            return 0;
        }

        if (message is clientLeftButtonUp or cancelMode)
            _snapButtonPressed = false;

        if (message != nonClientHitTest || !MaximizeButton.IsVisible || !MaximizeButton.IsEnabled)
            return 0;

        // WM_NCHITTEST uses signed screen coordinates, including on monitors left of the primary.
        long packed = lParam.ToInt64();
        var screenPoint = new Point(unchecked((short)packed), unchecked((short)(packed >> 16)));
        if (new Rect(MaximizeButton.RenderSize).Contains(MaximizeButton.PointFromScreen(screenPoint)))
        {
            handled = true;
            return maximizeButton;
        }
        return 0;
    }

    private void UpdateWindowLayout()
    {
        bool compact = ActualWidth < 940;
        if (_compactWindowLayout == compact) return;
        _compactWindowLayout = compact;

        DashboardLayout.Margin = compact ? new Thickness(8, 8, 8, 6) : new Thickness(22, 12, 22, 16);
        NavigationWidth.Width = new GridLength(compact ? 54 : 70);
        ConnectionsWidth.Width = compact ? new GridLength(0) : new GridLength(30, GridUnitType.Star);
        CompactConnectionsHeight.Height = compact ? GridLength.Auto : new GridLength(0);
        CompactDashboardViewport.VerticalScrollBarVisibility = compact ? ScrollBarVisibility.Auto : ScrollBarVisibility.Disabled;
        Grid.SetColumn(PreviewConnectionsColumn, compact ? 1 : 2);
        Grid.SetRow(PreviewConnectionsColumn, compact ? 1 : 0);
        PreviewDownloadColumn.Margin = compact ? new Thickness(0, 0, 0, 8) : new Thickness(0, 0, 28, 0);
        RescanConnectionsLabel.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        TitleBarWebsiteButton.Tag = compact ? "Compact" : null;

        Grid.SetColumnSpan(DownloadLinkField, compact ? 4 : 1);
        DownloadLinkField.Margin = compact ? new Thickness(0, 0, 0, 6) : new Thickness(0);
        int buttonRow = compact ? 1 : 0;
        Grid.SetRow(PasteDownloadButton, buttonRow);
        Grid.SetRow(TorrentDownloadButton, buttonRow);
        Grid.SetRow(StartBoostButton, buttonRow);
        StartBoostButton.MinWidth = compact ? 110 : 155;
    }
}
