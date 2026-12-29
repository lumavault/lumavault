import {
  hintText,
  is3d,
  isMultiAudio,
  isPreRelease,
  isUpscaled,
  matchesTitle,
  namesOtherEpisode,
  parseAudioCodec,
  parseContainer,
  parseLanguages,
  parsePackScope,
  parseReleaseGroup,
  parseReleaseType,
  parseResolution,
  parseVideoCodec,
  titleAfterEpisodeMarker,
} from '#/lib/addons/hints.js'
import { describe, expect, it } from 'vitest'

describe('parseReleaseType', () => {
  it.each([
    [
      'Torrentio\nCAM\nDeadpool.and.Wolverine.2024.HDCAM.c1nem4.x264-SUNSCREEN',
      'cam',
    ],
    [
      'Torrentio\nTeleSync\nGladiator II 2024 1080p HDTS x264 AAC - HushRips',
      'telesync',
    ],
    ['Torrentio\nTeleCine\nWicked.2024.720p.HDTC.x264-TeeWee', 'telecine'],
    ['Torrentio\nSCR\nMoana 2 (2024) 1080p DVDSCR x264 AAC', 'screener'],
    [
      'Torrentio\n4k DV\nDune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DV.HEVC-FGT',
      'remux',
    ],
    ['Torrentio\n1080p\nOppenheimer.2023.1080p.BluRay.x264-SPARKS', 'bluray'],
    ['Torrentio\n1080p\nThe.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb', 'web'],
    ['Torrentio\n720p\nBreaking.Bad.S01E02.720p.HDTV.x264-CTU', 'hdtv'],
    ['Torrentio\n576p\nNosferatu.1922.576p.DVDRip.x264-GROUP', 'dvd'],
  ] as const)('reads %j as %s', (name, type) => {
    expect(parseReleaseType(hintText(name, null))).toBe(type)
  })

  it('lets a pre-release word win over WEB or BluRay in the same name', () => {
    const name = 'Venom.The.Last.Dance.2024.1080p.TELESYNC.WEB.x264-Bun'
    expect(parseReleaseType(hintText(name, null))).toBe('telesync')
  })

  it('does not read a .ts file extension as TeleSync', () => {
    const name = 'Torrentio\n1080p\nInterstellar 2014 1080p BluRay'
    expect(parseReleaseType(hintText(name, 'Interstellar.2014.1080p.ts'))).toBe(
      'bluray',
    )
  })

  it('marks only cam, TeleSync, TeleCine, and screener as pre-release', () => {
    expect(isPreRelease('cam')).toBe(true)
    expect(isPreRelease('telesync')).toBe(true)
    expect(isPreRelease('telecine')).toBe(true)
    expect(isPreRelease('screener')).toBe(true)
    expect(isPreRelease('web')).toBe(false)
    expect(isPreRelease(null)).toBe(false)
  })
})

describe('parseResolution', () => {
  it('lets an explicit pixel count beat UHD', () => {
    const name =
      'Torrentio\n1080p\nAvatar.The.Way.of.Water.2022.1080p.UHD.BluRay.x265'
    expect(parseResolution(hintText(name, null))).toBe('1080p')
  })

  it('lets an explicit pixel count beat 4K', () => {
    expect(parseResolution(hintText('Barbie 2023 4K 1080p WEB-DL', null))).toBe(
      '1080p',
    )
  })

  it('still reads 4K or UHD when no pixel count is given', () => {
    expect(parseResolution(hintText('Torrentio\n4k DV | HDR', null))).toBe(
      '2160p',
    )
    expect(parseResolution(hintText('Inception 2010 UHD BluRay', null))).toBe(
      '2160p',
    )
  })

  it('ignores 4K or UHD inside a site name', () => {
    expect(
      parseResolution(
        hintText('[www.UHD-Movies.org] Oppenheimer (2023) BluRay x264', null),
      ),
    ).toBeNull()
    expect(
      parseResolution(hintText('Joker 2019 BluRay [ 4k-hdr.club ]', null)),
    ).toBeNull()
  })

  it.each([
    ['The.Seventh.Seal.1957.576p.BluRay.x264', '576p'],
    ['Shogun.2024.S01E01.540p.WEB.x264-GROUP', '540p'],
    ['Metropolis.1927.400p.DVDRip.XviD', '400p'],
    ['Nosferatu.1922.360p.WEBRip.x264', '360p'],
    ['Godzilla.Minus.One.2023.1440p.WEB-DL.x265', '1440p'],
    ['Baraka.1992.4320p.8K.UHD.x265-NoGroup', '4320p'],
  ] as const)('reads %s as %s', (name, resolution) => {
    expect(parseResolution(hintText(name, null))).toBe(resolution)
  })
})

