#nullable enable
using System;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using WpfApplication = System.Windows.Application;
using WpfBorder = System.Windows.Controls.Border;
using WpfBrush = System.Windows.Media.Brush;
using WpfBrushes = System.Windows.Media.Brushes;
using WpfButton = System.Windows.Controls.Button;
using WpfColor = System.Windows.Media.Color;
using WpfColumnDefinition = System.Windows.Controls.ColumnDefinition;
using WpfControl = System.Windows.Controls.Control;
using WpfCursors = System.Windows.Input.Cursors;
using WpfFontWeights = System.Windows.FontWeights;
using WpfGrid = System.Windows.Controls.Grid;
using WpfHorizontalAlignment = System.Windows.HorizontalAlignment;
using WpfMouseEventArgs = System.Windows.Input.MouseEventArgs;
using WpfOrientation = System.Windows.Controls.Orientation;
using WpfPasswordBox = System.Windows.Controls.PasswordBox;
using WpfRowDefinition = System.Windows.Controls.RowDefinition;
using WpfScrollViewer = System.Windows.Controls.ScrollViewer;
using WpfScrollBarVisibility = System.Windows.Controls.ScrollBarVisibility;
using WpfSolidColorBrush = System.Windows.Media.SolidColorBrush;
using WpfStackPanel = System.Windows.Controls.StackPanel;
using WpfStyle = System.Windows.Style;
using WpfSetter = System.Windows.Setter;
using WpfTextBlock = System.Windows.Controls.TextBlock;
using WpfTextBox = System.Windows.Controls.TextBox;
using WpfTextWrapping = System.Windows.TextWrapping;
using WpfThickness = System.Windows.Thickness;
using WpfVerticalAlignment = System.Windows.VerticalAlignment;
using WpfWindow = System.Windows.Window;
using WpfWindowStartupLocation = System.Windows.WindowStartupLocation;
using WpfResizeMode = System.Windows.ResizeMode;
using WpfCornerRadius = System.Windows.CornerRadius;
using WpfEllipse = System.Windows.Shapes.Ellipse;

namespace Donut.Analytics;

