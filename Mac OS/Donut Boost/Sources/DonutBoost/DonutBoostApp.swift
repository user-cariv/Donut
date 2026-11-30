import AppKit
import Network
import SwiftUI

struct DonutBoostApp: App {
    var body: some Scene {
        Window("Donut Boost", id: "boost") {
            Dashboard()
                .frame(minWidth: 850, minHeight: 630)
                .preferredColorScheme(.dark)
        }
        .defaultSize(width: 1160, height: 710)
        .windowStyle(.hiddenTitleBar)
    }
}

private struct Dashboard: View {
    enum Page { case download, history }

    @StateObject private var transfers = Transfers()
    @State private var page = Page.download
    @State private var showChromeSetup = false
    @State private var chromeID = ""
    @State private var chromeStatus = ""
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @FocusState private var linkFocused: Bool
    private static let logo = Bundle.main.url(forResource: "DonutBoostLogo", withExtension: "png")
        .flatMap { NSImage(contentsOf: $0) }

    var body: some View {
        VStack(spacing: 0) {
            header
            HStack(alignment: .top, spacing: 20) {
                navigation
                Group {
                    if page == .download {
                        HStack(alignment: .top, spacing: 24) {
                            download
                            connections.frame(minWidth: 205, idealWidth: 275, maxWidth: 300)
                        }
                        .transition(.opacity)
                    } else {
                        history.transition(.opacity)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            .padding(.horizontal, 20)
            .padding(.top, 14)
            footer
        }
        .background(alignment: .center) {
            ZStack {
                Palette.base
                RadialGradient(colors: [Palette.violet.opacity(0.28), .clear],
                               center: .topTrailing, startRadius: 20, endRadius: 550)
                RadialGradient(colors: [Palette.amber.opacity(0.19), .clear],
                               center: UnitPoint(x: 0.48, y: 0.77), startRadius: 10, endRadius: 420)
            }
            .ignoresSafeArea()
        }
        .animation(reducedMotion ? nil : .smooth(duration: 0.25), value: page)
        .onOpenURL(perform: receiveLink)
        .onChange(of: transfers.phase) { _, _ in transfers.startQueuedBrowserRequest() }
        .sheet(isPresented: $showChromeSetup) {
            VStack(alignment: .leading, spacing: 14) {
                Text("Connect Chrome").font(.title2.bold())
                Text("Copy the Donut Boost extension ID from chrome://extensions. Enable Developer mode there if the ID is hidden.")
                TextField("Chrome extension ID", text: $chromeID)
                if !chromeStatus.isEmpty { Text(chromeStatus).font(.callout).textSelection(.enabled) }
                HStack {
                    Button("Done") { showChromeSetup = false }
                    Spacer()
                    Button("Register") {
                        do {
                            try BrowserHandoff.register(extensionID: chromeID)
                            chromeStatus = "Chrome is registered for signed-in downloads."
                        } catch { chromeStatus = error.localizedDescription }
                    }
                    .modifier(GlassControl(prominent: true))
                }
            }
            .padding(24)
            .frame(width: 440)
        }
    }

    private func receiveLink(_ incoming: URL) {
        guard incoming.scheme == "donutboost", incoming.absoluteString.utf8.count <= 8192,
              let parts = URLComponents(url: incoming, resolvingAgainstBaseURL: false),
              let items = parts.queryItems, items.count == 1, let item = items.first else { return }
        if parts.host == "download", item.name == "url", let value = item.value,
           BrowserHandoff.httpURL(value) != nil {
            page = .download
            transfers.link = value
            linkFocused = true
        } else if parts.host == "chrome", item.name == "id", let value = item.value,
                  let id = UUID(uuidString: value), let request = try? BrowserHandoff.take(id) {
            page = .download
            transfers.receiveBrowserRequest(request)
        }
    }

    private var header: some View {
        HStack(spacing: 9) {
            if let image = Self.logo {
                Image(nsImage: image).resizable().scaledToFit().frame(width: 24, height: 24)
                    .accessibilityHidden(true)
            } else {
                Image(systemName: "bolt.circle.fill")
                    .font(.system(size: 24)).foregroundStyle(Palette.amber)
                    .accessibilityHidden(true)
            }
            Text("Donut Boost").font(.system(size: 17, weight: .bold))
            Spacer()
            Button {
                showChromeSetup = true
            } label: {
                Label("Chrome extension", systemImage: "puzzlepiece.extension")
            }
            .modifier(GlassControl())
            Link(destination: URL(string: "https://user-cariv.github.io/Donut/boost.html")!) {
                Label("Website", systemImage: "arrow.up.right")
            }
            .modifier(GlassControl())
        }
        .padding(.leading, 82)
        .padding(.trailing, 22)
        .padding(.vertical, 11)
        .background(.black.opacity(0.22))
    }

    private var navigation: some View {
        glassGroup {
            VStack(spacing: 10) {
                pageButton(.download, icon: "arrow.down.to.line", label: "Download")
                pageButton(.history, icon: "list.bullet.rectangle", label: "Download history")
            }
        }
    }

    private func pageButton(_ destination: Page, icon: String, label: String) -> some View {
        Button {
            page = destination
        } label: {
            Image(systemName: icon)
                .font(.system(size: 17, weight: .medium))
                .frame(width: 29, height: 29)
        }
        .modifier(GlassControl(prominent: page == destination))
        .help(label)
        .accessibilityLabel(label)
        .accessibilityAddTraits(page == destination ? .isSelected : [])
    }

    private var download: some View {
        VStack(alignment: .leading, spacing: 12) {
            glassGroup {
                HStack(spacing: 10) {
                    HStack(spacing: 9) {
                        Image(systemName: "link").foregroundStyle(.secondary)
                        TextField("Paste a download or YouTube link", text: $transfers.link)
                            .textFieldStyle(.plain)
                            .focused($linkFocused)
                            .onSubmit { transfers.start() }
                    }
                    .padding(11)
                    .background(.black.opacity(0.22), in: .rect(cornerRadius: 11))
                    .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(.white.opacity(0.12)))
                    Button {
                        if let text = NSPasteboard.general.string(forType: .string) {
                            transfers.link = text
                            linkFocused = true
                        }
                    } label: { Label("Paste", systemImage: "clipboard") }
                    .modifier(GlassControl())
                    Button {
                        transfers.start()
                    } label: { Label("Download", systemImage: "bolt.fill").fontWeight(.semibold) }
                    .modifier(GlassControl(prominent: true))
                    .disabled(transfers.busy || transfers.link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            progressStrip
            Spacer(minLength: 5)
            VStack(spacing: 14) {
                SpeedGauge(rate: transfers.rate, samples: transfers.samples,
                           active: transfers.busy && transfers.phase != .paused)
                    .frame(width: 276, height: 276)
                glassGroup {
                    HStack(spacing: 14) {
                        Button {
                            transfers.togglePause()
                        } label: {
                            Label(transfers.phase == .paused ? "Resume" : "Pause",
                                  systemImage: transfers.phase == .paused ? "play.fill" : "pause.fill")
                            .frame(minWidth: 106)
                            .contentTransition(reducedMotion ? .identity : .symbolEffect(.replace))
                        }
                        .modifier(GlassControl(prominent: true))
                        .disabled(!transfers.canPause)
                        Button {
                            transfers.cancel()
                        } label: {
                            Label("Cancel", systemImage: "xmark").frame(minWidth: 106)
                        }
                        .modifier(GlassControl())
                        .disabled(!transfers.busy)
                    }
                }
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Download destination").font(.subheadline.weight(.medium))
                        Text(transfers.folder.path(percentEncoded: false))
                            .foregroundStyle(.secondary).font(.caption).lineLimit(1).truncationMode(.middle)
                    }
                    Spacer()
                    Button("Change", action: transfers.chooseFolder).modifier(GlassControl())
                }
                .padding(12)
                .frame(maxWidth: 380)
                .modifier(GlassSurface())
            }
            .frame(maxWidth: .infinity)
            Spacer(minLength: 5)
        }
    }

    private var progressStrip: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(transfers.name.isEmpty ? "No active download" : transfers.name)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                if transfers.received > 0 || transfers.expected > 0 {
                    Text("\(formatBytes(transfers.received)) / \(formatBytes(transfers.expected))")
                        .foregroundStyle(.secondary).font(.caption.monospacedDigit())
                }
            }
            Group {
                if transfers.busy && !transfers.progressKnown {
                    ProgressView().progressViewStyle(.linear)
                } else {
                    ProgressView(value: transfers.progress)
                }
            }
                .tint(Palette.amber)
                .animation(reducedMotion ? nil : .smooth(duration: 0.25), value: transfers.progress)
                .accessibilityLabel("Download progress")
            HStack {
                Text(transfers.busy && !transfers.progressKnown ? "Size unknown" :
                     transfers.progress.formatted(.percent.precision(.fractionLength(1))))
                    .foregroundStyle(Palette.amber)
                    .contentTransition(.numericText())
                    .animation(reducedMotion ? nil : .easeOut(duration: 0.2), value: transfers.progress)
                Spacer()
                Text(transfers.phase.rawValue)
                    .foregroundStyle(transfers.phase == .failed ? .red : Palette.aqua)
            }
            .font(.caption.monospacedDigit())
            if !transfers.error.isEmpty {
                Text(transfers.error).font(.caption).foregroundStyle(.red)
                    .textSelection(.enabled)
            }
        }
    }

