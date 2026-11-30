// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "DonutBoost",
    platforms: [.macOS(.v26)],
    targets: [.executableTarget(name: "DonutBoost")],
    swiftLanguageModes: [.v5]
)
