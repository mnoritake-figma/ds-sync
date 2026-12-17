// swift-tools-version: 5.9
// Fixture for lib/code/swift-source.mjs (test/swift-code.mjs). Not built: ds-sync reads the source.
import PackageDescription

let package = Package(
    name: "SampleDS",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "SampleDS", targets: ["SampleDS"])],
    targets: [.target(name: "SampleDS"), .target(name: "SampleKit")]
)
