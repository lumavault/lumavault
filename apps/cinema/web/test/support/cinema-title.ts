import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  CatalogKind,
  GetTitleResponseSchema,
  OutsideTitleSchema,
  TitleState,
  type CatalogSeasonSummary,
  type GetTitleResponse,
  type Movie,
  type Series,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { TitleCredits } from '#/components/title/cast-and-crew'

type TitleInit = Partial<TitleCredits> & {
  state?: TitleState
  // Every season TMDB lists for a series.
  seasons?: CatalogSeasonSummary[]
}

// The title call's answer for a library movie.
export function movieTitle(
  movie: Movie,
  init: TitleInit = {},
): GetTitleResponse {
  return create(GetTitleResponseSchema, {
    kind: CatalogKind.MOVIE,
    tmdbId: movie.tmdbId,
    state: movie.available ? TitleState.PLAYABLE : TitleState.EVICTED,
    title: { case: 'movie', value: movie },
    ...init,
  })
}

// The title call's answer for a library series.
export function seriesTitle(
  series: Series,
  init: TitleInit = {},
): GetTitleResponse {
  return create(GetTitleResponseSchema, {
    kind: CatalogKind.SERIES,
    tmdbId: series.tmdbId,
    state: TitleState.PLAYABLE,
    title: { case: 'series', value: series },
    ...init,
  })
}

// The title call's answer for a title outside the library.
export function outsideTitle(
  kind: CatalogKind,
  tmdbId: number,
  basics: MessageInitShape<typeof OutsideTitleSchema> & { title: string },
  init: TitleInit = {},
): GetTitleResponse {
  return create(GetTitleResponseSchema, {
    kind,
    tmdbId,
    state: TitleState.NOT_IN_LIBRARY,
    title: {
      case: 'outsideTitle',
      value: {
        overview: `${basics.title} overview.`,
        posterUrl: `https://art.test/tmdb-${tmdbId}/poster`,
        backdropUrl: `https://art.test/tmdb-${tmdbId}/backdrop`,
        ...basics,
      },
    },
    ...init,
  })
}
