import { Code, ConnectError } from '@connectrpc/connect'
import {
  QualityTier,
  type GetPlaybackRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import {
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  QUALITY_CAP_STORAGE_KEY,
  TOUCH_ONLY_QUERY,
} from '#/components/player/constants'
import {
  effectiveCap,
  loadQualityCap,
  tierOfSize,
} from '#/components/player/quality-prefs'
import {
  findVideo,
  hlsSource,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import {
  failVideo,
  loadVideo,
  playTo,
  resizeVideo,
  stubMediaPlayback,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const AUTO = QualityTier.QUALITY_TIER_UNSPECIFIED
const UHD = QualityTier.QUALITY_TIER_4K
const FHD = QualityTier.QUALITY_TIER_1080P
const HD = QualityTier.QUALITY_TIER_720P
const SD = QualityTier.QUALITY_TIER_480P

function capOf(req: GetPlaybackRequest): QualityTier | undefined {
  return req.capabilities?.maxQuality
}

function masterUrl(cap: QualityTier | undefined): string {
  return `http://gw/master-${cap}.m3u8`
}

// Answers each request with a playlist named after the cap it asked for.
function playbackFor(req: GetPlaybackRequest, tiers = [UHD, FHD, HD, SD]) {
  return playbackResponse({
    sources: [hlsSource(masterUrl(capOf(req)))],
    qualityTiers: tiers,
  })
}

async function findStream(cap: QualityTier): Promise<HTMLVideoElement> {
  return waitFor(() => {
    const video = screen.getByRole('main').querySelector('video')
    expect(video).toHaveAttribute('src', masterUrl(cap))
    return video!
  })
}

// Loads the stream as far as its first frame, when the player remembers the choice.
function showVideo(video: HTMLVideoElement) {
  loadVideo(video)
  fireEvent.loadedData(video)
}

async function openMenu() {
  fireEvent.click(await screen.findByRole('button', { name: 'Quality' }))
  await screen.findByRole('menu')
}

async function pick(name: string) {
  await openMenu()
  fireEvent.click(screen.getByRole('menuitemradio', { name }))
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
}

beforeEach(() => {
  window.localStorage.clear()
  stubMediaPlayback()
  // No MediaSource in jsdom, so the browser plays the playlist itself.
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue(
    'probably',
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('quality menu', () => {
  it('starts on Auto, sends no cap, and lists the title tiers', async () => {
    const { getPlayback } = renderPlayer((req) => playbackFor(req, [FHD, HD]))
    showVideo(await findStream(AUTO))

    expect(capOf(getPlayback.mock.calls[0]![0])).toBe(AUTO)
    await openMenu()
    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent),
    ).toEqual(['Auto (4K)', '1080p', '720p'])
    expect(
      screen.getByRole('menuitemradio', { name: 'Auto (4K)' }),
    ).toBeChecked()
  })

  it('shows the resolution on screen beside Auto, also when it changes with the menu open', async () => {
    renderPlayer((req) => playbackFor(req))
    const video = await findStream(AUTO)
    await openMenu()
    const auto = screen.getAllByRole('menuitemradio')[0]!
    expect(auto).toHaveTextContent(/^Auto$/)

    loadVideo(video, { videoWidth: 1920, videoHeight: 800 })
    expect(auto).toHaveTextContent(/^Auto \(1080p\)$/)
    resizeVideo(video, 854, 356)
    expect(auto).toHaveTextContent(/^Auto \(480p\)$/)
  })

  it('says only Auto while another quality is picked', async () => {
    renderPlayer((req) => playbackFor(req))
    showVideo(await findStream(AUTO))

    await pick('720p')
    showVideo(await findStream(HD))

    await openMenu()
    expect(screen.getByRole('menuitemradio', { name: 'Auto' })).toBeVisible()
  })

  it('reloads at the same position with the new cap and remembers it', async () => {
    const { getPlayback } = renderPlayer((req) => playbackFor(req))
    const first = await findStream(AUTO)
    showVideo(first)
    first.volume = 0.4
    playTo(first, 754)

    await pick('720p')

    const second = await findStream(HD)
    showVideo(second)
    expect(second.currentTime).toBe(754)
    expect(second.volume).toBe(0.4)
    expect(getPlayback).toHaveBeenCalledTimes(2)
    expect(capOf(getPlayback.mock.calls[1]![0])).toBe(HD)
    expect(loadQualityCap()).toBe(HD)

    await pick('Auto')
    showVideo(await findStream(AUTO))
    expect(capOf(getPlayback.mock.calls[2]![0])).toBe(AUTO)
    expect(loadQualityCap()).toBe(AUTO)
  })

  it('opens the next title at the saved cap, marking the tier it amounts to', async () => {
    window.localStorage.setItem(QUALITY_CAP_STORAGE_KEY, String(HD))
    const { getPlayback } = renderPlayer((req) => playbackFor(req, [UHD, FHD]))
    showVideo(await findStream(HD))

    expect(capOf(getPlayback.mock.calls[0]![0])).toBe(HD)
    await openMenu()
    expect(screen.getByRole('menuitemradio', { name: '1080p' })).toBeChecked()
    expect(loadQualityCap()).toBe(HD)
  })

  it('plays on when the new link cannot be fetched', async () => {
    renderPlayer((req) => {
      if (capOf(req) !== AUTO) {
        throw new ConnectError('gone', Code.NotFound)
      }
      return playbackFor(req)
    })
    const video = await findStream(AUTO)
    showVideo(video)

    await pick('480p')

    expect(await screen.findByText("Couldn't change the quality")).toBeVisible()
    expect(await findVideo()).toBe(video)
    await openMenu()
    expect(
      screen.getByRole('menuitemradio', { name: 'Auto (4K)' }),
    ).toBeChecked()
    expect(loadQualityCap()).toBe(AUTO)
  })

  it('keeps the latest of two quick picks', async () => {
    let answerFirst = () => {}
    const { getPlayback } = renderPlayer(async (req) => {
      if (capOf(req) === HD) {
        await new Promise<void>((resolve) => {
          answerFirst = resolve
        })
      }
      return playbackFor(req)
    })
    showVideo(await findStream(AUTO))

    await pick('720p')
    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    await pick('480p')
    const latest = await findStream(SD)
    answerFirst()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(await findVideo()).toBe(latest)
    showVideo(latest)
    expect(loadQualityCap()).toBe(SD)
  })

  it('does not remember a quality that fails to play', async () => {
    renderPlayer((req) => playbackFor(req))
    showVideo(await findStream(AUTO))

    await pick('4K')
    failVideo(await findStream(UHD), MEDIA_ERR_SRC_NOT_SUPPORTED)

    expect(
      await screen.findByText("Your browser can't play this file."),
    ).toBeVisible()
    expect(loadQualityCap()).toBe(AUTO)
  })

  it('plays the pick when the old stream fails before the new link arrives', async () => {
    let answer = () => {}
    const { getPlayback } = renderPlayer(async (req) => {
      if (capOf(req) === SD) {
        await new Promise<void>((resolve) => {
          answer = resolve
        })
      }
      return playbackFor(req)
    })
    const first = await findStream(AUTO)
    showVideo(first)
    playTo(first, 754)
    first.volume = 0.4

    await pick('480p')
    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    failVideo(first, MEDIA_ERR_SRC_NOT_SUPPORTED)
    await screen.findByText("Your browser can't play this file.")
    answer()

    const second = await findStream(SD)
    showVideo(second)
    expect(second.currentTime).toBe(754)
    expect(second.volume).toBe(0.4)
  })

  it('ignores a pick from a menu left open while the link is being refreshed', async () => {
    let answer = () => {}
    const { getPlayback } = renderPlayer(async (req) => {
      if (getPlayback.mock.calls.length === 2) {
        await new Promise<void>((resolve) => {
          answer = resolve
        })
      }
      const response = playbackFor(req)
      return getPlayback.mock.calls.length === 1
        ? { ...response, sources: [hlsSource(masterUrl(AUTO), -1000)] }
        : response
    })
    const first = await findStream(AUTO)
    showVideo(first)

    await openMenu()
    failVideo(first, MEDIA_ERR_SRC_NOT_SUPPORTED)
    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '480p' }))
    answer()

    await waitFor(() => expect(first).not.toBeInTheDocument())
    await findStream(AUTO)
    expect(getPlayback).toHaveBeenCalledTimes(2)
  })

  it('does nothing when the current choice is picked again', async () => {
    const { getPlayback } = renderPlayer((req) => playbackFor(req))
    const video = await findStream(AUTO)
    showVideo(video)

    await pick('Auto (4K)')
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(getPlayback).toHaveBeenCalledTimes(1)
    expect(await findVideo()).toBe(video)
  })

  it('keeps the volume when a second pick replaces a stream before it loads', async () => {
    renderPlayer((req) => playbackFor(req))
    const first = await findStream(AUTO)
    showVideo(first)
    first.volume = 0.4

    await pick('720p')
    await findStream(HD)
    await pick('480p')

    const last = await findStream(SD)
    showVideo(last)
    expect(last.volume).toBe(0.4)
  })

  it('hides for a title with one quality', async () => {
    renderPlayer((req) => playbackFor(req, [FHD]))
    showVideo(await findStream(AUTO))

    expect(
      screen.getByRole('button', { name: 'Playback speed' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Quality' })).toBeNull()
  })

  it('shows on touch screens, beside the browser controls', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === TOUCH_ONLY_QUERY,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    )
    renderPlayer((req) => playbackFor(req))
    const video = await findStream(AUTO)
    expect(video).toHaveAttribute('controls')

    await pick('1080p')
    await findStream(FHD)
  })
})

describe('quality preference', () => {
  it('reads anything but a known tier as Auto', () => {
    for (const stored of ['', '9', '4k', '-1']) {
      window.localStorage.setItem(QUALITY_CAP_STORAGE_KEY, stored)
      expect(loadQualityCap()).toBe(AUTO)
    }
  })

  it('finds the tier a cap amounts to on a title', () => {
    expect(effectiveCap(AUTO, [FHD, HD])).toBe(AUTO)
    expect(effectiveCap(HD, [FHD, HD])).toBe(HD)
    expect(effectiveCap(UHD, [FHD, HD])).toBe(FHD)
    expect(effectiveCap(SD, [FHD, HD])).toBe(HD)
  })

  it('names a picture size as the menu does, by width or height', () => {
    expect(tierOfSize(3840, 1600)).toBe(UHD)
    expect(tierOfSize(1920, 800)).toBe(FHD)
    expect(tierOfSize(1440, 1080)).toBe(FHD)
    expect(tierOfSize(1280, 534)).toBe(HD)
    expect(tierOfSize(854, 480)).toBe(SD)
    expect(tierOfSize(0, 0)).toBe(AUTO)
  })
})
