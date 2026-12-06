using System;
using System.Collections.Generic;

namespace DonutBlocker.Services;

/// <summary>Decides whether a domain (or any parent domain of it) is blocked.</summary>
public sealed class BlockEngine
{
    /// <summary>
    /// Never blocked by a downloaded list, so a bad or hacked list can't cut off Windows Update,
    /// the "connected to the internet" check, Microsoft sign-in, or Donut Blocker's own list and update downloads.
    /// (Domains you add yourself under "Always block" still win.)
    /// </summary>
    private static readonly HashSet<string> NeverBlock = new(StringComparer.Ordinal)
    {
        "msftconnecttest.com", "msftncsi.com", "windowsupdate.com", "update.microsoft.com",
        "delivery.mp.microsoft.com", "login.live.com", "login.microsoftonline.com",
        "github.com", "githubusercontent.com", "adguardteam.github.io", "easylist.to"
    };

    private volatile HashSet<string> _blocked = new(StringComparer.Ordinal);
    private volatile HashSet<string> _allowed = new(StringComparer.Ordinal);
    private volatile HashSet<string> _custom = new(StringComparer.Ordinal);

    public volatile bool Enabled = true;

    public int Count => _blocked.Count + _custom.Count;

    public void Set(HashSet<string> blocked, HashSet<string> allowed, HashSet<string> custom)
    {
        _blocked = blocked;
        _allowed = allowed;
        _custom = custom;
    }

    public bool IsBlocked(string name)
    {
        if (!Enabled || string.IsNullOrEmpty(name)) return false;

        var allowed = _allowed;
        bool exempt = false;
        var n = name;
        while (true)
        {
            if (allowed.Contains(n)) return false;
            if (NeverBlock.Contains(n)) exempt = true;
            int dot = n.IndexOf('.');
            if (dot < 0) break;
            n = n.Substring(dot + 1);
        }

        var blocked = _blocked;
        var custom = _custom;
        n = name;
        while (true)
        {
            if (custom.Contains(n)) return true;
            if (!exempt && blocked.Contains(n)) return true;
            int dot = n.IndexOf('.');
            if (dot < 0) break;
            n = n.Substring(dot + 1);
        }
        return false;
    }

    /// <summary>Cleans a user-typed list of domains (one per line).</summary>
    public static HashSet<string> Normalize(IEnumerable<string> lines)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        foreach (var raw in lines)
        {
            var d = raw.Trim().ToLowerInvariant();
            if (d.Length == 0 || d[0] == '#' || d[0] == '!') continue;
            if (d.StartsWith("http://")) d = d.Substring(7);
            if (d.StartsWith("https://")) d = d.Substring(8);
            if (d.StartsWith("||")) d = d.Substring(2);
            if (d.StartsWith("*.")) d = d.Substring(2);
            int cut = d.IndexOfAny(new[] { '/', '^', '$', ':' });
            if (cut >= 0) d = d.Substring(0, cut);
            if (d.StartsWith("www.")) d = d.Substring(4);
            if (d.Length >= 3 && d.Contains('.')) set.Add(d);
        }
        return set;
    }
}
