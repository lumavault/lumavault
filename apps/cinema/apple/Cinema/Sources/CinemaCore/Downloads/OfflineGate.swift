// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import LumaVaultApple

// Decides when the app shows the offline Downloads view in place of the connection error or
// update screen. The saved sign-in holds no user ID, so the downloads are found by their folder.
@MainActor
public final class OfflineGate {
    // How long the launch viewer check waits when the device holds downloads.
    public static let viewerTimeout: Duration = .seconds(3)

    private let downloadsFolder: URL
    private let homeDirectory: URL
    private var hasDecided = false
    private var offlineUserID: String?

    public init(homeDirectory: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)) {
        self.homeDirectory = homeDirectory
        self.downloadsFolder = homeDirectory.appending(
            path: DownloadIndexStore.downloadsFolderPath,
            directoryHint: .isDirectory
        )
    }

    // The user ID whose downloads to show for this state, or nil to follow the state as usual.
    // The answer is kept until the state leaves the connection error or the update screen, so
    // deleting the last download there keeps the offline view.
    public func offlineUserID(for state: AuthState, isUpdateShown: Bool = false) -> String? {
        let viewerID: String?
        switch state {
        case .connectionError:
            viewerID = nil
        case .signedIn(_, let viewer) where isUpdateShown && CinemaAccess.canWatch(viewer):
            viewerID = viewer.user.id
        default:
            hasDecided = false
            offlineUserID = nil
            return nil
        }
        if !hasDecided {
            hasDecided = true
            offlineUserID = downloadsOwner()
        }
        // A known viewer never sees someone else's downloads.
        guard viewerID == nil || viewerID == offlineUserID else {
            return nil
        }
        return offlineUserID
    }

    // Short only when an offline view could open, so a launch without downloads waits as today.
    public func launchViewerTimeout() -> Duration? {
        downloadsOwner() == nil ? nil : Self.viewerTimeout
    }

    // The one person whose folder holds downloads. Nil when none does, or when more than one
    // does, so the offline view never shows someone else's downloads. An index that can't be
    // read counts as holding downloads.
    public func downloadsOwner() -> String? {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: downloadsFolder.path)) ?? []
        let owners = names.filter { name in
            guard let store = DownloadIndexStore(userID: name, homeDirectory: homeDirectory) else {
                return false
            }
            guard let entries = try? store.load() else {
                return true
            }
            return !entries.isEmpty
        }
        return owners.count == 1 ? owners[0] : nil
    }
}
#endif
