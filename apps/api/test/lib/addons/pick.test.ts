import {
  rankCandidates,
  type AddonCandidate,
  type CandidateContext,
  type CandidateDropReason,
  type CandidateRanking,
} from '#/lib/addons/index.js'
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
    audioCodec: null,
    container: null,
    hdr: null,
    sizeBytes: null,
    seeders: 10,
    ...overrides,
  }
}

function whenReady(originalLanguage: string | null): CandidateContext {
  return {
    mode: 'when_ready',
    originalLanguage,
    releaseYear: null,
    runtimeMinutes: null,
  }
}

// Labels of the ranked candidates, best first, whether stored or not.
function labels(ranking: CandidateRanking): string[] {
  return ranking.candidates
    .filter((r) => r.verdict.kind !== 'dropped')
    .map((r) => r.candidate.label)
}

function dropReasons(
  ranking: CandidateRanking,
): Record<string, CandidateDropReason> {
  const reasons: Record<string, CandidateDropReason> = {}
  for (const { candidate, verdict } of ranking.candidates) {
    if (verdict.kind === 'dropped') {
      reasons[candidate.label] = verdict.reason
    }
  }
  return reasons
}

describe('rankCandidates when ready', () => {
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
      whenReady('en'),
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
      whenReady('ja'),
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
      whenReady(null),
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
      whenReady('en'),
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
      whenReady('en'),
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
    rankCandidates(input, whenReady('en'))
    expect(input.map((c) => c.label)).toEqual(['low', 'high'])
  })
})

// A torrent that passes the ASAP floor for a two hour film, unless overridden.
function torrent(
  label: string,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return candidate(label, {
    source: {
      kind: 'torrent',
      infoHash: '0123456789abcdef0123456789abcdef01234567',
      fileIndex: 0,
      trackers: [],
    },
    videoCodec: 'h264',
    audioCodec: 'ac3',
    container: 'mkv',
    sizeBytes: 4 * 1024 ** 3,
    ...overrides,
  })
}

function asap(overrides: Partial<CandidateContext> = {}): CandidateContext {
  return {
    mode: 'asap',
    originalLanguage: 'en',
    releaseYear: 2024,
    runtimeMinutes: 120,
    ...overrides,
  }
}

