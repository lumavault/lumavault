import type { ForkManager, ForkManagerOptions } from '#/fork/manager'
import type {
  LoadedCheckpoint,
  RunningBranch,
  StackDefinition,
  VirtualAuthenticatorHandle,
} from '#/fork/types'
import type { CaptureArtifacts, FlowTree, StepRunResult } from '#/runner/types'
import type { BrowserContext, BrowserContextOptions, Page } from 'playwright'

export type ReplayMode = 'jump' | 'step'

export type LiveSessionStatus =
  | 'starting'
  | 'stepping'
  | 'paused'
  | 'handed-over'
  | 'ready'
  | 'stopped'
  | 'error'

export type StepHudPhase = 'stepping' | 'pausing' | 'paused'

export interface LiveSessionSnapshot {
  readonly sessionId: string
  readonly nodeId?: string
  readonly mode: ReplayMode
  readonly status: LiveSessionStatus
  readonly checkpointId: string
  readonly parentCheckpointId?: string
  readonly currentStep: string | null
  readonly nextStep?: string | null
  readonly pausePending?: boolean
  readonly completedSteps: readonly StepRunResult[]
  readonly totalSteps: number
  readonly origins: Readonly<Record<string, string>>
  readonly portalUrl?: string
  readonly currentUrl: string | null
  readonly error?: string
  readonly startedAt: string
  readonly stoppedAt?: string
}

export interface StepHudState {
  readonly active: boolean
  readonly phase?: StepHudPhase
  readonly stepName: string | null
  readonly stepIndex?: number
  readonly totalSteps?: number
  readonly onPause?: () => void
  readonly onNextStep?: () => void
  readonly onPlayRest?: () => void
  readonly onTakeOver?: () => void
}

export interface LiveBrowserHandle {
  readonly context: BrowserContext
  readonly page: Page
  readonly currentUrl: string
  readonly authenticator?: VirtualAuthenticatorHandle
  attachVirtualAuthenticator(
    context: BrowserContext,
    page: Page,
  ): Promise<VirtualAuthenticatorHandle>
  setStepHud(state: StepHudState): Promise<void>
  onUserClose(listener: () => void): () => void
  close(): Promise<void>
}

export interface ReplayBrowserLaunchOptions {
  readonly checkpoint: LoadedCheckpoint
  readonly origins: Readonly<Record<string, string>>
  readonly initialUrl?: string
  readonly slowMoMs?: number
  readonly headless?: boolean
  readonly overlay?: boolean
  readonly contextOptions?: BrowserContextOptions
}

export interface ReplayBrowserAdapter {
  launchSession(options: ReplayBrowserLaunchOptions): Promise<LiveBrowserHandle>
}

export interface OpenLiveSessionOptions<THandles = Record<string, unknown>> {
  readonly stack: StackDefinition<THandles>
  readonly stateDir?: string
  readonly checkpointId?: string
  readonly nodeId?: string
  readonly runId?: string
  readonly slowMoMs?: number
  readonly headless?: boolean
  readonly contextOptions?: BrowserContextOptions
  readonly sweepOnStart?: boolean
  readonly dbPrefix?: string
  readonly forkManager?: ForkManager<THandles>
  readonly createForkManager?: (
    options: ForkManagerOptions<THandles>,
  ) => Promise<ForkManager<THandles>>
  readonly browserAdapter?: ReplayBrowserAdapter
  readonly onStateChange?: (snapshot: LiveSessionSnapshot) => void
}

export interface ReplayNodeFromParentOptions<
  THandles = Record<string, unknown>,
> {
  readonly tree: FlowTree<THandles>
  readonly nodeId: string
  readonly stateDir?: string
  readonly checkpointId?: string
  readonly runId?: string
  readonly slowMoMs?: number
  readonly manual?: boolean
  readonly headless?: boolean
  readonly overlay?: boolean
  readonly contextOptions?: BrowserContextOptions
  readonly sweepOnStart?: boolean
  readonly dbPrefix?: string
  readonly forkManager?: ForkManager<THandles>
  readonly createForkManager?: (
    options: ForkManagerOptions<THandles>,
  ) => Promise<ForkManager<THandles>>
  readonly browserAdapter?: ReplayBrowserAdapter
  readonly onCapture?: (capture: CaptureArtifacts) => void
  readonly onStateChange?: (snapshot: LiveSessionSnapshot) => void
}

export interface LiveSession<THandles = Record<string, unknown>> {
  readonly sessionId: string
  readonly nodeId?: string
  readonly mode: ReplayMode
  readonly branch: RunningBranch<THandles>
  readonly portalUrl?: string
  getState(): LiveSessionSnapshot
  onStateChange(listener: (snapshot: LiveSessionSnapshot) => void): () => void
  pause(): boolean
  nextStep(): boolean
  playRest(): boolean
  takeOver(): boolean
  stop(): Promise<void>
  waitUntilReady(): Promise<LiveSessionSnapshot>
  waitUntilClosed(): Promise<LiveSessionSnapshot>
}

export interface LiveSessionManagerOptions<THandles = Record<string, unknown>> {
  readonly stack: StackDefinition<THandles>
  readonly stateDir?: string
  readonly sweepOnStart?: boolean
  readonly dbPrefix?: string
  readonly headless?: boolean
  readonly overlay?: boolean
  readonly defaultSlowMoMs?: number
  readonly contextOptions?: BrowserContextOptions
  readonly createForkManager?: (
    options: ForkManagerOptions<THandles>,
  ) => Promise<ForkManager<THandles>>
  readonly browserAdapter?: ReplayBrowserAdapter
}

export interface OpenJumpSessionParams {
  readonly checkpointId?: string
  readonly nodeId?: string
  readonly runId?: string
  readonly slowMoMs?: number
  readonly headless?: boolean
  readonly contextOptions?: BrowserContextOptions
}

export interface OpenStepReplaySessionParams<
  THandles = Record<string, unknown>,
> {
  readonly tree: FlowTree<THandles>
  readonly nodeId: string
  readonly checkpointId?: string
  readonly runId?: string
  readonly slowMoMs?: number
  readonly manual?: boolean
  readonly headless?: boolean
  readonly overlay?: boolean
  readonly contextOptions?: BrowserContextOptions
  readonly onCapture?: (capture: CaptureArtifacts) => void
}

export interface LiveSessionManager<THandles = Record<string, unknown>> {
  openJumpSession(
    options: OpenJumpSessionParams,
  ): Promise<LiveSession<THandles>>
  openStepReplaySession(
    options: OpenStepReplaySessionParams<THandles>,
  ): Promise<LiveSession<THandles>>
  listSessions(): LiveSessionSnapshot[]
  getSession(sessionId: string): LiveSession<THandles> | undefined
  pause(sessionId: string): boolean
  nextStep(sessionId: string): boolean
  playRest(sessionId: string): boolean
  takeOver(sessionId: string): boolean
  stop(sessionId: string): Promise<void>
  stopAll(): Promise<void>
  onChange(listener: (sessions: LiveSessionSnapshot[]) => void): () => void
  close(): Promise<void>
}

export interface ParsedReplayArgs {
  readonly entryPath: string
  readonly target?: string
  readonly mode: ReplayMode
  readonly checkpointId?: string
  readonly runId?: string
  readonly slowMoMs?: number
  readonly manual?: boolean
  readonly stateDir?: string
}
