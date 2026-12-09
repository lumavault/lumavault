import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  createLibrary,
  createLibraryFromConfig,
  type LibraryDeps,
} from '#/library.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let dir: string
let mp4: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lv-ingest-library-'))
  mp4 = join(dir, 'movie.mp4')
  await writeFile(mp4, new Uint8Array(1234))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(dir, { recursive: true, force: true })
})

function fakeDeps(
  overrides: {
    uploadError?: Error
    addSubtitleError?: Error
    listSubtitlesError?: Error
    updateAudioError?: Error
    uploadErrorOnCall?: number
    superAdmin?: boolean
    shortBy?: bigint
    mediaFilePages?: {
      files: {
        id: string
        objectId: string
        filename: string
        sizeBytes: bigint
      }[]
      nextPageToken: string
    }[]
  } = {},
) {
  const calls: string[] = []
  let reserveSeq = 0
  let uploadSeq = 0
  let listPageIndex = 0
  let lastAddMediaFileReq: unknown = null
  let lastUpdateMediaFileAudioReq: unknown = null
  const deps = {
    iam: {
      async getViewer() {
        calls.push('getViewer')
        return {
          user: {
            email: 'admin@example.com',
            isSuperAdmin: overrides.superAdmin ?? true,
          },
        }
      },
      async prepareUpload(req: {
        sizeBytes: bigint
        sharedLibrary: boolean
        manifestHash: string
      }) {
        reserveSeq += 1
        calls.push(
          `prepareUpload ${req.sizeBytes} shared=${req.sharedLibrary} man=${req.manifestHash}`,
        )
        return {
          reservationId: `res-${reserveSeq}`,
          uploadTicket: `ticket-${reserveSeq}`,
        }
      },
      async cancelUpload(req: { reservationId: string }) {
        calls.push(`cancelUpload ${req.reservationId}`)
        return {}
      },
    },
    cinema: {
      async addMediaFile(req: {
        reservationId: string
        objectId: string
        hlsVideoReservationId?: string
        hlsVideoObjectId?: string
        audioTracks?: unknown[]
      }) {
        lastAddMediaFileReq = req
        calls.push(`addMediaFile ${req.reservationId} ${req.objectId}`)
        return { file: { id: 'media-1' } }
      },
      async listMediaFiles(req: { pageToken?: string; pageSize?: number }) {
        calls.push(`listMediaFiles token=${req.pageToken ?? ''}`)
        const page = overrides.mediaFilePages?.[listPageIndex++] ?? {
          files: [],
          nextPageToken: '',
        }
        return page
      },
      async getMediaFileStream(req: { mediaFileId: string }) {
        calls.push(`getMediaFileStream ${req.mediaFileId}`)
        return {
          url: `https://gw.test/stream/${req.mediaFileId}?token=abc`,
          audioTracks: [
            {
              id: 'track-1',
              streamIndex: 1,
              language: 'en',
              label: 'English',
              codec: 'aac',
              channels: 2,
              isDefault: true,
            },
          ],
          hasHlsVideo: true,
        }
      },
      async updateMediaFileAudio(req: {
        mediaFileId: string
        reservationId: string
        objectId: string
        hlsVideoReservationId?: string
        hlsVideoObjectId?: string
        audioTracks?: unknown[]
      }) {
        lastUpdateMediaFileAudioReq = req
        calls.push(
          `updateMediaFileAudio ${req.mediaFileId} ${req.reservationId} ${req.objectId} ${req.hlsVideoReservationId ?? ''} ${req.hlsVideoObjectId ?? ''}`.trimEnd(),
        )
        if (overrides.updateAudioError) throw overrides.updateAudioError
        return { file: { id: req.mediaFileId }, audioTracks: [] }
      },
      async listSubtitleTracks(req: { mediaFileId: string }) {
        calls.push(`listSubtitleTracks ${req.mediaFileId}`)
        if (overrides.listSubtitlesError) throw overrides.listSubtitlesError
        return { tracks: [] }
      },
      async addSubtitleTrack(req: {
        mediaFileId: string
        reservationId: string
        objectId: string
        language: string
        label: string
        isDefault: boolean
        isForced: boolean
      }) {
        calls.push(
          `addSubtitleTrack ${req.mediaFileId} ${req.reservationId} ${req.objectId} lang=${req.language} label=${req.label} default=${req.isDefault} forced=${req.isForced}`,
        )
        if (overrides.addSubtitleError) throw overrides.addSubtitleError
        return { track: { id: 'sub-1' } }
      },
    },
    storage: {
      async prepareUpload(
        blob: Blob,
        options: {
          onProgress?: (p: { phase: string; percentage: number }) => void
        } = {},
      ) {
        options.onProgress?.({ phase: 'hashing', percentage: 100 })
        return { input: blob, manifestHash: `man-${blob.size}` }
      },
      async upload(
        { input: blob }: { input: Blob },
        options: {
          ticket?: string
          filename?: string
          mimeType?: string
          onProgress?: (p: { phase: string; percentage: number }) => void
        },
      ) {
        uploadSeq += 1
        calls.push(
          `upload ${blob.size} ${options.ticket} ${options.filename} mime=${options.mimeType}`,
        )
        options.onProgress?.({ phase: 'uploading', percentage: 50 })
        if (
          overrides.uploadError &&
          (overrides.uploadErrorOnCall === undefined ||
            overrides.uploadErrorOnCall === uploadSeq)
        ) {
          throw overrides.uploadError
        }
        return {
          id: `obj-${uploadSeq}`,
          sizeBytes: BigInt(blob.size) - (overrides.shortBy ?? 0n),
        }
      },
    },
  }
  return {
    calls,
    getLastAddMediaFileReq: () => lastAddMediaFileReq,
    getLastUpdateMediaFileAudioReq: () => lastUpdateMediaFileAudioReq,
    deps: deps as unknown as LibraryDeps,
  }
}

