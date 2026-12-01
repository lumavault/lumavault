import { useEffect, useState, useSyncExternalStore } from 'react'
import { Box, Text, useInput } from 'ink'

import { formatDuration, progressBar, STEP_LABELS } from './format.js'
import {
  releaseStatus,
  stoppingMessage,
  type LogLine,
  type ReleaseView,
  type ViewState,
  type ViewStore,
} from './state.js'

// Redraw once a second so countdowns move between engine events.
const TICK_MS = 1_000
const BAR_WIDTH = 24
const NAME_WIDTH = 44

export function App({
  store,
  onQuit,
}: {
  store: ViewStore
  onQuit: () => void
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const now = useNow()

  useInput((input, key) => {
    if (input === 'q' || (key.ctrl && input === 'c')) onQuit()
  })

  return (
    <Box flexDirection="column" paddingX={1}>
      <Header state={state} now={now} />
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Releases</Text>
        {state.releases.length === 0 ? (
          <Text dimColor>
            {state.email
              ? 'Nothing here. Drop videos into the folder.'
              : 'Signing in…'}
          </Text>
        ) : (
          state.releases.map((r) => (
            <Release key={r.name} release={r} state={state} now={now} />
          ))
        )}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Recent</Text>
        {state.log.length === 0 ? (
          <Text dimColor>Nothing yet.</Text>
        ) : (
          state.log.map((line, i) => (
            <Log key={`${line.at}-${i}`} line={line} />
          ))
        )}
      </Box>
      <Box marginTop={1}>
        {state.stopping ? (
          <Text color="yellow">{stoppingMessage(state.active)}</Text>
        ) : (
          <Text dimColor>q quit</Text>
        )}
      </Box>
    </Box>
  )
}

function Header({ state, now }: { state: ViewState; now: number }) {
  const scan =
    state.nextScanAt !== null
      ? `next scan in ${formatDuration(state.nextScanAt - now)}`
      : state.active
        ? 'working'
        : 'scanning'
  return (
    <Box flexDirection="column">
      <Text>
        <Text bold color="cyan">
          LumaVault Cinema ingest
        </Text>
        {state.email ? <Text dimColor>{`  ${state.email}`}</Text> : null}
      </Text>
      <Text dimColor wrap="truncate-middle">
        {`${state.ingestDir ?? ''}  ·  ${scan}`}
      </Text>
    </Box>
  )
}

function Release({
  release,
  state,
  now,
}: {
  release: ReleaseView
  state: ViewState
  now: number
}) {
  const status = releaseStatus(release, state.active, now)
  const counts = (done: number, total: number) =>
    total > 1 ? `  ${done}/${total} videos` : ''

  let icon = '·'
  let color: string | undefined
  let detail = ''
  switch (status.kind) {
    case 'working':
      icon = '▶'
      color = 'cyan'
      detail = `${STEP_LABELS[status.video.step]}${counts(status.done, status.total)}`
      break
    case 'downloading':
      icon = '↓'
      color = 'gray'
      detail = 'still downloading'
      break
    case 'settling':
      icon = '◷'
      color = 'yellow'
      detail = `waiting for changes to stop, ${formatDuration(status.readyInMs)}`
      break
    case 'failed':
      icon = '✗'
      color = 'red'
      detail = `failed, retry in ${formatDuration(status.retryInMs)}`
      break
    case 'cleanup':
      icon = '−'
      color = 'gray'
      detail = 'nothing to ingest, removing'
      break
    case 'queued':
      detail = `queued${counts(status.done, status.total)}`
      break
  }

  return (
    <Box flexDirection="column">
      <Box>
        <Box width={2}>
          <Text color={color}>{icon}</Text>
        </Box>
        <Box width={NAME_WIDTH}>
          <Text wrap="truncate-middle">{release.name}</Text>
        </Box>
        <Text color={color}>{detail}</Text>
      </Box>
      {status.kind === 'working' ? (
        <Box marginLeft={2}>
          <Box width={NAME_WIDTH}>
            <Text dimColor wrap="truncate-middle">
              {status.video.name}
            </Text>
          </Box>
          {status.video.percent === null ? (
            <Text dimColor>working…</Text>
          ) : (
            <Text color="cyan">
              {`${progressBar(status.video.percent, BAR_WIDTH)} ${Math.floor(status.video.percent)}%`}
            </Text>
          )}
        </Box>
      ) : null}
      {status.kind === 'failed' ? (
        <Box marginLeft={2}>
          <Text color="red" dimColor wrap="truncate-end">
            {status.message.split('\n')[0]}
          </Text>
        </Box>
      ) : null}
    </Box>
  )
}

function Log({ line }: { line: LogLine }) {
  return (
    <Text wrap="truncate-end">
      <Text dimColor>{new Date(line.at).toLocaleTimeString()} </Text>
      <Text color={line.level === 'error' ? 'red' : undefined}>
        {line.text}
      </Text>
    </Text>
  )
}

function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}
