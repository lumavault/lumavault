import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogErrorReason,
  CatalogErrorSchema,
  CatalogKind,
  GetCatalogSeasonResponseSchema,
  GetCatalogSeriesResponseSchema,
  ListMediaFilesResponseSchema,
  ListTitlesResponseSchema,
  MatchMediaFileResponseSchema,
  SearchCatalogResponseSchema,
  type MatchMediaFileRequest,
  type SearchCatalogRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

const LIBRARY = create(ListMediaFilesResponseSchema, {
  files: [
    {
      id: 'file-dune',
      filename: 'dune.mov',
      sizeBytes: 1024n,
      match: {
        case: 'movie',
        value: {
          movieId: 'm-1',
          tmdbId: 438631,
          title: 'Dune',
          releaseYear: 2021,
        },
      },
    },
    { id: 'file-home', filename: 'the-bear-2x03.mp4', sizeBytes: 1024n },
  ],
})

const SEARCH = create(SearchCatalogResponseSchema, {
  results: [
    {
      tmdbId: 438631,
      kind: CatalogKind.MOVIE,
      title: 'Dune',
      releaseYear: 2021,
    },
    { tmdbId: 841, kind: CatalogKind.MOVIE, title: 'Dune', releaseYear: 1984 },
    {
      tmdbId: 136315,
      kind: CatalogKind.SERIES,
      title: 'The Bear',
      releaseYear: 2022,
    },
  ],
})

interface Calls {
  search: SearchCatalogRequest[]
  match: MatchMediaFileRequest[]
  listFiles: number
}

function renderLibrary(
  options: {
    searchCatalog?: () => never
    replacedExisting?: boolean
    libraryMovieTmdbIds?: number[]
  } = {},
) {
  const calls: Calls = { search: [], match: [], listFiles: 0 }
  renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => {
        calls.listFiles += 1
        return LIBRARY
      },
      searchCatalog:
        options.searchCatalog ??
        ((req) => {
          calls.search.push(req)
          return SEARCH
        }),
      getCatalogSeries: () =>
        create(GetCatalogSeriesResponseSchema, {
          tmdbSeriesId: 136315,
          title: 'The Bear',
          seasons: [
            { seasonNumber: 1, name: 'Season 1', episodeCount: 8 },
            { seasonNumber: 2, name: 'Season 2', episodeCount: 10 },
          ],
        }),
      getCatalogSeason: (req) =>
        create(GetCatalogSeasonResponseSchema, {
          tmdbSeriesId: req.tmdbSeriesId,
          seasonNumber: req.seasonNumber,
          episodes: [
            { episodeNumber: 1, title: 'Beef' },
            { episodeNumber: 2, title: 'Pasta' },
            { episodeNumber: 3, title: 'Sundae' },
          ],
        }),
      listTitles: (req) =>
        create(ListTitlesResponseSchema, {
          items:
            req.kind === CatalogKind.MOVIE
              ? (options.libraryMovieTmdbIds ?? []).map((tmdbId) => ({
                  item: {
                    case: 'movie' as const,
                    value: { id: `movie-${tmdbId}`, tmdbId, title: 'Dune' },
                  },
                }))
              : [],
        }),
      matchMediaFile: (req) => {
        calls.match.push(req)
        return create(MatchMediaFileResponseSchema, {
          file: { id: req.mediaFileId },
          replacedExisting: options.replacedExisting ?? false,
        })
      },
    },
  })
  return calls
}

async function openMatchDialog(filename: string) {
  fireEvent.click(
    await screen.findByRole('button', { name: `Actions for ${filename}` }),
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Match…' }))
  return screen.findByRole('dialog', { name: `Match ${filename}` })
}

describe('Cinema match dialog', () => {
  it('saves the picked series, season, and episode for an unmatched file', async () => {
    const calls = renderLibrary()
    const dialog = await openMatchDialog('the-bear-2x03.mp4')

    expect(within(dialog).getByLabelText('Search TMDB')).toHaveValue('the bear')
    await waitFor(() => expect(calls.search[0]?.query).toBe('the bear'))

    fireEvent.click(
      await within(dialog).findByRole('button', { name: /The Bear \(2022\)/ }),
    )
    fireEvent.click(
      await within(dialog).findByRole('button', { name: /Season 2/ }),
    )
    fireEvent.click(
      await within(dialog).findByRole('button', { name: /Sundae/ }),
    )
    const save = within(dialog).getByRole('button', {
      name: 'Match to The Bear S02E03',
    })
    const listedBefore = calls.listFiles
    fireEvent.click(save)

    await waitFor(() => expect(calls.match).toHaveLength(1))
    expect(calls.match[0]?.mediaFileId).toBe('file-home')
    expect(calls.match[0]?.target).toMatchObject({
      case: 'episode',
      value: { tmdbSeriesId: 136315, seasonNumber: 2, episodeNumber: 3 },
    })
    expect(
      await screen.findByText('Matched the-bear-2x03.mp4 to The Bear S02E03.'),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Match the-bear-2x03.mp4' }),
      ).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(calls.listFiles).toBeGreaterThan(listedBefore))
  })

  it('fixes a wrong movie match and warns that the other file is replaced', async () => {
    const calls = renderLibrary({
      libraryMovieTmdbIds: [438631, 841],
      replacedExisting: true,
    })
    const dialog = await openMatchDialog('dune.mov')
    expect(within(dialog).getByLabelText('Search TMDB')).toHaveValue('Dune')

    // The file's own current match is not another file.
    fireEvent.click(
      await within(dialog).findByRole('button', { name: /Dune \(2021\)/ }),
    )
    expect(
      within(dialog).getByRole('button', { name: 'Match to Dune (2021)' }),
    ).toBeEnabled()
    expect(
      within(dialog).queryByText(/already has a file/),
    ).not.toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: /Dune \(1984\)/ }),
    )
    expect(
      await within(dialog).findByText('Dune (1984) already has a file'),
    ).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Match to Dune (1984)' }),
    )
    await waitFor(() => expect(calls.match).toHaveLength(1))
    expect(calls.match[0]?.target).toEqual({ case: 'tmdbMovieId', value: 841 })
    expect(
      await screen.findByText(
        'The file it had before was replaced and its storage freed.',
      ),
    ).toBeInTheDocument()
  })

  it('explains when TMDB is not set up on the server', async () => {
    renderLibrary({
      searchCatalog: () => {
        throw new ConnectError(
          'catalog not configured',
          Code.FailedPrecondition,
          undefined,
          [
            {
              desc: CatalogErrorSchema,
              value: { reason: CatalogErrorReason.NOT_CONFIGURED },
            },
          ],
        )
      },
    })
    const dialog = await openMatchDialog('dune.mov')

    expect(
      await within(dialog).findByText(/TMDB is not set up on this server/),
    ).toBeInTheDocument()
  })
})
