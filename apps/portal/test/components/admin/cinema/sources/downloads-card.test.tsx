import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromMs } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  ListMediaFilesResponseSchema,
  SearchCatalogResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelDownloadJobResponseSchema,
  CopyKind,
  CopyQueueStep,
  DownloadJobKind,
  DownloadJobSchema,
  DownloadJobStatus,
  DownloadStep,
  GetDownloadJobEventsResponseSchema,
  ListDownloadJobsResponseSchema,
  ListQueuedDownloadJobsResponseSchema,
  ListSourcesResponseSchema,
  QualityPreset,
  RequestMode,
  RequestPriority,
  SavingPhase,
  WatchDownloadStatsResponseSchema,
  type CancelDownloadJobRequest,
  type DownloadJobEventSchema,
  type ListDownloadJobsRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const GIB = 1024n * 1024n * 1024n
const MIB = 1024n * 1024n
const T0 = Date.UTC(2026, 11, 3, 20, 0, 0)

type JobInit = MessageInitShape<typeof DownloadJobSchema>
type EventInit = MessageInitShape<typeof DownloadJobEventSchema>
type StatsInit = MessageInitShape<typeof WatchDownloadStatsResponseSchema>

const DOWNLOADER = {
  vpnCountry: 'Netherlands',
  vpnServer: 'Amsterdam',
  publicIp: '185.65.134.10',
  diskTotalBytes: 500n * GIB,
  diskFreeBytes: 120n * GIB,
  diskUnwrittenBytes: 3n * GIB,
  diskFloorBytes: 10n * GIB,
  slotsInUse: 1,
  slotCount: 6,
  conversionsRunning: 1,
  conversionsWaiting: 2,
  oldestConversionWaitSeconds: 95,
}

function arrivalLive(bytesPerSecond: bigint, secondsLeft: number) {
  return {
    jobId: 'job-arrival',
    stats: {
      bytesPerSecond,
      averageBytesPerSecond: 3n * MIB,
      secondsLeft,
      swarm: {
        piecesDone: 120,
        piecesTotal: 800,
        connectedSeeders: 9,
        activePeers: 14,
        knownPeers: 60,
        peersShared: true,
      },
    },
    speedHistory: { bytesPerSecond: [2n * MIB, 4n * MIB] },
  }
}

const DOWNLOADING: JobInit = {
  id: 'job-arrival',
  target: { target: { case: 'tmdbMovieId', value: 329865 } },
  displayTitle: 'Arrival (2016)',
  priority: RequestPriority.HIGH,
  status: DownloadJobStatus.DOWNLOADING,
  step: DownloadStep.DOWNLOADING,
  candidates: [
    { sourceId: 'src-alpha', sourceName: 'Alpha', streamTitle: 'Arrival 720p' },
    {
      sourceId: 'src-beta',
      sourceName: 'Beta',
      streamTitle: 'Arrival 1080p WEB',
      resolutionHeight: 1080,
      seeders: 42,
    },
  ],
  attempts: 1,
  downloadedBytes: GIB,
  totalBytes: 4n * GIB,
  error: 'no peers after 10 minutes',
  createdAt: timestampFromMs(T0),
  kind: DownloadJobKind.REQUEST,
  mode: RequestMode.ASAP,
  audioLanguage: 'en',
  requestedAudioLanguage: 'hi',
  requesterNames: ['Ada'],
  targetPreset: QualityPreset.QUALITY_PRESET_PLAY_NOW,
}

const QUEUED: JobInit = {
  id: 'job-dune',
  target: {
    target: {
      case: 'episode',
      value: { tmdbSeriesId: 90210, seasonNumber: 1, episodeNumber: 2 },
    },
  },
  displayTitle: 'Dune S01E02',
  priority: RequestPriority.MEDIUM,
  status: DownloadJobStatus.QUEUED,
  createdAt: timestampFromMs(T0 + 2000),
}

const QUEUED_PLAY_NOW: JobInit = {
  id: 'job-andor',
  target: {
    target: {
      case: 'episode',
      value: { tmdbSeriesId: 83867, seasonNumber: 1, episodeNumber: 1 },
    },
  },
  displayTitle: 'Andor S01E01',
  priority: RequestPriority.HIGH,
  status: DownloadJobStatus.QUEUED,
  createdAt: timestampFromMs(T0 + 4000),
}

const READY: JobInit = {
  id: 'job-heat',
  displayTitle: 'Heat (1995)',
  priority: RequestPriority.LOW,
  status: DownloadJobStatus.READY,
  candidates: [
    { sourceId: 'src-alpha', sourceName: 'Alpha', streamTitle: 'Heat 1080p' },
  ],
  downloadedBytes: 2n * GIB,
  totalBytes: 2n * GIB,
  createdAt: timestampFromMs(T0 - 5000),
}

const SECOND_PAGE_TOKEN = 'page-2'

