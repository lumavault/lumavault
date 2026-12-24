import { create } from '@bufbuild/protobuf'
import type { ServiceImpl } from '@connectrpc/connect'
import {
  CatalogSeasonSummarySchema,
  GetTitleSeasonResponseSchema,
  TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelMyRequestResponseSchema,
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  MyRequestSchema,
  RequestStatus,
  ViewerStep,
  type CheckRequestableRequest,
  type CinemaSourcesService,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { seriesTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const TMDB_ID = 95396
// Far enough ahead that the tests never age into the past.
const AIR_DATE = '2099-03-05'

const pilot = makeEpisode(1, 1)
const unaired = makeEpisode(1, 2, {
  id: '',
  available: false,
  state: TitleState.NOT_IN_LIBRARY,
  airDate: AIR_DATE,
})
const series = makeFullSeries(
  { id: 's-severance', tmdbId: TMDB_ID, title: 'Severance' },
  [pilot],
)

function renderSeries(
  sources: Partial<ServiceImpl<typeof CinemaSourcesService>> = {},
) {
  return renderCinema({
    initialPath: '/series/s-severance',
    cinemaHandlers: {
      getTitle: () =>
        seriesTitle(series, {
          seasons: [create(CatalogSeasonSummarySchema, { seasonNumber: 1 })],
        }),
      getTitleSeason: () =>
        create(GetTitleSeasonResponseSchema, {
          seasonNumber: 1,
          episodes: [pilot, unaired],
          checked: true,
        }),
    },
    sourcesHandlers: {
      getRequestStatuses: (request) =>
        create(GetRequestStatusesResponseSchema, {
          titles: request.targets.map((target) => ({
            target,
            status: RequestStatus.NOT_REQUESTED,
          })),
        }),
      listMyRequests: () => create(ListMyRequestsResponseSchema),
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: false }),
      ...sources,
    },
  })
}

async function findRow() {
  const list = await screen.findByRole('list', { name: 'Episodes' })
  await within(list).findByText('Airs Mar 5')
  return within(within(list).getAllByRole('listitem')[1]!)
}

// A viewer's waiting request for the unaired episode, until it is cancelled.
function waitingRequest(autoQueued = false) {
  let cancelled = false
  const handlers: Partial<ServiceImpl<typeof CinemaSourcesService>> = {
    getRequestStatuses: (request) =>
      create(GetRequestStatusesResponseSchema, {
        titles: request.targets.map((target) =>
          cancelled
            ? { target, status: RequestStatus.NOT_REQUESTED }
            : {
                target,
                status: RequestStatus.REQUESTED,
                step: ViewerStep.WAITING_FOR_RELEASE,
                airDate: AIR_DATE,
              },
        ),
      }),
    listMyRequests: () =>
      create(ListMyRequestsResponseSchema, {
        requests: cancelled
          ? []
          : [
              create(MyRequestSchema, {
                id: 'r-1',
                target: {
                  target: {
                    case: 'episode',
                    value: {
                      tmdbSeriesId: TMDB_ID,
                      seasonNumber: 1,
                      episodeNumber: 2,
                    },
                  },
                },
                step: ViewerStep.WAITING_FOR_RELEASE,
                autoQueued,
              }),
            ],
      }),
    cancelMyRequest: () => {
      cancelled = true
      return create(CancelMyRequestResponseSchema)
    },
  }
  return handlers
}

describe('Unaired episode', () => {
  it('shows its date and can be requested without asking the sources', async () => {
    const checks: CheckRequestableRequest[] = []
    renderSeries({
      checkRequestable: (request) => {
        checks.push(request)
        return create(CheckRequestableResponseSchema, { requestable: false })
      },
    })

    const row = await findRow()
    await waitFor(() =>
      expect(
        row.getByRole('button', { name: 'Request episode 2' }),
      ).toBeEnabled(),
    )
    expect(row.queryByRole('button', { name: /Play/ })).toBeNull()
    expect(checks).toEqual([])
    // Nothing out is missing, so there is no season to request.
    expect(
      screen.getByRole('button', { name: 'Request Season 1' }),
    ).toBeDisabled()
  })

  it('shows its date while waiting for release, and Cancel removes it', async () => {
    renderSeries(waitingRequest())

    const row = await findRow()
    expect(row.queryByTestId('request-progress')).toBeNull()
    expect(row.queryByRole('button', { name: /Play/ })).toBeNull()
    fireEvent.click(
      await row.findByRole('button', { name: 'Cancel episode 2' }),
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel request' }),
    )

    await waitFor(() =>
      expect(
        row.getByRole('button', { name: 'Request episode 2' }),
      ).toBeEnabled(),
    )
    expect(row.getByText('Airs Mar 5')).toBeVisible()
  })

  it('offers no Play on an auto-queued waiting episode', async () => {
    renderSeries(waitingRequest(true))

    const row = await findRow()
    expect(row.queryByTestId('request-progress')).toBeNull()
    expect(row.queryByRole('button', { name: /Play/ })).toBeNull()
  })
})
