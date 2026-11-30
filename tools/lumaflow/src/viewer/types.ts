import type {
  LiveSessionManager,
  LiveSessionManagerOptions,
  LiveSessionSnapshot,
  ReplayBrowserAdapter,
} from '#/replay/types'
import type { CliIo } from '#/runner/cli'
import type {
  CaptureArtifacts,
  FlowTree,
  NodeArtifacts,
  NodeStatus,
  RunStatus,
  StepRunResult,
} from '#/runner/types'

export type BrowserOpener = (url: string) => Promise<void> | void

export interface ParsedUiArgs {
  readonly entryPath: string
  readonly stateDir?: string
  readonly port?: number
  readonly open: boolean
}

export interface TraceProcessHandle {
  readonly pid?: number
  stop(): Promise<void> | void
  onExit(listener: () => void): () => void
}

export type TraceLauncher = (
  traceFilePath: string,
) => Promise<TraceProcessHandle> | TraceProcessHandle

export interface TraceRegistry {
  launch(traceFilePath: string): Promise<TraceProcessHandle>
  closeAll(): Promise<void>
  size(): number
}

export interface ViewerRunSummary {
  readonly runId: string
  readonly status: RunStatus
  readonly startedAt: string
  readonly finishedAt: string
  readonly nodeCount: number
  readonly passedCount: number
  readonly failedCount: number
  readonly skippedCount: number
  readonly isLatest: boolean
}

export interface ViewerNodeCapabilities {
  readonly canOpenLive: boolean
  readonly openLiveDisabledReason?: string
  readonly canReplayFromParent: boolean
  readonly replayFromParentDisabledReason?: string
  readonly canShowTrace: boolean
  readonly showTraceDisabledReason?: string
}

export interface ViewerTreeNode {
  readonly id: string
  readonly title?: string
  readonly parentId: string | null
  readonly parentCheckpointId: string | null
  readonly effectiveParentCheckpointId: string | null
  readonly checkpointId: string | null
  readonly status: NodeStatus
  readonly startedAt: string | null
  readonly finishedAt: string | null
  readonly durationMs: number
  readonly error?: string
  readonly steps: readonly StepRunResult[]
  readonly captures: readonly CaptureArtifacts[]
  readonly artifacts: NodeArtifacts
  readonly depth: number
  readonly children: readonly string[]
  readonly capabilities: ViewerNodeCapabilities
}

export interface ViewerRunSummaryCounts {
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly durationMs: number
}

export interface ViewerRunPayload {
  readonly runId: string
  readonly status: RunStatus
  readonly startedAt: string
  readonly finishedAt: string
  readonly rootCheckpointId: string | null
  readonly targetFilter?: readonly string[]
  readonly hasStack: boolean
  readonly nodeOrder: readonly string[]
  readonly rootIds: readonly string[]
  readonly nodes: Readonly<Record<string, ViewerTreeNode>>
  readonly summary: ViewerRunSummaryCounts
}

export interface ViewerServerOptions<THandles = Record<string, unknown>> {
  readonly tree: FlowTree<THandles>
  readonly stateDir?: string
  readonly host?: string
  readonly port?: number
  readonly publicDir?: string
  readonly sseKeepaliveMs?: number
  readonly browserAdapter?: ReplayBrowserAdapter
  readonly traceLauncher?: TraceLauncher
  readonly createLiveSessionManager?: (
    options: LiveSessionManagerOptions<THandles>,
  ) => Promise<LiveSessionManager<THandles>>
}

export interface ViewerServer {
  readonly host: string
  readonly port: number
  readonly url: string
  readonly stateDir: string
  listSessions(): LiveSessionSnapshot[]
  close(): Promise<void>
}

export interface UiCliOptions {
  readonly loadFlowTree?: (
    entryPath: string,
    cwd?: string,
  ) => Promise<FlowTree>
  readonly startViewerServer?: (
    options: ViewerServerOptions,
  ) => Promise<ViewerServer>
  readonly openBrowser?: BrowserOpener
  readonly waitForShutdown?: () => Promise<void>
  readonly installSignalHandlers?: boolean
  readonly port?: number
  readonly stateDir?: string
  readonly open?: boolean
}

export interface UiCommandDeps {
  readonly io: CliIo
  readonly cwd?: string
  readonly options?: UiCliOptions
}
