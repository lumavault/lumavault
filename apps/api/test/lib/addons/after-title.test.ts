import { matchesTitle } from '#/lib/addons/hints.js'
import { movie, show } from '#test/support/wanted-title.js'
import { describe, expect, it } from 'vitest'

describe('editions after the title', () => {
  it.each([
    [
      'Fight Club',
      1999,
      'Fight.Club.10th.Anniversary.Edition.1999.1080p.BrRip.x264.YIFY.mp4',
    ],
    ['Alien', 1979, 'Alien.Directors.Cut.1979.1080p.BRrip.x264.GAZ.YIFY.mp4'],
    [
      'Akira',
      1988,
      '[Reaktor] Akira - 30th Anniversary [1080p][x265][10-bit][Dual-Audio].mkv',
    ],
    [
      'Harry Potter and the Chamber of Secrets',
      2002,
      'Harry.Potter.and.the.Chamber.of.Secrets.Ultimate.Edition.2002.BDRip.720p.mkv',
    ],
    ['Superman', 1978, 'Superman - Special Edition (1978 ITA-ENG).mkv'],
    [
      'Batman: Mask of the Phantasm',
      1993,
      'Batman - Mask of The Phantasm, Open Matte Version (1993 - 1080p BluRay).mp4',
    ],
    [
      'Sin City',
      2005,
      'Sin City [2005] Theatrical Cut 720p BRRip H264 AC3 - CODY',
    ],
    ['Transformers', 2007, 'Transformers.theatrical.mp4'],
    [
      'Casino Royale',
      2006,
      'Casino.Royale.UnCut.2006.BluRay.1080p.x264.DTS-dxva.mkv',
    ],
    ['The Thin Red Line', 1998, 'The Thin Red Line Criterion Collection.mkv'],
  ])('matches %s (%i) named with its edition', (title, year, name) => {
    expect(matchesTitle([name], movie(title, year))).toBe(true)
  })

  it('reads an edition only as its whole phrase', () => {
    // Special alone starts the name of another show.
    expect(
      matchesTitle(
        [
          'Law.and.Order.Special.Victims.Unit.S01E01.Payback.1080p.HEVC.x265-MeGusta.mkv',
        ],
        show('Law & Order'),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['A.Garfield.Christmas.Special.1987.1080p.WEBRip.x265-RBG.mp4'],
        movie('A Garfield Christmas', 1987),
      ),
    ).toBe(false)
  })
})

describe('episode formats after the title', () => {
  it.each([
    [
      'SAKAMOTO DAYS',
      '[FLE] Sakamoto Days - S01E01v2 (BD 1080p HEVC Opus) [Dual Audio] [B29371A1].mkv',
    ],
    [
      'Neon Genesis Evangelion',
      'Neon Genesis Evangelion - 1x01 - Angel Attack [1080p][x265][bk].mkv',
    ],
    [
      'Big City Greens',
      'Big.City.Greens.S01E01E02.Space.Chicken-Steak.Night.720p.DSNY.WEB-DL.AAC2.0.x264-TVSmash.mkv',
    ],
    [
      'Macross Plus',
      'Macross Plus - 01v2 (BDRip 1512x1080p x265 HEVC FLACx2 2.0x2)(Dual Audio)[sxales].mkv',
    ],
    [
      'Fullmetal Alchemist: Brotherhood',
      'Fullmetal Alchemist Brotherhood - OVA - 001.mkv',
    ],
    [
      'Space Dandy',
      '[bonkai77].Space.Dandy.Episode.01.Live.with.the.Flow,.Baby.1080p.Dual.Audio.Bluray.mkv',
    ],
    [
      'Hellsing Ultimate',
      'Hellsing ULTIMATE - Ep. 01 - Hellsing I, with Commentary (1080p BluRay - TRI Audio).mkv',
    ],
  ])('matches the show %s in %s', (title, name) => {
    expect(matchesTitle([name], show(title))).toBe(true)
  })

  it('refuses them after a movie, where they start another name', () => {
    expect(
      matchesTitle(
        [
          'Star Wars - Episode VI - Return of the Jedi (1983) (2160p BluRay x265 10bit HDR Tigole).mkv',
        ],
        movie('Star Wars', 1977),
      ),
    ).toBe(false)
    // The series Fargo, offered under the 1996 film.
    const episode =
      'Fargo.4x09.Este.Oeste.WEB-DL.GrupoHDS.(Spa-Eng-Spanishsub-Englishsub).WEB-DL.AMZN.1080p.h264-DD5.1.by.xcarles.(sharerip).mkv'
    expect(matchesTitle([episode], movie('Fargo', 1996))).toBe(false)
    expect(matchesTitle([episode], show('Fargo'))).toBe(true)
  })
})

