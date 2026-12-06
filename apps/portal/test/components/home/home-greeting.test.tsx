import { Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { render, screen } from '@testing-library/react'
import { greetingFor, HomeGreeting } from '#/components/home/home-greeting'
import { afterEach, describe, expect, it, vi } from 'vitest'

function at(hour: number): Date {
  return new Date(2026, 11, 6, hour, 30)
}

describe('greetingFor', () => {
  it('picks the greeting for the local hour', () => {
    expect(greetingFor(at(3))).toBe('Up late')
    expect(greetingFor(at(5))).toBe('Good morning')
    expect(greetingFor(at(11))).toBe('Good morning')
    expect(greetingFor(at(12))).toBe('Good afternoon')
    expect(greetingFor(at(17))).toBe('Good evening')
    expect(greetingFor(at(23))).toBe('Up late')
  })
})

describe('HomeGreeting', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('greets the viewer by first name next to their role', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at(9))

    render(<HomeGreeting name="Vishrut Agrawal" role={Role.ADMIN} />)

    expect(screen.getByText('Good morning, Vishrut')).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
  })
})
