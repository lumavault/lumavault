import Foundation
import LumaVaultApple
import Testing

@Suite
struct ServerAddressTests {
    @Test(arguments: [
        ("example.com", "https://api.example.com"),
        ("  Example.COM/ ", "https://api.example.com"),
        ("api.example.com", "https://api.example.com"),
        ("API.Example.com/api/rpc/", "https://api.example.com"),
        ("https://api.example.com/api/rpc", "https://api.example.com"),
        ("https://custom.home.org:8443/v1/", "https://custom.home.org:8443/v1"),
        ("localhost:4000", "http://localhost:4000"),
        ("localhost", "http://localhost"),
        ("macmini.local:4000/api/rpc", "http://macmini.local:4000"),
        ("192.168.1.50:4000", "http://192.168.1.50:4000"),
        ("192.168.1.50", "http://192.168.1.50"),
        ("http://192.168.1.50:4000/api/rpc/", "http://192.168.1.50:4000"),
        ("[::1]:4000", "http://[::1]:4000"),
    ])
    func normalizesValidServerAddresses(input: String, expected: String) throws {
        let url = try ServerAddress.normalizeAPIURL(input)
        #expect(url.absoluteString == expected)
    }

    @Test func rejectsEmptyAndUnsafeAddresses() {
        #expect(throws: ServerAddressError.empty) {
            try ServerAddress.normalizeAPIURL("   ")
        }
        #expect(throws: ServerAddressError.unsupportedScheme) {
            try ServerAddress.normalizeAPIURL("ftp://example.com")
        }
        #expect(throws: ServerAddressError.invalidAddress) {
            try ServerAddress.normalizeAPIURL("https://user:pass@example.com")
        }
    }

    @Test func validatesDiscoveredPortalURL() throws {
        #expect(
            try ServerAddress.validatePortalURL("https://portal.example.com/").absoluteString
                == "https://portal.example.com"
        )
        #expect(
            try ServerAddress.validatePortalURL("http://localhost:3000/").absoluteString
                == "http://localhost:3000"
        )
        #expect(throws: ServerAddressError.invalidPortalURL) {
            try ServerAddress.validatePortalURL("javascript:alert(1)")
        }
        #expect(throws: ServerAddressError.invalidPortalURL) {
            try ServerAddress.validatePortalURL("")
        }
    }

    @Test func buildsRPCAndPortalPairingURLs() throws {
        let apiURL = try ServerAddress.normalizeAPIURL("example.com")
        let portalURL = try ServerAddress.validatePortalURL("https://portal.example.com/")
        #expect(ServerAddress.rpcBaseURL(for: apiURL).absoluteString == "https://api.example.com/api/rpc")
        #expect(ServerAddress.signOutURL(for: apiURL).absoluteString == "https://api.example.com/api/auth/sign-out")

        let pairURL = try #require(
            ServerAddress.portalPairingURL(portalURL: portalURL, code: "AB23CD", appSlug: "cinema")
        )
        #expect(pairURL.absoluteString == "https://portal.example.com/pair?code=AB23CD&app=cinema")

        let tvPairURL = try #require(
            ServerAddress.portalPairingURL(portalURL: portalURL, code: "AB23CD")
        )
        #expect(tvPairURL.absoluteString == "https://portal.example.com/pair?code=AB23CD")
    }
}
