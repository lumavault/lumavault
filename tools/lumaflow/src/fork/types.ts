import type { BrowserContext, BrowserContextOptions, Page } from 'playwright'

export type HookFn = () => Promise<void> | void

export interface ManagedService {
  readonly name: string
  stop(): Promise<void>
}

export interface DatabaseSpec {
  readonly name: string
  init?: (databaseUrl: string) => Promise<void>
}

export interface BranchDatabase {
  readonly name: string
  readonly url: string
}

export interface BranchRuntimeContext {
  readonly branchId: string
  readonly ports: Readonly<Record<string, number>>
  readonly origins: Readonly<Record<string, string>>
  readonly databases: Readonly<Record<string, BranchDatabase>>
  readonly dirs: Readonly<Record<string, string>>
  addCleanup(fn: HookFn): void
  addBeforeCheckpoint(fn: HookFn): void
}

export interface StartedStack<THandles = Record<string, unknown>> {
  readonly services: readonly ManagedService[]
  readonly handles: THandles
}

export interface StackDefinition<THandles = Record<string, unknown>> {
  readonly adminDatabaseUrl?: string
  readonly databases?: readonly DatabaseSpec[]
  readonly dirs?: readonly string[]
  readonly ports?: readonly string[]
  origins?: (ports: Readonly<Record<string, number>>) => Record<string, string>
  start(ctx: BranchRuntimeContext): Promise<StartedStack<THandles>>
}

export interface RunningBranch<THandles = Record<string, unknown>> {
  readonly id: string
  readonly parentCheckpointId: string | null
  readonly ports: Readonly<Record<string, number>>
  readonly origins: Readonly<Record<string, string>>
  readonly databases: Readonly<Record<string, BranchDatabase>>
  readonly dirs: Readonly<Record<string, string>>
  readonly handles: THandles
  addCleanup(fn: HookFn): void
  addBeforeCheckpoint(fn: HookFn): void
}

export interface VirtualAuthenticatorCredential {
  readonly credentialId: string
  readonly isResidentCredential: boolean
  readonly rpId: string
  readonly privateKey: string
  readonly userHandle?: string
  readonly signCount: number
}

export interface VirtualAuthenticatorSnapshot {
  readonly credentials: readonly VirtualAuthenticatorCredential[]
}

export interface VirtualAuthenticatorHandle {
  getCredentials(): Promise<VirtualAuthenticatorCredential[]>
  detach(): Promise<void>
}

export type PlaywrightStorageState = Awaited<
  ReturnType<BrowserContext['storageState']>
>

export interface BrowserStateSnapshot {
  readonly currentUrl: string
  readonly storageState: PlaywrightStorageState
  readonly sessionStorage: Readonly<Record<string, Record<string, string>>>
  readonly authenticator?: VirtualAuthenticatorSnapshot
}

export interface CheckpointManifest {
  readonly id: string
  readonly parentId: string | null
  readonly createdAt: string
  readonly databases: Readonly<Record<string, string>>
  readonly dirs: Readonly<Record<string, string>>
  readonly hasBrowserState: boolean
}

export interface LoadedCheckpoint {
  readonly manifest: CheckpointManifest
  readonly browserState?: BrowserStateSnapshot
}

export type LeaseKind = 'run' | 'session'

export interface LeaseRecord {
  readonly id: string
  readonly pid: number
  readonly kind: LeaseKind
  readonly createdAt: string
  readonly checkpoints: readonly string[]
  readonly databases: readonly string[]
  readonly dirs: readonly string[]
}

export interface SaveCheckpointOptions {
  readonly id: string
  readonly context?: BrowserContext
  readonly page?: Page
  readonly authenticator?: VirtualAuthenticatorHandle
}

export interface RestoreBrowserOptions {
  readonly contextOptions?: BrowserContextOptions
  readonly navigate?: boolean
}

export interface RestoredBrowserSession {
  readonly context: BrowserContext
  readonly page: Page
  readonly currentUrl: string
  readonly authenticator?: VirtualAuthenticatorHandle
}

export interface SweepResult {
  readonly removedLeases: readonly string[]
  readonly droppedDatabases: readonly string[]
  readonly removedDirs: readonly string[]
}

export interface PruneResult {
  readonly prunedCheckpoints: readonly string[]
  readonly skippedLeasedCheckpoints: readonly string[]
  readonly droppedDatabases: readonly string[]
}
