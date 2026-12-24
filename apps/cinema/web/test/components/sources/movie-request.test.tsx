import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelMyRequestResponseSchema,
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  MyRequestSchema,
  RequestMode,
  RequestStatus,
  RequestTitleResponseSchema,
  ViewerStep,
  type RequestTitleRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  confirmAudio,
  findAudioDialog,
  mainAudioSelect,
} from '#test/support/audio-language'
import { makeMovie } from '#test/support/cinema-catalog'
import { movieTitle, outsideTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const TMDB_ID = 693134
const KEY = `movie:${TMDB_ID}`
const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|stream link|https?:\/\//i

// A fake server for one movie outside the library, whose statuses the test sets by hand.
function renderMovie() {
  const statuses = new Map<string, RequestStatus>()
  // The movie's audio languages, as every viewer's status carries them. An English original never
  // asks about audio.
  const audio = { originalLanguage: 'en', mainAudioLanguage: '' }
  // Who cancelled the movie's job, for a test that sets its status to cancelled.
  const cancelledBy = new Map<string, string>()
  const requests: RequestTitleRequest[] = []
  // Set by a test to refuse requests as the server does when the library is full.
  const cinema = { full: false }
  // Set by a test once the movie reached the library behind the viewer's back.
  const library = { movieId: '' }
  // The viewer's own request on the movie's job, set by a test, and the requests they cancelled.
  const mine = { request: undefined as { autoQueued: boolean } | undefined }
  const cancels: string[] = []

  const rendered = renderCinema({
    initialPath: `/title/movie/${TMDB_ID}`,
    cinemaHandlers: {
      getTitle: () =>
        library.movieId
          ? movieTitle(
              makeMovie({
                id: library.movieId,
                tmdbId: TMDB_ID,
                title: 'Dune: Part Two',
              }),
            )
          : outsideTitle(CatalogKind.MOVIE, TMDB_ID, {
              title: 'Dune: Part Two',
            }),
    },
    sourcesHandlers: {
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: true }),
      listMyRequests: () =>
        create(ListMyRequestsResponseSchema, {
          requests: mine.request
            ? [
                create(MyRequestSchema, {
                  id: 'r-movie',
                  target: { target: { case: 'tmdbMovieId', value: TMDB_ID } },
                  step: ViewerStep.WAITING_IN_LINE,
                  autoQueued: mine.request.autoQueued,
                }),
              ]
            : [],
        }),
      cancelMyRequest: (req) => {
        cancels.push(req.requestId)
        mine.request = undefined
        statuses.delete(KEY)
        return create(CancelMyRequestResponseSchema)
      },
      getRequestStatuses: (req) =>
        create(GetRequestStatusesResponseSchema, {
          titles: req.targets.map((target) => ({
            target,
            status: statuses.get(KEY) ?? RequestStatus.NOT_REQUESTED,
            cancelledBy: cancelledBy.get(KEY),
            ...audio,
          })),
        }),
      requestTitle: (req) => {
        requests.push(req)
        if (cinema.full) {
          throw new ConnectError('full', Code.ResourceExhausted)
        }
        if (library.movieId) {
          throw new ConnectError('in library', Code.AlreadyExists)
        }
        statuses.set(KEY, RequestStatus.REQUESTED)
        // Requesting it makes the viewer's request their own.
        mine.request = { autoQueued: false }
        audio.mainAudioLanguage ||= req.audioLanguage
        return create(RequestTitleResponseSchema)
      },
    },
  })
  return {
    ...rendered,
    statuses,
    audio,
    cancelledBy,
    requests,
    cinema,
    library,
    mine,
    cancels,
  }
}

async function findEnabled(name: string) {
  await screen.findByRole('heading', { level: 1, name: 'Dune: Part Two' })
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  return button
}

