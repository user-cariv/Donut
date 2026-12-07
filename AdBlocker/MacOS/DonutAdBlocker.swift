import AppKit
import CryptoKit
import SwiftUI

private let product = "Donut AdBlocker"
private let releaseRoot = "https://user-cariv.github.io/Donut-Studio/ad-blocker/macos/"
private let hostsMarker = "# BEGIN Donut AdBlocker (com.donut.adblocker)"

private struct Release: Decodable {
    let version: String
    let download: URL
    let sha256: String
}

private struct AppError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

private func authorizedChange(_ action: String) throws {
    guard let helper = Bundle.main.url(forResource: "manage-hosts", withExtension: "sh") else {
        throw AppError("The installed app is missing its DNS management helper.")
    }
    let command = "/bin/sh " + shellQuote(helper.path) + " " + shellQuote(action)
    let source = "on run argv\nreturn do shell script (item 1 of argv) with administrator privileges\nend run"
    let pipe = Pipe()
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    process.arguments = ["-e", source, command]
    process.standardError = pipe
    try process.run()
    let error = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
        let detail = String(decoding: error, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        throw AppError(detail.isEmpty ? "The administrator operation failed." : detail)
    }
}

private func shellQuote(_ text: String) -> String {
    "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

private func protectionIsOn() -> Bool {
    guard let hosts = try? String(contentsOfFile: "/private/etc/hosts", encoding: .utf8) else { return false }
    return hosts.split(separator: "\n").contains(Substring(hostsMarker))
}

private func digest(_ file: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    var sha = SHA256()
    while let bytes = try handle.read(upToCount: 128 * 1024), !bytes.isEmpty { sha.update(data: bytes) }
    return sha.finalize().map { String(format: "%02x", $0) }.joined()
}

@main
struct DonutAdBlocker: App {
    var body: some Scene {
        WindowGroup(product) { ProtectionView() }
            .defaultSize(width: 490, height: 330)
    }
}

struct ProtectionView: View {
    @State private var protected = protectionIsOn()
    @State private var busy = false
    @State private var status = ""
    @State private var update: Release?
    @State private var showUninstall = false

    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0"

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text(product).font(.largeTitle.bold())
            Label(protected ? "Protection is on" : "Protection is off", systemImage: protected ? "checkmark.shield.fill" : "shield")
                .foregroundStyle(protected ? Color.green : Color.secondary)
            Text("Block known ad and tracker domains across apps using the Mac’s system hostname lookup. Turning protection off removes only the entries added by Donut.")
                .foregroundStyle(.secondary)
            Button(protected ? "Turn protection off" : "Turn protection on") {
                change(protected ? "off" : "on")
            }.buttonStyle(.borderedProminent)
            Divider()
            HStack {
                Text("Version " + version).foregroundStyle(.secondary)
                Spacer()
                Button("Check for updates") { Task { await checkUpdates() } }
                if let update {
                    Button("Install " + update.version) { Task { await install(update) } }
                }
            }
            if !status.isEmpty { Text(status).font(.callout).textSelection(.enabled) }
            Button("Usage Statistics") { DonutUsage.configure() }
            Button("Uninstall " + product, role: .destructive) { showUninstall = true }
        }
        .padding(25)
        .frame(minWidth: 470, minHeight: 305)
        .disabled(busy)
        .onAppear { if protected { DonutUsage.recordActivity() } }
        .confirmationDialog("Uninstall " + product + "?", isPresented: $showUninstall, titleVisibility: .visible) {
            Button("Uninstall", role: .destructive) { change("uninstall") }
        } message: {
            Text("This removes protection, the installed app, and its local update cache.")
        }
    }

    @MainActor private func change(_ action: String) {
        busy = true
        status = ""
        Task {
            defer { busy = false }
            do {
                if action == "uninstall" {
                    if let cache = try? cachePath(), FileManager.default.fileExists(atPath: cache.path) {
                        try FileManager.default.removeItem(at: cache)
                    }
                }
                try await Task.detached { try authorizedChange(action) }.value
                protected = protectionIsOn()
                if protected { DonutUsage.recordActivity() }
                if action == "uninstall" {
                    DonutUsage.clear()
                    NSApplication.shared.terminate(nil)
                }
            } catch {
                protected = protectionIsOn()
                status = error.localizedDescription
            }
        }
    }

    @MainActor private func checkUpdates() async {
        busy = true
        defer { busy = false }
        update = nil
        do {
            var request = URLRequest(url: URL(string: releaseRoot + "update.json")!)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  http.url == request.url else { throw AppError("Couldn’t reach the Donut update feed.") }
            let release = try JSONDecoder().decode(Release.self, from: data)
            guard release.version.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil,
                  release.download.absoluteString == releaseRoot + "donut-adblocker-" + release.version + ".pkg",
                  release.sha256.range(of: #"^[a-fA-F0-9]{64}$"#, options: .regularExpression) != nil else {
                throw AppError("The update feed contains invalid release information.")
            }
            if release.version.compare(version, options: .numeric) == .orderedDescending {
                update = release
                status = "An update is ready to install."
            } else { status = "You’re up to date." }
        } catch { status = error.localizedDescription }
    }

    @MainActor private func install(_ release: Release) async {
        busy = true
        status = "Downloading and verifying the installer…"
        defer { busy = false }
        do {
            let (file, response) = try await URLSession.shared.download(from: release.download)
            defer { try? FileManager.default.removeItem(at: file) }
            guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == release.download,
                  try digest(file).caseInsensitiveCompare(release.sha256) == .orderedSame else {
                throw AppError("The installer did not match the official release checksum.")
            }
            let folder = try cachePath()
            if FileManager.default.fileExists(atPath: folder.path) { try FileManager.default.removeItem(at: folder) }
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let installer = folder.appendingPathComponent(release.download.lastPathComponent)
            try FileManager.default.moveItem(at: file, to: installer)
            guard NSWorkspace.shared.open(installer) else { throw AppError("macOS Installer could not open the update.") }
            NSApplication.shared.terminate(nil)
        } catch { status = error.localizedDescription }
    }

    private func cachePath() throws -> URL {
        try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("com.donut.adblocker", isDirectory: true)
    }
}