describe('createLibrary', () => {
  it('reserves, uploads with the ticket, and adds the file to the shared library', async () => {
    const { calls, deps } = fakeDeps()
    expect(await createLibrary(deps).addVideo(mp4, 'Movie.mp4')).toBe('media-1')
    expect(calls).toEqual([
      'prepareUpload 1234 shared=true man=man-1234',
      'upload 1234 ticket-1 Movie.mp4 mime=video/mp4',
      'addMediaFile res-1 obj-1',
    ])
  })

  it('reports hashing, uploading, and finishing progress', async () => {
    const { deps } = fakeDeps()
    const seen: string[] = []
    await createLibrary(deps).addVideo(mp4, 'Movie.mp4', {
      onProgress: (step, percent) => seen.push(`${step} ${percent}`),
    })
    expect(seen).toEqual(['hashing 100', 'uploading 50', 'finishing null'])
  })

  it('cancels the reservation when the upload fails', async () => {
    const { calls, deps } = fakeDeps({ uploadError: new Error('gateway down') })
    await expect(
      createLibrary(deps).addVideo(mp4, 'Movie.mp4'),
    ).rejects.toThrow('gateway down')
    expect(calls.at(-1)).toBe('cancelUpload res-1')
  })

  it('refuses to add a video whose stored size differs from the file', async () => {
    const { calls, deps } = fakeDeps({ shortBy: 2n ** 32n })
    await expect(
      createLibrary(deps).addVideo(mp4, 'Movie.mp4'),
    ).rejects.toThrow('keeping the source to retry')
    expect(calls.some((c) => c.startsWith('addMediaFile'))).toBe(false)
    expect(calls.at(-1)).toBe('cancelUpload res-1')
  })

  it('accepts only a Super-Admin API key', async () => {
    expect(await createLibrary(fakeDeps().deps).checkSuperAdmin()).toBe(
      'admin@example.com',
    )
    await expect(
      createLibrary(fakeDeps({ superAdmin: false }).deps).checkSuperAdmin(),
    ).rejects.toThrow('not a Super-Admin')
  })

  it('signs API calls with the API key in x-api-key', async () => {
    const seen: Headers[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers))
      return Response.json({
        user: { email: 'admin@example.com', isSuperAdmin: true },
      })
    })
    const library = createLibraryFromConfig({
      apiUrl: 'http://api.test',
      gatewayUrl: 'http://gateway.test',
      apiKey: 'lvk_abc_secret',
    })

    expect(await library.checkSuperAdmin()).toBe('admin@example.com')
    expect(seen).toHaveLength(1)
    expect(seen[0]?.get('x-api-key')).toBe('lvk_abc_secret')
    expect(seen[0]?.has('authorization')).toBe(false)
  })

  it('uploads a WebVTT subtitle with explicit text/vtt MIME type and cancels on failure', async () => {
    const vtt = join(dir, '0.en.vtt')
    await writeFile(vtt, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n')
    const { calls, deps } = fakeDeps()

    expect(
      await createLibrary(deps).addSubtitle({
        mediaFileId: 'media-1',
        vttPath: vtt,
        filename: '0.en.vtt',
        language: 'en',
        label: 'English',
        isDefault: true,
        isForced: false,
      }),
    ).toBe('sub-1')
    expect(calls).toEqual([
      'prepareUpload 41 shared=true man=man-41',
      'upload 41 ticket-1 0.en.vtt mime=text/vtt',
      'addSubtitleTrack media-1 res-1 obj-1 lang=en label=English default=true forced=false',
    ])

    const emptyVtt = join(dir, 'empty.vtt')
    await writeFile(emptyVtt, '')
    await expect(
      createLibrary(deps).addSubtitle({
        mediaFileId: 'media-1',
        vttPath: emptyVtt,
        filename: 'empty.vtt',
        language: null,
        label: '',
        isDefault: false,
        isForced: false,
      }),
    ).rejects.toMatchObject({ code: Code.InvalidArgument })

    const failing = fakeDeps({
      addSubtitleError: new ConnectError('bad vtt', Code.InvalidArgument),
    })
    await expect(
      createLibrary(failing.deps).addSubtitle({
        mediaFileId: 'media-1',
        vttPath: vtt,
        filename: '0.en.vtt',
        language: 'en',
        label: '',
        isDefault: false,
        isForced: false,
      }),
    ).rejects.toThrow('bad vtt')
    expect(failing.calls.at(-1)).toBe('cancelUpload res-1')
  })

  it('distinguishes NotFound from transient errors in hasMediaFile', async () => {
    expect(await createLibrary(fakeDeps().deps).hasMediaFile('media-1')).toBe(
      true,
    )
    expect(
      await createLibrary(
        fakeDeps({
          listSubtitlesError: new ConnectError('missing', Code.NotFound),
        }).deps,
      ).hasMediaFile('media-1'),
    ).toBe(false)
    await expect(
      createLibrary(
        fakeDeps({
          listSubtitlesError: new ConnectError('down', Code.Unavailable),
        }).deps,
      ).hasMediaFile('media-1'),
    ).rejects.toThrow('down')
  })

  it('uploads demuxed HLS video and fMP4 audio renditions and passes them to AddMediaFile', async () => {
    const hlsVideo = join(dir, 'movie.video.mp4')
    const audio1 = join(dir, 'movie.audio.1.mp4')
    const audio2 = join(dir, 'movie.audio.2.mp4')
    await writeFile(hlsVideo, new Uint8Array(900))
    await writeFile(audio1, new Uint8Array(256))
    await writeFile(audio2, new Uint8Array(512))

    const { calls, getLastAddMediaFileReq, deps } = fakeDeps()
    const id = await createLibrary(deps).addVideo(mp4, 'Movie.mp4', {
      hlsVideoPath: hlsVideo,
      hlsVideoFilename: 'Movie.video.mp4',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          renditionPath: audio1,
          renditionFilename: 'Movie.audio.1.mp4',
        },
        {
          streamIndex: 2,
          language: 'es',
          label: 'Spanish',
          codec: 'aac',
          channels: 6,
          isDefault: false,
          renditionPath: audio2,
          renditionFilename: 'Movie.audio.2.mp4',
        },
      ],
    })

    expect(id).toBe('media-1')
    expect(calls).toEqual([
      'prepareUpload 1234 shared=true man=man-1234',
      'upload 1234 ticket-1 Movie.mp4 mime=video/mp4',
      'prepareUpload 900 shared=true man=man-900',
      'upload 900 ticket-2 Movie.video.mp4 mime=video/mp4',
      'prepareUpload 256 shared=true man=man-256',
      'upload 256 ticket-3 Movie.audio.1.mp4 mime=video/mp4',
      'prepareUpload 512 shared=true man=man-512',
      'upload 512 ticket-4 Movie.audio.2.mp4 mime=video/mp4',
      'addMediaFile res-1 obj-1',
    ])
    expect(getLastAddMediaFileReq()).toEqual({
      reservationId: 'res-1',
      objectId: 'obj-1',
      hlsVideoReservationId: 'res-2',
      hlsVideoObjectId: 'obj-2',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: 'obj-3',
          reservationId: 'res-3',
        },
        {
          streamIndex: 2,
          language: 'es',
          label: 'Spanish',
          codec: 'aac',
          channels: 6,
          isDefault: false,
          objectId: 'obj-4',
          reservationId: 'res-4',
        },
      ],
    })
  })

  it('cancels all reservations when an HLS video or audio rendition upload fails', async () => {
    const hlsVideo = join(dir, 'movie.video.mp4')
    const audio1 = join(dir, 'movie.audio.1.mp4')
    await writeFile(hlsVideo, new Uint8Array(900))
    await writeFile(audio1, new Uint8Array(256))

    const { calls, deps } = fakeDeps({
      uploadError: new Error('audio upload failed'),
      uploadErrorOnCall: 3,
    })

    await expect(
      createLibrary(deps).addVideo(mp4, 'Movie.mp4', {
        hlsVideoPath: hlsVideo,
        hlsVideoFilename: 'Movie.video.mp4',
        audioTracks: [
          {
            streamIndex: 1,
            language: 'en',
            label: 'English',
            codec: 'aac',
            channels: 2,
            isDefault: true,
            renditionPath: audio1,
            renditionFilename: 'Movie.audio.1.mp4',
          },
        ],
      }),
    ).rejects.toThrow('audio upload failed')

    expect(calls).toContain('cancelUpload res-1')
    expect(calls).toContain('cancelUpload res-2')
    expect(calls).toContain('cancelUpload res-3')
  })

  it('paginates ListMediaFiles until nextPageToken is empty', async () => {
    const { calls, deps } = fakeDeps({
      mediaFilePages: [
        {
          files: [
            {
              id: 'm1',
              objectId: 'o1',
              filename: 'One.mp4',
              sizeBytes: 100n,
            },
          ],
          nextPageToken: 'page-2',
        },
        {
          files: [
            {
              id: 'm2',
              objectId: 'o2',
              filename: 'Two.mp4',
              sizeBytes: 200n,
            },
          ],
          nextPageToken: '',
        },
      ],
    })

    const files = await createLibrary(deps).listMediaFiles()
    expect(files).toEqual([
      { id: 'm1', objectId: 'o1', filename: 'One.mp4', sizeBytes: 100n },
      { id: 'm2', objectId: 'o2', filename: 'Two.mp4', sizeBytes: 200n },
    ])
    expect(calls).toEqual([
      'listMediaFiles token=',
      'listMediaFiles token=page-2',
    ])
  })

  it('returns stream URL, recorded audio tracks, and hasHlsVideo from getMediaFileStream', async () => {
    const { calls, deps } = fakeDeps()
    const stream = await createLibrary(deps).getMediaFileStream('media-9')
    expect(stream.url).toBe('https://gw.test/stream/media-9?token=abc')
    expect(stream.audioTracks).toHaveLength(1)
    expect(stream.hasHlsVideo).toBe(true)
    expect(calls).toEqual(['getMediaFileStream media-9'])
  })

  it('updates audio metadata without uploading when video paths and renditions are omitted', async () => {
    const { calls, getLastUpdateMediaFileAudioReq, deps } = fakeDeps()
    await createLibrary(deps).updateMediaFileAudio({
      mediaFileId: 'media-1',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
        },
      ],
    })

    expect(calls).toEqual(['updateMediaFileAudio media-1'])
    expect(getLastUpdateMediaFileAudioReq()).toEqual({
      mediaFileId: 'media-1',
      reservationId: '',
      objectId: '',
      hlsVideoReservationId: '',
      hlsVideoObjectId: '',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'en',
          label: 'English',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: '',
          reservationId: '',
        },
      ],
    })
  })

  it('uploads demuxed HLS video and audio renditions for updateMediaFileAudio and cancels all reservations on failure', async () => {
    const hlsVideo = join(dir, 'movie.video.mp4')
    const audio1 = join(dir, 'movie.audio.1.mp4')
    await writeFile(hlsVideo, new Uint8Array(800))
    await writeFile(audio1, new Uint8Array(256))

    const ok = fakeDeps()
    await createLibrary(ok.deps).updateMediaFileAudio({
      mediaFileId: 'media-1',
      hlsVideoPath: hlsVideo,
      hlsVideoFilename: 'Movie.video.mp4',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'tr',
          label: 'Turkish',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          renditionPath: audio1,
          renditionFilename: 'Movie.audio.1.mp4',
        },
      ],
    })

    expect(ok.calls).toEqual([
      'prepareUpload 800 shared=true man=man-800',
      'upload 800 ticket-1 Movie.video.mp4 mime=video/mp4',
      'prepareUpload 256 shared=true man=man-256',
      'upload 256 ticket-2 Movie.audio.1.mp4 mime=video/mp4',
      'updateMediaFileAudio media-1   res-1 obj-1',
    ])
    expect(ok.getLastUpdateMediaFileAudioReq()).toEqual({
      mediaFileId: 'media-1',
      reservationId: '',
      objectId: '',
      hlsVideoReservationId: 'res-1',
      hlsVideoObjectId: 'obj-1',
      audioTracks: [
        {
          streamIndex: 1,
          language: 'tr',
          label: 'Turkish',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: 'obj-2',
          reservationId: 'res-2',
        },
      ],
    })

    const failing = fakeDeps({
      updateAudioError: new Error('rpc failed'),
    })
    await expect(
      createLibrary(failing.deps).updateMediaFileAudio({
        mediaFileId: 'media-1',
        hlsVideoPath: hlsVideo,
        hlsVideoFilename: 'Movie.video.mp4',
        audioTracks: [
          {
            streamIndex: 1,
            language: 'tr',
            label: 'Turkish',
            codec: 'aac',
            channels: 2,
            isDefault: true,
            renditionPath: audio1,
            renditionFilename: 'Movie.audio.1.mp4',
          },
        ],
      }),
    ).rejects.toThrow('rpc failed')

    expect(failing.calls).toContain('cancelUpload res-1')
    expect(failing.calls).toContain('cancelUpload res-2')
  })
})
