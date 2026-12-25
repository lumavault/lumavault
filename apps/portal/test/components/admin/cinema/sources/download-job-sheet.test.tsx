import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromMs } from '@bufbuild/protobuf/wkt'
import { ListMediaFilesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CandidateDropReason,
  CandidateOutcome,
  CopyKind,
  DownloadJobKind,
  DownloadJobStatus,
  DownloadStep,
  FileChoiceReason,
  GetDownloadJobEventsResponseSchema,
  ListCandidatesResponseSchema,
  ListDownloadJobsResponseSchema,
  ListQueuedDownloadJobsResponseSchema,
  ListSourcesResponseSchema,
  QualityPreset,
  RequestMode,
  RequestPriority,
  SourceTransport,
  WatchDownloadStatsResponseSchema,
  type DownloadJobEventSchema,
  type GetDownloadJobEventsRequest,
  type ListCandidatesRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

type EventInit = MessageInitShape<typeof DownloadJobEventSchema>

const T0 = Date.UTC(2026, 11, 3, 20, 0, 0)
const VIEWER = { userId: 'user-ada', userName: 'Ada' }

function offer(title: string, rank?: number, belowSizeFloor = false) {
  return {
    candidate: {
      sourceId: 'src-alpha',
      sourceName: 'Alpha',
      streamTitle: title,
      transport: SourceTransport.BITTORRENT,
      resolutionHeight: 1080,
      sizeBytes: 4_000_000_000n,
      seeders: 40,
    },
    verdict:
      rank === undefined
        ? {
            outcome: CandidateOutcome.DROPPED,
            dropReason: CandidateDropReason.RELEASE_TYPE,
          }
        : { outcome: CandidateOutcome.KEPT, rank, belowSizeFloor },
  }
}

// A Play now job: a race won by the third offer, which then failed, and the first offer
// finishing from the second slot.
const EVENTS: [number, EventInit['details'], typeof VIEWER?][] = [
  [
    0,
    {
      case: 'requested',
      value: { mode: RequestMode.ASAP, priority: RequestPriority.HIGH },
    },
    VIEWER,
  ],
  [
    1,
    {
      case: 'ranked',
      value: {
        mode: RequestMode.ASAP,
        candidates: [
          offer('Arrival A', 0),
          offer('Arrival B', 1),
          offer('Arrival C', 2),
          offer('Arrival CAM'),
        ],
      },
    },
  ],
  [2, { case: 'claimed', value: {} }],
  [2, { case: 'stepChanged', value: { step: DownloadStep.CONNECTING } }],
  [
    6,
    {
      case: 'raceFinished',
      value: {
        winnerIndex: 2,
        racers: [
          { candidateIndex: 0, downloadedBytes: 0n, error: 'no peers' },
          { candidateIndex: 1, downloadedBytes: 1_000_000n },
          {
            candidateIndex: 2,
            downloadedBytes: 8_000_000n,
            firstByteMs: 900,
            bytesPerSecond: 2_000_000n,
          },
        ],
      },
    },
  ],
  [
    6,
    {
      case: 'fileChosen',
      value: {
        choice: {
          candidateIndex: 2,
          files: [
            { index: 0, path: 'Sample/sample.mkv', sizeBytes: 50_000_000n },
            { index: 1, path: 'Arrival.2016.mkv', sizeBytes: 4_000_000_000n },
          ],
          chosenIndex: 1,
          reason: FileChoiceReason.LARGEST_VIDEO,
        },
      },
    },
  ],
  [6, { case: 'stepChanged', value: { step: DownloadStep.DOWNLOADING } }],
  [
    8,
    { case: 'stepChanged', value: { step: DownloadStep.PREPARING_PLAYBACK } },
  ],
  [10, { case: 'servingStarted', value: {} }],
  [13, { case: 'firstFrame', value: { firstFrameMs: 2500 } }, VIEWER],
  [
    15,
    {
      case: 'buffering',
      value: { spell: { positionSeconds: 75, durationMs: 1500 } },
    },
    VIEWER,
  ],
  [
    18,
    {
      case: 'buffering',
      value: {
        spell: { positionSeconds: 600, durationMs: 500, afterSeek: true },
      },
    },
    VIEWER,
  ],
  [
    20,
    {
      case: 'attemptFailed',
      value: {
        candidateIndex: 0,
        step: DownloadStep.PREPARING_PLAYBACK,
        error: 'torrent lost its peers',
      },
    },
  ],
  [
    20,
    {
      case: 'requeued',
      value: { leaseExpirations: 1, maxLeaseExpirations: 3 },
    },
  ],
  [21, { case: 'claimed', value: {} }],
  [21, { case: 'attemptStarted', value: { candidateIndex: 1 } }],
  [22, { case: 'stepChanged', value: { step: DownloadStep.DOWNLOADING } }],
  [30, { case: 'copyStarted', value: { kind: CopyKind.HEVC_4K } }],
  [40, { case: 'stepChanged', value: { step: DownloadStep.SAVING } }],
  [45, { case: 'finished', value: { candidateIndex: 1 } }],
]

// An upgrade is queued already ranked, so its log has no requested or ranked event.
const UPGRADE_EVENTS: typeof EVENTS = [
  [0, { case: 'claimed', value: {} }],
  [1, { case: 'attemptStarted', value: { candidateIndex: 0 } }],
  [40, { case: 'finished', value: { candidateIndex: 0 } }],
]

function renderJob(kind = DownloadJobKind.REQUEST) {
  const events = kind === DownloadJobKind.REQUEST ? EVENTS : UPGRADE_EVENTS
  const calls = {
    events: [] as GetDownloadJobEventsRequest[],
    candidates: [] as ListCandidatesRequest[],
  }
  renderPortal({
    initialPath: '/admin/cinema?tab=downloads',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      listQueuedDownloadJobs: () =>
        create(ListQueuedDownloadJobsResponseSchema, {}),
      listDownloadJobs: () =>
        create(ListDownloadJobsResponseSchema, {
          jobs: [
            {
              id: 'job-arrival',
              target: { target: { case: 'tmdbMovieId', value: 329865 } },
              displayTitle: 'Arrival (2016)',
              priority: RequestPriority.HIGH,
              status: DownloadJobStatus.READY,
              kind,
              mode:
                kind === DownloadJobKind.REQUEST
                  ? RequestMode.ASAP
                  : RequestMode.UNSPECIFIED,
              originalLanguage: 'en',
              requesterNames: kind === DownloadJobKind.REQUEST ? ['Ada'] : [],
              targetPreset:
                kind === DownloadJobKind.REQUEST
                  ? QualityPreset.QUALITY_PRESET_PLAY_NOW
                  : QualityPreset.QUALITY_PRESET_4K,
              attempts: 1,
              downloadedBytes: 4_000_000_000n,
              totalBytes: 4_000_000_000n,
              createdAt: timestampFromMs(T0),
            },
          ],
        }),
      getDownloadJobEvents: (req) => {
        calls.events.push(req)
        return create(GetDownloadJobEventsResponseSchema, {
          events: events.map(([seconds, details, extra], i) => ({
            id: String(i + 1),
            occurredAt: timestampFromMs(T0 + seconds * 1000),
            details,
            ...extra,
          })),
        })
      },
      listCandidates: (req) => {
        calls.candidates.push(req)
        return create(ListCandidatesResponseSchema, {
          candidates: [
            offer('Arrival D', 0),
            offer('Arrival Small', 1, true),
            offer('Arrival TS'),
          ],
        })
      },
    },
  })
  return calls
}

