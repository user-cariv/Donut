using System.IO;

namespace DonutBoost.Engine;

internal static class UpdateNotificationState
{
    private static readonly string StateDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "DonutBoost");
    private static readonly string StatePath = Path.Combine(StateDirectory, "last-update-notification.txt");

    internal static bool WasAlreadyNotified(string version)
    {
        string? lastNotified = File.Exists(StatePath) ? File.ReadAllText(StatePath).Trim() : null;
        if (string.Equals(lastNotified, version, StringComparison.OrdinalIgnoreCase))
            return true;

        Directory.CreateDirectory(StateDirectory);
        string temporaryPath = StatePath + ".tmp";
        File.WriteAllText(temporaryPath, version);
        File.Move(temporaryPath, StatePath, true);
        return false;
    }
}
