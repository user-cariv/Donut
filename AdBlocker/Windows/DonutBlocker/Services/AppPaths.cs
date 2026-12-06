using System;
using System.IO;

namespace DonutBlocker.Services;

public static class AppPaths
{
    public static readonly string Root = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DonutBlocker");

    public static string Lists => Path.Combine(Root, "lists");
    public static string Settings => Path.Combine(Root, "settings.json");
    public static string Stats => Path.Combine(Root, "stats.json");

    public static void Ensure()
    {
        Directory.CreateDirectory(Root);
        Directory.CreateDirectory(Lists);
    }
}
