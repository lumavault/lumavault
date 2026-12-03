import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { ListMediaFilesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelDownloadJobResponseSchema,
  DownloadJobSchema,
  DownloadJobStatus,
  ListDownloadJobsResponseSchema,
  ListSourcesResponseSchema,
  RequestPriority,
  type CancelDownloadJobRequest,
  type ListDownloadJobsRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const GIB = 1024n * 1024n * 1024n

type JobInit = MessageInitShape<typeof DownloadJobSchema>

const DOWNLOADING: JobInit = {
  id: 'job-arrival',
  displayTitle: 'Arrival (2016)',
  priority: RequestPriority.HIGH,
  status: DownloadJobStatus.DOWNLOADING,
  candidates: [
    { sourceId: 'src-alpha', sourceName: 'Alpha', streamTitle: 'Arrival 720p' },
    {
      sourceId: 'src-beta',
      sourceName: 'Beta',
      streamTitle: 'Arrival 1080p WEB',
    },
  ],
  attempts: 1,
  downloadedBytes: GIB,
  totalBytes: 4n * GIB,
  error: 'no peers after 10 minutes',
}

const QUEUED: JobInit = {
  id: 'job-dune',
  displayTitle: 'Dune S01E02',
  priority: RequestPriority.MEDIUM,
  status: DownloadJobStatus.QUEUED,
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
}

function renderDownloads(
  options: { jobs?: JobInit[]; cancelError?: ConnectError } = {},
) {
  let jobs = options.jobs ?? [DOWNLOADING, QUEUED, READY]
  const calls = {
    list: [] as ListDownloadJobsRequest[],
    cancel: [] as CancelDownloadJobRequest[],
  }
  renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      listDownloadJobs: (req) => {
        calls.list.push(req)
        return create(ListDownloadJobsResponseSchema, { jobs })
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
  it('lists each job with its priority, status, progress, source, attempts, and error', async () => {
    const calls = renderDownloads()

    expect(await screen.findByText('Arrival (2016)')).toBeInTheDocument()
    expect(calls.list[0]?.pageToken).toBe('')

    const arrival = jobRow('Arrival')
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

  it('shows an empty state when there are no jobs', async () => {
    renderDownloads({ jobs: [] })

    expect(await screen.findByText('No downloads yet.')).toBeInTheDocument()
  })

  it('cancels a job only after confirming', async () => {
    const calls = renderDownloads()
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
    await screen.findByText('Dune S01E02')

    await confirmCancel('Dune S01E02')

    expect(
      await screen.findByText('Could not cancel Dune S01E02.'),
    ).toBeInTheDocument()
    expect(await screen.findByText('job is already ready')).toBeInTheDocument()
  })

  it('filters the listed jobs by status', async () => {
    renderDownloads()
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
