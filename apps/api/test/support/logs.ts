// Reads the API's JSON log lines in tests instead of printing them.
import { logDestination } from '#/lib/logger.js'
import { vi } from 'vitest'

export interface LogLine {
  level: string
  msg: string
  [field: string]: unknown
}

export interface LogCapture {
  /** Every line written since capture began, oldest first, optionally only one level. */
  lines(level?: string): LogLine[]
  /** The lines as written, before parsing. */
  raw(): string[]
  restore(): void
}

/** Captures log lines until restore, or until vi.restoreAllMocks runs. */
export function captureLogs(): LogCapture {
  const write = vi.spyOn(logDestination, 'write').mockImplementation(() => true)
  return {
    lines(level) {
      const all = this.raw().map((line) => JSON.parse(line) as LogLine)
      return level ? all.filter((l) => l.level === level) : all
    },
    raw() {
      return write.mock.calls.map(([line]) => String(line))
    },
    restore() {
      write.mockRestore()
    },
  }
}
