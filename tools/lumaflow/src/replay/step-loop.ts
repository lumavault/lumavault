import type { RunningBranch, VirtualAuthenticatorHandle } from '#/fork/types'
import { slugifyLabel } from '#/runner/artifacts'
import type {
  CaptureArtifacts,
  FlowNode,
  StepContext,
  StepRunResult,
} from '#/runner/types'

import type {
  LiveBrowserHandle,
  LiveSessionSnapshot,
  StepHudPhase,
} from './types'

export type StepGateDecision = 'step' | 'play' | 'take-over' | 'stop'

export function formatReplayError(err: unknown): string {
  if (err instanceof AggregateError) {
    const inner = err.errors.map((e) => formatReplayError(e)).join('; ')
    return inner ? `${err.message}: ${inner}` : err.message
  }
  if (err instanceof Error) {
    return err.message || err.name
  }
  return String(err)
}

export function safePageUrl(browserHandle: LiveBrowserHandle): string | null {
  try {
    return browserHandle.page.url() || browserHandle.currentUrl || null
  } catch {
    return browserHandle.currentUrl || null
  }
}

export interface StepLoopController<THandles> {
  getState(): LiveSessionSnapshot
  isStopRequested(): boolean
  isTakeOverRequested(): boolean
  isPaused(): boolean
  enterPauseGate(
    stepName: string,
    currentUrl: string | null,
  ): Promise<StepGateDecision>
  setPausePendingListener(listener?: (pausePending: boolean) => void): void
  setLazyAuthenticator(handle: VirtualAuthenticatorHandle): void
  updateState(patch: Partial<LiveSessionSnapshot>): LiveSessionSnapshot
  markReady(): void
  readonly branch: RunningBranch<THandles>
}

