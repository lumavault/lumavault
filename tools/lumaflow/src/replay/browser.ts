import type { Browser, BrowserContext, Page } from 'playwright'

import { attachVirtualAuthenticator, restoreBrowserState } from '#/fork/browser'
import type { VirtualAuthenticatorHandle } from '#/fork/types'
import {
  REPLAY_HUD_HOST_ATTR,
  REPLAY_HUD_STATE_BINDING,
  REPLAY_HUD_SYNC_SYMBOL,
  REPLAY_HUD_TAKE_OVER_BINDING,
} from './constants'
import { isHttpUrl, resolveInitialNavigationUrl } from './resolve'
import type {
  LiveBrowserHandle,
  ReplayBrowserAdapter,
  ReplayBrowserLaunchOptions,
  StepHudState,
} from './types'

export function resolveHeadlessOption(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit
  const env = process.env.LUMAFLOW_HEADLESS
  return env === '1' || env === 'true'
}

interface HudElementStyle {
  cssText: string
}

interface HudElement {
  readonly style: HudElementStyle
  textContent: string | null
  disabled?: boolean
  type?: string
  setAttribute(name: string, value: string): void
  attachShadow(init: { mode: 'closed' }): { append(...nodes: HudElement[]): void }
  append(...nodes: HudElement[]): void
  appendChild(child: HudElement): void
  addEventListener(event: string, listener: () => void): void
  querySelector(selector: string): HudElement | null
  remove(): void
}

interface HudDocument {
  readonly readyState: string
  readonly documentElement: HudElement | null
  createElement(tag: string): HudElement
}

interface HudWindowGlobals {
  readonly top: unknown
  readonly document: HudDocument
  addEventListener(
    event: string,
    listener: () => void,
    options?: { once?: boolean },
  ): void
  [key: string]: unknown
}

interface HudDomRefs {
  readonly labelEl: HudElement
  readonly buttonEl: HudElement
}

interface HudInitArgs {
  readonly stateBinding: string
  readonly takeOverBinding: string
  readonly syncSymbol: string
  readonly hostAttr: string
}

async function installStepHud(
  context: BrowserContext,
  getState: () => { readonly active: boolean; readonly stepName: string | null },
  onTakeOver: () => void,
): Promise<void> {
  await context.exposeBinding(REPLAY_HUD_STATE_BINDING, () => getState())
  await context.exposeBinding(REPLAY_HUD_TAKE_OVER_BINDING, () => {
    onTakeOver()
  })

  await context.addInitScript(
    (args: HudInitArgs) => {
      const win = globalThis as unknown as HudWindowGlobals
      if (win !== win.top) return

      const refs = new WeakMap<HudElement, HudDomRefs>()

      const sync = (rawState: unknown) => {
        const state = rawState as {
          readonly active?: boolean
          readonly stepName?: string | null
        } | null
        const root = win.document.documentElement
        if (!root) return

        let host = root.querySelector(`[${args.hostAttr}]`)
        if (!state || !state.active) {
          if (host) host.remove()
          return
        }

        if (!host) {
          host = win.document.createElement('div')
          host.setAttribute(args.hostAttr, '1')
          host.setAttribute('aria-hidden', 'true')
          host.style.cssText =
            'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:auto;'

          // Closed shadow root prevents page scripts, locators, and aria snapshots from seeing the HUD button.
          const shadow = host.attachShadow({ mode: 'closed' })
          const pill = win.document.createElement('div')
          pill.style.cssText =
            'display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:999px;background:rgba(15,23,42,0.92);color:#f8fafc;border:1px solid rgba(148,163,184,0.35);box-shadow:0 6px 20px rgba(0,0,0,0.32);font-family:system-ui,-apple-system,sans-serif;font-size:12px;line-height:1.2;'

          const dot = win.document.createElement('span')
          dot.style.cssText =
            'width:8px;height:8px;border-radius:999px;background:#38bdf8;flex-shrink:0;'

          const labelEl = win.document.createElement('span')
          labelEl.style.cssText =
            'max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'

          const buttonEl = win.document.createElement('button')
          buttonEl.type = 'button'
          buttonEl.textContent = 'Take over'
          buttonEl.style.cssText =
            'appearance:none;border:1px solid rgba(56,189,248,0.55);background:#0284c7;color:#ffffff;border-radius:999px;padding:4px 10px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;'
          buttonEl.addEventListener('click', () => {
            buttonEl.disabled = true
            buttonEl.textContent = 'Handing over...'
            const trigger = win[args.takeOverBinding]
            if (typeof trigger === 'function') {
              void (trigger as () => Promise<void>)()
            }
          })

          pill.append(dot, labelEl, buttonEl)
          shadow.append(pill)
          refs.set(host, { labelEl, buttonEl })
          root.appendChild(host)
        }

        const entry = refs.get(host)
        if (entry) {
          entry.labelEl.textContent = state.stepName
            ? `Replay: ${state.stepName}`
            : 'Replaying...'
        }
      }

      Object.defineProperty(win, args.syncSymbol, {
        value: sync,
        configurable: true,
        enumerable: false,
        writable: true,
      })

      const refresh = () => {
        const readState = win[args.stateBinding]
        if (typeof readState !== 'function') return
        void (readState as () => Promise<unknown>)()
          .then((state) => sync(state))
          .catch(() => {})
      }

      if (win.document.documentElement) {
        refresh()
      } else {
        win.addEventListener('DOMContentLoaded', refresh, { once: true })
      }
    },
    {
      stateBinding: REPLAY_HUD_STATE_BINDING,
      takeOverBinding: REPLAY_HUD_TAKE_OVER_BINDING,
      syncSymbol: REPLAY_HUD_SYNC_SYMBOL,
      hostAttr: REPLAY_HUD_HOST_ATTR,
    },
  )
}

