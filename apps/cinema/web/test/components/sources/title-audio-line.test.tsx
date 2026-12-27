import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  GetTitleSeasonResponseSchema,
  type GetTitleResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  CheckTitleAudioChangeResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  RequestStatus,
  SetTitleAudioResponseSchema,
  type CheckTitleAudioChangeRequest,
  type SetTitleAudioRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import {
  changeAudio,
  findChangeAudioDialog,
  mainAudioSelect,
  pickMainAudio,
} from '#test/support/audio-language'
import { makeMovie } from '#test/support/cinema-catalog'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import {
  movieTitle,
  outsideTitle,
  seriesTitle,
} from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const RRR = 579974
const FRIEREN = 209867

const storedMovie = movieTitle(
  makeMovie({ id: 'm-rrr', tmdbId: RRR, title: 'RRR' }),
)
const episodes = [makeEpisode(1, 1), makeEpisode(1, 2), makeEpisode(1, 3)]
const storedShow = seriesTitle(
  makeFullSeries(
    { id: 's-frieren', tmdbId: FRIEREN, title: 'Frieren' },
    episodes,
  ),
)

// One server that several viewers can open the page on. stored holds the languages of the movie's
// copy, or of each episode's by number.
function fakeServer(
  title: GetTitleResponse,
  audio: { originalLanguage: string; mainAudioLanguage?: string },
  stored: string[] | Record<number, string[]> = [],
) {
  const changes: SetTitleAudioRequest[] = []
  const checks: CheckTitleAudioChangeRequest[] = []
  // The downloads on their way that any change affects, and whether saving or checking fails.
  const state = { failing: false, checkFailing: false, waiting: 0, running: 0 }
  let mainAudioLanguage = audio.mainAudioLanguage ?? ''
  const open = (initialPath: string) =>
    renderCinema({
      initialPath,
      cinemaHandlers: {
        getTitle: () => title,
        getTitleSeason: () =>
          create(GetTitleSeasonResponseSchema, {
            seasonNumber: 1,
            episodes,
            checked: true,
          }),
      },
      sourcesHandlers: {
        checkRequestable: () =>
          create(CheckRequestableResponseSchema, { requestable: true }),
        listMyRequests: () => create(ListMyRequestsResponseSchema),
        getRequestStatuses: (req) =>
          create(GetRequestStatusesResponseSchema, {
            titles: req.targets.map((target) => ({
              target,
              status: RequestStatus.READY,
              originalLanguage: audio.originalLanguage,
              mainAudioLanguage,
              storedAudioLanguages: Array.isArray(stored)
                ? stored
                : target.target.case === 'episode'
                  ? stored[target.target.value.episodeNumber]
                  : [],
            })),
          }),
        checkTitleAudioChange: (req) => {
          checks.push(req)
          if (state.checkFailing) {
            throw new ConnectError('denied', Code.PermissionDenied)
          }
          return create(CheckTitleAudioChangeResponseSchema, {
            waitingDownloads: state.waiting,
            runningDownloads: state.running,
          })
        },
        setTitleAudio: (req) => {
          if (state.failing) {
            throw new ConnectError('down', Code.Internal)
          }
          changes.push(req)
          mainAudioLanguage = req.audioLanguage
          return create(SetTitleAudioResponseSchema)
        },
      },
    })
  return { open, changes, checks, state }
}

function findLine(text: string) {
  return screen.findByText((_, element) =>
    Boolean(
      element?.tagName === 'P' && element.textContent === `${text} Change`,
    ),
  )
}

describe('The audio line of a movie', () => {
  it("shows a stored movie's audio languages", async () => {
    fakeServer(storedMovie, { originalLanguage: 'te' }, ['te', 'en']).open(
      '/movie/m-rrr',
    )

    expect(
      await findLine('Audio: Telugu (original), English'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Play' })).toBeInTheDocument()
  })

  it('stays short for an English original in English, and still has Change', async () => {
    fakeServer(storedMovie, { originalLanguage: 'en' }, ['en']).open(
      '/movie/m-rrr',
    )

    expect(await findLine('Audio: English')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Change audio' }),
    ).toBeInTheDocument()
  })

  it('switches to Hindi for every viewer, without a reload', async () => {
    const { open, changes } = fakeServer(
      storedMovie,
      { originalLanguage: 'te' },
      ['te'],
    )
    open('/movie/m-rrr')
    await findLine('Audio: Telugu (original)')
    await changeAudio('Hindi')

    expect(
      await findLine('Audio: Telugu (original, no Hindi copy yet)'),
    ).toBeInTheDocument()
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      title: { kind: CatalogKind.MOVIE, tmdbId: RRR },
      audioLanguage: 'hi',
    })

    cleanup()
    open('/movie/m-rrr')
    expect(
      await findLine('Audio: Telugu (original, no Hindi copy yet)'),
    ).toBeInTheDocument()
  })

  it('claims nothing about a copy with an untagged track', async () => {
    fakeServer(
      storedMovie,
      { originalLanguage: 'te', mainAudioLanguage: 'hi' },
      ['und'],
    ).open('/movie/m-rrr')

    expect(
      await findLine('Audio: Unknown · Original: Telugu'),
    ).toBeInTheDocument()
  })

  it('starts Change on the current language and says a stored copy stays for now', async () => {
    const { open, changes } = fakeServer(
      storedMovie,
      { originalLanguage: 'te', mainAudioLanguage: 'hi' },
      ['hi'],
    )
    open('/movie/m-rrr')
    fireEvent.click(await screen.findByRole('button', { name: 'Change audio' }))

    const dialog = await findChangeAudioDialog()
    expect(mainAudioSelect(dialog)).toHaveTextContent('Hindi')
    expect(
      within(dialog).getByText(
        'Everyone gets this movie in this language. A copy already in the library stays until one in the new language is found.',
      ),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(changes).toHaveLength(0)
  })

  it('says so when the change fails, and keeps the line', async () => {
    const { open, state } = fakeServer(
      storedMovie,
      { originalLanguage: 'te' },
      ['te'],
    )
    state.failing = true
    open('/movie/m-rrr')
    await changeAudio('Hindi')

    expect(
      await screen.findByText("Couldn't change the audio."),
    ).toBeInTheDocument()
    expect(await findLine('Audio: Telugu (original)')).toBeInTheDocument()
  })

  it('shows on a movie outside the library, whose Change mentions no copy', async () => {
    fakeServer(outsideTitle(CatalogKind.MOVIE, RRR, { title: 'RRR' }), {
      originalLanguage: 'te',
    }).open(`/title/movie/${RRR}`)

    expect(await findLine('Audio: Telugu (original)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change audio' }))
    expect(
      within(await findChangeAudioDialog()).getByText(
        'Everyone gets this movie in this language.',
      ),
    ).toBeInTheDocument()
  })
})