export async function runStepsLoop<THandles>(params: {
  readonly node: FlowNode<THandles>
  readonly browserHandle: LiveBrowserHandle
  readonly overlayEnabled: boolean
  readonly controller: StepLoopController<THandles>
  readonly onPauseFromHud: () => void
  readonly onNextStepFromHud: () => void
  readonly onPlayRestFromHud: () => void
  readonly onTakeOverFromHud: () => void
  readonly onCapture?: (capture: CaptureArtifacts) => void
}): Promise<void> {
  const { node, browserHandle, controller } = params
  const completedSteps: StepRunResult[] = []
  let captureIndex = 0
  let authenticator = browserHandle.authenticator
  let authenticatorPromise: Promise<VirtualAuthenticatorHandle> | undefined
  let activeStep: { readonly name: string; readonly index: number } | null =
    null

  const stepCtx: StepContext<THandles> = {
    page: browserHandle.page,
    context: browserHandle.context,
    branch: controller.branch,
    async capture(label: string): Promise<CaptureArtifacts> {
      const trimmedLabel = label.trim()
      if (trimmedLabel.length === 0) {
        throw new Error('capture label must be a non-empty string')
      }
      captureIndex += 1
      const captured: CaptureArtifacts = {
        label: trimmedLabel,
        slug: `${String(captureIndex).padStart(2, '0')}-${slugifyLabel(trimmedLabel)}`,
        capturedAt: new Date().toISOString(),
        url: safePageUrl(browserHandle) ?? '',
        viewportScreenshot: '',
        fullPageScreenshot: '',
        a11ySnapshot: '',
      }
      params.onCapture?.(captured)
      return captured
    },
    ensureVirtualAuthenticator(): Promise<VirtualAuthenticatorHandle> {
      if (authenticator) return Promise.resolve(authenticator)
      if (!authenticatorPromise) {
        authenticatorPromise = browserHandle
          .attachVirtualAuthenticator(browserHandle.context, browserHandle.page)
          .then((handle) => {
            authenticator = handle
            controller.setLazyAuthenticator(handle)
            return handle
          })
          .catch((err) => {
            authenticatorPromise = undefined
            throw err
          })
      }
      return authenticatorPromise
    },
  }

  const pushHud = async (
    phase: StepHudPhase,
    stepName: string,
    stepIndex: number,
  ) => {
    if (!params.overlayEnabled) return
    await browserHandle
      .setStepHud({
        active: true,
        phase,
        stepName,
        stepIndex,
        totalSteps: node.steps.length,
        onPause: params.onPauseFromHud,
        onNextStep: params.onNextStepFromHud,
        onPlayRest: params.onPlayRestFromHud,
        onTakeOver: params.onTakeOverFromHud,
      })
      .catch(() => {})
  }

  const clearHud = async () => {
    if (!params.overlayEnabled) return
    await browserHandle
      .setStepHud({ active: false, stepName: null })
      .catch(() => {})
  }

  controller.setPausePendingListener((pausePending) => {
    if (!activeStep || !params.overlayEnabled) return
    if (controller.isStopRequested() || controller.isTakeOverRequested()) return
    const phase: StepHudPhase =
      pausePending && activeStep.index < node.steps.length
        ? 'pausing'
        : 'stepping'
    void pushHud(phase, activeStep.name, activeStep.index)
  })

  const handOverRemaining = async (fromIndex: number) => {
    controller.setPausePendingListener(undefined)
    for (let j = fromIndex; j < node.steps.length; j++) {
      const rem = node.steps[j]
      if (!rem) continue
      completedSteps.push({ name: rem.name, status: 'skipped', durationMs: 0 })
    }
    await clearHud()
    if (controller.isStopRequested()) return
    controller.updateState({
      status: 'handed-over',
      currentStep: null,
      nextStep: null,
      pausePending: false,
      completedSteps: [...completedSteps],
      currentUrl: safePageUrl(browserHandle),
    })
    controller.markReady()
  }

  try {
    for (let i = 0; i < node.steps.length; i++) {
      if (controller.isStopRequested()) return
      if (controller.isTakeOverRequested()) {
        await handOverRemaining(i)
        return
      }

      const step = node.steps[i]
      if (!step) continue

      if (controller.isPaused()) {
        const gatePromise = controller.enterPauseGate(
          step.name,
          safePageUrl(browserHandle),
        )
        let gateSettled = false
        void gatePromise.then(() => {
          gateSettled = true
        })
        if (!gateSettled) {
          await pushHud('paused', step.name, i + 1)
        }
        const decision = await gatePromise
        if (decision === 'stop' || controller.isStopRequested()) return
        if (decision === 'take-over' || controller.isTakeOverRequested()) {
          await handOverRemaining(i)
          return
        }
      }

      const hasMoreSteps = i < node.steps.length - 1
      const pausePending = controller.isPaused() && hasMoreSteps
      const stepUrl = safePageUrl(browserHandle)
      const current = controller.getState()
      if (
        current.status !== 'stepping' ||
        current.currentStep !== step.name ||
        current.nextStep !== null ||
        current.pausePending !== pausePending ||
        current.currentUrl !== stepUrl
      ) {
        controller.updateState({
          status: 'stepping',
          currentStep: step.name,
          nextStep: null,
          pausePending,
          currentUrl: stepUrl,
        })
      }

      activeStep = { name: step.name, index: i + 1 }
      await pushHud(pausePending ? 'pausing' : 'stepping', step.name, i + 1)

      if (controller.isStopRequested()) return
      if (controller.isTakeOverRequested()) {
        await handOverRemaining(i)
        return
      }

      const stepStart = performance.now()
      try {
        await step.run(stepCtx)
      } catch (err) {
        activeStep = null
        if (controller.isStopRequested()) return
        const errorMessage = formatReplayError(err)
        completedSteps.push({
          name: step.name,
          status: 'failed',
          durationMs: Math.max(0, Math.round(performance.now() - stepStart)),
          error: errorMessage,
        })
        for (let j = i + 1; j < node.steps.length; j++) {
          const rem = node.steps[j]
          if (!rem) continue
          completedSteps.push({
            name: rem.name,
            status: 'skipped',
            durationMs: 0,
          })
        }
        await clearHud()
        if (controller.isStopRequested()) return
        // Keep the browser and branch open in error state so the developer can inspect DevTools.
        controller.updateState({
          status: 'error',
          currentStep: null,
          nextStep: null,
          pausePending: false,
          completedSteps: [...completedSteps],
          currentUrl: safePageUrl(browserHandle),
          error: errorMessage,
        })
        controller.markReady()
        return
      } finally {
        activeStep = null
      }

      if (controller.isStopRequested()) return
      completedSteps.push({
        name: step.name,
        status: 'passed',
        durationMs: Math.max(0, Math.round(performance.now() - stepStart)),
      })
      controller.updateState({
        completedSteps: [...completedSteps],
        currentUrl: safePageUrl(browserHandle),
      })

      if (controller.isTakeOverRequested()) {
        await handOverRemaining(i + 1)
        return
      }
    }

    await clearHud()
    if (controller.isStopRequested()) return
    controller.updateState({
      status: 'ready',
      currentStep: null,
      nextStep: null,
      pausePending: false,
      completedSteps: [...completedSteps],
      currentUrl: safePageUrl(browserHandle),
    })
    controller.markReady()
  } finally {
    controller.setPausePendingListener(undefined)
  }
}