function renderDownloads(
  options: {
    jobs?: JobInit[]
    /** The first history page when it differs from jobs, as when newer jobs fill it. */
    history?: JobInit[]
    /** Jobs on a second history page, which gives the first page a next token. */
    secondPage?: JobInit[]
    eventsByJobId?: Record<string, EventInit[]>
    cancelError?: ConnectError
    /** What the live stats stream sends each second; change it to move the stream on. */
    stats?: StatsInit
  } = {},
) {
  const stream = {
    message: options.stats ?? { downloader: DOWNLOADER },
    opens: 0,
    // When set, the server ends each stream after one message, as at its 5 minute limit.
    closing: false,
    // When set, the server fails every open.
    down: false,
  }
  let jobs = options.jobs ?? [DOWNLOADING, QUEUED, READY]
  const eventsByJobId = options.eventsByJobId ?? {}
  const calls = {
    list: [] as ListDownloadJobsRequest[],
    queued: 0,
    cancel: [] as CancelDownloadJobRequest[],
    stream,
  }
  renderPortal({
    initialPath: '/admin/cinema?tab=downloads',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
      searchCatalog: (req) => {
        if (req.query === 'Arrival') {
          return create(SearchCatalogResponseSchema, {
            results: [
              {
                tmdbId: 329865,
                kind: CatalogKind.MOVIE,
                title: 'Arrival',
                releaseYear: 2016,
                posterUrl: 'https://img.example/arrival-poster.jpg',
                backdropUrl: 'https://img.example/arrival-backdrop.jpg',
              },
            ],
          })
        }
        return create(SearchCatalogResponseSchema, {})
      },
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      listDownloadJobs: (req) => {
        calls.list.push(req)
        if (req.query === 'boom') {
          throw new ConnectError('history down', Code.Unavailable)
        }
        if (req.statuses.length > 0) {
          return create(ListDownloadJobsResponseSchema, {
            jobs: jobs.filter(
              (job) => job.status && req.statuses.includes(job.status),
            ),
          })
        }
        if (req.pageToken === SECOND_PAGE_TOKEN) {
          return create(ListDownloadJobsResponseSchema, {
            jobs: options.secondPage ?? [],
          })
        }
        return create(ListDownloadJobsResponseSchema, {
          jobs: options.history ?? jobs,
          nextPageToken: options.secondPage ? SECOND_PAGE_TOKEN : '',
        })
      },
      listQueuedDownloadJobs: () => {
        calls.queued += 1
        return create(ListQueuedDownloadJobsResponseSchema, {
          jobs: jobs.filter((job) => job.status === DownloadJobStatus.QUEUED),
        })
      },
      getDownloadJobEvents: (req) =>
        create(GetDownloadJobEventsResponseSchema, {
          events: eventsByJobId[req.jobId] ?? [],
        }),
      async *watchDownloadStats(_req, ctx) {
        stream.opens += 1
        if (stream.down) {
          throw new ConnectError('down', Code.Unavailable)
        }
        // Sends only when the test changes the message, so quiet tests do not re-render each second.
        let sent: StatsInit | undefined
        while (!ctx.signal.aborted) {
          if (stream.message !== sent) {
            sent = stream.message
            yield create(WatchDownloadStatsResponseSchema, sent)
          }
          await new Promise((resolve) => setTimeout(resolve, 1_000))
          if (stream.closing) return
        }
      },
      cancelDownloadJob: (req) => {
        calls.cancel.push(req)
        if (options.cancelError) throw options.cancelError
        jobs = jobs.map((job) =>
          job.id === req.jobId
            ? { ...job, status: DownloadJobStatus.CANCELLED }
            : job,
        )
        return create(CancelDownloadJobResponseSchema, {
          job: jobs.find((job) => job.id === req.jobId),
        })
      },
    },
  })
  return calls
}

async function openHistoryTab() {
  fireEvent.click(await screen.findByRole('tab', { name: /History/ }))
}

function jobRow(title: string) {
  return screen.getByRole('row', { name: new RegExp(`^${title}`) })
}

async function confirmCancel(title: string) {
  fireEvent.click(screen.getByRole('button', { name: `Cancel ${title}` }))
  const dialog = await screen.findByRole('alertdialog', {
    name: `Cancel ${title}?`,
  })
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Cancel download' }),
  )
}

// The status filter's command list scrolls the active option into view, which jsdom lacks.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