describe('format words after the title', () => {
  it.each([
    ['Twelve Monkeys', 1995, 'Twelve.Monkeys.BD-Remux.VC-1.mkv'],
    ['Avengers: Endgame', 2019, 'Avengers.Endgame.BDRemux.1080p.pk.mkv'],
    [
      'Tokyo Godfathers',
      2003,
      '[Baws] Tokyo Godfathers (BD 1080p Hi10 Opus) [2A71B5BF].mkv',
    ],
    [
      'Terminator 3: Rise of the Machines',
      2003,
      'Terminator 3 - Rise of the Machines Blu-ray 1080p DD5.1-CtrlHD',
    ],
    ['X-Men: First Class', 2011, 'X-Men First Class DVD 720p'],
    ['A Clockwork Orange', 1971, 'A Clockwork Orange HD H264 720p english'],
    ['Elio', 2025, 'Elio.FHD.WEB-DL.CZ.SK.EN..2025.1080p.mkv'],
    [
      'Captain America: Civil War',
      2016,
      'Captain America - Civil War HDR - FiNAL.mkv',
    ],
    ['Blade Runner 2049', 2017, 'Blade Runner 2049 DV.mkv'],
    [
      'Toy Story 2',
      1999,
      '1999.Toy.Story.2.1920x1080.BDRip.x264.DTS-HD.MA.mkv',
    ],
    ['Redline', 2009, '[Trix] Redline [Dual Audio](AV1 1080p Opus).mkv'],
    ['Soul', 2020, 'Soul HEVC 10bit 1080p sn6op.mkv'],
    [
      'Scared Shrekless',
      2010,
      'Scared Shrekless NF WEB-DL 1080p x264 EAC3.mkv',
    ],
    [
      'Star Trek: Section 31',
      2025,
      'Star.Trek.Section.31.AMZN.WEB-DL.720p.x264.seleZen.mkv',
    ],
    // Codec and audio names written in two parts, or joined to a channel count.
    ['Akira', 1988, 'Akira BR Rip 720p AAC- Treez (Kingdom Release)'],
    ['Snowpiercer', 2013, 'SnowPiercer DTS5.1 1080p BDRemux ГаражДубляж.mkv'],
    [
      'Seven Pounds',
      2008,
      'Seven Pounds DD5.1 (DVD5)(o.a nl subs) 2008 FULL RETAIL TBS',
    ],
    ['Seven Pounds', 2008, 'Seven Pounds[2008]AC-3(5.1)ENG[UKB-RG Xvid]-keltz'],
  ])('matches %s (%i) in %s', (title, year, name) => {
    expect(matchesTitle([name], movie(title, year))).toBe(true)
  })

  it('still refuses a site tag, a language or a genre after the title', () => {
    expect(
      matchesTitle(
        ['Passengers M1080.www.newpct1.com.mkv'],
        movie('Passengers', 2016),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        ['Paddington FRENCH BluRay 720p 2014'],
        movie('Paddington', 2014),
      ),
    ).toBe(false)
    expect(
      matchesTitle(
        [
          'Train To Busan - Horror 2016 Eng Kor Rus Multi-Subs 1080p [H264-mp4].mp4',
        ],
        movie('Train to Busan', 2016),
      ),
    ).toBe(false)
    expect(
      matchesTitle(['fight.club.hdtvrip.720p.mkv'], movie('Fight Club', 1999)),
    ).toBe(false)
  })
})

