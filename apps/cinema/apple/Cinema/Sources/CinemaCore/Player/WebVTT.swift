import Foundation

public struct SubtitleCue: Equatable, Sendable {
    public let start: TimeInterval
    public let end: TimeInterval
    public let text: String

    public init(start: TimeInterval, end: TimeInterval, text: String) {
        self.start = start
        self.end = end
        self.text = text
    }
}

public enum WebVTT {
    // The ampersand comes last, so an escaped entity such as &amp;lt; is not decoded twice.
    private static let entities = [
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&nbsp;", " "),
        ("&lrm;", ""),
        ("&rlm;", ""),
        ("&amp;", "&"),
    ]

    // Reads the cues of a WebVTT file as plain text. Styling tags, cue settings and regions are
    // dropped, and a cue the parser cannot read is skipped rather than failing the whole file.
    public static func parse(_ source: String) -> [SubtitleCue] {
        // A line holding only spaces or tabs ends a cue just as an empty one does.
        let blocks = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .split { $0.allSatisfy(\.isWhitespace) }
        var cues: [SubtitleCue] = []
        for block in blocks {
            let lines = block.map(String.init)
            guard let timingIndex = lines.firstIndex(where: { $0.contains("-->") }),
                  let (start, end) = parseTiming(lines[timingIndex]) else {
                continue
            }
            let text = plainText(lines[(timingIndex + 1)...].joined(separator: "\n"))
            if !text.isEmpty {
                cues.append(SubtitleCue(start: start, end: end, text: text))
            }
        }
        return cues.sorted { $0.start < $1.start }
    }

    // The text of every cue showing at one moment, earliest first.
    public static func text(at time: TimeInterval, in cues: [SubtitleCue]) -> String {
        cues.lazy
            .filter { $0.start <= time && time < $0.end }
            .map(\.text)
            .joined(separator: "\n")
    }

    private static func parseTiming(_ line: String) -> (TimeInterval, TimeInterval)? {
        let sides = line.components(separatedBy: "-->")
        guard sides.count == 2,
              let start = parseTimestamp(sides[0]),
              let endToken = sides[1].split(whereSeparator: \.isWhitespace).first,
              let end = parseTimestamp(String(endToken)),
              end > start else {
            return nil
        }
        return (start, end)
    }

    // Hours are optional, and a comma is accepted as the decimal mark because converted SRT
    // files often keep it.
    private static func parseTimestamp(_ raw: String) -> TimeInterval? {
        let parts = raw
            .trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: ",", with: ".")
            .split(separator: ":")
        guard parts.count == 2 || parts.count == 3 else { return nil }
        var total: TimeInterval = 0
        for part in parts {
            guard let value = TimeInterval(part), value.isFinite, value >= 0 else { return nil }
            total = total * 60 + value
        }
        return total
    }

    private static func plainText(_ raw: String) -> String {
        var text = raw.replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
        for (entity, replacement) in entities {
            text = text.replacingOccurrences(of: entity, with: replacement)
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