describe('Cinema downloads card', () => {
  it('shows live worker slots, poster art, tier-list queue, and inspection dialogs', async () => {
    renderDownloads({
      jobs: [DOWNLOADING, QUEUED_PLAY_NOW, QUEUED, READY],
      eventsByJobId: {
        'job-arrival': [
          {
            id: '1',
            userName: 'Ada',
            details: {
              case: 'requested',
              value: {
                mode: RequestMode.WHEN_READY,
                priority: RequestPriority.HIGH,
              },
            },
          },
        ],
        'job-andor': [
          {
            id: '2',
            userName: 'Grace',
            details: {
              case: 'requested',
              value: {
                mode: RequestMode.ASAP,
                priority: RequestPriority.HIGH,
              },
            },
          },
        ],
      },
    })

    // Occupied slot with poster artwork and progress.
    const slot = await screen.findByRole('article', {
      name: 'Slot 1: Arrival (2016)',
    })
    expect(
      within(slot).getByText('Beta · 1080p · 42 seeds'),
    ).toBeInTheDocument()
    expect(
      within(slot).getByText(
        'Play now · Watchable floor · English (no Hindi release found) · Ada',
      ),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        within(slot).getByRole('img', { name: 'Arrival (2016)' }),
      ).toHaveAttribute('src', 'https://img.example/arrival-poster.jpg'),
    )

    // Tier S has the Play now job at #1, Tier B has the Medium Download job at #2.
    await waitFor(() => {
      const tierS = screen.getByLabelText('Tier S: Instant')
      expect(within(tierS).getByText('Andor S01E01')).toBeInTheDocument()
      expect(within(tierS).getByText('#1')).toBeInTheDocument()
    })
    const tierB = screen.getByLabelText('Tier B: Medium')
    expect(within(tierB).getByText('Dune S01E02')).toBeInTheDocument()
    expect(within(tierB).getByText('#2')).toBeInTheDocument()

    // Clicking Slot details opens the slot inspection dialog.
    fireEvent.click(
      screen.getByRole('button', { name: 'Slot details for Arrival (2016)' }),
    )
    const slotDialog = await screen.findByRole('dialog', {
      name: 'Arrival (2016)',
    })
    expect(within(slotDialog).getByText('Slot 1')).toBeInTheDocument()
    expect(
      within(slotDialog).getByText('Arrival 1080p WEB'),
    ).toBeInTheDocument()
    // The dialog says what the job is after and who asked for it.
    const request = within(slotDialog).getByLabelText('Request')
    expect(request).toHaveTextContent('TypePlay now')
    expect(request).toHaveTextContent('Quality targetWatchable floor')
    expect(request).toHaveTextContent('AudioEnglish (no Hindi release found)')
    expect(request).toHaveTextContent('Asked byAda')
    fireEvent.click(
      within(slotDialog).getAllByRole('button', { name: 'Close' })[0]!,
    )

    // Clicking Worker details opens the worker pool dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Worker details' }))
    const workerDialog = await screen.findByRole('dialog', {
      name: 'Downloader worker pool',
    })
    expect(within(workerDialog).getByText('1 / 6')).toBeInTheDocument()
    expect(within(workerDialog).getByText('2')).toBeInTheDocument()
  })

  it('shows re-downloads as their own tier, and a running one with its step and progress', async () => {
    renderDownloads({
      jobs: [
        { ...DOWNLOADING, kind: DownloadJobKind.REDOWNLOAD },
        { ...QUEUED, kind: DownloadJobKind.REDOWNLOAD },
      ],
    })

    const slot = await screen.findByRole('article', {
      name: 'Slot 1: Arrival (2016)',
    })
    expect(within(slot).getByText('E')).toBeInTheDocument()
    expect(within(slot).getByText('Downloading')).toBeInTheDocument()
    expect(within(slot).getByRole('progressbar')).toBeInTheDocument()

    await waitFor(() => {
      const tierE = screen.getByLabelText('Tier E: Re-downloads')
      expect(within(tierE).getByText('Dune S01E02')).toBeInTheDocument()
      expect(
        within(tierE).getByText('Automatic re-download'),
      ).toBeInTheDocument()
    })
  })

  it('keeps a running job in its slot when newer queued jobs fill the history page', async () => {
    const calls = renderDownloads({
      jobs: [DOWNLOADING, QUEUED],
      history: [QUEUED],
    })

    expect(
      await screen.findByRole('article', { name: 'Slot 1: Arrival (2016)' }),
    ).toBeInTheDocument()
    expect(calls.list.map((req) => req.statuses)).toEqual(
      expect.arrayContaining([[DownloadJobStatus.DOWNLOADING]]),
    )
    expect(calls.queued).toBeGreaterThan(0)
  })

  it('groups a long series queue into one card that opens to every episode in claim order', async () => {
    // The API lists the queue in claim order, which the Portal keeps.
    const queue: JobInit[] = Array.from({ length: 30 }, (_, index) => ({
      ...QUEUED,
      id: `job-dune-${index}`,
      target: {
        target: {
          case: 'episode' as const,
          value: {
            tmdbSeriesId: 90210,
            seasonNumber: 1,
            episodeNumber: index + 1,
          },
        },
      },
      displayTitle: `Dune S01E${String(index + 1).padStart(2, '0')}`,
      createdAt: timestampFromMs(T0 + (30 - index) * 1000),
    }))
    renderDownloads({ jobs: [DOWNLOADING, ...queue] })

    const card = await screen.findByRole('article', {
      name: 'Dune: 30 episodes queued',
    })
    expect(within(card).getByText('#1–30')).toBeInTheDocument()
    expect(within(card).getByText('S01E01 to S01E30')).toBeInTheDocument()
    // Closed, the card stands in for all thirty jobs.
    expect(
      screen.queryByRole('article', { name: /^Queue #/ }),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Episodes of Dune' }))
    const episodes = within(
      screen.getByRole('list', { name: 'Queued episodes of Dune' }),
    ).getAllByRole('article')
    expect(episodes).toHaveLength(30)
    expect(episodes[0]).toHaveAccessibleName('Queue #1: Dune S01E01')
    expect(episodes[29]).toHaveAccessibleName('Queue #30: Dune S01E30')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Dune S01E30' }))
    expect(
      await screen.findByRole('alertdialog', { name: 'Cancel Dune S01E30?' }),
    ).toBeInTheDocument()
  })

  it('marks an episode waiting for its torrent and shows the job behind it as next in line', async () => {
    renderDownloads({
      jobs: [
        DOWNLOADING,
        { ...QUEUED, waitingForTorrent: true },
        { ...READY, status: DownloadJobStatus.QUEUED },
      ],
    })

    const waiting = await screen.findByRole('article', {
      name: 'Queue #1: Dune S01E02',
    })
    expect(within(waiting).getByText('Waiting for torrent')).toBeInTheDocument()
    const nextUp = screen.getByText('Next in line').parentElement!
    expect(within(nextUp).getByText('Heat (1995)')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Queue details for Dune S01E02' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Dune S01E02' })
    expect(within(dialog).getByText('Waiting for torrent')).toBeInTheDocument()
  })

  it("gives only the first position when another title sits between a show's episodes", async () => {
    renderDownloads({
      jobs: [
        QUEUED,
        {
          ...READY,
          id: 'job-heat-queued',
          priority: RequestPriority.MEDIUM,
          status: DownloadJobStatus.QUEUED,
          createdAt: timestampFromMs(T0 + 3000),
        },
        {
          ...QUEUED,
          id: 'job-dune-3',
          displayTitle: 'Dune S01E03',
          createdAt: timestampFromMs(T0 + 4000),
        },
      ],
    })

    const card = await screen.findByRole('article', {
      name: 'Dune: 2 episodes queued',
    })
    expect(within(card).getByText('from #1')).toBeInTheDocument()
  })

  it('lists each job in the History tab with its request, priority, status, progress, source, attempts, and error', async () => {
    const calls = renderDownloads()
    await openHistoryTab()

    expect(await screen.findByText('Arrival (2016)')).toBeInTheDocument()
    expect(calls.list[0]?.pageToken).toBe('')

    const arrival = jobRow('Arrival')
    expect(within(arrival).getByText('Play now')).toBeInTheDocument()
    expect(
      within(arrival).getByText(
        'Watchable floor · English (no Hindi release found) · Ada',
      ),
    ).toBeInTheDocument()
    expect(within(arrival).getByText('High')).toBeInTheDocument()
    expect(within(arrival).getByText('Downloading')).toBeInTheDocument()
    expect(within(arrival).getByText('1 GB of 4 GB')).toBeInTheDocument()
    expect(
      within(arrival).getByRole('progressbar', {
        name: 'Arrival (2016) progress',
      }),
    ).toHaveAttribute('aria-valuenow', '25')
    // The second candidate is being tried after one failed attempt.
    expect(within(arrival).getByText('Beta')).toBeInTheDocument()
    expect(within(arrival).getByText('Arrival 1080p WEB')).toBeInTheDocument()
    expect(within(arrival).getByText('1')).toBeInTheDocument()
    expect(
      within(arrival).getByText('no peers after 10 minutes'),
    ).toBeInTheDocument()

    const dune = jobRow('Dune')
    expect(within(dune).getByText('Download')).toBeInTheDocument()
    expect(within(dune).getByText('Medium')).toBeInTheDocument()
    expect(within(dune).getByText('Queued')).toBeInTheDocument()
    expect(within(dune).getAllByText('—')).toHaveLength(3)

    const heat = jobRow('Heat')
    expect(within(heat).getByText('Ready')).toBeInTheDocument()
    expect(within(heat).getByText('Alpha')).toBeInTheDocument()
    expect(
      within(heat).queryByRole('button', { name: /^Cancel/ }),
    ).not.toBeInTheDocument()
  })

  it('opens the highlighted job from the full history view with Enter', async () => {
    renderDownloads()
    await openHistoryTab()
    await screen.findByText('Arrival (2016)')

    fireEvent.click(
      screen.getByRole('button', { name: 'Maximize Download history' }),
    )
    const view = await screen.findByRole('dialog', {
      name: 'Download history',
    })
    expect(
      within(view).getByRole('row', { name: /^Arrival/ }),
    ).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'Enter' })

    expect(
      await screen.findByRole('dialog', { name: 'Arrival (2016)' }),
    ).toBeInTheDocument()
  })

  it('counts active downloads in the header on every history page', async () => {
    renderDownloads({ jobs: [DOWNLOADING, QUEUED], secondPage: [READY] })
    expect(
      await screen.findByText('1 downloading · 1 waiting'),
    ).toBeInTheDocument()
    // The count comes from the active job lists, so older history pages never make it short.
    expect(
      screen.queryByText(/Active downloads counts/),
    ).not.toBeInTheDocument()

    await openHistoryTab()
    await screen.findByText('Arrival (2016)')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('Heat (1995)')).toBeInTheDocument()
    expect(screen.getByText('1 downloading · 1 waiting')).toBeInTheDocument()
  })

  it('searches download history on the server, from the first page', async () => {
    const calls = renderDownloads({
      jobs: [DOWNLOADING, QUEUED],
      secondPage: [READY],
    })
    await openHistoryTab()
    await screen.findByText('Arrival (2016)')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Heat (1995)')

    fireEvent.change(screen.getByLabelText('Search download titles'), {
      target: { value: 'arrival' },
    })
    await waitFor(() =>
      expect(calls.list.at(-1)).toMatchObject({
        query: 'arrival',
        pageToken: '',
      }),
    )
  })

  it('keeps the History search box after a failed search, so it can be cleared', async () => {
    renderDownloads()
    await openHistoryTab()
    await screen.findByText('Arrival (2016)')

    fireEvent.change(screen.getByLabelText('Search download titles'), {
      target: { value: 'boom' },
    })
    expect(await screen.findByText(/history down/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(await screen.findByText('Arrival (2016)')).toBeInTheDocument()
  })

  it('shows an empty state in History when there are no jobs', async () => {
    renderDownloads({ jobs: [] })
    await openHistoryTab()

    expect(await screen.findByText('No downloads yet.')).toBeInTheDocument()
  })

  it('cancels a job only after confirming', async () => {
    const calls = renderDownloads()
    await openHistoryTab()
    await screen.findByText('Arrival (2016)')

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel Arrival (2016)' }),
    )
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Cancel Arrival (2016)?',
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
    )
    expect(calls.cancel).toHaveLength(0)

    await confirmCancel('Arrival (2016)')

    expect(
      await screen.findByText('Cancelled Arrival (2016).'),
    ).toBeInTheDocument()
    expect(calls.cancel[0]?.jobId).toBe('job-arrival')
    await waitFor(() =>
      expect(
        within(jobRow('Arrival')).getByText('Cancelled'),
      ).toBeInTheDocument(),
    )
    expect(
      screen.queryByRole('button', { name: 'Cancel Arrival (2016)' }),
    ).not.toBeInTheDocument()
  })

  it('shows the reason when a cancel fails', async () => {
    renderDownloads({
      cancelError: new ConnectError(
        'job is already ready',
        Code.FailedPrecondition,
      ),
    })
    await openHistoryTab()
    await screen.findByText('Dune S01E02')

    await confirmCancel('Dune S01E02')

    expect(
      await screen.findByText('Could not cancel Dune S01E02.'),
    ).toBeInTheDocument()
    expect(await screen.findByText('job is already ready')).toBeInTheDocument()
  })

  it('filters the listed jobs by status', async () => {
    renderDownloads()
    await openHistoryTab()
    await screen.findByText('Arrival (2016)')

    const card = screen
      .getByText('Downloads', { selector: '[data-slot="card-title"]' })
      .closest<HTMLElement>('[data-slot="card"]')!
    // The first Status button is the filter; the second is the column sort header.
    fireEvent.click(within(card).getAllByRole('button', { name: 'Status' })[0]!)
    fireEvent.click(await screen.findByRole('option', { name: /Queued/ }))

    await waitFor(() =>
      expect(screen.queryByText('Arrival (2016)')).not.toBeInTheDocument(),
    )
    expect(screen.getByText('Dune S01E02')).toBeInTheDocument()
    expect(screen.queryByText('Heat (1995)')).not.toBeInTheDocument()
  })
})

