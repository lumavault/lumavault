// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation

// How the engine follows its sessions' events: locations, progress, finishes and failures,
// and the backoff after a passing failure.
extension DownloadEngine {
    func handle(_ event: DownloadTaskEvent) {
        let ref = TaskRef(network: event.network, taskID: event.taskID)
        let id = event.entryID
        if let cancelled = cancelling[ref] {
            // A cancelled task can still name its partial asset, which the resume needs.
            if case .location(let url) = event.kind, cancelled.keepsLocation {
                saveLocation(url, for: cancelled.entryID)
            }
            if case .finished = event.kind {
                cancelling[ref] = nil
                if !isCancelling(cancelled.entryID), runAfterCancel.remove(cancelled.entryID) != nil {
                    spawnRun(cancelled.entryID)
                }
            }
            return
        }
        guard index(of: id) != nil else {
            if case .finished = event.kind { return }
            cancel(ref, entryID: id)
            return
        }
        if tasks[id] != ref {
            guard canAdopt(id) else {
                if case .finished = event.kind { return }
                cancel(ref, entryID: id)
                return
            }
            adopt(ref, entryID: id, isNew: false)
        }

        switch event.kind {
        case .location(let url):
            saveLocation(url, for: id)
        case .progress(let fraction, let bytesReceived):
            updateProgress(id, fraction: fraction, bytesReceived: bytesReceived)
        case .finished(nil):
            tasks[id] = nil
            finish(id)
        case .finished(let failure?):
            tasks[id] = nil
            fail(id, failure)
        }
    }

    // A location the app can't place clears the saved one, so finish and the sweep know the
    // video is unaccounted for.
    private func saveLocation(_ url: URL, for id: String) {
        let path = store?.relativeAssetPath(for: url) ?? ""
        guard let index = index(of: id), entries[index].assetPath != path else { return }
        entries[index].assetPath = path
        save()
    }

    private func updateProgress(_ id: String, fraction: Double, bytesReceived: Int64) {
        guard let index = index(of: id) else { return }
        let base = bytesBeforeTask[id] ?? max(entries[index].bytesDownloaded - bytesReceived, 0)
        bytesBeforeTask[id] = base
        entries[index].progress = min(max(fraction, 0), 1)
        entries[index].bytesDownloaded = base + bytesReceived
        failureCounts[id] = nil
        notFoundCounts[id] = nil
        if entries[index].state == .waiting {
            entries[index].state = .downloading
            save()
        } else if now().timeIntervalSince(lastProgressSave) >= Self.progressSaveInterval {
            save()
        }
    }

    private func finish(_ id: String) {
        guard let index = index(of: id) else { return }
        guard let assetURL = store?.assetURL(for: entries[index]) else {
            stop(id, reason: .notSaved)
            return
        }
        entries[index].state = .downloaded
        entries[index].stopReason = nil
        entries[index].progress = 1
        save()
        keepAsset(assetURL)
    }

    func fail(_ id: String, _ failure: DownloadFailure) {
        guard let index = index(of: id), entries[index].isActive else { return }
        if let expiresAt = entries[index].expiresAt, now() >= expiresAt {
            stop(id, reason: .expired)
            return
        }
        if failure != .notFound {
            notFoundCounts[id] = nil
        }
        switch failure {
        case .diskFull:
            stop(id, reason: .fullDisk)
        case .notFound:
            // One retry at once tells a passing glitch from an object that is really gone.
            let count = (notFoundCounts[id] ?? 0) + 1
            notFoundCounts[id] = count
            markWaiting(index)
            if count == 1 {
                spawnRun(id)
            } else {
                scheduleBackoff(id)
                onMissingObject?(id)
            }
        case .cancelled where failureCounts[id] == nil:
            // Cancelled by the system, as after a force-quit: resume straight away, once.
            failureCounts[id] = 0
            markWaiting(index)
            spawnRun(id)
        case .cancelled, .other:
            markWaiting(index)
            scheduleBackoff(id)
        }
    }

    // The object failed with not-found twice in a row, with nothing else in between.
    func isMissingObject(_ id: String) -> Bool {
        (notFoundCounts[id] ?? 0) >= 2
    }

    func spawnRun(_ id: String) {
        let key = UUID()
        spawnedRuns[key] = Task {
            await run(id)
            spawnedRuns[key] = nil
        }
    }

    // Waits for runs that session events started.
    func settle() async {
        while let run = spawnedRuns.values.first {
            await run.value
        }
    }

    private func markWaiting(_ index: Int) {
        guard entries[index].state != .waiting else { return }
        entries[index].state = .waiting
        save()
    }

    private func scheduleBackoff(_ id: String) {
        let count = (failureCounts[id] ?? 0) + 1
        failureCounts[id] = count
        cancelRetry(id)
        retries[id] = scheduleRetry(Self.retryDelay(afterFailures: count)) { [weak self] in
            guard let self else { return }
            self.retries[id] = nil
            await self.run(id)
        }
    }

    // 30 seconds, doubling after each failure in a row, at most 10 minutes.
    public static func retryDelay(afterFailures count: Int) -> Duration {
        let doublings = min(max(count - 1, 0), 10)
        return min(firstRetryDelay * (1 << doublings), maxRetryDelay)
    }
}
#endif
