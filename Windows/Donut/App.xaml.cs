using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows;

namespace Donut;

public partial class App : System.Windows.Application
{
    private TrayApplicationContext? tray;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        if (e.Args.Contains("--uninstall", StringComparer.OrdinalIgnoreCase))
        {
            StopInstalledInstances();
            Shutdown();
            return;
        }

        tray = new TrayApplicationContext();
        if (!ShortcutSettings.Exists)
        {
            var setup = new ShortcutSetupWindow();
            if (setup.ShowDialog() != true)
                ShortcutSettings.Save(ShortcutSettings.Default);
        }

        tray.RegisterShortcut();
    }

    private static void StopInstalledInstances()
    {
        string? installedExe = Environment.ProcessPath;
        if (!string.Equals(Path.GetFileName(installedExe), "Donut.exe", StringComparison.OrdinalIgnoreCase))
            return;

        using var current = Process.GetCurrentProcess();
        foreach (var process in Process.GetProcessesByName(current.ProcessName))
        {
            using (process)
            {
                try
                {
                    if (process.Id == current.Id ||
                        !string.Equals(process.MainModule?.FileName, installedExe, StringComparison.OrdinalIgnoreCase))
                        continue;

                    process.Kill();
                    process.WaitForExit(5000);
                }
                catch (Exception ex) when (ex is InvalidOperationException or Win32Exception)
                {
                    // The process may have already exited. Setup can defer locked file removal to restart.
                }
            }
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        tray?.Dispose();
        base.OnExit(e);
    }
}
