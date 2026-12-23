import { create } from '@bufbuild/protobuf'
import {
  Code,
  ConnectError,
  createRouterTransport,
  type ServiceImpl,
} from '@connectrpc/connect'
import {
  AddToMyListResponseSchema,
  CatalogKind,
  CinemaService,
  GetMyListIdsResponseSchema,
  GetTitleSeasonResponseSchema,
  ListMyListResponseSchema,
  RemoveFromMyListResponseSchema,
  type AddToMyListRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  createQueryClient,
  RpcProvider,
  useQuery,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  MyListButton,
  MyListCardButton,
} from '#/components/title/my-list-button'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

afterEach(() => {
  vi.mocked(toast.error).mockReset()
})

const arrival = { kind: CatalogKind.MOVIE, tmdbId: 101 }
const dune = { kind: CatalogKind.MOVIE, tmdbId: 102 }
// A series that shares Arrival's TMDB number, so the kind keeps them apart.
const arrivalSeries = { kind: CatalogKind.SERIES, tmdbId: 101 }

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// Loads the My List page query too, so tests can see it refetch.
function ListPageProbe() {
  useQuery(CinemaService.method.listMyList, {})
  return null
}

// Loads the viewer's requests, a status and a season too, so tests can see a save refetch them.
function RequestsProbe() {
  useQuery(CinemaSourcesService.method.listMyRequests, {})
  useQuery(CinemaSourcesService.method.getRequestStatuses, {
    targets: [{ target: { case: 'tmdbMovieId', value: 101 } }],
  })
  useQuery(CinemaService.method.getTitleSeason, {
    tmdbSeriesId: 101,
    seasonNumber: 1,
  })
  return null
}

// Stands in for another action, such as Watched, that refetches every Cinema query.
function RefetchAllButton() {
  const queryClient = useQueryClient()
  return (
    <button type="button" onClick={() => void queryClient.invalidateQueries()}>
      Refetch all
    </button>
  )
}

function renderButtons(
  handlers: Partial<ServiceImpl<typeof CinemaService>>,
  // Counts reads of the viewer's requests, statuses and a season, which a save refreshes.
  onRequestRead: () => void = () => {},
) {
  const transport = createRouterTransport(({ service }) => {
    service(CinemaService, {
      listMyList: () => create(ListMyListResponseSchema),
      getTitleSeason: () => {
        onRequestRead()
        return create(GetTitleSeasonResponseSchema)
      },
      ...handlers,
    })
    service(CinemaSourcesService, {
      listMyRequests: () => {
        onRequestRead()
        return create(ListMyRequestsResponseSchema)
      },
      getRequestStatuses: () => {
        onRequestRead()
        return create(GetRequestStatusesResponseSchema)
      },
    })
  })
  return render(
    <RpcProvider
      apiUrl="http://api.test"
      transport={transport}
      queryClient={createQueryClient()}
    >
      <MyListButton title={arrival} />
      <MyListCardButton title={arrival} name="Arrival" />
      <MyListCardButton title={dune} name="Dune" />
      <MyListCardButton title={arrivalSeries} name="Arrival Series" />
      <RefetchAllButton />
      <ListPageProbe />
      <RequestsProbe />
    </RpcProvider>,
  )
}

function pageButton() {
  return screen.getByRole('button', { name: 'My List' })
}

function cardButton() {
  return screen.getByRole('button', { name: 'My List: Arrival' })
}

