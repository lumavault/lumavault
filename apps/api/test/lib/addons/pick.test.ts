import {
  isHigherPreset,
  matchPreset,
  rankCandidates,
  type AddonCandidate,
  type CandidateContext,
  type CandidateDropReason,
  type CandidateRanking,
} from '#/lib/addons/index.js'
import { normalizeStreams } from '#/lib/addons/normalize.js'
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
    sizeScope: null,
    seeders: 10,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
    ...overrides,
  }
}

// At 1080p the step-down to 720p and then the simple rule gives the old Download order.
function at1080p(originalLanguage: string | null): CandidateContext {
  return {
    preset: '1080p',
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

describe('rankCandidates at 1080p', () => {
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
      at1080p('en'),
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
      at1080p('ja'),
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
      at1080p(null),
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
      at1080p('en'),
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
      at1080p('en'),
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
    rankCandidates(input, at1080p('en'))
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
    preset: 'play_now',
    originalLanguage: 'en',
    releaseYear: 2024,
    runtimeMinutes: 120,
    ...overrides,
  }
}

describe('rankCandidates for Play now', () => {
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
      unknownRuntime.candidates.every(
        (r) => r.playNowReason === 'low_resolution',
      ),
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

  it('keeps the Download language, 3D, and upscale rules', () => {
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

function byPreset(
  preset: CandidateContext['preset'],
  overrides: Partial<CandidateContext> = {},
): CandidateContext {
  return {
    preset,
    originalLanguage: 'en',
    releaseYear: 2024,
    runtimeMinutes: 120,
    ...overrides,
  }
}

// A two hour film, so 1 GiB is 0.5 GiB per hour.
function sized(gib: number): Partial<AddonCandidate> {
  return { sizeBytes: gib * 1024 ** 3 }
}

describe('rankCandidates by preset', () => {
  it('puts a 4K WEB-DL ahead of a 4K BluRay encode with more seeders', () => {
    const ranked = rankCandidates(
      [
        candidate('4k-bluray', {
          resolution: '2160p',
          releaseType: 'bluray',
          videoCodec: 'hevc',
          seeders: 900,
          ...sized(30),
        }),
        candidate('4k-web', {
          resolution: '2160p',
          releaseType: 'web',
          videoCodec: 'hevc',
          seeders: 60,
          ...sized(20),
        }),
      ],
      byPreset('4k'),
    )
    expect(labels(ranked)).toEqual(['4k-web', '4k-bluray'])
  })

  it('picks a remux only with the 4K Remux preset', () => {
    const list = [
      candidate('4k-remux', {
        resolution: '2160p',
        releaseType: 'remux',
        videoCodec: 'hevc',
        ...sized(60),
      }),
      candidate('1080p-remux', {
        resolution: '1080p',
        releaseType: 'remux',
        ...sized(30),
      }),
      candidate('4k-web', {
        resolution: '2160p',
        videoCodec: 'hevc',
        ...sized(20),
      }),
      candidate('1080p-web', { ...sized(8) }),
    ]
    expect(labels(rankCandidates(list, byPreset('4k_remux')))).toEqual([
      '4k-remux',
      '4k-web',
      '1080p-web',
    ])
    for (const preset of ['4k', '1080p', '720p', 'play_now'] as const) {
      expect(labels(rankCandidates(list, byPreset(preset)))).not.toContain(
        '4k-remux',
      )
      expect(labels(rankCandidates(list, byPreset(preset)))).not.toContain(
        '1080p-remux',
      )
    }
  })

  it('steps down from 4K to 1080p, then 720p, then the simple rule', () => {
    const ranked = rankCandidates(
      [
        candidate('480p', { resolution: '480p', seeders: 900 }),
        candidate('720p', { resolution: '720p', seeders: 800, ...sized(4) }),
        candidate('1080p', { seeders: 2, ...sized(8) }),
        candidate('1080p-too-big', { seeders: 700, ...sized(40) }),
      ],
      byPreset('4k'),
    )
    expect(labels(ranked)).toEqual(['1080p', '720p', '1080p-too-big', '480p'])
  })

  it('never steps down to 4K Remux from 4K', () => {
    const ranked = rankCandidates(
      [
        candidate('4k-remux', {
          resolution: '2160p',
          releaseType: 'remux',
          ...sized(60),
        }),
        candidate('720p', { resolution: '720p', ...sized(4) }),
      ],
      byPreset('4k'),
    )
    expect(labels(ranked)).toEqual(['720p'])
  })

  it('never picks a cam copy, 3D, or an upscale at any preset', () => {
    const list = [
      candidate('cam', { releaseType: 'cam', resolution: null, seeders: 999 }),
      candidate('telesync', { releaseType: 'telesync', resolution: null }),
      candidate('3d', { is3d: true, ...sized(8) }),
      candidate('upscaled', {
        upscaled: true,
        resolution: '2160p',
        videoCodec: 'hevc',
        ...sized(20),
      }),
    ]
    for (const preset of [
      '4k_remux',
      '4k',
      '1080p',
      '720p',
      'play_now',
    ] as const) {
      expect(labels(rankCandidates(list, byPreset(preset)))).toEqual([])
    }
  })

  it('orders codecs H.264, then AV1, then HEVC, then unknown, after release type', () => {
    const ranked = rankCandidates(
      [
        candidate('bluray-h264', { releaseType: 'bluray', videoCodec: 'h264' }),
        candidate('web-unknown', { videoCodec: null, seeders: 40 }),
        candidate('web-hevc', { videoCodec: 'hevc' }),
        candidate('web-av1', { videoCodec: 'av1' }),
        candidate('web-h264', { videoCodec: 'h264' }),
        candidate('unknown-type', { releaseType: null, videoCodec: 'h264' }),
        candidate('hdtv', { releaseType: 'hdtv', videoCodec: 'h264' }),
      ],
      byPreset('1080p'),
    )
    expect(labels(ranked)).toEqual([
      'web-h264',
      'web-av1',
      'web-hevc',
      'web-unknown',
      'bluray-h264',
      'hdtv',
      'unknown-type',
    ])
  })

  it('drops XviD and DivX from a preset but keeps them for the simple rule', () => {
    const ranked = rankCandidates(
      [
        candidate('xvid', { videoCodec: 'xvid', seeders: 900 }),
        candidate('h264', { videoCodec: 'h264', seeders: 1 }),
      ],
      byPreset('1080p'),
    )
    expect(labels(ranked)).toEqual(['h264', 'xvid'])
  })

  it('skips the size band when the runtime or size is unknown', () => {
    const list = [
      candidate('huge', { seeders: 900, ...sized(80) }),
      candidate('unknown-size', { seeders: 1 }),
    ]
    expect(labels(rankCandidates(list, byPreset('1080p')))).toEqual([
      'unknown-size',
      'huge',
    ])
    expect(
      labels(rankCandidates(list, byPreset('1080p', { runtimeMinutes: null }))),
    ).toEqual(['huge', 'unknown-size'])
  })

  // Two 4K BluRay HEVC encodes in the strong seeder bucket: 5 and 12 GiB per hour.
  const small4k = candidate('small-4k', {
    resolution: '2160p',
    releaseType: 'bluray',
    videoCodec: 'hevc',
    seeders: 576,
    ...sized(10),
  })
  const full4k = candidate('full-4k', {
    resolution: '2160p',
    releaseType: 'bluray',
    videoCodec: 'hevc',
    seeders: 89,
    ...sized(24),
  })

  function belowFloor(ranking: CandidateRanking): string[] {
    return ranking.candidates
      .filter((r) => r.belowSizeFloor)
      .map((r) => r.candidate.label)
  }

  it('ranks a 4K encode under the size floor after every tier, whatever its seeders', () => {
    const ranked = rankCandidates(
      [small4k, full4k, candidate('1080p', { seeders: 60, ...sized(6) })],
      byPreset('4k'),
    )
    expect(labels(ranked)).toEqual(['full-4k', '1080p', 'small-4k'])
    expect(belowFloor(ranked)).toEqual(['small-4k'])
  })

  it('keeps a small release in its tier when its size or the runtime is unknown', () => {
    const noRuntime = rankCandidates(
      [small4k, full4k],
      byPreset('4k', { runtimeMinutes: null }),
    )
    expect(labels(noRuntime)).toEqual(['small-4k', 'full-4k'])
    expect(belowFloor(noRuntime)).toEqual([])

    const noSize = rankCandidates(
      [
        { ...small4k, label: 'no-size', sizeBytes: null },
        { ...small4k, label: 'pack-size', sizeScope: 'pack', seeders: 400 },
        full4k,
      ],
      byPreset('4k'),
    )
    expect(labels(noSize)).toEqual(['no-size', 'pack-size', 'full-4k'])
    expect(belowFloor(noSize)).toEqual([])
  })

  it('marks only releases that a size floor keeps out of a tier', () => {
    const ranked = rankCandidates(
      [
        candidate('1080p-at-floor', sized(3)),
        candidate('1080p-small', sized(2.5)),
        candidate('720p-small', { resolution: '720p', ...sized(1.5) }),
        candidate('1080p-huge', sized(80)),
        candidate('480p', { resolution: '480p', ...sized(0.2) }),
        // Above the preset, so no tier of this ranking would take it at any size.
        candidate('4k-small', { resolution: '2160p', ...sized(4) }),
      ],
      byPreset('1080p'),
    )
    expect(labels(ranked)[0]).toBe('1080p-at-floor')
    expect(belowFloor(ranked).sort()).toEqual(['1080p-small', '720p-small'])
  })
})

describe('matchPreset', () => {
  it('names the best preset a candidate matches, or null', () => {
    const cases: Array<[Partial<AddonCandidate>, string | null]> = [
      [{ resolution: '2160p', releaseType: 'remux', ...sized(60) }, '4k_remux'],
      [{ resolution: '2160p', videoCodec: 'av1', ...sized(20) }, '4k'],
      [{ resolution: '1080p', ...sized(8) }, '1080p'],
      [{ resolution: '720p', ...sized(2) }, '720p'],
      [{ resolution: '720p', ...sized(20) }, null],
      [{ resolution: '2160p', videoCodec: 'hevc', ...sized(12) }, '4k'],
      [{ resolution: '2160p', videoCodec: 'hevc', ...sized(11) }, null],
      [{ resolution: '1080p', ...sized(3) }, '1080p'],
      [{ resolution: '1080p', ...sized(2.9) }, null],
      [{ resolution: '720p', ...sized(1.6) }, '720p'],
      [{ resolution: '720p', ...sized(1.5) }, null],
      [{ resolution: '480p' }, null],
      [{ resolution: '2160p', upscaled: true }, null],
      [{ resolution: '1080p', videoCodec: 'xvid' }, null],
      [{ resolution: null, releaseType: 'cam' }, null],
    ]
    for (const [overrides, expected] of cases) {
      expect(matchPreset(candidate('c', overrides), 120)).toBe(expected)
    }
  })

  it('matches a release under full size only where small releases count, down to the minimum', () => {
    const cases: Array<[Partial<AddonCandidate>, string | null]> = [
      [{ resolution: '2160p', videoCodec: 'hevc', ...sized(11) }, '4k'],
      [{ resolution: '2160p', videoCodec: 'hevc', ...sized(7.9) }, null],
      [{ resolution: '1080p', ...sized(1.6) }, '1080p'],
      [{ resolution: '1080p', ...sized(1.5) }, null],
      [{ resolution: '720p', ...sized(0.8) }, '720p'],
      [{ resolution: '720p', ...sized(0.7) }, null],
    ]
    for (const [overrides, expected] of cases) {
      const small = candidate('c', overrides)
      expect(matchPreset(small, 120, { smallCounts: true })).toBe(expected)
      expect(matchPreset(small, 120)).toBeNull()
    }
  })
})

describe('isHigherPreset', () => {
  it('counts only climbing presets as better', () => {
    expect(isHigherPreset('4k', '1080p')).toBe(true)
    expect(isHigherPreset('4k_remux', '4k')).toBe(true)
    expect(isHigherPreset('1080p', '720p')).toBe(true)
    expect(isHigherPreset('1080p', '1080p')).toBe(false)
    expect(isHigherPreset('720p', '4k')).toBe(false)
  })
})

describe('rankCandidates verdicts', () => {
  it('names the first rule that dropped each candidate at every preset', () => {
    const list = [
      torrent('other-film', { titleMatch: false, is3d: true }),
      torrent('3d', { is3d: true, upscaled: true }),
      torrent('upscaled', { upscaled: true, releaseType: 'cam' }),
      torrent('cam', { releaseType: 'cam', resolution: null }),
      torrent('remux', { releaseType: 'remux', languages: ['fr'] }),
      torrent('french-dub', { languages: ['fr'] }),
      torrent('english'),
    ]
    const expected = {
      'other-film': 'wrong_title',
      '3d': 'stereo_3d',
      upscaled: 'upscaled',
      cam: 'release_type',
      remux: 'release_type',
      'french-dub': 'language',
    }
    expect(dropReasons(rankCandidates(list, at1080p('en')))).toEqual(expected)
    expect(dropReasons(rankCandidates(list, asap()))).toEqual(expected)
  })

  it('drops a remux that matches no tier at the 4K Remux preset', () => {
    const ranking = rankCandidates(
      [
        candidate('480p-remux', { resolution: '480p', releaseType: 'remux' }),
        candidate('480p-web', { resolution: '480p' }),
      ],
      byPreset('4k_remux'),
    )
    expect(labels(ranking)).toEqual(['480p-web'])
    expect(dropReasons(ranking)).toEqual({ '480p-remux': 'release_type' })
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
      at1080p('en'),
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

  it('falls back to the Download preset when nothing is watchable, keeping each floor reason', () => {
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
    // 1080p preset order: no direct-play preference, the 1080p tier before 720p.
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

  it('keeps a small release in its tier in the fallback, and does not mark it', () => {
    // 1.2 and 0.9 GiB per hour, and neither has the seeders to be watchable.
    const ranking = rankCandidates(
      [
        torrent('720p', { resolution: '720p', seeders: 1, ...sized(1.8) }),
        torrent('small-1080p', { seeders: 1, ...sized(2.4) }),
      ],
      asap(),
    )
    expect(ranking.usedFallback).toBe(true)
    expect(labels(ranking)).toEqual(['small-1080p', '720p'])
    expect(ranking.candidates.some((r) => r.belowSizeFloor)).toBe(false)
  })

  it('does not fall back when every candidate fails a rule for every preset', () => {
    const ranking = rankCandidates(
      [torrent('french-dub', { languages: ['fr'] })],
      asap(),
    )
    expect(ranking.usedFallback).toBe(false)
    expect(dropReasons(ranking)).toEqual({ 'french-dub': 'language' })
  })
})

const GOOD_HASH = '1111111111111111111111111111111111111111'
const BAD_HASH = '2222222222222222222222222222222222222222'
const OTHER_HASH_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER_HASH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const OTHER_HASH_C = 'cccccccccccccccccccccccccccccccccccccccc'

function hashedTorrent(
  label: string,
  infoHash: string,
  overrides: Partial<AddonCandidate> = {},
): AddonCandidate {
  return torrent(label, {
    source: { kind: 'torrent', infoHash, fileIndex: 0, trackers: [] },
    ...overrides,
  })
}

describe('rankCandidates with release history and season packs', () => {
  it('picks a known-good info hash over a higher-seeder single episode in the same tier and health bucket', () => {
    const ranking = rankCandidates(
      [
        hashedTorrent('ep2-popular-single', OTHER_HASH_A, {
          seeders: 45,
          packScope: 'episode',
        }),
        hashedTorrent('ep1-proven-pack', GOOD_HASH, {
          seeders: 12,
          packScope: 'season',
        }),
        hashedTorrent('ep2-fresh-fallback', OTHER_HASH_B, {
          seeders: 40,
          packScope: 'episode',
        }),
      ],
      byPreset('1080p', {
        preferredInfoHashes: new Set([GOOD_HASH]),
        preferSeasonPacks: true,
      }),
    )
    expect(labels(ranking)).toEqual([
      'ep1-proven-pack',
      'ep2-popular-single',
      'ep2-fresh-fallback',
    ])
  })

  it('prefers a pack matching the show layout (group first, then technical layout) on a new season', () => {
    const ranking = rankCandidates(
      [
        hashedTorrent('other-group-pack', OTHER_HASH_A, {
          seeders: 45,
          packScope: 'season',
          releaseGroup: 'OTHER',
          releaseType: 'bluray',
          videoCodec: 'hevc',
          container: 'mkv',
        }),
        hashedTorrent('same-tech-layout-pack', OTHER_HASH_B, {
          seeders: 40,
          packScope: 'season',
          releaseGroup: 'NTb',
          releaseType: 'web',
          videoCodec: 'h264',
          container: 'mkv',
        }),
        hashedTorrent('same-group-single', OTHER_HASH_C, {
          seeders: 42,
          packScope: 'episode',
          releaseGroup: 'flux',
          releaseType: 'web',
          videoCodec: 'h264',
          container: 'mkv',
        }),
        hashedTorrent('same-group-pack', GOOD_HASH, {
          seeders: 20,
          packScope: 'season',
          releaseGroup: 'FLUX',
          releaseType: 'web',
          videoCodec: 'h264',
          container: 'mkv',
        }),
      ],
      byPreset('1080p', {
        preferredLayout: {
          releaseGroups: new Set(['flux']),
          bingeGroups: new Set(),
          layouts: [
            { releaseType: 'web', videoCodec: 'h264', container: 'mkv' },
          ],
        },
        preferSeasonPacks: true,
      }),
    )
    expect(labels(ranking)).toEqual([
      'same-group-pack',
      'same-group-single',
      'same-tech-layout-pack',
      'other-group-pack',
    ])
  })

  it('matches bingeGroup when preferring a show layout', () => {
    const ranking = rankCandidates(
      [
        hashedTorrent('other-pack', OTHER_HASH_A, {
          seeders: 45,
          packScope: 'season',
          bingeGroup: 'torrentio|1080p|OTHER',
        }),
        hashedTorrent('matching-binge-pack', OTHER_HASH_B, {
          seeders: 10,
          packScope: 'season',
          bingeGroup: 'torrentio|1080p|FLUX',
        }),
      ],
      byPreset('1080p', {
        preferredLayout: {
          releaseGroups: new Set(),
          bingeGroups: new Set(['torrentio|1080p|FLUX']),
          layouts: [],
        },
        preferSeasonPacks: true,
      }),
    )
    expect(labels(ranking)).toEqual(['matching-binge-pack', 'other-pack'])
  })

  it('prefers season and series packs over single episodes in the same tier only when enabled', () => {
    const list = [
      hashedTorrent('single-busy', OTHER_HASH_A, {
        seeders: 45,
        packScope: 'episode',
      }),
      hashedTorrent('season-pack', OTHER_HASH_B, {
        seeders: 5,
        packScope: 'season',
      }),
      hashedTorrent('series-pack', OTHER_HASH_C, {
        seeders: 8,
        packScope: 'series',
      }),
    ]
    expect(
      labels(
        rankCandidates(list, byPreset('1080p', { preferSeasonPacks: true })),
      ),
    ).toEqual(['series-pack', 'season-pack', 'single-busy'])
    expect(
      labels(
        rankCandidates(list, byPreset('1080p', { preferSeasonPacks: false })),
      ),
    ).toEqual(['single-busy', 'series-pack', 'season-pack'])
  })

  it('ranks a remembered movie hash first and keeps fresh fallbacks in slots 2 and 3', () => {
    const ranking = rankCandidates(
      [
        hashedTorrent('fresh-1', OTHER_HASH_A, { seeders: 45 }),
        hashedTorrent('fresh-2', OTHER_HASH_B, { seeders: 40 }),
        hashedTorrent('fresh-3', OTHER_HASH_C, { seeders: 30 }),
        hashedTorrent('remembered', GOOD_HASH, { seeders: 15 }),
      ],
      byPreset('1080p', { preferredInfoHashes: new Set([GOOD_HASH]) }),
    )
    expect(
      ranking.candidates.map((r) => [r.candidate.label, r.verdict]),
    ).toEqual([
      ['remembered', { kind: 'stored', rank: 1 }],
      ['fresh-1', { kind: 'stored', rank: 2 }],
      ['fresh-2', { kind: 'stored', rank: 3 }],
      ['fresh-3', { kind: 'not_stored', rank: 4 }],
    ])
  })

  it('demotes known-bad info hashes behind untried candidates in both ladder and Play now modes', () => {
    const list = [
      hashedTorrent('bad-high-seeders', BAD_HASH, {
        seeders: 900,
        container: 'mp4',
        audioCodec: 'aac',
      }),
      hashedTorrent('untried-lower-seeders', OTHER_HASH_A, {
        seeders: 10,
        container: 'mkv',
        audioCodec: 'ac3',
      }),
    ]
    expect(
      labels(
        rankCandidates(
          list,
          byPreset('1080p', { badInfoHashes: new Set([BAD_HASH]) }),
        ),
      ),
    ).toEqual(['untried-lower-seeders', 'bad-high-seeders'])
    expect(
      labels(
        rankCandidates(list, asap({ badInfoHashes: new Set([BAD_HASH]) })),
      ),
    ).toEqual(['untried-lower-seeders', 'bad-high-seeders'])
  })

  it('still prefers a higher quality tier over a lower-tier remembered torrent', () => {
    const ranking = rankCandidates(
      [
        hashedTorrent('remembered-720p', GOOD_HASH, {
          resolution: '720p',
          seeders: 500,
          ...sized(3),
        }),
        hashedTorrent('fresh-4k', OTHER_HASH_A, {
          resolution: '2160p',
          videoCodec: 'hevc',
          seeders: 20,
          ...sized(20),
        }),
      ],
      byPreset('4k', { preferredInfoHashes: new Set([GOOD_HASH]) }),
    )
    expect(labels(ranking)).toEqual(['fresh-4k', 'remembered-720p'])
  })

  it('does not reject a whole-pack season torrent for exceeding maxGibPerHour', () => {
    const seasonPack = hashedTorrent('season-pack-40gib', OTHER_HASH_A, {
      resolution: '1080p',
      releaseType: 'web',
      videoCodec: 'h264',
      sizeBytes: 40 * 1024 ** 3,
      sizeScope: 'pack',
      packScope: 'season',
      seeders: 15,
    })
    const singleEpisode = hashedTorrent('single-ep-2gib', OTHER_HASH_B, {
      resolution: '1080p',
      releaseType: 'web',
      videoCodec: 'h264',
      sizeBytes: 2 * 1024 ** 3,
      sizeScope: 'file',
      packScope: 'episode',
      seeders: 45,
    })

    // 45-minute episode: 40 GiB would be 53 GiB/hr if mistakenly divided by one episode.
    expect(matchPreset(seasonPack, 45)).toBe('1080p')
    expect(
      labels(
        rankCandidates(
          [singleEpisode, seasonPack],
          byPreset('1080p', { runtimeMinutes: 45, preferSeasonPacks: true }),
        ),
      ),
    ).toEqual(['season-pack-40gib', 'single-ep-2gib'])

    // Play now also accepts a pack with sizeScope pack when resolution and seeders pass.
    expect(
      labels(
        rankCandidates(
          [singleEpisode, seasonPack],
          asap({ runtimeMinutes: 45, preferSeasonPacks: true }),
        ),
      ),
    ).toEqual(['season-pack-40gib', 'single-ep-2gib'])
  })
})

// A 1080p ranking for a Japanese title, with the viewer's audio choice on top.
function japanese(
  audioLanguage: string | null | undefined,
  overrides: Partial<CandidateContext> = {},
): CandidateContext {
  return { ...at1080p('ja'), audioLanguage, ...overrides }
}

describe('rankCandidates with a chosen audio language', () => {
  it('puts the chosen language first inside a tier, never above a better tier', () => {
    const ranked = rankCandidates(
      [
        candidate('english-1080p', { languages: ['en'], seeders: 900 }),
        candidate('japanese-720p', {
          languages: ['ja'],
          resolution: '720p',
          seeders: 900,
        }),
        candidate('dual-audio-1080p', { multiAudio: true, seeders: 5 }),
      ],
      japanese('ja'),
    )
    expect(labels(ranked)).toEqual([
      'dual-audio-1080p',
      'english-1080p',
      'japanese-720p',
    ])
  })

  it('ranks a release with no language hint between the chosen language and others', () => {
    const ranked = rankCandidates(
      [
        candidate('english', { languages: ['en'], seeders: 900 }),
        candidate('no-hint', { seeders: 500 }),
        candidate('japanese', { languages: ['ja'], seeders: 5 }),
      ],
      japanese('ja'),
    )
    expect(labels(ranked)).toEqual(['japanese', 'no-hint', 'english'])
  })

  it('accepts the chosen language even when it is not the original one', () => {
    const ranked = rankCandidates(
      [
        candidate('french', { languages: ['fr'] }),
        candidate('english', { languages: ['en'] }),
        candidate('japanese', { languages: ['ja'] }),
        candidate('hindi', { languages: ['hi'] }),
      ],
      japanese('hi'),
    )
    expect(labels(ranked)).toEqual(['hindi', 'english', 'japanese'])
    expect(dropReasons(ranked)).toEqual({ french: 'language' })
  })

  it('drops releases that name only other languages when the viewer chose stop', () => {
    const ranked = rankCandidates(
      [
        candidate('english', { languages: ['en'] }),
        candidate('japanese', { languages: ['ja'] }),
        candidate('multi-audio-english', {
          languages: ['en'],
          multiAudio: true,
        }),
        candidate('no-hint'),
        candidate('hindi-and-english', { languages: ['hi', 'en'] }),
      ],
      japanese('hi', { stopWhenAudioMissing: true }),
    )
    expect(labels(ranked)).toEqual([
      'hindi-and-english',
      'multi-audio-english',
      'no-hint',
    ])
    expect(dropReasons(ranked)).toEqual({
      english: 'language',
      japanese: 'language',
    })
  })

  it('ranks English first on a foreign title set to English', () => {
    const list = [
      candidate('japanese', { languages: ['ja'], seeders: 900 }),
      candidate('no-hint', { seeders: 900 }),
      candidate('english', { languages: ['en'], seeders: 5 }),
      candidate('dual-audio', { multiAudio: true, seeders: 5 }),
    ]
    const ranked = rankCandidates(list, japanese('EN'))
    expect(labels(ranked)).toEqual([
      'dual-audio',
      'english',
      'no-hint',
      'japanese',
    ])
    const stop = rankCandidates(
      list,
      japanese('en', { stopWhenAudioMissing: true }),
    )
    expect(dropReasons(stop)).toEqual({ japanese: 'language' })
  })

  it('ignores language on an English title or with none set', () => {
    const list = [
      candidate('english', { languages: ['en'], seeders: 50 }),
      candidate('japanese', { languages: ['ja'], seeders: 40 }),
      candidate('dual-audio', { multiAudio: true, seeders: 30 }),
      candidate('no-hint', { seeders: 60 }),
      candidate('japanese-720p', { languages: ['ja'], resolution: '720p' }),
      candidate('french', { languages: ['fr'] }),
    ]
    const unset = rankCandidates(list, japanese(null))
    expect(labels(unset)).toEqual([
      'no-hint',
      'english',
      'japanese',
      'dual-audio',
      'japanese-720p',
    ])
    expect(rankCandidates(list, japanese(''))).toEqual(unset)
    const english = { ...at1080p('en'), bothLanguagesFirst: true }
    expect(rankCandidates(list, { ...english, audioLanguage: 'en' })).toEqual(
      rankCandidates(list, english),
    )
  })

  it('in Play now, goes after playing directly and resolution', () => {
    const ranked = rankCandidates(
      [
        torrent('japanese-720p', { languages: ['ja'], resolution: '720p' }),
        torrent('english-1080p', { languages: ['en'], seeders: 900 }),
        torrent('japanese-1080p', { languages: ['ja'], seeders: 20 }),
        torrent('english-direct', {
          languages: ['en'],
          resolution: '720p',
          container: 'mp4',
          audioCodec: 'aac',
        }),
      ],
      asap({ originalLanguage: 'ja', audioLanguage: 'ja' }),
    )
    expect(labels(ranked)).toEqual([
      'english-direct',
      'japanese-1080p',
      'english-1080p',
      'japanese-720p',
    ])
  })

  it('ranks the real Attack on Titan offers by their names', () => {
    const offers = [
      [
        'Attack on Titan 2013 Seasons 1 to 4 Complete 1080p WEB x264 [i_c]',
        900,
      ],
      ['Attack on Titan S01-S04 1080p WEB x264 English Dub', 400],
      ['Attack on Titan S01-S04 1080p WEB x264 Dual Audio', 50],
      ['Attack on Titan S01-S04 1080p WEB x264 JPN', 20],
      ['Attack on Titan S01-S04 720p WEB x264 Japanese', 800],
    ] as const
    const candidates = normalizeStreams(
      {
        streams: offers.map(([name, seeders], index) => ({
          name: 'Torrentio',
          title: `${name}\n👤 ${seeders}`,
          infoHash: String(index).repeat(40),
          fileIdx: 0,
        })),
      },
      'Attack on Titan',
      null,
    )
    const ranked = rankCandidates(candidates, japanese('ja'))
    // The [i_c] pack names no language, so ranking cannot tell it is English only. The
    // downloader's audio check (LUM-454) drops it once its first pieces arrive.
    // Labels are the add-on name line, then the release name.
    expect(labels(ranked).map((label) => label.split('\n')[1])).toEqual([
      'Attack on Titan S01-S04 1080p WEB x264 Dual Audio',
      'Attack on Titan S01-S04 1080p WEB x264 JPN',
      'Attack on Titan 2013 Seasons 1 to 4 Complete 1080p WEB x264 [i_c]',
      'Attack on Titan S01-S04 1080p WEB x264 English Dub',
      'Attack on Titan S01-S04 720p WEB x264 Japanese',
    ])
  })
})

describe('rankCandidates with both wanted languages', () => {
  const show = (
    audioLanguage: string,
    overrides: Partial<CandidateContext> = {},
  ) =>
    japanese(audioLanguage, {
      preset: '4k',
      bothLanguagesFirst: true,
      ...overrides,
    })
  const offers = [
    candidate('4k-japanese', {
      languages: ['ja'],
      resolution: '2160p',
      seeders: 900,
    }),
    candidate('720p-dual', {
      multiAudio: true,
      resolution: '720p',
      seeders: 900,
    }),
    candidate('1080p-japanese', { languages: ['ja'], seeders: 900 }),
    candidate('1080p-dual', { multiAudio: true, seeders: 5 }),
  ]

  it('for a show, beats a higher resolution but never goes below 1080p', () => {
    expect(labels(rankCandidates(offers, show('ja')))).toEqual([
      '1080p-dual',
      '4k-japanese',
      '1080p-japanese',
      '720p-dual',
    ])
  })

  it('counts a release that names both languages, and keeps quality order among them', () => {
    const ranked = rankCandidates(
      [
        candidate('1080p-both', { languages: ['ja', 'en'], seeders: 900 }),
        candidate('4k-japanese', { languages: ['ja'], resolution: '2160p' }),
        candidate('4k-both', {
          languages: ['en', 'ja'],
          resolution: '2160p',
          seeders: 60,
        }),
      ],
      show('ja'),
    )
    expect(labels(ranked)).toEqual(['4k-both', '1080p-both', '4k-japanese'])
  })

  it('at the 720p preset, only breaks a tie inside the tier', () => {
    const ranked = rankCandidates(offers, show('ja', { preset: '720p' }))
    expect(labels(ranked)[0]).toBe('720p-dual')
  })

  it('for a movie, only breaks a tie inside a quality tier', () => {
    const ranked = rankCandidates(
      [
        candidate('1080p-hindi', { languages: ['hi'], seeders: 900 }),
        candidate('1080p-multi', { multiAudio: true, seeders: 5 }),
        candidate('4k-hindi', {
          languages: ['hi'],
          resolution: '2160p',
          seeders: 60,
        }),
      ],
      { ...at1080p('hi'), preset: '4k', audioLanguage: 'hi' },
    )
    expect(labels(ranked)).toEqual(['4k-hindi', '1080p-multi', '1080p-hindi'])
  })

  it('trusts an unnamed dual for a Hindi dub only when the title is Indian', () => {
    const list = [
      candidate('dual', { multiAudio: true, seeders: 900 }),
      candidate('no-hint', { seeders: 900 }),
      candidate('hindi', { languages: ['hi'], seeders: 5 }),
      candidate('hindi-english', { languages: ['hi', 'en'], seeders: 1 }),
    ]
    expect(labels(rankCandidates(list, show('hi')))).toEqual([
      'hindi-english',
      'hindi',
      'dual',
      'no-hint',
    ])
    expect(
      labels(rankCandidates(list, show('hi', { originalLanguage: 'te' }))),
    ).toEqual(['dual', 'hindi-english', 'hindi', 'no-hint'])
  })

  it('in Play now, goes ahead of playing directly for a show but not a movie', () => {
    const list = [
      torrent('japanese-direct', {
        languages: ['ja'],
        container: 'mp4',
        audioCodec: 'aac',
      }),
      torrent('dual-1080p', { multiAudio: true, seeders: 5 }),
      torrent('dual-720p', { multiAudio: true, resolution: '720p' }),
    ]
    expect(
      labels(rankCandidates(list, show('ja', { preset: 'play_now' }))),
    ).toEqual(['dual-1080p', 'japanese-direct', 'dual-720p'])
    expect(
      labels(rankCandidates(list, japanese('ja', { preset: 'play_now' }))),
    ).toEqual(['japanese-direct', 'dual-1080p', 'dual-720p'])
  })

  it('gives no boost to a dual torrent with 0 seeders, but keeps it for direct links', () => {
    const ranked = rankCandidates(
      [
        candidate('dual-dead', { multiAudio: true, seeders: 0 }),
        candidate('both-dead', { languages: ['ja', 'en'], seeders: 0 }),
        candidate('720p-japanese', { languages: ['ja'], resolution: '720p' }),
        candidate('1080p-japanese', { languages: ['ja'], seeders: 900 }),
        candidate('dual-link', { multiAudio: true, seeders: null }),
        candidate('dual-weak', { multiAudio: true, seeders: 1 }),
      ],
      show('ja'),
    )
    expect(labels(ranked)).toEqual([
      'dual-weak',
      'dual-link',
      '1080p-japanese',
      'both-dead',
      'dual-dead',
      '720p-japanese',
    ])
  })

  it('trusts the names when a dual lists two languages without the main audio', () => {
    const ranked = rankCandidates(
      [
        candidate('dual-hindi-english', {
          multiAudio: true,
          languages: ['hi', 'en'],
          seeders: 900,
        }),
        candidate('no-hint', { seeders: 900 }),
        candidate('japanese', { languages: ['ja'], seeders: 5 }),
        candidate('multi-french', { multiAudio: true, languages: ['fr'] }),
      ],
      show('ja'),
    )
    expect(labels(ranked)).toEqual([
      'multi-french',
      'japanese',
      'dual-hindi-english',
      'no-hint',
    ])
  })

  it('takes the flag of India on a Multi release of a Telugu title as maybe Telugu', () => {
    const [flagged] = normalizeStreams(
      {
        streams: [
          {
            name: 'Torrentio',
            title: 'RRR 2022 1080p WEB-DL Multi Audio\n👤 60\n🇬🇧 / 🇮🇳',
            infoHash: GOOD_HASH,
            fileIdx: 0,
          },
        ],
      },
      'RRR',
      null,
    )
    expect(flagged).toMatchObject({ multiAudio: true, languages: ['en', 'hi'] })
    const telugu = candidate('telugu', { languages: ['te'], seeders: 60 })
    const ranked = rankCandidates(
      [telugu, flagged!],
      show('te', { originalLanguage: 'te' }),
    )
    expect(labels(ranked)).toEqual([flagged!.label, 'telugu'])
  })

  it('still puts a known-bad hash last', () => {
    const ranked = rankCandidates(
      [
        hashedTorrent('dual-bad', OTHER_HASH_A, { multiAudio: true }),
        candidate('720p-japanese', { languages: ['ja'], resolution: '720p' }),
      ],
      show('ja', { badInfoHashes: new Set([OTHER_HASH_A]) }),
    )
    expect(labels(ranked)).toEqual(['720p-japanese', 'dual-bad'])
  })
})

describe('rankCandidates by seeder health', () => {
  it('puts a healthier bucket ahead of a better release type or codec in the same tier', () => {
    const ranked = rankCandidates(
      [
        candidate('web-h264-weak', { videoCodec: 'h264', seeders: 2 }),
        candidate('web-av1-ok', { videoCodec: 'av1', seeders: 20 }),
        candidate('bluray-h264-strong', {
          releaseType: 'bluray',
          videoCodec: 'h264',
          seeders: 60,
        }),
      ],
      byPreset('1080p'),
    )
    expect(labels(ranked)).toEqual([
      'bluray-h264-strong',
      'web-av1-ok',
      'web-h264-weak',
    ])
  })

  it('starts the strong, OK, and weak buckets at 50, 5, and 1 seeders', () => {
    const pair = (web: number | null, bluray: number | null) =>
      labels(
        rankCandidates(
          [
            candidate('web', { seeders: web }),
            candidate('bluray', { releaseType: 'bluray', seeders: bluray }),
          ],
          byPreset('1080p'),
        ),
      )
    expect(pair(49, 50)).toEqual(['bluray', 'web'])
    expect(pair(50, 900)).toEqual(['web', 'bluray'])
    expect(pair(4, 5)).toEqual(['bluray', 'web'])
    expect(pair(5, 49)).toEqual(['web', 'bluray'])
    expect(pair(0, 1)).toEqual(['bluray', 'web'])
    expect(pair(null, 0)).toEqual(['web', 'bluray'])
    expect(pair(null, 1)).toEqual(['bluray', 'web'])
  })

  it('puts a strong 1080p release ahead of 4K ones under 50 seeders', () => {
    const order = (
      seeders4k: number | null,
      seeders1080p: number,
      preset: CandidateContext['preset'] = '4k',
    ) =>
      labels(
        rankCandidates(
          [
            candidate('4k', {
              resolution: '2160p',
              releaseType: preset === '4k_remux' ? 'remux' : 'web',
              seeders: seeders4k,
            }),
            candidate('1080p', { seeders: seeders1080p }),
          ],
          byPreset(preset),
        ),
      )
    expect(order(49, 50)).toEqual(['1080p', '4k'])
    expect(order(49, 50, '4k_remux')).toEqual(['1080p', '4k'])
    expect(order(50, 900)).toEqual(['4k', '1080p'])
    // No strong 1080p release to step down to.
    expect(order(1, 49)).toEqual(['4k', '1080p'])
    // A direct link has no seeder count.
    expect(order(null, 900)).toEqual(['4k', '1080p'])
  })

  it('keeps a thin 4K release first when the only strong 1080p hash is known bad', () => {
    const ranked = rankCandidates(
      [
        hashedTorrent('1080p-bad', OTHER_HASH_A, { seeders: 900 }),
        hashedTorrent('4k-thin', OTHER_HASH_B, {
          resolution: '2160p',
          seeders: 20,
        }),
      ],
      byPreset('4k', { badInfoHashes: new Set([OTHER_HASH_A]) }),
    )
    expect(labels(ranked)).toEqual(['4k-thin', '1080p-bad'])
  })

  it('puts a healthy fresh torrent ahead of a known-good hash that is nearly dead', () => {
    const ranked = rankCandidates(
      [
        hashedTorrent('remembered-weak', GOOD_HASH, { seeders: 3 }),
        hashedTorrent('fresh-strong', OTHER_HASH_A, { seeders: 60 }),
      ],
      byPreset('1080p', { preferredInfoHashes: new Set([GOOD_HASH]) }),
    )
    expect(labels(ranked)).toEqual(['fresh-strong', 'remembered-weak'])
  })

  it('never lets health beat the chosen audio language', () => {
    const ranked = rankCandidates(
      [
        candidate('english-strong', { languages: ['en'], seeders: 900 }),
        candidate('japanese-weak', { languages: ['ja'], seeders: 1 }),
      ],
      japanese('ja'),
    )
    expect(labels(ranked)).toEqual(['japanese-weak', 'english-strong'])
  })

  it('in Play now, goes after resolution and before a known-good hash', () => {
    const ranked = rankCandidates(
      [
        hashedTorrent('720p-strong', OTHER_HASH_B, {
          resolution: '720p',
          seeders: 900,
        }),
        hashedTorrent('1080p-remembered-weak', GOOD_HASH, { seeders: 3 }),
        hashedTorrent('1080p-fresh-ok', OTHER_HASH_A, { seeders: 20 }),
      ],
      asap({ preferredInfoHashes: new Set([GOOD_HASH]) }),
    )
    expect(labels(ranked)).toEqual([
      '1080p-fresh-ok',
      '1080p-remembered-weak',
      '720p-strong',
    ])
  })
})
