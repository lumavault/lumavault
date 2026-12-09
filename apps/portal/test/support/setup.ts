import '@testing-library/jest-dom/vitest'

import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// A file's first render of a route can take several seconds on CI runners, past the 1s default.
configure({ asyncUtilTimeout: 5_000 })

// Sonner removes a closing toast from its list this long after it starts closing.
const SONNER_REMOVE_DELAY_MS = 200

afterEach(async () => {
  const hadToast = document.querySelector('[data-sonner-toast]') !== null
  cleanup()
  // Unmounting clears Sonner's auto-close timers but not its removal timer, which calls React
  // and crashes if it fires after this file's jsdom window is gone. Wait it out.
  if (hadToast) {
    await new Promise((resolve) =>
      setTimeout(resolve, SONNER_REMOVE_DELAY_MS + 50),
    )
  }
})

if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverStub
}

window.scrollTo = vi.fn()
