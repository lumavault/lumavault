import { create } from '@bufbuild/protobuf'
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect'
import {
  CatalogKind,
  TitleState,
  type GetTitleResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelMyRequestResponseSchema,
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  RequestStatus,
  RequestTitleResponseSchema,
  ViewerStep,
  type CancelMyRequestRequest,
  type CinemaSourcesService,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { confirmAudio } from '#test/support/audio-language'
import { makeMovie } from '#test/support/cinema-catalog'
import { movieTitle, outsideTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, describe, expect, it, vi } from 'vitest'

const TMDB_ID = 329865
const MOVIE = makeMovie({ id: 'm-arrival', tmdbId: TMDB_ID, title: 'Arrival' })
const EVICTED = makeMovie({
  id: 'm-arrival',
  tmdbId: TMDB_ID,
  title: 'Arrival',
  available: false,
})

type SourcesHandlers = Partial<ServiceImpl<typeof CinemaSourcesService>>

function statusHandler(
  status: () => RequestStatus,
): SourcesHandlers['getRequestStatuses'] {
  return (request) =>
    create(GetRequestStatusesResponseSchema, {
      titles: request.targets.map((target) => ({ target, status: status() })),
    })
}

function checkHandler(
  requestable: boolean,
): SourcesHandlers['checkRequestable'] {
  return () => create(CheckRequestableResponseSchema, { requestable })
}

function renderTitle(
  path: string,
  title: () => GetTitleResponse,
  sources: SourcesHandlers = {},
) {
  return renderCinema({
    initialPath: path,
    cinemaHandlers: { getTitle: title },
    sourcesHandlers: {
      getRequestStatuses: statusHandler(() => RequestStatus.NOT_REQUESTED),
      listMyRequests: () => create(ListMyRequestsResponseSchema),
      ...sources,
    },
  })
}

const outsideArrival = (init: { state?: TitleState } = {}) =>
  outsideTitle(CatalogKind.MOVIE, TMDB_ID, { title: 'Arrival' }, init)

async function findHeading() {
  return screen.findByRole('heading', { level: 1, name: 'Arrival' })
}

describe('Title page actions', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows Play, Watched and My List for a playable movie', async () => {
    renderTitle('/movie/m-arrival', () => movieTitle(MOVIE))

    expect(await screen.findByRole('link', { name: 'Play' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Watched' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Play now' })).toBeNull()
  })

  it('shows Request again and Play now for an evicted movie', async () => {
    renderTitle('/movie/m-arrival', () => movieTitle(EVICTED), {
      checkRequestable: checkHandler(true),
    })

    const again = await screen.findByRole('button', { name: 'Request again' })
    await waitFor(() => expect(again).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Play now' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Play' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Watched' })).toBeNull()
  })

  it('shows Not available for an evicted movie no source has', async () => {
    renderTitle('/movie/m-arrival', () => movieTitle(EVICTED), {
      checkRequestable: checkHandler(false),
    })

    expect(await screen.findByTestId('not-available')).toHaveTextContent(
      'Not available',
    )
    expect(screen.queryByRole('button', { name: 'Request again' })).toBeNull()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()
  })

  it('shows Request and Play now for a movie outside the library', async () => {
    renderTitle(`/title/movie/${TMDB_ID}`, () => outsideArrival(), {
      checkRequestable: checkHandler(true),
    })

    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Play now' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()
  })

  it('shows progress and Cancel for the viewer request, which Cancel withdraws', async () => {
    const cancels: CancelMyRequestRequest[] = []
    let requested = true
    renderTitle(
      `/title/movie/${TMDB_ID}`,
      () => outsideArrival({ state: TitleState.REQUESTED }),
      {
        checkRequestable: checkHandler(true),
        getRequestStatuses: statusHandler(() =>
          requested ? RequestStatus.REQUESTED : RequestStatus.NOT_REQUESTED,
        ),
        listMyRequests: () =>
          create(ListMyRequestsResponseSchema, {
            requests: requested
              ? [
                  {
                    id: 'r1',
                    target: { target: { case: 'tmdbMovieId', value: TMDB_ID } },
                    step: ViewerStep.WAITING_IN_LINE,
                  },
                ]
              : [],
          }),
        cancelMyRequest: (request) => {
          cancels.push(request)
          requested = false
          return create(CancelMyRequestResponseSchema)
        },
      },
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel request' }),
    )

    await waitFor(() => expect(cancels).toHaveLength(1))
    expect(cancels[0]!.requestId).toBe('r1')
    expect(
      await screen.findByRole('button', { name: 'When ready' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()
  })

  it("shows a disabled Request with Retry when the title call couldn't check", async () => {
    let down = true
    renderTitle(
      `/title/movie/${TMDB_ID}`,
      () =>
        outsideArrival({
          state: down ? TitleState.COULDNT_CHECK : TitleState.NOT_IN_LIBRARY,
        }),
      { checkRequestable: checkHandler(true) },
    )

    expect(
      await screen.findByRole('button', { name: 'When ready' }),
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Play now' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()

    down = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'When ready' })).toBeEnabled(),
    )
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it("shows Couldn't check, not Not available, when the check fails", async () => {
    let fail = true
    renderTitle(`/title/movie/${TMDB_ID}`, () => outsideArrival(), {
      checkRequestable: () => {
        if (fail) {
          throw new ConnectError('sources down', Code.Unavailable)
        }
        return create(CheckRequestableResponseSchema, { requestable: true })
      },
    })

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'When ready' })).toBeDisabled()
    expect(screen.queryByTestId('not-available')).toBeNull()

    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'When ready' })).toBeEnabled(),
    )
  })

  it('moves to Requested and then Playable without a reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let status = RequestStatus.NOT_REQUESTED
    const { router } = renderTitle(
      `/title/movie/${TMDB_ID}`,
      () =>
        status === RequestStatus.READY ? movieTitle(MOVIE) : outsideArrival(),
      {
        checkRequestable: checkHandler(true),
        getRequestStatuses: statusHandler(() => status),
        requestTitle: () => {
          status = RequestStatus.REQUESTED
          return create(RequestTitleResponseSchema)
        },
      },
    )

    await findHeading()
    const request = await screen.findByRole('button', { name: 'When ready' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio()

    expect(
      await screen.findByRole('button', { name: 'Play' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'When ready' })).toBeNull()

    status = RequestStatus.READY
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_STATUS_REFRESH_MS))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/movie/m-arrival'),
    )
    expect(await screen.findByRole('link', { name: 'Play' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Watched' })).toBeInTheDocument()
  })

  it.each([
    [TitleState.NOT_IN_LIBRARY, 'Not in the library'],
    [TitleState.REQUESTED, 'Requested'],
  ])(
    'shows a note and My List on an outside series (%s)',
    async (state, note) => {
      renderTitle('/title/series/95396', () =>
        outsideTitle(
          CatalogKind.SERIES,
          95396,
          { title: 'Severance' },
          { state },
        ),
      )

      expect(await screen.findByText(note)).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'My List' }),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'When ready' })).toBeNull()
    },
  )
})
