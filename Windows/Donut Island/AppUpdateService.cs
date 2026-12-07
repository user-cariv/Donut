using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;

namespace WinIsland;

internal sealed class AppUpdateService : IDisposable
{
    private static readonly Uri ManifestUri = new(
        "https://github.com/user-cariv/Donut-Studio/releases/download/v1.0.16/Donut-Island-Windows-Update.json");
    private const string InstallerPathPrefix = "/user-cariv/Donut-Studio/releases/download/";
    private const long MaximumInstallerSize = 300L * 1024 * 1024;
    private static readonly JsonSerializerOptions ManifestOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };
    private readonly HttpClient _httpClient = new() { Timeout = Timeout.InfiniteTimeSpan };

    public AppUpdateService()
    {
        _httpClient.DefaultRequestHeaders.UserAgent.ParseAdd("Donut-Island-Updater/1.0");
    }

    public async Task<AvailableUpdate?> CheckLatestAsync(Version currentVersion, CancellationToken cancellationToken)
    {
        using var manifestTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        manifestTimeout.CancelAfter(TimeSpan.FromSeconds(15));

        var manifestUrl = new UriBuilder(ManifestUri)
        {
            Query = "current=" + Uri.EscapeDataString(currentVersion.ToString())
        }.Uri;
        using var manifestRequest = new HttpRequestMessage(HttpMethod.Get, manifestUrl);
        manifestRequest.Headers.CacheControl = new() { NoCache = true };
        using var manifestResponse = await _httpClient.SendAsync(
            manifestRequest, HttpCompletionOption.ResponseHeadersRead, manifestTimeout.Token);
        manifestResponse.EnsureSuccessStatusCode();

        await using var manifestStream = await manifestResponse.Content.ReadAsStreamAsync(manifestTimeout.Token);
        var manifest = await JsonSerializer.DeserializeAsync<UpdateManifest>(
            manifestStream, ManifestOptions, manifestTimeout.Token);
        if (manifest == null
            || !Version.TryParse(manifest.Version, out var latestVersion)
            || latestVersion.Build < 0
            || string.IsNullOrWhiteSpace(manifest.DownloadUrl)
            || string.IsNullOrWhiteSpace(manifest.Sha256))
            throw new InvalidDataException("The update manifest is incomplete or invalid.");

        if (latestVersion <= currentVersion) return null;

        if (!Uri.TryCreate(manifest.DownloadUrl, UriKind.Absolute, out var downloadUri)
            || downloadUri.Scheme != Uri.UriSchemeHttps
            || !string.Equals(downloadUri.Host, "github.com", StringComparison.OrdinalIgnoreCase)
            || !downloadUri.AbsolutePath.StartsWith(InstallerPathPrefix, StringComparison.Ordinal)
            || !downloadUri.AbsolutePath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The update download URL is not trusted.");

        if (manifest.Sha256.Length != 64 || !manifest.Sha256.All(Uri.IsHexDigit))
            throw new InvalidDataException("The update checksum is invalid.");

        return new AvailableUpdate(latestVersion, downloadUri, manifest.Sha256);
    }

    public async Task<string> DownloadAsync(AvailableUpdate update, CancellationToken cancellationToken)
    {
        using var downloadTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        downloadTimeout.CancelAfter(TimeSpan.FromMinutes(10));

        using var downloadRequest = new HttpRequestMessage(HttpMethod.Get, update.DownloadUri);
        downloadRequest.Headers.CacheControl = new() { NoCache = true };
        using var downloadResponse = await _httpClient.SendAsync(
            downloadRequest, HttpCompletionOption.ResponseHeadersRead, downloadTimeout.Token);
        downloadResponse.EnsureSuccessStatusCode();
        if (downloadResponse.Content.Headers.ContentLength > MaximumInstallerSize)
            throw new InvalidDataException("The update installer exceeds the supported size.");

        var installerPath = Path.Combine(
            Path.GetTempPath(),
            $"Donut-Island-Setup-{update.Version}-{Guid.NewGuid():N}.exe");
        var downloadComplete = false;
        try
        {
            await using (var destination = new FileStream(
                installerPath, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None,
                81920, FileOptions.Asynchronous | FileOptions.SequentialScan))
            await using (var source = await downloadResponse.Content.ReadAsStreamAsync(downloadTimeout.Token))
            {
                await source.CopyToAsync(destination, downloadTimeout.Token);
                await destination.FlushAsync(downloadTimeout.Token);
                destination.Position = 0;
                var actualHash = Convert.ToHexString(
                    await SHA256.HashDataAsync(destination, downloadTimeout.Token));
                if (!actualHash.Equals(update.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("The update installer checksum does not match.");
            }

            downloadComplete = true;
            return installerPath;
        }
        finally
        {
            if (!downloadComplete && File.Exists(installerPath))
                File.Delete(installerPath);
        }
    }

    public void Dispose() => _httpClient.Dispose();

    private sealed class UpdateManifest
    {
        public string? Version { get; set; }
        public string? DownloadUrl { get; set; }
        public string? Sha256 { get; set; }
    }
}

internal sealed record AvailableUpdate(Version Version, Uri DownloadUri, string Sha256);
