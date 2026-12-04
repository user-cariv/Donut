using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;

namespace WinIsland;

/// <summary>Watches master volume and adjusts the active media app's audio sessions.</summary>
public sealed class VolumeService : IDisposable
{
    private const int ErrorInsufficientBuffer = 122;
    private MMDeviceEnumerator? _enumerator;
    private MMDevice? _device;
    private float _lastVol = -1;
    private bool _lastMuted;

    /// <summary>Raised on a background thread: (volume 0..1, muted).</summary>
    public event Action<float, bool>? Changed;

    public bool Init()
    {
        try
        {
            _enumerator = new MMDeviceEnumerator();
            _device = _enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
            _lastVol = _device.AudioEndpointVolume.MasterVolumeLevelScalar;
            _lastMuted = _device.AudioEndpointVolume.Mute;
            _device.AudioEndpointVolume.OnVolumeNotification += OnNotify;
            return true;
        }
        catch { return false; }
    }

    private void OnNotify(AudioVolumeNotificationData data)
    {
        if (Math.Abs(data.MasterVolume - _lastVol) < 0.001f && data.Muted == _lastMuted) return;
        _lastVol = data.MasterVolume;
        _lastMuted = data.Muted;
        Changed?.Invoke(data.MasterVolume, data.Muted);
    }

    public bool TryNudgeAppVolume(string appUserModelId, float delta, out float volume, out bool muted, out string error)
    {
        volume = 0;
        muted = false;
        error = "";

        if (_enumerator == null)
        {
            error = "Audio devices are not available.";
            return false;
        }

        bool matched = false;
        try
        {
            foreach (var device in _enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
            {
                using (device)
                using (var manager = device.AudioSessionManager)
                {
                    for (int i = 0; i < manager.Sessions.Count; i++)
                    {
                        using var session = manager.Sessions[i];
                        if (session.State != AudioSessionState.AudioSessionStateActive
                            || !MatchesApp(session.GetProcessID, appUserModelId))
                            continue;

                        using var appVolume = session.SimpleAudioVolume;
                        appVolume.Volume = Math.Clamp(appVolume.Volume + delta, 0f, 1f);
                        volume = appVolume.Volume;
                        muted = appVolume.Mute;
                        matched = true;
                    }
                }
            }
        }
        catch (COMException ex)
        {
            error = $"Could not change the app's audio session: {ex.Message}";
            return false;
        }
        catch (InvalidOperationException ex)
        {
            error = $"Could not change the app's audio session: {ex.Message}";
            return false;
        }
        catch (UnauthorizedAccessException ex)
        {
            error = $"Could not access the app's audio session: {ex.Message}";
            return false;
        }

        if (!matched)
            error = "No active Windows audio session matched the media app.";
        return matched;
    }

    private static bool MatchesApp(uint processId, string appUserModelId)
    {
        if (processId == 0 || string.IsNullOrWhiteSpace(appUserModelId)) return false;

        try
        {
            using var process = Process.GetProcessById((int)processId);
            string processName = Normalize(process.ProcessName);
            string packageFamily = appUserModelId.Split('!')[0];
            string sourceName = Normalize(packageFamily);
            if (string.IsNullOrEmpty(processName) || string.IsNullOrEmpty(sourceName))
                return false;

            if (sourceName.Contains(processName, StringComparison.Ordinal)
                || processName.Contains(sourceName, StringComparison.Ordinal))
                return true;

            if (sourceName.Contains("edge", StringComparison.Ordinal) && processName == "msedge")
                return true;

            return appUserModelId.Contains('!')
                && MatchesPackageFamily(process, packageFamily);
        }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (Win32Exception) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    private static string Normalize(string value) =>
        string.Concat(value.Where(char.IsLetterOrDigit)).ToLowerInvariant();

    private static bool MatchesPackageFamily(Process process, string expectedFamily)
    {
        uint length = 0;
        if (GetPackageFamilyName(process.Handle, ref length, null) != ErrorInsufficientBuffer || length == 0)
            return false;

        var family = new StringBuilder((int)length);
        return GetPackageFamilyName(process.Handle, ref length, family) == 0
            && string.Equals(family.ToString(), expectedFamily, StringComparison.OrdinalIgnoreCase);
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetPackageFamilyName(IntPtr process, ref uint packageFamilyNameLength, StringBuilder? packageFamilyName);

    public void Dispose()
    {
        try
        {
            if (_device != null) _device.AudioEndpointVolume.OnVolumeNotification -= OnNotify;
            _device?.Dispose();
            _enumerator?.Dispose();
        }
        catch { }
    }
}
