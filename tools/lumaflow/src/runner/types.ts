import type { BrowserContext, BrowserContextOptions, Page } from 'playwright'

import type { ForkManager, ForkManagerOptions } from '../fork/manager'
import type {
  LoadedCheckpoint,
  PruneResult,
  RunningBranch,
  StackDefinition,
  VirtualAuthenticatorHandle,
} from '../fork/types'

export type StepStatus = 'passed' | 'failed' | 'skipped'
export type NodeStatus = 'passed' | 'failed' | 'skipped'
export type RunStatus = 'passed' | 'failed'

export interface CaptureArtifacts {
  readonly label: string
  readonly slug: string
  readonly capturedAt: string
  readonly url: string
  readonly viewportScreenshot: string
  readonly fullPageScreenshot: string
  readonly a11ySnapshot: string
}

export interface StepContext<THandles = Record<string, unknown>> {
  readonly page: Page
  readonly context: BrowserContext
  readonly branch: RunningBranch<THandles>
  capture(label: string): Promise<CaptureArtifacts>
  ensureVirtualAuthenticator(): Promise<VirtualAuthenticatorHandle>
}

export interface FlowStep<THandles = Record<string, unknown>> {
  readonly name: string
  run(ctx: StepContext<THandles>): Promise<void> | void
}

export interface FlowNode<THandles = Record<string, unknown>> {
  readonly id: string
  readonly parent?: string
  readonly title?: string
  readonly steps: readonly FlowStep<THandles>[]
}

export interface FlowTree<THandles = Record<string, unknown>> {
  readonly stack?: StackDefinition<THandles>
  readonly flows: readonly FlowNode<THandles>[]
}

export interface FlowGraph<THandles = Record<string, unknown>> {
  readonly nodesById: ReadonlyMap<string, FlowNode<THandles>>
  readonly childrenById: ReadonlyMap<
    string | null,
    readonly FlowNode<THandles>[]
  >
  readonly roots: readonly FlowNode<THandles>[]
  readonly nodeOrder: readonly string[]
  readonly targetFilter?: readonly string[]
  getDescendants(nodeId: string): string[]
}

export interface StepRunResult {
  readonly name: string
  readonly status: StepStatus
  readonly durationMs: number
  readonly error?: string
}

export interface NodeArtifacts {
  readonly viewportScreenshot?: string
  readonly fullPageScreenshot?: string
  readonly a11ySnapshot?: string
  readonly trace?: string
}

export interface NodeRunResult {
  readonly id: string
  readonly title?: string
  readonly parentId: string | null
  readonly parentCheckpointId: string | null
  readonly checkpointId: string | null
  readonly status: NodeStatus
  readonly startedAt: string | null
  readonly finishedAt: string | null
  readonly durationMs: number
  readonly error?: string
  readonly steps: readonly StepRunResult[]
  readonly captures: readonly CaptureArtifacts[]
  readonly artifacts: NodeArtifacts
}

export interface RunManifest {
  readonly runId: string
  readonly rootCheckpointId: string | null
  readonly startedAt: string
  readonly finishedAt: string
  readonly status: RunStatus
  readonly targetFilter?: readonly string[]
  readonly nodeOrder: readonly string[]
  readonly nodes: Readonly<Record<string, NodeRunResult>>
}

export interface LatestRunPointer {
  readonly runId: string
  readonly status: RunStatus
  readonly finishedAt: string
  readonly manifestPath: string
}

export interface BrowserSessionHandle {
  readonly context: BrowserContext
  readonly page: Page
  readonly initialUrl?: string
  readonly authenticator?: VirtualAuthenticatorHandle
}

export interface RunnerBrowserAdapter {
  createSession(options: {
    readonly checkpoint: LoadedCheckpoint
    readonly origins: Readonly<Record<string, string>>
    readonly contextOptions?: BrowserContextOptions
  }): Promise<BrowserSessionHandle>
  attachVirtualAuthenticator(
    context: BrowserContext,
    page: Page,
  ): Promise<VirtualAuthenticatorHandle>
  close(): Promise<void>
}

export interface RunFlowTreeOptions<THandles = Record<string, unknown>> {
  readonly stateDir?: string
  readonly filter?: string | readonly string[]
  readonly concurrency?: number
  readonly runId?: string
  readonly browserContextOptions?: BrowserContextOptions
  readonly sweepOnStart?: boolean
  readonly installSignalHandlers?: boolean
  readonly dbPrefix?: string
  readonly createForkManager?: (
    options: ForkManagerOptions<THandles>,
  ) => Promise<ForkManager<THandles>>
  readonly createBrowserAdapter?: () => Promise<RunnerBrowserAdapter>
  readonly onNodeComplete?: (result: NodeRunResult) => void
}

export interface RunFlowTreeResult {
  readonly manifest: RunManifest
  readonly runDir: string
  readonly manifestPath: string
  readonly pruneResult?: PruneResult
}
