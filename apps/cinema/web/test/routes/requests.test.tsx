import { create } from '@bufbuild/protobuf'
import {
  CancelMyRequestResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  MyRequestSchema,
  RequestMode,
  RequestStatus,
  RequestTitleResponseSchema,
  ViewerStep,
  type GetRequestStatusesRequest,
  type MyRequest,
  type RequestTitleRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  confirmAudio,
  findAudioDialog,
  mainAudioSelect,
} from '#test/support/audio-language'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|peer|stream link|https?:\/\//i

function movie(
  id: string,
  title: string,
  tmdbMovieId: number,
  init: {
    step?: ViewerStep
    percent?: number
    libraryId?: string
    posterUrl?: string
    cancelledBy?: string
    autoQueued?: boolean
  } = {},
): MyRequest {
  return create(MyRequestSchema, {
    id,
    displayTitle: title,
    target: { target: { case: 'tmdbMovieId', value: tmdbMovieId } },
    mode: RequestMode.WHEN_READY,
    ...init,
  })
}

function episode(
  id: string,
  seriesTitle: string,
  tmdbSeriesId: number,
  seasonNumber: number,
  episodeNumber: number,
  step: ViewerStep,
  init: {
    libraryId?: string
    episodeTitle?: string
    posterUrl?: string
    stillUrl?: string
    percent?: number
    autoQueued?: boolean
    cancelledBy?: string
  } = {},
): MyRequest {
  const pad = (n: number) => String(n).padStart(2, '0')
  return create(MyRequestSchema, {
    id,
    displayTitle: `${seriesTitle} S${pad(seasonNumber)}E${pad(episodeNumber)}`,
    seriesTitle,
    target: {
      target: {
        case: 'episode',
        value: { tmdbSeriesId, seasonNumber, episodeNumber },
      },
    },
    mode: RequestMode.WHEN_READY,
    step,
    ...init,
  })
}

const DOWNLOADING = movie('r-dune', 'Dune: Part Two', 693134, {
  step: ViewerStep.DOWNLOADING,
  percent: 42,
})
const READY = movie('r-arrival', 'Arrival', 329865, {
  step: ViewerStep.READY,
  libraryId: 'm-arrival',
})
const UNAVAILABLE = movie('r-sicario', 'Sicario', 273481, {
  step: ViewerStep.UNAVAILABLE,
})

function renderRequests(initial: MyRequest[], initialPath = '/requests') {
  let requests = [...initial]
  const cancelled: string[] = []
  const requested: RequestTitleRequest[] = []
  // The audio languages every title's status carries, set by a test.
  const audio = { originalLanguage: 'en', mainAudioLanguage: '' }
  const statusReads: GetRequestStatusesRequest[] = []
  // Set by a test to hold the statuses back until it resolves.
  const statusGate = { opened: Promise.resolve() }
  const rendered = renderCinema({
    initialPath,
    sourcesHandlers: {
      listMyRequests: () => create(ListMyRequestsResponseSchema, { requests }),
      cancelMyRequest: (req) => {
        cancelled.push(req.requestId)
        requests = requests.filter((request) => request.id !== req.requestId)
        return create(CancelMyRequestResponseSchema)
      },
      getRequestStatuses: async (req) => {
        statusReads.push(req)
        await statusGate.opened
        return create(GetRequestStatusesResponseSchema, {
          titles: req.targets.map((target) => ({
            target,
            status: RequestStatus.UNAVAILABLE,
            ...audio,
          })),
        })
      },
      requestTitle: (req) => {
        requested.push(req)
        return create(RequestTitleResponseSchema)
      },
    },
  })
  return { ...rendered, cancelled, requested, audio, statusReads, statusGate }
}

