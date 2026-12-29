import { normalizeStreams } from '#/lib/addons/normalize.js'
import { describe, expect, it } from 'vitest'

const HASH_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HASH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

describe('normalizeStreams pack and release metadata', () => {
  it('parses season packs, bingeGroup, releaseGroup, and sizeScope', () => {
    const candidates = normalizeStreams(
      {
        streams: [
          {
            name: 'Torrentio\n1080p',
            title:
              'The.Bear.S01.1080p.WEB-DL.DDP5.1.H.264-NTb\n01 - System.mkv\n👤 42 💾 18.5 GB',
            infoHash: HASH_A,
            fileIdx: 0,
            behaviorHints: {
              filename: '01 - System.mkv',
              videoSize: 1_800_000_000,
              bingeGroup: 'torrentio|1080p|WEB-DL|NTb',
            },
          },
          {
            name: 'Torrentio\n1080p',
            title:
              'The.Bear.S01.1080p.WEB-DL.DDP5.1.H.264-FLUX\n👤 19 💾 16.0 GB',
            infoHash: HASH_B,
            fileIdx: 0,
            behaviorHints: {
              filename: 'The.Bear.S01.1080p.WEB-DL-FLUX/01 - System.mkv',
            },
          },
        ],
      },
      'The Bear',
      null,
    )

    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      packScope: 'season',
      releaseGroup: 'NTb',
      bingeGroup: 'torrentio|1080p|WEB-DL|NTb',
      titleMatch: true,
      sizeBytes: 1_800_000_000,
      sizeScope: 'file',
    })
    expect(candidates[1]).toMatchObject({
      packScope: 'season',
      releaseGroup: 'FLUX',
      bingeGroup: null,
      titleMatch: true,
      sizeBytes: 16 * 1024 ** 3,
      sizeScope: 'file',
    })
  })

  it('sizes a series pack stream by its named file, and the whole pack without a file index', () => {
    const [named, unnamed] = normalizeStreams(
      {
        streams: [
          {
            name: 'Torrentio\n1080p',
            title:
              'Breaking.Bad.S01-S05.1080p.BluRay.x264-ROVERS\n👤 85 💾 4.2 GB',
            infoHash: HASH_A,
            fileIdx: 12,
            behaviorHints: {
              filename: 'Season 02/05 - Breakage.mkv',
            },
          },
          {
            name: 'Torrentio\n1080p',
            title:
              'Breaking.Bad.S01-S05.1080p.BluRay.x264-ROVERS\n👤 85 💾 120 GB',
            infoHash: HASH_B,
          },
        ],
      },
      'Breaking Bad',
      null,
    )

    expect(named).toMatchObject({
      packScope: 'series',
      releaseGroup: 'ROVERS',
      bingeGroup: null,
      titleMatch: true,
      sizeBytes: Math.round(4.2 * 1024 ** 3),
      sizeScope: 'file',
    })
    expect(unnamed).toMatchObject({
      packScope: 'series',
      sizeBytes: 120 * 1024 ** 3,
      sizeScope: 'pack',
    })
  })

  it('marks 2160p H.264 encodes as upscaled but not 2160p HEVC', () => {
    const [x264, x265] = normalizeStreams(
      {
        streams: [
          {
            name: 'Torrentio\n4k',
            title:
              'Breaking.Bad.S01.2160p.WEBRip.DTS-HD.MA5.1.x264-TrollUHD\n👤 34 💾 50.81 GB',
            infoHash: HASH_A,
            fileIdx: 0,
            behaviorHints: {
              filename:
                'Breaking.Bad.S01E01.2160p.WEBRip.DTS-HD.MA5.1.x264-TrollUHD.mkv',
            },
          },
          {
            name: 'Torrentio\n4k',
            title:
              'Breaking.Bad.S01.2160p.NF.WEB-DL.DDP5.1.HDR.HEVC-NTb\n👤 20 💾 9.1 GB',
            infoHash: HASH_B,
            fileIdx: 0,
            behaviorHints: {
              filename:
                'Breaking.Bad.S01E01.2160p.NF.WEB-DL.DDP5.1.HDR.HEVC-NTb.mkv',
            },
          },
        ],
      },
      'Breaking Bad',
      null,
    )

    expect(x264).toMatchObject({
      resolution: '2160p',
      videoCodec: 'h264',
      upscaled: true,
    })
    expect(x265).toMatchObject({
      resolution: '2160p',
      videoCodec: 'hevc',
      upscaled: false,
    })
  })

  it('keeps single-episode folders with sample clips as episode scope', () => {
    const [candidate] = normalizeStreams(
      {
        streams: [
          {
            name: 'Torrentio\n1080p',
            title:
              'The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb\n👤 30 💾 2.1 GB',
            infoHash: HASH_A,
            fileIdx: 1,
            behaviorHints: {
              filename: 'The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv',
              bingeGroup: '  torrentio|1080p|NTb  ',
            },
          },
        ],
      },
      'The Bear',
      null,
    )

    expect(candidate).toMatchObject({
      packScope: 'episode',
      releaseGroup: 'NTb',
      bingeGroup: 'torrentio|1080p|NTb',
      sizeBytes: Math.round(2.1 * 1024 ** 3),
      sizeScope: 'file',
    })
  })

  it('returns null packScope for non-torrent streams and null sizeScope when size is absent', () => {
    const [direct, noSize] = normalizeStreams(
      {
        streams: [
          {
            name: 'Direct',
            title: 'The.Bear.S01.1080p.WEB-DL-NTb',
            url: 'https://cdn.example/s01e01.mp4',
            behaviorHints: {
              filename: 'The.Bear.S01E01.1080p.mp4',
              bingeGroup: '   ',
            },
          },
          {
            name: 'Anime',
            title: '[SubsPlease] Frieren - 01 (1080p) [ABCD1234].mkv',
            infoHash: HASH_A,
          },
        ],
      },
      'Frieren',
      null,
    )

    expect(direct).toMatchObject({
      packScope: null,
      releaseGroup: 'NTb',
      bingeGroup: null,
      sizeBytes: null,
      sizeScope: null,
    })
    expect(noSize).toMatchObject({
      packScope: 'episode',
      releaseGroup: 'SubsPlease',
      bingeGroup: null,
      sizeBytes: null,
      sizeScope: null,
    })
  })
})

