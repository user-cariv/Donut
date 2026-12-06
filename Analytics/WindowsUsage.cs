using System;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using MessageBox = System.Windows.MessageBox;

namespace Donut.Analytics;

internal sealed class WindowsUsage
{
    private static readonly HttpClient Client = new() { Timeout = TimeSpan.FromSeconds(8) };
    private static readonly string Version =
        Assembly.GetEntryAssembly()?.GetName().Version?.ToString() ?? "0.0";
    private const string Endpoint = "https://qigzqfntaokxnsfcejiy.supabase.co/rest/v1/rpc/record_donut_analytics";
    private const string PublicKey = "sb_publishable_e4pO853gqnhrfzYp19XCNQ_h6DLr3a0";
    private readonly string _product;
    private readonly string _path;
    private UsageState _state = new();
    private DateTime _nextAttempt;
    private int _sending;

    private sealed record UsageState(Guid? Id = null, DateTime LastSent = default);

    internal WindowsUsage(Window window, string product, string dataDirectory)
    {
        _product = product;
        _path = Path.Combine(dataDirectory, "usage-analytics.json");
        try
        {
            if (File.Exists(_path))
                _state = JsonSerializer.Deserialize<UsageState>(File.ReadAllText(_path)) ?? new();
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (JsonException) { }
        window.PreviewMouseDown += (_, _) => _ = ReportAsync();
        window.PreviewKeyDown += (_, _) => _ = ReportAsync();
    }

    internal void Configure(Window owner)
    {
        var answer = MessageBox.Show(owner,
            "Share an anonymous activity check-in at most once per day when you interact with this app? It includes a random installation ID, app name, platform and version. You can change this setting here at any time.",
            "Share Donut usage statistics", MessageBoxButton.YesNoCancel, MessageBoxImage.Question,
            _state.Id.HasValue ? MessageBoxResult.Yes : MessageBoxResult.No);
        if (answer == MessageBoxResult.Cancel) return;
        var next = answer == MessageBoxResult.Yes
            ? _state.Id.HasValue ? _state : new UsageState(Guid.NewGuid())
            : new UsageState();
        try
        {
            Save(next);
            _state = next;
            _nextAttempt = default;
            _ = ReportAsync();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            if (answer == MessageBoxResult.No) _state = new();
            MessageBox.Show(owner, "Could not save the preference. Check that the app can write its local settings.",
                "Donut usage statistics", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
    }

    private void Save(UsageState state)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        var temp = _path + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(state));
        File.Move(temp, _path, true);
    }

    private async Task ReportAsync()
    {
        var state = _state;
        var now = DateTime.UtcNow;
        if (state.Id is not Guid id || state.LastSent.Date == now.Date ||
            now < _nextAttempt || Interlocked.Exchange(ref _sending, 1) != 0) return;
        _nextAttempt = now.AddMinutes(2);
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, Endpoint);
            request.Headers.Add("apikey", PublicKey);
            request.Content = new StringContent(JsonSerializer.Serialize(new
            {
                p_kind = "active", p_product = _product, p_platform = "windows",
                p_version = Version, p_event_id = id
            }), Encoding.UTF8, "application/json");
            using var response = await Client.SendAsync(request);
            if (response.IsSuccessStatusCode && _state.Id == id)
            {
                var next = state with { LastSent = now };
                Save(next);
                _state = next;
            }
        }
        catch (Exception error) when (error is HttpRequestException or IOException or UnauthorizedAccessException or TaskCanceledException) { }
        finally { Interlocked.Exchange(ref _sending, 0); }
    }
}
