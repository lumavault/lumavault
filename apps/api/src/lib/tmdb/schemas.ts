import { z } from 'zod'

export const searchEnvelopeSchema = z.object({
  results: z.array(z.unknown()).default([]),
})

export const movieSearchItemSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  overview: z.string().nullish(),
  release_date: z.string().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
})

export const tvSearchItemSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  overview: z.string().nullish(),
  first_air_date: z.string().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
})

export const movieDetailsSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  overview: z.string().nullish(),
  release_date: z.string().nullish(),
  runtime: z.number().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
  original_language: z.string().nullish(),
})

export const seasonSummarySchema = z.object({
  season_number: z.number().int().nonnegative(),
  name: z.string().nullish(),
  episode_count: z.number().int().nonnegative().default(0),
  air_date: z.string().nullish(),
})

export const seriesDetailsSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  overview: z.string().nullish(),
  first_air_date: z.string().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
  original_language: z.string().nullish(),
  seasons: z.array(seasonSummarySchema).default([]),
})

export const episodeDetailsSchema = z.object({
  id: z.number().int().positive(),
  episode_number: z.number().int().positive(),
  name: z.string().nullish(),
  overview: z.string().nullish(),
  air_date: z.string().nullish(),
  runtime: z.number().nullish(),
  still_path: z.string().nullish(),
})

export const seasonDetailsSchema = z.object({
  season_number: z.number().int().nonnegative().optional(),
  episodes: z.array(episodeDetailsSchema).default([]),
})

export const externalIdsSchema = z.object({
  imdb_id: z.string().nullish(),
})

export const originalLanguageSchema = z.object({
  original_language: z.string().nullish(),
})

// Optional sections of a details response. A section that is missing or malformed reads as
// empty so one bad part never fails the whole title.
function lenientList<T extends z.ZodType>(item: T) {
  return z
    .array(z.unknown())
    .catch([])
    .default([])
    .transform((raw): z.output<T>[] =>
      raw.flatMap((entry) => {
        const parsed = item.safeParse(entry)
        return parsed.success ? [parsed.data as z.output<T>] : []
      }),
    )
}

const genreSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
})

const personFields = {
  id: z.number().int().positive(),
  name: z.string().min(1),
  profile_path: z.string().nullish(),
}

const movieCastSchema = z.object({
  ...personFields,
  character: z.string().nullish(),
  order: z.number().nullish(),
})

const crewSchema = z.object({
  ...personFields,
  job: z.string().nullish(),
})

const aggregateCastSchema = z.object({
  ...personFields,
  order: z.number().nullish(),
  total_episode_count: z.number().nullish(),
  roles: lenientList(
    z.object({
      character: z.string().nullish(),
      episode_count: z.number().nullish(),
    }),
  ),
})

const videoSchema = z.object({
  key: z.string().min(1),
  name: z.string().nullish(),
  site: z.string().nullish(),
  type: z.string().nullish(),
  official: z.boolean().nullish(),
  published_at: z.string().nullish(),
})

const releaseDatesSchema = z.object({
  iso_3166_1: z.string(),
  release_dates: lenientList(
    z.object({
      certification: z.string().nullish(),
      type: z.number().nullish(),
    }),
  ),
})

const contentRatingSchema = z.object({
  iso_3166_1: z.string(),
  rating: z.string().nullish(),
})

const section = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).nullish().catch(undefined)

const similarMovieSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  overview: z.string().nullish(),
  release_date: z.string().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
})

const similarSeriesSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  overview: z.string().nullish(),
  first_air_date: z.string().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
})

// Basics are lenient too: the details backfill stores none of them, so a malformed one must not
// fail the title.
const lenientText = z.string().nullish().catch(undefined)

const detailsCommonShape = {
  id: z.number().int().positive(),
  overview: lenientText,
  poster_path: lenientText,
  backdrop_path: lenientText,
  vote_average: z.number().nullish().catch(undefined),
  vote_count: z.number().nullish().catch(undefined),
  genres: lenientList(genreSchema),
  videos: section({ results: lenientList(videoSchema) }),
}

export const movieFullDetailsSchema = z.object({
  ...detailsCommonShape,
  title: lenientText,
  release_date: lenientText,
  credits: section({
    cast: lenientList(movieCastSchema),
    crew: lenientList(crewSchema),
  }),
  release_dates: section({ results: lenientList(releaseDatesSchema) }),
  recommendations: section({ results: lenientList(similarMovieSchema) }),
  similar: section({ results: lenientList(similarMovieSchema) }),
})

export const seriesFullDetailsSchema = z.object({
  ...detailsCommonShape,
  name: lenientText,
  first_air_date: lenientText,
  created_by: lenientList(z.object(personFields)),
  aggregate_credits: section({ cast: lenientList(aggregateCastSchema) }),
  content_ratings: section({ results: lenientList(contentRatingSchema) }),
  recommendations: section({ results: lenientList(similarSeriesSchema) }),
  similar: section({ results: lenientList(similarSeriesSchema) }),
  seasons: lenientList(seasonSummarySchema),
})

const alternativeTitleSchema = z.object({
  iso_3166_1: z.string(),
  title: z.string(),
})

// The names request must give a usable title, year and seasons, so those are strict. The other
// names and countries are extras: a missing or malformed one reads as empty.
export const movieNamesSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  release_date: z.string().nullish(),
  original_title: lenientText,
  origin_country: lenientList(z.string()),
  // Movies list alternative titles under titles, series under results.
  alternative_titles: section({ titles: lenientList(alternativeTitleSchema) }),
})

export const seriesNamesSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  first_air_date: z.string().nullish(),
  original_name: lenientText,
  origin_country: lenientList(z.string()),
  alternative_titles: section({ results: lenientList(alternativeTitleSchema) }),
  seasons: z.array(seasonSummarySchema).default([]),
})
