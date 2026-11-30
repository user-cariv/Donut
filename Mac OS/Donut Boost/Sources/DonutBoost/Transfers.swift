import AppKit
import Combine
import Darwin
import Foundation
import Network

@MainActor
final class Transfers: ObservableObject {
    enum Phase: String {
        case ready = "Ready", preparing = "Preparing", downloading = "Downloading"
        case paused = "Paused", saving = "Saving", complete = "Finished"
        case failed = "Failed", cancelling = "Cancelling", cancelled = "Cancelled"
    }

    struct Entry: Codable, Identifiable {
        var id = UUID()
        var file: URL
        var date = Date()
    }

    @Published var link = ""
    @Published var folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Donut Boost", isDirectory: true) {
        didSet { UserDefaults.standard.set(folder.path, forKey: "destination") }
    }
    @Published private(set) var phase = Phase.ready
    @Published private(set) var name = ""
    @Published private(set) var received: Int64 = 0
    @Published private(set) var expected: Int64 = 0
    @Published private(set) var error = ""
    @Published private(set) var connections: [NWInterface] = []
    @Published private(set) var history: [Entry] = []
    @Published private(set) var rate = 0.0
    @Published private(set) var samples = Array(repeating: 0.0, count: 30)
    @Published private(set) var progressKnown = false

    private let monitor = NWPathMonitor()
    private let monitorQueue = DispatchQueue(label: "DonutBoost.NetworkPath")
    private var networkTimer: Timer?
    private var lastMeasurement: (counters: [String: UInt32], time: TimeInterval)?
    private var videoProgress: Double?
    private var browserQueue: [BrowserHandoff.Request] = []
    private var operation: UUID?
    private var task: URLSessionDownloadTask?
    private var progressObserver: NSKeyValueObservation?
    private var video: Process?
    private let session = URLSession(configuration: .default)

    var busy: Bool { [.preparing, .downloading, .paused, .saving, .cancelling].contains(phase) }
    var canCancel: Bool { busy && phase != .cancelling }
    var canPause: Bool { task != nil && (phase == .downloading || phase == .paused) }
    var progress: Double {
        if phase == .complete { return 1 }
        if let videoProgress { return videoProgress }
        guard expected > 0 else { return 0 }
        return min(0.999, max(0, Double(received) / Double(expected)))
    }

    init() {
        if let path = UserDefaults.standard.string(forKey: "destination") {
            folder = URL(fileURLWithPath: path, isDirectory: true)
        }
        if let saved = UserDefaults.standard.data(forKey: "history"),
           let entries = try? JSONDecoder().decode([Entry].self, from: saved) {
            history = entries
        }
        monitor.pathUpdateHandler = { [weak self] path in
            let interfaces = path.status == .satisfied ? path.availableInterfaces.filter {
                $0.type == .wifi || $0.type == .wiredEthernet || $0.type == .cellular
            } : []
            Task { @MainActor in self?.connections = interfaces }
        }
        monitor.start(queue: monitorQueue)
        networkTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.sampleNetwork() }
        }
    }

    deinit {
        monitor.cancel()
        networkTimer?.invalidate()
        task?.cancel()
        if video?.isRunning == true { video?.interrupt() }
    }

    func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.directoryURL = folder
        if panel.runModal() == .OK, let url = panel.url { folder = url }
    }

    func receiveBrowserRequest(_ request: BrowserHandoff.Request) {
        browserQueue.append(request)
        startQueuedBrowserRequest()
    }

    func startQueuedBrowserRequest() {
        guard !busy, !browserQueue.isEmpty else { return }
        let request = browserQueue.removeFirst()
        link = request.url
        start(cookieHeader: request.cookieHeader)
    }

    func start(cookieHeader: String? = nil) {
        guard !busy else { return }
        let input = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = BrowserHandoff.httpURL(input), let host = url.host?.lowercased() else {
            fail("Enter a valid HTTP or HTTPS download link.")
            return
        }
        let id = UUID()
        operation = id
        expected = 0
        received = 0
        videoProgress = nil
        progressKnown = false
        error = ""
        name = url.lastPathComponent.isEmpty ? host : url.lastPathComponent
        phase = .preparing
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            if ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].contains(host) {
                try startVideo(Self.videoURL(url), id: id, folder: folder)
            } else {
                startDirect(url, id: id, folder: folder, cookieHeader: cookieHeader)
            }
        } catch {
            fail(error.localizedDescription)
        }
    }

    func togglePause() {
        guard canPause, let task else { return }
        if phase == .paused {
            task.resume()
            phase = .downloading
        } else {
            task.suspend()
            phase = .paused
        }
    }

    func cancel() {
        guard canCancel else { return }
        if let video, let id = operation {
            phase = .cancelling
            if video.isRunning { video.interrupt() }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(3))
                guard self?.operation == id, self?.phase == .cancelling, video.isRunning else { return }
                video.terminate()
            }
            return
        }
        operation = nil
        task?.cancel()
        task = nil
        progressObserver = nil
        phase = .cancelled
    }

    private func startDirect(_ url: URL, id: UUID, folder: URL, cookieHeader: String?) {
        var request = URLRequest(url: url)
        let downloadSession: URLSession
        if let cookieHeader {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.httpShouldSetCookies = false
            configuration.httpCookieStorage = nil
            configuration.urlCredentialStorage = nil
            configuration.urlCache = nil
            downloadSession = URLSession(configuration: configuration, delegate: SignedRedirects(url), delegateQueue: nil)
            request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
            request.httpShouldHandleCookies = false
        } else {
            downloadSession = session
        }
        let download = downloadSession.downloadTask(with: request) { [weak self] temporary, response, problem in
            if cookieHeader != nil { downloadSession.finishTasksAndInvalidate() }
            let result = Result<URL, Error> {
                if let problem { throw problem }
                guard let temporary, let http = response as? HTTPURLResponse,
                      http.statusCode == 200, http.value(forHTTPHeaderField: "Content-Range") == nil else {
                    throw TransferError("The server returned HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0).")
                }
                if cookieHeader != nil, http.mimeType == "text/html" {
                    throw TransferError("The server returned a sign-in page instead of the file.")
                }
                // URLSession may decode a compressed response before exposing the file.
                let encoding = http.value(forHTTPHeaderField: "Content-Encoding")?.lowercased()
                if (encoding == nil || encoding == "identity"), http.expectedContentLength >= 0 {
                    let size = try temporary.resourceValues(forKeys: [.fileSizeKey]).fileSize
                    guard let size, Int64(size) == http.expectedContentLength else {
                        throw TransferError("The downloaded file size did not match the server response.")
                    }
                }
                // URLSession removes the temporary file when this callback returns.
                let staging = folder.appendingPathComponent(".donut-\(id.uuidString)", isDirectory: true)
                try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: false)
                do {
                    let file = staging.appendingPathComponent(Self.safeName(response?.suggestedFilename ?? url.lastPathComponent))
                    try FileManager.default.moveItem(at: temporary, to: file)
                    return file
                } catch {
                    try? FileManager.default.removeItem(at: staging)
                    throw error
                }
            }
            Task { @MainActor in
                if let self { self.finish(result, id: id, folder: folder) }
                else if case let .success(file) = result {
                    try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                }
            }
        }
        task = download
        progressObserver = download.progress.observe(\.completedUnitCount, options: [.new]) { [weak self] progress, _ in
            let completed = progress.completedUnitCount
            let total = progress.totalUnitCount
            Task { @MainActor in
                guard let self, self.operation == id, self.phase == .downloading else { return }
                self.expected = total
                self.received = completed
                self.progressKnown = total > 0
            }
        }
        phase = .downloading
        download.resume()
    }

    private func startVideo(_ url: URL, id: UUID, folder: URL) throws {
        let downloader = try Self.tool("yt-dlp")
        let merger = try Self.tool("ffmpeg")
        let runtime = try Self.tool("deno")
        let staging = folder.appendingPathComponent(".donut-\(id.uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: false)
        name = "YouTube video"
        let process = Process()
        process.executableURL = downloader
        process.currentDirectoryURL = staging
        process.arguments = ["--ignore-config", "--no-plugin-dirs", "--no-playlist", "--newline",
            "--no-color", "--no-simulate", "--no-overwrites", "--progress", "--match-filter", "!is_live",
            "--js-runtimes", "deno:\(runtime.path)", "--ffmpeg-location", merger.path,
            "--format", "bv*[protocol=https][height<=?2160]+ba[protocol=https]/b[protocol=https][height<=?2160]",
            "--format-sort-force", "--format-sort", "height,ext:mp4:m4a",
            "--print", "before_dl:DONUT_PLAN\t%(format_id)s",
            "--progress-template", "download:DONUT\t%(info.format_id)s\t%(progress.downloaded_bytes)s\t%(progress.total_bytes,progress.total_bytes_estimate)s",
            "--progress-template", "postprocess:DONUT_SAVE",
            "--merge-output-format", "mp4/mkv", "--output", "%(title).100B [%(id)s].%(ext)s", "--", url.absoluteString]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        process.terminationHandler = { [weak self] process in
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let result = Result<URL, Error> {
                    guard process.terminationStatus == 0 else { throw TransferError("YouTube download or audio merge failed.") }
                    let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey]
                    let files = try FileManager.default.contentsOfDirectory(at: staging, includingPropertiesForKeys: Array(keys))
                    let outputs = files.filter {
                        guard ["mp4", "mkv", "webm"].contains($0.pathExtension.lowercased()),
                              let values = try? $0.resourceValues(forKeys: keys) else { return false }
                        return values.isRegularFile == true && (values.fileSize ?? 0) > 0
                    }
                    guard outputs.count == 1, let file = outputs.first else {
                        throw TransferError("The video did not produce one complete media file.")
                    }
                    return file
                }
                Task { @MainActor in
                    defer { try? FileManager.default.removeItem(at: staging) }
                    self?.finish(result, id: id, folder: folder)
                }
            }
        }
        do {
            try process.run()
            video = process
            phase = .downloading
        } catch {
            try? FileManager.default.removeItem(at: staging)
            throw error
        }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var pending = Data()
            var planned: [Substring] = []
            var fraction = 0.0
            var trackBytes: [Substring: Int64] = [:]
            var trackTotals: [Substring: Int64] = [:]
            let handle = pipe.fileHandleForReading
            while true {
                let chunk = handle.availableData
                if chunk.isEmpty { break }
                pending.append(chunk)
                while let end = pending.firstIndex(of: 10) {
                    let line = String(decoding: pending[..<end], as: UTF8.self)
                    pending.removeSubrange(...end)
                    if line.hasPrefix("DONUT_PLAN\t") {
                        planned = line.split(separator: "\t").last?.split(separator: "+") ?? []
                    } else if line.hasPrefix("DONUT\t") {
                        let fields = line.split(separator: "\t")
                        guard fields.count == 4, let bytes = Int64(fields[2]) else { continue }
                        let total = Int64(fields[3]) ?? 0
                        trackBytes[fields[1]] = bytes
                        if total > 0 { trackTotals[fields[1]] = total }
                        if total > 0 {
                            let track = min(1, max(0, Double(bytes) / Double(total)))
                            let combined = planned.count == 2
                                ? (fields[1] == planned[1] ? 0.9 + 0.099 * track : 0.9 * track)
                                : 0.999 * track
                            fraction = max(fraction, combined)
                        }
                        let progress = fraction
                        let combinedBytes = trackBytes.values.reduce(0, +)
                        let allSizesKnown = !planned.isEmpty && planned.allSatisfy { trackTotals[$0] != nil }
                        let combinedTotal = allSizesKnown ? trackTotals.values.reduce(0, +) : 0
                        Task { @MainActor in
                            guard let self, self.operation == id, self.phase == .downloading else { return }
                            self.received = combinedBytes
                            self.expected = combinedTotal
                            self.videoProgress = max(self.videoProgress ?? 0, progress)
                            self.progressKnown = self.progressKnown || total > 0
                        }
                    } else if line == "DONUT_SAVE" || line.hasPrefix("[Merger]") {
                        Task { @MainActor in
                            guard let self, self.operation == id, self.phase == .downloading else { return }
                            self.phase = .saving
                        }
                    }
                }
                if pending.count > 65_536 { pending.removeAll() }
            }
        }
    }

    private static func videoURL(_ url: URL) throws -> URL {
        let pieces = url.path.split(separator: "/")
        let id: String?
        if url.host?.lowercased() == "youtu.be", pieces.count == 1 {
            id = String(pieces[0])
        } else if url.path == "/watch" {
            id = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "v" })?.value
        } else if pieces.count == 2, ["shorts", "live", "embed"].contains(pieces[0]) {
            id = String(pieces[1])
        } else {
            id = nil
        }
        guard let id, id.range(of: #"\A[A-Za-z0-9_-]{11}\z"#, options: .regularExpression) != nil,
              let video = URL(string: "https://www.youtube.com/watch?v=\(id)") else {
            throw TransferError("Enter a link to one YouTube video.")
        }
        return video
    }

    private func finish(_ result: Result<URL, Error>, id: UUID, folder: URL) {
        if operation == id, phase == .cancelling {
            if case let .success(file) = result {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
            operation = nil
            video = nil
            phase = .cancelled
            return
        }
        if case let .success(file) = result {
            defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
            guard operation == id else { return }
            phase = .saving
            do {
                let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                let saved = try Self.moveUniquely(file, into: folder)
                history.insert(Entry(file: saved), at: 0)
                if history.count > 100 { history.removeLast() }
                UserDefaults.standard.set(try? JSONEncoder().encode(history), forKey: "history")
                name = saved.lastPathComponent
                received = Int64(size)
                expected = received
                operation = nil
                task = nil
                progressObserver = nil
                video = nil
                phase = .complete
            } catch { fail(error.localizedDescription) }
        } else if case let .failure(problem) = result, operation == id {
            fail(problem.localizedDescription)
        }
    }

    private func fail(_ message: String) {
        operation = nil
        task = nil
        progressObserver = nil
        video = nil
        error = message
        phase = .failed
    }

    private func sampleNetwork() {
        let counters = Self.receivedNetworkBytes()
        let now = ProcessInfo.processInfo.systemUptime
        if let last = lastMeasurement, now > last.time {
            let bytes = counters.reduce(UInt64(0)) { total, entry in
                guard let previous = last.counters[entry.key] else { return total }
                let delta = entry.value &- previous
                return delta < UInt32.max / 2 ? total + UInt64(delta) : total
            }
            let current = Double(bytes) * 8 / (now - last.time) / 1_000_000
            let measuredRate = current < 0.05 ? 0 : current
            if rate != measuredRate { rate = measuredRate }
            if measuredRate > 0 || samples.contains(where: { $0 > 0 }) {
                samples = Array(samples.dropFirst()) + [measuredRate]
            }
        }
        lastMeasurement = (counters, now)
    }

    nonisolated private static func receivedNetworkBytes() -> [String: UInt32] {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0, let first else { return [:] }
        defer { freeifaddrs(first) }
        var counters: [String: UInt32] = [:]
        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let item = cursor {
            let entry = item.pointee
            if entry.ifa_addr?.pointee.sa_family == UInt8(AF_LINK),
               String(cString: entry.ifa_name).hasPrefix("en"),
               let data = entry.ifa_data?.assumingMemoryBound(to: if_data.self) {
                counters[String(cString: entry.ifa_name)] = data.pointee.ifi_ibytes
            }
            cursor = entry.ifa_next
        }
        return counters
    }

    nonisolated private static func safeName(_ input: String) -> String {
        let cleaned = input.components(separatedBy: CharacterSet(charactersIn: "/:\\").union(.controlCharacters))
            .joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty, cleaned != ".", cleaned != ".." else { return "Download" }
        guard cleaned.utf8.count > 220 else { return cleaned }
        let path = cleaned as NSString
        let extensionName = path.pathExtension
        let suffix = !extensionName.isEmpty && extensionName.utf8.count <= 32 ? ".\(extensionName)" : ""
        let stem = suffix.isEmpty ? cleaned : path.deletingPathExtension
        var prefix = ""
        var byteCount = 0
        for character in stem {
            let size = String(character).utf8.count
            if byteCount + size + suffix.utf8.count > 220 { break }
            prefix.append(character)
            byteCount += size
        }
        return (prefix.isEmpty ? "Download" : prefix) + suffix
    }

    private static func moveUniquely(_ source: URL, into folder: URL) throws -> URL {
        let stem = source.deletingPathExtension().lastPathComponent
        let suffix = source.pathExtension.isEmpty ? "" : ".\(source.pathExtension)"
        for index in 0..<10_000 {
            let filename = index == 0 ? source.lastPathComponent : "\(stem) (\(index))\(suffix)"
            let destination = folder.appendingPathComponent(filename)
            do {
                try FileManager.default.moveItem(at: source, to: destination)
                return destination
            } catch let error as CocoaError where error.code == .fileWriteFileExists { continue }
        }
        throw TransferError("Could not choose an unused filename.")
    }

    private static func tool(_ name: String) throws -> URL {
        for directory in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let url = URL(fileURLWithPath: directory).appendingPathComponent(name)
            if FileManager.default.isExecutableFile(atPath: url.path) { return url }
        }
        throw TransferError("YouTube downloads require yt-dlp, FFmpeg and Deno. In Terminal, run: brew install yt-dlp ffmpeg deno")
    }
}

private struct TransferError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
