// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ArdenKit",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [
        .library(name: "ArdenKit", targets: ["ArdenKit"]),
    ],
    targets: [
        .target(name: "ArdenKit"),
        .testTarget(name: "ArdenKitTests", dependencies: ["ArdenKit"]),
    ]
)
