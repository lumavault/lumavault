// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "LumaVaultApple",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
        .tvOS(.v17),
    ],
    products: [
        .library(
            name: "LumaVaultApple",
            targets: ["LumaVaultApple"]
        ),
    ],
    dependencies: [
        .package(name: "LumaVaultSDK", path: "../.."),
        .package(url: "https://github.com/apple/swift-protobuf.git", from: "1.28.0"),
        .package(url: "https://github.com/connectrpc/connect-swift.git", from: "1.0.0"),
    ],
    targets: [
        .target(
            name: "LumaVaultApple",
            dependencies: [
                .product(name: "LumaVaultSDK", package: "LumaVaultSDK"),
                .product(name: "SwiftProtobuf", package: "swift-protobuf"),
                .product(name: "Connect", package: "connect-swift"),
            ],
            path: "Sources/LumaVaultApple"
        ),
        .testTarget(
            name: "LumaVaultAppleTests",
            dependencies: [
                "LumaVaultApple",
                .product(name: "LumaVaultSDK", package: "LumaVaultSDK"),
                .product(name: "SwiftProtobuf", package: "swift-protobuf"),
                .product(name: "Connect", package: "connect-swift"),
            ],
            path: "Tests/LumaVaultAppleTests"
        ),
    ]
)
