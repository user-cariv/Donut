using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;

namespace DonutBlocker.Services;

/// <summary>What the DNS settings of one network adapter looked like before Donut Blocker changed them.</summary>
public sealed class AdapterBackup
{
    public int Index { get; set; }
    /// <summary>The adapter's IPv6 interface index (0 when IPv6 is off). Usually the same as Index.</summary>
    public int Index6 { get; set; }
    public string Name { get; set; } = "";
    public string AdapterId { get; set; } = "";
    /// <summary>Static IPv4 DNS servers, or null when the adapter got its DNS from DHCP.</summary>
    public List<string>? V4 { get; set; }
    /// <summary>Static IPv6 DNS servers, or null when automatic.</summary>
    public List<string>? V6 { get; set; }
    /// <summary>The DNS servers that were actually in use (used as our upstream resolvers).</summary>
    public List<string> Effective { get; set; } = new();
}

public sealed class AppSettings
{
    public bool Protect { get; set; } = true;
    public bool UseStevenBlack { get; set; } = true;
    public bool UseAdGuard { get; set; } = false;
    public List<string> Allowed { get; set; } = new();
    public List<string> Custom { get; set; } = new();
    public string Upstream { get; set; } = "System";
    public bool StartWithWindows { get; set; } = false;
    public bool StartMinimized { get; set; } = false;
    public DateTime ListsUpdated { get; set; }
    public string LastNotifiedUpdateVersion { get; set; } = "";

    /// <summary>True while our DNS (127.0.0.1) is applied to the adapters. Used for crash recovery.</summary>
    public bool DnsActive { get; set; }
    public List<AdapterBackup> Backups { get; set; } = new();

    private static readonly JsonSerializerOptions Options = new() { WriteIndented = true };
    private static readonly object Gate = new();

    public static AppSettings Load(bool required = false)
    {
        try
        {
            AppPaths.Ensure();
            if (File.Exists(AppPaths.Settings))
            {
                var s = JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(AppPaths.Settings));
                return s ?? throw new InvalidDataException("Donut Blocker settings are empty.");
            }
        }
        catch when (!required) { }
        return new AppSettings();
    }

    public void Save(bool required = false)
    {
        lock (Gate)
        {
            try
            {
                AppPaths.Ensure();
                var tmp = AppPaths.Settings + ".tmp";
                File.WriteAllText(tmp, JsonSerializer.Serialize(this, Options));
                File.Move(tmp, AppPaths.Settings, true);
            }
            catch when (!required) { }
        }
    }
}