internal sealed class DonutAccountSession
{
    public const string SupabaseUrl = "https://qigzqfntaokxnsfcejiy.supabase.co";
    public const string SupabaseAnonKey = "sb_publishable_e4pO853gqnhrfzYp19XCNQ_h6DLr3a0";
    public const string RedirectUrl = "https://user-cariv.github.io/Donut-Studio/";

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(15) };
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private static readonly string SessionDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "DonutStudio");

    private static readonly string SessionFilePath = Path.Combine(SessionDirectory, "account.dat");

    private readonly string _product;
    private readonly string _appVersion;
    private readonly object _sync = new();
    private StoredAccount? _current;
    private DateTime _lastKnownFileWriteUtc = DateTime.MinValue;
    private DateTime _lastActivityPingUtc = DateTime.MinValue;
    private int _pingInFlight;
    private DispatcherTimer? _keepAliveTimer;

    public DonutAccountSession(WpfWindow? window, string product, string? appVersion = null)
    {
        _product = product;
        _appVersion = string.IsNullOrWhiteSpace(appVersion)
            ? typeof(DonutAccountSession).Assembly.GetName().Version?.ToString(3) ?? "1.0.0"
            : appVersion.Trim();

        LoadStoredSession();

        if (window is not null)
        {
            AttachWindow(window);
        }

        if (IsSignedIn)
        {
            _ = PingActivityAsync(force: true);
        }
    }

    public event Action? AccountChanged;

    public bool IsSignedIn
    {
        get
        {
            lock (_sync)
            {
                return _current is not null && !string.IsNullOrWhiteSpace(_current.AccessToken);
            }
        }
    }

    public string Email
    {
        get
        {
            lock (_sync)
            {
                return _current?.Email ?? string.Empty;
            }
        }
    }

    public string DisplayName
    {
        get
        {
            lock (_sync)
            {
                if (_current is null)
                {
                    return string.Empty;
                }

                if (!string.IsNullOrWhiteSpace(_current.FullName))
                {
                    return _current.FullName;
                }

                var email = _current.Email;
                var at = email.IndexOf('@');
                return at > 0 ? email[..at] : email;
            }
        }
    }

    public string ShortLabel
    {
        get
        {
            var name = DisplayName.Trim();
            if (string.IsNullOrEmpty(name))
            {
                return "Sign in";
            }

            var space = name.IndexOf(' ');
            var first = space > 0 ? name[..space] : name;
            return first.Length > 14 ? first[..13] + "…" : first;
        }
    }

    public void AttachWindow(WpfWindow window)
    {
        window.PreviewMouseDown += (_, _) => _ = PingActivityAsync(force: false);
        window.PreviewKeyDown += (_, _) => _ = PingActivityAsync(force: false);
        window.Activated += (_, _) =>
        {
            ReloadFromDiskIfChanged();
            if (IsSignedIn)
            {
                _ = PingActivityAsync(force: false);
            }
        };

        _keepAliveTimer?.Stop();
        _keepAliveTimer = new DispatcherTimer(DispatcherPriority.Background, window.Dispatcher)
        {
            Interval = TimeSpan.FromMinutes(5)
        };
        _keepAliveTimer.Tick += (_, _) =>
        {
            ReloadFromDiskIfChanged();
            if (IsSignedIn)
            {
                _ = PingActivityAsync(force: false);
            }
        };
        _keepAliveTimer.Start();
    }

    public void ShowDialog(WpfWindow? owner, bool darkTheme = true)
    {
        ReloadFromDiskIfChanged();
        var dialog = new DonutAccountDialog(this, darkTheme);
        if (owner is not null && owner.IsLoaded && owner.IsVisible)
        {
            dialog.Owner = owner;
            dialog.WindowStartupLocation = WpfWindowStartupLocation.CenterOwner;
        }
        else
        {
            dialog.WindowStartupLocation = WpfWindowStartupLocation.CenterScreen;
            dialog.Topmost = true;
        }

        dialog.ShowDialog();
    }

    public async Task<AuthResult> SignInAsync(string email, string password)
    {
        email = (email ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrEmpty(password))
        {
            return AuthResult.Fail("Enter your Donut account email and password.");
        }

        try
        {
            var payload = JsonSerializer.Serialize(new { email, password });
            using var req = CreateAuthRequest(HttpMethod.Post, "/auth/v1/token?grant_type=password", payload);
            using var resp = await Http.SendAsync(req).ConfigureAwait(false);
            var body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return AuthResult.Fail(ExtractError(body, "Sign in failed. Check your email and password."));
            }

            var session = ParseAuthSession(body, email);
            if (session is null || string.IsNullOrWhiteSpace(session.AccessToken))
            {
                return AuthResult.Fail("Sign in succeeded but no session token was returned.");
            }

            SaveSession(session);
            await PingActivityAsync(force: true).ConfigureAwait(false);
            return AuthResult.Ok($"Signed in as {DisplayName}.");
        }
        catch (Exception ex)
        {
            return AuthResult.Fail($"Could not reach Donut Studio: {ex.Message}");
        }
    }

    public async Task<AuthResult> SignUpAsync(string fullName, string email, string password)
    {
        fullName = (fullName ?? string.Empty).Trim();
        email = (email ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(fullName))
        {
            return AuthResult.Fail("Enter your name.");
        }

        if (string.IsNullOrWhiteSpace(email) || !email.Contains('@'))
        {
            return AuthResult.Fail("Enter a valid email address.");
        }

        if (string.IsNullOrEmpty(password) || password.Length < 6)
        {
            return AuthResult.Fail("Password must be at least 6 characters.");
        }

        try
        {
            var payload = JsonSerializer.Serialize(new
            {
                email,
                password,
                data = new
                {
                    full_name = fullName,
                    name = fullName
                }
            });
            var path = $"/auth/v1/signup?redirect_to={Uri.EscapeDataString(RedirectUrl)}";
            using var req = CreateAuthRequest(HttpMethod.Post, path, payload);
            using var resp = await Http.SendAsync(req).ConfigureAwait(false);
            var body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return AuthResult.Fail(ExtractError(body, "Could not create account."));
            }

            var session = ParseAuthSession(body, email, fullName);
            if (session is not null && !string.IsNullOrWhiteSpace(session.AccessToken))
            {
                SaveSession(session);
                await PingActivityAsync(force: true).ConfigureAwait(false);
                return AuthResult.Ok($"Account created. Signed in as {DisplayName}.");
            }

            return AuthResult.PendingConfirmation(
                "Account created! Check your email for the confirmation link from Donut Studio, then sign in.");
        }
        catch (Exception ex)
        {
            return AuthResult.Fail($"Could not reach Donut Studio: {ex.Message}");
        }
    }

    public async Task<AuthResult> SendPasswordResetAsync(string email)
    {
        email = (email ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(email) || !email.Contains('@'))
        {
            return AuthResult.Fail("Enter the email address for your Donut account first.");
        }

        try
        {
            var payload = JsonSerializer.Serialize(new
            {
                email,
                redirect_to = RedirectUrl
            });
            using var req = CreateAuthRequest(HttpMethod.Post, "/auth/v1/recover", payload);
            using var resp = await Http.SendAsync(req).ConfigureAwait(false);
            var body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return AuthResult.Fail(ExtractError(body, "Could not send password reset email."));
            }

            return AuthResult.Ok($"Password reset email sent to {email}.");
        }
        catch (Exception ex)
        {
            return AuthResult.Fail($"Could not reach Donut Studio: {ex.Message}");
        }
    }

    public async Task SignOutAsync()
    {
        string? token;
        lock (_sync)
        {
            token = _current?.AccessToken;
        }

        ClearSession();

        if (!string.IsNullOrWhiteSpace(token))
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, SupabaseUrl + "/auth/v1/logout");
                req.Headers.Add("apikey", SupabaseAnonKey);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                using var _ = await Http.SendAsync(req).ConfigureAwait(false);
            }
            catch
            {
                // Best effort remote revoke; local session is already cleared.
            }
        }
    }

    public async Task PingActivityAsync(bool force)
    {
        StoredAccount? snapshot;
        lock (_sync)
        {
            snapshot = _current;
            if (snapshot is null || string.IsNullOrWhiteSpace(snapshot.AccessToken))
            {
                return;
            }

            var now = DateTime.UtcNow;
            if (!force && (now - _lastActivityPingUtc) < TimeSpan.FromMinutes(5))
            {
                return;
            }
        }

        if (Interlocked.Exchange(ref _pingInFlight, 1) == 1)
        {
            return;
        }

        try
        {
            if (snapshot.ExpiresAtUtc > DateTime.MinValue &&
                DateTime.UtcNow >= snapshot.ExpiresAtUtc.AddMinutes(-2))
            {
                var refreshed = await RefreshSessionInternalAsync(snapshot.RefreshToken).ConfigureAwait(false);
                if (refreshed is not null)
                {
                    snapshot = refreshed;
                }
            }

            var sent = await SendActivityRpcAsync(snapshot.AccessToken).ConfigureAwait(false);
            if (!sent && !string.IsNullOrWhiteSpace(snapshot.RefreshToken))
            {
                var refreshed = await RefreshSessionInternalAsync(snapshot.RefreshToken).ConfigureAwait(false);
                if (refreshed is not null)
                {
                    sent = await SendActivityRpcAsync(refreshed.AccessToken).ConfigureAwait(false);
                }
            }

            if (sent)
            {
                lock (_sync)
                {
                    _lastActivityPingUtc = DateTime.UtcNow;
                }
            }
        }
        catch
        {
            // Never interrupt app operation if network is offline.
        }
        finally
        {
            Interlocked.Exchange(ref _pingInFlight, 0);
        }
    }

    private async Task<bool> SendActivityRpcAsync(string accessToken)
    {
        var payload = JsonSerializer.Serialize(new
        {
            p_product = _product,
            p_platform = "windows",
            p_kind = "active",
            p_version = _appVersion
        });

        using var req = new HttpRequestMessage(HttpMethod.Post, SupabaseUrl + "/rest/v1/rpc/record_user_app_activity");
        req.Headers.Add("apikey", SupabaseAnonKey);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        req.Content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var resp = await Http.SendAsync(req).ConfigureAwait(false);
        return resp.IsSuccessStatusCode;
    }

    private async Task<StoredAccount?> RefreshSessionInternalAsync(string refreshToken)
    {
        if (string.IsNullOrWhiteSpace(refreshToken))
        {
            return null;
        }

        try
        {
            var payload = JsonSerializer.Serialize(new { refresh_token = refreshToken });
            using var req = CreateAuthRequest(HttpMethod.Post, "/auth/v1/token?grant_type=refresh_token", payload);
            using var resp = await Http.SendAsync(req).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                if ((int)resp.StatusCode is 400 or 401)
                {
                    ClearSession();
                }

                return null;
            }

            var body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            var updated = ParseAuthSession(body, Email, DisplayName);
            if (updated is null || string.IsNullOrWhiteSpace(updated.AccessToken))
            {
                return null;
            }

            SaveSession(updated);
            return updated;
        }
        catch
        {
            return null;
        }
    }

    public void ReloadFromDiskIfChanged()
    {
        try
        {
            if (!File.Exists(SessionFilePath))
            {
                bool hadSession;
                lock (_sync)
                {
                    hadSession = _current is not null;
                    _current = null;
                    _lastKnownFileWriteUtc = DateTime.MinValue;
                }

                if (hadSession)
                {
                    RaiseAccountChanged();
                }

                return;
            }

            var writeTime = File.GetLastWriteTimeUtc(SessionFilePath);
            lock (_sync)
            {
                if (writeTime == _lastKnownFileWriteUtc)
                {
                    return;
                }
            }

            var prevUser = Email + "|" + IsSignedIn;
            LoadStoredSession();
            var nextUser = Email + "|" + IsSignedIn;
            if (!string.Equals(prevUser, nextUser, StringComparison.Ordinal))
            {
                RaiseAccountChanged();
            }
        }
        catch
        {
            // Ignore transient IO collisions across apps.
        }
    }

    private void LoadStoredSession()
    {
        try
        {
            if (!File.Exists(SessionFilePath))
            {
                lock (_sync)
                {
                    _current = null;
                    _lastKnownFileWriteUtc = DateTime.MinValue;
                }
                return;
            }

            var protectedBytes = File.ReadAllBytes(SessionFilePath);
            var rawBytes = DpapiUnprotect(protectedBytes);
            var json = Encoding.UTF8.GetString(rawBytes);
            var parsed = JsonSerializer.Deserialize<StoredAccount>(json, JsonOptions);
            var writeTime = File.GetLastWriteTimeUtc(SessionFilePath);

            lock (_sync)
            {
                _current = parsed;
                _lastKnownFileWriteUtc = writeTime;
            }
        }
        catch
        {
            lock (_sync)
            {
                _current = null;
                _lastKnownFileWriteUtc = DateTime.MinValue;
            }
        }
    }

    private void SaveSession(StoredAccount account)
    {
        try
        {
            Directory.CreateDirectory(SessionDirectory);
            var json = JsonSerializer.Serialize(account);
            var protectedBytes = DpapiProtect(Encoding.UTF8.GetBytes(json));
            File.WriteAllBytes(SessionFilePath, protectedBytes);
            var writeTime = File.GetLastWriteTimeUtc(SessionFilePath);

            lock (_sync)
            {
                _current = account;
                _lastKnownFileWriteUtc = writeTime;
                _lastActivityPingUtc = DateTime.MinValue;
            }
        }
        catch
        {
            lock (_sync)
            {
                _current = account;
            }
        }

        RaiseAccountChanged();
    }

    private void ClearSession()
    {
        try
        {
            if (File.Exists(SessionFilePath))
            {
                File.Delete(SessionFilePath);
            }
        }
        catch
        {
            // Best effort cleanup.
        }

        lock (_sync)
        {
            _current = null;
            _lastKnownFileWriteUtc = DateTime.MinValue;
            _lastActivityPingUtc = DateTime.MinValue;
        }

        RaiseAccountChanged();
    }

    private void RaiseAccountChanged()
    {
        var handler = AccountChanged;
        if (handler is null)
        {
            return;
        }

        var dispatcher = WpfApplication.Current?.Dispatcher;
        if (dispatcher is not null && !dispatcher.CheckAccess())
        {
            _ = dispatcher.BeginInvoke(handler);
        }
        else
        {
            handler();
        }
    }

    private static HttpRequestMessage CreateAuthRequest(HttpMethod method, string relativePath, string jsonBody)
    {
        var req = new HttpRequestMessage(method, SupabaseUrl + relativePath);
        req.Headers.Add("apikey", SupabaseAnonKey);
        req.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
        return req;
    }

    private static StoredAccount? ParseAuthSession(string json, string fallbackEmail, string? fallbackName = null)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        var accessToken = TryGetString(root, "access_token");
        var refreshToken = TryGetString(root, "refresh_token");
        var expiresIn = root.TryGetProperty("expires_in", out var expEl) && expEl.TryGetInt32(out var secs)
            ? secs
            : 3600;

        var userEl = root.TryGetProperty("user", out var u) ? u : default;
        var userId = userEl.ValueKind == JsonValueKind.Object ? TryGetString(userEl, "id") : string.Empty;
        var email = userEl.ValueKind == JsonValueKind.Object ? TryGetString(userEl, "email") : string.Empty;
        if (string.IsNullOrWhiteSpace(email))
        {
            email = fallbackEmail;
        }

        var fullName = fallbackName ?? string.Empty;
        if (userEl.ValueKind == JsonValueKind.Object &&
            userEl.TryGetProperty("user_metadata", out var meta) &&
            meta.ValueKind == JsonValueKind.Object)
        {
            var metaName = TryGetString(meta, "full_name");
            if (string.IsNullOrWhiteSpace(metaName))
            {
                metaName = TryGetString(meta, "name");
            }

            if (string.IsNullOrWhiteSpace(metaName))
            {
                metaName = TryGetString(meta, "username");
            }

            if (!string.IsNullOrWhiteSpace(metaName))
            {
                fullName = metaName;
            }
        }

        if (string.IsNullOrWhiteSpace(accessToken))
        {
            return null;
        }

        return new StoredAccount
        {
            UserId = userId,
            Email = email,
            FullName = fullName,
            AccessToken = accessToken,
            RefreshToken = refreshToken,
            ExpiresAtUtc = DateTime.UtcNow.AddSeconds(Math.Max(60, expiresIn))
        };
    }

    private static string TryGetString(JsonElement el, string prop)
    {
        return el.TryGetProperty(prop, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty
            : string.Empty;
    }

    private static string ExtractError(string body, string fallback)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            foreach (var key in new[] { "msg", "error_description", "message", "error" })
            {
                var value = TryGetString(root, key);
                if (!string.IsNullOrWhiteSpace(value))
                {
                    if (value.Contains("Email not confirmed", StringComparison.OrdinalIgnoreCase))
                    {
                        return "Please confirm your email via the link we sent you, then sign in.";
                    }

                    if (value.Contains("Invalid login credentials", StringComparison.OrdinalIgnoreCase))
                    {
                        return "Incorrect email or password.";
                    }

                    return value;
                }
            }
        }
        catch
        {
            // Ignore malformed response body.
        }

        return fallback;
    }

    private static byte[] DpapiProtect(byte[] data)
    {
        var input = new DataBlob();
        var output = new DataBlob();
        try
        {
            input.cbData = data.Length;
            input.pbData = Marshal.AllocHGlobal(data.Length);
            Marshal.Copy(data, 0, input.pbData, data.Length);

            if (!CryptProtectData(ref input, "DonutStudioSession", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, ref output))
            {
                throw new InvalidOperationException("DPAPI CryptProtectData failed.");
            }

            var result = new byte[output.cbData];
            Marshal.Copy(output.pbData, result, 0, output.cbData);
            return result;
        }
        finally
        {
            if (input.pbData != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(input.pbData);
            }

            if (output.pbData != IntPtr.Zero)
            {
                LocalFree(output.pbData);
            }
        }
    }

    private static byte[] DpapiUnprotect(byte[] protectedData)
    {
        var input = new DataBlob();
        var output = new DataBlob();
        try
        {
            input.cbData = protectedData.Length;
            input.pbData = Marshal.AllocHGlobal(protectedData.Length);
            Marshal.Copy(protectedData, 0, input.pbData, protectedData.Length);

            if (!CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, ref output))
            {
                throw new InvalidOperationException("DPAPI CryptUnprotectData failed.");
            }

            var result = new byte[output.cbData];
            Marshal.Copy(output.pbData, result, 0, output.cbData);
            return result;
        }
        finally
        {
            if (input.pbData != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(input.pbData);
            }

            if (output.pbData != IntPtr.Zero)
            {
                LocalFree(output.pbData);
            }
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(
        ref DataBlob pDataIn,
        string szDataDescr,
        IntPtr pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        int dwFlags,
        ref DataBlob pDataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(
        ref DataBlob pDataIn,
        IntPtr ppszDataDescr,
        IntPtr pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        int dwFlags,
        ref DataBlob pDataOut);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    internal sealed class StoredAccount
    {
        [JsonPropertyName("user_id")]
        public string UserId { get; set; } = string.Empty;

        [JsonPropertyName("email")]
        public string Email { get; set; } = string.Empty;

        [JsonPropertyName("full_name")]
        public string FullName { get; set; } = string.Empty;

        [JsonPropertyName("access_token")]
        public string AccessToken { get; set; } = string.Empty;

        [JsonPropertyName("refresh_token")]
        public string RefreshToken { get; set; } = string.Empty;

        [JsonPropertyName("expires_at_utc")]
        public DateTime ExpiresAtUtc { get; set; } = DateTime.MinValue;
    }

    internal readonly record struct AuthResult(bool Success, bool NeedsConfirmation, string Message)
    {
        public static AuthResult Ok(string message) => new(true, false, message);
        public static AuthResult PendingConfirmation(string message) => new(false, true, message);
        public static AuthResult Fail(string message) => new(false, false, message);
    }
}

internal sealed class DonutAccountDialog : WpfWindow
{
    private readonly DonutAccountSession _session;
    private readonly bool _dark;
    private bool _createMode;
    private bool _passwordVisible;
    private bool _busy;

    private readonly WpfBrush _bgBrush;
    private readonly WpfBrush _cardBrush;
    private readonly WpfBrush _inputBgBrush;
    private readonly WpfBrush _borderBrush;
    private readonly WpfBrush _inkBrush;
    private readonly WpfBrush _mutedBrush;
    private readonly WpfBrush _accentBrush;
    private readonly WpfBrush _accentInkBrush;
    private readonly WpfBrush _statusOkBrush;
    private readonly WpfBrush _statusErrBrush;

    private WpfBorder _authPanel = null!;
    private WpfBorder _signedInPanel = null!;
    private WpfButton _signInTabBtn = null!;
    private WpfButton _createTabBtn = null!;
    private WpfStackPanel _nameGroup = null!;
    private WpfTextBox _nameBox = null!;
    private WpfTextBox _emailBox = null!;
    private WpfPasswordBox _passwordBox = null!;
    private WpfTextBox _passwordRevealBox = null!;
    private WpfButton _revealBtn = null!;
    private WpfButton _forgotBtn = null!;
    private WpfButton _submitBtn = null!;
    private WpfTextBlock _statusText = null!;
    private WpfTextBlock _signedInName = null!;
    private WpfTextBlock _signedInEmail = null!;
    private WpfButton _signOutBtn = null!;

    public DonutAccountDialog(DonutAccountSession session, bool darkTheme)
    {
        _session = session;
        _dark = darkTheme;

        _bgBrush = BrushFrom(_dark ? (byte)0x0F : (byte)0xFA, _dark ? (byte)0x11 : (byte)0xF6, _dark ? (byte)0x17 : (byte)0xF0);
        _cardBrush = BrushFrom(_dark ? (byte)0x16 : (byte)0xFF, _dark ? (byte)0x19 : (byte)0xFF, _dark ? (byte)0x23 : (byte)0xFF);
        _inputBgBrush = BrushFrom(_dark ? (byte)0x1D : (byte)0xF5, _dark ? (byte)0x21 : (byte)0xF0, _dark ? (byte)0x2E : (byte)0xE8);
        _borderBrush = BrushFrom(_dark ? (byte)0x2D : (byte)0xE6, _dark ? (byte)0x32 : (byte)0xDC, _dark ? (byte)0x43 : (byte)0xCF);
        _inkBrush = BrushFrom(_dark ? (byte)0xF5 : (byte)0x1F, _dark ? (byte)0xF6 : (byte)0x1A, _dark ? (byte)0xFA : (byte)0x16);
        _mutedBrush = BrushFrom(_dark ? (byte)0x9C : (byte)0x6E, _dark ? (byte)0xA3 : (byte)0x65, _dark ? (byte)0xB8 : (byte)0x5C);
        _accentBrush = BrushFrom(_dark ? (byte)0xFF : (byte)0xD9, _dark ? (byte)0x7A : (byte)0x68, _dark ? (byte)0x45 : (byte)0x46);
        _accentInkBrush = WpfBrushes.White;
        _statusOkBrush = BrushFrom(0x4A, 0xDE, 0x80);
        _statusErrBrush = BrushFrom(_dark ? (byte)0xFF : (byte)0xB4, _dark ? (byte)0x7A : (byte)0x23, _dark ? (byte)0x7A : (byte)0x18);

        Title = "Donut Studio Account";
        Width = 410;
        SizeToContent = SizeToContent.Height;
        ResizeMode = WpfResizeMode.NoResize;
        Background = _bgBrush;
        Foreground = _inkBrush;
        FontFamily = new System.Windows.Media.FontFamily("Segoe UI");

        Content = BuildLayout();
        SyncState();
    }

    private WpfScrollViewer BuildLayout()
    {
        var outer = new WpfStackPanel
        {
            Margin = new WpfThickness(22, 20, 22, 22)
        };

        var header = new WpfStackPanel
        {
            Orientation = WpfOrientation.Horizontal,
            Margin = new WpfThickness(0, 0, 0, 14)
        };

        var logoOuter = new WpfGrid { Width = 30, Height = 30, Margin = new WpfThickness(0, 0, 10, 0) };
        logoOuter.Children.Add(new WpfEllipse { Width = 30, Height = 30, Fill = _accentBrush });
        logoOuter.Children.Add(new WpfEllipse { Width = 10, Height = 10, Fill = _bgBrush });
        header.Children.Add(logoOuter);

        var titleStack = new WpfStackPanel { VerticalAlignment = WpfVerticalAlignment.Center };
        titleStack.Children.Add(new WpfTextBlock
        {
            Text = "Donut Studio Account",
            FontSize = 16,
            FontWeight = WpfFontWeights.SemiBold,
            Foreground = _inkBrush
        });
        titleStack.Children.Add(new WpfTextBlock
        {
            Text = "Synced across Donut Studio web & Windows apps",
            FontSize = 11.5,
            Foreground = _mutedBrush
        });
        header.Children.Add(titleStack);
        outer.Children.Add(header);

        _authPanel = new WpfBorder
        {
            Background = _cardBrush,
            BorderBrush = _borderBrush,
            BorderThickness = new WpfThickness(1),
            CornerRadius = new WpfCornerRadius(12),
            Padding = new WpfThickness(16)
        };

        var authStack = new WpfStackPanel();

        var tabBar = new WpfGrid { Margin = new WpfThickness(0, 0, 0, 14) };
        tabBar.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        tabBar.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(8) });
        tabBar.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        _signInTabBtn = CreateFlatButton("Sign in", (_, _) =>
        {
            _createMode = false;
            ClearStatus();
            SyncAuthMode();
        });
        WpfGrid.SetColumn(_signInTabBtn, 0);
        tabBar.Children.Add(_signInTabBtn);

        _createTabBtn = CreateFlatButton("Create account", (_, _) =>
        {
            _createMode = true;
            ClearStatus();
            SyncAuthMode();
        });
        WpfGrid.SetColumn(_createTabBtn, 2);
        tabBar.Children.Add(_createTabBtn);

        authStack.Children.Add(tabBar);

        _nameGroup = new WpfStackPanel { Margin = new WpfThickness(0, 0, 0, 10) };
        _nameGroup.Children.Add(CreateFieldLabel("Full name"));
        _nameBox = CreateTextInput();
        _nameGroup.Children.Add(_nameBox);
        authStack.Children.Add(_nameGroup);

        authStack.Children.Add(CreateFieldLabel("Email"));
        _emailBox = CreateTextInput();
        _emailBox.Margin = new WpfThickness(0, 0, 0, 10);
        authStack.Children.Add(_emailBox);

        authStack.Children.Add(CreateFieldLabel("Password"));
        var pwdGrid = new WpfGrid { Margin = new WpfThickness(0, 0, 0, 8) };
        pwdGrid.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        pwdGrid.ColumnDefinitions.Add(new WpfColumnDefinition { Width = GridLength.Auto });

        _passwordBox = new WpfPasswordBox
        {
            Height = 34,
            Padding = new WpfThickness(10, 6, 10, 6),
            Background = _inputBgBrush,
            Foreground = _inkBrush,
            CaretBrush = _inkBrush,
            BorderBrush = _borderBrush,
            BorderThickness = new WpfThickness(1),
            FontSize = 13,
            VerticalContentAlignment = WpfVerticalAlignment.Center
        };
        _passwordBox.KeyDown += (_, e) =>
        {
            if (e.Key == System.Windows.Input.Key.Enter)
            {
                _ = SubmitAuthAsync();
            }
        };

        _passwordRevealBox = CreateTextInput();
        _passwordRevealBox.Visibility = Visibility.Collapsed;
        _passwordRevealBox.KeyDown += (_, e) =>
        {
            if (e.Key == System.Windows.Input.Key.Enter)
            {
                _ = SubmitAuthAsync();
            }
        };

        WpfGrid.SetColumn(_passwordBox, 0);
        WpfGrid.SetColumn(_passwordRevealBox, 0);
        pwdGrid.Children.Add(_passwordBox);
        pwdGrid.Children.Add(_passwordRevealBox);

        _revealBtn = CreateFlatButton("Show", (_, _) => TogglePasswordVisibility());
        _revealBtn.Width = 58;
        _revealBtn.Height = 34;
        _revealBtn.Margin = new WpfThickness(6, 0, 0, 0);
        WpfGrid.SetColumn(_revealBtn, 1);
        pwdGrid.Children.Add(_revealBtn);
        authStack.Children.Add(pwdGrid);

        _forgotBtn = CreateLinkButton("Forgot password?", async (_, _) => await SendResetAsync());
        _forgotBtn.HorizontalAlignment = WpfHorizontalAlignment.Right;
        _forgotBtn.Margin = new WpfThickness(0, 0, 0, 12);
        authStack.Children.Add(_forgotBtn);

        _submitBtn = CreatePrimaryButton("Sign in", async (_, _) => await SubmitAuthAsync());
        authStack.Children.Add(_submitBtn);

        _statusText = new WpfTextBlock
        {
            TextWrapping = WpfTextWrapping.Wrap,
            FontSize = 12,
            Margin = new WpfThickness(0, 10, 0, 0),
            Visibility = Visibility.Collapsed
        };
        authStack.Children.Add(_statusText);

        _authPanel.Child = authStack;
        outer.Children.Add(_authPanel);

        _signedInPanel = new WpfBorder
        {
            Background = _cardBrush,
            BorderBrush = _borderBrush,
            BorderThickness = new WpfThickness(1),
            CornerRadius = new WpfCornerRadius(12),
            Padding = new WpfThickness(18)
        };

        var signedStack = new WpfStackPanel();
        signedStack.Children.Add(new WpfTextBlock
        {
            Text = "Signed in to Donut Studio",
            FontSize = 12,
            Foreground = _mutedBrush,
            Margin = new WpfThickness(0, 0, 0, 6)
        });

        _signedInName = new WpfTextBlock
        {
            FontSize = 17,
            FontWeight = WpfFontWeights.SemiBold,
            Foreground = _inkBrush
        };
        signedStack.Children.Add(_signedInName);

        _signedInEmail = new WpfTextBlock
        {
            FontSize = 12.5,
            Foreground = _mutedBrush,
            Margin = new WpfThickness(0, 2, 0, 16)
        };
        signedStack.Children.Add(_signedInEmail);

        var actionsRow = new WpfGrid();
        actionsRow.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        actionsRow.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(8) });
        actionsRow.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        _signOutBtn = CreateFlatButton("Sign out", async (_, _) => await HandleSignOutAsync());
        WpfGrid.SetColumn(_signOutBtn, 0);
        actionsRow.Children.Add(_signOutBtn);

        var doneBtn = CreatePrimaryButton("Done", (_, _) => Close());
        WpfGrid.SetColumn(doneBtn, 2);
        actionsRow.Children.Add(doneBtn);

        signedStack.Children.Add(actionsRow);
        _signedInPanel.Child = signedStack;
        outer.Children.Add(_signedInPanel);

        return new WpfScrollViewer
        {
            VerticalScrollBarVisibility = WpfScrollBarVisibility.Auto,
            Content = outer
        };
    }

    private void SyncState()
    {
        if (_session.IsSignedIn)
        {
            _authPanel.Visibility = Visibility.Collapsed;
            _signedInPanel.Visibility = Visibility.Visible;
            _signedInName.Text = _session.DisplayName;
            _signedInEmail.Text = _session.Email;
        }
        else
        {
            _authPanel.Visibility = Visibility.Visible;
            _signedInPanel.Visibility = Visibility.Collapsed;
            SyncAuthMode();
        }
    }

    private void SyncAuthMode()
    {
        _nameGroup.Visibility = _createMode ? Visibility.Visible : Visibility.Collapsed;
        _forgotBtn.Visibility = _createMode ? Visibility.Collapsed : Visibility.Visible;
        _submitBtn.Content = _createMode ? "Create account" : "Sign in";

        StyleTab(_signInTabBtn, !_createMode);
        StyleTab(_createTabBtn, _createMode);
    }

    private void StyleTab(WpfButton button, bool active)
    {
        button.Background = active ? _accentBrush : _inputBgBrush;
        button.Foreground = active ? _accentInkBrush : _mutedBrush;
        button.BorderBrush = active ? _accentBrush : _borderBrush;
    }

    private void TogglePasswordVisibility()
    {
        _passwordVisible = !_passwordVisible;
        if (_passwordVisible)
        {
            _passwordRevealBox.Text = _passwordBox.Password;
            _passwordBox.Visibility = Visibility.Collapsed;
            _passwordRevealBox.Visibility = Visibility.Visible;
            _revealBtn.Content = "Hide";
            _passwordRevealBox.Focus();
            _passwordRevealBox.CaretIndex = _passwordRevealBox.Text.Length;
        }
        else
        {
            _passwordBox.Password = _passwordRevealBox.Text;
            _passwordRevealBox.Visibility = Visibility.Collapsed;
            _passwordBox.Visibility = Visibility.Visible;
            _revealBtn.Content = "Show";
            _passwordBox.Focus();
        }
    }

    private string CurrentPassword() => _passwordVisible ? _passwordRevealBox.Text : _passwordBox.Password;

    private async Task SubmitAuthAsync()
    {
        if (_busy)
        {
            return;
        }

        SetBusy(true, _createMode ? "Creating account..." : "Signing in...");
        try
        {
            var password = CurrentPassword();
            var result = _createMode
                ? await _session.SignUpAsync(_nameBox.Text, _emailBox.Text, password)
                : await _session.SignInAsync(_emailBox.Text, password);

            if (result.Success)
            {
                _passwordBox.Password = string.Empty;
                _passwordRevealBox.Text = string.Empty;
                ClearStatus();
                SyncState();
            }
            else if (result.NeedsConfirmation)
            {
                _createMode = false;
                SyncAuthMode();
                ShowStatus(result.Message, isError: false);
            }
            else
            {
                ShowStatus(result.Message, isError: true);
            }
        }
        finally
        {
            SetBusy(false);
        }
    }

    private async Task SendResetAsync()
    {
        if (_busy)
        {
            return;
        }

        SetBusy(true, "Sending reset email...");
        try
        {
            var result = await _session.SendPasswordResetAsync(_emailBox.Text);
            ShowStatus(result.Message, isError: !result.Success);
        }
        finally
        {
            SetBusy(false);
        }
    }

    private async Task HandleSignOutAsync()
    {
        if (_busy)
        {
            return;
        }

        _busy = true;
        _signOutBtn.IsEnabled = false;
        try
        {
            await _session.SignOutAsync();
            SyncState();
        }
        finally
        {
            _signOutBtn.IsEnabled = true;
            _busy = false;
        }
    }

    private void SetBusy(bool busy, string? label = null)
    {
        _busy = busy;
        _submitBtn.IsEnabled = !busy;
        _signInTabBtn.IsEnabled = !busy;
        _createTabBtn.IsEnabled = !busy;
        _forgotBtn.IsEnabled = !busy;
        _submitBtn.Content = busy && label is not null ? label : (_createMode ? "Create account" : "Sign in");
    }

    private void ClearStatus()
    {
        _statusText.Text = string.Empty;
        _statusText.Visibility = Visibility.Collapsed;
    }

    private void ShowStatus(string message, bool isError)
    {
        _statusText.Text = message;
        _statusText.Foreground = isError ? _statusErrBrush : _statusOkBrush;
        _statusText.Visibility = Visibility.Visible;
    }

    private WpfTextBlock CreateFieldLabel(string text) => new()
    {
        Text = text,
        FontSize = 11.5,
        Foreground = _mutedBrush,
        Margin = new WpfThickness(0, 0, 0, 4)
    };

    private WpfTextBox CreateTextInput() => new()
    {
        Height = 34,
        Padding = new WpfThickness(10, 6, 10, 6),
        Background = _inputBgBrush,
        Foreground = _inkBrush,
        CaretBrush = _inkBrush,
        BorderBrush = _borderBrush,
        BorderThickness = new WpfThickness(1),
        FontSize = 13,
        VerticalContentAlignment = WpfVerticalAlignment.Center
    };

    private WpfButton CreatePrimaryButton(string text, RoutedEventHandler onClick)
    {
        var btn = CreateBaseButton(text, onClick);
        btn.Background = _accentBrush;
        btn.Foreground = _accentInkBrush;
        btn.BorderBrush = _accentBrush;
        btn.FontWeight = WpfFontWeights.SemiBold;
        return btn;
    }

    private WpfButton CreateFlatButton(string text, RoutedEventHandler onClick)
    {
        var btn = CreateBaseButton(text, onClick);
        btn.Background = _inputBgBrush;
        btn.Foreground = _inkBrush;
        btn.BorderBrush = _borderBrush;
        return btn;
    }

    private WpfButton CreateLinkButton(string text, RoutedEventHandler onClick)
    {
        var btn = new WpfButton
        {
            Content = text,
            Background = WpfBrushes.Transparent,
            BorderThickness = new WpfThickness(0),
            Foreground = _accentBrush,
            FontSize = 11.5,
            Cursor = WpfCursors.Hand,
            Padding = new WpfThickness(0)
        };
        btn.Click += onClick;
        return btn;
    }

    private WpfButton CreateBaseButton(string text, RoutedEventHandler onClick)
    {
        var btn = new WpfButton
        {
            Content = text,
            Height = 34,
            BorderThickness = new WpfThickness(1),
            FontSize = 12.5,
            Cursor = WpfCursors.Hand,
            Padding = new WpfThickness(12, 0, 12, 0)
        };
        btn.Template = BuildRoundedButtonTemplate();
        btn.Click += onClick;
        return btn;
    }

    private static System.Windows.Controls.ControlTemplate BuildRoundedButtonTemplate()
    {
        var template = new System.Windows.Controls.ControlTemplate(typeof(WpfButton));
        var border = new FrameworkElementFactory(typeof(WpfBorder));
        border.SetValue(WpfBorder.CornerRadiusProperty, new WpfCornerRadius(8));
        border.SetValue(WpfBorder.BackgroundProperty, new System.Windows.TemplateBindingExtension(WpfControl.BackgroundProperty));
        border.SetValue(WpfBorder.BorderBrushProperty, new System.Windows.TemplateBindingExtension(WpfControl.BorderBrushProperty));
        border.SetValue(WpfBorder.BorderThicknessProperty, new System.Windows.TemplateBindingExtension(WpfControl.BorderThicknessProperty));
        border.SetValue(WpfBorder.PaddingProperty, new System.Windows.TemplateBindingExtension(WpfControl.PaddingProperty));

        var presenter = new FrameworkElementFactory(typeof(System.Windows.Controls.ContentPresenter));
        presenter.SetValue(FrameworkElement.HorizontalAlignmentProperty, WpfHorizontalAlignment.Center);
        presenter.SetValue(FrameworkElement.VerticalAlignmentProperty, WpfVerticalAlignment.Center);
        border.AppendChild(presenter);

        template.VisualTree = border;
        return template;
    }

    private static WpfSolidColorBrush BrushFrom(byte r, byte g, byte b) =>
        new(WpfColor.FromRgb(r, g, b));
}
