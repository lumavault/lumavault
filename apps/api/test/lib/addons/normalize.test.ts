import { normalizeStreams } from '#/lib/addons/normalize.js'
import { movie, show } from '#test/support/wanted-title.js'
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
      show('The Bear'),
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
      show('Breaking Bad'),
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
      show('Breaking Bad'),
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
      show('The Bear'),
    )

    expect(candidate).toMatchObject({
      packScope: 'episode',
      releaseGroup: 'NTb',
      bingeGroup: 'torrentio|1080p|NTb',
      sizeBytes: Math.round(2.1 * 1024 ** 3),
      sizeScope: 'file',
    })
  })

  it('does not read the seeders, size and tracker line as title text', () => {
    const streams = {
      streams: [
        {
          name: 'Torrentio\n1080p',
          title:
            'Zootopia 2 2025 1080p Multi READNFO HEVC x265-RMTeam\n👤 21 💾 15.2 GB ⚙️ 1337x',
          infoHash: HASH_A,
        },
        {
          name: 'Torrentio\n1080p',
          title: '21 2008 1080p BluRay 👤 63 💾 2.26 GB ⚙️ YTS',
          infoHash: HASH_B,
        },
      ],
    }
    const [other, wanted] = normalizeStreams(streams, movie('21', 2008))

    expect(other).toMatchObject({ titleMatch: false, seeders: 21 })
    expect(wanted).toMatchObject({ titleMatch: true, seeders: 63 })
  })

  it('checks each name of a torrent title that lists several, for a stream with no file name', () => {
    const streams = {
      streams: [
        {
          name: 'Torrentio\n1080p',
          title:
            'Обитель зла / Resident Evil [2002 HDDVDRemux 1080p]\n👤 12 💾 14.34 GB ⚙️ Rutracker\n🇬🇧 / 🇷🇺',
          infoHash: HASH_A,
        },
      ],
    }
    const [sameFilm] = normalizeStreams(streams, movie('Resident Evil', 2002))
    const [otherFilm] = normalizeStreams(streams, movie('Resident Evil', 2026))

    expect(sameFilm).toMatchObject({ titleMatch: true, filename: null })
    expect(otherFilm).toMatchObject({ titleMatch: false })
  })

  it('checks only the file name of a single file, not the names its torrent title lists', () => {
    const [candidate] = normalizeStreams(
      {
        streams: [
          {
            name: 'Torrentio\n1080p',
            title:
              'Обитель зла / Resident Evil (2002) BDRip 1080p от msltel\n👤 0 💾 11.8 GB ⚙️ Rutor',
            infoHash: HASH_A,
            behaviorHints: { filename: 'Obitel.zla.2002.x264.BDRip.1080p.mkv' },
          },
        ],
      },
      movie('Resident Evil', 2002),
    )

    expect(candidate).toMatchObject({ titleMatch: false })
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
      show('Frieren'),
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
