import { ViewerStep } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  loadingSteps,
  overallProgress,
  stepLabel,
} from '#/components/sources/my-requests'
import { describe, expect, it } from 'vitest'

describe('Looking for release', () => {
  it('has its own label', () => {
    expect(stepLabel(ViewerStep.LOOKING_FOR_RELEASE)).toBe(
      'Looking for release',
    )
  })

  it('is the current first stage of the loading checklist', () => {
    const [first, ...rest] = loadingSteps(ViewerStep.LOOKING_FOR_RELEASE)
    expect(first).toEqual({
      id: 'finding',
      label: 'Looking for release',
      state: 'current',
    })
    expect(rest.every((step) => step.state === 'upcoming')).toBe(true)
  })

  it('counts as far along as Finding a copy', () => {
    expect(overallProgress(ViewerStep.LOOKING_FOR_RELEASE)).toBe(
      overallProgress(ViewerStep.FINDING_A_COPY),
    )
  })
})
