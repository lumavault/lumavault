import type { Browser, BrowserContext, Page } from 'playwright'

import { attachVirtualAuthenticator, restoreBrowserState } from '#/fork/browser'
import type { VirtualAuthenticatorHandle } from '#/fork/types'
import { installStepHud, type StepHudController } from './hud'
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
      let hud: StepHudController | undefined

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

        const hudEnabled = options.overlay === true
        hud = hudEnabled ? await installStepHud(context) : undefined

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
            if (!hud || closedByHandle) return
            await hud.update(state, activeContext.pages())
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
                hud?.dispose()
                hud = undefined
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
        hud?.dispose()
        hud = undefined
        await authenticator?.detach().catch(() => {})
        await context?.close().catch(() => {})
        await browser.close().catch(() => {})
        throw err
      }
    },
  }
}