export function createLiveBrowserAdapter(
  adapterOptions: { readonly headless?: boolean } = {},
): ReplayBrowserAdapter {
  return {
    async launchSession(
      options: ReplayBrowserLaunchOptions,
    ): Promise<LiveBrowserHandle> {
      const targetUrl =
        options.initialUrl ??
        resolveInitialNavigationUrl(
          options.checkpoint.browserState,
          options.origins,
        )

      const { chromium } = await import('playwright')
      const browser: Browser = await chromium.launch({
        headless: resolveHeadlessOption(
          options.headless ?? adapterOptions.headless,
        ),
        ...(options.slowMoMs !== undefined && options.slowMoMs > 0
          ? { slowMo: options.slowMoMs }
          : {}),
      })

      let context: BrowserContext | undefined
      let authenticator: VirtualAuthenticatorHandle | undefined

      try {
        let page: Page
        let resolvedUrl = targetUrl ?? ''

        if (options.checkpoint.browserState) {
          const restored = await restoreBrowserState(
            browser,
            options.checkpoint.browserState,
            options.origins,
            {
              ...(options.contextOptions
                ? { contextOptions: options.contextOptions }
                : {}),
              navigate: false,
            },
          )
          context = restored.context
          page = restored.page
          authenticator = restored.authenticator
          if (!resolvedUrl && isHttpUrl(restored.currentUrl)) {
            resolvedUrl = restored.currentUrl
          }
        } else {
          context = await browser.newContext(options.contextOptions)
          page = await context.newPage()
        }

        let hudState: { active: boolean; stepName: string | null } = {
          active: false,
          stepName: null,
        }
        let takeOverHandler: (() => void) | undefined
        const hudEnabled = options.overlay === true

        if (hudEnabled) {
          await installStepHud(
            context,
            () => hudState,
            () => {
              takeOverHandler?.()
            },
          )
        }

        if (resolvedUrl && isHttpUrl(resolvedUrl)) {
          await page.goto(resolvedUrl)
        }

        const activeContext = context
        const userCloseListeners = new Set<() => void>()
        const pageCloseCleanups: Array<() => void> = []
        let closedByHandle = false
        let userCloseTriggered = false

        const triggerUserClose = () => {
          if (closedByHandle || userCloseTriggered) return
          userCloseTriggered = true
          for (const listener of [...userCloseListeners]) {
            listener()
          }
        }

        const attachPageClose = (trackedPage: Page) => {
          const onPageClose = () => {
            // Defer until Playwright updates context.pages() so last-window detection on macOS is exact.
            queueMicrotask(() => {
              if (closedByHandle || userCloseTriggered) return
              try {
                if (activeContext.pages().length === 0) {
                  triggerUserClose()
                }
              } catch {
                triggerUserClose()
              }
            })
          }
          trackedPage.on('close', onPageClose)
          pageCloseCleanups.push(() => {
            trackedPage.off('close', onPageClose)
          })
        }

        for (const openPage of activeContext.pages()) {
          attachPageClose(openPage)
        }
        activeContext.on('page', attachPageClose)

        const onContextClose = () => triggerUserClose()
        const onBrowserDisconnected = () => triggerUserClose()
        activeContext.on('close', onContextClose)
        browser.on('disconnected', onBrowserDisconnected)

        let closePromise: Promise<void> | undefined

        return {
          context: activeContext,
          page,
          currentUrl: page.url(),
          ...(authenticator ? { authenticator } : {}),
          attachVirtualAuthenticator(targetContext, targetPage) {
            return attachVirtualAuthenticator(targetContext, targetPage)
          },
          async setStepHud(state: StepHudState): Promise<void> {
            hudState = { active: state.active, stepName: state.stepName }
            takeOverHandler = state.onTakeOver
            if (!hudEnabled || closedByHandle) return

            for (const openPage of activeContext.pages()) {
              await openPage
                .evaluate(
                  ({ symbol, payload }) => {
                    const sync = (globalThis as unknown as Record<string, unknown>)[
                      symbol
                    ]
                    if (typeof sync === 'function') {
                      ;(sync as (arg: unknown) => void)(payload)
                    }
                  },
                  { symbol: REPLAY_HUD_SYNC_SYMBOL, payload: hudState },
                )
                .catch(() => {})
            }
          },
          onUserClose(listener: () => void): () => void {
            userCloseListeners.add(listener)
            return () => {
              userCloseListeners.delete(listener)
            }
          },
          close(): Promise<void> {
            if (!closePromise) {
              closePromise = (async () => {
                closedByHandle = true
                userCloseListeners.clear()
                activeContext.off('page', attachPageClose)
                activeContext.off('close', onContextClose)
                browser.off('disconnected', onBrowserDisconnected)
                for (const cleanup of pageCloseCleanups) {
                  cleanup()
                }
                pageCloseCleanups.length = 0

                await authenticator?.detach().catch(() => {})
                await activeContext.close().catch(() => {})
                await browser.close().catch(() => {})
              })()
            }
            return closePromise
          },
        }
      } catch (err) {
        await authenticator?.detach().catch(() => {})
        await context?.close().catch(() => {})
        await browser.close().catch(() => {})
        throw err
      }
    },
  }
}