describe('parseVideoCodec', () => {
  it.each([
    ['Oppenheimer.2023.1080p.BluRay.x264-SPARKS', 'h264'],
    ['The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb', 'h264'],
    ['Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DV.HEVC-FGT', 'hevc'],
    ['The.Matrix.1999.2160p.UHD.BluRay.x265.DV', 'hevc'],
    ['Civil.War.2024.1080p.AMZN.WEB-DL.AV1.Opus.5.1', 'av1'],
    ['Pulp.Fiction.1994.DVDRip.XviD-BLAH', 'xvid'],
    ['Casablanca.1942.DVDRip.DivX.AC3-WAF', 'divx'],
    ['Shogun.S01E01.1080p.WEBRip.HEVC10bit.DDP5.1-Joy', 'hevc'],
    ['Kalki 2898 AD (2024) 1080p WEB-DL x 265 Hindi DDP5.1', 'hevc'],
    ['Pathaan 2023 720p WEB-DL x 264 AAC Hindi', 'h264'],
    ['[SubsPlease] Frieren - 12 (1080p) [AVC_AAC].mkv', 'h264'],
    ['Godzilla.Minus.One.2023.1080p.BluRay.10bit.x265-HEVCx', 'hevc'],
  ] as const)('reads %j as %s', (name, codec) => {
    expect(parseVideoCodec(name)).toBe(codec)
  })

  it('returns null when no codec is named or a codec word sits inside another word', () => {
    expect(parseVideoCodec('Nosferatu 1922 576p DVDRip')).toBeNull()
    expect(parseVideoCodec('Max 264 Days 2019 1080p WEB')).toBeNull()
  })
})

describe('parseAudioCodec', () => {
  it.each([
    ['Gladiator II 2024 1080p HDTS x264 AAC - HushRips', 'aac'],
    ['Inside.Out.2.2024.1080p.WEB.H264.AAC2.0', 'aac'],
    ['The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb', 'eac3'],
    ['Wicked.2024.1080p.WEB-DL.EAC3.Atmos.H264', 'eac3'],
    ['Heat.1995.1080p.BluRay.DD5.1.x264', 'ac3'],
    ['Casablanca.1942.DVDRip.DivX.AC3-WAF', 'ac3'],
    ['Dune.Part.Two.2024.2160p.REMUX.TrueHD.Atmos.7.1.HEVC', 'truehd'],
    ['Interstellar.2014.1080p.BluRay.DTS-HD.MA.5.1.x264', 'dts'],
    ['Pulp.Fiction.1994.DVDRip.XviD.MP3-BLAH', 'mp3'],
    ['Akira.1988.1080p.BluRay.FLAC.x264', 'flac'],
  ] as const)('reads %j as %s', (name, codec) => {
    expect(parseAudioCodec(name)).toBe(codec)
  })

  it('reads a name with AAC and another track as the other track', () => {
    expect(parseAudioCodec('RRR 2022 1080p WEB-DL AAC DD5.1 Hindi')).toBe('ac3')
  })

  it('returns null when no audio codec is named', () => {
    expect(
      parseAudioCodec('Oppenheimer.2023.1080p.BluRay.x264-SPARKS'),
    ).toBeNull()
  })
})

