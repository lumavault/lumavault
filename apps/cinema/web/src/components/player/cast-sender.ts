// The only file that names the type package for Google's Web Sender library. Replacing the
// package with hand-written declarations changes this file alone.
/// <reference types="chromecast-caf-sender" />

import { CAST_SENDER_SCRIPT_URL } from './constants'

// The two globals Google's script defines on the page.
export interface CastSender {
  framework: typeof cast.framework
  chromeCast: typeof chrome.cast
}

export type CastSession = cast.framework.CastSession
export type SessionStateEvent = cast.framework.SessionStateEventData
export type RemotePlayer = cast.framework.RemotePlayer
export type RemotePlayerController = cast.framework.RemotePlayerController
export type CastMediaInfo = chrome.cast.media.MediaInfo
export type CastMediaSession = chrome.cast.media.Media

let loading: Promise<CastSender | null> | undefined

// Loads Google's script once. Resolves null where Chrome has no Cast, and also in a browser
// without the Presentation API, which Google's script itself requires, so nothing loads there.
export function loadCastSender(): Promise<CastSender | null> {
  loading ??= new Promise((resolve) => {
    if (!('presentation' in navigator)) {
      resolve(null)
      return
    }
    // Google's script calls this once it knows whether the browser can cast. It can say yes
    // although its second script, the one that defines cast, did not load.
    window.__onGCastApiAvailable = (available) => {
      resolve(
        available && window.cast?.framework
          ? { framework: cast.framework, chromeCast: chrome.cast }
          : null,
      )
    }
    const script = document.createElement('script')
    script.src = CAST_SENDER_SCRIPT_URL
    script.onerror = () => resolve(null)
    document.head.append(script)
  })
  return loading
}
