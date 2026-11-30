import AppKit
import Foundation

@main
enum DonutBoostMain {
    @MainActor
    static func main() {
        if CommandLine.arguments.dropFirst().first?.hasPrefix("chrome-extension://") == true {
            BrowserHandoff.runHost()
        } else {
            DonutBoostApp.main()
        }
    }
}

enum BrowserHandoff {
    struct Request: Codable {
        var action: String
        var id: UUID
        var url: String
        var cookieHeader: String

        var valid: Bool {
            guard action == "authenticated", url.utf8.count <= 8192,
                  let target = BrowserHandoff.httpURL(url), target.scheme?.lowercased() == "https",
                  let host = target.host?.lowercased(),
                  !["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].contains(host),
                  target.pathExtension.lowercased() != "torrent",
                  !cookieHeader.isEmpty, cookieHeader.utf8.count <= 4096 else { return false }
            return cookieHeader.range(of: #"\A[!#$%&'*+\-.^_`|~a-zA-Z0-9]+=[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*(; [!#$%&'*+\-.^_`|~a-zA-Z0-9]+=[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*)*\z"#,
                                      options: .regularExpression) != nil
        }
    }

    static func httpURL(_ value: String) -> URL? {
        guard value.rangeOfCharacter(from: .controlCharacters) == nil,
              let url = URL(string: value), let scheme = url.scheme?.lowercased(),
              ["http", "https"].contains(scheme), let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil else { return nil }
        return url
    }

    static func register(extensionID: String) throws {
        let id = extensionID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard id.range(of: #"\A[a-p]{32}\z"#, options: .regularExpression) != nil,
              let executable = Bundle.main.executableURL?.path,
              Bundle.main.bundleURL.pathExtension == "app" else {
            throw HandoffError("Use the 32-character extension ID from chrome://extensions in the installed Donut Boost app.")
        }
        let directory = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
            "Library/Application Support/Google/Chrome/NativeMessagingHosts", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let manifest: [String: Any] = ["name": "com.donutboost.browser", "description": "Donut Boost browser handoff",
                                       "path": executable, "type": "stdio", "allowed_origins": ["chrome-extension://\(id)/"]]
        try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted])
            .write(to: directory.appendingPathComponent("com.donutboost.browser.json"), options: .atomic)
    }

    static func take(_ id: UUID) throws -> Request {
        let file = try inbox().appendingPathComponent(id.uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        guard let modified = try file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
              Date().timeIntervalSince(modified) < 120 else { throw HandoffError("The Chrome request expired.") }
        let request = try JSONDecoder().decode(Request.self, from: Data(contentsOf: file))
        guard request.id == id, request.valid else { throw HandoffError("Invalid Chrome download request.") }
        return request
    }

    static func runHost() {
        var queued: URL?
        var accepted = false
        do {
            let header = try readExactly(4)
            let size = header.enumerated().reduce(0) { $0 | (Int($1.element) << ($1.offset * 8)) }
            guard (1...32_768).contains(size) else { throw HandoffError("Invalid Chrome message size.") }
            let request = try JSONDecoder().decode(Request.self, from: readExactly(size))
            guard request.valid else { throw HandoffError("Invalid Chrome download request.") }
            let directory = try inbox()
            if let older = try? FileManager.default.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: [.contentModificationDateKey]) {
                for entry in older where UUID(uuidString: entry.lastPathComponent) != nil {
                    if let modified = try? entry.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                       Date().timeIntervalSince(modified) >= 120 {
                        try? FileManager.default.removeItem(at: entry)
                    }
                }
            }
            let file = directory.appendingPathComponent(request.id.uuidString)
            try JSONEncoder().encode(request).write(to: file, options: [.withoutOverwriting])
            queued = file
            let open = Process()
            open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            open.arguments = ["-a", Bundle.main.bundleURL.path, "donutboost://chrome?id=\(request.id.uuidString)"]
            open.standardOutput = FileHandle.nullDevice
            open.standardError = FileHandle.nullDevice
            try open.run()
            open.waitUntilExit()
            accepted = open.terminationStatus == 0
        } catch {}
        if !accepted, let queued { try? FileManager.default.removeItem(at: queued) }
        let reply = Data((accepted ? #"{"status":"accepted"}"# : #"{"status":"rejected"}"#).utf8)
        try? FileHandle.standardOutput.write(contentsOf: Data([UInt8(reply.count), 0, 0, 0]) + reply)
    }

    private static func inbox() throws -> URL {
        let directory = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
            "Library/Application Support/Donut Boost/Chrome Inbox", isDirectory: true)
        let manager = FileManager.default
        try manager.createDirectory(at: directory, withIntermediateDirectories: true,
                                    attributes: [.posixPermissions: 0o700])
        let attributes = try manager.attributesOfItem(atPath: directory.path)
        guard attributes[.type] as? FileAttributeType == .typeDirectory,
              (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o700 else {
            throw HandoffError("Chrome inbox permissions are invalid.")
        }
        return directory
    }

    private static func readExactly(_ count: Int) throws -> Data {
        var data = Data()
        while data.count < count {
            guard let chunk = try FileHandle.standardInput.read(upToCount: count - data.count), !chunk.isEmpty else {
                throw HandoffError("Incomplete Chrome message.")
            }
            data.append(chunk)
        }
        return data
    }
}

final class SignedRedirects: NSObject, URLSessionTaskDelegate {
    private let origin: URL
    init(_ origin: URL) { self.origin = origin }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let target = request.url, target.scheme?.lowercased() == "https",
              target.host?.lowercased() == origin.host?.lowercased(),
              target.path(percentEncoded: true) == origin.path(percentEncoded: true),
              (target.port ?? 443) == (origin.port ?? 443), target.user == nil, target.password == nil else {
            completionHandler(nil)
            return
        }
        var redirected = request
        redirected.httpShouldHandleCookies = false
        redirected.setValue(task.originalRequest?.value(forHTTPHeaderField: "Cookie"), forHTTPHeaderField: "Cookie")
        completionHandler(redirected)
    }
}

private struct HandoffError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