describe('parseContainer', () => {
  it('reads the file name first', () => {
    expect(
      parseContainer('Torrentio\nMovie.2024.1080p.mkv', 'Movie.2024.1080p.mp4'),
    ).toBe('mp4')
  })

  it('reads a file line from a Torrentio pack title', () => {
    const label =
      'Torrentio\n1080p\nGladiator Collection 1080p BluRay\nGladiator.2000.1080p.BluRay.x264.mkv\n👤 25 💾 3.2 GB'
    expect(parseContainer(label, null)).toBe('mkv')
  })

  it.each([
    ['Pulp.Fiction.1994.DVDRip.XviD.avi', 'avi'],
    ['Big.Buck.Bunny.webm', 'webm'],
    ['Movie.m4v', 'mp4'],
    ['Movie.2010.1080p.BluRay.m2ts', 'ts'],
  ] as const)('reads %j as %s', (filename, container) => {
    expect(parseContainer('', filename)).toBe(container)
  })

  it('returns null when no line ends in a video file extension', () => {
    expect(
      parseContainer(
        'Torrentio\n1080p\nOppenheimer.2023.1080p.BluRay.x264',
        null,
      ),
    ).toBeNull()
  })
})

describe('isUpscaled and is3d', () => {
  it('flags upscaled and AI upscaled releases', () => {
    expect(
      isUpscaled('Torrentio\n4k\nThe.Godfather.1972.2160p.AI.Upscaled.x265'),
    ).toBe(true)
    expect(isUpscaled('Alien 1979 4K UPSCALE HEVC 10bit')).toBe(true)
    expect(isUpscaled('Alien.1979.2160p.UHD.BluRay.x265')).toBe(false)
  })

  it('flags a lone AI after the resolution', () => {
    for (const name of [
      'Rick and Morty S01 2160p BluRay AI AV1 TrueHD 5.1 [Enrav1sh]',
      'The Godfather (1972) (1080p Bluray x265 HEVC AI 10bit AAC 5.1 Joy) [UTR]',
      'Blade.Runner.2049.OpenMatte.2160p.DV.HDR10+Ai-Enhanced.HEVC-DirtyHippie',
    ]) {
      expect(isUpscaled(name), name).toBe(true)
    }
  })

  it('does not flag AI in a title, or AI subtitles and dubs', () => {
    for (const name of [
      'Torrentio\n1080p\nAI Artificial Intelligence 2001 1080p BluRay x264-OFT',
      'Torrentio\n4k\nArtificial.Intelligence.AI.2001.2160p.UHD.BluRay.Remux.HDR',
      'A.I. Artificial Intelligence (2001) (1080p BluRay x265 HEVC 10bit)',
      'Show.2024.S01E05.The.AI.1080p.WEB-DL.H264-GRP',
      'Show.S01E05.1080p.WEB-DL.AI.Subs.H264-GRP',
    ]) {
      expect(isUpscaled(name), name).toBe(false)
    }
  })

  it('flags 3D, side-by-side, and over-under releases', () => {
    expect(is3d('Avatar.2009.1080p.3D.HSBS.BluRay.x264')).toBe(true)
    expect(is3d('Gravity 2013 1080p Half-OU BluRay')).toBe(true)
    expect(is3d('Avatar.2009.1080p.BluRay.x264')).toBe(false)
  })
})

