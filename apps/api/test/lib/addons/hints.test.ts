import {
  hintText,
  is3d,
  isMultiAudio,
  isPreRelease,
  isUpscaled,
  matchesTitle,
  parseLanguages,
  parseReleaseType,
  parseResolution,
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

describe('isUpscaled and is3d', () => {
  it('flags upscaled and AI upscaled releases', () => {
    expect(
      isUpscaled('Torrentio\n4k\nThe.Godfather.1972.2160p.AI.Upscaled.x265'),
    ).toBe(true)
    expect(isUpscaled('Alien 1979 4K UPSCALE HEVC 10bit')).toBe(true)
    expect(isUpscaled('Alien.1979.2160p.UHD.BluRay.x265')).toBe(false)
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
})
