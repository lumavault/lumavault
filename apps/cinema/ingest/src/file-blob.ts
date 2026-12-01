import { closeSync, openSync, readSync, statSync } from 'node:fs'

/**
 * A Blob over a file on disk that reads each slice by byte range when asked. Node's
 * fs.openAsBlob reports sizes modulo 4 GiB, which uploaded large videos cut short. The upload
 * SDK only slices its input, one chunk at a time, so each slice is read into memory on demand.
 */
export class FileRangeBlob extends Blob {
  readonly #path: string
  readonly #size: number
  readonly #type: string

  constructor(path: string, type = '') {
    super([])
    this.#path = path
    this.#size = statSync(path).size
    this.#type = type
  }

  override get size(): number {
    return this.#size
  }

  override get type(): string {
    return this.#type
  }

  override slice(start = 0, end = this.#size, type = ''): Blob {
    const from = clamp(start, this.#size)
    const to = Math.max(from, clamp(end, this.#size))
    const bytes = new Uint8Array(to - from)
    const fd = openSync(this.#path, 'r')
    try {
      let done = 0
      while (done < bytes.length) {
        const read = readSync(fd, bytes, done, bytes.length - done, from + done)
        if (read === 0)
          throw new Error(`${this.#path} shrank while it was being read`)
        done += read
      }
    } finally {
      closeSync(fd)
    }
    return new Blob([bytes], { type })
  }

  // Reading the whole file at once would load it all into memory; uploads only slice.
  override arrayBuffer(): Promise<ArrayBuffer> {
    return Promise.reject(new Error('read a FileRangeBlob through slice()'))
  }

  override bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return Promise.reject(new Error('read a FileRangeBlob through slice()'))
  }

  override text(): Promise<string> {
    return Promise.reject(new Error('read a FileRangeBlob through slice()'))
  }

  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    throw new Error('read a FileRangeBlob through slice()')
  }
}

// Blob.slice semantics: negative positions count back from the end.
function clamp(position: number, size: number): number {
  const p = Math.trunc(position)
  return p < 0 ? Math.max(size + p, 0) : Math.min(p, size)
}