describe('parseLanguages and isMultiAudio', () => {
  it('reads flag emoji as spoken languages', () => {
    const name =
      'Torrentio\n1080p\nLeo (2023) Tamil 1080p WEB-DL\n👤 12 💾 3.1 GB ⚙️ 1337x\nMulti Audio / 🇬🇧 / 🇮🇳'
    expect(parseLanguages(hintText(name, null), 'Leo')).toEqual([
      'en',
      'hi',
      'ta',
    ])
    expect(isMultiAudio(hintText(name, null))).toBe(true)
  })

  it('reads language words and Dual Audio', () => {
    const name =
      'Jujutsu.Kaisen.0.2021.1080p.BluRay.Dual.Audio.Japanese.English.x264'
    expect(parseLanguages(hintText(name, null), 'Jujutsu Kaisen 0')).toEqual([
      'ja',
      'en',
    ])
    expect(isMultiAudio(name)).toBe(true)
  })

  it('reads Spanish and Italian flags with no English', () => {
    const name =
      'Torrentio\n720p\nEl.Hoyo.2019.720p.WEBRip\n👤 4 💾 900 MB\n🇪🇸 / 🇮🇹'
    expect(parseLanguages(hintText(name, null), 'The Platform')).toEqual([
      'es',
      'it',
    ])
    expect(isMultiAudio(name)).toBe(false)
  })

  it('ignores language words that are part of the title', () => {
    const name = 'The.Italian.Job.2003.1080p.BluRay.x264-AMIABLE'
    expect(parseLanguages(hintText(name, null), 'The Italian Job')).toEqual([])
  })

  it('does not count multi-subtitle releases as multi audio', () => {
    expect(isMultiAudio('Parasite.2019.1080p.BluRay.Multi.Subs.x264')).toBe(
      false,
    )
  })
})

describe('matchesTitle', () => {
  it('matches a release that names the title then the year', () => {
    expect(
      matchesTitle(
        ['The.Matrix.1999.1080p.BluRay.x264-SiNNERS.mkv'],
        'The Matrix',
      ),
    ).toBe(true)
  })

  it('rejects another film from the same collection pack', () => {
    expect(
      matchesTitle(
        [
          'The Matrix Trilogy 1999-2003 1080p BluRay/The.Matrix.Reloaded.2003.1080p.BluRay.mkv',
        ],
        'The Matrix',
      ),
    ).toBe(false)
  })

  it('rejects an unrelated clip from a text-matching add-on', () => {
    expect(
      matchesTitle(['Dune Part Two - Official Trailer Reaction'], 'Dune'),
    ).toBe(false)
    expect(matchesTitle(['Toy.Story.2.1999.1080p'], 'Toy Story')).toBe(false)
  })

  it('handles punctuation, accents, site prefixes, episodes, and anime numbering', () => {
    expect(
      matchesTitle(
        [
          'www.1TamilMV.wf - Mission Impossible Dead Reckoning Part One (2023) 1080p',
        ],
        'Mission: Impossible - Dead Reckoning Part One',
      ),
    ).toBe(true)
    expect(matchesTitle(['Amelie.2001.1080p.BluRay'], 'Amélie')).toBe(true)
    expect(
      matchesTitle(['Breaking.Bad.S01E02.720p.HDTV.x264-CTU'], 'Breaking Bad'),
    ).toBe(true)
    expect(
      matchesTitle(
        ['[SubsPlease] Frieren - 01 (1080p) [ABCD1234].mkv'],
        'Frieren',
      ),
    ).toBe(true)
    expect(matchesTitle(['matrix.mp4'], 'The Matrix')).toBe(true)
  })

  it('refuses a different year after a movie title, allowing the year before', () => {
    expect(
      matchesTitle(['F1.2026.R04.Miami.Grand.Prix.SkyF1HD.1080P'], 'F1', 2025),
    ).toBe(false)
    expect(matchesTitle(['F1.2025.1080p.WEB-DL.mkv'], 'F1', 2025)).toBe(true)
    expect(matchesTitle(['Anora.2024.1080p.WEB'], 'Anora', 2025)).toBe(true)
    expect(matchesTitle(['F1.2026.R04.Miami'], 'F1')).toBe(true)
    expect(matchesTitle(['F1.1080p.WEB'], 'F1', 2025)).toBe(true)
  })

  it('matches when any line of the stream title names it', () => {
    expect(
      matchesTitle(
        [
          'Wolverine Collection',
          'Logan.2017.1080p.BluRay.x264',
          '👤 8 💾 2 GB',
        ],
        'Logan',
      ),
    ).toBe(true)
  })

  it('checks parent folders when a pack file basename omits the series title', () => {
    expect(
      matchesTitle(['Show.Name.S01.1080p/01 - Pilot.mkv'], 'Show Name'),
    ).toBe(true)
    expect(
      matchesTitle(
        ['Breaking.Bad.Complete.S01-S05.1080p/Season 01/S01E01.mkv'],
        'Breaking Bad',
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['Breaking.Bad.Seasons.1-5.1080p.BluRay/01.mkv'],
        'Breaking Bad',
      ),
    ).toBe(true)
    expect(
      matchesTitle(['Show.Name.S01.1080p.WEB-DL/Pilot.mkv'], 'Show Name'),
    ).toBe(true)
  })

  it('still refuses a movie folder parent when the basename names another film', () => {
    expect(
      matchesTitle(
        ['The.Matrix.1999.1080p/The.Matrix.Reloaded.2003.1080p.mkv'],
        'The Matrix',
      ),
    ).toBe(false)
  })
})