describe('Live download stats', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function advance(ms: number) {
    await act(() => vi.advanceTimersByTimeAsync(ms))
  }

  it('shows downloader health and slot speed, updating each second from one stream', async () => {
    const calls = renderDownloads({
      stats: { jobs: [arrivalLive(4n * MIB, 180)], downloader: DOWNLOADER },
    })

    const workers = await screen.findByRole('region', {
      name: 'Downloader workers',
    })
    expect(await within(workers).findByText('1 of 6')).toBeInTheDocument()
    expect(within(workers).getByText('Working')).toBeInTheDocument()
    expect(
      within(workers).getByText('Netherlands · Amsterdam'),
    ).toBeInTheDocument()
    expect(within(workers).getByText('185.65.134.10')).toBeInTheDocument()
    expect(
      within(workers).getByText('120 GB free of 500 GB'),
    ).toBeInTheDocument()
    expect(
      within(workers).getByText('3 GB held for running jobs · 10 GB floor'),
    ).toBeInTheDocument()
    expect(
      within(workers).getByText('1 running · 2 waiting'),
    ).toBeInTheDocument()
    expect(within(workers).getByText('Oldest waited 1 min')).toBeInTheDocument()

    const slot = within(workers).getByRole('article', {
      name: 'Slot 1: Arrival (2016)',
    })
    expect(within(slot).getByText('4 MB/s · 3 min left')).toBeInTheDocument()

    calls.stream.message = {
      jobs: [arrivalLive(5n * MIB, 30)],
      downloader: { ...DOWNLOADER, slotsInUse: 2 },
    }
    await advance(1_000)
    await waitFor(() =>
      expect(
        within(slot).getByText('5 MB/s · Under 1 min left'),
      ).toBeInTheDocument(),
    )
    expect(within(workers).getByText('2 of 6')).toBeInTheDocument()

    // The job sheet reads the same stream rather than opening its own.
    fireEvent.click(
      within(slot).getByRole('button', { name: 'Timeline for Arrival (2016)' }),
    )
    const sheet = await screen.findByRole('dialog', { name: 'Arrival (2016)' })
    const live = within(sheet).getByRole('region', { name: 'Live' })
    expect(within(live).getByText('5 MB/s')).toBeInTheDocument()
    expect(within(live).getByText('Under 1 min left')).toBeInTheDocument()
    await advance(5_000)
    expect(calls.stream.opens).toBe(1)
  })

  it('shows a converting job by its percent and time left, and by its step without them', async () => {
    const converting = {
      jobId: 'job-arrival',
      conversion: { percent: 42, secondsLeft: 3_900 },
    }
    const calls = renderDownloads({
      jobs: [
        {
          ...DOWNLOADING,
          step: DownloadStep.CONVERTING,
          downloadedBytes: 4n * GIB,
        },
      ],
      stats: { jobs: [converting], downloader: DOWNLOADER },
    })

    const slot = await screen.findByRole('article', {
      name: 'Slot 1: Arrival (2016)',
    })
    await waitFor(() =>
      expect(within(slot).getByText('42%')).toBeInTheDocument(),
    )
    expect(within(slot).getAllByText('Converting')).toHaveLength(2)
    expect(within(slot).getByText('1 h 15 min left')).toBeInTheDocument()
    expect(within(slot).getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '42',
    )

    fireEvent.click(
      within(slot).getByRole('button', {
        name: 'Slot details for Arrival (2016)',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: /Arrival \(2016\)/,
    })
    expect(
      within(dialog).getByText('Converting · 1 h 15 min left'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('42.0%')).toBeInTheDocument()
    fireEvent.keyDown(dialog, { key: 'Escape' })

    // A conversion that reports no progress, such as one of unknown length, shows its step
    // and no percent rather than the finished download's.
    calls.stream.message = { jobs: [], downloader: DOWNLOADER }
    await advance(1_000)
    await waitFor(() =>
      expect(within(slot).queryByText('42%')).not.toBeInTheDocument(),
    )
    expect(within(slot).getAllByText('Converting')).toHaveLength(2)
    expect(within(slot).getByText('—')).toBeInTheDocument()
    expect(within(slot).queryByText(/left$/)).not.toBeInTheDocument()
  })

  it('lists copy work by title, with upgrades there and not in a slot', async () => {
    const upgrade: JobInit = {
      ...DOWNLOADING,
      id: 'job-dune',
      displayTitle: 'Dune (2021)',
      kind: DownloadJobKind.UPGRADE,
      step: DownloadStep.WAITING_FOR_COPIES,
    }
    const encoding = (
      kind: CopyKind,
      value: { percent: number; secondsLeft?: number },
    ) => ({ kind, state: { case: 'encoding' as const, value } })
    const made = (kind: CopyKind) => ({
      kind,
      state: { case: 'made' as const, value: {} },
    })
    const speed = { percent: 42, secondsLeft: 3_900 }
    const calls = renderDownloads({
      jobs: [DOWNLOADING, upgrade, READY],
      stats: {
        downloader: {
          ...DOWNLOADER,
          copyQueue: [
            {
              jobId: 'job-heat',
              displayTitle: 'Heat (1995)',
              step: CopyQueueStep.ENCODING,
              files: [
                made(CopyKind.H264_720P),
                encoding(CopyKind.HEVC_4K, speed),
                encoding(CopyKind.HEVC_1080P, speed),
              ],
            },
            {
              jobId: 'job-dune',
              displayTitle: 'Dune (2021)',
              step: CopyQueueStep.WAITING,
              files: [
                encoding(CopyKind.H264_1080P, { percent: 35 }),
                { kind: CopyKind.HEVC_4K },
              ],
            },
            {
              jobId: 'job-alien',
              displayTitle: 'Alien (1979)',
              step: CopyQueueStep.WAITING,
              files: [
                { kind: CopyKind.H264_1080P },
                { kind: CopyKind.HEVC_4K },
              ],
            },
          ],
        },
      },
    })

    const copies = await screen.findByRole('region', { name: 'Quality copies' })
    const heat = await within(copies).findByRole('listitem', {
      name: 'Heat (1995)',
    })
    expect(within(copies).getByText('3 titles')).toBeInTheDocument()
    expect(within(heat).getByText('Making copies')).toBeInTheDocument()
    const file = (title: HTMLElement, name: string) =>
      within(within(title).getByRole('listitem', { name }))
    expect(file(heat, '720p').getByText(/Made/)).toBeVisible()
    expect(
      file(heat, '720p').queryByRole('progressbar'),
    ).not.toBeInTheDocument()
    // One encode makes both, so they share a bar.
    const encode = file(heat, '4K HEVC, 1080p HEVC')
    expect(encode.getByText(/Making/)).toBeVisible()
    expect(encode.getByText(/1 h 15 min left/)).toBeVisible()
    expect(encode.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '42',
    )
    // A new title is in the library already, so there is no job to open or cancel.
    expect(within(heat).queryByRole('button')).not.toBeInTheDocument()

    const dune = within(copies).getByRole('listitem', { name: 'Dune (2021)' })
    expect(within(dune).getByText('Waiting')).toBeInTheDocument()
    expect(within(dune).getByText('Automatic upgrade')).toBeInTheDocument()
    // A pause keeps how far its copies are.
    expect(file(dune, '1080p').getByText(/Waiting/)).toBeVisible()
    expect(file(dune, '1080p').getByText('35%')).toBeVisible()
    // A copy whose encode has not started has a bar and no number.
    expect(file(dune, '4K HEVC').getByText(/Waiting/)).toBeVisible()
    expect(file(dune, '4K HEVC').getByRole('progressbar')).not.toHaveAttribute(
      'aria-valuenow',
    )
    expect(file(dune, '4K HEVC').queryByText(/%/)).not.toBeInTheDocument()

    // A title that has not started is one short line.
    const alien = within(copies).getByRole('listitem', { name: 'Alien (1979)' })
    expect(within(alien).getByText('1080p, 4K HEVC')).toBeInTheDocument()
    expect(within(alien).queryByRole('progressbar')).not.toBeInTheDocument()

    expect(screen.getAllByText('Dune (2021)')).toHaveLength(1)
    expect(
      screen.getByRole('article', { name: 'Slot 1: Arrival (2016)' }),
    ).toBeInTheDocument()
    expect(screen.getAllByText('Idle')).toHaveLength(5)

    // Each file it stores has a bar of its own.
    calls.stream.message = {
      downloader: {
        ...DOWNLOADER,
        copyQueue: [
          {
            jobId: 'job-dune',
            displayTitle: 'Dune (2021)',
            step: CopyQueueStep.SAVING,
            files: [
              { state: { case: 'storedInMs', value: 252_000 } },
              {
                kind: CopyKind.H264_1080P,
                state: {
                  case: 'saving',
                  value: {
                    phase: SavingPhase.UPLOADING,
                    doneBytes: 3n * GIB,
                    totalBytes: 12n * GIB,
                    bytesPerSecond: 50n * MIB,
                    secondsLeft: 240,
                  },
                },
              },
              made(CopyKind.H264_720P),
              made(CopyKind.H264_480P),
            ],
          },
          // Its H.264 encode failed after one copy was stored, so both encodes wait.
          {
            jobId: 'job-alien',
            displayTitle: 'Alien (1979)',
            step: CopyQueueStep.WAITING,
            files: [
              {
                kind: CopyKind.H264_1080P,
                state: { case: 'storedInMs', value: 95_000 },
              },
              { kind: CopyKind.H264_720P },
              { kind: CopyKind.H264_480P },
              { kind: CopyKind.HEVC_4K },
              { kind: CopyKind.HEVC_1080P },
            ],
          },
        ],
      },
    }
    await advance(1_000)
    expect(await within(dune).findByText('Saving')).toBeInTheDocument()
    expect(
      file(dune, 'Original').getByText(/Stored in 4 min 12 s/),
    ).toBeVisible()
    expect(
      file(dune, 'Original').queryByRole('progressbar'),
    ).not.toBeInTheDocument()
    expect(
      file(dune, '1080p').getByText(/Uploading 3 GB of 12 GB/),
    ).toBeVisible()
    expect(file(dune, '1080p').getByText(/50 MB\/s · 4 min left/)).toBeVisible()
    expect(file(dune, '1080p').getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '25',
    )
    // Made copies are saved one by one, so each has its own row again.
    expect(file(dune, '720p').getByText(/Made/)).toBeVisible()
    expect(file(dune, '480p').getByText(/Made/)).toBeVisible()
    // Copies that wait for different encodes do not share a row.
    const alienNow = within(copies).getByRole('listitem', {
      name: 'Alien (1979)',
    })
    expect(file(alienNow, '720p, 480p').getByText(/Waiting/)).toBeVisible()
    expect(
      file(alienNow, '4K HEVC, 1080p HEVC').getByText(/Waiting/),
    ).toBeVisible()
    expect(heat).not.toBeInTheDocument()

    fireEvent.click(
      within(dune).getByRole('button', { name: 'Cancel Dune (2021)' }),
    )
    expect(
      await screen.findByRole('alertdialog', { name: 'Cancel Dune (2021)?' }),
    ).toBeInTheDocument()
  })

  it.each([
    [DownloadStep.COPYING, 'Making quality copies'],
    [DownloadStep.WAITING_FOR_COPIES, 'Waiting to make copies'],
  ])(
    'keeps an upgrade at step %s in the copies list while the downloader is unknown',
    async (step, label) => {
      renderDownloads({
        jobs: [
          {
            ...DOWNLOADING,
            kind: DownloadJobKind.UPGRADE,
            step,
          },
        ],
        stats: {},
      })
      const row = await screen.findByRole('listitem', {
        name: 'Arrival (2016)',
      })
      expect(within(row).getByText(label)).toBeInTheDocument()
      expect(
        screen.queryByRole('article', { name: /Arrival/ }),
      ).not.toBeInTheDocument()
    },
  )

  it('keeps a new title that downloads again in its slot while its old copies are made', async () => {
    renderDownloads({
      jobs: [DOWNLOADING],
      stats: {
        downloader: {
          ...DOWNLOADER,
          copyQueue: [
            {
              jobId: 'job-arrival',
              displayTitle: 'Arrival (2016)',
              step: CopyQueueStep.ENCODING,
              files: [{ kind: CopyKind.H264_720P }],
            },
          ],
        },
      },
    })
    const row = await screen.findByRole('listitem', { name: 'Arrival (2016)' })
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
    expect(
      screen.getByRole('article', { name: 'Slot 1: Arrival (2016)' }),
    ).toBeInTheDocument()
  })

  it('lists a job with two entries once', async () => {
    const entry = {
      jobId: 'job-heat',
      displayTitle: 'Heat (1995)',
      files: [{ kind: CopyKind.H264_720P }],
    }
    renderDownloads({
      stats: {
        downloader: {
          ...DOWNLOADER,
          copyQueue: [
            { ...entry, step: CopyQueueStep.ENCODING },
            { ...entry, step: CopyQueueStep.WAITING },
          ],
        },
      },
    })
    const row = await screen.findByRole('listitem', { name: 'Heat (1995)' })
    expect(within(row).getByText('Making copies')).toBeInTheDocument()
    expect(screen.getByText('1 title')).toBeInTheDocument()
  })

  it('says when no title waits for copies', async () => {
    renderDownloads()
    expect(
      await screen.findByText('No titles are waiting for copies.'),
    ).toBeInTheDocument()
  })

  it('shows the downloader as unknown when it has not reported', async () => {
    renderDownloads({ stats: {} })

    const workers = await screen.findByRole('region', {
      name: 'Downloader workers',
    })
    expect(await within(workers).findByText('Unknown')).toBeInTheDocument()
    expect(within(workers).getAllByText('—')).toHaveLength(4)
    // The grid keeps its default size until the downloader reports one.
    expect(within(workers).getAllByText(/^Slot \d$/)).toHaveLength(6)

    fireEvent.click(screen.getByRole('button', { name: 'Worker details' }))
    const workerDialog = await screen.findByRole('dialog', {
      name: 'Downloader worker pool',
    })
    expect(
      within(workerDialog).getByText(
        'The downloader has not reported in the last 30 seconds.',
      ),
    ).toBeInTheDocument()
  })

  it('reopens the stream when the server closes it', async () => {
    const calls = renderDownloads()
    await screen.findByText('1 of 6')
    expect(calls.stream.opens).toBe(1)

    calls.stream.closing = true
    await advance(1_000)
    await waitFor(() => expect(calls.stream.opens).toBeGreaterThan(1))
    calls.stream.closing = false
    calls.stream.message = { downloader: { ...DOWNLOADER, slotsInUse: 3 } }
    expect(await screen.findByText('3 of 6')).toBeInTheDocument()
  })

  it('shows the downloader as unknown while the stream is down and recovers', async () => {
    const calls = renderDownloads()
    const workers = await screen.findByRole('region', {
      name: 'Downloader workers',
    })
    expect(await within(workers).findByText('1 of 6')).toBeInTheDocument()

    calls.stream.down = true
    calls.stream.closing = true
    await advance(1_000)
    expect(await within(workers).findByText('Unknown')).toBeInTheDocument()

    calls.stream.down = false
    calls.stream.closing = false
    await advance(5_000)
    expect(await within(workers).findByText('1 of 6')).toBeInTheDocument()
  })
})
