using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using System.Threading.Tasks;

namespace DonutBlocker.Services;

public sealed record UpdateInfo(Version Version, string Notes, string Url, string Sha256);

/// <summary>
/// In-app updates. You host a small JSON file (see windows-update.json) and the installer it points to.
/// The installer runs with administrator rights, so it is only started when:
///   - the download address is HTTPS,
///   - the file's SHA-256 matches the one in the JSON, and
///   - it was saved in a folder that normal (non-admin) programs cannot write to.
/// For the strongest protection, also code-sign the installer.
/// </summary>
public static class UpdateService
{
    private const string ReleaseRoot = "https://user-cariv.github.io/Donut-Studio/ad-blocker/windows/";
    public const string UpdateUrl = ReleaseRoot + "update.json";

    private const long MaxInstallerBytes = 300L * 1024 * 1024;

    private static readonly HttpClient Http = CreateHttp();

    private static HttpClient CreateHttp()
    {
        var c = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromMinutes(10) };
        c.DefaultRequestHeaders.UserAgent.ParseAdd("DonutBlocker/1.0");
        return c;
    }

    public static Version Current => Assembly.GetExecutingAssembly().GetName().Version ?? new Version(1, 0, 0, 0);

    public static bool IsConfigured => StartupTask.IsInstalledLocation();

    private static bool IsHttps(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var u) && u.AbsoluteUri.StartsWith(ReleaseRoot, StringComparison.Ordinal);

    private static bool IsSha256(string s)
    {
        if (s.Length != 64) return false;
        foreach (char c in s)
            if (!Uri.IsHexDigit(c)) return false;
        return true;
    }

    /// <summary>Returns the newer version, or null when you are up to date (or the check failed).</summary>
    public static async Task<UpdateInfo?> CheckAsync()
    {
        if (!IsConfigured || !IsHttps(UpdateUrl)) return null;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, UpdateUrl);
            request.Headers.CacheControl = new System.Net.Http.Headers.CacheControlHeaderValue { NoCache = true };
            using var response = await Http.SendAsync(request);
            response.EnsureSuccessStatusCode();
            var json = await response.Content.ReadAsStringAsync();
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            var versionText = root.GetProperty("version").GetString() ?? "";
            var url = root.GetProperty("download").GetString() ?? "";
            var sha = (root.TryGetProperty("sha256", out var h) ? h.GetString() : null) ?? "";
            var notes = root.TryGetProperty("notes", out var n) ? n.GetString() ?? "" : "";
            if (notes.Length > 300) notes = notes.Substring(0, 300);

            // No hash or no HTTPS means we refuse to offer the update at all.
            if (!IsHttps(url) || !IsSha256(sha)) return null;
            if (!Version.TryParse(versionText, out var version)) return null;
            return version > Current ? new UpdateInfo(version, notes, url, sha) : null;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>Downloads the installer into an admin-only folder and checks its hash. Returns null on any problem.</summary>
    public static async Task<string?> DownloadAsync(UpdateInfo update, IProgress<double> progress)
    {
        string? path = null;
        try
        {
            if (!IsHttps(update.Url) || !IsSha256(update.Sha256)) return null;

            var dir = CreateSecureFolder();
            path = Path.Combine(dir, "DonutBlockerSetup.exe");

            using (var response = await Http.GetAsync(update.Url, HttpCompletionOption.ResponseHeadersRead))
            {
                response.EnsureSuccessStatusCode();
                long total = response.Content.Headers.ContentLength ?? -1;
                if (total > MaxInstallerBytes) throw new InvalidDataException("Installer too large.");

                using var input = await response.Content.ReadAsStreamAsync();
                using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                var buffer = new byte[81920];
                long done = 0;
                int read;
                while ((read = await input.ReadAsync(buffer, 0, buffer.Length)) > 0)
                {
                    done += read;
                    if (done > MaxInstallerBytes) throw new InvalidDataException("installer too large");
                    await output.WriteAsync(buffer, 0, read);
                    if (total > 0) progress.Report((double)done / total);
                }
            }

            string actual;
            using (var check = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                actual = Convert.ToHexString(SHA256.HashData(check));

            if (!string.Equals(actual, update.Sha256, StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(path); } catch { }
                return null;                              // wrong or tampered file: never run it
            }

            progress.Report(1);
            return path;
        }
        catch
        {
            try { if (path != null) File.Delete(path); } catch { }
            return null;
        }
    }

    // A fresh, randomly named folder that only Administrators and SYSTEM can write to.
    private static string CreateSecureFolder()
    {
        var root = Path.Combine(
            AppContext.BaseDirectory, "update");
        var dir = Path.Combine(root, Guid.NewGuid().ToString("N"));

        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);   // do not inherit "Users can write"
        var flags = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(
            new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            FileSystemRights.FullControl, flags, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(
            new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
            FileSystemRights.FullControl, flags, PropagationFlags.None, AccessControlType.Allow));

        Directory.CreateDirectory(root);
        new DirectoryInfo(dir).Create(security);
        return dir;
    }

    public static void RunInstaller(string path)
    {
        Process.Start(new ProcessStartInfo(path, "/SILENT /CLOSEAPPLICATIONS /DONUTUPDATE=1")
        {
            UseShellExecute = true
        });
    }
}