    private var connections: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Connections").font(.headline)
                Spacer()
                Text("\(transfers.connections.count) available").font(.caption).foregroundStyle(Palette.aqua)
            }
            if transfers.connections.isEmpty {
                Label("No Wi-Fi or wired connection detected", systemImage: "network.slash")
                    .font(.subheadline).foregroundStyle(.secondary)
                    .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(GlassSurface())
            }
            ForEach(transfers.connections, id: \.name) { interface in
                HStack(spacing: 12) {
                    let wifi = interface.type == .wifi
                    let cellular = interface.type == .cellular
                    Image(systemName: wifi ? "wifi" : cellular ? "antenna.radiowaves.left.and.right" : "cable.connector")
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Palette.amber)
                        .frame(width: 37, height: 37)
                        .background(Palette.violet.opacity(0.23), in: .rect(cornerRadius: 10))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(wifi ? "Wi-Fi" : cellular ? "Cellular" : "Ethernet").fontWeight(.semibold)
                        Text(interface.name).font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Circle().fill(Palette.aqua).frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                }
                .padding(13)
                .modifier(GlassSurface())
                .transition(.opacity.combined(with: .scale(scale: 0.97)))
            }
        }
        .animation(reducedMotion ? nil : .smooth(duration: 0.3), value: transfers.connections.map(\.name))
    }

    private var history: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Download history").font(.title2.bold())
            if transfers.history.isEmpty {
                ContentUnavailableView("No downloads yet", systemImage: "arrow.down.circle")
            } else {
                ScrollView {
                    LazyVStack(spacing: 9) {
                        ForEach(transfers.history) { entry in
                            HStack(spacing: 14) {
                                Image(systemName: "doc").foregroundStyle(Palette.amber)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(entry.file.lastPathComponent).lineLimit(1)
                                    Text(entry.date.formatted(date: .abbreviated, time: .shortened))
                                        .foregroundStyle(.secondary).font(.caption)
                                }
                                Spacer()
                                Button("Show in Finder") {
                                    NSWorkspace.shared.activateFileViewerSelecting([entry.file])
                                }
                                .modifier(GlassControl())
                            }
                            .padding(12)
                            .modifier(GlassSurface())
                        }
                    }
                }
            }
        }
    }

    private var footer: some View {
        HStack {
            Circle().fill(transfers.connections.isEmpty ? .gray : Palette.aqua).frame(width: 7, height: 7)
            Text(transfers.connections.isEmpty ? "No connection detected" : "Connected")
            Spacer()
            Text(transfers.phase.rawValue)
        }
        .font(.caption).foregroundStyle(.secondary)
        .padding(.horizontal, 20).padding(.vertical, 10)
        .background(.black.opacity(0.25))
    }

    private func formatBytes(_ bytes: Int64) -> String {
        bytes > 0 ? ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) : "—"
    }
}

