using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Donut;

internal sealed record WindowsUpdate(Version Version, Uri DownloadUrl, string Digest)
{
    private const string Repository = "user-cariv/Donut-Studio";
    private static readonly string[] AssetNames = ["Install-Donut-Convert.exe", "Install-Donut-Convert-win-x64.exe"];
    private const int PageSize = 100;
    private static readonly HttpClient Client = new();

    internal static async Task<WindowsUpdate?> FindAsync()
    {
        if (RuntimeInformation.ProcessArchitecture != Architecture.X64)
            throw new PlatformNotSupportedException("The update channel provides the Windows x64 installer.");

        Version installedVersion = typeof(WindowsUpdate).Assembly.GetName().Version!;
        WindowsUpdate? latest = null;
        for (int page = 1; ; page++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get,
                $"https://api.github.com/repos/{Repository}/releases?per_page={PageSize}&page={page}");
            request.Headers.UserAgent.ParseAdd("Donut-Convert");
            request.Headers.Accept.ParseAdd("application/vnd.github+json");
            using var response = await Client.SendAsync(request);
            response.EnsureSuccessStatusCode();
            var releases = await response.Content.ReadFromJsonAsync<Release[]>()
                ?? throw new InvalidDataException("GitHub returned an empty release list.");

            foreach (var release in releases)
            {
                if (release.Draft || release.Prerelease ||
                    !Regex.IsMatch(release.Tag, @"\Awindows-v[0-9]+\.[0-9]+\.[0-9]+\z") ||
                    !Version.TryParse(release.Tag["windows-v".Length..] + ".0", out var version) ||
                    version <= (latest?.Version ?? installedVersion))
                    continue;

                foreach (string assetName in AssetNames)
                {
                    string expectedUrl = $"https://github.com/{Repository}/releases/download/{release.Tag}/{assetName}";
                    var asset = release.Assets.FirstOrDefault(asset =>
                        asset.Name == assetName && asset.DownloadUrl == expectedUrl && asset.State == "uploaded");
                    if (asset is null)
                        continue;

                    latest = new WindowsUpdate(version, new Uri(expectedUrl), asset.Digest ?? "");
                    break;
                }
            }

            if (releases.Length < PageSize)
                return latest;
        }
    }

    internal async Task<string> DownloadAsync()
    {
        if (!Regex.IsMatch(Digest, @"\Asha256:[0-9a-fA-F]{64}\z"))
            throw new InvalidDataException("GitHub did not provide a valid installer checksum.");

        string directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Donut Convert", "Updates");
        Directory.CreateDirectory(directory);
        string path = Path.Combine(directory, $"Donut-Convert-Setup-{Guid.NewGuid():N}.exe");
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
        try
        {
            using var response = await Client.GetAsync(DownloadUrl, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            await using var file = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite,
                FileShare.None, 81920, FileOptions.Asynchronous);
            await response.Content.CopyToAsync(file, timeout.Token);
            file.Position = 0;
            byte[] hash = await SHA256.HashDataAsync(file, timeout.Token);
            if (!Convert.ToHexString(hash).Equals(Digest["sha256:".Length..], StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("The downloaded installer did not match its published checksum.");
            return path;
        }
        catch
        {
            DeleteInstaller(path);
            throw;
        }
    }

    internal static void DeleteInstaller(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private sealed record Release(
        [property: JsonPropertyName("tag_name")] string Tag,
        bool Draft,
        bool Prerelease,
        Asset[] Assets);

    private sealed record Asset(
        string Name,
        string State,
        [property: JsonPropertyName("browser_download_url")] string DownloadUrl,
        string? Digest);
}
