import CinemaCore
import LumaVaultSDK
import SwiftUI

// The notices and the next episode card shown over the picture. Each platform's player places
// them itself.

struct RefreshingStreamNotice: View {
    var body: some View {
        ProgressView("Refreshing stream...")
            .padding(16)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .allowsHitTesting(false)
    }
}

// Shows for a few seconds after the player moved to a better copy of the title.
struct QualityUpgradedNotice: View {
    let session: CinemaPlayerSessionModel

    var body: some View {
        if let upgradedAt = session.qualityUpgradedAt {
            Label("Quality upgraded", systemImage: "sparkles")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(CinemaTheme.foreground)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(.ultraThinMaterial, in: Capsule())
                .allowsHitTesting(false)
                .transition(.opacity)
                .task(id: upgradedAt) {
                    try? await Task.sleep(for: .seconds(CinemaPlayerSessionModel.qualityNoticeSeconds))
                    guard !Task.isCancelled else { return }
                    withAnimation { session.dismissQualityNotice() }
                }
        }
    }
}

// The next episode countdown card, while the session offers one.
struct NextEpisodeNotice: View {
    let session: CinemaPlayerSessionModel

    var body: some View {
        if let prompt = session.nextEpisodePrompt {
            NextEpisodeOverlayCard(
                episode: prompt.episode,
                secondsRemaining: prompt.secondsRemaining,
                onPlayNow: {
                    Task { await session.playNextEpisode() }
                },
                onDismiss: {
                    session.dismissNextEpisodePrompt()
                }
            )
            #if os(iOS)
            // Said once, when the card comes up, so VoiceOver users know the countdown began.
            .onAppear {
                AccessibilityNotification.Announcement(
                    "Next episode in \(prompt.secondsRemaining) seconds"
                ).post()
            }
            #endif
        }
    }
}

private struct NextEpisodeOverlayCard: View {
    let episode: Lumavault_Cinema_V1_Episode
    let secondsRemaining: Int
    let onPlayNow: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Next Episode in \(secondsRemaining)s")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(CinemaTheme.accent)
                Spacer()
                #if !os(tvOS)
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(CinemaTheme.mutedForeground)
                        .frame(width: 24, height: 24)
                }
                .accessibilityLabel("Dismiss next episode")
                #endif
            }

            HStack(spacing: 12) {
                SignedArtView(
                    urlString: episode.stillURL,
                    title: CinemaFormatting.episodeCode(
                        season: episode.seasonNumber,
                        episode: episode.episodeNumber
                    ),
                    aspectRatio: 16 / 9
                )
                .frame(width: 96, height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                VStack(alignment: .leading, spacing: 3) {
                    Text(CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(CinemaTheme.mutedForeground)
                    Text(episode.title.isEmpty ? "Episode \(episode.episodeNumber)" : episode.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CinemaTheme.foreground)
                        .lineLimit(2)
                }
            }

            #if os(tvOS)
            HStack(spacing: 16) {
                Button(action: onPlayNow) {
                    Label("Play Next", systemImage: "play.fill")
                }
                .cinemaPrimaryButton()

                Button("Dismiss", action: onDismiss)
                    .cinemaSecondaryButton()
            }
            #else
            Button(action: onPlayNow) {
                Label("Play Next", systemImage: "play.fill")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(CinemaPrimaryButtonStyle())
            #endif
        }
        #if os(tvOS)
        .padding(24)
        .frame(maxWidth: 460)
        #else
        .padding(14)
        .frame(maxWidth: 310)
        #endif
        .background(CinemaTheme.card.opacity(0.95), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(CinemaTheme.border, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.45), radius: 16, y: 6)
    }
}