describe('titleAfterEpisodeMarker', () => {
  const titles = [
    '33',
    'The Incident',
    'Field Trip',
    'Field Trip Two',
    'The Sub',
  ]
  it.each([
    ['Show.S01E02.1080p.WEB-DL.mkv', { kind: 'none' }],
    ['Show.S01E02.mkv', { kind: 'none' }],
    [
      'show.s01e02.The Incident.1080p.mkv',
      { kind: 'title', indexes: [1], wordCount: 2 },
    ],
    // A number or a single word is still read as the title it may be.
    ['show.s01e02.33.1080p.mkv', { kind: 'title', indexes: [0], wordCount: 1 }],
    [
      'Show.S01E03.SUB.1080p.mkv',
      { kind: 'title', indexes: [4], wordCount: 1 },
    ],
    // Words after a title that are not release words make it some other title.
    ['Show.S01E03.SUB.ITA.mkv', { kind: 'unknown' }],
    ['show.s01e03.Field.Trip.Part.2.1080p.mkv', { kind: 'unknown' }],
    // A bare number is not proof of no title.
    ['Show.S01E02.1000.Days.1080p.mkv', { kind: 'unknown' }],
    ['Show.S01E02.2019.1080p.mkv', { kind: 'unknown' }],
    // The longest title wins over one that opens it.
    [
      'show.s01e03.Field.Trip.Two.mkv',
      { kind: 'title', indexes: [3], wordCount: 3 },
    ],
    [
      'show.s01e03.Field.Trip.720p.mkv',
      { kind: 'title', indexes: [2], wordCount: 2 },
    ],
    ['show.s01e02.Der Vorfall.1080p.mkv', { kind: 'unknown' }],
    ['Show.S01E04E05.1080p.mkv', { kind: 'unknown' }],
    ['video.mkv', { kind: 'unknown' }],
  ])('%s', (name, expected) => {
    expect(titleAfterEpisodeMarker(name, titles)).toEqual(expected)
  })

  it('lists every episode that shares the title', () => {
    expect(
      titleAfterEpisodeMarker('show.s01e09.Finale.mkv', ['Finale', 'Finale']),
    ).toEqual({ kind: 'title', indexes: [0, 1], wordCount: 1 })
  })
})

