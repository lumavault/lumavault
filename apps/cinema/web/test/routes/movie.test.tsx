import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  AddToMyListResponseSchema,
  GetDownloadResponseSchema,
  GetMovieResponseSchema,
  GetMyListIdsResponseSchema,
  SetWatchedResponseSchema,
  type AddToMyListRequest,
  type Movie,
  type SetWatchedRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { goToUrl } from '#/lib/navigation'
import { makeMovie } from '#test/support/cinema-catalog'
import { partWatched, watched } from '#test/support/cinema-progress'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

afterEach(() => {
  vi.mocked(goToUrl).mockReset()
})

function renderMovie(movie: Movie, handlers = {}) {
  return renderCinema({
    initialPath: `/movie/${movie.id}`,
    cinemaHandlers: {
      getMovie: () => create(GetMovieResponseSchema, { movie }),
      ...handlers,
    },
  })
}

describe('Movie page', () => {
  it('shows the details and plays from the start', async () => {
    renderMovie(makeMovie({ id: 'm-arrival', title: 'Arrival' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Arrival' }),
    ).toBeInTheDocument()
    expect(screen.getByText('2016')).toBeInTheDocument()
    expect(screen.getByText('1h 56m')).toBeInTheDocument()
    expect(screen.getByText('Arrival overview.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/watch/movie/m-arrival',
    )
    expect(screen.getByRole('button', { name: 'Watched' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('offers Resume only part way through', async () => {
    renderMovie(
      makeMovie({ id: 'm-arrival', title: 'Arrival', progress: partWatched() }),
    )

    expect(
      await screen.findByRole('link', { name: 'Resume' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: '50% watched' }),
    ).toBeInTheDocument()
  })

  it('plays from the start once finished', async () => {
    renderMovie(
      makeMovie({ id: 'm-arrival', title: 'Arrival', progress: watched() }),
    )

    expect(
      await screen.findByRole('link', { name: 'Play' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Watched' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('marks the movie watched and shows the new state', async () => {
    let movie = makeMovie({ id: 'm-arrival', title: 'Arrival' })
    const requests: SetWatchedRequest[] = []
    renderCinema({
      initialPath: '/movie/m-arrival',
      cinemaHandlers: {
        getMovie: () => create(GetMovieResponseSchema, { movie }),
        setWatched: (request) => {
          requests.push(request)
          movie = makeMovie({ ...movie, progress: watched() })
          return create(SetWatchedResponseSchema, { progress: watched() })
        },
      },
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Watched' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Watched' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]!.watched).toBe(true)
    expect(requests[0]!.target?.target).toEqual({
      case: 'movieId',
      value: 'm-arrival',
    })
  })

  it('downloads the original file', async () => {
    renderMovie(makeMovie({ id: 'm-arrival', title: 'Arrival' }), {
      getDownload: () =>
        create(GetDownloadResponseSchema, {
          url: 'http://gateway.test/download/m-arrival',
        }),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))

    await waitFor(() =>
      expect(goToUrl).toHaveBeenCalledWith(
        'http://gateway.test/download/m-arrival',
      ),
    )
  })

  it('says when the movie is not in the library', async () => {
    renderCinema({
      initialPath: '/movie/m-gone',
      cinemaHandlers: {
        getMovie: () => {
          throw new ConnectError('movie not found', Code.NotFound)
        },
      },
    })

    expect(
      await screen.findByRole('heading', {
        name: "This movie isn't in the library",
      }),
    ).toBeInTheDocument()
  })

  it('saves an evicted movie to My List from its page', async () => {
    let saved: string[] = []
    const requests: AddToMyListRequest[] = []
    renderMovie(makeMovie({ id: 'm-dune', title: 'Dune', available: false }), {
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { movieIds: saved }),
      addToMyList: (request: AddToMyListRequest) => {
        requests.push(request)
        saved = ['m-dune']
        return create(AddToMyListResponseSchema)
      },
    })

    const button = await screen.findByRole('button', { name: 'My List' })
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(button)

    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'))
    expect(requests[0]!.title?.target).toEqual({
      case: 'movieId',
      value: 'm-dune',
    })
  })
})