describe('the year after a movie title', () => {
  it('must fit even when release words stand before it', () => {
    expect(
      matchesTitle(
        ['Dune.Theatrical.Cut.1984.1080p.BluRay.x264'],
        movie('Dune', 2021),
      ),
    ).toBe(false)
    // The 2008 film Death Race, offered under Death Race 2000.
    expect(
      matchesTitle(
        ['Death.Race 2000.DVDSCR (2008).avi'],
        movie('Death Race 2000', 1975),
      ),
    ).toBe(false)
    // A music festival stream, offered under the 2015 film.
    expect(
      matchesTitle(
        ['Tomorrowland.31.12.2020.Charlotte.De.Witte.720p.WEB.h264-TRIPEL.mkv'],
        movie('Tomorrowland', 2015),
      ),
    ).toBe(false)
  })

  it.each([
    'Dune.WEB-DL.1984.1080p.x264',
    'Dune.BD.Rip.1984.1080p.x264',
    'Dune.DTS-HD.MA.1984.1080p.x264',
    'Dune.DD5.1.1984.1080p.x264',
    'Dune.BluRay.DTS-HD.MA.5.1.1984.1080p',
    'Dune.True-HD.7.1.1984.1080p',
    'Dune.AC-3.5.1.1984.1080p',
    'Dune.E-AC3.1984.1080p',
    'Dune.EAC-3.1984.1080p',
    'Dune.H.264.1984.1080p',
  ])('must fit past a release word written in two parts, as in %s', (name) => {
    expect(matchesTitle([name], movie('Dune', 2021))).toBe(false)
    expect(matchesTitle([name], movie('Dune', 1984))).toBe(true)
  })

  it('is not checked for a show, or for a movie with no known year', () => {
    const name = 'Dune.Theatrical.Cut.1984.1080p.BluRay.x264'
    expect(matchesTitle([name], movie('Dune'))).toBe(true)
    expect(matchesTitle([name], show('Dune'))).toBe(true)
  })

  it.each([
    [
      'M3GAN',
      2022,
      'M3GAN.2023.1080p.AMZN.WEBRip.1400MB.DD5.1.x264-GalaxyRG.mkv',
    ],
    ['Gandahar', 1987, 'Gandahar.1988.WEB-DL.1080p.mkv'],
    [
      'Seven Pounds',
      2008,
      'Seven Pounds 2009 DVDRip [A Release-Lounge H264 By Micky22]',
    ],
    ['Avatar: The Way of Water', 2022, 'Avatar The Way Of Water 2023.mkv'],
  ])(
    'may be the year after the one TMDB gives %s (%i)',
    (title, year, name) => {
      expect(matchesTitle([name], movie(title, year))).toBe(true)
    },
  )

  it('fits a year later only before a release word or the end of the name', () => {
    expect(
      matchesTitle(
        ['F1.2026.R04.Miami.Grand.Prix.SkyF1HD.1080P'],
        movie('F1', 2025),
      ),
    ).toBe(false)
    // Hellbound: Hellraiser II, from 1988.
    expect(
      matchesTitle(
        ['Hellraiser.1988.Hellbound.1080p.BluRay.x264-PSYCHD.mkv'],
        movie('Hellraiser', 1987),
      ),
    ).toBe(false)
    expect(
      matchesTitle(['M3GAN.2024.1080p.AMZN.WEBRip.x264'], movie('M3GAN', 2022)),
    ).toBe(false)
  })
})

describe('a torrent title that lists several names', () => {
  // Rutracker titles, from streams that name no file.
  const residentEvil2002 = 'Обитель зла / Resident Evil [2002 HDDVDRemux 1080p]'

  it('checks each name by itself', () => {
    expect(matchesTitle([residentEvil2002], movie('Resident Evil', 2002))).toBe(
      true,
    )
    expect(
      matchesTitle(
        ['Resident Evil / (2026) [1080p] [HEVC]'],
        movie('Resident Evil', 2026),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        [
          'S01E01 Pilot.mkv',
          'Частые побочные явления | Обычные побочки / Common Side Effects / Сезон: 1 / Серии: 1-10 из 10 [2025 WEB-DL 1080p] MVO (TVShows RuDub) + VO (М. Яроцкий) + Sub (Rus Eng) + Original',
        ],
        show('Common Side Effects'),
        'S01E01 Pilot.mkv',
      ),
    ).toBe(true)
  })

  it('refuses a movie when any year in the line is not its year', () => {
    expect(matchesTitle([residentEvil2002], movie('Resident Evil', 2026))).toBe(
      false,
    )
    expect(
      matchesTitle(
        [
          'Шрек / Шрек 2 / Шрек Третий / Шрек навсегда / Shrek / Shrek 2 / Shrek the Third / Shrek Forever After [2001 2004 2007 2010 BDRemux 1080p]',
        ],
        movie('Shrek 2', 2004),
      ),
    ).toBe(false)
  })

  it("reads the year after TMDB's at the end of a name as it does in a single name", () => {
    expect(matchesTitle(['M3GAN (2023) / М3ГАН'], movie('M3GAN', 2022))).toBe(
      true,
    )
    expect(
      matchesTitle(['F1 2026 R04 Miami / Формула 1'], movie('F1', 2025)),
    ).toBe(false)
  })

  it('does not count a year the title itself carries', () => {
    expect(
      matchesTitle(
        [
          'Бегущий по лезвию 2049 / Blade Runner 2049 (2017) UHD Blu-ray 2160p | 4K | HDR | Лицензия',
        ],
        movie('Blade Runner 2049', 2017),
      ),
    ).toBe(true)
    expect(
      matchesTitle(
        [
          '1917 / 1917 [2019 Blu-ray disc 1080p] [EUR] Dub + Sub Rus Eng + Original Eng',
        ],
        movie('1917', 2019),
      ),
    ).toBe(true)
  })

  it('never reads the file name as a list of names', () => {
    const path = 'Resident Evil / Apocalypse.mkv'
    expect(matchesTitle([path], movie('Resident Evil'))).toBe(true)
    expect(matchesTitle([path], movie('Resident Evil'), path)).toBe(false)
  })
})
