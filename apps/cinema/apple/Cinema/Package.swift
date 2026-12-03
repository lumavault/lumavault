// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "LumaVaultCinema",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
        .tvOS(.v17),
    ],
    products: [
        .library(
            name: "CinemaCore",
            targets: ["CinemaCore"]
        ),
        .library(
            name: "CinemaApp",
            targets: ["CinemaApp"]
        ),
    ],
    dependencies: [
        .package(name: "LumaVaultSDK", path: "../../../.."),
        .package(name: "LumaVaultApple", path: "../../../../packages/apple"),
        .package(url: "https://github.com/apple/swift-protobuf.git", from: "1.28.0"),
        .package(url: "https://github.com/connectrpc/connect-swift.git", from: "1.0.0"),
    ],
    targets: [
        .target(
            name: "CinemaCore",
            dependencies: [
                .product(name: "LumaVaultSDK", package: "LumaVaultSDK"),
                .product(name: "LumaVaultApple", package: "LumaVaultApple"),
                .product(name: "SwiftProtobuf", package: "swift-protobuf"),
                .product(name: "Connect", package: "connect-swift"),
            ],
            path: "Sources/CinemaCore"
        ),
        .target(
            name: "CinemaApp",
            dependencies: [
                "CinemaCore",
                .product(name: "LumaVaultSDK", package: "LumaVaultSDK"),
                .product(name: "LumaVaultApple", package: "LumaVaultApple"),
                .product(name: "SwiftProtobuf", package: "swift-protobuf"),
                .product(name: "Connect", package: "connect-swift"),
            ],
            path: "Sources/CinemaApp"
        ),
        .testTarget(
            name: "CinemaCoreTests",
            dependencies: [
                "CinemaCore",
                .product(name: "LumaVaultSDK", package: "LumaVaultSDK"),
                .product(name: "LumaVaultApple", package: "LumaVaultApple"),
                .product(name: "SwiftProtobuf", package: "swift-protobuf"),
                .product(name: "Connect", package: "connect-swift"),
            ],
            path: "Tests/CinemaCoreTests"
        ),
    ]
)
