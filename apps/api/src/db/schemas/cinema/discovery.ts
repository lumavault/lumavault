import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { user } from '../auth.js'
import { cinemaMovies, cinemaSeries } from '../cinema.js'
import { iamObjectClaims } from '../iam.js'
import { cinemaSchema } from '../namespaces.js'

// Tables in the cinema Postgres schema for Cinema Discovery: the genres, people, credits and
// similar titles the details worker fetches from TMDB, and each viewer's My List. Rows that
// belong to a title name exactly one movie or series and go when the title is deleted.

// Enums

export const cinemaTitleKind = cinemaSchema.enum('title_kind', [
  'movie',
  'series',
])

export const cinemaCreditRole = cinemaSchema.enum('credit_role', [
  'cast',
  'director',
  'creator',
])

// Genres

// One row per TMDB genre. Series genres that TMDB combines are stored as the matching movie
// genres, so one genre filter covers both.
export const cinemaGenres = cinemaSchema.table(
  'genres',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id').notNull().unique(),
    name: text('name').notNull(),
  },
  (t) => [
    check('genres_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    check('genres_name_nonempty', sql`length(btrim(${t.name})) > 0`),
  ],
)

// Links a movie or series to one of its genres.
export const cinemaTitleGenres = cinemaSchema.table(
  'title_genres',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    genreId: uuid('genre_id')
      .notNull()
      .references(() => cinemaGenres.id, { onDelete: 'cascade' }),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'cascade',
    }),
    seriesId: uuid('series_id').references(() => cinemaSeries.id, {
      onDelete: 'cascade',
    }),
  },
  (t) => [
    check(
      'title_genres_exactly_one_title',
      sql`(${t.movieId} is not null) <> (${t.seriesId} is not null)`,
    ),
    uniqueIndex('title_genres_movie_genre_unique')
      .on(t.movieId, t.genreId)
      .where(sql`${t.movieId} is not null`),
    uniqueIndex('title_genres_series_genre_unique')
      .on(t.seriesId, t.genreId)
      .where(sql`${t.seriesId} is not null`),
    // Serves the genre filter.
    index('title_genres_genre_id_idx').on(t.genreId),
  ],
)

// People

// One row per TMDB person, shared by every title that credits them. The photo is copied into
// LumaVault by the art worker with the same retry state as posters.
export const cinemaPeople = cinemaSchema.table(
  'people',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id').notNull().unique(),
    name: text('name').notNull(),
    photoPath: text('photo_path'),
    photoSyncedPath: text('photo_synced_path'),
    // Failed copies in a row, when the art worker may try again, and the TMDB path it gave
    // up on after repeated 404s. A new path is tried again.
    photoFailures: integer('photo_failures').notNull().default(0),
    photoNextTryAt: timestamp('photo_next_try_at', { withTimezone: true }),
    photoGaveUpPath: text('photo_gave_up_path'),
    photoObjectId: text('photo_object_id').references(
      () => iamObjectClaims.objectId,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('people_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    check('people_name_nonempty', sql`length(btrim(${t.name})) > 0`),
    check('people_photo_failures_nonnegative', sql`${t.photoFailures} >= 0`),
    // Trigram index so a contains match on a person's name stays fast.
    index('people_name_trgm_idx').using('gin', t.name.op('gin_trgm_ops')),
  ],
)

// Credits

// Links a person to a movie or series in one role. A person billed twice in the same role is
// one row with the character names joined. Position orders credits within a title and role.
export const cinemaCredits = cinemaSchema.table(
  'credits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id')
      .notNull()
      .references(() => cinemaPeople.id, { onDelete: 'cascade' }),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'cascade',
    }),
    seriesId: uuid('series_id').references(() => cinemaSeries.id, {
      onDelete: 'cascade',
    }),
    role: cinemaCreditRole('role').notNull(),
    // Character name for a cast credit, null when TMDB has none.
    character: text('character'),
    position: integer('position').notNull(),
  },
  (t) => [
    check(
      'credits_exactly_one_title',
      sql`(${t.movieId} is not null) <> (${t.seriesId} is not null)`,
    ),
    check(
      'credits_character_only_for_cast',
      sql`${t.character} is null or ${t.role} = 'cast'`,
    ),
    check('credits_position_nonnegative', sql`${t.position} >= 0`),
    uniqueIndex('credits_movie_person_role_unique')
      .on(t.movieId, t.personId, t.role)
      .where(sql`${t.movieId} is not null`),
    uniqueIndex('credits_series_person_role_unique')
      .on(t.seriesId, t.personId, t.role)
      .where(sql`${t.seriesId} is not null`),
    // Serves the person filter.
    index('credits_person_id_idx').on(t.personId),
  ],
)

// Similar titles

// An ordered list of TMDB titles similar to a movie or series, kept whether or not they are
// in the library. Whether one is in the library is worked out when read, by kind and TMDB ID.
export const cinemaSimilarTitles = cinemaSchema.table(
  'similar_titles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'cascade',
    }),
    seriesId: uuid('series_id').references(() => cinemaSeries.id, {
      onDelete: 'cascade',
    }),
    position: integer('position').notNull(),
    kind: cinemaTitleKind('kind').notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    overview: text('overview').notNull().default(''),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
  },
  (t) => [
    check(
      'similar_titles_exactly_one_title',
      sql`(${t.movieId} is not null) <> (${t.seriesId} is not null)`,
    ),
    check('similar_titles_position_nonnegative', sql`${t.position} >= 0`),
    check('similar_titles_tmdb_id_positive', sql`${t.tmdbId} > 0`),
    check(
      'similar_titles_year_positive',
      sql`${t.year} is null or ${t.year} > 0`,
    ),
    uniqueIndex('similar_titles_movie_position_unique')
      .on(t.movieId, t.position)
      .where(sql`${t.movieId} is not null`),
    uniqueIndex('similar_titles_series_position_unique')
      .on(t.seriesId, t.position)
      .where(sql`${t.seriesId} is not null`),
    // Serves the library join and the outside-title lookup.
    index('similar_titles_kind_tmdb_id_idx').on(t.kind, t.tmdbId),
  ],
)

// My List

// One row per viewer and saved movie or series. Rows stay when the title's file is evicted.
export const cinemaMyList = cinemaSchema.table(
  'my_list',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    movieId: uuid('movie_id').references(() => cinemaMovies.id, {
      onDelete: 'cascade',
    }),
    seriesId: uuid('series_id').references(() => cinemaSeries.id, {
      onDelete: 'cascade',
    }),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'my_list_exactly_one_title',
      sql`(${t.movieId} is not null) <> (${t.seriesId} is not null)`,
    ),
    uniqueIndex('my_list_user_movie_unique')
      .on(t.userId, t.movieId)
      .where(sql`${t.movieId} is not null`),
    uniqueIndex('my_list_user_series_unique')
      .on(t.userId, t.seriesId)
      .where(sql`${t.seriesId} is not null`),
    index('my_list_user_added_at_idx').on(t.userId, t.addedAt, t.id),
  ],
)
