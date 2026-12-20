import { TitleState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { Requestable } from '#/components/sources/use-requestable'

export type ActionState =
  | 'playable'
  | 'requested'
  | 'evicted'
  | 'notInLibrary'
  | 'notAvailable'
  | 'couldntCheck'

function isActive(status: RequestStatus | undefined): boolean {
  return (
    status === RequestStatus.REQUESTED || status === RequestStatus.PREPARING
  )
}

// Picks which actions a movie shows. The title call's state is the first paint; the viewer's live
// request status and the page's availability check then take over. When two apply, the first of
// Playable, Requested, Evicted, Not in library, Not available wins, and a failed check is Couldn't check.
export function pickActionState({
  state,
  inLibrary,
  status,
  requestable,
}: {
  state: TitleState
  inLibrary: boolean
  // Undefined while the viewer's request status loads.
  status: RequestStatus | undefined
  requestable: Requestable
}): ActionState {
  if (state === TitleState.PLAYABLE) {
    return 'playable'
  }
  if (
    isActive(status) ||
    (status === undefined && state === TitleState.REQUESTED)
  ) {
    return 'requested'
  }
  if (state === TitleState.COULDNT_CHECK || requestable === 'unknown') {
    return 'couldntCheck'
  }
  if (requestable === 'no') {
    return 'notAvailable'
  }
  return inLibrary ? 'evicted' : 'notInLibrary'
}
