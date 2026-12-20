import { TitleState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { pickActionState } from '#/components/title/action-state'
import { describe, expect, it } from 'vitest'

describe('pickActionState', () => {
  it('puts Playable before a live request', () => {
    expect(
      pickActionState({
        state: TitleState.PLAYABLE,
        inLibrary: true,
        status: RequestStatus.PREPARING,
        requestable: 'no',
      }),
    ).toBe('playable')
  })

  it('puts the viewer request before Evicted and Not available', () => {
    expect(
      pickActionState({
        state: TitleState.EVICTED,
        inLibrary: true,
        status: RequestStatus.REQUESTED,
        requestable: 'no',
      }),
    ).toBe('requested')
  })

  it('shows the title call Requested until the live status loads', () => {
    expect(
      pickActionState({
        state: TitleState.REQUESTED,
        inLibrary: false,
        status: undefined,
        requestable: 'checking',
      }),
    ).toBe('requested')
  })

  it('drops a Requested the live status no longer shows', () => {
    expect(
      pickActionState({
        state: TitleState.REQUESTED,
        inLibrary: true,
        status: RequestStatus.NOT_REQUESTED,
        requestable: 'yes',
      }),
    ).toBe('evicted')
  })

  it.each([
    [true, 'evicted'],
    [false, 'notInLibrary'],
  ] as const)(
    'keeps request actions while checking, in library %s',
    (inLibrary, expected) => {
      expect(
        pickActionState({
          state: inLibrary ? TitleState.EVICTED : TitleState.NOT_IN_LIBRARY,
          inLibrary,
          status: RequestStatus.NOT_REQUESTED,
          requestable: 'checking',
        }),
      ).toBe(expected)
    },
  )

  it('turns Evicted into Not available when no source has it', () => {
    expect(
      pickActionState({
        state: TitleState.EVICTED,
        inLibrary: true,
        status: RequestStatus.NOT_REQUESTED,
        requestable: 'no',
      }),
    ).toBe('notAvailable')
  })

  it("treats a failed check as Couldn't check, not Not available", () => {
    expect(
      pickActionState({
        state: TitleState.NOT_IN_LIBRARY,
        inLibrary: false,
        status: RequestStatus.NOT_REQUESTED,
        requestable: 'unknown',
      }),
    ).toBe('couldntCheck')
  })

  it("keeps the title call's Couldn't check", () => {
    expect(
      pickActionState({
        state: TitleState.COULDNT_CHECK,
        inLibrary: false,
        status: RequestStatus.NOT_REQUESTED,
        requestable: 'yes',
      }),
    ).toBe('couldntCheck')
  })
})
