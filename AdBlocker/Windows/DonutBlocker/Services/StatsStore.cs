using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace DonutBlocker.Services;

public sealed class StatsData
{
    public long Total { get; set; }
    public long Queries { get; set; }
    public string DayKey { get; set; } = "";
    public long Today { get; set; }
    public Dictionary<string, long> History { get; set; } = new();
    public Dictionary<string, long> Top { get; set; } = new();
}

public sealed class StatsStore
{
    private readonly object _lock = new();
    private StatsData _data = new();
    private bool _dirty;

    public StatsStore()
    {
        try
        {
            if (File.Exists(AppPaths.Stats))
                _data = JsonSerializer.Deserialize<StatsData>(File.ReadAllText(AppPaths.Stats)) ?? new StatsData();
        }
        catch { }
    }

    private void RollDay()
    {
        var key = DateTime.Now.ToString("yyyy-MM-dd");
        if (_data.DayKey != key)
        {
            _data.DayKey = key;
            _data.Today = 0;
        }
    }

    public void AddQuery()
    {
        lock (_lock)
        {
            _data.Queries++;
            _dirty = true;
        }
    }

    public void AddBlocked(string domain)
    {
        lock (_lock)
        {
            RollDay();
            _data.Total++;
            _data.Today++;
            _data.History.TryGetValue(_data.DayKey, out var h);
            _data.History[_data.DayKey] = h + 1;
            _data.Top.TryGetValue(domain, out var t);
            _data.Top[domain] = t + 1;

            if (_data.Top.Count > 600)
            {
                _data.Top = _data.Top.OrderByDescending(kv => kv.Value).Take(300)
                    .ToDictionary(kv => kv.Key, kv => kv.Value);
            }
            if (_data.History.Count > 60)
            {
                foreach (var old in _data.History.Keys.OrderBy(k => k).Take(_data.History.Count - 60).ToList())
                    _data.History.Remove(old);
            }
            _dirty = true;
        }
    }

    public (long Today, long Total, long Queries) Snapshot()
    {
        lock (_lock)
        {
            RollDay();
            return (_data.Today, _data.Total, _data.Queries);
        }
    }

    public void Save()
    {
        string json;
        lock (_lock)
        {
            if (!_dirty) return;
            _dirty = false;
            json = JsonSerializer.Serialize(_data);
        }
        try
        {
            AppPaths.Ensure();
            File.WriteAllText(AppPaths.Stats, json);
        }
        catch { }
    }
}