describe('normalizeStreams episode titles', () => {
  const streams = {
    streams: [
      {
        name: 'Torrentio\n1080p',
        title:
          'Show Name / Season 1 / Episodes 1-24 [BDRip 1080p]\nshow.name.s01e02.Run for Your Wife.1080p.bluray.x264-GRP.mkv\n👤 18 💾 2.34 GB',
        infoHash: HASH_A,
        fileIdx: 1,
        behaviorHints: {
          filename:
            'show.name.s01e02.Run for Your Wife.1080p.bluray.x264-GRP.mkv',
        },
      },
      {
        name: 'Torrentio\n1080p',
        title:
          'Show.Name.S01.1080p.BluRay.x264-OTHER\nshow.name.s01e02.1080p.bluray.x264-other.mkv\n👤 6 💾 2.19 GB',
        infoHash: HASH_B,
        fileIdx: 2,
      },
    ],
  }

  it('turns away a pack file named after another episode of the season', () => {
    const [shifted, untitled] = normalizeStreams(streams, 'Show Name', null, {
      wanted: 'The Bicycle Thief',
      others: ['Pilot', 'Run for Your Wife'],
    })

    expect(shifted?.titleMatch).toBe(false)
    expect(untitled?.titleMatch).toBe(true)
  })

  it('keeps every stream when the episode titles are unknown', () => {
    const candidates = normalizeStreams(streams, 'Show Name', null)

    expect(candidates.map((c) => c.titleMatch)).toEqual([true, true])
  })
})
