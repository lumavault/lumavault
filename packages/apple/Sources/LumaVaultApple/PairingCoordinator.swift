import Connect
import Foundation
import LumaVaultSDK

public enum PairingPollOutcome: Equatable, Sendable {
    case approved(StoredSession)
    case pending
    case expired
    case noPendingPairing
}

// Serializes PollPairing calls so deep-link callbacks, foreground resume, and periodic polls
// never race and burn the single-use session token returned by IamService.PollPairing.
public actor PairingCoordinator {
    private let store: any SessionStore
    private let clientFactory: APIClientFactory
    private let clock: @Sendable () -> Date
    private var inFlightPoll: Task<PairingPollOutcome, Error>?

    public init(
        store: any SessionStore,
        clientFactory: APIClientFactory,
        clock: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.store = store
        self.clientFactory = clientFactory
        self.clock = clock
    }

    public func startPairing(
        apiURL: URL,
        portalURL: URL,
        deviceName: String
    ) async throws -> PendingPairing {
        let iam = clientFactory.makeIamClient(apiURL: apiURL)
        var request = Lumavault_Iam_V1_StartPairingRequest()
        request.deviceName = deviceName

        let response = try await iam.startPairing(request: request, headers: [:]).result.get()
        let expiresAt: Date
        if response.hasExpiresAt {
            expiresAt = response.expiresAt.date
        } else {
            expiresAt = clock().addingTimeInterval(600)
        }
        let pollInterval = max(TimeInterval(response.pollIntervalSeconds), 1)
        let pending = PendingPairing(
            pairingID: response.pairingID,
            deviceSecret: response.deviceSecret,
            code: response.code,
            apiURL: apiURL,
            portalURL: portalURL,
            expiresAt: expiresAt,
            pollIntervalSeconds: pollInterval
        )
        try store.savePendingPairing(pending)
        return pending
    }

    public func pollOnce() async throws -> PairingPollOutcome {
        if let existing = inFlightPoll {
            return try await existing.value
        }

        let task = Task<PairingPollOutcome, Error> {
            try await self.performPoll()
        }
        inFlightPoll = task
        defer { inFlightPoll = nil }
        return try await task.value
    }

    public func clearPending() {
        try? store.clearPendingPairing()
    }

    private func performPoll() async throws -> PairingPollOutcome {
        guard let pending = try store.loadPendingPairing() else {
            return .noPendingPairing
        }
        if pending.isExpired(now: clock()) {
            try? store.clearPendingPairing()
            return .expired
        }

        let iam = clientFactory.makeIamClient(apiURL: pending.apiURL)
        var request = Lumavault_Iam_V1_PollPairingRequest()
        request.pairingID = pending.pairingID
        request.deviceSecret = pending.deviceSecret

        let response = try await iam.pollPairing(request: request, headers: [:]).result.get()
        switch response.status {
        case .pending:
            return .pending
        case .approved:
            guard !response.sessionToken.isEmpty else {
                try? store.clearPendingPairing()
                return .expired
            }
            let session = StoredSession(
                apiURL: pending.apiURL,
                portalURL: pending.portalURL,
                sessionToken: response.sessionToken
            )
            try store.saveSession(session)
            try? store.clearPendingPairing()
            return .approved(session)
        case .expired, .unspecified, .UNRECOGNIZED:
            try? store.clearPendingPairing()
            return .expired
        }
    }
}
