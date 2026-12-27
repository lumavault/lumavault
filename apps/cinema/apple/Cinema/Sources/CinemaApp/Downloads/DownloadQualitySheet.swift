#if os(iOS)
import CinemaCore
import SwiftUI

extension View {
    // Asks which quality to download while there is a question. title names the movie or episode.
    func downloadQualitySheet(
        _ question: DownloadQuestion?,
        title: String,
        onChoose: @escaping (DownloadQuestion, QualityCap) -> Void,
        onClose: @escaping (DownloadQuestion) -> Void
    ) -> some View {
        sheet(item: Binding(
            get: { question },
            set: { if $0 == nil, let question { onClose(question) } }
        )) { question in
            DownloadQualitySheet(
                title: title,
                choices: question.choices,
                onChoose: { onChoose(question, $0) },
                onClose: { onClose(question) }
            )
        }
    }
}

private struct DownloadQualitySheet: View {
    let title: String
    let choices: [DownloadChoice]
    let onChoose: (QualityCap) -> Void
    let onClose: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Download quality")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(CinemaTheme.foreground)
                        Text(title)
                            .font(.subheadline)
                            .foregroundStyle(CinemaTheme.mutedForeground)
                    }
                    Spacer(minLength: 12)
                    Button(action: onClose) {
                        Image(systemName: "xmark")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(CinemaTheme.foreground)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close")
                }

                VStack(spacing: 0) {
                    ForEach(choices) { choice in
                        if choice.id != choices.first?.id {
                            Rectangle()
                                .fill(CinemaTheme.border)
                                .frame(height: 1)
                        }
                        Button {
                            onChoose(choice.quality)
                        } label: {
                            row(choice)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(20)
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
        .presentationBackground(CinemaTheme.card)
    }

    private func row(_ choice: DownloadChoice) -> some View {
        HStack(spacing: 8) {
            Text(choice.quality.label)
                .font(.headline)
                .foregroundStyle(CinemaTheme.foreground)
            if choice.showsHDR {
                Text("HDR")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(CinemaTheme.accent)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .overlay(
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .stroke(CinemaTheme.accent, lineWidth: 1)
                    )
            }
            Spacer(minLength: 12)
            Text(DownloadRowText.bytes(choice.sizeBytes))
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(CinemaTheme.mutedForeground)
        }
        .frame(minHeight: 52)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
#endif
