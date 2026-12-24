import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  AddonError,
  createAddonClient,
  type AddonClientOptions,
  type AddonErrorReason,
  type AddonResolver,
} from '#/lib/addons/index.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

type FakeHandler = (path: string, res: ServerResponse) => void

const MANIFEST = {
  id: 'org.example.fake',
  name: 'Fake Add-on',
  version: '1.2.3',
  description: 'Streams for tests',
  types: ['movie', 'series'],
  resources: ['stream'],
  idPrefixes: ['tt'],
}

let server: Server
let port: number
let origin: string
let paths: string[] = []
let handler: FakeHandler

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location })
  res.end()
}

// Fake DNS so tests can point made-up hostnames at any address.
const fakeDns: Record<string, string> = {
  'addon.lan': '127.0.0.1',
  'rebind.example': '10.0.0.5',
}
const resolve: AddonResolver = async (hostname) => {
  const address = fakeDns[hostname]
  if (!address) {
    throw Object.assign(new Error(`ENOTFOUND ${hostname}`), {
      code: 'ENOTFOUND',
    })
  }
  return [{ address, family: 4 }]
}

function client(options: AddonClientOptions = {}) {
  return createAddonClient({
    allowList: ['127.0.0.1'],
    resolve,
    maxRetries: 0,
    ...options,
  })
}

async function expectAddonError(
  promise: Promise<unknown>,
  reason: AddonErrorReason,
): Promise<AddonError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(AddonError)
    expect((err as AddonError).reason).toBe(reason)
    return err as AddonError
  }
  expect.unreachable(`expected AddonError(${reason})`)
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    paths.push(path)
    handler(path, res)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  port = (server.address() as AddressInfo).port
  origin = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((done, fail) =>
    server.close((err) => (err ? fail(err) : done())),
  )
})

beforeEach(() => {
  paths = []
  server.closeAllConnections()
  handler = (path, res) => {
    if (path === '/cfg/manifest.json') {
      sendJson(res, 200, MANIFEST)
    } else {
      sendJson(res, 404, { err: 'not found' })
    }
  }
})

describe('getManifest', () => {
  it('loads a manifest that serves streams', async () => {
    expect(await client().getManifest(`${origin}/cfg/manifest.json`)).toEqual({
      id: 'org.example.fake',
      name: 'Fake Add-on',
      version: '1.2.3',
      description: 'Streams for tests',
      streamKinds: ['movie', 'series'],
    })
  })

  it('rejects a manifest without a stream resource', async () => {
    handler = (_path, res) =>
      sendJson(res, 200, { ...MANIFEST, resources: ['catalog', 'meta'] })
    await expectAddonError(
      client().getManifest(`${origin}/cfg/manifest.json`),
      'invalid',
    )
  })

  it('rejects links that are not manifest links', async () => {
    await expectAddonError(client().getManifest(`${origin}/cfg`), 'invalid')
    await expectAddonError(
      client().getManifest('ftp://x/manifest.json'),
      'invalid',
    )
    expect(paths).toHaveLength(0)
  })

  it('reports a missing manifest as unavailable', async () => {
    const err = await expectAddonError(
      client().getManifest(`${origin}/missing/manifest.json`),
      'unavailable',
    )
    expect(err.status).toBe(404)
  })

  it('reaches an allow-listed hostname at the address that was checked', async () => {
    const manifest = await client({ allowList: ['addon.lan'] }).getManifest(
      `http://addon.lan:${port}/cfg/manifest.json`,
    )
    expect(manifest.id).toBe('org.example.fake')
  })
})

