import { act } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'

type Callback = IntersectionObserverCallback

const observers = new Set<{ callback: Callback; elements: Set<Element> }>()

class FakeIntersectionObserver {
  readonly entry: { callback: Callback; elements: Set<Element> }

  constructor(callback: Callback) {
    this.entry = { callback, elements: new Set() }
    observers.add(this.entry)
  }

  observe(element: Element) {
    this.entry.elements.add(element)
  }

  unobserve(element: Element) {
    this.entry.elements.delete(element)
  }

  disconnect() {
    observers.delete(this.entry)
  }

  takeRecords() {
    return []
  }
}

/** Installs a fake IntersectionObserver for the current test file. */
export function useFakeIntersectionObserver() {
  let original: typeof IntersectionObserver | undefined
  beforeEach(() => {
    original = globalThis.IntersectionObserver
    globalThis.IntersectionObserver =
      FakeIntersectionObserver as unknown as typeof IntersectionObserver
  })
  afterEach(() => {
    observers.clear()
    ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver =
      original
  })
}

/** Reports every observed element as scrolled into view, as when the viewer reaches the end. */
export function scrollObservedIntoView() {
  act(() => {
    for (const { callback, elements } of [...observers]) {
      const entries = [...elements].map(
        (target) =>
          ({ target, isIntersecting: true }) as IntersectionObserverEntry,
      )
      if (entries.length > 0) {
        callback(entries, {} as IntersectionObserver)
      }
    }
  })
}
