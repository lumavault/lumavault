import { create } from '@bufbuild/protobuf'
import type { ServiceImpl } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSeasonSummarySchema,
  GetTitleSeasonResponseSchema,
  TitleState,
  type CinemaService,
  type Episode,
  type GetTitleResponse,
  type GetTitleSeasonRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelMyRequestResponseSchema,
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  RequestStatus,
  RequestTitleResponseSchema,
  ViewerStep,
  type CheckRequestableRequest,
  type CinemaSourcesService,
  type RequestTitleRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  confirmAudio,
  findAudioDialog,
  mainAudioSelect,
} from '#test/support/audio-language'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { outsideTitle, seriesTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const TMDB_ID = 95396

type CinemaHandlers = Partial<ServiceImpl<typeof CinemaService>>
type SourcesHandlers = Partial<ServiceImpl<typeof CinemaSourcesService>>

function missing(
  season: number,
  episode: number,
  state = TitleState.NOT_IN_LIBRARY,
): Episode {
  return makeEpisode(season, episode, { id: '', available: false, state })
}

function summaries(...seasonNumbers: number[]) {
  return seasonNumbers.map((seasonNumber) =>
    create(CatalogSeasonSummarySchema, { seasonNumber }),
  )
}

// Answers the season read with the given episodes per season number.
function seasonHandler(
  bySeason: Record<number, Episode[]>,
  requests: GetTitleSeasonRequest[] = [],
): CinemaHandlers['getTitleSeason'] {
  return (request) => {
    requests.push(request)
    return create(GetTitleSeasonResponseSchema, {
      seasonNumber: request.seasonNumber,
      episodes: bySeason[request.seasonNumber] ?? [],
      checked: true,
    })
  }
}

// Answers the availability check by episode number.
function checkHandler(
  requestable: (episodeNumber: number) => boolean,
  requests: CheckRequestableRequest[] = [],
): SourcesHandlers['checkRequestable'] {
  return (request) => {
    requests.push(request)
    const target = request.target?.target
    const episodeNumber =
      target?.case === 'episode' ? target.value.episodeNumber : 0
    return create(CheckRequestableResponseSchema, {
      requestable: requestable(episodeNumber),
    })
  }
}

function renderPage(
  path: string,
  title: GetTitleResponse,
  cinema: CinemaHandlers,
  sources: SourcesHandlers = {},
) {
  return renderCinema({
    initialPath: path,
    cinemaHandlers: { getTitle: () => title, ...cinema },
    sourcesHandlers: {
      getRequestStatuses: (request) =>
        create(GetRequestStatusesResponseSchema, {
          titles: request.targets.map((target) => ({
            target,
            status: RequestStatus.NOT_REQUESTED,
          })),
        }),
      listMyRequests: () => create(ListMyRequestsResponseSchema),
      checkRequestable: checkHandler(() => true),
      ...sources,
    },
  })
}

function episodeList() {
  return screen.getByRole('list', { name: 'Episodes' })
}

function episodeTitles() {
  return within(episodeList())
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
}

async function pickSeason(name: string) {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Season' }))
  const option = await screen.findByRole('option', { name })
  // Base UI selects an option on the full pointer sequence, not on click alone.
  fireEvent.pointerDown(option)
  fireEvent.mouseDown(option)
  fireEvent.pointerUp(option)
  fireEvent.click(option)
}

const pilot = makeEpisode(1, 1, { title: 'Good News About Hell' })
const partial = makeFullSeries(
  { id: 's-severance', tmdbId: TMDB_ID, title: 'Severance' },
  [pilot],
)

describe('Series seasons', () => {
  it("lists a season's missing episodes beside its stored ones once it loads", async () => {
    const checks: CheckRequestableRequest[] = []
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      {
        getTitleSeason: seasonHandler({
          1: [pilot, missing(1, 2), missing(1, 3)],
        }),
      },
      { checkRequestable: checkHandler(() => true, checks) },
    )

    await waitFor(() =>
      expect(episodeTitles()).toEqual([
        '1. Good News About Hell',
        '2. Episode 1.2',
        '3. Episode 1.3',
      ]),
    )
    expect(
      within(episodeList()).getByRole('link', {
        name: 'Play episode 1, Good News About Hell',
      }),
    ).toHaveAttribute('href', '/watch/episode/e-1-1')
    const request = within(episodeList()).getByRole('button', {
      name: 'Request episode 2',
    })
    await waitFor(() => expect(request).toBeEnabled())
    expect(
      checks
        .map((check) => check.target?.target)
        .map((target) =>
          target?.case === 'episode' ? target.value : undefined,
        )
        .sort((a, b) => (a?.episodeNumber ?? 0) - (b?.episodeNumber ?? 0)),
    ).toMatchObject([
      { tmdbSeriesId: TMDB_ID, seasonNumber: 1, episodeNumber: 2 },
      { tmdbSeriesId: TMDB_ID, seasonNumber: 1, episodeNumber: 3 },
    ])
    // The series header keeps Play while any episode is playable.
    expect(screen.getByRole('link', { name: 'Play S1 E1' })).toBeVisible()
  })

  it('lists a season with no library episodes and loads it when opened', async () => {
    const reads: GetTitleSeasonRequest[] = []
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1, 2) }),
      {
        getTitleSeason: seasonHandler(
          { 1: [pilot], 2: [missing(2, 1), missing(2, 2)] },
          reads,
        ),
      },
    )

    await screen.findByRole('link', { name: 'Play S1 E1' })
    expect(reads.map((read) => read.seasonNumber)).toEqual([1])

    await pickSeason('Season 2')

    await waitFor(() =>
      expect(episodeTitles()).toEqual(['1. Episode 2.1', '2. Episode 2.2']),
    )
    expect(reads.map((read) => read.seasonNumber)).toEqual([1, 2])
  })

  it('requests a missing episode and shows its progress', async () => {
    const requests: RequestTitleRequest[] = []
    let status = RequestStatus.NOT_REQUESTED
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      { getTitleSeason: seasonHandler({ 1: [pilot, missing(1, 2)] }) },
      {
        getRequestStatuses: (request) =>
          create(GetRequestStatusesResponseSchema, {
            titles: request.targets.map((target) => ({
              target,
              status,
              step:
                status === RequestStatus.REQUESTED
                  ? ViewerStep.DOWNLOADING
                  : ViewerStep.UNSPECIFIED,
            })),
          }),
        requestTitle: (request) => {
          requests.push(request)
          status = RequestStatus.REQUESTED
          return create(RequestTitleResponseSchema)
        },
      },
    )

    const request = await within(
      await screen.findByRole('list', { name: 'Episodes' }),
    ).findByRole('button', {
      name: 'Request episode 2',
    })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio()

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]!.target?.target).toMatchObject({
      case: 'episode',
      value: { tmdbSeriesId: TMDB_ID, seasonNumber: 1, episodeNumber: 2 },
    })
    expect(
      await within(episodeList()).findByTestId('request-progress'),
    ).toBeInTheDocument()
  })

  it('asks for the main audio once per show', async () => {
    const requests: RequestTitleRequest[] = []
    let mainAudioLanguage = ''
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      {
        getTitleSeason: seasonHandler({
          1: [pilot, missing(1, 2), missing(1, 3)],
        }),
      },
      {
        getRequestStatuses: (request) =>
          create(GetRequestStatusesResponseSchema, {
            titles: request.targets.map((target) => ({
              target,
              status: RequestStatus.NOT_REQUESTED,
              originalLanguage: 'ja',
              mainAudioLanguage,
            })),
          }),
        requestTitle: (request) => {
          requests.push(request)
          mainAudioLanguage ||= request.audioLanguage
          return create(RequestTitleResponseSchema)
        },
      },
    )

    const second = await screen.findByRole('button', {
      name: 'Request episode 2',
    })
    await waitFor(() => expect(second).toBeEnabled())
    fireEvent.click(second)
    const dialog = await findAudioDialog()
    expect(mainAudioSelect(dialog)).toHaveTextContent('Japanese')
    expect(
      within(dialog).getByText(
        'Every episode uses this language, for everyone.',
      ),
    ).toBeInTheDocument()
    await confirmAudio('Hindi')
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]!.audioLanguage).toBe('hi')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(second).toBeEnabled())

    for (const name of ['Request episode 3', 'Request Season 1']) {
      fireEvent.click(screen.getByRole('button', { name }))
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests.slice(1).map((r) => r.audioLanguage)).toEqual(['', ''])
  })

  it('makes an auto-queued episode the viewer’s own on Request', async () => {
    const requests: RequestTitleRequest[] = []
    const target = {
      case: 'episode' as const,
      value: { tmdbSeriesId: TMDB_ID, seasonNumber: 1, episodeNumber: 2 },
    }
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      {
        // The episode stops being auto-queued once the viewer asks for it.
        getTitleSeason: (request) =>
          create(GetTitleSeasonResponseSchema, {
            seasonNumber: request.seasonNumber,
            episodes: [
              pilot,
              makeEpisode(1, 2, {
                id: '',
                available: false,
                state: TitleState.REQUESTED,
                autoQueued: requests.length === 0,
              }),
            ],
            checked: true,
          }),
      },
      {
        getRequestStatuses: (request) =>
          create(GetRequestStatusesResponseSchema, {
            titles: request.targets.map((t) => ({
              target: t,
              status: RequestStatus.REQUESTED,
              step: ViewerStep.WAITING_IN_LINE,
            })),
          }),
        listMyRequests: () =>
          create(ListMyRequestsResponseSchema, {
            requests: [
              {
                id: 'r-e2',
                target: { target },
                step: ViewerStep.WAITING_IN_LINE,
                autoQueued: true,
              },
            ],
          }),
        requestTitle: (request) => {
          requests.push(request)
          return create(RequestTitleResponseSchema)
        },
      },
    )

    const note = await within(
      await screen.findByRole('list', { name: 'Episodes' }),
    ).findByText('Automatically queued for you')
    const row = note.closest('li')!
    expect(
      within(episodeList()).getAllByText('Automatically queued for you'),
    ).toHaveLength(1)
    expect(within(row).getByTestId('request-progress')).toBeInTheDocument()
    expect(
      within(row).getByRole('button', { name: 'Play episode 2 now' }),
    ).toBeInTheDocument()

    // Request joins the job as it is, so it asks for no audio language.
    fireEvent.click(
      within(row).getByRole('button', { name: 'More for episode 2' }),
    )
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Request' }))
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]!.target?.target).toMatchObject(target)
    // The season reads again, so the label and the extra buttons go away.
    await waitFor(() =>
      expect(
        within(episodeList()).queryByText('Automatically queued for you'),
      ).not.toBeInTheDocument(),
    )
    expect(
      within(episodeList()).queryByRole('button', {
        name: 'More for episode 2',
      }),
    ).not.toBeInTheDocument()
  })

  it('cancels an auto-queued episode from its one menu after the viewer confirms', async () => {
    const cancels: string[] = []
    const target = {
      case: 'episode' as const,
      value: { tmdbSeriesId: TMDB_ID, seasonNumber: 1, episodeNumber: 2 },
    }
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      {
        getTitleSeason: seasonHandler({
          1: [
            pilot,
            makeEpisode(1, 2, {
              available: false,
              state: TitleState.REQUESTED,
              autoQueued: true,
            }),
          ],
        }),
      },
      {
        getRequestStatuses: (request) =>
          create(GetRequestStatusesResponseSchema, {
            titles: request.targets.map((t) => ({
              target: t,
              status: RequestStatus.REQUESTED,
              step: ViewerStep.WAITING_IN_LINE,
            })),
          }),
        listMyRequests: () =>
          create(ListMyRequestsResponseSchema, {
            requests: [
              {
                id: 'r-e2',
                target: { target },
                step: ViewerStep.WAITING_IN_LINE,
                autoQueued: true,
              },
            ],
          }),
        cancelMyRequest: (request) => {
          cancels.push(request.requestId)
          return create(CancelMyRequestResponseSchema)
        },
      },
    )

    // The removed file's Mark watched shares the one menu with Cancel.
    fireEvent.click(
      await within(
        await screen.findByRole('list', { name: 'Episodes' }),
      ).findByRole('button', { name: 'More for episode 2' }),
    )
    expect(
      await screen.findByRole('menuitem', { name: 'Mark watched' }),
    ).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Cancel' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel request' }),
    )
    await waitFor(() => expect(cancels).toEqual(['r-e2']))
  })

  it('shows Request again for an evicted episode a source has, and Not available otherwise', async () => {
    const evicted = makeEpisode(1, 2, {
      available: false,
      state: TitleState.EVICTED,
    })
    const gone = makeEpisode(1, 3, {
      available: false,
      state: TitleState.EVICTED,
    })
    const series = makeFullSeries(
      { id: 's-severance', tmdbId: TMDB_ID, title: 'Severance' },
      [pilot, evicted, gone],
    )
    renderPage(
      '/series/s-severance',
      seriesTitle(series, { seasons: summaries(1) }),
      { getTitleSeason: seasonHandler({ 1: [pilot, evicted, gone] }) },
      { checkRequestable: checkHandler((episode) => episode === 2) },
    )

    const list = await screen.findByRole('list', { name: 'Episodes' })
    const again = await within(list).findByRole('button', {
      name: 'Request episode 2',
    })
    await waitFor(() => expect(again).toBeEnabled())
    expect(again).toHaveTextContent('Request again')
    expect(await within(list).findByTestId('not-available')).toBeVisible()
    expect(
      within(list).queryByRole('button', {
        name: 'Request episode 3',
      }),
    ).toBeNull()
  })

  it('keeps stored episodes and offers Retry when TMDB cannot be reached', async () => {
    renderPage('/series/s-severance', seriesTitle(partial), {
      getTitleSeason: (request) =>
        create(GetTitleSeasonResponseSchema, {
          seasonNumber: request.seasonNumber,
          episodes: [pilot],
          checked: false,
        }),
    })

    expect(
      await screen.findByText(
        "Couldn't load the episodes missing from the library.",
      ),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(episodeTitles()).toEqual(['1. Good News About Hell'])
  })

  it('requests the opened season once a source has one of its episodes', async () => {
    const requests: RequestTitleRequest[] = []
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      { getTitleSeason: seasonHandler({ 1: [pilot, missing(1, 2)] }) },
      {
        requestTitle: (request) => {
          requests.push(request)
          return create(RequestTitleResponseSchema)
        },
      },
    )

    const season = await screen.findByRole('button', {
      name: 'Request Season 1',
    })
    await waitFor(() => expect(season).toBeEnabled())
    fireEvent.click(season)
    await confirmAudio()

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]!.target?.target).toMatchObject({
      case: 'season',
      value: { tmdbSeriesId: TMDB_ID, seasonNumber: 1 },
    })
  })

  it('names who cancelled an episode and still offers its season', async () => {
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      { getTitleSeason: seasonHandler({ 1: [pilot, missing(1, 2)] }) },
      {
        getRequestStatuses: (request) =>
          create(GetRequestStatusesResponseSchema, {
            titles: request.targets.map((target) => ({
              target,
              status: RequestStatus.CANCELLED,
              cancelledBy: 'Sam',
            })),
          }),
      },
    )

    expect(
      (await screen.findAllByText('Cancelled by Sam')).length,
    ).toBeGreaterThan(0)
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Request episode 2 again' }),
    ).toBeInTheDocument()
    const season = screen.getByRole('button', { name: 'Request Season 1' })
    await waitFor(() => expect(season).toBeEnabled())
  })

  it('keeps Request season disabled when no source has the episodes', async () => {
    renderPage(
      '/series/s-severance',
      seriesTitle(partial, { seasons: summaries(1) }),
      { getTitleSeason: seasonHandler({ 1: [pilot, missing(1, 2)] }) },
      { checkRequestable: checkHandler(() => false) },
    )

    await within(
      await screen.findByRole('list', { name: 'Episodes' }),
    ).findByTestId('not-available')
    expect(
      screen.getByRole('button', { name: 'Request Season 1' }),
    ).toBeDisabled()
  })

  it('reads the season again on Retry', async () => {
    const reads: GetTitleSeasonRequest[] = []
    renderPage('/series/s-severance', seriesTitle(partial), {
      getTitleSeason: (request) => {
        reads.push(request)
        return create(GetTitleSeasonResponseSchema, {
          seasonNumber: request.seasonNumber,
          episodes: reads.length > 1 ? [pilot, missing(1, 2)] : [pilot],
          checked: reads.length > 1,
        })
      },
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

    await waitFor(() =>
      expect(episodeTitles()).toEqual([
        '1. Good News About Hell',
        '2. Episode 1.2',
      ]),
    )
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('shows a fully stored series as before', async () => {
    const full = makeFullSeries(
      { id: 's-severance', tmdbId: TMDB_ID, title: 'Severance' },
      [pilot, makeEpisode(1, 2)],
    )
    renderPage(
      '/series/s-severance',
      seriesTitle(full, { seasons: summaries(1) }),
      { getTitleSeason: seasonHandler({ 1: [pilot, makeEpisode(1, 2)] }) },
    )

    expect(
      await screen.findByRole('link', { name: 'Play S1 E1' }),
    ).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Season 1' })).toBeVisible()
    expect(episodeTitles()).toEqual([
      '1. Good News About Hell',
      '2. Episode 1.2',
    ])
    expect(screen.queryByRole('button', { name: /^Request / })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('Series header without a playable episode', () => {
  const outside = outsideTitle(
    CatalogKind.SERIES,
    TMDB_ID,
    { title: 'Severance' },
    { seasons: summaries(1, 2) },
  )

  it("offers the first missing episode's request on an outside series", async () => {
    renderPage(`/title/series/${TMDB_ID}`, outside, {
      getTitleSeason: seasonHandler({ 1: [missing(1, 1), missing(1, 2)] }),
    })

    await waitFor(() =>
      expect(episodeTitles()).toEqual(['1. Episode 1.1', '2. Episode 1.2']),
    )
    expect(screen.getByText('S1 E1')).toBeVisible()
    const header = screen.getByRole('button', {
      name: 'Request S1 E1',
    })
    await waitFor(() => expect(header).toBeEnabled())
    expect(
      within(episodeList()).getByRole('button', {
        name: 'Request episode 1',
      }),
    ).toBeEnabled()
  })

  it('opens the first season again on another outside series', async () => {
    const { router } = renderCinema({
      initialPath: `/title/series/${TMDB_ID}`,
      cinemaHandlers: {
        getTitle: (request) => {
          const tmdbId =
            request.title.case === 'tmdb' ? request.title.value.tmdbId : 0
          return outsideTitle(
            CatalogKind.SERIES,
            tmdbId,
            { title: `Series ${tmdbId}` },
            { seasons: summaries(1, 2) },
          )
        },
        getTitleSeason: seasonHandler({
          1: [missing(1, 1)],
          2: [missing(2, 1)],
        }),
      },
      sourcesHandlers: {
        getRequestStatuses: () => create(GetRequestStatusesResponseSchema),
        listMyRequests: () => create(ListMyRequestsResponseSchema),
        checkRequestable: checkHandler(() => true),
      },
    })

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: `Series ${TMDB_ID}`,
      }),
    ).toBeInTheDocument()
    void router.navigate({
      to: '/title/$kind/$tmdbId',
      params: { kind: 'series', tmdbId: '1399' },
    })
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Series 1399' }),
    ).toBeInTheDocument()
    await pickSeason('Season 2')
    await waitFor(() => expect(episodeTitles()).toEqual(['1. Episode 2.1']))

    // The first series is cached, so its page renders at once without a spinner in between.
    void router.navigate({
      to: '/title/$kind/$tmdbId',
      params: { kind: 'series', tmdbId: String(TMDB_ID) },
    })
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: `Series ${TMDB_ID}`,
      }),
    ).toBeInTheDocument()
    await waitFor(() => expect(episodeTitles()).toEqual(['1. Episode 1.1']))
  })

  it('skips episodes no source has, and says Not available once none can be requested', async () => {
    const { unmount } = renderPage(
      `/title/series/${TMDB_ID}`,
      outside,
      { getTitleSeason: seasonHandler({ 1: [missing(1, 1), missing(1, 2)] }) },
      { checkRequestable: checkHandler((episode) => episode === 2) },
    )

    expect(await screen.findByText('S1 E2')).toBeVisible()
    unmount()

    renderPage(
      `/title/series/${TMDB_ID}`,
      outside,
      { getTitleSeason: seasonHandler({ 1: [missing(1, 1), missing(1, 2)] }) },
      { checkRequestable: checkHandler(() => false) },
    )

    await waitFor(() =>
      expect(screen.getAllByTestId('not-available')).toHaveLength(3),
    )
    expect(screen.queryByText(/^S1 E/)).toBeNull()
  })

  it('shows Requested for an outside series until its season loads', async () => {
    renderPage(
      `/title/series/${TMDB_ID}`,
      outsideTitle(
        CatalogKind.SERIES,
        TMDB_ID,
        { title: 'Severance' },
        { seasons: summaries(1), state: TitleState.REQUESTED },
      ),
      { getTitleSeason: () => new Promise<never>(() => {}) },
    )

    expect(await screen.findByText('Requested')).toBeVisible()
  })
})
