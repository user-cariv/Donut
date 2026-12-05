using System.IO;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

namespace WinIsland;

public enum NoteKind { Message, Call, Calendar, Battery, Update }

/// <param name="Ongoing">True for a ringing call: the banner stays until the call notification disappears.</param>
/// <param name="Icon">The sending app's logo (messages).</param>
/// <param name="Url">Meeting link for calendar alerts.</param>
public record IslandNote(string App, string Title, string Body, NoteKind Kind,
                         bool Ongoing = false, ImageSource? Icon = null, string? Url = null);

/// <summary>
/// Watches Windows toast notifications (Phone Link calls/SMS, WhatsApp, Teams, Outlook...).
/// Needs package identity (see register.ps1).
/// </summary>
public sealed class NotificationService
{
    private UserNotificationListener? _listener;
    private readonly HashSet<string> _seen = new();
    private readonly Dictionary<string, ImageSource?> _iconCache = new();
    private readonly DispatcherTimer _poll = new() { Interval = TimeSpan.FromMilliseconds(800) };
    private bool _busy;
    private string? _callKey;

    public event Action<IslandNote>? Received;
    public event Action? CallEnded;
    public string? Error { get; private set; }

    private static string AppId(UserNotification n) => n.AppInfo?.AppUserModelId ?? "";
    private static string Key(UserNotification n) => $"{AppId(n)}:{n.Id}";

    public async Task StartAsync()
    {
        try
        {
            _listener = UserNotificationListener.Current;
            var access = await _listener.RequestAccessAsync();
            if (access != UserNotificationListenerAccessStatus.Allowed)
            {
                Error = "Allow notification access: Settings > Privacy & security > Notifications.";
                return;
            }

            // Don't replay notifications already sitting in Action Center
            foreach (var n in await _listener.GetNotificationsAsync(NotificationKinds.Toast))
                _seen.Add(Key(n));

            _poll.Tick += async (_, _) => await PollAsync();
            _poll.Start();
        }
        catch (Exception ex)
        {
            Error = "Run register.ps1 first (package identity missing). " + ex.Message;
        }
    }

    private async Task PollAsync()
    {
        if (_busy || _listener == null) return;
        _busy = true;
        try
        {
            var list = await _listener.GetNotificationsAsync(NotificationKinds.Toast);
            var keys = new HashSet<string>();

            foreach (var n in list)
            {
                string key = Key(n);
                keys.Add(key);
                if (!_seen.Add(key)) continue;

                string app = n.AppInfo?.DisplayInfo?.DisplayName ?? "Notification";
                if (app.Contains("WinIsland", StringComparison.OrdinalIgnoreCase)) continue;

                var binding = n.Notification.Visual.GetBinding(KnownNotificationBindings.ToastGeneric);
                if (binding == null) continue;

                var texts = binding.GetTextElements().Select(t => t.Text).Where(t => !string.IsNullOrWhiteSpace(t)).ToList();
                if (texts.Count == 0) continue;

                var icon = await GetIconAsync(n);
                var note = Build(app, texts[0], string.Join(" ", texts.Skip(1)), icon);
                if (note.Ongoing) _callKey = key;
                Received?.Invoke(note);
            }

            _seen.IntersectWith(keys); // forget dismissed ones

            // The ringing-call notification vanished -> call was answered / declined / ended
            if (_callKey != null && !keys.Contains(_callKey))
            {
                _callKey = null;
                CallEnded?.Invoke();
            }
        }
        catch { /* transient errors: try again next tick */ }
        finally { _busy = false; }
    }

    private async Task<ImageSource?> GetIconAsync(UserNotification n)
    {
        string id = AppId(n);
        if (_iconCache.TryGetValue(id, out var cached)) return cached;

        ImageSource? result = null;
        try
        {
            var reference = n.AppInfo?.DisplayInfo?.GetLogo(new Windows.Foundation.Size(64, 64));
            if (reference != null)
            {
                using var ras = await reference.OpenReadAsync();
                using var stream = ras.AsStreamForRead();
                var ms = new MemoryStream();
                await stream.CopyToAsync(ms);
                ms.Position = 0;
                var bmp = new BitmapImage();
                bmp.BeginInit();
                bmp.CacheOption = BitmapCacheOption.OnLoad;
                bmp.StreamSource = ms;
                bmp.EndInit();
                bmp.Freeze();
                result = bmp;
            }
        }
        catch { result = null; }

        _iconCache[id] = result;
        return result;
    }

    private static IslandNote Build(string app, string title, string body, ImageSource? icon)
    {
        string all = $"{app} {title} {body}";
        bool missed = all.Contains("missed call", StringComparison.OrdinalIgnoreCase);
        bool incoming = !missed && (all.Contains("incoming call", StringComparison.OrdinalIgnoreCase)
                                 || all.Contains("is calling", StringComparison.OrdinalIgnoreCase)
                                 || all.Contains("calling", StringComparison.OrdinalIgnoreCase)
                                 || all.Contains("ringing", StringComparison.OrdinalIgnoreCase));
        return new IslandNote(app, title, body,
            missed || incoming ? NoteKind.Call : NoteKind.Message,
            Ongoing: incoming, Icon: icon);
    }
}
