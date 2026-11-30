using System.Diagnostics;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using DonutBoost.Models;
using Microsoft.Win32.SafeHandles;
using MonoTorrent;
using MonoTorrent.Client;

namespace DonutBoost.Engine;

public class MultiChannelDownloader
{
    private const int MaxTorrentMetadataBytes = 10 * 1024 * 1024;
    private readonly NetworkBondingManager _bondingManager;
    private readonly LicenseManager? _licenseManager;
    private readonly BandwidthThrottler _throttler = new();
    private CancellationTokenSource? _cts;
    private DownloadSession? _currentSession;
    private FileStream? _fileStream;
    private readonly object _fileLock = new();
    private readonly SemaphoreSlim _downloadGate = new(1, 1);
    private volatile bool _isPaused = false;
    private ClientEngine? _torrentEngine;
    private TorrentManager? _torrentManager;

    public DownloadSession? CurrentSession => _currentSession;
    public bool IsPaused => _isPaused;
    public bool BondTorrentPeers { get; set; } = true;
    public BandwidthThrottler Throttler => _throttler;
    internal UsenetServer? UsenetSettings { get; set; }

    public event Action<DownloadSession>? ProgressUpdated;
    public event Action<DownloadSession>? StatusChanged;
    public event Action<string>? LogReceived;

    public MultiChannelDownloader(NetworkBondingManager bondingManager, LicenseManager? licenseManager = null)
    {
        _bondingManager = bondingManager;
        _licenseManager = licenseManager;
    }

    public void Pause()
    {
        if (_currentSession is { Status: DownloadStatus.Downloading })
        {
            _isPaused = true;
            _currentSession.Status = DownloadStatus.Paused;
            _currentSession.CombinedSpeedBps = 0;
            if (_torrentManager != null)
                _ = PauseTorrentSafelyAsync(_torrentManager);
            // Physical adapter rates keep updating while the file transfer is paused.
            StatusChanged?.Invoke(_currentSession);
            ProgressUpdated?.Invoke(_currentSession);
            LogReceived?.Invoke("⏸ Download paused by user. Sockets suspended safely.");
        }
    }

    public void Resume()
    {
        if (_currentSession != null && _currentSession.Status == DownloadStatus.Paused)
        {
            _isPaused = false;
            _currentSession.Status = DownloadStatus.Downloading;
            if (_torrentManager != null)
                _ = ResumeTorrentSafelyAsync(_torrentManager);
            StatusChanged?.Invoke(_currentSession);
            LogReceived?.Invoke("▶ Resuming download pipeline...");
        }
    }

    private async Task PauseTorrentSafelyAsync(TorrentManager manager)
    {
        try { await manager.PauseAsync(); }
        catch (Exception ex) { LogReceived?.Invoke($"Could not pause torrent cleanly: {ex.Message}"); }
    }

    private async Task ResumeTorrentSafelyAsync(TorrentManager manager)
    {
        try { await manager.StartAsync(); }
        catch (Exception ex) { LogReceived?.Invoke($"Could not resume torrent cleanly: {ex.Message}"); }
    }

    public async Task StartDownloadAsync(string url, string outputFolder, CancellationToken externalToken = default,
        long? expectedBytes = null, string? browserCookieHeader = null)
    {
        await _downloadGate.WaitAsync(externalToken);
        try
        {
            _cts = CancellationTokenSource.CreateLinkedTokenSource(externalToken);
            var token = _cts.Token;
            _isPaused = false;
            _throttler.ResetSchedule();
            foreach (var adapter in _bondingManager.Adapters)
                adapter.TransferDataLimit.Reset();

            try
            {
                await StartDownloadCoreAsync(url, outputFolder, token, expectedBytes, browserCookieHeader, allowMediaRefresh: true);
            }
            catch (VideoLinkExpiredException) when (!token.IsCancellationRequested)
            {
                LogReceived?.Invoke("Refreshing the YouTube media link. Verified saved bytes will be reused when available.");
                await StartDownloadCoreAsync(url, outputFolder, token, expectedBytes, browserCookieHeader, allowMediaRefresh: false);
            }
        }
        finally
        {
            Interlocked.Exchange(ref _cts, null)?.Dispose();
            _downloadGate.Release();
        }
    }

