import { rankCandidates, type AddonCandidate } from '#/lib/addons/index.js'
import { describe, expect, it } from 'vitest'

function candidate(
  label: string,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return {
    source: { kind: 'url', url: `https://cdn.example/${label}.mkv` },
    label,
    filename: null,
    resolution: '1080p',
    releaseType: 'web',
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: null,
    hdr: null,
    sizeBytes: null,
    seeders: 10,
    ...overrides,
  }
}

function labels(candidates: AddonCandidate[]): string[] {
  return candidates.map((c) => c.label)
}

describe('rankCandidates', () => {
  it('drops pre-release copies, 3D, upscales, and wrong titles', () => {
    const ranked = rankCandidates(
      [
        candidate('cam', { releaseType: 'cam', resolution: null }),
        candidate('telesync', { releaseType: 'telesync', resolution: null }),
        candidate('telecine', { releaseType: 'telecine', resolution: null }),
        candidate('screener', { releaseType: 'screener', resolution: null }),
        candidate('3d', { is3d: true }),
        candidate('upscaled', { upscaled: true, resolution: '2160p' }),
        candidate('other-film', { titleMatch: false }),
        candidate('bluray', { releaseType: 'bluray' }),
        candidate('unknown-type', { releaseType: null }),
      ],
      { originalLanguage: 'en' },
    )
    expect(labels(ranked)).toEqual(['bluray', 'unknown-type'])
  })

  it('keeps English and original-language copies and drops other dubs', () => {
    const ranked = rankCandidates(
      [
        candidate('french-dub', { languages: ['fr'] }),
        candidate('hindi-dub', { languages: ['hi'] }),
        candidate('english', { languages: ['en'] }),
        candidate('japanese', { languages: ['ja'] }),
        candidate('italian-and-english', { languages: ['it', 'en'] }),
        candidate('no-language-info', { languages: [] }),
        candidate('multi-audio-french', {
          languages: ['fr'],
          multiAudio: true,
        }),
      ],
      { originalLanguage: 'ja' },
    )
    expect(labels(ranked)).toEqual([
      'english',
      'japanese',
      'italian-and-english',
      'no-language-info',
      'multi-audio-french',
    ])
  })

  it('accepts only English and unlabeled copies when the original language is unknown', () => {
    const ranked = rankCandidates(
      [
        candidate('german', { languages: ['de'] }),
        candidate('english', { languages: ['en'] }),
        candidate('unlabeled'),
      ],
      { originalLanguage: null },
    )
    expect(labels(ranked)).toEqual(['english', 'unlabeled'])
  })

  it('prefers 1080p, then 720p, then anything else, breaking ties by seeders', () => {
    const ranked = rankCandidates(
      [
        candidate('2160p-busy', { resolution: '2160p', seeders: 900 }),
        candidate('720p-busy', { resolution: '720p', seeders: 500 }),
        candidate('1080p-quiet', { resolution: '1080p', seeders: 5 }),
        candidate('480p', { resolution: '480p', seeders: 50 }),
        candidate('1080p-busy', { resolution: '1080p', seeders: 300 }),
        candidate('720p-quiet', { resolution: '720p', seeders: 1 }),
        candidate('no-resolution', { resolution: null, seeders: 1000 }),
      ],
      { originalLanguage: 'en' },
    )
    expect(labels(ranked)).toEqual([
      '1080p-busy',
      '1080p-quiet',
      '720p-busy',
      '720p-quiet',
      'no-resolution',
      '2160p-busy',
      '480p',
    ])
  })

  it('ranks unknown seeders last and keeps add-on order for remaining ties', () => {
    const ranked = rankCandidates(
      [
        candidate('direct-link', { seeders: null }),
        candidate('first', { seeders: 7 }),
        candidate('dead-torrent', { seeders: 0 }),
        candidate('second', { seeders: 7 }),
      ],
      { originalLanguage: 'en' },
    )
    expect(labels(ranked)).toEqual([
      'first',
      'second',
      'dead-torrent',
      'direct-link',
    ])
  })

  it('does not change the list it was given', () => {
    const input = [
      candidate('low', { seeders: 1 }),
      candidate('high', { seeders: 2 }),
    ]
    rankCandidates(input, { originalLanguage: 'en' })
    expect(labels(input)).toEqual(['low', 'high'])
  })
})
