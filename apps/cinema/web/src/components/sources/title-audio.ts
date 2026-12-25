import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  type SourceTarget,
  type TitleRequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  createConnectQueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@lumavault/ui/rpc'
import {
  languageName,
  type AudioTitleKind,
} from '#/components/sources/audio-language-dialog'
import {
  ENGLISH,
  MAX_STATUS_TARGETS,
  UNTAGGED_LANGUAGE,
} from '#/components/sources/constants'
import {
  episodeTarget,
  movieTarget,
} from '#/components/sources/use-request-status'
import { toast } from 'sonner'

// A title's original and main audio, and the languages of its stored copy, empty when none is.
export type CopyAudio = Pick<
  TitleRequestStatus,
  'originalLanguage' | 'mainAudioLanguage' | 'storedAudioLanguages'
>

// The language the title should play in, empty when nobody chose one and the original is unknown.
export function mainAudioOf(
  audio: Pick<CopyAudio, 'originalLanguage' | 'mainAudioLanguage'>,
): string {
  return audio.mainAudioLanguage || audio.originalLanguage
}

// The main audio when the stored copy is known to lack it, otherwise empty. An untagged track may
// be the main audio, so a copy with one lacks nothing for sure.
function missingMainAudio(audio: CopyAudio): string {
  const main = mainAudioOf(audio)
  const stored = audio.storedAudioLanguages
  return stored.length === 0 ||
    stored.includes(main) ||
    stored.includes(UNTAGGED_LANGUAGE)
    ? ''
    : main
}

// The main audio first and an untagged track last. The rest keep the order of the copy's tracks.
function listedLanguages(audio: CopyAudio): string[] {
  const main = mainAudioOf(audio)
  if (audio.storedAudioLanguages.length === 0) {
    return [main || UNTAGGED_LANGUAGE]
  }
  const rank = (code: string) =>
    code === main ? 0 : code === UNTAGGED_LANGUAGE ? 2 : 1
  return [...audio.storedAudioLanguages].sort((a, b) => rank(a) - rank(b))
}

// Writes the languages with their notes in brackets, and says after the last one when the main
// audio is missing.
function audioText(audio: CopyAudio, original: string): string {
  const missing = missingMainAudio(audio)
  const names = listedLanguages(audio).map((code, index, codes) => {
    const notes = [
      code === original ? 'original' : '',
      missing && index === codes.length - 1
        ? `no ${languageName(missing)} copy yet`
        : '',
    ].filter(Boolean)
    const name = code === UNTAGGED_LANGUAGE ? 'Unknown' : languageName(code)
    return notes.length > 0 ? `${name} (${notes.join(', ')})` : name
  })
  return `Audio: ${names.join(', ')}`
}

/**
 * The audio line of a title page: the stored copy's languages, or the main audio when none is
 * stored, and the original language. An English original in English gets no extra words.
 */
export function titleAudioText(audio: CopyAudio): string {
  const original = audio.originalLanguage
  const plain = original === ENGLISH && mainAudioOf(audio) === ENGLISH
  const text = audioText(audio, plain ? '' : original)
  return !original || listedLanguages(audio).includes(original)
    ? text
    : `${text} · Original: ${languageName(original)}`
}

/** What a stored episode's row says when it lacks the show's main audio, otherwise undefined. */
export function episodeAudioText(audio: CopyAudio): string | undefined {
  return missingMainAudio(audio) ? audioText(audio, '') : undefined
}

// Reads the audio of movies or episodes without following their downloads, as useRequestStatuses
// does.
function useAudioStatuses(targets: SourceTarget[]) {
  return useQuery(
    CinemaSourcesService.method.getRequestStatuses,
    { targets },
    { enabled: targets.length > 0 },
  )
}

/** The audio of a movie or whole show. A show has no stored languages, since episodes differ. */
export function useTitleAudio(kind: AudioTitleKind, tmdbId: number) {
  // Any episode carries its show's audio, whether or not that episode exists.
  const target =
    kind === 'movie' ? movieTarget(tmdbId) : episodeTarget(tmdbId, 1, 1)
  const query = useAudioStatuses([target])
  const status = query.data?.titles[0]
  const audio: CopyAudio | undefined = status && {
    originalLanguage: status.originalLanguage,
    mainAudioLanguage: status.mainAudioLanguage,
    storedAudioLanguages: kind === 'movie' ? status.storedAudioLanguages : [],
  }
  return { audio, isPending: query.isPending }
}

/** What each stored episode's row says about its audio, by episode number. Most say nothing. */
export function useEpisodeAudioTexts(
  tmdbSeriesId: number,
  seasonNumber: number,
  episodeNumbers: number[],
): Map<number, string> {
  // Episodes past what one call takes go without a note.
  const numbers = episodeNumbers.slice(0, MAX_STATUS_TARGETS)
  const query = useAudioStatuses(
    numbers.map((number) => episodeTarget(tmdbSeriesId, seasonNumber, number)),
  )
  const texts = new Map<number, string>()
  // Answers come in the order asked.
  query.data?.titles.forEach((status, index) => {
    const number = numbers[index]
    const text = episodeAudioText(status)
    if (number !== undefined && text) {
      texts.set(number, text)
    }
  })
  return texts
}

function titleRef(kind: AudioTitleKind, tmdbId: number) {
  return {
    kind: kind === 'movie' ? CatalogKind.MOVIE : CatalogKind.SERIES,
    tmdbId,
  }
}

/** Counts the downloads on their way that changing to the language affects, asked anew each time. */
export function useAudioChangeCheck(
  kind: AudioTitleKind,
  tmdbId: number,
  audioLanguage: string,
  enabled: boolean,
) {
  return useQuery(
    CinemaSourcesService.method.checkTitleAudioChange,
    { title: titleRef(kind, tmdbId), audioLanguage },
    { enabled, staleTime: 0 },
  )
}

/** Changes the main audio of a movie or whole show for every viewer, then reloads the page's. */
export function useSetTitleAudio(kind: AudioTitleKind, tmdbId: number) {
  const queryClient = useQueryClient()
  const mutation = useMutation(CinemaSourcesService.method.setTitleAudio, {
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaSourcesService.method.getRequestStatuses,
          cardinality: 'finite',
        }),
      }),
    onError: () => toast.error("Couldn't change the audio."),
  })
  return {
    setAudio: (audioLanguage: string) =>
      mutation.mutate({
        title: titleRef(kind, tmdbId),
        audioLanguage,
      }),
    isPending: mutation.isPending,
  }
}