    private async Task StartDownloadCoreAsync(string url, string outputFolder, CancellationToken token,
        long? expectedBytes, string? browserCookieHeader, bool allowMediaRefresh)
    {
        var session = new DownloadSession
        {
            Url = url,
            Status = DownloadStatus.Probing
        };
        _currentSession = session;
        StatusChanged?.Invoke(session);
        string? checkpointPath = null;
        DirectDownloadCheckpoint? checkpoint = null;
        string? partialPath = null;
        string? audioPath = null;
        string? mergedPath = null;
        bool readyToFinalize = false;
        string? supersededVideoPartial = null;
        string? videoCheckpointPath = null;

        void RemoveSupersededVideoPartial()
        {
            if (supersededVideoPartial is null) return;
            try
            {
                File.Delete(supersededVideoPartial);
                supersededVideoPartial = null;
                if (checkpoint is null && videoCheckpointPath is not null)
                    File.Delete(videoCheckpointPath);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                LogReceived?.Invoke($"Could not remove the replaced video partial: {ex.Message}");
            }
        }
        var browserClients = new Dictionary<string, HttpClient>();
        AddressFamily? videoAddressFamily = null;
        using var stopProbes = CancellationTokenSource.CreateLinkedTokenSource(token);
        Task<AdapterProbe>[] probeTasks = [];

        HttpClient GetClient(NetworkAdapterInfo adapter)
        {
            if (browserCookieHeader is null && videoAddressFamily is null) return _bondingManager.GetOrCreateClient(adapter);
            lock (browserClients)
            {
                if (!browserClients.TryGetValue(adapter.Id, out var client))
                {
                    client = _bondingManager.CreateBoundClient(adapter, browserCookieHeader, videoAddressFamily);
                    browserClients.Add(adapter.Id, client);
                }
                return client;
            }
        }

        void SaveCheckpoint()
        {
            lock (_fileLock)
            {
                if (checkpoint is null || checkpointPath is null || _fileStream is null) return;
                long prefix = session.Chunks.Count > 0 ? session.Chunks[0].StartOffset : checkpoint.ContiguousBytes;
                foreach (var chunk in session.Chunks)
                {
                    prefix += chunk.BytesDownloaded;
                    if (chunk.BytesDownloaded < chunk.TotalBytes) break;
                }
                if (prefix == checkpoint.ContiguousBytes) return;
                try
                {
                    _fileStream.Flush(flushToDisk: true);
                    var updated = checkpoint with { ContiguousBytes = prefix };
                    updated.Save(checkpointPath);
                    checkpoint = updated;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    LogReceived?.Invoke($"Could not save download progress: {ex.Message}");
                }
            }
        }

        try
        {
            // Security verification: Valid active session token required to open sockets
            if (_licenseManager != null && !_licenseManager.ValidateActiveSessionToken())
            {
                LogReceived?.Invoke("🔒 Security: Active valid license token required to boost downloads.");
                session.Status = DownloadStatus.Failed;
                session.ErrorMessage = "Active valid license required.";
                StatusChanged?.Invoke(session);
                return;
            }

            if (IsTorrentInput(url))
            {
                await StartTorrentDownloadAsync(url, outputFolder, session, token);
                return;
            }

            if (UsenetDownload.IsInput(url))
            {
                var server = UsenetSettings ?? throw new InvalidOperationException("Configure your Usenet provider from the NZB picker.");
                session.FileName = Path.GetFileName(url);
                session.Status = DownloadStatus.Downloading;
                StatusChanged?.Invoke(session);
                var elapsed = Stopwatch.StartNew();
                var usenet = UsenetDownload.RunAsync(url, outputFolder, server,
                    _bondingManager.GetActiveEnabledAdapters, _throttler, () => _isPaused, (bytes, adapter) =>
                    {
                        adapter.AddDownloadedBytes(bytes);
                        session.AddDownloadedBytes(bytes);
                    }, token);
                long previousBytes = 0;
                TimeSpan previousTime = TimeSpan.Zero;
                while (await Task.WhenAny(usenet, Task.Delay(500)) != usenet)
                {
                    long bytes = session.DownloadedBytes;
                    var now = elapsed.Elapsed;
                    session.UpdateSpeed(_isPaused ? 0 : (bytes - previousBytes) / (now - previousTime).TotalSeconds);
                    ProgressUpdated?.Invoke(session);
                    previousBytes = bytes;
                    previousTime = now;
                }
                session.DestinationPath = await usenet;
                session.TotalBytes = session.DownloadedBytes;
                session.UpdateSpeed(session.DownloadedBytes / Math.Max(0.001, elapsed.Elapsed.TotalSeconds));
                session.Status = DownloadStatus.Completed;
                ProgressUpdated?.Invoke(session);
                StatusChanged?.Invoke(session);
                LogReceived?.Invoke($"Usenet download completed. Files saved to {session.DestinationPath}");
                return;
            }

            // 1. Check enabled adapters
            var allAdapters = _bondingManager.Adapters.Where(a => a.IsOnline && a.HasDownloadAddress).ToList();
            var enabledAdapters = allAdapters.Where(a => a.IsEnabled).ToList();
            if (enabledAdapters.Count == 0)
            {
                throw new InvalidOperationException("No active network adapters selected! Please ensure Wi-Fi is connected or plug in your phone with USB Tethering.");
            }
            if (AllAdapterDataLimitsReached(enabledAdapters))
                throw new IOException("The selected adapters reached their data limits. Raise a limit or select another adapter and retry.");

            LogReceived?.Invoke($"Found {allAdapters.Count} network connection(s) available for download ({enabledAdapters.Count} enabled):");
            foreach (var adp in allAdapters)
            {
                LogReceived?.Invoke($"  → [{adp.IconGlyph} {adp.Name}] ({adp.TypeLabel}) IP: {adp.LocalIp ?? adp.LocalIPv6} - Enabled: {adp.IsEnabled}");
            }

            // Reset adapter metrics for fresh download
            foreach (var adp in allAdapters)
            {
                adp.TotalBytesDownloaded = 0;
            }

            string? videoFileName = null;
            Uri? videoAudio = null;
            string? videoMerger = null;
            string normalizedUrl;
            if (YouTubeDownload.IsYouTubeHost(url))
            {
                if (browserCookieHeader is not null || expectedBytes.HasValue)
                    throw new IOException("Send the YouTube video link directly to Donut Boost.");
                var video = YouTubeDownload.GetVideoUri(url) ??
                    throw new InvalidOperationException("Send a link to one YouTube video.");
                videoCheckpointPath = DirectDownloadCheckpoint.GetPath(video.AbsoluteUri, outputFolder);
                session.FileName = "Resolving YouTube video";
                StatusChanged?.Invoke(session);
                var media = await ResolveVideoOnSelectedLinksAsync(video, enabledAdapters, token);
                normalizedUrl = media.Streams.Media.AbsoluteUri;
                videoFileName = SanitizeFileName(media.Streams.FileName);
                videoAddressFamily = media.Family;
                videoAudio = media.Streams.Audio;
                if (media.Streams.Height is int height)
                    LogReceived?.Invoke($"YouTube selected {height}p.");
                if (videoAudio is not null)
                {
                    session.ProgressSpan = 90;
                    session.FileName = "Preparing HD video tools";
                    StatusChanged?.Invoke(session);
                    videoMerger = await YouTubeTools.GetMergerAsync(token);
                }
            }
            else
            {
                normalizedUrl = NormalizeDownloadUrl(url);
            }
            if (browserCookieHeader is not null && !normalizedUrl.StartsWith("https://", StringComparison.Ordinal))
                throw new InvalidOperationException("Signed-in downloads require a direct HTTPS link.");
            session.Url = normalizedUrl;
            bool requireFileResponse = browserCookieHeader is not null || expectedBytes.HasValue || videoFileName is not null;
            bool refreshVideoOnFailure = videoFileName is not null && allowMediaRefresh;
            int rejectedVideoProbe = 0;
            var probeClock = Stopwatch.StartNew();
            async Task<AdapterProbe> ProbeAdapterAsync(NetworkAdapterInfo adapter, CancellationToken probeToken)
            {
                using var adapterTransfer = new AdapterTransferCancellation(adapter, probeToken);
                using var probeTimeout = CancellationTokenSource.CreateLinkedTokenSource(adapterTransfer.Token);
                probeTimeout.CancelAfter(TimeSpan.FromSeconds(16));
                try
                {
                    var probe = await ProbeUrlAsync(GetClient(adapter), normalizedUrl, probeTimeout.Token,
                        requireFileResponse, refreshVideoOnFailure);
                    if (!probe.Reachable)
                        LogReceived?.Invoke($"[{adapter.Name}] The server did not accept the download probe.");
                    return new AdapterProbe(adapter, probe);
                }
                catch (VideoLinkExpiredException)
                {
                    Interlocked.Exchange(ref rejectedVideoProbe, 1);
                    return new AdapterProbe(adapter, default);
                }
                catch (OperationCanceledException) when (!token.IsCancellationRequested)
                {
                    if (!adapterTransfer.Token.IsCancellationRequested)
                        LogReceived?.Invoke($"[{adapter.Name}] Download probe timed out.");
                    return new AdapterProbe(adapter, default);
                }
            }
            bool pinSignedInRoute = browserCookieHeader is not null;
            var probeCandidates = enabledAdapters.Where(adapter => !adapter.TransferDataLimit.IsReached);
            probeTasks = pinSignedInRoute ? Array.Empty<Task<AdapterProbe>>() :
                probeCandidates.Select(adapter => ProbeAdapterAsync(adapter, stopProbes.Token)).ToArray();
            var pendingProbes = probeTasks.ToList();
            var reachable = new List<AdapterProbe>();
            var failedInitialProbes = new HashSet<string>();
            if (pinSignedInRoute)
            {
                foreach (var adapter in probeCandidates)
                {
                    var result = await ProbeAdapterAsync(adapter, stopProbes.Token);
                    token.ThrowIfCancellationRequested();
                    if (result.Probe.Reachable && (!expectedBytes.HasValue || result.Probe.TotalSize == expectedBytes.Value))
                    {
                        reachable.Add(result);
                        break;
                    }
                }
            }
            while (pendingProbes.Count > 0)
            {
                var finished = await Task.WhenAny(pendingProbes);
                pendingProbes.Remove(finished);
                var result = await finished;
                if (!result.Probe.Reachable)
                {
                    failedInitialProbes.Add(result.Adapter.Id);
                    continue;
                }
                if (expectedBytes.HasValue && result.Probe.TotalSize != expectedBytes.Value)
                    continue;

                reachable.Add(result);
                // The strong validator lets slower links prove compatibility and join
                // after the first link has already started writing the file.
                if (result.Probe.SupportsRanges && result.Probe.TotalSize > 0 && result.Probe.EntityTag is not null)
                    break;
            }
            if (reachable.Count == 0)
            {
                if (Volatile.Read(ref rejectedVideoProbe) != 0) throw new VideoLinkExpiredException();
                if (expectedBytes.HasValue)
                    throw new IOException("Donut Boost could not verify the browser's file. Continue the download in the browser.");
                if (browserCookieHeader is not null)
                    throw new IOException("Donut Boost could not receive the signed-in file. Use the direct HTTPS file link or download it in the browser.");
                throw new IOException("No selected adapter could open this download. If the server generated a temporary URL, try a fresh direct link.");
            }

            var selected = reachable.FirstOrDefault(p => p.Probe.SupportsRanges && p.Probe.TotalSize > 0 && p.Probe.EntityTag is not null)
                ?? reachable.FirstOrDefault(p => p.Probe.SupportsRanges && p.Probe.TotalSize > 0)
                ?? reachable[0];
            var (fileName, totalSize, supportsRanges, _, entityTag) = selected.Probe;
            fileName = videoFileName ?? fileName;
            bool splitDownload = !pinSignedInRoute && supportsRanges && totalSize > 0 && entityTag is not null;
            var rangeAdapters = reachable
                .Where(p => splitDownload && p.Probe.SupportsRanges && p.Probe.TotalSize == totalSize &&
                    p.Probe.EntityTag == entityTag)
                .Select(p => p.Adapter)
                .ToList();
            foreach (var probe in reachable.Where(p => splitDownload && !rangeAdapters.Contains(p.Adapter)))
                LogReceived?.Invoke($"[{probe.Adapter.Name}] The server did not confirm compatible byte ranges on this connection.");

            session.FileName = fileName;
            session.TotalBytes = totalSize;
            session.SupportsRangeRequests = splitDownload;
            Directory.CreateDirectory(outputFolder);
            lock (_fileLock)
            {
                if (splitDownload)
                {
                    checkpointPath = videoCheckpointPath ?? DirectDownloadCheckpoint.GetPath(normalizedUrl, outputFolder);
                    checkpoint = DirectDownloadCheckpoint.Load(checkpointPath, outputFolder, entityTag!, totalSize);
                }
                if (checkpoint is null && videoCheckpointPath is not null &&
                    DirectDownloadCheckpoint.LoadSaved(videoCheckpointPath, outputFolder) is { } stale)
                    supersededVideoPartial = Path.Combine(outputFolder, stale.PartialName);
                bool resuming = checkpoint is not null;
                if (resuming)
                {
                    partialPath = Path.Combine(outputFolder, checkpoint!.PartialName);
                    _fileStream = new FileStream(partialPath, FileMode.Open, FileAccess.Write, FileShare.Read,
                        64 * 1024, useAsync: true);
                    session.DownloadedBytes = checkpoint.ContiguousBytes;
                    session.DestinationPath = partialPath;
                    LogReceived?.Invoke($"Resuming from {session.FormattedDownloadedSize} saved on this device.");
                }
                else
                {
                    _fileStream = OpenUniqueDestinationFile(outputFolder, fileName + ".donutpart", out string path);
                    partialPath = session.DestinationPath = path;
                }
                try
                {
                    if (!resuming && splitDownload)
                        _fileStream.SetLength(totalSize);
                    MarkInternetDownload(session.DestinationPath);
                    if (!resuming && checkpointPath is not null)
                    {
                        checkpoint = new DirectDownloadCheckpoint(Path.GetFileName(partialPath!), entityTag!, totalSize, 0);
                        try
                        {
                            checkpoint.Save(checkpointPath);
                            RemoveSupersededVideoPartial();
                        }
                        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                        {
                            LogReceived?.Invoke($"Download can continue without restart recovery: {ex.Message}");
                            checkpoint = null;
                        }
                    }
                }
                catch
                {
                    _fileStream.Dispose();
                    _fileStream = null;
                    if (!resuming)
                        try { File.Delete(session.DestinationPath); } catch { }
                    throw;
                }
            }
            LogReceived?.Invoke($"File: {session.FileName} | Size: {session.FormattedTotalSize} | Range slicing: {splitDownload}");

            session.Status = _isPaused ? DownloadStatus.Paused : DownloadStatus.Downloading;
            StatusChanged?.Invoke(session);

            // Only enabled adapters may receive chunks. Passing allAdapters here
            // caused Wi-Fi to keep downloading in Mobile Data Only mode.
            if (splitDownload)
            {
                await DownloadMultiChannelAsync(session, rangeAdapters,
                    enabledAdapters.Where(adapter => !failedInitialProbes.Contains(adapter.Id)).ToList(), entityTag,
                    SaveCheckpoint, GetClient, requireFileResponse, pendingProbes, ProbeAdapterAsync,
                    probeClock.Elapsed, videoFileName is not null, refreshVideoOnFailure, token);
            }
            else
            {
                string reason = pinSignedInRoute ? "Keeping the signed-in download on the connection accepted by the server." :
                    supportsRanges ? "Server did not provide a strong file identifier." : "Server did not confirm byte-range support.";
                LogReceived?.Invoke($"{reason} Using a single stream on {selected.Adapter.Name}.");
                await DownloadSingleStreamAsync(session, selected.Adapter, token, expectedBytes, GetClient,
                    requireFileResponse, refreshVideoOnFailure, pinSignedInRoute);
            }

            if (session.Status == DownloadStatus.Failed)
            {
                StatusChanged?.Invoke(session);
            }
            else if (token.IsCancellationRequested || session.Status == DownloadStatus.Cancelled)
            {
                session.Status = DownloadStatus.Cancelled;
                session.CombinedSpeedBps = 0;
                // Do not overwrite live NIC counters when a download ends.
                StatusChanged?.Invoke(session);
                ProgressUpdated?.Invoke(session);
                LogReceived?.Invoke("Download cancelled. Pipeline stopped.");
            }
            else
            {
                SaveCheckpoint();
                CloseDownloadFile();
                string finalPartial = partialPath!;
                if (new FileInfo(finalPartial).Length != session.DownloadedBytes ||
                    (session.TotalBytes >= 0 && session.DownloadedBytes != session.TotalBytes))
                    throw new IOException("The saved bytes do not match the expected download size.");
                if (videoAudio is not null)
                {
                    var audioSession = new DownloadSession { Url = videoAudio.AbsoluteUri };
                    long videoBytes = session.DownloadedBytes;
                    _fileStream = OpenUniqueDestinationFile(outputFolder, fileName + ".audio.donutpart", out string audioFile);
                    audioPath = audioFile;
                    session.ProgressOverride = 90;
                    LogReceived?.Invoke("Downloading the YouTube audio track.");
                    try
                    {
                        await DownloadSingleStreamAsync(audioSession, selected.Adapter, token, null, GetClient,
                            requireFileResponse: true, refreshVideoOnFailure: refreshVideoOnFailure, pinRoute: false,
                            reportProgress: track =>
                            {
                                session.DownloadedBytes = videoBytes + track.DownloadedBytes;
                                session.TotalBytes = track.TotalBytes > 0 ? videoBytes + track.TotalBytes : -1;
                                if (track.TotalBytes > 0)
                                    session.ProgressOverride = Math.Max(session.ProgressOverride ?? 90,
                                        90 + 9.9 * Math.Clamp((double)track.DownloadedBytes / track.TotalBytes, 0, 1));
                                session.UpdateSpeed(track.CombinedSpeedBps);
                                ProgressUpdated?.Invoke(session);
                            });
                    }
                    finally { CloseDownloadFile(); }

                    token.ThrowIfCancellationRequested();
                    if (audioSession.DownloadedBytes == 0)
                        throw new IOException("YouTube returned an empty audio track.");
                    while (_isPaused)
                        await Task.Delay(200, token);
                    session.DownloadedBytes = session.TotalBytes = videoBytes + audioSession.DownloadedBytes;
                    session.ProgressOverride = 99.9;
                    session.UpdateSpeed(0);
                    session.Status = DownloadStatus.Finalizing;
                    StatusChanged?.Invoke(session);
                    LogReceived?.Invoke("Joining the YouTube video and audio tracks.");
                    using (OpenUniqueDestinationFile(outputFolder, fileName + ".merge.donutpart", out string mergeFile))
                        mergedPath = mergeFile;
                    await YouTubeDownload.MergeAsync(videoMerger!, finalPartial, audioPath, mergedPath,
                        Path.GetExtension(fileName), token);
                    MarkInternetDownload(mergedPath);
                    finalPartial = mergedPath;
                }
                token.ThrowIfCancellationRequested();
                long finalBytes = new FileInfo(finalPartial).Length;
                if (videoFileName is not null && finalBytes == 0)
                    throw new IOException("YouTube returned an empty media file.");
                session.DestinationPath = FinalizePartialFile(finalPartial, fileName);
                if (mergedPath is null)
                    partialPath = null;
                else
                    mergedPath = null;
                readyToFinalize = true;
                session.FileName = Path.GetFileName(session.DestinationPath);
                session.DownloadedBytes = session.TotalBytes = finalBytes;
                session.UpdateSpeed(0);
                if (checkpointPath is not null)
                {
                    try { File.Delete(checkpointPath); }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        LogReceived?.Invoke($"Could not remove the completed download checkpoint: {ex.Message}");
                    }
                }
                session.Status = DownloadStatus.Completed;
                RemoveSupersededVideoPartial();
                StatusChanged?.Invoke(session);
                LogReceived?.Invoke($"✓ Download completed successfully! File saved to {session.DestinationPath}");
            }
        }
        catch (VideoLinkExpiredException) when (allowMediaRefresh && !token.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (token.IsCancellationRequested &&
            ex is OperationCanceledException or VideoLinkExpiredException)
        {
            if (session.Status != DownloadStatus.Failed)
                session.Status = DownloadStatus.Cancelled;
            StatusChanged?.Invoke(session);
            if (session.Status == DownloadStatus.Cancelled)
                LogReceived?.Invoke("Download was cancelled.");
        }
        catch (Exception ex)
        {
            session.Status = DownloadStatus.Failed;
            session.ErrorMessage = ex.Message;
            StatusChanged?.Invoke(session);
            LogReceived?.Invoke($"✕ Error: {ex.Message}");
        }
        finally
        {
            stopProbes.Cancel();
            try { await Task.WhenAll(probeTasks); }
            catch (OperationCanceledException) { }
            catch (Exception ex) { LogReceived?.Invoke($"Download adapter probe ended: {ex.Message}"); }
            try
            {
                SaveCheckpoint();
                CloseDownloadFile();
                if (partialPath is not null && (readyToFinalize || checkpoint is null))
                    File.Delete(partialPath);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                LogReceived?.Invoke($"Could not finish handling the partial file: {ex.Message}");
            }
            finally
            {
                foreach (string? temporaryTrack in new[] { audioPath, mergedPath })
                {
                    if (temporaryTrack is null) continue;
                    try { File.Delete(temporaryTrack); }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        LogReceived?.Invoke($"Could not remove a temporary video file: {ex.Message}");
                    }
                }
                _bondingManager.FlushDailyUsage();
                foreach (var client in browserClients.Values) client.Dispose();
            }
        }
    }

    private async Task<(YouTubeDownload.Streams Streams, AddressFamily Family)> ResolveVideoOnSelectedLinksAsync(Uri video,
        IEnumerable<NetworkAdapterInfo> adapters, CancellationToken token)
    {
        IOException? lastError = null;
        foreach (var adapter in adapters)
        {
            var address = adapter.LocalIp ?? adapter.LocalIPv6;
            if (!adapter.IsOnline || !adapter.IsEnabled || adapter.TransferDataLimit.IsReached || address is null)
                continue;
            using var binding = new AdapterTransferCancellation(adapter, token);
            try
            {
                var media = await YouTubeDownload.ResolveAsync(video, address, binding.Token);
                return (media, address.AddressFamily);
            }
            catch (IOException ex) { lastError = ex; }
            catch (OperationCanceledException) when (!token.IsCancellationRequested && binding.Token.IsCancellationRequested)
            {
                lastError = new IOException($"{adapter.Name} disconnected during video lookup.");
            }
            LogReceived?.Invoke($"[{adapter.Name}] YouTube lookup failed. Checking other selected connections.");
        }
        token.ThrowIfCancellationRequested();
        throw lastError ?? new IOException("No selected connection could look up the YouTube video.");
    }

    private void CloseDownloadFile()
    {
        lock (_fileLock)
        {
            var file = _fileStream;
            _fileStream = null;
            file?.Dispose();
        }
    }

    private static bool IsTorrentInput(string input)
    {
        if (input.StartsWith("magnet:", StringComparison.OrdinalIgnoreCase))
            return true;
        if (File.Exists(input))
            return string.Equals(Path.GetExtension(input), ".torrent", StringComparison.OrdinalIgnoreCase);
        return Uri.TryCreate(input, UriKind.Absolute, out var uri) &&
               string.Equals(Path.GetExtension(uri.AbsolutePath), ".torrent", StringComparison.OrdinalIgnoreCase);
    }

    private async Task StartTorrentDownloadAsync(string input, string outputFolder, DownloadSession session, CancellationToken token)
    {
        Directory.CreateDirectory(outputFolder);
        var torrentId = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(input))).ToLowerInvariant();
        var torrentSavePath = Path.Combine(outputFolder, "Torrents", torrentId);
        Directory.CreateDirectory(torrentSavePath);
        var cacheDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Donut", "TorrentCache");
        Directory.CreateDirectory(cacheDirectory);
        foreach (var adapter in _bondingManager.Adapters)
            adapter.TotalBytesDownloaded = 0;

        int nextAdapter = -1;
        IReadOnlyList<NetworkAdapterInfo> GetPeerAdapters()
        {
            var adapters = _bondingManager.GetActiveEnabledAdapters().Where(adapter => !adapter.TransferDataLimit.IsReached).ToArray();
            if (adapters.Length < 2) return adapters;
            int first = (int)((uint)Interlocked.Increment(ref nextAdapter) % (uint)adapters.Length);
            return adapters.Skip(first).Concat(adapters.Take(first)).ToArray();
        }
        var factories = Factories.Default
            .WithPeerConnectionCreator("ipv4", uri => new TorrentPeerConnection(uri, GetPeerAdapters, _throttler, token))
            .WithPeerConnectionCreator("ipv6", uri => new TorrentPeerConnection(uri, GetPeerAdapters, _throttler, token));
        bool bondPeers = BondTorrentPeers;
        var settings = new EngineSettingsBuilder
        {
            CacheDirectory = cacheDirectory,
            AllowPortForwarding = false
        };
        if (bondPeers)
        {
            // Incoming connections and HTTP web seeds do not use the peer connection factory.
            settings.ListenEndPoints.Clear();
            settings.WebSeedSpeedTrigger = 0;
        }
        _torrentEngine = new ClientEngine(settings.ToSettings(), bondPeers ? factories : Factories.Default);

        try
        {
            if (input.StartsWith("magnet:", StringComparison.OrdinalIgnoreCase))
            {
                var magnet = MagnetLink.Parse(input);
                _torrentManager = await _torrentEngine.AddAsync(magnet, torrentSavePath);
                await _torrentManager.StartAsync();
                session.FileName = "Resolving magnet metadata...";
                StatusChanged?.Invoke(session);
                LogReceived?.Invoke("Magnet added. Waiting for torrent metadata from peers...");
                using var metadataTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                metadataTimeout.CancelAfter(TimeSpan.FromMinutes(5));
                try
                {
                    await _torrentManager.WaitForMetadataAsync(metadataTimeout.Token);
                }
                catch (OperationCanceledException) when (!token.IsCancellationRequested)
                {
                    throw new TimeoutException("Torrent metadata was not available from peers within five minutes.");
                }
            }
            else
            {
                Torrent torrent;
                if (File.Exists(input))
                {
                    var torrentPath = Path.GetFullPath(input);
                    if (new FileInfo(torrentPath).Length > MaxTorrentMetadataBytes)
                        throw new InvalidDataException("Torrent metadata is larger than the 10 MB safety limit.");
                    torrent = await Torrent.LoadAsync(torrentPath);
                }
                else if (Uri.TryCreate(input, UriKind.Absolute, out var metadataUri) &&
                         (metadataUri.Scheme == Uri.UriSchemeHttp || metadataUri.Scheme == Uri.UriSchemeHttps))
                {
                    var metadata = await DownloadTorrentMetadataAsync(metadataUri, token);
                    torrent = await Torrent.LoadAsync(new Memory<byte>(metadata));
                }
                else
                {
                    throw new ArgumentException("Enter a magnet link, an HTTP(S) .torrent link, or the path to a .torrent file.");
                }

                _torrentManager = await _torrentEngine.AddAsync(torrent, torrentSavePath);
                await _torrentManager.StartAsync();
            }

            token.ThrowIfCancellationRequested();
            var managerReady = _torrentManager ?? throw new InvalidOperationException("Torrent manager did not initialize.");
            var torrentMetadata = managerReady.Torrent ?? throw new InvalidDataException("Torrent metadata could not be read.");
            session.FileName = torrentMetadata.Name;
            session.TotalBytes = torrentMetadata.Size;
            session.SupportsRangeRequests = false;
            session.DestinationPath = torrentSavePath;
            session.Status = DownloadStatus.Downloading;
            StatusChanged?.Invoke(session);
            string route = bondPeers ? "peer connections use enabled Donut adapters" : "peer connections use the Windows route";
            LogReceived?.Invoke($"Torrent ready: {session.FileName} | verified payload size: {session.FormattedTotalSize} | {route}.");

            int exhaustedPolls = 0;
            while (!token.IsCancellationRequested && !_torrentManager.Complete)
            {
                exhaustedPolls = bondPeers && AllAdapterDataLimitsReached(_bondingManager.GetActiveEnabledAdapters())
                    ? exhaustedPolls + 1 : 0;
                if (exhaustedPolls >= 4)
                    throw new IOException("The selected adapters reached their data limits. Raise a limit or select another adapter and retry.");

                if (_isPaused)
                {
                    await Task.Delay(250, token);
                    continue;
                }

                var manager = _torrentManager ?? throw new InvalidOperationException("Torrent manager stopped unexpectedly.");
                var progress = Math.Clamp(manager.Progress / 100d, 0d, 1d);
                session.DownloadedBytes = Math.Min(session.TotalBytes, (long)(session.TotalBytes * progress));
                session.UpdateSpeed(manager.Monitor.DownloadRate);
                ProgressUpdated?.Invoke(session);
                await Task.Delay(500, token);
            }

            token.ThrowIfCancellationRequested();
            session.DownloadedBytes = session.TotalBytes;
            session.UpdateSpeed(0);
            await _torrentManager.StopAsync(TimeSpan.FromSeconds(2));
            foreach (var file in managerReady.Files)
            {
                string path = file.DownloadCompleteFullPath;
                if (File.Exists(path)) MarkInternetDownload(path);
            }
            session.Status = DownloadStatus.Completed;
            StatusChanged?.Invoke(session);
            ProgressUpdated?.Invoke(session);
            LogReceived?.Invoke("Torrent download complete. Donut Boost stopped the torrent and is not seeding in the background.");
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            session.Status = DownloadStatus.Cancelled;
            session.CombinedSpeedBps = 0;
            StatusChanged?.Invoke(session);
        }
        catch (Exception ex)
        {
            session.Status = DownloadStatus.Failed;
            session.ErrorMessage = ex.Message;
            StatusChanged?.Invoke(session);
            LogReceived?.Invoke($"Torrent download failed: {ex.Message}");
        }
        finally
        {
            if (_torrentManager != null)
            {
                try { await _torrentManager.StopAsync(TimeSpan.FromSeconds(2)); } catch { }
                try { await _torrentEngine!.RemoveAsync(_torrentManager); } catch { }
            }
            _torrentManager = null;
            _torrentEngine?.Dispose();
            _torrentEngine = null;
        }
    }

    private static async Task<byte[]> DownloadTorrentMetadataAsync(Uri uri, CancellationToken token)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        using var client = new HttpClient();
        try
        {
            using var response = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            if (response.Content.Headers.ContentLength > MaxTorrentMetadataBytes)
                throw new InvalidDataException("Torrent metadata is larger than 10 MB.");

            using var input = await response.Content.ReadAsStreamAsync(timeout.Token);
            using var output = new MemoryStream();
            byte[] buffer = new byte[32 * 1024];
            int count;
            while ((count = await input.ReadAsync(buffer.AsMemory(), timeout.Token)) > 0)
            {
                if (output.Length + count > MaxTorrentMetadataBytes)
                    throw new InvalidDataException("Torrent metadata is larger than 10 MB.");
                output.Write(buffer, 0, count);
            }
            if (output.Length == 0) throw new InvalidDataException("The torrent metadata file is empty.");
            return output.ToArray();
        }
        catch (OperationCanceledException ex) when (!token.IsCancellationRequested)
        {
            throw new TimeoutException("The server took too long to send the torrent metadata.", ex);
        }
    }

    private static string NormalizeDownloadUrl(string input)
    {
        string value = input.Trim();
        if (!value.Contains("://", StringComparison.Ordinal)) value = "https://" + value;
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) ||
            string.IsNullOrWhiteSpace(uri.Host))
            throw new InvalidOperationException("Enter a valid HTTP or HTTPS download link.");
        return uri.AbsoluteUri;
    }

    private static FileStream OpenUniqueDestinationFile(string folder, string fileName, out string destinationPath)
    {
        string name = Path.GetFileNameWithoutExtension(fileName);
        string extension = Path.GetExtension(fileName);
        for (int suffix = 0; ; suffix++)
        {
            string candidateName = suffix == 0 ? fileName : $"{name} ({suffix}){extension}";
            string candidate = Path.Combine(folder, candidateName);
            try
            {
                var stream = new FileStream(candidate, FileMode.CreateNew, FileAccess.Write, FileShare.Read, 64 * 1024, useAsync: true);
                destinationPath = candidate;
                return stream;
            }
            catch (Exception ex) when ((ex is IOException or UnauthorizedAccessException) &&
                (File.Exists(candidate) || Directory.Exists(candidate)))
            {
                // A file or directory already uses this name. Try the next suffix.
            }
        }
    }

    private static string FinalizePartialFile(string partialPath, string fileName)
    {
        string folder = Path.GetDirectoryName(partialPath)!;
        string name = Path.GetFileNameWithoutExtension(fileName);
        string extension = Path.GetExtension(fileName);
        for (int suffix = 0; ; suffix++)
        {
            string destination = Path.Combine(folder, suffix == 0 ? fileName : $"{name} ({suffix}){extension}");
            try
            {
                File.Move(partialPath, destination);
                return destination;
            }
            catch (Exception ex) when ((ex is IOException or UnauthorizedAccessException) &&
                (File.Exists(destination) || Directory.Exists(destination))) { }
        }
    }

    private static void MarkInternetDownload(string path)
    {
        // Preserve Windows' Internet-zone handling for files saved by Donut.
        // Some filesystems and destinations do not support alternate streams.
        try { File.WriteAllText(path + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", Encoding.ASCII); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (NotSupportedException) { }
    }

    private sealed record AdapterProbe(NetworkAdapterInfo Adapter,
        (string FileName, long TotalSize, bool SupportsRanges, bool Reachable, string? EntityTag) Probe);

    private async Task DownloadMultiChannelAsync(DownloadSession session, List<NetworkAdapterInfo> adapters,
        List<NetworkAdapterInfo> probedAdapters, string? entityTag, Action saveCheckpoint,
        Func<NetworkAdapterInfo, HttpClient> getClient, bool requireFileResponse, List<Task<AdapterProbe>> pendingProbes,
        Func<NetworkAdapterInfo, CancellationToken, Task<AdapterProbe>> probeAdapter,
        TimeSpan startupTime,
        bool youtubeMedia,
        bool refreshVideoOnFailure,
        CancellationToken cancellationToken)
    {
        using var pipeline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var token = pipeline.Token;
        SafeFileHandle output = _fileStream!.SafeFileHandle;
        // Leave enough chunks for adapters that may join after the transfer starts.
        int expectedAdapters = adapters.Count + pendingProbes.Count;
        long chunkSize = Math.Clamp(session.TotalBytes / (expectedAdapters * 24L), 1024 * 1024, 16 * 1024 * 1024);
        int chunkIndex = 0;
        long currentOffset = session.DownloadedBytes;

        var chunks = new List<DownloadChunk>();
        while (currentOffset < session.TotalBytes)
        {
            long end = Math.Min(currentOffset + chunkSize - 1, session.TotalBytes - 1);
            chunks.Add(new DownloadChunk
            {
                Index = chunkIndex++,
                StartOffset = currentOffset,
                EndOffset = end,
                BytesDownloaded = 0,
                IsCompleted = false
            });
            currentOffset = end + 1;
        }

        session.Chunks = chunks;
        var pendingQueue = new LinkedList<DownloadChunk>(chunks);
        var queueLock = new object();
        var workerClock = Stopwatch.StartNew();
        var activeRanges = new Dictionary<DownloadChunk, TailRangeTransfer>();
        var handoffs = new Dictionary<DownloadChunk, (string AdapterId, TimeSpan Expires)>();
        var handedOff = new HashSet<DownloadChunk>();
        var recentRangeRates = new Dictionary<string, (NetworkAdapterInfo Adapter, double Rate, TimeSpan At)>();
        var lastAdapterByChunk = new Dictionary<DownloadChunk, (string Id, TimeSpan ReleasedAt)>();
        int adapterChanges = 0;
        TimeSpan longestHandoff = TimeSpan.Zero;
        long headerTicks = 0, readTicks = 0, writeTicks = 0, retryWaitTicks = 0;
        int rangeRequests = 0, failedRequests = 0;

        LogReceived?.Invoke($"⚡ Bonding pipeline active: {chunks.Count} chunks of {DownloadSession.FormatBytes(chunkSize)} bonded across {adapters.Count} connection(s).");

        // Speed measurement trackers
        long lastDownloadedBytes = session.DownloadedBytes;
        var stopwatch = Stopwatch.StartNew();
        var checkpointTimer = Stopwatch.StartNew();

        // Background monitor for live speed calculation
        var monitorTask = Task.Run(async () =>
        {
            while (!token.IsCancellationRequested && !chunks.All(c => c.IsCompleted) &&
                   session.Status != DownloadStatus.Completed && session.Status != DownloadStatus.Failed && session.Status != DownloadStatus.Cancelled)
            {
                await Task.Delay(250);
                if (token.IsCancellationRequested) break;
                if (checkpointTimer.ElapsedMilliseconds >= 3000)
                {
                    saveCheckpoint();
                    checkpointTimer.Restart();
                }
                
                if (_isPaused)
                {
                    session.UpdateSpeed(0);
                    ProgressUpdated?.Invoke(session);
                    continue;
                }

                double elapsedSeconds = stopwatch.Elapsed.TotalSeconds;
                if (elapsedSeconds >= 0.25)
                {
                    stopwatch.Restart();
                    long currentDownloaded = session.DownloadedBytes;
                    long bytesDelta = Math.Max(0, currentDownloaded - lastDownloadedBytes);
                    lastDownloadedBytes = currentDownloaded;

                    double instantSpeed = bytesDelta / elapsedSeconds;
                    session.UpdateSpeed(instantSpeed);

                    ProgressUpdated?.Invoke(session);
                }
            }
        }, token);

        // Workers share a queue so the links that finish sooner can claim more ranges.
        var workerTasks = new List<Task>();
        var workerAdapters = new List<NetworkAdapterInfo>();
        var trackedAdapterIds = new HashSet<string>(probedAdapters.Select(a => a.Id));
        var workerLock = new object();
        var retryProbesAfter = new Dictionary<string, TimeSpan>();
        var dynamicProbes = new HashSet<Task<AdapterProbe>>();
        var rejectedVideoLinks = new HashSet<string>();

        void SpawnWorkersForAdapter(NetworkAdapterInfo adp)
        {
            var client = getClient(adp);
            lock (workerLock) workerAdapters.Add(adp);
            var parallelism = new DownloadParallelism();
            var recovery = new DownloadLinkRecovery();
            TimeSpan serverRetryAfter = TimeSpan.Zero;
            for (int w = 0; w < DownloadParallelism.MaximumWorkers; w++)
            {
                int workerIndex = w;
                lock (workerLock)
                {
                    workerTasks.Add(Task.Run(async () =>
                    {
                        while (!token.IsCancellationRequested)
                        {
                            // Handle Pause gracefully
                            while (_isPaused && !token.IsCancellationRequested)
                            {
                                await Task.Delay(200, token);
                            }
                            if (adp.TransferDataLimit.IsReached)
                            {
                                await Task.Delay(200, token);
                                continue;
                            }

                            // Support live mid-download mode switching (Wi-Fi Only, Mobile Data Only, or Combine Both)
                            // If phone is unplugged or disabled mid-download, gracefully release chunks to remaining connections
                            if (!adp.IsEnabled || !adp.IsOnline)
                            {
                                await Task.Delay(300, token);
                                if (chunks.All(c => c.IsCompleted)) break;
                                continue;
                            }

                            DownloadChunk? chunk = null;
                            TailRangeTransfer? attempt = null;
                            bool recoveryProbe = false;
                            lock (queueLock)
                            {
                                if (workerClock.Elapsed >= serverRetryAfter && pendingQueue.Count >= DownloadParallelism.MaximumWorkers)
                                    parallelism.Sample(adp.TotalBytesDownloaded, workerClock.Elapsed);
                                if (!rejectedVideoLinks.Contains(adp.Id) && workerClock.Elapsed >= serverRetryAfter &&
                                    workerIndex < parallelism.Workers)
                                {
                                    var now = workerClock.Elapsed;
                                    var available = pendingQueue.First;
                                    while (available != null && handoffs.TryGetValue(available.Value, out var handoff) &&
                                           handoff.AdapterId != adp.Id && now < handoff.Expires)
                                        available = available.Next;

                                    if (available != null && recovery.TryStart(now, out recoveryProbe))
                                    {
                                        chunk = available.Value;
                                        pendingQueue.Remove(available);
                                        handoffs.Remove(chunk);
                                        if (lastAdapterByChunk.TryGetValue(chunk, out var previous) && previous.Id != adp.Id)
                                        {
                                            adapterChanges++;
                                            longestHandoff = TimeSpan.FromTicks(Math.Max(longestHandoff.Ticks, (now - previous.ReleasedAt).Ticks));
                                        }
                                        lastAdapterByChunk.Remove(chunk);
                                        chunk.AssignedAdapterId = adp.Id;
                                        attempt = new TailRangeTransfer(adp, chunk.BytesDownloaded, now, token);
                                        if (recentRangeRates.TryGetValue(adp.Id, out var measured) &&
                                            now - measured.At < TimeSpan.FromSeconds(15) &&
                                            recentRangeRates.Values.Any(competing => competing.Adapter.Id != adp.Id &&
                                                competing.Adapter.IsOnline && competing.Adapter.IsEnabled &&
                                                !competing.Adapter.TransferDataLimit.IsReached &&
                                                now - competing.At < TimeSpan.FromSeconds(15) && competing.Rate > measured.Rate * 1.75))
                                        {
                                            attempt.MaxRequestBytes = (long)Math.Clamp(measured.Rate * 0.75, 1024 * 1024, chunkSize);
                                        }
                                        rangeRequests++;
                                        activeRanges.Add(chunk, attempt);
                                    }
                                    else if (pendingQueue.Count == 0 && adp.TotalBytesDownloaded > 0 &&
                                             activeRanges.Values.Count(range => range.AdapterId == adp.Id) < parallelism.Workers &&
                                             !activeRanges.Values.Any(range => range.HandoffTo == adp.Id))
                                    {
                                        DownloadChunk? bestCandidate = null;
                                        TailRangeTransfer? bestSource = null;
                                        double bestSavings = 0;
                                        foreach (var (candidate, source) in activeRanges)
                                        {
                                            if (source.AdapterId == adp.Id || source.HandoffTo != null || handedOff.Contains(candidate)) continue;
                                            long downloaded = candidate.BytesDownloaded;
                                            long remaining = candidate.TotalBytes - downloaded;
                                            if (remaining <= 0) continue;
                                            double seconds = (now - source.StartedAt).TotalSeconds;
                                            double savings = source.IsWaitingForNetwork ? 0.01 : 0;
                                            if (seconds >= 2 && recentRangeRates.TryGetValue(adp.Id, out var alternate) &&
                                                now - alternate.At < TimeSpan.FromSeconds(30))
                                            {
                                                double sourceRate = Math.Max(1, (downloaded - source.InitialBytes) / seconds);
                                                savings = Math.Max(savings, 0.75 * remaining / sourceRate - (0.5 + remaining / alternate.Rate));
                                            }
                                            if (savings <= bestSavings) continue;
                                            bestCandidate = candidate;
                                            bestSource = source;
                                            bestSavings = savings;
                                        }
                                        if (bestCandidate is not null && bestSource is not null)
                                        {
                                            handedOff.Add(bestCandidate);
                                            bestSource.HandOff(adp.Id);
                                        }
                                    }
                                }
                            }

                            if (chunk == null)
                            {
                                if (chunks.All(c => c.IsCompleted)) break;
                                await Task.Delay(200, token);
                                continue;
                            }

                            bool success = false;
                            bool interrupted = false;
                            bool attemptThrew = false;
                            int retryDelayMs = 0;
                            long bytesBeforeAttempt = chunk.BytesDownloaded;
                            using var adapterTransfer = attempt!;
                            try
                            {
                                bool hasProvenAlternate = _bondingManager.GetActiveEnabledAdapters().Any(other =>
                                    other.Id != adp.Id && other.TotalBytesDownloaded > 0 && !other.TransferDataLimit.IsReached);
                                interrupted = await DownloadChunkWithClientAsync(client, session.Url, chunk, adp, session, entityTag,
                                    requireFileResponse, hasProvenAlternate, adapterTransfer, output);
                                success = chunk.IsCompleted;
                            }
                            catch (Exception) when (adapterTransfer.Token.IsCancellationRequested)
                            {
                                interrupted = true;
                            }
                            catch (Exception ex)
                            {
                                attemptThrew = true;
                                bool rejectedVideo = youtubeMedia && ex is HttpRequestException { StatusCode: { } status } &&
                                    IsRejectedVideoStatus(status);
                                if (rejectedVideo)
                                {
                                    bool firstRejection;
                                    lock (queueLock) firstRejection = rejectedVideoLinks.Add(adp.Id);
                                    if (firstRejection)
                                        LogReceived?.Invoke($"[{adp.Name}] YouTube rejected this link. Other selected links can continue.");
                                }
                                else if (ex is ServerBackoffException backoff)
                                {
                                    lock (queueLock)
                                    {
                                        TimeSpan now = workerClock.Elapsed;
                                        serverRetryAfter = serverRetryAfter > now + backoff.Delay ? serverRetryAfter : now + backoff.Delay;
                                        parallelism.BackOff(now, backoff.Delay);
                                    }
                                }
                                if (!rejectedVideo && !token.IsCancellationRequested && !_isPaused && adp.IsEnabled && adp.IsOnline)
                                {
                                    string msg = $"[{adp.Name}] Notice on chunk {chunk.Index}: {ex.Message}";
                                    LogReceived?.Invoke(msg);
                                    if (chunk.BytesDownloaded == bytesBeforeAttempt)
                                        chunk.ConsecutiveFailures++;
                                    else
                                        chunk.ConsecutiveFailures = 0;

                                    if (chunk.ConsecutiveFailures >= 8)
                                    {
                                        session.ErrorMessage = IsPermanentHttpFailure(ex)
                                            ? "The download server rejected a byte-range request. Check that the link is valid and accessible."
                                            : "The connection repeatedly failed without making progress. Please retry the download.";
                                        session.Status = DownloadStatus.Failed;
                                        _cts?.Cancel();
                                    }
                                    else
                                    {
                                        retryDelayMs = Math.Min(4000, 250 * (1 << Math.Min(chunk.ConsecutiveFailures, 4)));
                                    }
                                }
                            }

                            if (success || chunk.BytesDownloaded > bytesBeforeAttempt)
                            {
                                chunk.ConsecutiveFailures = 0;
                            }
                            else if (!attemptThrew && !interrupted && !chunk.IsCompleted && !token.IsCancellationRequested && session.Status != DownloadStatus.Failed)
                            {
                                chunk.ConsecutiveFailures++;
                                if (chunk.ConsecutiveFailures >= 32)
                                {
                                    session.ErrorMessage = "The server repeatedly ended a byte-range response early. Please retry or use another download link.";
                                    session.Status = DownloadStatus.Failed;
                                    _cts?.Cancel();
                                }
                                else
                                {
                                    retryDelayMs = Math.Min(4000, 250 * (1 << Math.Min(chunk.ConsecutiveFailures, 4)));
                                }
                            }

                            // Seamless Handover: If chunk is not completed (e.g. paused, errored, or connection turned OFF mid-download),
                            // return it to pendingQueue immediately so an active connection picks it up right where it left off!
                            lock (queueLock)
                            {
                                activeRanges.Remove(chunk);
                                double elapsed = (workerClock.Elapsed - adapterTransfer.StartedAt).TotalSeconds;
                                long transferred = chunk.BytesDownloaded - bytesBeforeAttempt;
                                if (!attemptThrew && !interrupted && transferred > 0 && elapsed > 0)
                                {
                                    double rate = transferred / elapsed;
                                    if (recentRangeRates.TryGetValue(adp.Id, out var previous) &&
                                        workerClock.Elapsed - previous.At < TimeSpan.FromSeconds(15))
                                        rate = 0.75 * previous.Rate + 0.25 * rate;
                                    recentRangeRates[adp.Id] = (adp, rate, workerClock.Elapsed);
                                }
                                headerTicks += adapterTransfer.HeaderTicks;
                                readTicks += adapterTransfer.ReadTicks;
                                writeTicks += adapterTransfer.WriteTicks;
                                if (attemptThrew) failedRequests++;
                                if (adapterTransfer.SlowWrites >= 3)
                                    parallelism.BackOff(workerClock.Elapsed, TimeSpan.FromSeconds(12));
                                bool madeProgress = success || chunk.BytesDownloaded > bytesBeforeAttempt;
                                recovery.Finish(workerClock.Elapsed, recoveryProbe, madeProgress,
                                    stalled: retryDelayMs > 0 && !_isPaused && adp.IsEnabled && adp.IsOnline);
                                if (!chunk.IsCompleted && !token.IsCancellationRequested && session.Status != DownloadStatus.Failed)
                                {
                                    lastAdapterByChunk[chunk] = (adp.Id, workerClock.Elapsed);
                                    if (adapterTransfer.HandoffTo is { } destination)
                                    {
                                        handoffs.Add(chunk, (destination, workerClock.Elapsed + TimeSpan.FromSeconds(1)));
                                        pendingQueue.AddFirst(chunk);
                                    }
                                    else if (retryDelayMs > 0) pendingQueue.AddFirst(chunk);
                                    else pendingQueue.AddLast(chunk);
                                }
                            }

                            if (adapterTransfer.HandoffTo != null && !chunk.IsCompleted)
                                LogReceived?.Invoke($"Handed off stalled chunk {chunk.Index} from {adp.Name} at {chunk.BytesDownloaded:N0} bytes.");

                            // Let a healthy worker resume the saved range while this worker backs off.
                            if (retryDelayMs > 0)
                            {
                                long retryStarted = Stopwatch.GetTimestamp();
                                try { await Task.Delay(retryDelayMs, token); }
                                finally { Interlocked.Add(ref retryWaitTicks, Stopwatch.GetTimestamp() - retryStarted); }
                            }

                            if (!success && token.IsCancellationRequested) break;
                        }
                    }, token));
                }
            }
        }

        foreach (var adapter in adapters)
        {
            SpawnWorkersForAdapter(adapter);
        }

        try
        {
            while (!token.IsCancellationRequested && !chunks.All(c => c.IsCompleted))
            {
                // A new link must prove it sees the same representation before it writes any ranges.
                if (entityTag is not null)
                {
                    foreach (var adapter in _bondingManager.GetActiveEnabledAdapters())
                    {
                        if (!adapter.TransferDataLimit.IsReached &&
                            retryProbesAfter.GetValueOrDefault(adapter.Id) <= workerClock.Elapsed &&
                            trackedAdapterIds.Add(adapter.Id))
                        {
                            var task = probeAdapter(adapter, token);
                            pendingProbes.Add(task);
                            dynamicProbes.Add(task);
                        }
                    }
                }
                foreach (var probeTask in pendingProbes.Where(probe => probe.IsCompleted).ToArray())
                {
                    pendingProbes.Remove(probeTask);
                    dynamicProbes.Remove(probeTask);
                    var (adapter, probe) = await probeTask;
                    if (probe.Reachable && probe.SupportsRanges && probe.TotalSize == session.TotalBytes && probe.EntityTag == entityTag)
                        SpawnWorkersForAdapter(adapter);
                    else if (probe.Reachable)
                        LogReceived?.Invoke($"[{adapter.Name}] The server did not confirm the same file on this connection.");
                    else
                    {
                        trackedAdapterIds.Remove(adapter.Id);
                        retryProbesAfter[adapter.Id] = workerClock.Elapsed + TimeSpan.FromSeconds(5);
                    }
                }
                Task[] currentTasks;
                lock (workerLock)
                {
                    bool noChunksInFlight;
                    bool allVideoLinksRejected;
                    var onlineWorkers = workerAdapters.Where(adapter => adapter.IsEnabled && adapter.IsOnline).ToArray();
                    lock (queueLock)
                    {
                        noChunksInFlight = pendingQueue.Count > 0 && pendingQueue.Count == chunks.Count(chunk => !chunk.IsCompleted);
                        var available = onlineWorkers.Where(adapter => !adapter.TransferDataLimit.IsReached).ToArray();
                        allVideoLinksRejected = available.Length > 0 && available.All(adapter => rejectedVideoLinks.Contains(adapter.Id));
                    }
                    if (pendingProbes.Count == 0 && noChunksInFlight && allVideoLinksRejected)
                    {
                        if (refreshVideoOnFailure) throw new VideoLinkExpiredException();
                        throw new IOException("YouTube rejected the refreshed media link on every working connection.");
                    }
                    if (pendingProbes.Count == 0 && noChunksInFlight && AllAdapterDataLimitsReached(onlineWorkers))
                    {
                        session.ErrorMessage = "The selected adapters reached their data limits. Raise a limit or select another adapter and retry.";
                        session.Status = DownloadStatus.Failed;
                        _cts?.Cancel();
                        break;
                    }
                    currentTasks = workerTasks.ToArray();
                }
                await Task.WhenAny(pendingProbes.Cast<Task>().Append(Task.WhenAll(currentTasks)).Append(Task.Delay(500, token)));
            }
        }
        finally
        {
            Task[] remainingWorkers;
            lock (workerLock)
            {
                remainingWorkers = workerTasks.ToArray();
            }
            pipeline.Cancel();
            try { await Task.WhenAll(remainingWorkers.Append(monitorTask).Concat(dynamicProbes)); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        }

        session.UpdateSpeed(0);
        var contributions = workerAdapters.OrderBy(adapter => adapter.Name)
            .Select(adapter => $"{adapter.Name}: {DownloadSession.FormatBytes(adapter.TotalBytesDownloaded)}");
        long mobileBytes = workerAdapters.Where(adapter => adapter.IsMobilePhone).Sum(adapter => adapter.TotalBytesDownloaded);
        LogReceived?.Invoke($"Transfer summary · {workerClock.Elapsed.TotalSeconds:F1}s · {string.Join(" · ", contributions)} · Mobile payload {DownloadSession.FormatBytes(mobileBytes)} · Chunk link changes {adapterChanges} · Longest reassignment wait {longestHandoff.TotalSeconds:F2}s");
        LogReceived?.Invoke($"Transfer timings · Setup {startupTime.TotalSeconds:F2}s · Worker totals: request to headers {Stopwatch.GetElapsedTime(0, headerTicks).TotalSeconds:F2}s, network reads {Stopwatch.GetElapsedTime(0, readTicks).TotalSeconds:F2}s, disk writes {Stopwatch.GetElapsedTime(0, writeTicks).TotalSeconds:F2}s, retry waits {Stopwatch.GetElapsedTime(0, retryWaitTicks).TotalSeconds:F2}s · Failed requests {failedRequests}/{rangeRequests}");
        foreach (var adp in adapters)
        {
            adp.NotifyMetricsChanged();
        }
        ProgressUpdated?.Invoke(session);
    }

    private async Task<bool> DownloadChunkWithClientAsync(HttpClient client, string url, DownloadChunk chunk, NetworkAdapterInfo adapter,
        DownloadSession session, string? entityTag, bool requireFileResponse, bool hasProvenAlternate, TailRangeTransfer attempt,
        SafeFileHandle output)
    {
        var token = attempt.Token;
        // Support resuming chunk from exact downloaded offset
        long startFrom = chunk.StartOffset + chunk.BytesDownloaded;
        if (startFrom > chunk.EndOffset)
        {
            chunk.IsCompleted = true;
            return false;
        }

        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        long requestEnd = startFrom + Math.Min(chunk.EndOffset - startFrom, attempt.MaxRequestBytes - 1);
        request.Headers.Range = new RangeHeaderValue(startFrom, requestEnd);
        if (entityTag is not null)
            request.Headers.IfRange = new RangeConditionHeaderValue(EntityTagHeaderValue.Parse(entityTag));

        using var readTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        var stallTimeout = TimeSpan.FromSeconds(hasProvenAlternate ? 6 : 12);
        readTimeout.CancelAfter(stallTimeout);
        attempt.BeginRead();
        long requestStarted = Stopwatch.GetTimestamp();
        HttpResponseMessage headers;
        try { headers = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, readTimeout.Token); }
        finally
        {
            attempt.HeaderTicks += Stopwatch.GetTimestamp() - requestStarted;
            attempt.EndRead();
        }
        using var response = headers;
        readTimeout.CancelAfter(Timeout.InfiniteTimeSpan);
        if (response.StatusCode is System.Net.HttpStatusCode.TooManyRequests or System.Net.HttpStatusCode.ServiceUnavailable)
        {
            var retry = response.Headers.RetryAfter;
            double seconds = (retry?.Delta ?? (retry?.Date - DateTimeOffset.UtcNow))?.TotalSeconds ?? 4;
            throw new ServerBackoffException(response.StatusCode, TimeSpan.FromSeconds(Math.Clamp(seconds, 1, 300)));
        }
        response.EnsureSuccessStatusCode();

        if (response.StatusCode != System.Net.HttpStatusCode.PartialContent)
        {
            throw new InvalidOperationException($"Server returned status {response.StatusCode} instead of 206 Partial Content for byte-range download.");
        }

        var contentRange = response.Content.Headers.ContentRange;
        if ((requireFileResponse && IsHtmlResponse(response)) ||
            (entityTag is not null && response.Headers.ETag?.ToString() != entityTag) ||
            contentRange?.Unit != "bytes" || contentRange.From != startFrom || contentRange.To is null || contentRange.To < startFrom || contentRange.To > requestEnd ||
            (session.TotalBytes > 0 && contentRange.Length != session.TotalBytes) ||
            (response.Content.Headers.ContentLength.HasValue &&
             response.Content.Headers.ContentLength.Value != contentRange.To.Value - contentRange.From.Value + 1))
        {
            throw new InvalidOperationException("Server returned a mismatched Content-Range; refusing to write potentially corrupt download data.");
        }

        using var contentStream = await response.Content.ReadAsStreamAsync(token);
        byte[] buffer = new byte[256 * 1024]; // 256 KB high-throughput buffer for 300+ Mbps 5G & gigabit streams
        long writeOffset = startFrom;
        long responseEnd = contentRange.To.Value;

        while (writeOffset <= responseEnd)
        {
            if (_isPaused || !adapter.IsEnabled || !adapter.IsOnline)
                return true;

            int length = (int)Math.Min(buffer.Length, responseEnd - writeOffset + 1);
            readTimeout.CancelAfter(stallTimeout);
            attempt.BeginRead();
            long readStarted = Stopwatch.GetTimestamp();
            int bytesRead;
            try { bytesRead = await adapter.TransferDataLimit.ReadAsync(buffer.AsMemory(0, length), contentStream.ReadAsync, readTimeout.Token); }
            finally
            {
                attempt.ReadTicks += Stopwatch.GetTimestamp() - readStarted;
                attempt.EndRead();
            }
            readTimeout.CancelAfter(Timeout.InfiniteTimeSpan);
            if (bytesRead < 0) return true;
            if (bytesRead == 0) break;

            long writeStarted = Stopwatch.GetTimestamp();
            try { await RandomAccess.WriteAsync(output, buffer.AsMemory(0, bytesRead), writeOffset, token); }
            finally { attempt.WriteTicks += Stopwatch.GetTimestamp() - writeStarted; }
            if (Stopwatch.GetElapsedTime(writeStarted) >= TimeSpan.FromMilliseconds(25))
                attempt.SlowWrites++;
            // A checkpoint may only include bytes whose write has completed.
            lock (_fileLock)
                chunk.BytesDownloaded += bytesRead;

            writeOffset += bytesRead;

            adapter.AddDownloadedBytes(bytesRead);
            session.AddDownloadedBytes(bytesRead);
            await _throttler.PaceWifiAsync(adapter, bytesRead, token);
            if (chunk.BytesDownloaded == chunk.TotalBytes)
            {
                chunk.IsCompleted = true;
                return false;
            }

        }

        return false;
    }

    private async Task DownloadSingleStreamAsync(DownloadSession session, NetworkAdapterInfo preferredAdapter, CancellationToken token,
        long? expectedBytes, Func<NetworkAdapterInfo, HttpClient> getClient, bool requireFileResponse,
        bool refreshVideoOnFailure, bool pinRoute, Action<DownloadSession>? reportProgress = null)
    {
        reportProgress ??= ProgressUpdated;
        int consecutiveFailures = 0;
        int restarts = 0;
        EntityTagHeaderValue? streamTag = null;
        NetworkAdapterInfo? lastAdapter = null;
        bool waitingForAdapter = false;

        void RestartUnverifiedStream(CancellationToken transferToken)
        {
            if (++restarts > 2)
                throw new InvalidDataException("The server could not verify an interrupted download. A complete file was not saved.");
            lock (_fileLock)
            {
                transferToken.ThrowIfCancellationRequested();
                _fileStream!.SetLength(0);
                session.DownloadedBytes = 0;
            }
            streamTag = null;
            session.UpdateSpeed(0);
            reportProgress?.Invoke(session);
            LogReceived?.Invoke("Restarting the download because the partial file could not be verified against the server.");
        }

        while (!token.IsCancellationRequested && (session.TotalBytes <= 0 || session.DownloadedBytes < session.TotalBytes))
        {
            // Support pausing and resuming single stream from exact byte position
            while (_isPaused && !token.IsCancellationRequested)
            {
                await Task.Delay(200, token);
            }

            if (token.IsCancellationRequested) break;

            var enabled = _bondingManager.GetActiveEnabledAdapters();
            if (pinRoute && preferredAdapter.TransferDataLimit.IsReached)
                throw new IOException($"The signed-in download reached the data limit for {preferredAdapter.Name}. Raise that limit or start the download again on another connection.");
            if (!pinRoute && AllAdapterDataLimitsReached(enabled))
                throw new IOException("The selected adapters reached their data limits. Raise a limit or select another adapter and retry.");
            var active = enabled.Where(adapter => !adapter.TransferDataLimit.IsReached).ToArray();
            var adapter = active.Contains(preferredAdapter) ? preferredAdapter :
                pinRoute ? null : active.OrderByDescending(a => a.IsWifi).FirstOrDefault();
            if (adapter == null)
            {
                if (!waitingForAdapter)
                {
                    LogReceived?.Invoke(pinRoute
                        ? $"Signed-in download is waiting for {preferredAdapter.Name} to reconnect."
                        : "Download is waiting for an enabled network adapter.");
                    waitingForAdapter = true;
                }
                await Task.Delay(300, token);
                continue;
            }
            waitingForAdapter = false;
            if (lastAdapter != null && lastAdapter != adapter)
            {
                LogReceived?.Invoke($"Switching the download to {adapter.Name}.");
                consecutiveFailures = 0;
            }
            lastAdapter = adapter;

            using var adapterTransfer = new AdapterTransferCancellation(adapter, token);
            var transferToken = adapterTransfer.Token;
            var client = getClient(adapter);

            using var request = new HttpRequestMessage(HttpMethod.Get, session.Url);
            try
            {
                if (session.DownloadedBytes > 0 && streamTag is null)
                    RestartUnverifiedStream(transferToken);
                long bytesBeforeAttempt = session.DownloadedBytes;
                if (bytesBeforeAttempt > 0)
                {
                    request.Headers.Range = new RangeHeaderValue(bytesBeforeAttempt, null);
                    request.Headers.IfRange = new RangeConditionHeaderValue(streamTag!);
                }
                using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, transferToken);
                var responseTag = response.Headers.ETag is { IsWeak: false, Tag: not "*" } strong ? strong : null;
                if (bytesBeforeAttempt > 0 &&
                    (response.StatusCode is HttpStatusCode.OK or HttpStatusCode.RequestedRangeNotSatisfiable ||
                     response.StatusCode == HttpStatusCode.PartialContent && !Equals(streamTag, responseTag)))
                {
                    RestartUnverifiedStream(transferToken);
                    continue;
                }
                if (IsPermanentHttpFailure(response.StatusCode))
                    throw new HttpRequestException($"The download server returned HTTP {(int)response.StatusCode}.", null, response.StatusCode);
                response.EnsureSuccessStatusCode();
                if (requireFileResponse && IsHtmlResponse(response))
                    throw new InvalidDataException("The server returned a web page instead of the signed-in file.");

                long requestedOffset = session.DownloadedBytes;
                long? responseEnd;
                if (response.StatusCode == System.Net.HttpStatusCode.PartialContent)
                {
                    var contentRange = response.Content.Headers.ContentRange;
                    if (contentRange is not { Unit: "bytes", From: long from, To: long to, Length: long total }
                        || from != requestedOffset || to < from || to >= total
                        || (requestedOffset > 0 && session.TotalBytes > 0 && total != session.TotalBytes)
                        || (response.Content.Headers.ContentLength is long length && length != to - from + 1))
                        throw new InvalidDataException("The server returned an incompatible byte range. The partial file was not extended.");

                    session.TotalBytes = total;
                    responseEnd = to;
                }
                else if (requestedOffset > 0)
                {
                    throw new InvalidDataException("This server cannot resume the interrupted single-stream download safely. The partial file was not extended.");
                }
                else if (response.StatusCode == System.Net.HttpStatusCode.OK)
                {
                    session.TotalBytes = response.Content.Headers.ContentLength ?? -1;
                    responseEnd = session.TotalBytes >= 0 ? session.TotalBytes - 1 : null;
                }
                else
                    throw new InvalidDataException("The server did not return a downloadable file.");

                if (expectedBytes.HasValue && session.TotalBytes != expectedBytes.Value)
                    throw new InvalidDataException("The response no longer matches the file reported by the browser.");
                if (requestedOffset == 0)
                    streamTag = responseTag;

                using var contentStream = await response.Content.ReadAsStreamAsync(transferToken);
                using var readTimeout = CancellationTokenSource.CreateLinkedTokenSource(transferToken);
                byte[] buffer = new byte[256 * 1024]; // 256 KB high-throughput buffer for 300+ Mbps 5G & gigabit streams
                int bytesRead;
                var stopwatch = Stopwatch.StartNew();
                long lastBytes = session.DownloadedBytes;

                while (true)
                {
                    // Keep the response open while paused. A server that ignored
                    // the range probe cannot be expected to accept a resumed GET.
                    while (_isPaused)
                        await Task.Delay(200, transferToken);
                    readTimeout.CancelAfter(TimeSpan.FromSeconds(20));
                    bytesRead = await adapter.TransferDataLimit.ReadAsync(buffer.AsMemory(), contentStream.ReadAsync, readTimeout.Token);
                    readTimeout.CancelAfter(Timeout.InfiniteTimeSpan);
                    if (bytesRead <= 0) break;
                    if (responseEnd is long end && bytesRead > end - session.DownloadedBytes + 1)
                        throw new InvalidDataException("The server sent more bytes than it advertised.");
                    lock (_fileLock)
                    {
                        transferToken.ThrowIfCancellationRequested();
                        if (_fileStream != null)
                        {
                            _fileStream.Seek(session.DownloadedBytes, SeekOrigin.Begin);
                            _fileStream.Write(buffer, 0, bytesRead);
                        }
                    }

                    adapter.AddDownloadedBytes(bytesRead);
                    session.AddDownloadedBytes(bytesRead);

                    await _throttler.PaceWifiAsync(adapter, bytesRead, transferToken);

                    if (stopwatch.ElapsedMilliseconds >= 250)
                    {
                        double sec = stopwatch.Elapsed.TotalSeconds;
                        double instant = (session.DownloadedBytes - lastBytes) / sec;
                        session.UpdateSpeed(instant);
                        lastBytes = session.DownloadedBytes;
                        stopwatch.Restart();
                        reportProgress?.Invoke(session);
                    }

                }

                // When the server does not provide a length, end at EOF instead
                // of issuing another GET forever after the first full response.
                if (bytesRead < 0) continue;
                if (session.TotalBytes <= 0) break;
                if (session.DownloadedBytes == bytesBeforeAttempt && session.DownloadedBytes < session.TotalBytes)
                {
                    consecutiveFailures++;
                    if (consecutiveFailures >= 8)
                        throw new IOException("The server repeatedly ended the response before the download completed.");
                    await Task.Delay(Math.Min(4000, 250 * (1 << Math.Min(consecutiveFailures, 4))), token);
                }
                else
                {
                    consecutiveFailures = 0;
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception) when (transferToken.IsCancellationRequested && !token.IsCancellationRequested)
            {
                // The adapter was turned off or disconnected. Retry with the
                // currently selected adapters and the last saved byte offset.
            }
            catch (Exception ex)
            {
                if (ex is InvalidDataException)
                    throw;
                if (!_isPaused && !token.IsCancellationRequested)
                {
                    if (refreshVideoOnFailure && ex is HttpRequestException { StatusCode: { } rejection } &&
                        IsRejectedVideoStatus(rejection))
                        throw new VideoLinkExpiredException();
                    if (ex is HttpRequestException httpError && httpError.StatusCode is { } status && IsPermanentHttpFailure(status))
                        throw new InvalidOperationException($"The download server returned HTTP {(int)status}.");
                    consecutiveFailures++;
                    if (consecutiveFailures >= 8)
                        throw new IOException("The connection repeatedly failed without making progress. Please retry the download.");
                    LogReceived?.Invoke($"Stream notice ({adapter.Name}): {ex.Message}. Retrying...");
                    await Task.Delay(Math.Min(4000, 250 * (1 << Math.Min(consecutiveFailures, 4))), token);
                }
            }
        }
    }

    private static bool AllAdapterDataLimitsReached(IReadOnlyCollection<NetworkAdapterInfo> adapters) =>
        adapters.Count > 0 && adapters.All(adapter => adapter.TransferDataLimit.IsReached);

    private static bool IsRejectedVideoStatus(HttpStatusCode status) =>
        status is HttpStatusCode.Forbidden or HttpStatusCode.Gone;

    private sealed class VideoLinkExpiredException()
        : IOException("The YouTube server rejected the temporary media link.");

    private sealed class ServerBackoffException(System.Net.HttpStatusCode status, TimeSpan delay)
        : HttpRequestException($"Server returned HTTP {(int)status}. Retrying this link in {delay.TotalSeconds:N0} seconds.", null, status)
    {
        public TimeSpan Delay { get; } = delay;
    }

    private sealed class TailRangeTransfer : IDisposable
    {
        private readonly CancellationTokenSource _handoff;
        private readonly AdapterTransferCancellation _transfer;
        private long _readStarted;

        public TailRangeTransfer(NetworkAdapterInfo adapter, long initialBytes, TimeSpan startedAt, CancellationToken token)
        {
            AdapterId = adapter.Id;
            InitialBytes = initialBytes;
            StartedAt = startedAt;
            _handoff = CancellationTokenSource.CreateLinkedTokenSource(token);
            _transfer = new AdapterTransferCancellation(adapter, _handoff.Token);
        }

        public string AdapterId { get; }
        public long InitialBytes { get; }
        public TimeSpan StartedAt { get; }
        public int SlowWrites { get; set; }
        public long MaxRequestBytes { get; set; } = long.MaxValue;
        public long HeaderTicks { get; set; }
        public long ReadTicks { get; set; }
        public long WriteTicks { get; set; }
        public string? HandoffTo { get; private set; }
        public CancellationToken Token => _transfer.Token;

        public bool IsWaitingForNetwork
        {
            get
            {
                long started = Interlocked.Read(ref _readStarted);
                return started != 0 && Stopwatch.GetElapsedTime(started) >= TimeSpan.FromSeconds(2);
            }
        }

        public void BeginRead() => Interlocked.Exchange(ref _readStarted, Stopwatch.GetTimestamp());
        public void EndRead() => Interlocked.Exchange(ref _readStarted, 0);

        public void HandOff(string adapterId)
        {
            HandoffTo = adapterId;
            _ = _handoff.CancelAsync();
        }

        public void Dispose()
        {
            _transfer.Dispose();
            _handoff.Dispose();
        }
    }

    private sealed class AdapterTransferCancellation : IDisposable
    {
        private readonly NetworkAdapterInfo _adapter;
        private readonly CancellationTokenSource _source;
        private readonly (IPAddress? IPv4, IPAddress? IPv6, int Index4, int Index6) _binding;
        public CancellationToken Token { get; }

        public AdapterTransferCancellation(NetworkAdapterInfo adapter, CancellationToken sessionToken)
        {
            _adapter = adapter;
            _binding = ReadBinding();
            _source = CancellationTokenSource.CreateLinkedTokenSource(sessionToken);
            Token = _source.Token;
            _adapter.PropertyChanged += OnAdapterChanged;
            CancelIfUnavailable();
        }

        private void OnAdapterChanged(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName is nameof(NetworkAdapterInfo.IsEnabled) or nameof(NetworkAdapterInfo.IsOnline) or nameof(NetworkAdapterInfo.LocalIp))
                CancelIfUnavailable();
        }

        private (IPAddress?, IPAddress?, int, int) ReadBinding() =>
            (_adapter.LocalIp, _adapter.LocalIPv6, _adapter.InterfaceIndex, _adapter.IPv6InterfaceIndex);

        private void CancelIfUnavailable()
        {
            if (_adapter.IsEnabled && _adapter.IsOnline && _binding.Equals(ReadBinding())) return;
            try { _source.Cancel(); }
            catch (ObjectDisposedException) { }
        }

        public void Dispose()
        {
            _adapter.PropertyChanged -= OnAdapterChanged;
            _source.Dispose();
        }
    }

    private async Task<(string FileName, long TotalSize, bool SupportsRanges, bool Reachable, string? EntityTag)> ProbeUrlAsync(
        HttpClient client, string url, CancellationToken token, bool requireFileResponse, bool refreshVideoOnFailure)
    {
        string rawFileName = string.Empty;
        try
        {
            rawFileName = Path.GetFileName(new Uri(url).LocalPath);
        }
        catch { }

        if (string.IsNullOrWhiteSpace(rawFileName))
        {
            rawFileName = "downloaded_file.bin";
        }
        string fileName = SanitizeFileName(rawFileName);

        using var rangeTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        rangeTimeout.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            using var rangeReq = new HttpRequestMessage(HttpMethod.Get, url);
            rangeReq.Headers.Range = new RangeHeaderValue(0, 0);
            using var rangeRes = await client.SendAsync(rangeReq, HttpCompletionOption.ResponseHeadersRead, rangeTimeout.Token);
            if (refreshVideoOnFailure && IsRejectedVideoStatus(rangeRes.StatusCode))
                throw new VideoLinkExpiredException();
            if (requireFileResponse && IsHtmlResponse(rangeRes)) return (fileName, -1, false, false, null);
            if (rangeRes.StatusCode == System.Net.HttpStatusCode.PartialContent &&
                rangeRes.Content.Headers.ContentRange is { Unit: "bytes", From: 0, To: 0, Length: > 0 } range)
                return (GetFileName(rangeRes, fileName), range.Length.Value, true, true,
                    rangeRes.Headers.ETag is { IsWeak: false, Tag: not "*" } tag ? tag.ToString() : null);

            if (rangeRes.StatusCode == System.Net.HttpStatusCode.OK)
                return (GetFileName(rangeRes, fileName), rangeRes.Content.Headers.ContentLength ?? -1, false, true, null);
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            LogReceived?.Invoke("Byte-range probe timed out. Checking whether a regular download is available.");
        }
        catch (HttpRequestException ex)
        {
            LogReceived?.Invoke($"[Notice] Range probe check: {ex.Message}");
        }

        // Some download servers accept a regular GET without accepting ranged GETs or HEAD.
        try
        {
            using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token);
            if (refreshVideoOnFailure && IsRejectedVideoStatus(response.StatusCode))
                throw new VideoLinkExpiredException();
            if (response.StatusCode == System.Net.HttpStatusCode.OK && (!requireFileResponse || !IsHtmlResponse(response)))
                return (GetFileName(response, fileName), response.Content.Headers.ContentLength ?? -1, false, true, null);

            LogReceived?.Invoke($"The download server returned HTTP {(int)response.StatusCode}.");
        }
        catch (HttpRequestException ex)
        {
            LogReceived?.Invoke($"[Notice] Regular download probe: {ex.Message}");
        }

        return (fileName, -1, false, false, null);
    }

    private static bool IsHtmlResponse(HttpResponseMessage response) =>
        string.Equals(response.Content.Headers.ContentType?.MediaType, "text/html", StringComparison.OrdinalIgnoreCase) &&
        !string.Equals(response.Content.Headers.ContentDisposition?.DispositionType, "attachment", StringComparison.OrdinalIgnoreCase);

    private static string GetFileName(HttpResponseMessage response, string fallback)
    {
        var disposition = response.Content.Headers.ContentDisposition;
        string? name = disposition?.FileNameStar ?? disposition?.FileName;
        return string.IsNullOrWhiteSpace(name) ? fallback : SanitizeFileName(name.Trim('"', '\''));
    }

    private static string SanitizeFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var clean = string.Concat(name.Split(invalid, StringSplitOptions.RemoveEmptyEntries)).TrimEnd(' ', '.');
        if (string.IsNullOrWhiteSpace(clean)) return "downloaded_file.bin";

        // Leave room for the partial suffix, collision numbers and the Internet zone stream.
        const int maxNameLength = 220;
        if (clean.Length > maxNameLength)
        {
            string extension = Path.GetExtension(clean);
            if (extension.Length >= maxNameLength - 1)
                extension = string.Empty;
            int stemLength = maxNameLength - extension.Length;
            if (char.IsHighSurrogate(clean[stemLength - 1]) && char.IsLowSurrogate(clean[stemLength]))
                stemLength--;
            string shortenedStem = clean[..stemLength].TrimEnd(' ', '.');
            clean = shortenedStem.Length > 0 ? shortenedStem + extension
                : extension.Length > 0 ? "_" + extension : "downloaded_file.bin";
        }

        string stem = clean.Split('.', 2)[0].TrimEnd().ToUpperInvariant();
        bool reservedPort = stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT")) &&
            "123456789¹²³".Contains(stem[3]);
        return reservedPort || stem is "CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$"
            ? "_" + clean : clean;
    }

    private static bool IsPermanentHttpFailure(Exception exception) =>
        exception is HttpRequestException { StatusCode: { } status } && IsPermanentHttpFailure(status);

    private static bool IsPermanentHttpFailure(System.Net.HttpStatusCode status) =>
        (int)status >= 400 && (int)status < 500 &&
        status != System.Net.HttpStatusCode.RequestTimeout &&
        (int)status != 429;

    public void Cancel()
    {
        _isPaused = false;
        if (_currentSession != null)
        {
            _currentSession.Status = DownloadStatus.Cancelled;
            _currentSession.CombinedSpeedBps = 0;
            // Physical adapter rates are independent of the file transfer.
            StatusChanged?.Invoke(_currentSession);
            ProgressUpdated?.Invoke(_currentSession);
            LogReceived?.Invoke("🛑 Download cancelled by user.");
        }
        try { _cts?.Cancel(); }
        catch (ObjectDisposedException) { } // The transfer finished during cancellation.
    }
}