describe('getStreams', () => {
  it('parses movie streams into candidates', async () => {
    handler = (path, res) => {
      expect(path).toBe('/cfg/stream/movie/tt0133093.json')
      sendJson(res, 200, {
        streams: [
          {
            name: 'Fake\n4k HDR',
            title: 'The.Matrix.1999.2160p.UHD.BluRay.x265.DV\n👤 42 💾 18.5 GB',
            infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
            fileIdx: 0,
            sources: ['tracker:udp://tracker.example:1337', 'dht:abc'],
          },
          {
            name: 'Fake Direct',
            title: 'The Matrix 1080p WEB',
            url: 'https://cdn.example/matrix.mp4',
            behaviorHints: { filename: 'matrix.mp4', videoSize: 2_000_000_000 },
          },
          { name: 'Plain http', url: 'http://cdn.example/matrix.mp4' },
          { name: 'YouTube', ytId: 'abc' },
          { name: 'Bad hash', infoHash: 'nope' },
        ],
      })
    }

    const candidates = await client().getStreams(
      `${origin}/cfg/manifest.json`,
      {
        kind: 'movie',
        imdbId: 'tt0133093',
        title: 'The Matrix',
        year: 1999,
      },
    )
    expect(candidates).toEqual([
      {
        source: {
          kind: 'torrent',
          infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
          fileIndex: 0,
          trackers: ['udp://tracker.example:1337'],
        },
        label:
          'Fake\n4k HDR\nThe.Matrix.1999.2160p.UHD.BluRay.x265.DV\n👤 42 💾 18.5 GB',
        filename: null,
        resolution: '2160p',
        releaseType: 'bluray',
        upscaled: false,
        is3d: false,
        languages: [],
        multiAudio: false,
        titleMatch: true,
        videoCodec: 'hevc',
        audioCodec: null,
        container: null,
        hdr: 'dolby_vision',
        sizeBytes: Math.round(18.5 * 1024 ** 3),
        sizeScope: 'file',
        seeders: 42,
        packScope: null,
        releaseGroup: null,
        bingeGroup: null,
      },
      {
        source: { kind: 'url', url: 'https://cdn.example/matrix.mp4' },
        label: 'Fake Direct\nThe Matrix 1080p WEB',
        filename: 'matrix.mp4',
        resolution: '1080p',
        releaseType: 'web',
        upscaled: false,
        is3d: false,
        languages: [],
        multiAudio: false,
        titleMatch: true,
        videoCodec: null,
        audioCodec: null,
        container: 'mp4',
        hdr: null,
        sizeBytes: 2_000_000_000,
        sizeScope: 'file',
        seeders: null,
        packScope: null,
        releaseGroup: null,
        bingeGroup: null,
      },
    ])
  })

  it('asks for an episode by imdbId:season:episode', async () => {
    handler = (path, res) => {
      expect(path).toBe('/cfg/stream/series/tt0903747:1:2.json')
      sendJson(res, 200, {
        streams: [
          {
            name: 'Fake 720p',
            description: 'Breaking.Bad.S01E02.720p.HDTV.x264 seeders: 7 350 MB',
            infoHash: '0123456789abcdef0123456789abcdef01234567',
          },
        ],
      })
    }

    const candidates = await client().getStreams(
      `${origin}/cfg/manifest.json`,
      {
        kind: 'series',
        imdbId: 'tt0903747',
        title: 'Breaking Bad',
        season: 1,
        episode: 2,
      },
    )
    expect(candidates).toEqual([
      {
        source: {
          kind: 'torrent',
          infoHash: '0123456789abcdef0123456789abcdef01234567',
          fileIndex: null,
          trackers: [],
        },
        label:
          'Fake 720p\nBreaking.Bad.S01E02.720p.HDTV.x264 seeders: 7 350 MB',
        filename: null,
        resolution: '720p',
        releaseType: 'hdtv',
        upscaled: false,
        is3d: false,
        languages: [],
        multiAudio: false,
        titleMatch: true,
        videoCodec: 'h264',
        audioCodec: null,
        container: null,
        hdr: null,
        sizeBytes: 350 * 1024 ** 2,
        sizeScope: 'file',
        seeders: 7,
        packScope: 'episode',
        releaseGroup: null,
        bingeGroup: null,
      },
    ])
  })

  it('tells the title check whether a movie or a show is wanted', async () => {
    handler = (_path, res) => {
      sendJson(res, 200, {
        streams: [
          {
            name: 'Fake 1080p',
            description:
              'Fargo.4x09.Este.Oeste.WEB-DL.AMZN.1080p.h264-DD5.1.mkv',
            infoHash: '0123456789abcdef0123456789abcdef01234567',
          },
        ],
      })
    }
    const manifestUrl = `${origin}/cfg/manifest.json`

    const forShow = await client().getStreams(manifestUrl, {
      kind: 'series',
      imdbId: 'tt2802850',
      title: 'Fargo',
      season: 4,
      episode: 9,
    })
    const forMovie = await client().getStreams(manifestUrl, {
      kind: 'movie',
      imdbId: 'tt0116282',
      title: 'Fargo',
      year: 1996,
    })

    expect(forShow).toMatchObject([{ titleMatch: true }])
    expect(forMovie).toMatchObject([{ titleMatch: false }])
  })

  it('never reads a cam copy as HD and flags another film from a pack', async () => {
    handler = (_path, res) => {
      sendJson(res, 200, {
        streams: [
          {
            name: 'Torrentio\nCAM',
            title:
              'Gladiator.II.2024.1080p.HDCAM.x264-SUNSCREEN\n👤 310 💾 2.4 GB ⚙️ 1337x\n🇬🇧',
            infoHash: '1111111111111111111111111111111111111111',
          },
          {
            name: 'Torrentio\n1080p',
            title:
              'Gladiator Collection 2000-2024 1080p BluRay\nGladiator.2000.EXTENDED.1080p.BluRay.x264.mkv\n👤 25 💾 3.2 GB',
            infoHash: '2222222222222222222222222222222222222222',
            fileIdx: 0,
            behaviorHints: {
              filename: 'Gladiator.2000.EXTENDED.1080p.BluRay.x264.mkv',
            },
          },
        ],
      })
    }

    const candidates = await client().getStreams(
      `${origin}/cfg/manifest.json`,
      {
        kind: 'movie',
        imdbId: 'tt9218128',
        title: 'Gladiator II',
        year: 2024,
      },
    )
    expect(candidates).toMatchObject([
      {
        resolution: null,
        releaseType: 'cam',
        languages: ['en'],
        titleMatch: true,
      },
      { resolution: '1080p', releaseType: 'bluray', titleMatch: false },
    ])
  })

  it('refuses a bad IMDb ID or episode without calling the add-on', async () => {
    const url = `${origin}/cfg/manifest.json`
    await expectAddonError(
      client().getStreams(url, {
        kind: 'movie',
        imdbId: '../tt1',
        title: 'X',
        year: null,
      }),
      'invalid',
    )
    await expectAddonError(
      client().getStreams(url, {
        kind: 'series',
        imdbId: 'tt1',
        title: 'X',
        season: 1,
        episode: 0,
      }),
      'invalid',
    )
    expect(paths).toHaveLength(0)
  })
})

