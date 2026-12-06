import { render, screen } from '@testing-library/react'
import { StatusAlert } from '#components/ui/custom/status-alert'
import { describe, expect, it } from 'vitest'

describe('StatusAlert', () => {
  it('renders optional title and description', () => {
    render(<StatusAlert title="Heads up" description="Everything is ready." />)

    expect(screen.getByText('Heads up')).toBeInTheDocument()
    expect(screen.getByText('Everything is ready.')).toBeInTheDocument()
  })

  it('renders destructive alerts with a default error icon', () => {
    const { container } = render(
      <StatusAlert variant="destructive" description="Something failed." />,
    )

    expect(screen.getByText('Something failed.')).toBeInTheDocument()
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it('renders success alerts with a tinted style and a default check icon', () => {
    render(<StatusAlert variant="success" description="Invite sent." />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Invite sent.')
    expect(alert.className).toContain('bg-emerald-500/5')
    expect(alert.querySelector('svg')).not.toBeNull()
  })

  it.each(['success', 'warning'] as const)(
    'keeps %s descriptions at full opacity in light mode for contrast',
    (variant) => {
      render(<StatusAlert variant={variant} description="Copy it now." />)

      const alert = screen.getByRole('alert')
      expect(alert.className).toMatch(
        /(^| )\*:data-\[slot=alert-description\]:text-(emerald|amber)-700( |$)/,
      )
    },
  )
})
