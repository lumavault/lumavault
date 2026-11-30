export const DEFAULT_REPLAY_SLOW_MO_MS = 500

export const REPLAY_MODES = ['jump', 'step'] as const

export const REPLAY_HUD_TAKE_OVER_BINDING = '__lumaflowReplayHudTakeOver'
export const REPLAY_HUD_PAUSE_BINDING = '__lumaflowReplayHudPause'
export const REPLAY_HUD_NEXT_STEP_BINDING = '__lumaflowReplayHudNextStep'
export const REPLAY_HUD_PLAY_REST_BINDING = '__lumaflowReplayHudPlayRest'
export const REPLAY_HUD_STATE_BINDING = '__lumaflowReplayHudGetState'
export const REPLAY_HUD_SYNC_EVENT = '__lumaflowReplayHudSync'
export const REPLAY_HUD_HOST_ATTR = 'data-lumaflow-replay-hud'
