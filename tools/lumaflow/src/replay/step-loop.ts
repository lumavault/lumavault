import type { RunningBranch, VirtualAuthenticatorHandle } from '#/fork/types'
import { slugifyLabel } from '#/runner/artifacts'
import type {
  CaptureArtifacts,
  FlowNode,
  StepContext,
  StepRunResult,
} from '#/runner/types'
import type { LiveBrowserHandle, LiveSessionSnapshot } from './types'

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
  isStopRequested(): boolean
  isTakeOverRequested(): boolean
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
  readonly onTakeOverFromHud: () => void
  readonly onCapture?: (capture: CaptureArtifacts) => void
}): Promise<void> {
  const { node, browserHandle, controller } = params
  const completedSteps: StepRunResult[] = []
  let captureIndex = 0
  let authenticator = browserHandle.authenticator
  let authenticatorPromise: Promise<VirtualAuthenticatorHandle> | undefined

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

  const clearHud = async () => {
    if (!params.overlayEnabled) return
    await browserHandle
      .setStepHud({ active: false, stepName: null })
      .catch(() => {})
  }

  const handOverRemaining = async (fromIndex: number) => {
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
      completedSteps: [...completedSteps],
      currentUrl: safePageUrl(browserHandle),
    })
    controller.markReady()
  }

  for (let i = 0; i < node.steps.length; i++) {
    if (controller.isStopRequested()) return
    if (controller.isTakeOverRequested()) {
      await handOverRemaining(i)
      return
    }

    const step = node.steps[i]
    if (!step) continue

    controller.updateState({
      status: 'stepping',
      currentStep: step.name,
      currentUrl: safePageUrl(browserHandle),
    })

    if (params.overlayEnabled) {
      await browserHandle
        .setStepHud({
          active: true,
          stepName: step.name,
          onTakeOver: params.onTakeOverFromHud,
        })
        .catch(() => {})
    }

    if (controller.isStopRequested()) return
    if (controller.isTakeOverRequested()) {
      await handOverRemaining(i)
      return
    }

    const stepStart = performance.now()
    try {
      await step.run(stepCtx)
    } catch (err) {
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
        completedSteps: [...completedSteps],
        currentUrl: safePageUrl(browserHandle),
        error: errorMessage,
      })
      controller.markReady()
      return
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
    completedSteps: [...completedSteps],
    currentUrl: safePageUrl(browserHandle),
  })
  controller.markReady()
}
