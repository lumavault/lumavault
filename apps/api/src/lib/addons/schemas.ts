import { z } from 'zod'

const resourceObjectSchema = z.object({
  name: z.string(),
  types: z.array(z.string()).nullish(),
  idPrefixes: z.array(z.string()).nullish(),
})

export const manifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().nullish(),
  description: z.string().nullish(),
  types: z.array(z.string()).default([]),
  idPrefixes: z.array(z.string()).nullish(),
  resources: z.array(z.union([z.string(), resourceObjectSchema])).default([]),
})

export const streamsEnvelopeSchema = z.object({
  streams: z.array(z.unknown()).default([]),
})

export const streamSchema = z.object({
  name: z.string().nullish(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  url: z.string().nullish(),
  infoHash: z.string().nullish(),
  fileIdx: z.number().int().nonnegative().nullish(),
  sources: z.array(z.string()).nullish(),
  behaviorHints: z
    .object({
      filename: z.string().nullish(),
      videoSize: z.number().nonnegative().nullish(),
      bingeGroup: z.string().nullish(),
    })
    .nullish(),
})

export const metaEnvelopeSchema = z.object({
  meta: z.object({ videos: z.array(z.unknown()).nullish() }).nullish(),
})

export const videoSchema = z.object({
  season: z.number().int().nonnegative(),
  episode: z.number().int().positive(),
  released: z.string().nullish(),
})

export type ManifestPayload = z.infer<typeof manifestSchema>
export type StreamPayload = z.infer<typeof streamSchema>
