import AppKit
import Foundation

@MainActor
enum DonutUsage {
    private static let deviceKey = "donut.analytics.installation"
    private static let lastDayKey = "donut.analytics.sent-day"
    private static let defaults = UserDefaults.standard
    private static let endpoint = URL(string: "https://qigzqfntaokxnsfcejiy.supabase.co/rest/v1/rpc/record_donut_analytics")!
    private static var sending = false
    private static var retryAfter = Date.distantPast

    static func configure() {
        let alert = NSAlert()
        alert.messageText = "Share Donut usage statistics?"
        alert.informativeText = "When you use the app, send an optional check-in at most once per day with a random installation ID, app name, platform and version."
        alert.addButton(withTitle: "Turn Off")
        alert.addButton(withTitle: "Share Statistics")
        alert.addButton(withTitle: "Cancel")
        switch alert.runModal() {
        case .alertFirstButtonReturn: clear()
        case .alertSecondButtonReturn:
            if defaults.string(forKey: deviceKey) == nil {
                defaults.set(UUID().uuidString, forKey: deviceKey)
            }
            recordActivity()
        default: break
        }
    }

    static func clear() {
        defaults.removeObject(forKey: deviceKey)
        defaults.removeObject(forKey: lastDayKey)
    }

    static func recordActivity() {
        guard let id = defaults.string(forKey: deviceKey), !sending, Date() >= retryAfter else { return }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withFullDate]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        let day = formatter.string(from: Date())
        guard defaults.string(forKey: lastDayKey) != day else { return }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0"
        sending = true
        retryAfter = Date().addingTimeInterval(120)
        Task {
            defer { sending = false }
            var request = URLRequest(url: endpoint, timeoutInterval: 8)
            request.httpMethod = "POST"
            request.setValue("sb_publishable_e4pO853gqnhrfzYp19XCNQ_h6DLr3a0", forHTTPHeaderField: "apikey")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: [
                "p_kind": "active", "p_product": "ad-blocker", "p_platform": "macos",
                "p_version": version, "p_event_id": id
            ])
            if let (_, response) = try? await URLSession.shared.data(for: request),
               let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
               defaults.string(forKey: deviceKey) == id {
                defaults.set(day, forKey: lastDayKey)
            }
        }
    }
}
