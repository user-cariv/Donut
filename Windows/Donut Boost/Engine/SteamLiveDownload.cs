using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows.Automation;

namespace DonutBoost.Engine;

internal static class SteamLiveDownload
{
    internal sealed record Sample(string Size, double Percent, string? Rate, string? Eta);

    private const string Amount = @"(?<amount>[\d.,\s]+)\s*(?<unit>[KMGT]?i?[BO]|[КМГТ]?Б)";
    private static readonly Regex Transfer = new($@"(?<![\d.,])(?<current>{Amount})\s*/\s*(?<total>{Amount})\s*$", RegexOptions.IgnoreCase);
    private static readonly Regex NetworkRate = new(@"^(?:Network\s+)?(?<rate>[\d.,]+\s*(?:[KMGT]?bps|[KMGT]?B/s))$", RegexOptions.IgnoreCase);
    private static readonly Regex Remaining = new(@"(?<![\d:])(?<eta>\d{1,3}:\d{2}(?::\d{2})?)(?![\d:])");

    internal static Sample? Read(string gameName, long expectedTotal)
    {
        var processes = Process.GetProcessesByName("steam").Concat(Process.GetProcessesByName("steamwebhelper")).ToArray();
        try
        {
            var conditions = processes.Select(process =>
                (Condition)new PropertyCondition(AutomationElement.ProcessIdProperty, process.Id)).ToArray();
            if (conditions.Length == 0) return null;
            var windows = AutomationElement.RootElement.FindAll(TreeScope.Children,
                conditions.Length == 1 ? conditions[0] : new OrCondition(conditions));
            var title = new PropertyCondition(AutomationElement.NameProperty, gameName, PropertyConditionFlags.IgnoreCase);
            var text = new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.HeaderItem));
            foreach (AutomationElement window in windows)
            {
                if (window.Current.IsOffscreen) continue;
                foreach (AutomationElement heading in window.FindAll(TreeScope.Descendants, title))
                {
                    if (heading.Current.IsOffscreen) continue;
                    var container = TreeWalker.ControlViewWalker.GetParent(heading);
                    for (int depth = 0; depth < 5 && container is not null; depth++)
                    {
                        var type = container.Current.ControlType;
                        if (type == ControlType.Window || type == ControlType.Document || container.Equals(window)) break;
                        var visibleText = container.FindAll(TreeScope.Descendants, text).Cast<AutomationElement>()
                            .Where(element => !element.Current.IsOffscreen)
                            .Select(element => element.Current.Name.Trim()).Where(label => label.Length > 0)
                            .Take(32).ToArray();
                        var sample = Parse(visibleText, gameName, expectedTotal);
                        if (sample is not null) return sample;
                        container = TreeWalker.ControlViewWalker.GetParent(container);
                    }
                }
            }
        }
        catch (Exception ex) when (ex is ElementNotAvailableException or COMException or InvalidOperationException)
        {
            // Steam's window can disappear or its accessibility provider can be unavailable.
        }
        finally
        {
            foreach (var process in processes) process.Dispose();
        }
        return null;
    }

    internal static Sample? Parse(IReadOnlyList<string> text, string gameName, long expectedTotal)
    {
        int title = 0;
        while (title < text.Count && !string.Equals(text[title], gameName, StringComparison.OrdinalIgnoreCase)) title++;

        Sample? sample = null;
        for (int i = title + 1; i < Math.Min(text.Count, title + 13); i++)
        {
            var match = Transfer.Match(text[i]);
            if (!match.Success && i + 2 < text.Count && text[i + 1] == "/")
                match = Transfer.Match($"{text[i]} / {text[i + 2]}");
            if (!match.Success || !TryBytes(match.Groups["current"].Value, out double current) ||
                !TryBytes(match.Groups["total"].Value, out double total) || current > total ||
                !MatchesTotal(total, expectedTotal, match.Groups["total"].Value))
                continue;
            if (sample is not null) return null;

            string? rate = null;
            string? eta = null;
            for (int j = 0; j < text.Count; j++)
            {
                if (text[j].StartsWith("Network ", StringComparison.OrdinalIgnoreCase))
                {
                    var network = NetworkRate.Match(text[j]);
                    if (network.Success) rate = network.Groups["rate"].Value;
                }
                else if (text[j].Equals("Network", StringComparison.OrdinalIgnoreCase) && j + 1 < text.Count)
                {
                    var network = NetworkRate.Match(text[j + 1]);
                    if (network.Success) rate = network.Groups["rate"].Value;
                }
                if (j <= i || !text[j].Any(char.IsLetter)) continue;
                var remaining = Remaining.Match(text[j]);
                if (remaining.Success)
                {
                    if (eta is not null) { eta = null; break; }
                    eta = remaining.Groups["eta"].Value;
                }
            }
            sample = new Sample(match.Value.Trim(), 100 * current / total, rate, eta);
        }
        return sample;
    }

    private static bool TryBytes(string text, out double bytes)
    {
        var match = Regex.Match(text, $"^{Amount}$", RegexOptions.IgnoreCase);
        string amount = string.Concat(match.Groups["amount"].Value.Where(character => !char.IsWhiteSpace(character)));
        int decimalIndex = Math.Max(amount.LastIndexOf('.'), amount.LastIndexOf(','));
        if (decimalIndex >= 0)
            amount = amount[..decimalIndex].Replace(".", "").Replace(",", "") + "." + amount[(decimalIndex + 1)..];
        if (!double.TryParse(amount, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out bytes))
            return false;
        bytes *= UnitSize(match.Groups["unit"].Value);
        return double.IsFinite(bytes);
    }

    private static double UnitSize(string unit) => unit.ToUpperInvariant()[0] switch
        {
            'K' or 'К' => 1024d,
            'M' or 'М' => 1024d * 1024,
            'G' or 'Г' => 1024d * 1024 * 1024,
            'T' or 'Т' => 1024d * 1024 * 1024 * 1024,
            _ => 1
        };

    private static bool MatchesTotal(double displayed, long expected, string text)
    {
        var match = Regex.Match(text, $"^{Amount}$", RegexOptions.IgnoreCase);
        string amount = match.Groups["amount"].Value.Trim();
        int separator = Math.Max(amount.LastIndexOf('.'), amount.LastIndexOf(','));
        int decimals = separator < 0 ? 0 : amount.Length - separator - 1;
        double roundingTolerance = UnitSize(match.Groups["unit"].Value) * 0.5 * Math.Pow(10, -decimals);
        return expected > 0 && displayed > 0 && Math.Abs(displayed - expected) <= Math.Max(1, roundingTolerance);
    }
}
