import type { ReceiverError } from '#/receiver/messages'
import { toast } from 'sonner'

import { CAST_FAILURE_WINDOW_MS } from './constants'

// One toast for a title the TV cannot play, so a code that arrives after it is added to it.
const CAST_FAILURE_TOAST_ID = 'cast-failure'

// An error code heard about a title, from the TV's player or from Google's library on this page.
interface HeardCode {
  key: string
  code: string
  fromTv: boolean
  at: number
}

// The codes heard lately, oldest first, and the failure last shown. The TV's own code and the
// page's word that a title failed travel apart, and either may come first.
let heard: HeardCode[] = []
let shown: { key: string; deviceName: string; at: number } | null = null

const near = (a: number, b: number) => Math.abs(a - b) <= CAST_FAILURE_WINDOW_MS

// The sentence for a title the TV cannot play, with the error codes that say why.
export function castFailureText(deviceName: string, codes: string[]): string {
  const sentence = `${deviceName} can't play this title`
  if (codes.length === 0) return sentence
  return `${sentence} (${codes.length > 1 ? 'errors' : 'error'} ${codes.join(', ')})`
}

function show(failure: NonNullable<typeof shown>) {
  const about = heard.filter(
    (each) => each.key === failure.key && near(each.at, failure.at),
  )
  // The TV's own codes say more than the page's, which only says that the load failed.
  const fromTv = about.filter((each) => each.fromTv)
  const codes = (fromTv.length > 0 ? fromTv : about).map((each) => each.code)
  toast.error(castFailureText(failure.deviceName, [...new Set(codes)]), {
    id: CAST_FAILURE_TOAST_ID,
  })
}

function hear(key: string, code: string, fromTv: boolean) {
  const at = Date.now()
  heard = [
    ...heard.filter((each) => near(each.at, at)),
    { key, code, fromTv, at },
  ]
  if (shown && shown.key === key && near(shown.at, at)) show(shown)
}

// Drops what was heard and shown about a title, when it is about to be loaded again. An error
// from the new load then never revives the message about the old one.
export function forgetCastFailure(key: string) {
  heard = heard.filter((each) => each.key !== key)
  if (shown?.key === key) shown = null
}

// Notes an error the TV's player reported. One without a code adds nothing to the message.
export function noteTvError(error: ReceiverError) {
  if (error.code !== undefined) hear(error.key, String(error.code), true)
}

// Notes what Google's library on this page rejected a load with, and returns the code in it. Its
// docs give an error code, and its error object carries the same code, so both are read.
export function noteLoadRefused(key: string, error: unknown): string {
  const inside = (error as { code?: unknown } | null)?.code
  const code =
    typeof error === 'string'
      ? error
      : typeof inside === 'string'
        ? inside
        : 'unknown'
  hear(key, code, false)
  return code
}

// Tells the viewer the TV cannot play a title, with the codes heard about it around now.
export function showCastFailure(key: string, deviceName: string) {
  shown = { key, deviceName, at: Date.now() }
  show(shown)
}
