import Connect
import Foundation
import LumaVaultApple
import Testing

@Suite
struct UserFacingErrorTests {
    @Test func replacesCloudflareHTMLAndScriptBodiesWithFriendlyMessage() {
        let cloudflareHTML = """
        <!DOCTYPE html>
        <html lang="en">
        <head><title>530 | Cloudflare</title><script>window.__cf_chl_opt={};</script></head>
        <body><h1>Argo Tunnel error</h1></body>
        </html>
        """
        let error = ConnectError(code: .unknown, message: cloudflareHTML)
        let text = UserFacingError.message(for: error, fallback: "Fallback")
        #expect(text == "Could not reach the server. Make sure it is running and check the server address.")
        #expect(!text.contains("<script"))
        #expect(!text.contains("<!DOCTYPE"))
    }

    @Test func replacesCloudflare1033AndRawHTTPErrorsWithFriendlyMessage() {
        let tunnelError = ConnectError(code: .unavailable, message: "error code: 1033")
        #expect(
            UserFacingError.message(for: tunnelError, fallback: "Fallback")
                == "Could not reach the server. Make sure it is running and check the server address."
        )

        let badContentType = ConnectError(
            code: .unknown,
            message: "HTTP 502: invalid content-type text/html"
        )
        #expect(
            UserFacingError.message(for: badContentType, fallback: "Fallback")
                == "Could not reach the server. Make sure it is running and check the server address."
        )

        let wrongHost = ConnectError(code: .unimplemented, message: "HTTP 404 Not Found")
        #expect(
            UserFacingError.message(for: wrongHost, fallback: "Fallback")
                == "Could not find LumaVault at that address. Check the link and make sure the server is up to date."
        )
    }

    @Test func mapsURLErrorsToActionableGuidance() {
        let offline = ConnectError(
            code: .unavailable,
            message: nil,
            exception: URLError(.notConnectedToInternet)
        )
        #expect(UserFacingError.message(for: offline, fallback: "Fallback").contains("offline"))

        let missingHost = ConnectError(
            code: .unavailable,
            message: nil,
            exception: URLError(.cannotFindHost)
        )
        #expect(UserFacingError.message(for: missingHost, fallback: "Fallback").contains("Check the address"))

        let timedOut = ConnectError(
            code: .unavailable,
            message: nil,
            exception: URLError(.timedOut)
        )
        #expect(UserFacingError.message(for: timedOut, fallback: "Fallback").contains("Make sure it is running"))
    }

    @Test func preservesShortCleanAPIErrors() {
        let apiError = ConnectError(code: .unavailable, message: "server offline")
        #expect(UserFacingError.message(for: apiError, fallback: "Fallback") == "server offline")

        let pairingExpired = ConnectError(code: .failedPrecondition, message: "pairing code expired")
        #expect(UserFacingError.message(for: pairingExpired, fallback: "Fallback") == "pairing code expired")
    }
}
