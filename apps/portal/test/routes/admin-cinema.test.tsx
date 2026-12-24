import { create } from '@bufbuild/protobuf'
import {
  CatalogKind,
  DeleteMediaFilesResponseSchema,
  ListMediaFilesResponseSchema,
  ListTitlesResponseSchema,
  MediaContainer,
  MediaFileFilter,
  type DeleteMediaFilesRequest,
  type ListMediaFilesRequest,
  type ListTitlesRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it, vi } from 'vitest'

const GIB = 1024n ** 3n

const MOVIE_FILES = create(ListMediaFilesResponseSchema, {
  files: [
    {
      id: 'file-1',
      objectId: 'obj-1',
      filename: 'dune.mov',
      sizeBytes: 8n * GIB,
      container: MediaContainer.MOV,
      match: {
        case: 'movie',
        value: {
          movieId: 'm-1',
          tmdbId: 1,
          title: 'Dune',
          releaseYear: 2021,
          posterUrl: 'http://gw.test/v1/stream/poster-dune',
        },
      },
    },
  ],
})

const SERIES_LIST = create(ListTitlesResponseSchema, {
  items: [
    {
      item: {
        case: 'series',
        value: {
          id: 's-1',
          tmdbId: 2,
          title: 'The Bear',
          firstAirYear: 2022,
          totalEpisodeCount: 2,
          totalSizeBytes: 2560n * 1024n * 1024n,
        },
      },
    },
  ],
})

const SERIES_EPISODE_FILES = create(ListMediaFilesResponseSchema, {
  files: [
    {
      id: 'file-2',
      objectId: 'obj-2',
      filename: 'the-bear-1x02.mp4',
      sizeBytes: 1536n * 1024n * 1024n,
      container: MediaContainer.MP4,
      match: {
        case: 'episode',
        value: {
          seriesId: 's-1',
          episodeId: 'e-1',
          tmdbSeriesId: 2,
          seriesTitle: 'The Bear',
          seasonNumber: 1,
          episodeNumber: 2,
          episodeTitle: 'Hands',
        },
      },
    },
    {
      id: 'file-2b',
      objectId: 'obj-2b',
      filename: 'the-bear-2x01.mp4',
      sizeBytes: GIB,
      container: MediaContainer.MP4,
      match: {
        case: 'episode',
        value: {
          seriesId: 's-1',
          episodeId: 'e-2',
          tmdbSeriesId: 2,
          seriesTitle: 'The Bear',
          seasonNumber: 2,
          episodeNumber: 1,
          episodeTitle: 'Beef',
        },
      },
    },
  ],
})

const UNMATCHED_FILES = create(ListMediaFilesResponseSchema, {
  files: [
    {
      id: 'file-3',
      objectId: 'obj-3',
      filename: 'home-movie.mp4',
      sizeBytes: 512n * 1024n * 1024n,
      container: MediaContainer.MP4,
    },
    {
      id: 'file-4',
      objectId: 'obj-4',
      filename: 'mystery-clip.mov',
      sizeBytes: GIB,
      container: MediaContainer.MOV,
    },
  ],
})

interface Calls {
  list: ListMediaFilesRequest[]
  listTitles: ListTitlesRequest[]
  deleteFiles: DeleteMediaFilesRequest[]
}

function renderCinema(): Calls & ReturnType<typeof renderPortal> {
  const calls: Calls = {
    list: [],
    listTitles: [],
    deleteFiles: [],
  }
  const rendered = renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: {
      getViewer: () => superAdminViewer(),
    },
    cinemaHandlers: {
      listMediaFiles: (req) => {
        calls.list.push(req)
        if (req.seriesId) return SERIES_EPISODE_FILES
        if (req.filter === MediaFileFilter.UNMATCHED) return UNMATCHED_FILES
        return MOVIE_FILES
      },
      listTitles: (req) => {
        calls.listTitles.push(req)
        return SERIES_LIST
      },
      deleteMediaFiles: (req) => {
        calls.deleteFiles.push(req)
        return create(DeleteMediaFilesResponseSchema, {
          deletedMediaFileIds: req.mediaFileIds,
        })
      },
    },
  })
  return { ...calls, ...rendered }
}

