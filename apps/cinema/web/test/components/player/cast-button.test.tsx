import { fireEvent, screen, waitFor } from '@testing-library/react'
import {
  CAST_SENDER_SCRIPT_URL,
  TOUCH_ONLY_QUERY,
} from '#/components/player/constants'
import { cinemaConfig } from '#/config'
import { makeMovie } from '#test/support/cinema-catalog'
import { fakeCastSender } from '#test/support/fake-cast-sender'
import {
  findNativeVideo,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import { loadVideo, stubMediaPlayback } from '#test/support/video'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

// The page keeps one Cast connection for its whole life, so the tests share one stand-in for
// Google's library and each leaves it with no TV connected.
const sender = fakeCastSender()

async function openMovieWithCast() {
  renderPlayer(() =>
    playbackResponse({ movie: makeMovie({ id: 'm1', title: 'Dune' }) }),
  )
  const video = await findNativeVideo()
  loadVideo(video)
  await waitFor(() =>
    expect(
      document.head.querySelector(`script[src="${CAST_SENDER_SCRIPT_URL}"]`),
    ).not.toBeNull(),
  )
  sender.ready()
  return {
    video,
    button: await screen.findByRole('button', { name: 'Cast' }),
  }
}

beforeAll(() => {
  cinemaConfig.castAppId = 'CAFE1234'
  sender.install()
})

afterAll(() => {
  cinemaConfig.castAppId = ''
  sender.uninstall()
})

beforeEach(() => {
  stubMediaPlayback()
})

afterEach(() => {
  sender.stop()
  sender.context.requestSession.mockClear()
  vi.restoreAllMocks()
})

describe('Cast button', () => {
  it("shows in the controls and opens Chrome's device list", async () => {
    const { button } = await openMovieWithCast()

    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)

    expect(sender.context.requestSession).toHaveBeenCalledTimes(1)
    expect(sender.context.setOptions).toHaveBeenCalledWith(
      expect.objectContaining({ receiverApplicationId: 'CAFE1234' }),
    )
  })

  it('lights up once a TV is connected and leaves the browser playing', async () => {
    const { button, video } = await openMovieWithCast()

    fireEvent.click(button)
    const tv = sender.pickTv('Living Room TV')

    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'))
    // Nothing is sent to the TV but the question about what it plays.
    expect(tv.sent).toEqual([{ type: 'getAbilities' }])
    expect(video).toBeInTheDocument()
  })

  it("opens Chrome's dialog again when pressed while connected, and goes dark when the cast stops", async () => {
    const { button } = await openMovieWithCast()
    fireEvent.click(button)
    sender.pickTv('Living Room TV')
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'))

    fireEvent.click(button)
    expect(sender.context.requestSession).toHaveBeenCalledTimes(2)
    sender.stop()

    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'))
  })

  it('says so when the TV does not connect', async () => {
    const { button } = await openMovieWithCast()

    fireEvent.click(button)
    sender.failToStart()

    expect(
      await screen.findByText("Couldn't connect to the TV"),
    ).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })

  it('shows beside the browser controls on a touch screen', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === TOUCH_ONLY_QUERY,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    )
    const { button, video } = await openMovieWithCast()

    expect(video).toHaveAttribute('controls')
    fireEvent.click(button)

    expect(sender.context.requestSession).toHaveBeenCalledTimes(1)
  })
})
