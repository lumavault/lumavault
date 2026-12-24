import {
  hintText,
  is3d,
  isMultiAudio,
  isPreRelease,
  isUpscaled,
  matchesTitle,
  parseAudioCodec,
  parseContainer,
  parseLanguages,
  parsePackScope,
  parseReleaseGroup,
  parseReleaseType,
  parseResolution,
  parseVideoCodec,
} from '#/lib/addons/hints.js'
import { movie, show } from '#test/support/wanted-title.js'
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

  it('ignores the title when the release spells it another way', () => {
    const name = 'French.Connection.2.1975.1080p.BluRay.x264'
    expect(matchesTitle([name], movie('French Connection II', 1975))).toBe(true)
    expect(
      parseLanguages(hintText(name, null), 'French Connection II'),
    ).toEqual([])
    expect(
      parseLanguages(
        hintText('French.Connection.2.1975.FRENCH.1080p.BluRay', null),
        'French Connection II',
      ),
    ).toEqual(['fr'])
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
        movie('The Matrix'),
      ),
    ).toBe(true)
  })

  it('rejects another film from the same collection pack', () => {
    expect(
      matchesTitle(
        [
          'The Matrix Trilogy 1999-2003 1080p BluRay/The.Matrix.Reloaded.2003.1080p.BluRay.mkv',
        ],
        movie('The Matrix'),
      ),
    ).toBe(false)
  })

  it('rejects an unrelated clip from a text-matching add-on', () => {
    expect(
      matchesTitle(
        ['Dune Part Two - Official Trailer Reaction'],
        movie('Dune'),
      ),
    ).toBe(false)
    expect(matchesTitle(['Toy.Story.2.1999.1080p'], movie('Toy Story'))).toBe(
      false,
    )
  })

  it('handles punctuation, accents, site prefixes, episodes, and anime numbering', () => {
    expect(
      matchesTitle(
        [
          'www.1TamilMV.wf - Mission Impossible Dead Reckoning Part One (2023) 1080p',
        ],
        movie('Mission: Impossible - Dead Reckoning Part One'),
      ),
    ).toBe(true)
    expect(matchesTitle(['Amelie.2001.1080p.BluRay'], movie('Amélie'))).toBe(
      true,
    )
    expect(
      matchesTitle(
        ['Breaking.Bad.S01E02.720p.HDTV.x264-CTU'],
        show('Breaking Bad'),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['[SubsPlease] Frieren - 01 (1080p) [ABCD1234].mkv'],
        show('Frieren'),
      ),
    ).toBe(true)
    expect(matchesTitle(['matrix.mp4'], movie('The Matrix'))).toBe(true)
  })

  it('refuses a different year after a movie title, allowing the year before', () => {
    expect(
      matchesTitle(
        ['F1.2026.R04.Miami.Grand.Prix.SkyF1HD.1080P'],
        movie('F1', 2025),
      ),
    ).toBe(false)
    expect(matchesTitle(['F1.2025.1080p.WEB-DL.mkv'], movie('F1', 2025))).toBe(
      true,
    )
    expect(matchesTitle(['Anora.2024.1080p.WEB'], movie('Anora', 2025))).toBe(
      true,
    )
    expect(matchesTitle(['F1.2026.R04.Miami'], movie('F1'))).toBe(true)
    expect(matchesTitle(['F1.1080p.WEB'], movie('F1', 2025))).toBe(true)
  })

  it('matches when any line of the stream title names it', () => {
    expect(
      matchesTitle(
        [
          'Wolverine Collection',
          'Logan.2017.1080p.BluRay.x264',
          '👤 8 💾 2 GB',
        ],
        movie('Logan'),
      ),
    ).toBe(true)
  })

  it('checks parent folders when a pack file basename omits the series title', () => {
    expect(
      matchesTitle(['Show.Name.S01.1080p/01 - Pilot.mkv'], show('Show Name')),
    ).toBe(true)
    expect(
      matchesTitle(
        ['Breaking.Bad.Complete.S01-S05.1080p/Season 01/S01E01.mkv'],
        show('Breaking Bad'),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['Breaking.Bad.Seasons.1-5.1080p.BluRay/01.mkv'],
        show('Breaking Bad'),
      ),
    ).toBe(true)
    expect(
      matchesTitle(['Show.Name.S01.1080p.WEB-DL/Pilot.mkv'], show('Show Name')),
    ).toBe(true)
  })

  it('still refuses a movie folder parent when the basename names another film', () => {
    expect(
      matchesTitle(
        ['The.Matrix.1999.1080p/The.Matrix.Reloaded.2003.1080p.mkv'],
        movie('The Matrix'),
      ),
    ).toBe(false)
  })

  it.each([
    [
      'The Fantastic 4: First Steps',
      2025,
      'The.Fantastic.Four.First.Steps.2025.2160p.MA.WEB-DL.DDP5.1.Atmos.DV.HDR-DVT.mkv',
    ],
    [
      'Iron Man 3',
      2013,
      'Iron.Man.Three.2013.REPACK.2160p.4K.BluRay.x265.10bit.AAC5.1-[YTS.MX].mkv',
    ],
    [
      'Iron Man 3',
      2013,
      'Iron Man III (2013) MULTi-VF2 [1080p] BluRay x264-PopHD.mkv',
    ],
    [
      'Men in Black II',
      2002,
      'Men In Black 2 (2002) (4K Bluray HDR10 AV1).mkv',
    ],
    ['Seven Samurai', 1954, '7_samurai_1954.mkv'],
    [
      'Born on the Fourth of July',
      1989,
      'Born.on.The.4th.of.July.1989.1080p.Bluray.VC1.Remux.mkv',
    ],
    ['The 13th Warrior', 1999, 'The Thirteenth Warrior'],
  ])(
    'matches %s (%i) when the name writes its number another way',
    (title, year, name) => {
      expect(matchesTitle([name], movie(title, year))).toBe(true)
    },
  )

  it('judges the word after the title as written', () => {
    expect(
      matchesTitle(
        ['Toy.Story.2.1999.1080p.BRrip.x264.YIFY.mp4'],
        movie('Toy Story'),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['Rocky.II.1979.1080p.BrRip.x264.YIFY.mp4'],
        movie('Rocky', 1976),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        [
          'Iron.Man.Three.2013.REPACK.2160p.4K.BluRay.x265.10bit.AAC5.1-[YTS.MX].mkv',
        ],
        movie('Iron Man'),
      ),
    ).toBe(false)
    expect(
      matchesTitle(['Oceans.Thirteen.2007.1080p.BluRay.x264'], movie('Oceans')),
    ).toBe(false)
  })

  it('reads a single I, V or X as a numeral only as the last word of a title', () => {
    expect(
      matchesTitle(
        [
          '07. Harry Potter and the Deathly Hallows - Part I (2010) 2160p 10Bit UHD BDRIP x265 AC3.mkv',
        ],
        movie('Harry Potter and the Deathly Hallows: Part 1', 2010),
      ),
    ).toBe(true)
    expect(
      matchesTitle(['Fast.Ten.2023.1080p.WEBRip.x264'], movie('Fast X', 2023)),
    ).toBe(true)
    expect(
      matchesTitle(
        ['V.For.Vendetta.2005.2160p.4K.BluRay.x265.10bit.AAC5.1-[YTS.MX].mkv'],
        movie('V for Vendetta', 2005),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['5.For.Vendetta.2005.2160p.4K.BluRay.x265.10bit.AAC5.1-[YTS.MX].mkv'],
        movie('V for Vendetta', 2005),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['10.Men.2000.720p.DTheater.x264.mkv'],
        movie('X-Men', 2000),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['Rocky V 4Kreescalado2160.pctfenix.com.mkv'],
        movie('Rocky'),
      ),
    ).toBe(false)
  })

  it('lets Part, Chapter and Volume before a number be missing on either side', () => {
    expect(
      matchesTitle(
        ['IT PART 2 2019 WEB-DL H264 BONE.mp4'],
        movie('IT Chapter Two', 2019),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        [
          'The Hunger Games Mockingjay 2 2015 BDRip ITA ENG 1080p x265 Paso77.mkv',
        ],
        movie('The Hunger Games: Mockingjay - Part 2', 2015),
      ),
    ).toBe(true)
    expect(
      matchesTitle(['Rambo.Part.III.720p.mkv'], movie('Rambo III', 1988)),
    ).toBe(true)
    expect(
      matchesTitle(
        [
          'Kill.Bill.Volume.1.2003.UNCUT.2160p.UpsUHD.HEVC.HDR.DTS-HD.MA.5.1-BLKFLX.mkv',
        ],
        movie('Kill Bill: Vol. 1', 2003),
      ),
    ).toBe(true)
  })

  it('refuses another part of the same series', () => {
    expect(
      matchesTitle(['IT PART 2 2019 WEB-DL H264 BONE.mp4'], movie('It')),
    ).toBe(false)
    expect(matchesTitle(['Rambo.Part.III.720p.mkv'], movie('Rambo'))).toBe(
      false,
    )
    expect(
      matchesTitle(
        [
          '08. Harry Potter and the Deathly Hallows - Part II (2011) 2160p 10Bit UHD BDRIP x265 AC3.mkv',
        ],
        movie('Harry Potter and the Deathly Hallows: Part 1'),
      ),
    ).toBe(false)
  })

  it('keeps a part word that is the whole name beside its number', () => {
    expect(matchesTitle(['Part.One.2020.1080p.WEB'], movie('Part One'))).toBe(
      true,
    )
    expect(matchesTitle(['Dune.2021.Disc.1.1080p'], movie('Part One'))).toBe(
      false,
    )
  })

  it('still matches a name that spells out a title ending in a part word', () => {
    expect(
      matchesTitle(
        ['[Group] The Final Chapter - 12 [1080p].mkv'],
        show('The Final Chapter'),
      ),
    ).toBe(true)
  })

  it('lets and, & and + be missing, and reads v, vs and versus as one word', () => {
    expect(
      matchesTitle(
        [
          'Deadpool.Wolverine.2024.REPACK.1080p.BluRay.x264.AAC5.1-[YTS.MX].mp4',
        ],
        movie('Deadpool & Wolverine', 2024),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['Romeo.And.Juliet.1996.1080p.BluRay.x264-Japhson'],
        movie('Romeo + Juliet', 1996),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['Kramer.Versus.Kramer.1979.1080p.BluRay.H264.AAC-RARBG.mp4'],
        movie('Kramer vs. Kramer', 1979),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        [
          'Godzilla.v.Kong.2021.WEB-DL.4K.HDR10.2160p.x265.DUAL.5.1.COMANDO.TO.mkv',
        ],
        movie('Godzilla vs. Kong', 2021),
      ),
    ).toBe(true)
  })

  it('refuses a longer name that only adds and or versus', () => {
    expect(
      matchesTitle(
        [
          'Deadpool.Wolverine.2024.REPACK.1080p.BluRay.x264.AAC5.1-[YTS.MX].mp4',
        ],
        movie('Deadpool'),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['Deadpool.and.Wolverine.2024.1080p.WEB'],
        movie('Deadpool'),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        [
          'Godzilla.v.Kong.2021.WEB-DL.4K.HDR10.2160p.x265.DUAL.5.1.COMANDO.TO.mkv',
        ],
        movie('Godzilla'),
      ),
    ).toBe(false)
  })

  it.each([
    ['Spider-Man 3', 2007, 'Spiderman 3 2007 1080p.mkv'],
    [
      'How to Train Your Dragon',
      2010,
      'How.toTrain.Your.Dragon.2010.WEB-DL.1080p.mkv',
    ],
    [
      'E.T. the Extra-Terrestrial',
      1982,
      'ET_The Extra Terrestrial (1982) 1080p BRRip x264 {inyd}',
    ],
    ['WALL·E', 2008, 'hd1080-walle.mkv'],
    ['(500) Days of Summer', 2009, '500Days of Summer 2009 1080p.mp4'],
    [
      'Rocky II',
      1979,
      'Rocky2.1979.BDRip.720p.2xMVO.Gavilov.eng.sub.Voland_.mkv',
    ],
  ])(
    'matches %s (%i) when the name joins or splits its words',
    (title, year, name) => {
      expect(matchesTitle([name], movie(title, year))).toBe(true)
    },
  )

  it('never joins single letters of a release name into a title word', () => {
    expect(
      matchesTitle(
        [
          "Marvel's Agents of S.H.I.E.L.D. (2013) - S01E01 - Pilot (1080p BluRay x265 Ghost).mkv",
        ],
        show('The Shield'),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['The SHIELD - S01 E01 - Pilot (720p - BluRay).mp4'],
        show('The Shield'),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        [
          'Marvels.Agents.of.SHIELD.S01E01.Pilot.1080p.BluRay.REMUX.DTS-HD.AVC-NA.mkv',
        ],
        show("Marvel's Agents of S.H.I.E.L.D."),
      ),
    ).toBe(true)
  })

  it('never joins two numbers of a release name', () => {
    expect(
      matchesTitle(
        ['300.2006.bluray.hdr.2160p.av1.7.1.opus-Dust.mkv'],
        movie('21'),
      ),
    ).toBe(false)
    expect(matchesTitle(['Tenet.2020.TrueHD.7.1.2160p'], movie("'71"))).toBe(
      false,
    )
    expect(matchesTitle(['2 1.37 GB'], movie('21'))).toBe(false)
    expect(
      matchesTitle(
        ['21.2008.1080p.BluRay.x264.AAC5.1-[YTS.MX].mp4'],
        movie('21'),
      ),
    ).toBe(true)
  })

  it('joins numbers the title writes apart', () => {
    expect(
      matchesTitle(
        ['Fahrenheit.911.2004.1080p.BluRay.H264.AAC-RARBG.mp4'],
        movie('Fahrenheit 9/11', 2004),
      ),
    ).toBe(true)
    // The accepted cost: a longer name that carries the joined number matches too.
    expect(matchesTitle(['911.S01E01.1080p.WEB.h264'], show('9-1-1'))).toBe(
      true,
    )
    expect(matchesTitle(['Reno.911.S01E01.720p.WEB'], show('9-1-1'))).toBe(true)
  })

  it('does not join words past the end of the title', () => {
    expect(
      matchesTitle(['Spiderman 3 2007 1080p.mkv'], movie('Spider-Man')),
    ).toBe(false)
    expect(
      matchesTitle(['ToyStory2M1080.www.newpct.com.mkv'], movie('Toy Story')),
    ).toBe(false)
  })

  it.each([
    ['One Punch Man', 'Onepunch-Man.S01E01.1080p.BluRay.x264'],
    ['One Punch Man', '[Group] OnePunchMan - 01 [1080p].mkv'],
    ['No One Will Save You', 'Noone.Will.Save.You.2023.1080p.WEB.h264'],
    ['Freddy vs. Jason', 'FreddyVsJason.2003.1080p.BluRay.x264'],
  ])(
    'matches %s when a number or versus word is joined in %s',
    (title, name) => {
      expect(matchesTitle([name], movie(title))).toBe(true)
    },
  )

  it('compares a title that is only a versus word as written', () => {
    expect(matchesTitle(['Versus.S01E01.1080p.WEB'], show('V'))).toBe(false)
    expect(matchesTitle(['V.2000.1080p.BluRay'], movie('Versus', 2000))).toBe(
      false,
    )
    expect(matchesTitle(['V.2009.S01E01.720p.HDTV'], show('V'))).toBe(true)
  })

  it('reads a title that is only a number as its number word, and the other way', () => {
    expect(
      matchesTitle(['9.2009.1080p.BluRay.x264'], movie('Nine', 2009)),
    ).toBe(true)
    expect(
      matchesTitle(['Nine.2009.1080p.BluRay.x264'], movie('9', 2009)),
    ).toBe(true)
    expect(
      matchesTitle(
        ['9 (Nine) 2009 720p BluRay nHD x264.mkv'],
        movie('9', 2009),
      ),
    ).toBe(true)
    expect(
      matchesTitle(['13.2003.1080p.WEBRip.x264'], movie('Thirteen', 2003)),
    ).toBe(true)
  })

  it('lets a part word written onto its number be missing', () => {
    expect(
      matchesTitle(
        ['IT.Part2.2019.1080p.WEB-DL.H264'],
        movie('IT Chapter Two', 2019),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['The.Hunger.Games.Mockingjay.Pt2.2015.1080p.BluRay'],
        movie('The Hunger Games: Mockingjay - Part 2', 2015),
      ),
    ).toBe(true)
    expect(matchesTitle(['IT.Part2.2019.1080p.WEB-DL.H264'], movie('It'))).toBe(
      false,
    )
  })

  it('keeps a leading a that is an initial', () => {
    expect(
      matchesTitle(
        ['AI.Artificial.Intelligence.2001.1080p.BluRay.x264'],
        movie('A.I. Artificial Intelligence', 2001),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        ['A.I.Artificial.Intelligence.2001.1080p.BluRay.x264'],
        movie('A.I. Artificial Intelligence', 2001),
      ),
    ).toBe(true)
    expect(matchesTitle(['AP.Bio.S01E01.720p.HDTV'], show('A.P. Bio'))).toBe(
      true,
    )
    expect(
      matchesTitle(['A-Team.1983.S01E01.DVDRip'], show('The A-Team')),
    ).toBe(true)
  })

  it('does not read the end of an audio tag as a title that is only a number word', () => {
    expect(
      matchesTitle(
        ['Zero.Dark.Thirty.2012.DDP.2.0.BluRay.x264'],
        movie('Zero', 2018),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['Some.Movie.2001.BluRay.DTS.7.1.mkv'],
        movie('The One', 2001),
      ),
    ).toBe(false)
    expect(
      matchesTitle(['Show.S01E01.Part.I.1080p.WEB'], show('Chapter I')),
    ).toBe(false)
    expect(
      matchesTitle(['The.One.2001.1080p.BluRay.x264'], movie('The One', 2001)),
    ).toBe(true)
    expect(
      matchesTitle(['Zero.2018.Hindi.1080p.WEB-DL'], movie('Zero', 2018)),
    ).toBe(true)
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