describe('Super-Admin Cinema library route (/admin/cinema)', () => {
  it('hides the section and its nav entry from non-Super-Admins', async () => {
    const listMediaFiles = vi.fn()
    const listSources = vi.fn()
    const listDownloadJobs = vi.fn()
    renderPortal({
      initialPath: '/admin/cinema',
      cinemaHandlers: { listMediaFiles },
      sourcesHandlers: { listSources, listDownloadJobs },
    })

    expect(
      await screen.findByText('Super-Admin access required'),
    ).toBeInTheDocument()
    expect(listMediaFiles).not.toHaveBeenCalled()
    expect(listSources).not.toHaveBeenCalled()
    expect(listDownloadJobs).not.toHaveBeenCalled()
    expect(
      document.querySelector('a[href="/admin/cinema"]'),
    ).not.toBeInTheDocument()
  })

  it('browses matched movies, expands series by season inline, and shows unmatched files in a table', async () => {
    const { list, listTitles } = renderCinema()

    expect(await screen.findByText('Dune')).toBeInTheDocument()
    expect(screen.getByText('(2021)')).toBeInTheDocument()
    expect(screen.getByText('8 GB')).toBeInTheDocument()
    expect(screen.getByText('dune.mov')).toBeInTheDocument()
    expect(document.querySelector('a[href="/admin/cinema"]')).toHaveTextContent(
      'Cinema',
    )
    expect(list[0]?.filter).toBe(MediaFileFilter.MOVIES)

    fireEvent.click(screen.getByRole('tab', { name: 'Series' }))
    expect(await screen.findByText('The Bear')).toBeInTheDocument()
    expect(screen.getByText('2.5 GB')).toBeInTheDocument()
    expect(screen.getByText('2 episodes')).toBeInTheDocument()
    expect(listTitles).toHaveLength(1)
    expect(listTitles[0]?.kind).toBe(CatalogKind.SERIES)

    const seriesToggle = screen.getByRole('button', { name: /^The Bear/ })
    expect(seriesToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(seriesToggle)
    expect(seriesToggle).toHaveAttribute('aria-expanded', 'true')

    const season1Toggle = await screen.findByRole('button', {
      name: /^Season 1/,
    })
    expect(season1Toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Hands')).not.toBeInTheDocument()

    fireEvent.click(season1Toggle)
    expect(season1Toggle).toHaveAttribute('aria-expanded', 'true')
    const season1 = screen.getByRole('region', { name: 'Season 1' })
    expect(within(season1).getByText('S01E02')).toBeInTheDocument()
    expect(within(season1).getByText('Hands')).toBeInTheDocument()
    expect(within(season1).getByText('the-bear-1x02.mp4')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Expand all seasons' }))
    const season2 = screen.getByRole('region', { name: 'Season 2' })
    expect(within(season2).getByText('S02E01')).toBeInTheDocument()
    expect(within(season2).getByText('Beef')).toBeInTheDocument()
    expect(list.at(-1)?.seriesId).toBe('s-1')

    fireEvent.click(screen.getByRole('tab', { name: 'Unmatched' }))
    expect(await screen.findByText('home-movie.mp4')).toBeInTheDocument()
    expect(list.at(-1)?.filter).toBe(MediaFileFilter.UNMATCHED)
  })

  it('bulk deletes selected seasons and selected shows', async () => {
    const { deleteFiles } = renderCinema()

    fireEvent.click(await screen.findByRole('tab', { name: 'Series' }))
    fireEvent.click(await screen.findByRole('button', { name: /^The Bear/ }))
    await screen.findByRole('button', { name: /^Season 1/ })

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Season 1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Season 2' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete selected seasons' }),
    )

    let confirm = await screen.findByRole('alertdialog', {
      name: 'Delete 2 files?',
    })
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Delete 2 files' }),
    )
    // Both seasons' files go in one request.
    await waitFor(() => expect(deleteFiles).toHaveLength(1))
    expect(deleteFiles[0]?.mediaFileIds).toEqual(['file-2', 'file-2b'])

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select The Bear' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete selected shows (1)' }),
    )
    confirm = await screen.findByRole('alertdialog', {
      name: 'Delete 2 files?',
    })
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Delete 2 files' }),
    )
    await waitFor(() => expect(deleteFiles).toHaveLength(2))
    expect(deleteFiles[1]?.mediaFileIds).toEqual(['file-2', 'file-2b'])
  })

  it('splits the page into tabs and keeps the open tab in the URL', async () => {
    const { router } = renderCinema()

    // The library opens first, and the other sections stay off the page.
    expect(await screen.findByText('Library files')).toBeInTheDocument()
    expect(screen.queryByText('Sources')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }))
    expect(await screen.findByText('Sources')).toBeInTheDocument()
    expect(screen.queryByText('Library files')).not.toBeInTheDocument()
    expect(router.state.location.search).toEqual({ tab: 'settings' })
  })

  it('opens the tab the URL names', async () => {
    renderPortal({
      initialPath: '/admin/cinema?tab=downloads',
      iamHandlers: { getViewer: () => superAdminViewer() },
    })
    expect(
      await screen.findByRole('tab', { name: 'Downloads', selected: true }),
    ).toBeInTheDocument()
  })

  it('searches unmatched filenames on the server as you type and selects rows', async () => {
    const { list } = renderCinema()

    fireEvent.click(await screen.findByRole('tab', { name: 'Unmatched' }))
    expect(await screen.findByText('home-movie.mp4')).toBeInTheDocument()
    expect(list.at(-1)?.query).toBe('')

    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search by filename' }),
      { target: { value: ' home ' } },
    )
    // Searches once typing pauses, with no button press.
    await waitFor(() => expect(list.at(-1)?.query).toBe('home'))
    expect(list.at(-1)?.pageToken).toBe('')
    expect(screen.getByRole('searchbox')).toHaveValue(' home ')

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(
      screen.queryByRole('button', { name: 'Clear' }),
    ).not.toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select all rows on this page' }),
    )
    expect(screen.getByText('2 selected')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'mystery' },
    })
    // Enter searches right away.
    fireEvent.submit(screen.getByRole('searchbox').closest('form')!)
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument()
  })

  it('switches library tabs with 1, 2, and 3 and focuses the search box with /', async () => {
    renderCinema()
    expect(await screen.findByText('Dune')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: '/' })
    expect(
      screen.getByRole('searchbox', { name: 'Search movies' }),
    ).toHaveFocus()
    // Page keys are ignored while typing, so the 2 lands in the search box instead.
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: '2' })
    expect(screen.getByRole('tab', { name: 'Movies' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    screen.getByRole('searchbox').blur()

    fireEvent.keyDown(window, { key: '2' })
    expect(await screen.findByText('The Bear')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Series' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    fireEvent.keyDown(window, { key: '3' })
    expect(await screen.findByText('home-movie.mp4')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Maximize Unmatched files' }),
    ).toBeInTheDocument()
    fireEvent.keyDown(window, { key: '/' })
    expect(
      screen.getByRole('searchbox', { name: 'Search by filename' }),
    ).toHaveFocus()
    screen.getByRole('searchbox').blur()

    fireEvent.keyDown(window, { key: '1' })
    expect(await screen.findByText('Dune')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Movies' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('opens the match dialog for the highlighted unmatched file in the full table view', async () => {
    renderCinema()
    fireEvent.click(await screen.findByRole('tab', { name: 'Unmatched' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Maximize Unmatched files' }),
    )
    const view = await screen.findByRole('dialog', { name: 'Unmatched files' })
    expect(within(view).getByText('home-movie.mp4')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'Enter' })

    expect(
      await screen.findByRole('dialog', { name: 'Match home-movie.mp4' }),
    ).toBeInTheDocument()
  })

  it('keeps the Unmatched full view open when a tab key is pressed inside it', async () => {
    const { listTitles } = renderCinema()
    fireEvent.click(await screen.findByRole('tab', { name: 'Unmatched' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Maximize Unmatched files' }),
    )
    const view = await screen.findByRole('dialog', { name: 'Unmatched files' })

    fireEvent.keyDown(window, { key: '2' })

    expect(view).toBeInTheDocument()
    expect(listTitles).toHaveLength(0)

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(view).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: 'Unmatched' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    // Once the view is closed the tab keys work again.
    fireEvent.keyDown(window, { key: '2' })
    expect(await screen.findByText('The Bear')).toBeInTheDocument()
  })
})
