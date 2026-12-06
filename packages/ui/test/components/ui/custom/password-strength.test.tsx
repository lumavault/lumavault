import { render, screen } from '@testing-library/react'
import { passwordSchema } from '#auth/schemas'
import {
  PasswordStrength,
  scorePassword,
} from '#components/ui/custom/password-strength'
import { describe, expect, it } from 'vitest'

describe('scorePassword', () => {
  it.each([
    ['abc', 0, 'Too weak'],
    ['Ab1!', 1, 'Weak'],
    ['password', 1, 'Weak'],
    ['Password', 2, 'Fair'],
    ['Password1', 3, 'Good'],
    ['Password1!', 4, 'Strong'],
    ['correct horse battery staple', 3, 'Good'],
  ] as const)('scores %s as %i (%s)', (value, score, label) => {
    expect(scorePassword(value)).toMatchObject({ score, label })
  })

  it('takes the length rule from the shared password schema', () => {
    const min = passwordSchema.minLength ?? 0
    const lengthCheck = (value: string) =>
      scorePassword(value).checks.find((check) => check.id === 'length')

    expect(lengthCheck('a'.repeat(min - 1))?.met).toBe(false)
    expect(lengthCheck('a'.repeat(min))).toMatchObject({
      met: true,
      label: `At least ${min} characters`,
    })
  })

  it('reports each checklist item', () => {
    const checks = scorePassword('password1').checks
    expect(
      Object.fromEntries(checks.map((check) => [check.id, check.met])),
    ).toEqual({ length: true, case: false, number: true, symbol: false })
  })
})

describe('PasswordStrength', () => {
  it('keeps only an empty, visually hidden live region for an empty value', () => {
    const { container } = render(<PasswordStrength value="" />)

    const meter = container.querySelector('[data-slot="password-strength"]')
    expect(meter).toHaveClass('sr-only')
    expect(meter).toHaveTextContent('')
    expect(container.querySelector('[aria-live="polite"]')).toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('reuses the mounted live region once a value is typed', () => {
    const { container, rerender } = render(<PasswordStrength value="" />)
    const region = container.querySelector('[aria-live="polite"]')

    rerender(<PasswordStrength value="Password" />)
    expect(container.querySelector('[aria-live="polite"]')).toBe(region)
    expect(region).toHaveTextContent('Strength: Fair')
  })

  it('fills one segment per point and announces the label politely', () => {
    const { container } = render(<PasswordStrength value="Password" />)

    const label = screen.getByText('Strength: Fair')
    expect(label).toHaveAttribute('aria-live', 'polite')
    expect(
      container.querySelectorAll(
        '[data-slot="password-strength-segment"][data-filled]',
      ),
    ).toHaveLength(2)

    expect(
      screen.getByText('At least 8 characters').closest('li'),
    ).toHaveAttribute('data-met')
    expect(screen.getByText('A number').closest('li')).not.toHaveAttribute(
      'data-met',
    )
  })
})
