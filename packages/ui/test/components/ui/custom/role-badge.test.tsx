import { Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { render, screen } from '@testing-library/react'
import { RoleBadge, roleBadgeVariant } from '#components/ui/custom/role-badge'
import { describe, expect, it } from 'vitest'

describe('RoleBadge', () => {
  it('renders the expected label and default variant for each role', () => {
    const cases: ReadonlyArray<{
      role: Role
      label: string
      variant: string
    }> = [
      { role: Role.OWNER, label: 'Owner', variant: 'default' },
      { role: Role.ADMIN, label: 'Admin', variant: 'secondary' },
      { role: Role.MEMBER, label: 'Member', variant: 'outline' },
      { role: Role.UNSPECIFIED, label: 'Unknown', variant: 'outline' },
    ]

    for (const item of cases) {
      expect(roleBadgeVariant(item.role)).toBe(item.variant)
      const { unmount } = render(<RoleBadge role={item.role} />)
      const badge = screen.getByText(item.label)
      expect(badge).toHaveAttribute('data-slot', 'badge')
      expect(badge).toHaveAttribute('data-variant', item.variant)
      unmount()
    }
  })

  it('allows overriding variant and forwarding Badge props', () => {
    render(
      <RoleBadge
        role={Role.OWNER}
        variant="secondary"
        className="custom-role"
      />,
    )

    const badge = screen.getByText('Owner')
    expect(badge).toHaveAttribute('data-variant', 'secondary')
    expect(badge).toHaveClass('custom-role')
  })
})