describe('rankCandidates for ASAP', () => {
  it('never puts a cam copy, a 480p file, or an HEVC file first', () => {
    const samples: AddonCandidate[][] = [
      [
        torrent('cam', {
          releaseType: 'cam',
          resolution: null,
          seeders: 900,
          container: 'mp4',
          audioCodec: 'aac',
        }),
        torrent('480p', {
          resolution: '480p',
          seeders: 800,
          container: 'mp4',
          audioCodec: 'aac',
        }),
        torrent('hevc', { videoCodec: 'hevc', seeders: 700 }),
        torrent('720p-mkv', { resolution: '720p', seeders: 4 }),
      ],
      [
        torrent('hevc-direct-looking', {
          videoCodec: 'hevc',
          container: 'mp4',
          audioCodec: 'aac',
          seeders: 500,
        }),
        torrent('telesync', { releaseType: 'telesync', resolution: null }),
        torrent('1080p-unknown-codec', { videoCodec: null, seeders: 3 }),
      ],
    ]
    for (const sample of samples) {
      const first = labels(rankCandidates(sample, asap()))[0]
      expect([
        'cam',
        'telesync',
        '480p',
        'hevc',
        'hevc-direct-looking',
      ]).not.toContain(first)
    }
  })

  it('puts MP4 with H.264 and AAC first, then the rest by resolution and seeders', () => {
    const ranked = rankCandidates(
      [
        torrent('1080p-mkv', { seeders: 400 }),
        torrent('720p-direct', {
          resolution: '720p',
          container: 'mp4',
          audioCodec: 'aac',
          seeders: 5,
        }),
        torrent('1080p-direct', {
          container: 'mp4',
          audioCodec: 'aac',
          seeders: 5,
        }),
        torrent('1080p-mp4-ac3', { container: 'mp4', seeders: 50 }),
        torrent('2160p-mkv', { resolution: '2160p', seeders: 900 }),
      ],
      asap(),
    )
    expect(labels(ranked)).toEqual([
      '1080p-direct',
      '720p-direct',
      '1080p-mkv',
      '1080p-mp4-ac3',
      '2160p-mkv',
    ])
  })

  it('drops XviD, DivX, and HEVC but keeps an unknown codec', () => {
    const ranked = rankCandidates(
      [
        torrent('xvid', { videoCodec: 'xvid' }),
        torrent('divx', { videoCodec: 'divx' }),
        torrent('hevc', { videoCodec: 'hevc' }),
        torrent('av1', { videoCodec: 'av1' }),
        torrent('unknown', { videoCodec: null }),
      ],
      asap(),
    )
    expect(labels(ranked)).toEqual(['av1', 'unknown'])
  })

  it('needs 3 seeders, a known size, and a torrent source', () => {
    const ranked = rankCandidates(
      [
        torrent('two-seeders', { seeders: 2 }),
        torrent('unknown-seeders', { seeders: null }),
        torrent('unknown-size', { sizeBytes: null }),
        candidate('https', { sizeBytes: 4 * 1024 ** 3, seeders: null }),
        torrent('three-seeders', { seeders: 3 }),
      ],
      asap(),
    )
    expect(labels(ranked)).toEqual(['three-seeders'])
  })

  it('needs at least 0.4 GiB per hour, and skips that check when runtime is unknown', () => {
    const list = [
      torrent('0.3-gib-per-hour', { sizeBytes: 0.6 * 1024 ** 3 }),
      torrent('0.5-gib-per-hour', { sizeBytes: 1024 ** 3 }),
    ]
    expect(labels(rankCandidates(list, asap()))).toEqual(['0.5-gib-per-hour'])
    expect(
      labels(rankCandidates(list, asap({ runtimeMinutes: null }))),
    ).toEqual(['0.3-gib-per-hour', '0.5-gib-per-hour'])
  })

  it('takes unknown resolution only from a disc release of 1 GiB per hour', () => {
    const list = [
      torrent('bluray-big', { resolution: null, releaseType: 'bluray' }),
      torrent('dvd-small', {
        resolution: null,
        releaseType: 'dvd',
        sizeBytes: 1.5 * 1024 ** 3,
      }),
      torrent('web-big', { resolution: null, releaseType: 'web' }),
      torrent('unknown-type', { resolution: null, releaseType: null }),
    ]
    expect(labels(rankCandidates(list, asap()))).toEqual(['bluray-big'])
    const unknownRuntime = rankCandidates(list, asap({ runtimeMinutes: null }))
    expect(unknownRuntime.usedFallback).toBe(true)
    expect(
      unknownRuntime.candidates.every((r) => r.playNowReason === 'low_resolution'),
    ).toBe(true)
  })

  it('allows 576p or a DVD source only for films before 1970', () => {
    const list = [
      torrent('576p', { resolution: '576p' }),
      torrent('480p-dvd', { resolution: '480p', releaseType: 'dvd' }),
      torrent('480p-web', { resolution: '480p', releaseType: 'web' }),
      torrent('720p', { resolution: '720p' }),
    ]
    expect(labels(rankCandidates(list, asap({ releaseYear: 1954 })))).toEqual([
      '720p',
      '576p',
      '480p-dvd',
    ])
    expect(labels(rankCandidates(list, asap({ releaseYear: 1970 })))).toEqual([
      '720p',
    ])
    expect(labels(rankCandidates(list, asap({ releaseYear: null })))).toEqual([
      '720p',
    ])
  })

  it('keeps the When ready language, 3D, and upscale rules', () => {
    const ranked = rankCandidates(
      [
        torrent('french-dub', { languages: ['fr'] }),
        torrent('3d', { is3d: true }),
        torrent('upscaled', { upscaled: true, resolution: '2160p' }),
        torrent('other-film', { titleMatch: false }),
        torrent('english', { languages: ['en'] }),
      ],
      asap(),
    )
    expect(labels(ranked)).toEqual(['english'])
  })
})

