import Connect
import Foundation
import LumaVaultSDK

public struct APIClientFactory: Sendable {
    private let sessionConfiguration: URLSessionConfiguration?

    public init(sessionConfiguration: URLSessionConfiguration? = nil) {
        self.sessionConfiguration = sessionConfiguration
    }

    public func makeProtocolClient(
        apiURL: URL,
        tokenBox: BearerTokenBox? = nil,
        onUnauthenticated: (@Sendable (String) -> Void)? = nil
    ) -> ProtocolClientInterface {
        let httpConfig = AppleHTTP.makeCookieFreeConfiguration(
            base: sessionConfiguration ?? .ephemeral
        )
        var interceptors: [InterceptorFactory] = []
        if let tokenBox {
            let handler = onUnauthenticated ?? { _ in }
            interceptors.append(
                InterceptorFactory { _ in
                    BearerAuthInterceptor(tokenBox: tokenBox, onUnauthenticated: handler)
                }
            )
        }

        let rpcURL = ServerAddress.rpcBaseURL(for: apiURL)
        return ProtocolClient(
            httpClient: URLSessionHTTPClient(configuration: httpConfig),
            config: ProtocolClientConfig(
                host: rpcURL.absoluteString,
                networkProtocol: .connect,
                codec: ProtoCodec(),
                interceptors: interceptors
            )
        )
    }

    public func makeIamClient(
        apiURL: URL,
        tokenBox: BearerTokenBox? = nil,
        onUnauthenticated: (@Sendable (String) -> Void)? = nil
    ) -> Lumavault_Iam_V1_IamServiceClientInterface {
        Lumavault_Iam_V1_IamServiceClient(
            client: makeProtocolClient(
                apiURL: apiURL,
                tokenBox: tokenBox,
                onUnauthenticated: onUnauthenticated
            )
        )
    }

    public func makeCinemaClient(
        apiURL: URL,
        tokenBox: BearerTokenBox,
        onUnauthenticated: (@Sendable (String) -> Void)? = nil
    ) -> Lumavault_Cinema_V1_CinemaServiceClientInterface {
        Lumavault_Cinema_V1_CinemaServiceClient(
            client: makeProtocolClient(
                apiURL: apiURL,
                tokenBox: tokenBox,
                onUnauthenticated: onUnauthenticated
            )
        )
    }
}
