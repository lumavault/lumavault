import CinemaCore
import Testing

@Suite
@MainActor
struct UpdateGateTests {
    @Test func aSupportedAppNeverShowsTheUpdateScreen() {
        let gate = UpdateGate()

        #expect(!gate.showsUpdate(needsUpdate: false, isPlaying: false))
        #expect(!gate.showsUpdate(needsUpdate: false, isPlaying: true))
    }

    @Test func theUpdateScreenWaitsForThePlayerToClose() {
        let gate = UpdateGate()

        #expect(!gate.showsUpdate(needsUpdate: true, isPlaying: true))
        #expect(gate.showsUpdate(needsUpdate: true, isPlaying: false))
    }

    @Test func playingADownloadFromTheUpdateScreenKeepsIt() {
        let gate = UpdateGate()

        #expect(gate.showsUpdate(needsUpdate: true, isPlaying: false))
        #expect(gate.showsUpdate(needsUpdate: true, isPlaying: true))
        #expect(gate.isShown)
    }

    @Test func aServerThatSupportsTheAppAgainBringsTheAppBack() {
        let gate = UpdateGate()

        #expect(gate.showsUpdate(needsUpdate: true, isPlaying: false))
        #expect(!gate.showsUpdate(needsUpdate: false, isPlaying: false))
        #expect(!gate.isShown)
    }
}
