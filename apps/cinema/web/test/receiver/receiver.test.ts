import { CAPTION_STYLE } from '#/receiver/constants'
import { CAST_MESSAGE_NAMESPACE } from '#/receiver/messages'
import { startReceiver } from '#/receiver/receiver'
import { fakeCast, type FakeTv } from '#test/support/fake-cast-receiver'
import { describe, expect, it } from 'vitest'

function startedReceiver(tv: FakeTv = {}) {
  const cast = fakeCast(tv)
  startReceiver(cast.library)
  return cast
}

describe('startReceiver', () => {
  it('starts with the newer HLS player and the message channel', () => {
    const { context } = startedReceiver()

    expect(context.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        useShakaForHls: true,
        customNamespaces: { [CAST_MESSAGE_NAMESPACE]: 'JSON' },
      }),
    )
  })

  it('marks a load as HLS with fMP4 pieces and keeps its start position', () => {
    const cast = startedReceiver()
    const metadata = { title: 'Arrival', subtitle: 'S1 E2' }

    const request = cast.load({
      currentTime: 754,
      media: {
        contentId: 'https://api.example.com/master.m3u8',
        contentType: 'application/vnd.apple.mpegurl',
        metadata,
      },
    })

    expect(request).toEqual({
      currentTime: 754,
      media: {
        contentId: 'https://api.example.com/master.m3u8',
        contentType: 'application/x-mpegurl',
        hlsSegmentFormat: 'fmp4',
        hlsVideoSegmentFormat: 'fmp4',
        metadata,
        textTrackStyle: CAPTION_STYLE,
      },
    })
  })

  it('gives subtitles a size and colors that read from across a room', () => {
    expect(CAPTION_STYLE.fontScale).toBeGreaterThan(1)
    expect(CAPTION_STYLE.foregroundColor).toBe('#FFFFFFFF')
    expect(CAPTION_STYLE.backgroundColor).toBe('#000000BF')
  })

  it('turns on the audio and subtitles a load asked to start with', () => {
    const cast = startedReceiver({
      audioTracks: [
        { trackId: 1, name: 'English (5.1)', language: 'en' },
        { trackId: 2, name: 'Spanish (5.1)', language: 'es' },
      ],
      textTracks: [{ trackId: 3, name: 'English', language: 'en' }],
    })

    cast.finishLoad({
      customData: {
        key: 'movieId:m1',
        tracks: { audio: { language: 'es' }, text: { language: 'en' } },
      },
    })

    expect(cast.audioTracks.setActiveById).toHaveBeenCalledExactlyOnceWith(2)
    expect(cast.textTracks.setActiveByIds).toHaveBeenCalledExactlyOnceWith([3])
  })

  it.each([
    ['no custom data', {}],
    ['no starting tracks', { customData: { key: 'movieId:m1' } }],
    ['starting tracks that are not tracks', { customData: { tracks: 'es' } }],
  ])('leaves the tracks alone for a load with %s', (_name, media) => {
    const cast = startedReceiver({
      audioTracks: [{ trackId: 1, name: 'English', language: 'en' }],
      textTracks: [{ trackId: 3, name: 'English', language: 'en' }],
    })

    cast.finishLoad(media)

    expect(cast.audioTracks.setActiveById).not.toHaveBeenCalled()
    expect(cast.textTracks.setActiveByIds).not.toHaveBeenCalled()
  })

  it('answers the sender that asked for abilities', () => {
    const cast = startedReceiver({
      maxHeightByCodec: { avc1: 1080, hvc1: 2160 },
      deviceCapabilities: { is_hdr_supported: true, is_dv_supported: false },
    })

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-7', { type: 'getAbilities' })

    expect(cast.context.sendCustomMessage).toHaveBeenCalledExactlyOnceWith(
      CAST_MESSAGE_NAMESPACE,
      'sender-7',
      {
        type: 'abilities',
        abilities: {
          videoCodecs: ['h264', 'hevc'],
          hdr: true,
          dolbyVision: false,
          maxWidth: 3840,
          maxHeight: 2160,
        },
      },
    )
  })

  it('shows and hides the debug overlay when a sender asks', () => {
    const cast = startedReceiver()

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', {
      type: 'setDebug',
      enabled: true,
    })
    expect(cast.logger.setEnabled).toHaveBeenLastCalledWith(true)
    expect(cast.logger.showDebugLogs).toHaveBeenLastCalledWith(true)
    expect(cast.logger.loggerLevelByEvents).toEqual({
      'cast.framework.events.category.CORE': 'INFO',
    })

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', {
      type: 'setDebug',
      enabled: false,
    })
    expect(cast.logger.showDebugLogs).toHaveBeenLastCalledWith(false)
    expect(cast.logger.setEnabled).toHaveBeenLastCalledWith(false)
  })

  it('answers the sender that asked for the debug overlay', () => {
    const cast = startedReceiver()

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', {
      type: 'setDebug',
      enabled: true,
    })

    expect(cast.context.sendCustomMessage).toHaveBeenCalledExactlyOnceWith(
      CAST_MESSAGE_NAMESPACE,
      'sender-1',
      { type: 'debug', enabled: true },
    )
  })

  it("says why when Google's logger refuses the debug overlay", () => {
    const cast = startedReceiver()
    // As Google's logger does until the Cast system is ready.
    cast.logger.setEnabled.mockImplementationOnce(() => {
      throw new TypeError('device capabilities are null')
    })

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', {
      type: 'setDebug',
      enabled: true,
    })

    expect(cast.context.sendCustomMessage).toHaveBeenCalledExactlyOnceWith(
      CAST_MESSAGE_NAMESPACE,
      'sender-1',
      {
        type: 'debug',
        enabled: true,
        problem: 'TypeError: device capabilities are null',
      },
    )
  })

  it('lists the abilities answer in the debug overlay', () => {
    const cast = startedReceiver({ maxHeightByCodec: { avc1: 720 } })

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', { type: 'getAbilities' })

    expect(cast.logger.info).toHaveBeenCalledExactlyOnceWith(
      'LumaVault',
      'abilities',
      expect.stringContaining('"videoCodecs":["h264"]'),
    )
  })

  it('leaves the debug overlay off until asked', () => {
    const cast = startedReceiver()

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', { type: 'getAbilities' })

    expect(cast.logger.setEnabled).not.toHaveBeenCalled()
    expect(cast.logger.showDebugLogs).not.toHaveBeenCalled()
  })

  it('still answers when the debug script did not load', () => {
    const cast = startedReceiver({ debugScript: false })

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', {
      type: 'setDebug',
      enabled: true,
    })
    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', { type: 'getAbilities' })

    expect(cast.context.sendCustomMessage).toHaveBeenCalledTimes(2)
    expect(cast.context.sendCustomMessage).toHaveBeenNthCalledWith(
      1,
      CAST_MESSAGE_NAMESPACE,
      'sender-1',
      {
        type: 'debug',
        enabled: true,
        problem: "Google's debug script did not load on the TV",
      },
    )
    expect(cast.context.sendCustomMessage).toHaveBeenNthCalledWith(
      2,
      CAST_MESSAGE_NAMESPACE,
      'sender-1',
      expect.objectContaining({ type: 'abilities' }),
    )
  })

  it.each([
    ['an unknown type', { type: 'selfDestruct' }],
    ['a debug switch with no value', { type: 'setDebug' }],
    ['a debug switch that is not yes or no', { type: 'setDebug', enabled: 1 }],
    ['text', 'getAbilities'],
    ['nothing', null],
  ])('ignores %s', (_name, data) => {
    const cast = startedReceiver()

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', data)

    expect(cast.context.sendCustomMessage).not.toHaveBeenCalled()
    expect(cast.logger.setEnabled).not.toHaveBeenCalled()
  })
})
