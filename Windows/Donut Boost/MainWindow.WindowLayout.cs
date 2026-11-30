using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;

namespace DonutBoost;

public partial class MainWindow
{
    private bool _compactWindowLayout;

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) &&
            HwndSource.FromHwnd(new WindowInteropHelper(this).Handle) is { } source)
        {
            // WPF invokes the latest hook first, ahead of WindowChrome's hit test.
            source.AddHook(HitTestSnapButton);
        }
    }

    private nint HitTestSnapButton(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        const int nonClientHitTest = 0x0084;
        const int maximizeButton = 9;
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