describe('Requesting a movie from its title page', () => {
  it.each([
    ['Request', RequestMode.WHEN_READY],
    ['Play now', RequestMode.ASAP],
  ])('sends an English movie at once with %s', async (name, mode) => {
    const { requests } = renderMovie()

    fireEvent.click(await findEnabled(name))

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(requests[0]).toMatchObject({ mode, audioLanguage: '' })
  })

  it('sends a movie whose main audio someone already chose at once', async () => {
    const { audio, requests } = renderMovie()
    Object.assign(audio, { originalLanguage: 'te', mainAudioLanguage: 'hi' })

    fireEvent.click(await findEnabled('Request'))

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(requests[0]?.audioLanguage).toBe('')
  })

  it('starts on the original language by name and sends it', async () => {
    const { audio, requests } = renderMovie()
    // Not one of the usual choices, so it is listed only because it is the original.
    audio.originalLanguage = 'sv'

    fireEvent.click(await findEnabled('Request'))
    const dialog = await findAudioDialog()
    expect(mainAudioSelect(dialog)).toHaveTextContent('Swedish')
    expect(
      within(dialog).getByText('Everyone gets this movie in this language.'),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request' }))

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toMatchObject({
      mode: RequestMode.WHEN_READY,
      audioLanguage: 'sv',
    })
  })

  it('sends the picked language with Play now', async () => {
    const { audio, requests } = renderMovie()
    audio.originalLanguage = 'te'

    fireEvent.click(await findEnabled('Play now'))
    await confirmAudio('Hindi')

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toMatchObject({
      mode: RequestMode.ASAP,
      audioLanguage: 'hi',
    })
  })

  it('waits for a pick when the original language is unknown', async () => {
    const { audio, requests } = renderMovie()
    audio.originalLanguage = ''

    fireEvent.click(await findEnabled('Request'))
    const dialog = await findAudioDialog()
    expect(mainAudioSelect(dialog)).toHaveTextContent('Pick a language')
    expect(
      within(dialog).getByRole('button', { name: 'Request' }),
    ).toBeDisabled()
    await confirmAudio('Tamil')

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.audioLanguage).toBe('ta')
  })

  it('sends nothing when the viewer cancels the language choice', async () => {
    const { audio, requests } = renderMovie()
    audio.originalLanguage = 'ja'

    fireEvent.click(await findEnabled('Request'))
    fireEvent.click(
      within(await findAudioDialog()).getByRole('button', { name: 'Cancel' }),
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(requests).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Request' })).toBeEnabled()
  })

  it('says Cinema is full when a request is refused, and Request still works later', async () => {
    const { cinema, requests } = renderMovie()
    cinema.full = true

    fireEvent.click(await findEnabled('Request'))

    expect(
      await screen.findByText('Cinema is full right now. Try again later.'),
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
    expect(screen.getByRole('button', { name: 'Request' })).toBeEnabled()

    cinema.full = false
    fireEvent.click(screen.getByRole('button', { name: 'Request' }))
    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(2)
  })

  it('offers Request again when a movie is Unavailable', async () => {
    const { statuses, requests } = renderMovie()
    statuses.set(KEY, RequestStatus.UNAVAILABLE)

    expect(await screen.findByText('Unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Request again' }))

    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(1)
  })

  it('names who cancelled a movie and offers Request again, never Unavailable', async () => {
    const { statuses, cancelledBy, requests } = renderMovie()
    statuses.set(KEY, RequestStatus.CANCELLED)
    cancelledBy.set(KEY, 'Sam')

    expect(await screen.findByText('Cancelled by Sam')).toBeInTheDocument()
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument()
    expect(await findEnabled('Play now')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Request again' }))

    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(1)
  })

  it('says only Cancelled when the server does not name who cancelled', async () => {
    const { statuses } = renderMovie()
    statuses.set(KEY, RequestStatus.CANCELLED)

    expect(await screen.findByText('Cancelled')).toBeInTheDocument()
  })

  it('opens the library page when the movie reached the library meanwhile', async () => {
    const { library, router } = renderMovie()
    const request = await findEnabled('Request')
    library.movieId = 'm-2'

    fireEvent.click(request)

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/movie/m-2'),
    )
  })

  it('labels a movie queued when the viewer saved it, and Cancel withdraws it', async () => {
    const { statuses, mine, cancels } = renderMovie()
    statuses.set(KEY, RequestStatus.REQUESTED)
    mine.request = { autoQueued: true }

    expect(
      await screen.findByText('Automatically queued for you'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Cancel' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel request' }),
    )

    await waitFor(() => expect(cancels).toEqual(['r-movie']))
    await waitFor(() =>
      expect(
        screen.queryByText('Automatically queued for you'),
      ).not.toBeInTheDocument(),
    )
    expect(await findEnabled('Request')).toBeInTheDocument()
  })

  it('drops the label when the queued download is cancelled while the page is open', async () => {
    const { statuses, mine, cancelledBy } = renderMovie()
    statuses.set(KEY, RequestStatus.REQUESTED)
    mine.request = { autoQueued: true }

    expect(
      await screen.findByText('Automatically queued for you'),
    ).toBeInTheDocument()
    // Someone else cancels the job; only the live status hears of it.
    statuses.set(KEY, RequestStatus.CANCELLED)
    cancelledBy.set(KEY, 'Sam')

    expect(
      await screen.findByText('Cancelled by Sam', {}, { timeout: 8000 }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Automatically queued for you'),
    ).not.toBeInTheDocument()
  })

  it('drops the label once the viewer requests the queued movie themselves', async () => {
    const { statuses, mine, requests } = renderMovie()
    statuses.set(KEY, RequestStatus.REQUESTED)
    mine.request = { autoQueued: true }

    expect(
      await screen.findByText('Automatically queued for you'),
    ).toBeInTheDocument()
    // Request joins the job as it is, so it asks for no audio language.
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Request' }))

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.mode).toBe(RequestMode.WHEN_READY)
    await waitFor(() =>
      expect(
        screen.queryByText('Automatically queued for you'),
      ).not.toBeInTheDocument(),
    )
    expect(
      await screen.findByRole('button', { name: 'Cancel' }),
    ).toBeInTheDocument()
  })
})