async function clickRequestAgain(title: string) {
  const button = await screen.findByRole('button', {
    name: `Request ${title} again`,
  })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

describe('Requests page (/requests)', () => {
  it('is linked from the top bar', async () => {
    renderRequests([], '/')

    fireEvent.click(await screen.findByRole('link', { name: 'Requests' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Requests' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('No requests yet')).toBeInTheDocument()
    expect(
      screen.getByText('Titles you request show up here.'),
    ).toBeInTheDocument()
  })

  it('shows an active row with its step and progress', async () => {
    renderRequests([DOWNLOADING])

    const row = await screen.findByRole('listitem', { name: 'Dune: Part Two' })
    expect(within(row).getByText('Downloading')).toBeInTheDocument()
    expect(within(row).queryByText(/42%/)).toBeNull()
    expect(
      within(row).getByRole('progressbar', {
        name: 'Dune: Part Two downloaded',
      }),
    ).toHaveAttribute('aria-valuenow', '42')
    expect(
      within(row).getByRole('button', { name: 'Cancel Dune: Part Two' }),
    ).toBeEnabled()
    expect(
      within(row).queryByRole('button', { name: /Dismiss/ }),
    ).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('asks before cancelling, then removes the row', async () => {
    const { cancelled } = renderRequests([DOWNLOADING, READY])

    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel Dune: Part Two' }),
    )
    const dialog = await screen.findByRole('alertdialog')
    expect(cancelled).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep' }))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
    )
    expect(cancelled).toHaveLength(0)

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel Dune: Part Two' }),
    )
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Cancel request',
      }),
    )

    await waitFor(() =>
      expect(
        screen.queryByRole('listitem', { name: 'Dune: Part Two' }),
      ).not.toBeInTheDocument(),
    )
    expect(cancelled).toEqual(['r-dune'])
    expect(
      screen.getByRole('listitem', { name: 'Arrival' }),
    ).toBeInTheDocument()
  })

  it('shows a ready row that can be dismissed', async () => {
    const { cancelled } = renderRequests([READY])

    const row = await screen.findByRole('listitem', { name: 'Arrival' })
    expect(within(row).getByText('Ready')).toBeInTheDocument()
    expect(
      within(row).getByRole('link', { name: 'Open Arrival' }),
    ).toHaveAttribute('href', '/movie/m-arrival')
    expect(
      within(row).queryByRole('button', { name: /Cancel/ }),
    ).not.toBeInTheDocument()

    fireEvent.click(
      within(row).getByRole('button', { name: 'Dismiss Arrival' }),
    )

    await waitFor(() =>
      expect(
        screen.queryByRole('listitem', { name: 'Arrival' }),
      ).not.toBeInTheDocument(),
    )
    expect(cancelled).toEqual(['r-arrival'])
  })

  it('requests an unavailable title again in place of the old request', async () => {
    const { cancelled, requested } = renderRequests([UNAVAILABLE])

    const row = await screen.findByRole('listitem', { name: 'Sicario' })
    expect(within(row).getByText('Unavailable')).toBeInTheDocument()

    await clickRequestAgain('Sicario')

    await waitFor(() => expect(cancelled).toEqual(['r-sicario']))
    expect(requested).toHaveLength(1)
    expect(requested[0]?.mode).toBe(RequestMode.WHEN_READY)
    expect(requested[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: 273481,
    })
  })

  it('names who cancelled a request and requests it again in place of the old one', async () => {
    const { cancelled, requested } = renderRequests([
      movie('r-heat', 'Heat', 949, {
        step: ViewerStep.CANCELLED,
        cancelledBy: 'Sam',
      }),
    ])

    const row = await screen.findByRole('listitem', { name: 'Heat' })
    expect(within(row).getByText('Cancelled by Sam')).toBeInTheDocument()
    expect(within(row).queryByText('Unavailable')).not.toBeInTheDocument()
    expect(
      within(row).getByRole('button', { name: 'Dismiss Heat' }),
    ).toBeInTheDocument()

    await clickRequestAgain('Heat')

    await waitFor(() => expect(cancelled).toEqual(['r-heat']))
    expect(requested).toHaveLength(1)
  })

  it('requests again without asking when the title has a main audio', async () => {
    const { audio, requested } = renderRequests([UNAVAILABLE])
    Object.assign(audio, { originalLanguage: 'ja', mainAudioLanguage: 'hi' })

    await clickRequestAgain('Sicario')

    await waitFor(() => expect(requested).toHaveLength(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(requested[0]?.audioLanguage).toBe('')
  })

  it('asks before requesting again when nobody chose the main audio', async () => {
    const { audio, requested } = renderRequests([UNAVAILABLE])
    audio.originalLanguage = 'ja'

    await clickRequestAgain('Sicario')
    await confirmAudio('Hindi')

    await waitFor(() => expect(requested).toHaveLength(1))
    expect(requested[0]?.audioLanguage).toBe('hi')
  })

  it('keeps Request again off until one status call covers every ended request', async () => {
    let open = () => {}
    const { statusGate, statusReads } = renderRequests([
      DOWNLOADING,
      UNAVAILABLE,
      movie('r-heat', 'Heat', 949, { step: ViewerStep.CANCELLED }),
    ])
    statusGate.opened = new Promise((resolve) => {
      open = resolve
    })

    const again = await screen.findAllByRole('button', { name: /again$/ })
    expect(again).toHaveLength(2)
    for (const button of again) {
      expect(button).toBeDisabled()
    }

    open()
    for (const button of again) {
      await waitFor(() => expect(button).toBeEnabled())
    }
    expect(
      statusReads.map((read) => read.targets.map((t) => t.target.value)),
    ).toEqual([[273481, 949]])
  })

  it('asks about the audio of a show once, however many of its episodes ended', async () => {
    const { requested, statusReads } = renderRequests([
      episode('r-e1', 'Severance', 95396, 1, 1, ViewerStep.READY),
      episode('r-e2', 'Severance', 95396, 1, 2, ViewerStep.UNAVAILABLE),
      episode('r-e3', 'Severance', 95396, 1, 3, ViewerStep.CANCELLED),
    ])

    fireEvent.click(await screen.findByRole('button', { name: /Severance/ }))
    await clickRequestAgain('Severance S1 E3')

    await waitFor(() => expect(requested).toHaveLength(1))
    expect(statusReads[0]?.targets).toHaveLength(1)
  })

  it('keeps the open audio dialog on its language while the statuses reload', async () => {
    const heat = movie('r-heat', 'Heat', 949, { step: ViewerStep.DOWNLOADING })
    const { audio, queryClient, statusGate, statusReads } = renderRequests([
      UNAVAILABLE,
      heat,
    ])
    audio.originalLanguage = 'sv'

    await clickRequestAgain('Sicario')
    const dialog = await findAudioDialog()
    expect(mainAudioSelect(dialog)).toHaveTextContent('Swedish')

    // Another request ends, so the page asks about one more title and waits for the answer.
    statusGate.opened = new Promise(() => {})
    heat.step = ViewerStep.UNAVAILABLE
    void queryClient.invalidateQueries()
    await waitFor(() => expect(statusReads.at(-1)?.targets).toHaveLength(2))

    expect(mainAudioSelect(dialog)).toHaveTextContent('Swedish')
    expect(
      within(dialog).getByRole('button', { name: 'Request' }),
    ).toBeEnabled()
  })

  it('counts cancelled episodes apart from unavailable ones', async () => {
    renderRequests([
      episode('r-e1', 'Severance', 95396, 1, 1, ViewerStep.READY),
      episode('r-e2', 'Severance', 95396, 1, 2, ViewerStep.UNAVAILABLE),
      episode('r-e3', 'Severance', 95396, 1, 3, ViewerStep.CANCELLED, {
        cancelledBy: 'Sam',
      }),
      // The server could not say who cancelled this one.
      episode('r-e4', 'Severance', 95396, 1, 4, ViewerStep.CANCELLED),
    ])

    const showItem = await screen.findByRole('listitem', { name: 'Severance' })
    expect(
      within(showItem).getByText('1 ready · 1 unavailable · 2 cancelled'),
    ).toBeInTheDocument()

    fireEvent.click(within(showItem).getByRole('button', { name: /Severance/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Cancelled by Sam')).toBeInTheDocument()
    expect(within(dialog).getByText('Cancelled')).toBeInTheDocument()
  })

  it('groups episodes by show and season inside a dialog with poster and stills', async () => {
    renderRequests([
      episode('r-e2', 'Severance', 95396, 2, 2, ViewerStep.WAITING_IN_LINE, {
        posterUrl: '/art/severance-poster.jpg',
        stillUrl: '/art/s2e2.jpg',
      }),
      READY,
      episode('r-e1', 'Severance', 95396, 2, 1, ViewerStep.FINDING_A_COPY, {
        posterUrl: '/art/severance-poster.jpg',
        stillUrl: '/art/s2e1.jpg',
        episodeTitle: 'Hello, Ms. Cobel',
      }),
      episode('r-s1', 'Severance', 95396, 1, 1, ViewerStep.READY, {
        libraryId: 's-severance',
        posterUrl: '/art/severance-poster.jpg',
        stillUrl: '/art/s1e1.jpg',
        episodeTitle: 'Good News About Hell',
      }),
    ])

    const showItem = await screen.findByRole('listitem', { name: 'Severance' })
    expect(
      within(showItem).getByText('2 seasons · 3 episodes'),
    ).toBeInTheDocument()
    expect(
      within(showItem).getByText('2 in progress · 1 ready'),
    ).toBeInTheDocument()
    expect(showItem.querySelector('img')).toHaveAttribute(
      'src',
      '/art/severance-poster.jpg',
    )

    fireEvent.click(within(showItem).getByRole('button', { name: /Severance/ }))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByRole('heading', { name: 'Severance' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('link', { name: 'Open Severance S1 E1' }),
    ).toHaveAttribute('href', '/series/s-severance')
    const s1Rows = within(dialog).getAllByRole('listitem')
    expect(s1Rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Severance S1 E1',
    ])
    expect(
      within(s1Rows[0]!).getByText(/Good News About Hell/),
    ).toBeInTheDocument()
    expect(s1Rows[0]!.querySelector('img')).toHaveAttribute(
      'src',
      '/art/s1e1.jpg',
    )

    fireEvent.click(within(dialog).getByRole('combobox', { name: 'Season' }))
    const seasonTwo = await screen.findByRole('option', { name: 'Season 2' })
    // Base UI selects an option on the full pointer sequence, not on click alone.
    fireEvent.pointerDown(seasonTwo)
    fireEvent.mouseDown(seasonTwo)
    fireEvent.pointerUp(seasonTwo)
    fireEvent.click(seasonTwo)

    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole('listitem')
          .map((row) => row.getAttribute('aria-label')),
      ).toEqual(['Severance S2 E1', 'Severance S2 E2']),
    )
    const s2Rows = within(dialog).getAllByRole('listitem')
    expect(
      within(s2Rows[0]!).getByText(/Hello, Ms\. Cobel/),
    ).toBeInTheDocument()
    expect(within(s2Rows[0]!).getByText('Finding a copy')).toBeInTheDocument()
    expect(s2Rows[0]!.querySelector('img')).toHaveAttribute(
      'src',
      '/art/s2e1.jpg',
    )
    expect(within(s2Rows[1]!).getByText(/S2 E2/)).toBeInTheDocument()
    expect(within(s2Rows[1]!).getByText('Waiting in line')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Cancel Severance S2 E1' }),
    ).toBeInTheDocument()
  })

  it('labels an auto-queued episode inside the show dialog', async () => {
    renderRequests([
      episode('r-e2', 'Severance', 95396, 1, 2, ViewerStep.WAITING_IN_LINE, {
        autoQueued: true,
      }),
      episode('r-e1', 'Severance', 95396, 1, 1, ViewerStep.READY),
    ])

    const showItem = await screen.findByRole('listitem', { name: 'Severance' })
    fireEvent.click(within(showItem).getByRole('button', { name: /Severance/ }))
    const dialog = await screen.findByRole('dialog')
    const [first, second] = within(dialog).getAllByRole('listitem')
    expect(
      within(first!).queryByText('Automatically queued for you'),
    ).not.toBeInTheDocument()
    expect(
      within(second!).getByText('Automatically queued for you'),
    ).toBeInTheDocument()
  })

  it('labels an auto-queued movie row', async () => {
    renderRequests([
      movie('r-dune', 'Dune: Part Two', 693134, {
        step: ViewerStep.WAITING_IN_LINE,
        autoQueued: true,
      }),
      READY,
    ])

    const queued = await screen.findByRole('listitem', {
      name: 'Dune: Part Two',
    })
    expect(
      within(queued).getByText('Automatically queued for you'),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole('listitem', { name: 'Arrival' })).queryByText(
        'Automatically queued for you',
      ),
    ).not.toBeInTheDocument()
  })

  it('closes the show dialog when its last episode is dismissed', async () => {
    const { cancelled } = renderRequests([
      episode('r-s1', 'Severance', 95396, 1, 1, ViewerStep.READY, {
        episodeTitle: 'Good News About Hell',
      }),
    ])

    const showItem = await screen.findByRole('listitem', { name: 'Severance' })
    expect(
      within(showItem).getByText('Season 1 · 1 episode'),
    ).toBeInTheDocument()
    fireEvent.click(within(showItem).getByRole('button', { name: /Severance/ }))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).queryByRole('combobox', { name: 'Season' }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('heading', { name: 'Season 1' }),
    ).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Dismiss Severance S1 E1' }),
    )

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(cancelled).toEqual(['r-s1'])
  })
})