async function openJob() {
  fireEvent.click(await screen.findByRole('tab', { name: /History/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Arrival (2016)' }))
  return screen.findByRole('dialog', { name: 'Arrival (2016)' })
}

async function pickRules(section: HTMLElement, name: string) {
  fireEvent.click(within(section).getByLabelText('Ranking rules'))
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerDown(option)
  fireEvent.mouseDown(option)
  fireEvent.pointerUp(option)
  fireEvent.click(option)
  await waitFor(() =>
    expect(within(section).getByLabelText('Ranking rules')).toHaveTextContent(
      name,
    ),
  )
}

// Opens one of the sheet's folded sections and returns it.
async function openSection(sheet: HTMLElement, name: string) {
  fireEvent.click(await within(sheet).findByRole('button', { name }))
  return within(sheet).findByRole('region', { name })
}

// Unfolds an offer's steps. The fold's button carries the offer's wall time.
async function offerTimings(sheet: HTMLElement, title: string, total: string) {
  const fold = within(sheet).getByRole('button', {
    name: new RegExp(`^${title}\\s*${total}$`),
  })
  fireEvent.click(fold)
  return within(sheet).findByLabelText(title, { selector: 'dl' })
}

// Unfolds the details of a timeline event.
function openEvent(timeline: HTMLElement, title: RegExp) {
  fireEvent.click(within(timeline).getByRole('button', { name: title }))
}

function timing(sheet: HTMLElement, label: string) {
  const term = within(sheet).getByText(label, { selector: 'dt' })
  return term.nextElementSibling?.textContent
}

describe('Download job sheet', () => {
  it('shows a job with its ranked, race, file-chosen, and viewing events and its timings', async () => {
    const calls = renderJob()
    const sheet = await openJob()
    expect(
      await within(sheet).findByText('Play now, High priority'),
    ).toBeInTheDocument()
    await within(sheet).findByRole('region', { name: 'Timings' })
    expect(calls.events[0]?.jobId).toBe('job-arrival')

    // The sheet opens on what the job is after and who asked for it.
    const request = within(sheet).getByLabelText('Request')
    expect(request).toHaveTextContent('TypePlay now')
    expect(request).toHaveTextContent('Quality targetWatchable floor')
    expect(request).toHaveTextContent('AudioEnglish (original)')
    expect(request).toHaveTextContent('Asked byAda')

    // Timings come from the log: the total, then each offer's wall time and its steps.
    expect(timing(sheet, 'Total since request')).toBe('45 s')
    expect(timing(sheet, 'Idle')).toBe('3.0 s')
    expect(timing(sheet, 'Waiting in line')).toBe('3.0 s')
    expect(timing(sheet, 'Time to serve')).toBe('10 s')
    const first = await offerTimings(sheet, 'Offer #3, failed', '18 s')
    expect(timing(first, 'Connecting')).toBe('4.0 s')
    expect(timing(first, 'Downloading')).toBe('2.0 s')
    expect(timing(first, 'Preparing playback')).toBe('12 s')
    const second = await offerTimings(sheet, 'Offer #1', '24 s')
    expect(timing(second, 'Downloading')).toBe('18 s')
    expect(timing(second, 'Saving')).toBe('5.0 s')
    expect(within(second).queryByText('Converting')).not.toBeInTheDocument()
    const viewers = within(sheet).getByRole('table', { name: 'Viewer timings' })
    const ada = within(viewers).getByRole('row', { name: /Ada/ })
    expect(within(ada).getByText('2.5 s')).toBeInTheDocument()
    expect(within(ada).getByText('13 s')).toBeInTheDocument()
    expect(within(ada).getByText('2.0 s in 2 spells')).toBeInTheDocument()

    // The timeline is folded, and so is each event's table. The ranked table shows kept offers
    // until asked for all of them.
    expect(
      within(sheet).queryByRole('list', { name: 'Timeline' }),
    ).not.toBeInTheDocument()
    const timeline = within(await openSection(sheet, 'Timeline')).getByRole(
      'list',
      { name: 'Timeline' },
    )
    expect(
      within(timeline).queryByRole('table', { name: 'Offered streams' }),
    ).not.toBeInTheDocument()
    openEvent(timeline, /Ranked 4 offers by Play now rules/)
    await within(timeline).findByRole('table', { name: 'Offered streams' })
    expect(within(timeline).queryByText('Arrival CAM')).not.toBeInTheDocument()
    fireEvent.click(
      within(timeline).getByRole('button', { name: 'Show all 4 offers' }),
    )
    expect(within(timeline).getByText('Arrival CAM')).toBeInTheDocument()
    expect(within(timeline).getByText('Release type')).toBeInTheDocument()
    expect(within(timeline).getByText('Kept #3')).toBeInTheDocument()

    // The race names offers by rank; later events say which slot the move gave them.
    expect(
      within(timeline).getByText('Race won by offer #3'),
    ).toBeInTheDocument()
    openEvent(timeline, /Race won by offer #3/)
    const racers = await within(timeline).findByRole('table', {
      name: 'Racers',
    })
    expect(
      within(racers).getByRole('row', { name: /offer #3\s*Winner/ }),
    ).toBeInTheDocument()
    expect(within(racers).getByText('no peers')).toBeInTheDocument()
    expect(
      within(timeline).getByText(
        'Chose a file in offer #3, largest video file',
      ),
    ).toBeInTheDocument()
    openEvent(timeline, /Chose a file in offer #3, largest video file/)
    const files = await within(timeline).findByRole('table', {
      name: 'Torrent files',
    })
    expect(
      within(files).getByRole('row', { name: /Arrival\.2016\.mkv\s*Chosen/ }),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText(
        'Offer #3 (slot 1 after the race) failed while preparing playback',
      ),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText(
        'Finished with offer #1 (slot 2 after the race), added to the library',
      ),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText('Lease expired (1 of 3), back in the queue'),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText('Started the 4K HEVC copy'),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText('Relay started serving'),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText('Ada saw the first frame after 2.5 s'),
    ).toBeInTheDocument()
    expect(
      within(timeline).getByText('Ada buffered 500 ms at 10:00 after a seek'),
    ).toBeInTheDocument()
  })

  it('checks sources by the job class, then by the class the Super-Admin picks', async () => {
    const calls = renderJob()
    const sheet = await openJob()
    const section = await openSection(sheet, 'Check sources')
    // The picker starts at the job's own class.
    expect(within(section).getByLabelText('Ranking rules')).toHaveTextContent(
      'Play now',
    )
    fireEvent.click(
      within(section).getByRole('button', { name: 'Check sources' }),
    )

    expect(await within(section).findByText('Arrival D')).toBeInTheDocument()
    // Only the offer under its tier's size floor says so.
    const rows = within(section).getAllByRole('row').slice(1)
    expect(
      rows.map((row) => /Small for its quality/.test(row.textContent)),
    ).toEqual([false, true])
    expect(calls.candidates[0]).toMatchObject({
      jobId: 'job-arrival',
      kind: DownloadJobKind.REQUEST,
      mode: RequestMode.ASAP,
    })
    fireEvent.click(
      within(section).getByRole('button', { name: 'Show all 3 offers' }),
    )
    expect(within(section).getByText('Arrival TS')).toBeInTheDocument()

    await pickRules(section, 'Automatic re-download')
    fireEvent.click(
      within(section).getByRole('button', { name: 'Check sources' }),
    )
    await waitFor(() =>
      expect(calls.candidates.at(-1)).toMatchObject({
        jobId: 'job-arrival',
        kind: DownloadJobKind.REDOWNLOAD,
      }),
    )

    // Going back to a class checked a moment ago asks the sources again.
    await pickRules(section, 'Play now')
    fireEvent.click(
      within(section).getByRole('button', { name: 'Check sources' }),
    )
    await waitFor(() => expect(calls.candidates).toHaveLength(3))
    expect(calls.candidates.at(-1)).toMatchObject({ mode: RequestMode.ASAP })
  })

  it('starts an automatic upgrade on upgrade rules', async () => {
    const calls = renderJob(DownloadJobKind.UPGRADE)
    const sheet = await openJob()
    // No viewer asked for an automatic job, so its request has no Asked by row.
    const request = within(sheet).getByLabelText('Request')
    expect(request).toHaveTextContent('TypeAutomatic upgrade')
    expect(request).toHaveTextContent('Quality target4K')
    expect(request).not.toHaveTextContent('Asked by')
    const section = await openSection(sheet, 'Check sources')
    expect(within(section).getByLabelText('Ranking rules')).toHaveTextContent(
      'Automatic upgrade',
    )
    fireEvent.click(
      within(section).getByRole('button', { name: 'Check sources' }),
    )
    await waitFor(() =>
      expect(calls.candidates[0]).toMatchObject({
        jobId: 'job-arrival',
        kind: DownloadJobKind.UPGRADE,
      }),
    )

    await pickRules(section, 'Download')
    fireEvent.click(
      within(section).getByRole('button', { name: 'Check sources' }),
    )
    await waitFor(() =>
      expect(calls.candidates.at(-1)).toMatchObject({
        kind: DownloadJobKind.REQUEST,
        mode: RequestMode.WHEN_READY,
      }),
    )
  })
})

describe('Download job sheet live stats', () => {
  function renderRunning(live: boolean, step = DownloadStep.DOWNLOADING) {
    renderPortal({
      initialPath: '/admin/cinema?tab=downloads',
      iamHandlers: { getViewer: () => superAdminViewer() },
      cinemaHandlers: {
        listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
      },
      sourcesHandlers: {
        listSources: () => create(ListSourcesResponseSchema, {}),
        listQueuedDownloadJobs: () =>
          create(ListQueuedDownloadJobsResponseSchema, {}),
        listDownloadJobs: () =>
          create(ListDownloadJobsResponseSchema, {
            jobs: [
              {
                id: 'job-arrival',
                target: { target: { case: 'tmdbMovieId', value: 329865 } },
                displayTitle: 'Arrival (2016)',
                priority: RequestPriority.HIGH,
                status: DownloadJobStatus.DOWNLOADING,
                step,
                downloadedBytes: 1_000_000_000n,
                totalBytes: 4_000_000_000n,
                createdAt: timestampFromMs(T0),
              },
            ],
          }),
        getDownloadJobEvents: () =>
          create(GetDownloadJobEventsResponseSchema, {}),
        async *watchDownloadStats(_req, ctx) {
          while (!ctx.signal.aborted) {
            yield create(WatchDownloadStatsResponseSchema, {
              jobs: live
                ? [
                    {
                      jobId: 'job-arrival',
                      stats: {
                        bytesPerSecond: 4n * 1024n * 1024n,
                        averageBytesPerSecond: 3n * 1024n * 1024n,
                        secondsLeft: 3900,
                        swarm: {
                          piecesDone: 120,
                          piecesTotal: 800,
                          connectedSeeders: 9,
                          activePeers: 14,
                          knownPeers: 60,
                          peersShared: true,
                        },
                      },
                      speedHistory: {
                        bytesPerSecond: [
                          2n * 1024n * 1024n,
                          4n * 1024n * 1024n,
                        ],
                      },
                    },
                  ]
                : [],
            })
            await new Promise((resolve) => setTimeout(resolve, 1_000))
          }
        },
      },
    })
  }

  it('shows speed, time left, swarm, pieces, and the speed graph', async () => {
    renderRunning(true)
    const sheet = await openJob()
    const live = within(sheet).getByRole('region', { name: 'Live' })
    expect(await within(live).findByText('4 MB/s')).toBeInTheDocument()
    expect(timing(live, 'Average speed')).toBe('3 MB/s')
    expect(timing(live, 'Time left')).toBe('1 h 15 min left')
    expect(timing(live, 'Seeders')).toBe('9')
    expect(timing(live, 'Peers')).toBe('14 active of 60')
    expect(timing(live, 'Pieces')).toBe('120 of 800')
    expect(
      within(live).getByText(
        'Other jobs fetch from this torrent too, so they show the same peers.',
      ),
    ).toBeInTheDocument()
    expect(within(live).getByTestId('speed-graph')).toBeInTheDocument()
  })

  it('says when a running job has no live stats yet', async () => {
    renderRunning(false)
    const sheet = await openJob()
    const live = within(sheet).getByRole('region', { name: 'Live' })
    expect(
      within(live).getByText(
        'Live stats start once the download picks a copy.',
      ),
    ).toBeInTheDocument()
  })

  it('hides the live section once the download converts', async () => {
    renderRunning(false, DownloadStep.CONVERTING)
    const sheet = await openJob()
    await within(sheet).findByRole('region', { name: 'Timings' })
    expect(
      within(sheet).queryByRole('region', { name: 'Live' }),
    ).not.toBeInTheDocument()
  })
})