describe('My List button', () => {
  it('is disabled until the saved IDs load, then shows the saved state', async () => {
    const ids = deferred()
    renderButtons({
      getMyListIds: async () => {
        await ids.promise
        return create(GetMyListIdsResponseSchema, { movieTmdbIds: [101] })
      },
    })

    expect(pageButton()).toBeDisabled()
    expect(cardButton()).toBeDisabled()

    ids.resolve()

    await waitFor(() => expect(pageButton()).toBeEnabled())
    expect(pageButton()).toHaveAttribute('aria-pressed', 'true')
    expect(cardButton()).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps a movie and a series with the same TMDB ID apart', async () => {
    renderButtons({
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { seriesTmdbIds: [101] }),
    })

    const series = screen.getByRole('button', {
      name: 'My List: Arrival Series',
    })
    await waitFor(() => expect(series).toBeEnabled())
    expect(series).toHaveAttribute('aria-pressed', 'true')
    expect(cardButton()).toHaveAttribute('aria-pressed', 'false')
  })

  it('updates every button for the title at once and refreshes the IDs and the list when settled', async () => {
    let saved: number[] = []
    let idsCalls = 0
    let listCalls = 0
    const add = deferred()
    const requests: AddToMyListRequest[] = []
    renderButtons({
      getMyListIds: () => {
        idsCalls += 1
        return create(GetMyListIdsResponseSchema, { movieTmdbIds: saved })
      },
      listMyList: () => {
        listCalls += 1
        return create(ListMyListResponseSchema)
      },
      addToMyList: async (request) => {
        requests.push(request)
        await add.promise
        saved = [101]
        return create(AddToMyListResponseSchema)
      },
    })
    await waitFor(() => expect(pageButton()).toBeEnabled())
    await waitFor(() => expect(listCalls).toBe(1))
    const idsBefore = idsCalls

    fireEvent.click(cardButton())

    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(cardButton()).toHaveAttribute('aria-pressed', 'true')

    add.resolve()

    await waitFor(() => expect(idsCalls).toBe(idsBefore + 1))
    await waitFor(() => expect(listCalls).toBe(2))
    expect(pageButton()).toHaveAttribute('aria-pressed', 'true')
    expect(requests).toHaveLength(1)
    expect(requests[0]!.title).toMatchObject(arrival)
  })

  it("refreshes the viewer's requests, statuses and seasons after a save, as it may queue the title, but not after a removal", async () => {
    let saved: number[] = []
    let requestReads = 0
    renderButtons(
      {
        getMyListIds: () =>
          create(GetMyListIdsResponseSchema, { movieTmdbIds: saved }),
        addToMyList: () => {
          saved = [101]
          return create(AddToMyListResponseSchema)
        },
        removeFromMyList: () => {
          saved = []
          return create(RemoveFromMyListResponseSchema)
        },
      },
      () => {
        requestReads += 1
      },
    )
    await waitFor(() => expect(pageButton()).toBeEnabled())
    await waitFor(() => expect(requestReads).toBe(3))

    fireEvent.click(pageButton())
    await waitFor(() => expect(requestReads).toBe(6))
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'true'),
    )
    await waitFor(() => expect(pageButton()).toBeEnabled())

    fireEvent.click(pageButton())
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'false'),
    )
    await waitFor(() => expect(pageButton()).toBeEnabled())
    expect(requestReads).toBe(6)
  })

  it('keeps a pending save when another action refetches the IDs', async () => {
    let saved: number[] = []
    let idsCalls = 0
    const add = deferred()
    renderButtons({
      getMyListIds: () => {
        idsCalls += 1
        return create(GetMyListIdsResponseSchema, { movieTmdbIds: saved })
      },
      addToMyList: async () => {
        await add.promise
        saved = [101]
        return create(AddToMyListResponseSchema)
      },
    })
    await waitFor(() => expect(pageButton()).toBeEnabled())

    fireEvent.click(pageButton())
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'true'),
    )
    const idsBefore = idsCalls
    fireEvent.click(screen.getByRole('button', { name: 'Refetch all' }))

    // The refetch answers before the save lands, with the title not yet saved.
    await waitFor(() => expect(idsCalls).toBe(idsBefore + 1))
    await screen.findByRole('button', { name: 'My List', pressed: true })

    add.resolve()
    await waitFor(() => expect(idsCalls).toBe(idsBefore + 2))
    expect(pageButton()).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps a settling save when another title is pressed', async () => {
    let saved: number[] = []
    let holdIds: Promise<void> | undefined
    const ids = deferred()
    const duneAdd = deferred()
    let duneCalls = 0
    renderButtons({
      getMyListIds: async () => {
        await holdIds
        return create(GetMyListIdsResponseSchema, { movieTmdbIds: saved })
      },
      addToMyList: async (request) => {
        if (request.title?.tmdbId === 102) {
          duneCalls += 1
          await duneAdd.promise
        }
        saved = [...saved, request.title?.tmdbId ?? 0]
        return create(AddToMyListResponseSchema)
      },
    })
    await waitFor(() => expect(pageButton()).toBeEnabled())

    // Arrival's save lands, and its IDs refetch is still in flight when Dune is pressed.
    holdIds = ids.promise
    fireEvent.click(pageButton())
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'true'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'My List: Dune' }))
    await waitFor(() => expect(duneCalls).toBe(1))
    await new Promise((done) => setTimeout(done, 0))
    expect(pageButton()).toHaveAttribute('aria-pressed', 'true')

    holdIds = undefined
    ids.resolve()
    duneAdd.resolve()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'My List: Dune' }),
      ).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(pageButton()).toHaveAttribute('aria-pressed', 'true')
  })

  it('rolls back and shows an error when the call fails', async () => {
    const remove = deferred()
    renderButtons({
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { movieTmdbIds: [101] }),
      removeFromMyList: async () => {
        await remove.promise
        throw new ConnectError('down', Code.Unavailable)
      },
    })
    await waitFor(() => expect(pageButton()).toBeEnabled())

    fireEvent.click(pageButton())
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'false'),
    )

    remove.resolve()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't update My List."),
    )
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'true'),
    )
  })

  it('sends presses for one title in order so the last press wins', async () => {
    let saved: number[] = []
    let removeCalls = 0
    const addAnswer = deferred()
    renderButtons({
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { movieTmdbIds: saved }),
      addToMyList: async () => {
        await addAnswer.promise
        saved = [101]
        return create(AddToMyListResponseSchema)
      },
      removeFromMyList: () => {
        removeCalls += 1
        saved = []
        return create(RemoveFromMyListResponseSchema)
      },
    })
    await waitFor(() => expect(pageButton()).toBeEnabled())

    fireEvent.click(pageButton())
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'true'),
    )
    fireEvent.click(pageButton())
    await waitFor(() =>
      expect(pageButton()).toHaveAttribute('aria-pressed', 'false'),
    )
    // The remove waits for the add, so the server cannot apply them out of order.
    expect(removeCalls).toBe(0)

    addAnswer.resolve()

    await waitFor(() => expect(removeCalls).toBe(1))
    await waitFor(() => expect(saved).toEqual([]))
    expect(pageButton()).toHaveAttribute('aria-pressed', 'false')
  })

  it('makes the card form keyboard reachable and visible without hover on touch screens', async () => {
    renderButtons({
      getMyListIds: () => create(GetMyListIdsResponseSchema),
    })
    await waitFor(() => expect(cardButton()).toBeEnabled())

    cardButton().focus()

    expect(cardButton()).toHaveFocus()
    // Only a fine pointer hides it until hover; touch screens match no rule that hides it.
    expect(cardButton().className).toContain('pointer-fine:opacity-0')
    expect(cardButton().className).toContain('focus-visible:opacity-100')
    expect(cardButton().className).not.toContain('disabled:opacity')
    expect(cardButton().className.split(' ')).not.toContain('opacity-0')
  })
})
