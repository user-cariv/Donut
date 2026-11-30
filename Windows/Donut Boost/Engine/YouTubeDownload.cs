using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Web;

namespace DonutBoost.Engine;

internal static partial class YouTubeDownload
{
    internal static bool IsYouTubeHost(string input) =>
        Uri.TryCreate(input, UriKind.Absolute, out var uri) &&
        uri.Scheme is "http" or "https" &&
        uri.IdnHost is "youtube.com" or "www.youtube.com" or "m.youtube.com" or "youtu.be";

    internal static Uri? GetVideoUri(string input)
    {
        if (!IsYouTubeHost(input)) return null;
        var uri = new Uri(input);
        string[] segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
        string? id = uri.IdnHost == "youtu.be" ? segments is [var shortId] ? shortId : null
            : uri.AbsolutePath == "/watch" ? HttpUtility.ParseQueryString(uri.Query)["v"]
            : segments is ["shorts" or "live" or "embed", var videoId] ? videoId : null;
        return id is not null && VideoId().IsMatch(id) ? new Uri($"https://www.youtube.com/watch?v={id}") : null;
    }

    [GeneratedRegex(@"\A[A-Za-z0-9_-]{11}\z")]
    private static partial Regex VideoId();

    internal static async Task<(Uri Media, string FileName)> ResolveAsync(Uri video, IPAddress localAddress, CancellationToken token)
    {
        var (executable, runtime) = await YouTubeTools.GetAsync(token);

        var start = new ProcessStartInfo(executable)
        {
            WorkingDirectory = Path.GetDirectoryName(executable)!,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            RedirectStandardOutput = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            StandardErrorEncoding = System.Text.Encoding.UTF8
        };
        start.Environment["PYTHONIOENCODING"] = "utf-8";
        foreach (string argument in new[] { "--ignore-config", "--no-plugin-dirs",
            "--js-runtimes", $"deno:{runtime}", "--no-playlist", "--simulate", "--dump-single-json",
            "--format", "best[protocol=https]", "--check-formats", "--match-filter", "!is_live", "--proxy", "",
            "--socket-timeout", "15", "--retries", "2", "--user-agent", NetworkBondingManager.DownloadUserAgent,
            "--source-address", localAddress.ToString(), "--", video.AbsoluteUri })
        {
            start.ArgumentList.Add(argument);
        }

        token.ThrowIfCancellationRequested();
        using var process = Process.Start(start) ?? throw new IOException("Could not start yt-dlp.");
        var output = process.StandardOutput.ReadToEndAsync();
        var errors = process.StandardError.ReadToEndAsync();
        try
        {
            await process.WaitForExitAsync(token);
        }
        catch (OperationCanceledException)
        {
            try { process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) { }
            await process.WaitForExitAsync();
            await Task.WhenAll(output, errors);
            throw;
        }

        string result = await output;
        string error = (await errors).Trim();
        if (process.ExitCode != 0)
            throw new IOException(error.Split('\n').LastOrDefault()?.Trim() is { Length: > 0 } reason
                ? reason : "yt-dlp could not resolve this video.");
        if (string.IsNullOrWhiteSpace(result))
            throw new IOException("YouTube did not provide a downloadable video with audio.");
        using var json = JsonDocument.Parse(result);
        var entry = json.RootElement;
        if (!entry.TryGetProperty("url", out var url) || url.ValueKind != JsonValueKind.String ||
            !Uri.TryCreate(url.GetString(), UriKind.Absolute, out var media) || media.Scheme != Uri.UriSchemeHttps ||
            !media.IsDefaultPort || media.UserInfo.Length != 0 ||
            !media.IdnHost.EndsWith(".googlevideo.com", StringComparison.OrdinalIgnoreCase))
            throw new IOException("YouTube did not provide a supported direct video stream.");
        string title = entry.TryGetProperty("title", out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? "YouTube video" : "YouTube video";
        string extension = entry.TryGetProperty("ext", out var ext) && ext.ValueKind == JsonValueKind.String &&
            ext.GetString() == "webm" ? "webm" : "mp4";
        return (media, $"{title[..Math.Min(title.Length, 100)]} [{HttpUtility.ParseQueryString(video.Query)["v"]}].{extension}");
    }
}