describe('namesOtherEpisode', () => {
  // The first season of a show whose disc release moves the sixth aired episode to second.
  const titles = {
    wanted: 'The Bicycle Thief',
    others: [
      'Pilot',
      'Come Fly with Me',
      'The Incident',
      'Coal Digger',
      'Run for Your Wife',
    ],
  }

  it('flags a pack file numbered in disc order', () => {
    expect(
      namesOtherEpisode(
        ['show.name.s01e02.Run for Your Wife.1080p.bluray.x264-GRP.mkv'],
        titles,
      ),
    ).toBe(true)
    expect(
      namesOtherEpisode(['Show Name S01/02 - Run for Your Wife.mkv'], titles),
    ).toBe(true)
    expect(namesOtherEpisode(['Show.Name.1x02.Coal.Digger.720p'], titles)).toBe(
      true,
    )
  })

  it('reads a title with or without its leading article', () => {
    expect(
      namesOtherEpisode(['Show.Name.S01E02.Incident.1080p.WEB.mkv'], titles),
    ).toBe(true)
    expect(
      namesOtherEpisode(['Show.Name.S01E02.Bicycle.Thief.1080p.mkv'], titles),
    ).toBe(false)
  })

  it('passes a file named after the wanted episode, on any line', () => {
    expect(
      namesOtherEpisode(
        ['Show.Name.S01E02.The.Bicycle.Thief.1080p.WEB-DL.mkv'],
        titles,
      ),
    ).toBe(false)
    expect(
      namesOtherEpisode(
        [
          'Show.Name.S01E02.The.Bicycle.Thief.mkv',
          'Show.Name.S01E06.Run.for.Your.Wife.mkv',
        ],
        titles,
      ),
    ).toBe(false)
  })

  it('passes a file with no episode title, or a translated one', () => {
    expect(
      namesOtherEpisode(['show.name.s01e02.1080p.bluray.x264-grp.mkv'], titles),
    ).toBe(false)
    expect(namesOtherEpisode(['Show Name S01E02 Mélo-Vélo.mkv'], titles)).toBe(
      false,
    )
    expect(
      namesOtherEpisode(['Show.Name.S01.1080p.BluRay.x264-GRP'], titles),
    ).toBe(false)
  })

  it('only reads a title right after the episode marker', () => {
    expect(
      namesOtherEpisode(['Pilot.Season.S01E02.1080p.WEB.x264-GRP.mkv'], titles),
    ).toBe(false)
    expect(
      namesOtherEpisode(['Show.Name.S01E02.1080p.Coal.Digger.mkv'], titles),
    ).toBe(false)
  })

  it('passes a file that holds several episodes', () => {
    expect(
      namesOtherEpisode(['Show.Name.S01E01-E02.Pilot.1080p.mkv'], titles),
    ).toBe(false)
    expect(
      namesOtherEpisode(['Show.Name.S01E01E02.Pilot.1080p.mkv'], titles),
    ).toBe(false)
  })

  it('ignores a title that opens the wanted one or is a release word', () => {
    expect(
      namesOtherEpisode(['Show.Name.S11E18.Finale.1080p.mkv'], {
        wanted: 'Finale Part 2',
        others: ['Finale'],
      }),
    ).toBe(false)
    expect(
      namesOtherEpisode(['Show.Name.S01E05.PROPER.1080p.WEB.mkv'], {
        wanted: 'Home',
        others: ['Proper'],
      }),
    ).toBe(false)
  })
})

