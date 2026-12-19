import type { cinemaVideoVariants } from '#/db/schemas/cinema.js'

/** A video variant row in cinema.video_variants. */
export type VideoVariantRow = typeof cinemaVideoVariants.$inferSelect
