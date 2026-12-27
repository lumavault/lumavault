import type { ReceiverError } from '#/receiver/messages'
import { toast } from 'sonner'

import {
  CAST_FAILURE_LATE_MS,
  CAST_FAILURE_TOAST_ID,
  CAST_FAILURE_WINDOW_MS,
  CAST_LOAD_INTERRUPTED_CODE,
  CAST_RECOVERABLE_SEVERITY,
} from './constants'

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
let shown: {
  key: string
  deviceName: string
  at: number
  // The message as last drawn, so a code that changes nothing does not bring back a toast the
  // viewer closed.
  text?: string
} | null = null

// Whether a code heard at one time belongs with a failure shown at another.
const near = (heardAt: number, shownAt: number) =>
  heardAt - shownAt <= CAST_FAILURE_LATE_MS &&
  shownAt - heardAt <= CAST_FAILURE_WINDOW_MS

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
  const text = castFailureText(failure.deviceName, [...new Set(codes)])
  if (text === failure.text) return
  failure.text = text
  toast.error(text, { id: CAST_FAILURE_TOAST_ID })
}

// Notes a code. One that comes just after the failure it explains is added to the message.
function hear(key: string, code: string, fromTv: boolean) {
  const at = Date.now()
  // Kept for as long as a message drawn again may still list it.
  const keep = CAST_FAILURE_WINDOW_MS + CAST_FAILURE_LATE_MS
  heard = [
    ...heard.filter((each) => at - each.at <= keep),
    { key, code, fromTv, at },
  ]
  if (shown && shown.key === key && near(at, shown.at)) show(shown)
}

// Drops what was heard and shown about a title, when it is about to be loaded again. An error
// from the new load then never revives the message about the old one.
export function forgetCastFailure(key: string) {
  heard = heard.filter((each) => each.key !== key)
  if (shown?.key === key) shown = null
}

// Notes an error the TV's player reported. One without a code adds nothing to the message, and
// neither does the code for a load that made way for another.
export function noteTvError(error: ReceiverError) {
  if (error.code === undefined || error.code === CAST_LOAD_INTERRUPTED_CODE) {
    return
  }
  // An error the player recovers from, heard just after a failure, explains no failure: it is
  // likely from a new load of the title by another page.
  const afterFailure = shown?.key === error.key && near(Date.now(), shown.at)
  if (error.severity === CAST_RECOVERABLE_SEVERITY && afterFailure) return
  hear(error.key, String(error.code), true)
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
