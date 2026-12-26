import { CAST_SENDER_SCRIPT_URL } from '#/components/player/constants'
import { fakeCastSender } from '#test/support/fake-cast-sender'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sender = fakeCastSender()

// The loader remembers its one load, so each test gets a fresh copy of the module.
async function freshLoader() {
  vi.resetModules()
  const module = await import('#/components/player/cast-sender')
  return module.loadCastSender
}

function senderScripts() {
  return document.head.querySelectorAll(
    `script[src="${CAST_SENDER_SCRIPT_URL}"]`,
  )
}

beforeEach(() => {
  sender.install()
})

afterEach(() => {
  sender.uninstall()
  for (const script of senderScripts()) script.remove()
})

describe('loadCastSender', () => {
  it("loads Google's script once and hands over its library", async () => {
    const loadCastSender = await freshLoader()

    const first = loadCastSender()
    const second = loadCastSender()
    expect(senderScripts()).toHaveLength(1)
    sender.ready()

    const library = await first
    expect(library?.framework).toBe(sender.library.framework)
    expect(library?.chromeCast).toBe(sender.library.chromeCast)
    expect(await second).toBe(library)
  })

  it('loads nothing in a browser without the Presentation API', async () => {
    Reflect.deleteProperty(navigator, 'presentation')
    const loadCastSender = await freshLoader()

    expect(await loadCastSender()).toBeNull()
    expect(senderScripts()).toHaveLength(0)
  })

  it("has no library when Google's script says the browser cannot cast", async () => {
    const loadCastSender = await freshLoader()

    const loading = loadCastSender()
    sender.ready(false)

    expect(await loading).toBeNull()
  })

  it("has no library when Google's script says yes without defining it", async () => {
    vi.unstubAllGlobals()
    const loadCastSender = await freshLoader()

    const loading = loadCastSender()
    sender.ready()

    expect(await loading).toBeNull()
  })

  it('has no library when the script does not load', async () => {
    const loadCastSender = await freshLoader()

    const loading = loadCastSender()
    senderScripts()[0]!.dispatchEvent(new Event('error'))

    expect(await loading).toBeNull()
  })
})
