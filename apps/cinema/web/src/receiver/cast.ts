// The only file that names the type package for Google's Web Receiver library. Replacing the
// package with hand-written declarations changes this file alone.
import type { debug, framework } from 'chromecast-caf-receiver'

// The cast global Google's scripts define on the receiver page. The debug part comes from a
// second script, so it is missing when that script did not load.
export interface CastLibrary {
  framework: typeof framework
  debug?: typeof debug
}

export type CastReceiverContext = framework.CastReceiverContext
export type PlayerManager = framework.PlayerManager
export type LoadRequestData = framework.messages.LoadRequestData
export type ReceiverTrack = framework.messages.Track
export type TextTrackStyle = framework.messages.TextTrackStyle
export type CustomMessage = framework.system.Message
export type CastDebugLogger = debug.CastDebugLogger
export type ErrorEvent = framework.events.ErrorEvent

export function castLibrary(): CastLibrary {
  // Not globalThis: the receiver is built for TV browsers older than that name.
  // Through unknown because the sender's type package gives Window a cast of its own shape.
  const library = (window as unknown as { cast?: CastLibrary }).cast
  if (!library) {
    throw new Error("Google's Cast receiver library did not load")
  }
  return library
}
