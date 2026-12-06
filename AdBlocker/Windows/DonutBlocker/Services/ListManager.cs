using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading.Tasks;

namespace DonutBlocker.Services;

public static class ListManager
{
    public sealed record ListDef(string Id, string Name, string Url);

    public static readonly ListDef[] Remote =
    {
        new("stevenblack", "StevenBlack hosts", "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"),
        new("adguard", "AdGuard DNS filter", "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt"),
    };

    private static readonly HttpClient Http = CreateHttp();

    private static HttpClient CreateHttp()
    {
        var c = new HttpClient { Timeout = TimeSpan.FromSeconds(60), MaxResponseContentBufferSize = 64L * 1024 * 1024 };
        c.DefaultRequestHeaders.UserAgent.ParseAdd("DonutBlocker/1.0");
        return c;
    }

    public static string FileFor(string id) => Path.Combine(AppPaths.Lists, id + ".txt");

    public static async Task<(int Ok, int Failed)> UpdateAsync(IEnumerable<string> ids)
    {
        AppPaths.Ensure();
        int ok = 0, failed = 0;
        foreach (var id in ids)
        {
            var def = Remote.FirstOrDefault(r => r.Id == id);
            if (def == null) continue;
            try
            {
                var text = await Http.GetStringAsync(def.Url);
                if (text.Length < 1000) throw new InvalidDataException("list looks empty");
                var tmp = FileFor(id) + ".tmp";
                await File.WriteAllTextAsync(tmp, text);
                File.Move(tmp, FileFor(id), true);
                ok++;
            }
            catch
            {
                failed++;
            }
        }
        return (ok, failed);
    }

    public static HashSet<string> LoadDomains(AppSettings s)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        foreach (var d in BuiltIn.Domains) set.Add(d);

        var ids = new List<string>();
        if (s.UseStevenBlack) ids.Add("stevenblack");
        if (s.UseAdGuard) ids.Add("adguard");

        foreach (var id in ids)
        {
            var file = FileFor(id);
            if (!File.Exists(file)) continue;
            try
            {
                foreach (var line in File.ReadLines(file))
                {
                    var d = ParseLine(line);
                    if (d != null) set.Add(d);
                }
            }
            catch { }
        }
        return set;
    }

    private static readonly HashSet<string> Ignore = new(StringComparer.Ordinal)
    {
        "localhost", "localhost.localdomain", "broadcasthost", "local", "0.0.0.0",
        "ip6-localhost", "ip6-loopback", "ip6-localnet", "ip6-mcastprefix",
        "ip6-allnodes", "ip6-allrouters", "ip6-allhosts"
    };

    /// <summary>Understands hosts files ("0.0.0.0 domain"), AdGuard/ABP rules ("||domain^") and plain domains.</summary>
    private static string? ParseLine(string line)
    {
        line = line.Trim();
        if (line.Length == 0 || line[0] == '#' || line[0] == '!' || line[0] == '[') return null;

        int hash = line.IndexOf('#');
        if (hash > 0) line = line.Substring(0, hash).Trim();

        string domain;
        if (line.StartsWith("||"))
        {
            int end = line.IndexOfAny(new[] { '^', '$', '/', '*' });
            if (end < 0) end = line.Length;
            else if (line[end] != '^') return null;      // wildcards and paths are not DNS rules
            domain = line.Substring(2, end - 2);
        }
        else
        {
            var parts = line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length >= 2 && (parts[0] == "0.0.0.0" || parts[0] == "127.0.0.1" || parts[0] == "::"))
                domain = parts[1];
            else if (parts.Length == 1)
                domain = parts[0];
            else
                return null;
        }

        domain = domain.ToLowerInvariant();
        return IsValidDomain(domain) ? domain : null;
    }

    private static bool IsValidDomain(string d)
    {
        if (d.Length < 4 || d.Length > 253 || d.IndexOf('.') < 0) return false;
        if (Ignore.Contains(d)) return false;
        bool hasLetter = false;
        foreach (char c in d)
        {
            bool letter = c >= 'a' && c <= 'z';
            if (letter) hasLetter = true;
            if (!(letter || (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_')) return false;
        }
        return hasLetter;
    }
}