describe('rankCandidates verdicts', () => {
  it('names the first rule that dropped each candidate in both modes', () => {
    const list = [
      torrent('other-film', { titleMatch: false, is3d: true }),
      torrent('3d', { is3d: true, upscaled: true }),
      torrent('upscaled', { upscaled: true, releaseType: 'cam' }),
      torrent('cam', { releaseType: 'cam', resolution: null }),
      torrent('french-dub', { languages: ['fr'] }),
      torrent('english'),
    ]
    const expected = {
      'other-film': 'wrong_title',
      '3d': 'stereo_3d',
      upscaled: 'upscaled',
      cam: 'release_type',
      'french-dub': 'language',
    }
    expect(dropReasons(rankCandidates(list, whenReady('en')))).toEqual(expected)
    expect(dropReasons(rankCandidates(list, asap()))).toEqual(expected)
  })

  it('names the Play now floor rule that dropped each candidate', () => {
    const ranking = rankCandidates(
      [
        candidate('https', { sizeBytes: 4 * 1024 ** 3, seeders: 900 }),
        torrent('two-seeders', { seeders: 2, sizeBytes: null }),
        torrent('unknown-size', { sizeBytes: null, videoCodec: 'hevc' }),
        torrent('hevc', { videoCodec: 'hevc', sizeBytes: 1024 }),
        torrent('small', { sizeBytes: 0.6 * 1024 ** 3, resolution: '480p' }),
        torrent('480p', { resolution: '480p' }),
        torrent('unknown-resolution-web', { resolution: null }),
        torrent('good'),
      ],
      asap(),
    )
    expect(ranking.usedFallback).toBe(false)
    expect(labels(ranking)).toEqual(['good'])
    expect(dropReasons(ranking)).toEqual({
      https: 'not_torrent',
      'two-seeders': 'few_seeders',
      'unknown-size': 'unknown_size',
      hevc: 'needs_reencode',
      small: 'low_bitrate',
      '480p': 'low_resolution',
      'unknown-resolution-web': 'low_resolution',
    })
  })

  it('stores the top 3 and ranks the rest as not stored', () => {
    const ranking = rankCandidates(
      [
        candidate('d', { seeders: 1 }),
        candidate('a', { seeders: 4 }),
        candidate('dropped', { titleMatch: false }),
        candidate('c', { seeders: 2 }),
        candidate('b', { seeders: 3 }),
      ],
      whenReady('en'),
    )
    expect(
      ranking.candidates.map((r) => [r.candidate.label, r.verdict]),
    ).toEqual([
      ['a', { kind: 'stored', rank: 1 }],
      ['b', { kind: 'stored', rank: 2 }],
      ['c', { kind: 'stored', rank: 3 }],
      ['d', { kind: 'not_stored', rank: 4 }],
      ['dropped', { kind: 'dropped', reason: 'wrong_title' }],
    ])
    expect(ranking.usedFallback).toBe(false)
  })

  it('lists dropped candidates in offered order after the ranked ones', () => {
    const ranking = rankCandidates(
      [
        torrent('hevc', { videoCodec: 'hevc' }),
        torrent('cam', { releaseType: 'cam', resolution: null }),
        torrent('good'),
        torrent('few', { seeders: 1 }),
      ],
      asap(),
    )
    expect(ranking.candidates.map((r) => r.candidate.label)).toEqual([
      'good',
      'hevc',
      'cam',
      'few',
    ])
  })

  it('falls back to When ready rules when nothing is watchable, keeping each floor reason', () => {
    const ranking = rankCandidates(
      [
        torrent('hevc-mp4', {
          videoCodec: 'hevc',
          container: 'mp4',
          audioCodec: 'aac',
          seeders: 900,
        }),
        candidate('https-1080p', { seeders: 5 }),
        torrent('direct-720p', {
          resolution: '720p',
          container: 'mp4',
          audioCodec: 'aac',
          seeders: 1,
        }),
        torrent('cam', { releaseType: 'cam', resolution: null }),
      ],
      asap(),
    )
    expect(ranking.usedFallback).toBe(true)
    // When ready order: no direct-play preference, 1080p before 720p.
    expect(
      ranking.candidates.map((r) => [
        r.candidate.label,
        r.verdict,
        r.playNowReason,
      ]),
    ).toEqual([
      ['hevc-mp4', { kind: 'stored', rank: 1 }, 'needs_reencode'],
      ['https-1080p', { kind: 'stored', rank: 2 }, 'not_torrent'],
      ['direct-720p', { kind: 'stored', rank: 3 }, 'few_seeders'],
      ['cam', { kind: 'dropped', reason: 'release_type' }, undefined],
    ])
  })

  it('does not fall back when every candidate fails a rule for both modes', () => {
    const ranking = rankCandidates(
      [torrent('french-dub', { languages: ['fr'] })],
      asap(),
    )
    expect(ranking.usedFallback).toBe(false)
    expect(dropReasons(ranking)).toEqual({ 'french-dub': 'language' })
  })
})
