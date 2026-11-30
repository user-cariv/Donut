using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;

namespace DonutBoost.Engine;

internal static class YouTubeTools
{
    private static readonly HttpClient Client = new() { Timeout = TimeSpan.FromMinutes(5) };
    private static string ToolsFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "DonutBoost", "video-tools");

    internal static async Task<(string Downloader, string Runtime)> GetAsync(CancellationToken token)
    {
        string tools = ToolsFolder;
        string downloader = await InstallAsync(Path.Combine(tools, "yt-dlp-2026.11.23"), "yt-dlp.exe",
            "https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp.exe",
            "622ED48023CAC1DAA52A3BF3A6AC38F03514DE214B5F0FA069389FD0F6D17E5C", null, token);
        string runtime = await InstallAsync(Path.Combine(tools, "deno-2.9.8"), "deno.exe",
            "https://github.com/denoland/deno/releases/download/v2.9.8/deno-x86_64-pc-windows-msvc.zip",
            "CBA84B26E0DF5AE7F74FC66B86A95B866872A86292EBD84FA1E959927EDD93BF",
            "924397800533D3EB0ED0C889B20AD70E18B970D93ACD8135BC043F425E528266", token);
        return (downloader, runtime);
    }

    internal static Task<string> GetMergerAsync(CancellationToken token) =>
        InstallAsync(Path.Combine(ToolsFolder, "ffmpeg-9.1"), "ffmpeg.exe",
            "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
            "B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD",
            "ED8F66CB877087A96F5BBB40A2944F0E764F2AD8870D5CB647360D912E62BC07",
            token, "ffmpeg-9.1-essentials_build/bin/ffmpeg.exe");

    private static async Task<string> InstallAsync(string folder, string name, string url, string expectedHash,
        string? extractedHash, CancellationToken token, string? archivePath = null)
    {
        string executable = Path.Combine(folder, name);
        string? entryPath = archivePath ?? (extractedHash is not null ? name : null);
        string executableHash = extractedHash ?? expectedHash;
        if (File.Exists(executable) && await HasHashAsync(executable, executableHash, token)) return executable;

        Directory.CreateDirectory(folder);
        string download = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".download");
        string extracted = download + ".exe";
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromMinutes(archivePath is null ? 5 : 15));
            using var response = await Client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            await using (var file = new FileStream(download, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920, true))
            {
                await response.Content.CopyToAsync(file, timeout.Token);
                file.Position = 0;
                string hash = Convert.ToHexString(await SHA256.HashDataAsync(file, timeout.Token));
                if (!string.Equals(hash, expectedHash, StringComparison.Ordinal))
                    throw new IOException($"The official download for {name} failed its SHA-256 check.");
                if (entryPath is not null)
                {
                    using var archive = new ZipArchive(file, ZipArchiveMode.Read, leaveOpen: true);
                    var entry = archive.GetEntry(entryPath) ?? throw new IOException($"The official archive is missing {name}.");
                    await using var input = entry.Open();
                    await using var output = new FileStream(extracted, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true);
                    await input.CopyToAsync(output, timeout.Token);
                }
            }
            timeout.Token.ThrowIfCancellationRequested();
            if (extractedHash is not null && !await HasHashAsync(extracted, extractedHash, timeout.Token))
                throw new IOException($"Extracted {name} failed its SHA-256 check.");
            File.Move(entryPath is null ? download : extracted, executable, overwrite: true);
            return executable;
        }
        finally
        {
            File.Delete(download);
            File.Delete(extracted);
        }
    }

    private static async Task<bool> HasHashAsync(string path, string expected, CancellationToken token)
    {
        try
        {
            await using var file = File.OpenRead(path);
            return Convert.ToHexString(await SHA256.HashDataAsync(file, token)) == expected;
        }
        catch (FileNotFoundException) { return false; }
    }
}
