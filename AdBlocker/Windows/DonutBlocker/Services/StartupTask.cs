using System;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace DonutBlocker.Services;

/// <summary>
/// "Start with Windows". A normal Run-key entry would show a UAC prompt at every sign-in because the app
/// needs administrator rights, so we use a scheduled task that runs elevated without prompting.
/// </summary>
public static class StartupTask
{
    private const string TaskName = "Donut Blocker";

    /// <summary>
    /// An elevated task that launches a file from a folder normal programs can write to would let any
    /// program take over administrator rights. So it is only allowed for the installed copy in Program Files.
    /// </summary>
    public static bool IsInstalledLocation()
    {
        var exe = Environment.ProcessPath;
        if (string.IsNullOrEmpty(exe)) return false;
        foreach (var folder in new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86)
        })
        {
            if (folder.Length == 0) continue;
            var prefix = Path.GetFullPath(folder).TrimEnd('\\') + "\\";
            if (Path.GetFullPath(exe).StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    /// <returns>False when it could not be enabled (not installed in Program Files).</returns>
    public static bool Set(bool enabled)
    {
        string script;
        if (enabled)
        {
            if (!IsInstalledLocation()) return false;
            var exe = (Environment.ProcessPath ?? "").Replace("'", "''");
            script =
                "$a = New-ScheduledTaskAction -Execute '" + exe + "' -Argument '--minimized'; " +
                "$t = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME; " +
                "$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest; " +
                "$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero); " +
                "Register-ScheduledTask -TaskName '" + TaskName + "' -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null";
        }
        else
        {
            script = "Unregister-ScheduledTask -TaskName '" + TaskName + "' -Confirm:$false -ErrorAction SilentlyContinue";
        }
        RunPowerShell(script);
        return true;
    }

    private static void RunPowerShell(string script)
    {
        try
        {
            var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -EncodedCommand " + encoded)
            {
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using var p = Process.Start(psi);
            if (p == null) return;
            p.StandardOutput.ReadToEnd();
            p.StandardError.ReadToEnd();
            p.WaitForExit(20000);
        }
        catch
        {
            // best effort
        }
    }
}
