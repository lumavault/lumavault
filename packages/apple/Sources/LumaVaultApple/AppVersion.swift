// A dotted release version such as 0.1.0, compared number by number so 0.10.0 is newer than 0.9.0.
struct AppVersion: Comparable {
    private let parts: [Int]

    // Nil for anything that is not exactly three numbers.
    init?(_ text: String) {
        let fields = text.split(separator: ".", omittingEmptySubsequences: false)
        parts = fields.compactMap { Int($0) }
        guard fields.count == 3, parts.count == 3 else { return nil }
    }

    static func < (lhs: AppVersion, rhs: AppVersion) -> Bool {
        lhs.parts.lexicographicallyPrecedes(rhs.parts)
    }
}