describe('parsePackScope', () => {
  it.each([
    [
      'The.Bear.S01.1080p.WEB-DL.DDP5.1.H.264-NTb',
      2,
      'The.Bear.S01E03.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv',
      'season',
    ],
    ['Severance Season 1 1080p WEB-DL', 0, null, 'season'],
    ['The.Bear.S01.Complete.1080p.WEB-DL-FLUX', 0, null, 'season'],
    ['Frieren.S01E01-E28.1080p.BluRay.x265', 5, null, 'season'],
    ['[Judas] Frieren (01-28) [1080p][HEVC x265]', 3, null, 'season'],
    ['[SubsPlease] Frieren (1080p) [Batch]', 1, null, 'season'],
    [
      'The.Bear.2022.1080p.WEB-DL-NTb',
      2,
      'The.Bear.S01E03.1080p.WEB-DL-NTb.mkv',
      'season',
    ],
  ] as const)(
    'classifies season pack %j',
    (title, fileIdx, filename, expected) => {
      expect(parsePackScope(title, fileIdx, filename)).toBe(expected)
    },
  )

  it.each([
    ['Breaking.Bad.S01-S05.1080p.BluRay.x264-ROVERS', 12, null, 'series'],
    ['The.Wire.S01-05.1080p.BluRay.x264', 4, null, 'series'],
    ['Succession Seasons 1-4 2160p WEB-DL', 1, null, 'series'],
    ['Show.Name.S01.S02.S03.1080p.BluRay', 2, null, 'series'],
    [
      'Avatar.The.Last.Airbender.Complete.Series.1080p.BluRay',
      0,
      null,
      'series',
    ],
    ['Breaking.Bad.Complete.2008-2013.1080p.BluRay', 5, null, 'series'],
  ] as const)(
    'classifies series pack %j',
    (title, fileIdx, filename, expected) => {
      expect(parsePackScope(title, fileIdx, filename)).toBe(expected)
    },
  )

  it.each([
    ['Breaking.Bad.S01E02.720p.HDTV.x264', null, null, 'episode'],
    // Single-episode folder that also holds a sample clip has a non-null fileIdx.
    [
      'The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb',
      1,
      'The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv',
      'episode',
    ],
    ['Breaking.Bad.1x02.720p.HDTV.x264', 0, null, 'episode'],
    ['Show.Name.Season.01.Episode.02.1080p.WEB-DL', 0, null, 'episode'],
    ['Stranger.Things.S04E08-E09.1080p.WEB-DL', 0, null, 'episode'],
    ['[SubsPlease] Frieren - 01 (1080p) [ABCD1234].mkv', null, null, 'episode'],
  ] as const)(
    'classifies single episode %j',
    (title, fileIdx, filename, expected) => {
      expect(parsePackScope(title, fileIdx, filename)).toBe(expected)
    },
  )

  it('returns null for movies and movie collections', () => {
    expect(
      parsePackScope('The.Matrix.1999.2160p.UHD.BluRay.x265.DV', 0, null),
    ).toBeNull()
    expect(
      parsePackScope(
        'Gladiator Collection 2000-2024 1080p BluRay',
        0,
        'Gladiator.2000.EXTENDED.1080p.BluRay.x264.mkv',
      ),
    ).toBeNull()
    expect(
      parsePackScope('A.Complete.Unknown.2024.1080p.WEB-DL.x264', 0, null),
    ).toBeNull()
  })
})

describe('parseReleaseGroup', () => {
  it.each([
    ['The.Bear.S03E01.1080p.WEB-DL.DDP5.1.H.264-NTb', null, 'NTb'],
    ['Oppenheimer.2023.1080p.BluRay.x264-SPARKS.mkv', null, 'SPARKS'],
    ['Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DV.HEVC-FGT', null, 'FGT'],
    ['The.Bear.S01.1080p.WEB-DL.DDP5.1.H.264-FLUX[rartv]', null, 'FLUX'],
    [
      'Show.S01E01.1080p.WEB-DL.DDP5.1.x265-MeGusta[EZTVx.to].mkv',
      null,
      'MeGusta',
    ],
    ['Gladiator II 2024 1080p HDTS x264 AAC - HushRips', null, 'HushRips'],
    ['Show.S01E01.1080p.WEB-DL.x264-d3g', null, 'd3g'],
    ['[SubsPlease] Frieren - 01 (1080p) [ABCD1234].mkv', null, 'SubsPlease'],
    [
      '[Erai-raws] Jujutsu Kaisen - 01 [1080p][Multiple Subtitle].mkv',
      null,
      'Erai-raws',
    ],
    ['[TGx] Show.S01E01.1080p.WEB-DL.x264-NTb', null, 'NTb'],
    [
      'The.Bear.S01.1080p.WEB-DL',
      'The.Bear.S01.1080p.WEB-DL-NTb/01 - Pilot.mkv',
      'NTb',
    ],
  ] as const)('reads %j as %s', (title, filename, expected) => {
    expect(parseReleaseGroup(title, filename)).toBe(expected)
  })

  it.each([
    'The.Matrix.1999.2160p.UHD.BluRay.x265.DV',
    'Show.S01E01.1080p.WEB-DL',
    'Show.S01E01.1080p.DTS-HD',
    'Show.S01E01.1080p.Blu-Ray',
    '[www.UHD-Movies.org] Oppenheimer (2023) BluRay x264',
    '[1080p] Movie.2024.BluRay.x264',
    'Spider-Man',
    '01 - Pilot.mkv',
    'Breaking.Bad.S01-S05',
  ])('returns null when no release group is present in %j', (title) => {
    expect(parseReleaseGroup(title, null)).toBeNull()
  })
})