describe('getSeriesEpisodes', () => {
  it('reads Cinemeta episodes with UTC air dates and caches them', async () => {
    handler = (path, res) => {
      if (path === '/cinemeta/meta/series/tt12343534.json') {
        sendJson(res, 200, {
          meta: {
            videos: [
              { season: 2, episode: 14, released: '2023-10-25T15:00:00.000Z' },
              { season: 0, episode: 1, released: null },
              { season: 1, episode: 0, released: '2020-10-02' },
              { name: 'No numbers' },
            ],
          },
        })
      } else {
        sendJson(res, 404, {})
      }
    }
    const addons = client({ cinemetaUrl: `${origin}/cinemeta/` })
    const expected = [
      { season: 2, episode: 14, released: '2023-10-25' },
      { season: 0, episode: 1, released: null },
    ]
    expect(await addons.getSeriesEpisodes('tt12343534')).toEqual(expected)
    expect(await addons.getSeriesEpisodes('tt12343534')).toEqual(expected)
    expect(paths).toEqual(['/cinemeta/meta/series/tt12343534.json'])
  })

  it('allows a catalog entry larger than the stream size cap', async () => {
    const videos = Array.from({ length: 50 }, (_, i) => ({
      season: 1,
      episode: i + 1,
      released: null,
    }))
    handler = (_path, res) => sendJson(res, 200, { meta: { videos } })
    const addons = client({
      cinemetaUrl: `${origin}/cinemeta`,
      maxResponseBytes: 16,
    })
    expect(await addons.getSeriesEpisodes('tt0388629')).toHaveLength(50)
  })

  it('refuses a bad IMDb ID without calling Cinemeta', async () => {
    await expectAddonError(
      client({ cinemetaUrl: origin }).getSeriesEpisodes('../tt1'),
      'invalid',
    )
    expect(paths).toEqual([])
  })
})

