import { create } from '@bufbuild/protobuf'
import {
  DownloadJobSchema,
  DownloadJobStatus,
  LibraryStorageSchema,
  SourceSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { render, screen } from '@testing-library/react'
import { CinemaStatStrip } from '#/components/admin/cinema/cinema-stat-strip'
import { describe, expect, it } from 'vitest'

const GIB = 1024n * 1024n * 1024n

const STORAGE = create(LibraryStorageSchema, {
  capBytes: 100n * GIB,
  storedBytes: 85n * GIB,
  handUploadsInFlightBytes: 0n,
  downloadsInFlightBytes: 0n,
})

const JOBS = [
  create(DownloadJobSchema, { id: 'a', status: DownloadJobStatus.DOWNLOADING }),
  create(DownloadJobSchema, { id: 'b', status: DownloadJobStatus.QUEUED }),
  create(DownloadJobSchema, { id: 'c', status: DownloadJobStatus.QUEUED }),
  create(DownloadJobSchema, { id: 'd', status: DownloadJobStatus.READY }),
]

const SOURCES = [
  create(SourceSchema, { id: 's1', name: 'Alpha', enabled: true }),
  create(SourceSchema, {
    id: 's2',
    name: 'Beta',
    enabled: false,
    lastError: 'timed out',
  }),
]

describe('CinemaStatStrip', () => {
  it('shows storage, active downloads, and enabled sources', () => {
    render(
      <CinemaStatStrip
        storage={STORAGE}
        jobs={JOBS}
        jobsPartial={false}
        sources={SOURCES}
        isPending={false}
      />,
    )

    expect(screen.getByText('85 GB')).toBeInTheDocument()
    expect(screen.getByText('of 100 GB · 85%')).toBeInTheDocument()
    expect(
      screen.getByRole('meter', { name: 'Library storage used' }),
    ).toHaveAttribute('aria-valuenow', '85')
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('1 downloading · 2 waiting')).toBeInTheDocument()
    expect(screen.getByText('of 2 · 1 failing')).toBeInTheDocument()
  })

  it('keeps each stat as a term and description pair, with the meter inside the description', () => {
    const { container, rerender } = render(
      <CinemaStatStrip
        storage={undefined}
        jobs={undefined}
        jobsPartial={false}
        sources={undefined}
        isPending
      />,
    )
    // While loading, every placeholder sits in a dd next to its labelled dt.
    expect(container.querySelectorAll('dl > div > dt')).toHaveLength(3)
    expect(container.querySelectorAll('dl > div > dd')).toHaveLength(3)
    expect(screen.getByText('Library storage').tagName).toBe('DT')

    rerender(
      <CinemaStatStrip
        storage={STORAGE}
        jobs={JOBS}
        jobsPartial={false}
        sources={SOURCES}
        isPending={false}
      />,
    )
    expect(
      screen.getByRole('meter', { name: 'Library storage used' }).closest('dd'),
    ).not.toBeNull()
    expect(container.querySelectorAll('dl > div > :not(dt, dd)')).toHaveLength(
      0,
    )
  })

  it('leaves out stats whose query failed and renders nothing when all did', () => {
    const { container, rerender } = render(
      <CinemaStatStrip
        storage={undefined}
        jobs={[]}
        jobsPartial={false}
        sources={undefined}
        isPending={false}
      />,
    )
    expect(screen.getByText('Active downloads')).toBeInTheDocument()
    expect(screen.getByText('idle')).toBeInTheDocument()
    expect(screen.queryByText('Library storage')).not.toBeInTheDocument()

    rerender(
      <CinemaStatStrip
        storage={undefined}
        jobs={undefined}
        jobsPartial={false}
        sources={undefined}
        isPending={false}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('notes that the active count covers only the loaded jobs when more exist', () => {
    const { rerender } = render(
      <CinemaStatStrip
        storage={undefined}
        jobs={JOBS}
        jobsPartial
        sources={undefined}
        isPending={false}
      />,
    )
    expect(
      screen.getByText('Active downloads counts the first 4 active jobs.'),
    ).toBeInTheDocument()

    rerender(
      <CinemaStatStrip
        storage={undefined}
        jobs={JOBS}
        jobsPartial={false}
        sources={undefined}
        isPending={false}
      />,
    )
    expect(
      screen.queryByText(/Active downloads counts/),
    ).not.toBeInTheDocument()
  })

  it('says when the library has no cap', () => {
    render(
      <CinemaStatStrip
        storage={create(LibraryStorageSchema, { storedBytes: 5n * GIB })}
        jobs={undefined}
        jobsPartial={false}
        sources={undefined}
        isPending={false}
      />,
    )

    expect(screen.getByText('no cap set')).toBeInTheDocument()
    expect(screen.queryByRole('meter')).not.toBeInTheDocument()
  })
})