describe('The audio line of a show', () => {
  it('marks only the stored episodes that lack the main audio', async () => {
    const { open, changes } = fakeServer(
      storedShow,
      { originalLanguage: 'ja' },
      { 1: ['ja'], 2: ['ja', 'hi'], 3: ['ja', 'und'] },
    )
    open('/series/s-frieren')
    expect(await findLine('Audio: Japanese (original)')).toBeInTheDocument()
    expect(screen.queryByText(/copy yet/)).toBeNull()

    await changeAudio('Hindi')

    expect(
      await findLine('Audio: Hindi · Original: Japanese'),
    ).toBeInTheDocument()
    const note = await screen.findByText('Audio: Japanese (no Hindi copy yet)')
    expect(note.closest('li')).toHaveTextContent('Episode 1.1')
    expect(screen.getAllByText(/copy yet/)).toHaveLength(1)
    expect(changes[0]?.title).toMatchObject({
      kind: CatalogKind.SERIES,
      tmdbId: FRIEREN,
    })
  })

  it('shows on a show outside the library', async () => {
    fakeServer(
      outsideTitle(CatalogKind.SERIES, FRIEREN, { title: 'Frieren' }),
      { originalLanguage: 'ja', mainAudioLanguage: 'en' },
    ).open(`/title/series/${FRIEREN}`)

    expect(
      await findLine('Audio: English · Original: Japanese'),
    ).toBeInTheDocument()
  })
})

describe('Changing audio while downloads are on their way', () => {
  async function openChange(server: ReturnType<typeof fakeServer>) {
    server.open('/series/s-frieren')
    fireEvent.click(await screen.findByRole('button', { name: 'Change audio' }))
    return findChangeAudioDialog()
  }

  it.each([
    [
      { waiting: 3, running: 1 },
      [
        '3 waiting downloads switch to Hindi.',
        '1 running download finishes in its current language, and is replaced once a Hindi copy is found.',
      ],
    ],
    [{ waiting: 1, running: 0 }, ['1 waiting download switches to Hindi.']],
    [
      { waiting: 0, running: 2 },
      [
        '2 running downloads finish in their current language, and are replaced once Hindi copies are found.',
      ],
    ],
  ])('warns about %o before saving', async (downloads, sentences) => {
    const server = fakeServer(storedShow, { originalLanguage: 'ja' })
    Object.assign(server.state, downloads)
    const dialog = await openChange(server)
    expect(within(dialog).queryByRole('alert')).toBeNull()

    await pickMainAudio(dialog, 'Hindi')

    const warning = await within(dialog).findByRole('alert')
    expect(
      [...warning.querySelectorAll('p')].map((line) => line.textContent),
    ).toEqual(sentences)
    expect(server.checks[0]).toMatchObject({
      title: { kind: CatalogKind.SERIES, tmdbId: FRIEREN },
      audioLanguage: 'hi',
    })
    expect(server.changes).toHaveLength(0)

    const confirm = within(dialog).getByRole('button', {
      name: 'Change anyway',
    })
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)
    await waitFor(() => expect(server.changes).toHaveLength(1))
  })

  it('does not warn when nothing is on its way, or after picking the current language again', async () => {
    const server = fakeServer(storedShow, { originalLanguage: 'ja' })
    const dialog = await openChange(server)
    await pickMainAudio(dialog, 'Hindi')
    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: 'Save' }),
      ).toBeEnabled(),
    )
    expect(server.checks).toHaveLength(1)
    expect(within(dialog).queryByRole('alert')).toBeNull()

    server.state.waiting = 1
    await pickMainAudio(dialog, 'Tamil')
    await within(dialog).findByRole('alert')
    await pickMainAudio(dialog, 'Japanese')
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull())
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('says when it could not check, and still saves', async () => {
    const server = fakeServer(storedShow, { originalLanguage: 'ja' })
    server.state.checkFailing = true
    const dialog = await openChange(server)
    await pickMainAudio(dialog, 'Hindi')

    expect(
      await within(dialog).findByText(
        "Couldn't check if this affects downloads on their way.",
      ),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(server.changes).toHaveLength(1))
  })
})
