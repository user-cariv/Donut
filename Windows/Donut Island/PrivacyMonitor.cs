using System.Windows.Threading;
using Microsoft.Win32;

namespace WinIsland;

/// <summary>
/// Detects when any app is using the microphone or camera, by reading the same
/// Windows privacy registry keys that drive the system's own mic/camera indicator.
/// </summary>
public sealed class PrivacyMonitor
{
    private const string Root = @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\";
    private readonly DispatcherTimer _timer = new() { Interval = TimeSpan.FromMilliseconds(1500) };

    public bool MicActive { get; private set; }
    public bool CameraActive { get; private set; }
    public event Action? Changed;

    public void Start()
    {
        _timer.Tick += (_, _) => Poll();
        _timer.Start();
        Poll();
    }

    private void Poll()
    {
        bool mic = IsInUse("microphone");
        bool cam = IsInUse("webcam");
        if (mic == MicActive && cam == CameraActive) return;
        MicActive = mic;
        CameraActive = cam;
        Changed?.Invoke();
    }

    private static bool IsInUse(string capability)
    {
        try
        {
            using var root = Registry.CurrentUser.OpenSubKey(Root + capability);
            if (root == null) return false;
            if (AnyActive(root)) return true;
            using var nonPackaged = root.OpenSubKey("NonPackaged");
            return nonPackaged != null && AnyActive(nonPackaged);
        }
        catch { return false; }
    }

    // An app is using the device while LastUsedTimeStart > 0 and LastUsedTimeStop == 0
    private static bool AnyActive(RegistryKey parent)
    {
        foreach (var name in parent.GetSubKeyNames())
        {
            if (name == "NonPackaged") continue;
            using var k = parent.OpenSubKey(name);
            if (k == null) continue;
            if (k.GetValue("LastUsedTimeStart") is long start &&
                k.GetValue("LastUsedTimeStop") is long stop &&
                start > 0 && stop == 0)
                return true;
        }
        return false;
    }
}
