import CinemaCore
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public struct SignedArtView: View {
    public let urlString: String
    // A sharper copy loaded after urlString and drawn over it, so the first paint never waits for it.
    public let fullURLString: String
    public let title: String
    public let aspectRatio: CGFloat?
    public let decorative: Bool
    public let loader: SignedArtLoader

    @State private var image: Image?
    @State private var loadedCacheKey: String?
    @State private var fullImage: Image?
    @State private var loadedFullCacheKey: String?

    public init(
        urlString: String,
        fullURLString: String = "",
        title: String,
        aspectRatio: CGFloat? = nil,
        decorative: Bool = false,
        loader: SignedArtLoader = .shared
    ) {
        self.urlString = urlString
        self.fullURLString = fullURLString
        self.title = title
        self.aspectRatio = aspectRatio
        self.decorative = decorative
        self.loader = loader
    }

    public var body: some View {
        let cacheKey = SignedArtCacheKey.cacheKey(for: urlString)
        let fullCacheKey = SignedArtCacheKey.cacheKey(for: fullURLString)
        // Keeping the scaled-to-fill image inside an overlay prevents it from expanding
        // surrounding ZStack or ScrollView containers beyond their proposed width.
        fallbackArt
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .modifier(OptionalAspectRatioModifier(ratio: aspectRatio))
            .overlay {
                ZStack {
                    if let image {
                        image
                            .resizable()
                            .scaledToFill()
                            .transition(.opacity.animation(.easeIn(duration: 0.18)))
                    }
                    if image != nil, let fullImage {
                        fullImage
                            .resizable()
                            .scaledToFill()
                            .transition(.opacity.animation(.easeIn(duration: 0.4)))
                    }
                }
            }
            .clipped()
            .accessibilityHidden(decorative)
            .task(id: "\(cacheKey ?? "")|\(fullCacheKey ?? "")") {
                await loadIfNeeded(cacheKey: cacheKey)
                await loadFullIfNeeded(cacheKey: fullCacheKey)
            }
    }

    private var fallbackArt: some View {
        ZStack {
            LinearGradient(
                colors: [
                    CinemaTheme.elevated,
                    CinemaTheme.card,
                    CinemaTheme.background,
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            if !decorative && !title.isEmpty {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(CinemaTheme.mutedForeground)
                    .multilineTextAlignment(.center)
                    .lineLimit(3)
                    .padding(12)
            }
        }
    }

    private func loadIfNeeded(cacheKey: String?) async {
        guard let cacheKey else {
            image = nil
            loadedCacheKey = nil
            return
        }
        if loadedCacheKey == cacheKey, image != nil {
            return
        }

        if let cached = await loader.cachedData(for: urlString),
           let decoded = decodeImage(from: cached) {
            image = decoded
            loadedCacheKey = cacheKey
            return
        }

        if loadedCacheKey != cacheKey {
            image = nil
        }

        if let data = await loader.loadData(for: urlString),
           !Task.isCancelled,
           let decoded = decodeImage(from: data) {
            image = decoded
            loadedCacheKey = cacheKey
        }
    }

    private func loadFullIfNeeded(cacheKey: String?) async {
        guard let cacheKey, image != nil else {
            fullImage = nil
            loadedFullCacheKey = nil
            return
        }
        if loadedFullCacheKey == cacheKey, fullImage != nil {
            return
        }
        if loadedFullCacheKey != cacheKey {
            fullImage = nil
        }
        if let data = await loader.loadData(for: fullURLString),
           !Task.isCancelled,
           let decoded = decodeImage(from: data) {
            fullImage = decoded
            loadedFullCacheKey = cacheKey
        }
    }

    private func decodeImage(from data: Data) -> Image? {
        #if canImport(UIKit)
        guard let uiImage = UIImage(data: data) else { return nil }
        return Image(uiImage: uiImage)
        #elseif canImport(AppKit)
        guard let nsImage = NSImage(data: data) else { return nil }
        return Image(nsImage: nsImage)
        #endif
    }
}

private struct OptionalAspectRatioModifier: ViewModifier {
    let ratio: CGFloat?

    func body(content: Content) -> some View {
        if let ratio {
            content.aspectRatio(ratio, contentMode: .fit)
        } else {
            content
        }
    }
}
