import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  drainArchivedSubtitles,
  labelDuplicateSdhTracks,
  sanitizeSubtitleLanguage,
  uploadPreparedSubtitles,
} from '#/subtitles.js'
import type { AddSubtitleInput, Library } from '#/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n'

describe('sanitizeSubtitleLanguage', () => {
  it('maps ISO 639-2 codes and drops unknown tags to null', () => {
    expect(sanitizeSubtitleLanguage('eng')).toBe('en')
    expect(sanitizeSubtitleLanguage('fre')).toBe('fr')
    expect(sanitizeSubtitleLanguage('pt_br')).toBe('pt-BR')
    expect(sanitizeSubtitleLanguage('und')).toBeNull()
    expect(sanitizeSubtitleLanguage('')).toBeNull()
    expect(sanitizeSubtitleLanguage('zzz')).toBeNull()
    expect(sanitizeSubtitleLanguage('english')).toBeNull()
    expect(sanitizeSubtitleLanguage('en-u-ca-gregory')).toBeNull()
  })
})

describe('uploadPreparedSubtitles and drainArchivedSubtitles', () => {
  let workDir: string
  let subtitleDir: string

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'lv-sub-work-'))
    subtitleDir = await mkdtemp(join(tmpdir(), 'lv-sub-arch-'))
  })

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true })
    await rm(subtitleDir, { recursive: true, force: true })
  })

  function stubLibrary(overrides: {
    hasMediaFile?: (id: string) => Promise<boolean>
    addSubtitle?: (input: AddSubtitleInput) => Promise<string>
  }): Library {
    return {
      async checkSuperAdmin() {
        return 'admin@example.com'
      },
      async addVideo() {
        return 'unused'
      },
      hasMediaFile: overrides.hasMediaFile ?? (async () => true),
      addSubtitle: overrides.addSubtitle ?? (async () => 'sub-id'),
      async listMediaFiles() {
        return []
      },
      async getMediaFileStream() {
        return { url: '', audioTracks: [], hasHlsVideo: false }
      },
      async updateMediaFileAudio() {},
    }
  }

  it('archives only transiently failed tracks, drops permanently invalid tracks, and sanitizes bad languages', async () => {
    const a = join(workDir, '0.vtt')
    const b = join(workDir, '1.vtt')
    const c = join(workDir, '2.vtt')
    await writeFile(a, VTT)
    await writeFile(b, VTT)
    await writeFile(c, VTT)

    const uploaded: AddSubtitleInput[] = []
    const warnings: string[] = []
    const library = stubLibrary({
      async addSubtitle(input) {
        if (input.label === 'Invalid') {
          throw new ConnectError('bad vtt', Code.InvalidArgument)
        }
        if (input.label === 'Transient') {
          throw new ConnectError('gateway down', Code.Unavailable)
        }
        uploaded.push(input)
        return 'ok'
      },
    })

    await uploadPreparedSubtitles(
      library,
      'media-1',
      [
        {
          vttPath: a,
          language: 'zzz',
          label: 'OddTag',
          isDefault: false,
          isForced: false,
        },
        {
          vttPath: b,
          language: 'eng',
          label: 'Invalid',
          isDefault: false,
          isForced: false,
        },
        {
          vttPath: c,
          language: 'fre',
          label: 'Transient',
          isDefault: true,
          isForced: false,
        },
      ],
      { subtitleDir, onWarning: (m) => warnings.push(m) },
    )

    // First track succeeded with unknown language sanitized to null.
    expect(uploaded.map((u) => [u.language, u.label])).toEqual([
      [null, 'OddTag'],
    ])
    expect(warnings.some((w) => w.includes('dropped invalid subtitle'))).toBe(
      true,
    )
    expect(warnings.some((w) => w.includes('deferred subtitle'))).toBe(true)

    // Only the transiently failed track is archived.
    const manifest = JSON.parse(
      await readFile(join(subtitleDir, 'media-1', 'tracks.json'), 'utf8'),
    ) as { tracks: { language: string | null; label: string }[] }
    expect(manifest.tracks.map((t) => [t.language, t.label])).toEqual([
      ['fr', 'Transient'],
    ])
  })

  it('rewrites tracks.json after each track so mid-folder failure never duplicates uploads and backs off', async () => {
    const folder = join(subtitleDir, 'media-2')
    await mkdir(folder)
    await writeFile(join(folder, '0.eng.vtt'), VTT)
    await writeFile(join(folder, '1.spa.vtt'), VTT)
    await writeFile(join(folder, '2.bad.vtt'), VTT)
    await writeFile(
      join(folder, 'tracks.json'),
      JSON.stringify({
        mediaFileId: 'media-2',
        tracks: [
          {
            file: '0.eng.vtt',
            language: 'eng',
            label: 'English',
            isDefault: true,
            isForced: false,
          },
          {
            file: '1.spa.vtt',
            language: 'spa',
            label: 'Spanish',
            isDefault: false,
            isForced: false,
          },
          {
            file: '2.bad.vtt',
            language: 'deu',
            label: 'Bad',
            isDefault: false,
            isForced: false,
          },
        ],
      }),
    )

    const uploaded: string[] = []
    let failSpanish = true
    const retryAt = new Map<string, number>()
    const library = stubLibrary({
      async addSubtitle(input) {
        if (input.label === 'Bad') {
          throw new ConnectError('invalid', Code.InvalidArgument)
        }
        if (input.label === 'Spanish' && failSpanish) {
          throw new ConnectError('temporary', Code.Unavailable)
        }
        uploaded.push(`${input.language}:${input.label}`)
        return 'ok'
      },
    })

    // First sweep: English succeeds, Spanish fails transiently, Bad is dropped permanently.
    await drainArchivedSubtitles(library, subtitleDir, {
      retryAt,
      now: () => 1_000,
      onArchiveFailed: (id) => {
        retryAt.set(id, 5_000)
        return 5_000
      },
    })
    expect(uploaded).toEqual(['en:English'])
    expect(retryAt.get('media-2')).toBe(5_000)
    expect((await readdir(folder)).sort()).toEqual(['1.spa.vtt', 'tracks.json'])

    // While backed off (now < 5_000), nothing is retried.
    failSpanish = false
    await drainArchivedSubtitles(library, subtitleDir, {
      retryAt,
      now: () => 2_000,
      onArchiveFailed: () => 0,
    })
    expect(uploaded).toEqual(['en:English'])

    // Once backoff expires, only Spanish uploads (English is NOT duplicated) and folder is removed.
    const imported: [string, number][] = []
    await drainArchivedSubtitles(library, subtitleDir, {
      retryAt,
      now: () => 6_000,
      onArchiveFailed: () => 0,
      onImported: (id, count) => imported.push([id, count]),
    })
    expect(uploaded).toEqual(['en:English', 'es:Spanish'])
    expect(imported).toEqual([['media-2', 1]])
    expect(await readdir(subtitleDir)).toEqual([])
  })

  it('labels the SDH track when multiple untitled tracks share a language, leaving peer SDH pairs alone', async () => {
    const regularPath = join(workDir, 'regular.vtt')
    const sdhPath = join(workDir, 'sdh.vtt')
    const sdh2Path = join(workDir, 'sdh2.vtt')

    const regularCues = Array.from(
      { length: 15 },
      (_, i) =>
        `00:00:${String(i * 2).padStart(2, '0')}.000 --> 00:00:${String(i * 2 + 1).padStart(2, '0')}.000\nLine ${i}`,
    ).join('\n\n')
    const sdhCues = Array.from(
      { length: 15 },
      (_, i) =>
        `00:00:${String(i * 2).padStart(2, '0')}.000 --> 00:00:${String(i * 2 + 1).padStart(2, '0')}.000\n[Door creaks]\nLine ${i}`,
    ).join('\n\n')

    await writeFile(regularPath, `WEBVTT\n\n${regularCues}\n`)
    await writeFile(sdhPath, `WEBVTT\n\n${sdhCues}\n`)
    await writeFile(sdh2Path, `WEBVTT\n\n${sdhCues}\n`)

    const mixed = [
      {
        vttPath: regularPath,
        language: 'eng',
        label: '',
        isDefault: true,
        isForced: false,
      },
      {
        vttPath: sdhPath,
        language: 'en',
        label: '',
        isDefault: false,
        isForced: false,
      },
    ]
    await labelDuplicateSdhTracks(mixed, (t) => t.vttPath)
    expect(mixed.map((t) => t.label)).toEqual(['', 'CC'])

    // Two tracks that both contain sound descriptions are not falsely split.
    const bothSdh = [
      {
        vttPath: sdhPath,
        language: 'en',
        label: '',
        isDefault: false,
        isForced: false,
      },
      {
        vttPath: sdh2Path,
        language: 'en',
        label: '',
        isDefault: false,
        isForced: false,
      },
    ]
    await labelDuplicateSdhTracks(bothSdh, (t) => t.vttPath)
    expect(bothSdh.map((t) => t.label)).toEqual(['', ''])
  })

  it('removes stale archived folders when ListSubtitleTracks returns NotFound without uploading', async () => {
    const folder = join(subtitleDir, 'deleted-media')
    await mkdir(folder)
    await writeFile(join(folder, '0.en.vtt'), VTT)
    await writeFile(
      join(folder, 'tracks.json'),
      JSON.stringify({
        mediaFileId: 'deleted-media',
        tracks: [
          {
            file: '0.en.vtt',
            language: 'en',
            label: 'English',
            isDefault: false,
            isForced: false,
          },
        ],
      }),
    )

    let uploadCalls = 0
    const library = stubLibrary({
      hasMediaFile: async () => false,
      addSubtitle: async () => {
        uploadCalls += 1
        return 'ok'
      },
    })

    await drainArchivedSubtitles(library, subtitleDir, {
      retryAt: new Map(),
      now: () => 1_000,
      onArchiveFailed: () => 0,
    })
    expect(uploadCalls).toBe(0)
    expect(await readdir(subtitleDir)).toEqual([])
  })
})