private struct SpeedGauge: View {
    var rate: Double
    var samples: [Double]
    var active: Bool
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    var body: some View {
        ZStack {
            Circle().fill(Palette.base.opacity(0.7)).padding(35)
            Canvas { context, size in
                let center = CGPoint(x: size.width / 2, y: size.height / 2)
                let radius = min(size.width, size.height) / 2
                for tick in 0..<60 {
                    let angle = CGFloat(tick) * .pi / 30
                    let outer = radius - 3
                    let inner = outer - (tick.isMultiple(of: 5) ? 9 : 4)
                    var line = Path()
                    line.move(to: CGPoint(x: center.x + cos(angle) * inner, y: center.y + sin(angle) * inner))
                    line.addLine(to: CGPoint(x: center.x + cos(angle) * outer, y: center.y + sin(angle) * outer))
                    context.stroke(line, with: .color(Palette.amber.opacity(tick.isMultiple(of: 5) ? 0.52 : 0.23)))
                }
            }
            Circle().strokeBorder(Palette.amber.opacity(0.24), lineWidth: 10).padding(20)
            Circle().strokeBorder(Palette.violet.opacity(0.42), lineWidth: 8).padding(37)
            if active && !reducedMotion {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { timeline in
                    let angle = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 4) * 90
                    Circle().trim(from: 0, to: 0.14)
                        .stroke(AngularGradient(colors: [.clear, Palette.amber], center: .center,
                                                startAngle: .zero, endAngle: .degrees(51)),
                                style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(angle))
                        .padding(16)
                }
                .accessibilityHidden(true)
            }
            Circle()
                .trim(from: 0, to: CGFloat(min(1, max(0.006, log1p(rate) / log1p(1000)))))
                .stroke(AngularGradient(colors: [Palette.amber, .orange, Palette.aqua], center: .center),
                        style: StrokeStyle(lineWidth: 10, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .padding(25)
                .shadow(color: Palette.amber.opacity(active ? 0.65 : 0.25), radius: 9)
                .animation(reducedMotion ? nil : .spring(response: 0.52, dampingFraction: 0.78), value: rate)
            VStack(spacing: 4) {
                Text("TOTAL NETWORK RECEIVE").font(.system(size: 10, weight: .medium)).foregroundStyle(.secondary)
                Text(rate.formatted(.number.precision(.fractionLength(1))))
                    .font(.system(size: 46, weight: .semibold, design: .rounded).monospacedDigit())
                    .contentTransition(.numericText())
                    .animation(reducedMotion ? nil : .easeOut(duration: 0.22), value: rate)
                Text("Mbps").font(.subheadline).foregroundStyle(Palette.aqua)
                Sparkline(samples: samples)
                    .stroke(Palette.amber, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
                    .frame(width: 92, height: 21)
                    .padding(.top, 6)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Total network receive")
        .accessibilityValue("\(rate.formatted(.number.precision(.fractionLength(1)))) megabits per second")
    }
}

private struct Sparkline: Shape {
    var samples: [Double]
    func path(in rect: CGRect) -> Path {
        let peak = max(1, samples.max() ?? 1)
        return Path { path in
            for (index, value) in samples.enumerated() {
                let x = rect.width * CGFloat(index) / CGFloat(max(1, samples.count - 1))
                let y = rect.height * (1 - CGFloat(value / peak))
                if index == 0 { path.move(to: CGPoint(x: x, y: y)) }
                else { path.addLine(to: CGPoint(x: x, y: y)) }
            }
        }
    }
}

private enum Palette {
    static let base = Color(red: 0.032, green: 0.027, blue: 0.058)
    static let amber = Color(red: 1, green: 0.66, blue: 0.17)
    static let violet = Color(red: 0.53, green: 0.38, blue: 0.77)
    static let aqua = Color(red: 0.35, green: 0.94, blue: 0.87)
}

@ViewBuilder
private func glassGroup<Content: View>(@ViewBuilder content: () -> Content) -> some View {
    if #available(macOS 26, *) { GlassEffectContainer(spacing: 10, content: content) }
    else { content() }
}

private struct GlassSurface: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 26, *) {
            content.glassEffect(.regular, in: .rect(cornerRadius: 16))
        } else {
            content.background(.ultraThinMaterial, in: .rect(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.white.opacity(0.13)))
        }
    }
}

private struct GlassControl: ViewModifier {
    var prominent = false
    func body(content: Content) -> some View {
        if #available(macOS 26, *) {
            if prominent {
                content.buttonStyle(.glassProminent).tint(Palette.amber)
            } else {
                content.buttonStyle(.glass)
            }
        } else {
            if prominent {
                content.buttonStyle(.borderedProminent).tint(Palette.amber)
            } else {
                content.buttonStyle(.bordered)
            }
        }
    }
}
