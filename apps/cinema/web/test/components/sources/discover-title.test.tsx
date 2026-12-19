import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  GetMovieResponseSchema,
  GetSeriesResponseSchema,
  SearchCatalogResponseSchema,
  type CatalogSearchResult,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListCatalogSeasonsResponseSchema,
  MissingAudio,
  RequestMode,
  RequestStatus,
  RequestTitleResponseSchema,
  type RequestTitleRequest,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { confirmAudio } from '#test/support/audio-language'
import { makeMovie } from '#test/support/cinema-catalog'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MOVIE = create(CatalogSearchResultSchema, {
  tmdbId: 693134,
  kind: CatalogKind.MOVIE,
  title: 'Dune: Part Two',
  releaseYear: 2024,
})
const SERIES = create(CatalogSearchResultSchema, {
  tmdbId: 90228,
  kind: CatalogKind.SERIES,
  title: 'Dune: Prophecy',
  releaseYear: 2024,
})

const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|stream link|https?:\/\//i

function keyOf(target: SourceTarget | undefined): string {
  switch (target?.target.case) {
    case 'tmdbMovieId':
      return `movie:${target.target.value}`
    case 'episode':
      return `episode:${target.target.value.seasonNumber}:${target.target.value.episodeNumber}`
    default:
      return ''
  }
}

// A fake server whose statuses and library the test moves forward by hand.
function renderRequests(initialPath: string) {
  const statuses = new Map<string, RequestStatus>()
  // Audio language of each title's job. A request that joins a job keeps the job's language.
  const audio = new Map<string, string>()
  const library = new Map<number, string>()
  const requests: RequestTitleRequest[] = []
  // Next episodes the server queues on its own. Viewers never see these.
  const queued = new Set<string>()
  // Set by a test to refuse requests as the server does when the library is full.
  const cinema = { full: false }
  const inLibrary = (result: CatalogSearchResult) => {
    const libraryId = library.get(result.tmdbId)
    return libraryId
      ? create(CatalogSearchResultSchema, {
          ...result,
          inLibrary: true,
          libraryId,
        })
      : result
  }

  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      searchCatalog: () =>
        create(SearchCatalogResponseSchema, {
          results: [MOVIE, SERIES].map(inLibrary),
        }),
      getMovie: (req) =>
        create(GetMovieResponseSchema, {
          movie: makeMovie({ id: req.movieId, title: 'Dune: Part Two' }),
        }),
      getSeries: () => create(GetSeriesResponseSchema),
    },
    sourcesHandlers: {
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: true }),
      listCatalogSeasons: () =>
        create(ListCatalogSeasonsResponseSchema, {
          seasons: [2, 1].map((seasonNumber) => ({
            summary: { seasonNumber, episodeCount: 4 },
            episodes: [1, 2, 3, 4].map((episodeNumber) => ({
              episodeNumber,
              title: `Chapter ${seasonNumber}.${episodeNumber}`,
              runtimeMinutes: 52,
              stillUrl: `/api/cinema/catalog-images/still/s${seasonNumber}e${episodeNumber}.jpg`,
            })),
          })),
        }),
      getRequestStatuses: (req) =>
        create(GetRequestStatusesResponseSchema, {
          // Like the server, leaves out titles no viewer requested, including queued next episodes.
          titles: req.targets.flatMap((target) => {
            const status = statuses.get(keyOf(target))
            return status === undefined
              ? []
              : [{ target, status, audioLanguage: audio.get(keyOf(target)) }]
          }),
        }),
      requestTitle: (req) => {
        requests.push(req)
        if (cinema.full) {
          throw new ConnectError('full', Code.ResourceExhausted)
        }
        const target = req.target?.target
        if (target?.case === 'tmdbMovieId' && library.has(target.value)) {
          throw new ConnectError('in library', Code.AlreadyExists)
        }
        const keys =
          target?.case === 'tmdbMovieId'
            ? [`movie:${target.value}`]
            : target?.case === 'episode'
              ? [
                  `episode:${target.value.seasonNumber}:${target.value.episodeNumber}`,
                ]
              : target?.case === 'season'
                ? [1, 2, 3, 4].map(
                    (episode) =>
                      `episode:${target.value.seasonNumber}:${episode}`,
                  )
                : []
        for (const key of keys) {
          statuses.set(key, RequestStatus.REQUESTED)
          if (!audio.has(key)) {
            audio.set(key, req.audioLanguage)
          }
        }
        if (target?.case === 'episode') {
          queued.add(
            `episode:${target.value.seasonNumber}:${target.value.episodeNumber + 1}`,
          )
        }
        return create(RequestTitleResponseSchema)
      },
    },
  })
  return { ...rendered, statuses, audio, library, requests, queued, cinema }
}

