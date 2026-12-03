interface Entry<V> {
  value: V
  expiresAt: number
}

/** In-memory cache with a fixed lifetime per entry and a cap on entry count. */
export class TtlCache<K, V> {
  readonly #entries = new Map<K, Entry<V>>()

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns the cached entry, or undefined when missing or expired. */
  get(key: K): { value: V } | undefined {
    const entry = this.#entries.get(key)
    if (!entry) {
      return undefined
    }
    if (this.now() >= entry.expiresAt) {
      this.#entries.delete(key)
      return undefined
    }
    return { value: entry.value }
  }

  set(key: K, value: V): void {
    this.#entries.delete(key)
    // Map iteration follows insertion order, so the first key is the oldest entry.
    while (this.#entries.size >= this.maxEntries) {
      const oldest = this.#entries.keys().next()
      if (oldest.done) {
        break
      }
      this.#entries.delete(oldest.value)
    }
    this.#entries.set(key, { value, expiresAt: this.now() + this.ttlMs })
  }
}
