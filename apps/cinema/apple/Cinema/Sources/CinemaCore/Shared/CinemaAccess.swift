import Foundation
import LumaVaultApple
import LumaVaultSDK

public enum CinemaAccess {
    // Mirrors the API Cinema guard: households with Cinema turned on, plus any Super-Admin.
    public static func canWatch(_ viewer: ViewerInfo) -> Bool {
        viewer.hasAccess(to: .cinema, allowSuperAdminWithoutHousehold: true)
    }
}