async function openTitle(name: string) {
  fireEvent.click(await screen.findByRole('link', { name }))
  await screen.findByRole('heading', { level: 1, name })
}

async function refresh() {
  await act(() => vi.advanceTimersByTimeAsync(REQUEST_STATUS_REFRESH_MS))
}

describe('When ready on the Discovery title page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('requests a movie, follows it to Ready, then opens its library page', async () => {
    const { statuses, library, requests, history } =
      renderRequests('/discover?q=dune')
    await openTitle('Dune: Part Two')

    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio()

    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Downloading to library' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled()
    expect(requests[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: MOVIE.tmdbId,
    })
    expect(requests[0]?.mode).toBe(RequestMode.WHEN_READY)
    // Left alone, the choice asks for the original language.
    expect(requests[0]?.audioLanguage).toBe('')
    expect(requests[0]?.whenAudioMissing).toBe(
      MissingAudio.FALL_BACK_TO_ENGLISH,
    )

    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.PREPARING)
    await refresh()
    await waitFor(() =>
      expect(
        document.querySelector('[data-request-status="preparing"]'),
      ).toBeInTheDocument(),
    )
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)

    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.READY)
    library.set(MOVIE.tmdbId, 'm-2')
    await refresh()
    await waitFor(() => expect(history.location.pathname).toBe('/movie/m-2'))
  })

  it('requests a movie in Hindi that stops when no copy has Hindi audio', async () => {
    const { requests } = renderRequests('/discover?q=dune')
    await openTitle('Dune: Part Two')

    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio({ language: 'Hindi', whenMissing: 'Stop' })

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.audioLanguage).toBe('hi')
    expect(requests[0]?.whenAudioMissing).toBe(MissingAudio.STOP)
    expect(await screen.findByTestId('request-audio')).toHaveTextContent(
      'Hindi audio',
    )
  })

  it('sends the chosen language with Play now', async () => {
    const { requests } = renderRequests('/discover?q=dune')
    await openTitle('Dune: Part Two')

    const playNow = await screen.findByRole('button', { name: 'Play now' })
    await waitFor(() => expect(playNow).toBeEnabled())
    fireEvent.click(playNow)
    await confirmAudio({ language: 'Korean' })

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.mode).toBe(RequestMode.ASAP)
    expect(requests[0]?.audioLanguage).toBe('ko')
    expect(requests[0]?.whenAudioMissing).toBe(
      MissingAudio.FALL_BACK_TO_ENGLISH,
    )
  })

  it('sends nothing when the viewer cancels the language choice', async () => {
    const { requests } = renderRequests('/discover?q=dune')
    await openTitle('Dune: Part Two')

    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    const dialog = await screen.findByRole('dialog', {
      name: 'Request in which language?',
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(requests).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'When ready' })).toBeEnabled()
  })

  it('shows the language of a download the viewer joined, not the one they picked', async () => {
    const { audio, requests } = renderRequests('/discover?q=dune')
    // Another household already asked for the movie in Japanese.
    audio.set(`movie:${MOVIE.tmdbId}`, 'ja')
    await openTitle('Dune: Part Two')

    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio({ language: 'Hindi' })

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(await screen.findByTestId('request-audio')).toHaveTextContent(
      'Japanese audio',
    )
  })

  it('says Cinema is full when a request is refused, and When ready still works later', async () => {
    const { cinema, requests } = renderRequests('/discover?q=dune')
    cinema.full = true
    await openTitle('Dune: Part Two')

    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio()

    expect(
      await screen.findByText('Cinema is full right now. Try again later.'),
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
    expect(screen.getByRole('button', { name: 'When ready' })).toBeEnabled()

    cinema.full = false
    fireEvent.click(screen.getByRole('button', { name: 'When ready' }))
    await confirmAudio()
    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(2)
  })

  it('offers Request again when a movie is Unavailable', async () => {
    const { statuses, requests } = renderRequests('/discover?q=dune')
    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.UNAVAILABLE)
    await openTitle('Dune: Part Two')

    expect(await screen.findByText('Unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Request again' }))
    await confirmAudio()

    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(1)
  })

  it('lists seasons, requests a whole season, and counts its Ready episodes', async () => {
    const { statuses, library, requests, history } = renderRequests(
      '/discover?q=prophecy',
    )
    await openTitle('Dune: Prophecy')

    const episodes = await screen.findByRole('list', { name: 'Episodes' })
    expect(episodes).toHaveTextContent('Chapter 1.1')
    // Rows match the library series page: still art and runtime.
    expect(episodes).toHaveTextContent('52m')
    expect(episodes.querySelector('img')).toHaveAttribute(
      'src',
      '/api/cinema/catalog-images/still/s1e1.jpg',
    )
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveTextContent(
      'Season 1',
    )

    // A season only waits for the library; Play now is for single titles.
    const seasonRequest = await screen.findByRole('button', {
      name: 'Request Season 1 when ready',
    })
    expect(
      screen.queryByRole('button', { name: 'Play Season 1 now' }),
    ).not.toBeInTheDocument()
    fireEvent.click(seasonRequest)
    await confirmAudio()
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.target?.target).toEqual({
      case: 'season',
      value: expect.objectContaining({
        tmdbSeriesId: SERIES.tmdbId,
        seasonNumber: 1,
      }),
    })
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-request-status="requested"]'),
      ).toHaveLength(4),
    )
    expect(screen.getByTestId('season-ready-count')).toHaveTextContent(
      '0 of 4 Ready',
    )
    expect(
      screen.queryByRole('button', { name: 'Request Season 1 when ready' }),
    ).not.toBeInTheDocument()

    statuses.set('episode:1:1', RequestStatus.READY)
    statuses.set('episode:1:2', RequestStatus.PREPARING)
    library.set(SERIES.tmdbId, 's-1')
    await refresh()

    expect(await screen.findByText('Ready')).toBeInTheDocument()
    expect(
      document.querySelector('[data-request-status="preparing"]'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('season-ready-count')).toHaveTextContent(
      '1 of 4 Ready',
    )
    // The series stays here so the other episodes stay in view.
    expect(
      await screen.findByRole('link', { name: 'Open in library' }),
    ).toHaveAttribute('href', '/series/s-1')
    expect(history.location.pathname).toBe('/discover/series/90228')
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('opens a library series on Discover so its missing episodes can be requested', async () => {
    const { statuses, library, requests, history } = renderRequests(
      '/discover?q=prophecy',
    )
    library.set(SERIES.tmdbId, 's-1')
    statuses.set('episode:1:1', RequestStatus.READY)

    const card = await screen.findByRole('link', { name: 'Dune: Prophecy' })
    expect(card).toHaveAttribute('href', '/discover/series/90228?q=prophecy')
    expect(within(card).getByText('In library')).toBeInTheDocument()
    await openTitle('Dune: Prophecy')

    expect(history.location.pathname).toBe('/discover/series/90228')
    expect(
      screen.getByRole('link', { name: 'Open in library' }),
    ).toHaveAttribute('href', '/series/s-1')
    expect(await screen.findByText('Ready')).toBeInTheDocument()

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Request episode 2 when ready',
      }),
    )
    await confirmAudio()
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.target?.target).toEqual({
      case: 'episode',
      value: expect.objectContaining({
        tmdbSeriesId: SERIES.tmdbId,
        seasonNumber: 1,
        episodeNumber: 2,
      }),
    })
    expect(
      screen.getByRole('button', { name: 'Request Season 1 when ready' }),
    ).toBeEnabled()
  })

  it('shows Requested only on the episode the viewer requested', async () => {
    const { requests, queued } = renderRequests('/discover?q=prophecy')
    await openTitle('Dune: Prophecy')

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Request episode 3 when ready',
      }),
    )
    await confirmAudio()

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.target?.target).toEqual({
      case: 'episode',
      value: expect.objectContaining({
        tmdbSeriesId: SERIES.tmdbId,
        seasonNumber: 1,
        episodeNumber: 3,
      }),
    })
    const [third, fourth] = within(
      screen.getByRole('list', { name: 'Episodes' }),
    )
      .getAllByRole('listitem')
      .slice(2)
    expect(
      await within(third!).findByText('Downloading to library'),
    ).toBeInTheDocument()
    // The server queued episode 4 too, but the page shows nothing for it.
    expect(queued).toContain('episode:1:4')
    await refresh()
    expect(
      document.querySelectorAll('[data-request-status="requested"]'),
    ).toHaveLength(1)
    expect(
      within(fourth!).getByRole('button', {
        name: 'Request episode 4 when ready',
      }),
    ).toBeEnabled()
    expect(screen.getByTestId('season-ready-count')).toHaveTextContent(
      '0 of 4 Ready',
    )
    expect(
      screen.getByRole('button', { name: 'Request Season 1 when ready' }),
    ).toBeEnabled()
  })
})