describe('limits', () => {
  it('times out a slow add-on cleanly', async () => {
    handler = () => {
      // Never answers.
    }
    const started = Date.now()
    await expectAddonError(
      client({ timeoutMs: 100 }).getManifest(`${origin}/cfg/manifest.json`),
      'timeout',
    )
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('times out an add-on that stalls mid-body', async () => {
    handler = (_path, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"id":')
    }
    await expectAddonError(
      client({ timeoutMs: 100 }).getManifest(`${origin}/cfg/manifest.json`),
      'timeout',
    )
  })

  it('refuses a response over the size cap', async () => {
    await expectAddonError(
      client({ maxResponseBytes: 16 }).getManifest(
        `${origin}/cfg/manifest.json`,
      ),
      'too_large',
    )
  })

  it('refuses a streamed response that grows past the size cap', async () => {
    handler = (_path, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('x'.repeat(64))
      res.end('y'.repeat(64))
    }
    await expectAddonError(
      client({ maxResponseBytes: 100 }).getManifest(
        `${origin}/cfg/manifest.json`,
      ),
      'too_large',
    )
  })

  it('stops after too many redirects', async () => {
    handler = (_path, res) => redirect(res, '/cfg/manifest.json')
    await expectAddonError(
      client({ maxRedirects: 2 }).getManifest(`${origin}/cfg/manifest.json`),
      'unavailable',
    )
    expect(paths).toHaveLength(3)
  })
})

describe('private addresses', () => {
  it('refuses loopback without an allow-list entry', async () => {
    await expectAddonError(
      client({ allowList: [] }).getManifest(`${origin}/cfg/manifest.json`),
      'blocked',
    )
    expect(paths).toHaveLength(0)
  })

  it('refuses a hostname that resolves to a private address', async () => {
    await expectAddonError(
      client().getManifest(`http://rebind.example:${port}/cfg/manifest.json`),
      'blocked',
    )
  })

  it('refuses a redirect to the cloud metadata address', async () => {
    handler = (_path, res) =>
      redirect(res, 'http://169.254.169.254/latest/meta-data/manifest.json')
    await expectAddonError(
      client().getManifest(`${origin}/cfg/manifest.json`),
      'blocked',
    )
    expect(paths).toEqual(['/cfg/manifest.json'])
  })

  it('refuses a redirect to a hostname that resolves privately', async () => {
    handler = (_path, res) =>
      redirect(res, `http://rebind.example:${port}/cfg/manifest.json`)
    await expectAddonError(
      client().getManifest(`${origin}/cfg/manifest.json`),
      'blocked',
    )
    expect(paths).toEqual(['/cfg/manifest.json'])
  })

  it('refuses a redirect to an IPv6 loopback literal', async () => {
    handler = (_path, res) =>
      redirect(res, `http://[::1]:${port}/manifest.json`)
    await expectAddonError(
      client().getManifest(`${origin}/cfg/manifest.json`),
      'blocked',
    )
  })

  it('follows a redirect that stays on an allowed address', async () => {
    handler = (path, res) => {
      if (path === '/old/manifest.json') {
        redirect(res, '/cfg/manifest.json')
      } else {
        sendJson(res, 200, MANIFEST)
      }
    }
    const manifest = await client().getManifest(`${origin}/old/manifest.json`)
    expect(manifest.name).toBe('Fake Add-on')
    expect(paths).toEqual(['/old/manifest.json', '/cfg/manifest.json'])
  })
})
