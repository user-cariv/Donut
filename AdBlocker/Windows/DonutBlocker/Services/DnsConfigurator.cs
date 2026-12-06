using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Microsoft.Win32;

namespace DonutBlocker.Services;

/// <summary>Points the DNS of your network adapters at Donut Blocker, and puts everything back afterwards.</summary>
/// <remarks>
/// This runs with administrator rights, but settings.json is a normal user file. So nothing read from it is
/// trusted: every address is re-parsed as a real IP address of the right kind, and every adapter number must
/// belong to an adapter that exists right now, before it is ever put into a netsh command.
/// </remarks>
public static class DnsConfigurator
{
    private static bool IsLoop(string a) => a == "127.0.0.1" || a == "::1";

    private static bool IsCandidate(NetworkInterface n)
    {
        if (n.OperationalStatus != OperationalStatus.Up) return false;
        switch (n.NetworkInterfaceType)
        {
            case NetworkInterfaceType.Ethernet:
            case NetworkInterfaceType.GigabitEthernet:
            case NetworkInterfaceType.FastEthernetT:
            case NetworkInterfaceType.FastEthernetFx:
            case NetworkInterfaceType.Wireless80211:
                break;
            default:
                return false;
        }
        var name = n.Name + " " + n.Description;
        foreach (var skip in new[] { "vEthernet", "VMware", "VirtualBox", "Hyper-V", "Loopback", "TAP-", "Bluetooth" })
            if (name.Contains(skip, StringComparison.OrdinalIgnoreCase)) return false;
        return true;
    }

    /// <summary>Returns a clean address of the wanted family, or null if the text isn't one.</summary>
    private static string? SafeIp(string? text, AddressFamily family)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        if (!IPAddress.TryParse(text.Trim(), out var ip) || ip.AddressFamily != family) return null;
        if (family == AddressFamily.InterNetworkV6) ip.ScopeId = 0;
        return ip.ToString();
    }

    private static List<string>? CleanList(List<string>? servers, AddressFamily family)
    {
        if (servers == null) return null;
        var clean = servers.Select(s => SafeIp(s, family)).Where(s => s != null).Select(s => s!).Distinct().Take(8).ToList();
        return clean.Count == 0 ? null : clean;
    }

    private static List<string>? ReadStatic(string guid, bool v6)
    {
        try
        {
            var path = @"SYSTEM\CurrentControlSet\Services\" + (v6 ? "Tcpip6" : "Tcpip") + @"\Parameters\Interfaces\" + guid;
            using var key = Registry.LocalMachine.OpenSubKey(path);
            var value = key?.GetValue("NameServer") as string;
            if (string.IsNullOrWhiteSpace(value)) return null;
            var list = value.Split(new[] { ',', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries).ToList();
            return CleanList(list, v6 ? AddressFamily.InterNetworkV6 : AddressFamily.InterNetwork);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>The interface numbers that exist right now: (IPv4 numbers, IPv6 numbers).</summary>
    private static (HashSet<int> V4, HashSet<int> V6) LiveIndexes()
    {
        var v4 = new HashSet<int>();
        var v6 = new HashSet<int>();
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces())
        {
            try
            {
                var props = n.GetIPProperties();
                v4.Add(props.GetIPv4Properties().Index);
            }
            catch { }
            try
            {
                var props = n.GetIPProperties();
                v6.Add(props.GetIPv6Properties().Index);
            }
            catch { }
        }
        return (v4, v6);
    }

    /// <summary>Remembers the current DNS settings of every active adapter we haven't seen yet.</summary>
    public static void Prepare(AppSettings s)
    {
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces())
        {
            try
            {
                if (!IsCandidate(n)) continue;
                var props = n.GetIPProperties();
                int index = props.GetIPv4Properties().Index;
                int index6 = 0;
                try { index6 = props.GetIPv6Properties().Index; } catch { }
                var dns = props.DnsAddresses.Select(a => a.ToString()).ToList();

                var existing = s.Backups.FirstOrDefault(b => b.Index == index);
                if (existing != null)
                {
                    if (dns.Count > 0 && !dns.Any(IsLoop)) existing.Effective = dns;
                    if (existing.Index6 == 0) existing.Index6 = index6;
                    continue;
                }
                if (dns.Any(IsLoop)) continue;            // already points at loopback; not ours to manage

                s.Backups.Add(new AdapterBackup
                {
                    Index = index,
                    Index6 = index6,
                    Name = n.Name,
                    AdapterId = n.Id,
                    V4 = ReadStatic(n.Id, false),
                    V6 = ReadStatic(n.Id, true),
                    Effective = dns
                });
            }
            catch
            {
                // adapters without IPv4 and similar oddities are skipped
            }
        }
    }

    public static void ApplyAll(AppSettings s)
    {
        var (live4, live6) = LiveIndexes();
        // Recovery needs the original values even if the process exits mid-change.
        s.DnsActive = true;
        s.Save(required: true);
        foreach (var b in s.Backups)
        {
            if (live4.Contains(b.Index) && b.Index > 0)
                Netsh($"interface ipv4 set dnsservers name={b.Index} source=static address=127.0.0.1 validate=no");
            if (b.Index6 > 0 && live6.Contains(b.Index6))
                Netsh($"interface ipv6 set dnsservers name={b.Index6} source=static address=::1 validate=no");
        }
        FlushDns();
    }

    public static void RestoreAll(AppSettings s)
    {
        var (live4, live6) = LiveIndexes();
        var adapterIds = NetworkInterface.GetAllNetworkInterfaces().Select(n => n.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var b in s.Backups.ToArray())
        {
            if (!string.IsNullOrEmpty(b.AdapterId) && !adapterIds.Contains(b.AdapterId))
                continue;
            if (b.Index > 0 && live4.Contains(b.Index))
                RestoreFamily(b.Index, "ipv4", CleanList(b.V4, AddressFamily.InterNetwork));
            int i6 = b.Index6;
            if (i6 > 0 && live6.Contains(i6))
                RestoreFamily(i6, "ipv6", CleanList(b.V6, AddressFamily.InterNetworkV6));
        }
        s.Backups.Clear();
        s.DnsActive = false;
        s.Save(required: true);
        FlushDns();
    }

    // "servers" has already been through CleanList, so every entry is a real address.
    private static void RestoreFamily(int index, string family, List<string>? servers)
    {
        if (servers == null || servers.Count == 0)
        {
            Netsh($"interface {family} set dnsservers name={index} source=dhcp");
            return;
        }
        Netsh($"interface {family} set dnsservers name={index} source=static address={servers[0]} validate=no");
        for (int i = 1; i < servers.Count; i++)
            Netsh($"interface {family} add dnsservers name={index} address={servers[i]} index={i + 1} validate=no");
    }

    public static void FlushDns()
    {
        try { Run("ipconfig.exe", "/flushdns"); }
        catch { } // DNS settings are already applied; flushing the cache is best effort.
    }

    private static void Netsh(string args) => Run("netsh.exe", args);

    private static void Run(string file, string args)
    {
        var psi = new ProcessStartInfo(System.IO.Path.Combine(Environment.SystemDirectory, file), args)
        {
            CreateNoWindow = true,
            UseShellExecute = false
        };
        using var p = Process.Start(psi) ?? throw new InvalidOperationException($"Could not start {file}.");
        if (!p.WaitForExit(10000))
        {
            p.Kill();
            throw new TimeoutException($"{file} did not finish.");
        }
        if (p.ExitCode != 0) throw new InvalidOperationException($"{file} could not change the DNS configuration.");
    }
}
