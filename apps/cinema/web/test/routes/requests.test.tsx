import { create } from '@bufbuild/protobuf'
import {
  CancelMyRequestResponseSchema,
  ListMyRequestsResponseSchema,
  MyRequestSchema,
  RequestMode,
  RequestTitleResponseSchema,
  ViewerStep,
  type MyRequest,
  type RequestTitleRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|peer|stream link|https?:\/\//i

function movie(
  id: string,
  title: string,
  tmdbMovieId: number,
  init: { step?: ViewerStep; percent?: number; libraryId?: string } = {},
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
  libraryId = '',
  episodeTitle = '',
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
    libraryId,
    episodeTitle,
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
  const rendered = renderCinema({
    initialPath,
    sourcesHandlers: {
      listMyRequests: () => create(ListMyRequestsResponseSchema, { requests }),
      cancelMyRequest: (req) => {
        cancelled.push(req.requestId)
        requests = requests.filter((request) => request.id !== req.requestId)
        return create(CancelMyRequestResponseSchema)
      },
      requestTitle: (req) => {
        requested.push(req)
        return create(RequestTitleResponseSchema)
      },
    },
  })
  return { ...rendered, cancelled, requested }
}

describe('Requests page (/requests)', () => {
  it('is linked from the top bar', async () => {
    renderRequests([], '/')

    fireEvent.click(await screen.findByRole('link', { name: 'Requests' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Requests' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('No requests yet')).toBeInTheDocument()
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

    fireEvent.click(
      within(row).getByRole('button', { name: 'Request Sicario again' }),
    )

    await waitFor(() => expect(cancelled).toEqual(['r-sicario']))
    expect(requested).toHaveLength(1)
    expect(requested[0]?.mode).toBe(RequestMode.WHEN_READY)
    expect(requested[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: 273481,
    })
  })

  it('groups episodes under their series in episode order', async () => {
    renderRequests([
      episode('r-e2', 'Severance', 95396, 2, 2, ViewerStep.WAITING_IN_LINE),
      READY,
      episode('r-e1', 'Severance', 95396, 2, 1, ViewerStep.FINDING_A_COPY),
      episode(
        'r-s1',
        'Severance',
        95396,
        1,
        1,
        ViewerStep.READY,
        's-severance',
      ),
    ])

    const series = await screen.findByRole('region', { name: 'Severance' })
    expect(
      within(series).getByRole('link', { name: 'Open Severance S1 E1' }),
    ).toHaveAttribute('href', '/series/s-severance')
    const rows = within(series).getAllByRole('listitem')
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Severance S1 E1',
      'Severance S2 E1',
      'Severance S2 E2',
    ])
    expect(within(rows[1]!).getByText('Finding a copy')).toBeInTheDocument()
    expect(within(rows[2]!).getByText('Waiting in line')).toBeInTheDocument()
    expect(
      within(series).getByRole('button', { name: 'Cancel Severance S2 E1' }),
    ).toBeInTheDocument()
  })

  it('shows the episode title after the episode code when known', async () => {
    renderRequests([
      episode(
        'r-e1',
        'Severance',
        95396,
        1,
        1,
        ViewerStep.READY,
        '',
        'Good News About Hell',
      ),
      episode('r-e2', 'Severance', 95396, 1, 2, ViewerStep.WAITING_IN_LINE),
    ])

    const series = await screen.findByRole('region', { name: 'Severance' })
    expect(
      within(series).getByText('S1 E1 · Good News About Hell'),
    ).toBeInTheDocument()
    expect(within(series).getByText('S1 E2')).toBeInTheDocument()
  })
})
