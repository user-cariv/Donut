using System.IO;
using System.Text.RegularExpressions;
using Google.Apis.Auth.OAuth2;
using Google.Apis.Calendar.v3;
using Google.Apis.Services;
using Google.Apis.Util.Store;

namespace WinIsland;

public record NextEvent(string Id, string Title, DateTime Start, DateTime End, string? JoinUrl);

public sealed class GoogleCalendarService
{
    private CalendarService? _svc;
    public string? Error { get; private set; }
    public bool Connected => _svc != null;

    /// <summary>Opens a browser for Google sign-in the first time; afterwards uses the saved token.</summary>
    public async Task<bool> InitAsync()
    {
        try
        {
            string cred = Path.Combine(AppContext.BaseDirectory, "credentials.json");
            if (!File.Exists(cred)) { Error = "credentials.json not found (see SETUP.md)"; return false; }

            using var stream = File.OpenRead(cred);
            string tokenDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "WinIsland", "gtoken");

            var credential = await GoogleWebAuthorizationBroker.AuthorizeAsync(
                GoogleClientSecrets.FromStream(stream).Secrets,
                new[] { CalendarService.Scope.CalendarReadonly },
                "user", CancellationToken.None, new FileDataStore(tokenDir, true));

            _svc = new CalendarService(new BaseClientService.Initializer
            {
                HttpClientInitializer = credential,
                ApplicationName = "WinIsland"
            });
            return true;
        }
        catch (Exception ex) { Error = ex.Message; return false; }
    }

    /// <summary>Next timed event that is not declined/cancelled. Includes one that is happening right now.</summary>
    public async Task<NextEvent?> GetNextAsync()
    {
        if (_svc == null) return null;
        Error = null;
        try
        {
            var req = _svc.Events.List("primary");
            req.TimeMinDateTimeOffset = DateTimeOffset.Now; // filters on event END time, so ongoing events are included
            req.SingleEvents = true;
            req.OrderBy = EventsResource.ListRequest.OrderByEnum.StartTime;
            req.MaxResults = 15;

            var res = await req.ExecuteAsync();
            foreach (var e in res.Items)
            {
                if (e.Status == "cancelled") continue;
                if (e.Start?.DateTimeDateTimeOffset is not DateTimeOffset start) continue; // skip all-day events

                bool declined = e.Attendees?.Any(a => a.Self == true && a.ResponseStatus == "declined") == true;
                if (declined) continue;

                var end = e.End?.DateTimeDateTimeOffset ?? start;
                return new NextEvent(e.Id, e.Summary ?? "(No title)", start.LocalDateTime, end.LocalDateTime, FindJoinUrl(e));
            }
        }
        catch (Exception ex) { Error = ex.Message; }
        return null;
    }

    /// <summary>Google Meet link, conference entry point, or a Zoom/Teams/Meet/Webex link in the text.</summary>
    private static string? FindJoinUrl(Google.Apis.Calendar.v3.Data.Event e)
    {
        if (!string.IsNullOrEmpty(e.HangoutLink)) return e.HangoutLink;

        var video = e.ConferenceData?.EntryPoints?.FirstOrDefault(p => p.EntryPointType == "video");
        if (!string.IsNullOrEmpty(video?.Uri)) return video!.Uri;

        string text = $"{e.Location} {e.Description}";
        var m = Regex.Match(text,
            @"https?://[^\s""<>]*(zoom\.us|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|webex\.com)[^\s""<>]*",
            RegexOptions.IgnoreCase);
        return m.Success ? m.Value : null;
    }
}
