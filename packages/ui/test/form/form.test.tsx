import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FieldGroup } from '#components/ui/field'
import { useAppForm } from '#form'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

const ROLE_ITEMS = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
] as const

const sampleSchema = z.object({
  email: z.email('Enter a valid email.'),
  password: z.string().min(8, 'Password too short.'),
  bio: z.string().max(20, 'Bio too long.'),
  role: z.enum(['member', 'admin']),
  accepted: z.boolean().refine((value) => value, 'Accept the terms.'),
})

function SampleForm({
  onSubmit,
  disabled = false,
}: {
  onSubmit: (values: z.infer<typeof sampleSchema>) => Promise<void> | void
  disabled?: boolean
}) {
  const form = useAppForm({
    defaultValues: {
      email: '',
      password: '',
      bio: '',
      role: 'member' as 'member' | 'admin',
      accepted: false,
    },
    validators: {
      onSubmit: sampleSchema,
    },
    onSubmit: async ({ value }) => {
      await onSubmit(value)
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
    >
      <form.AppForm>
        <FieldGroup>
          <form.AppField name="email">
            {(field) => (
              <field.TextField label="Email" type="email" disabled={disabled} />
            )}
          </form.AppField>

          <form.AppField name="password">
            {(field) => (
              <field.PasswordField label="Password" disabled={disabled} />
            )}
          </form.AppField>

          <form.AppField name="bio">
            {(field) => <field.TextareaField label="Bio" disabled={disabled} />}
          </form.AppField>

          <form.AppField name="role">
            {(field) => (
              <field.SelectField
                label="Role"
                items={ROLE_ITEMS}
                disabled={disabled}
              />
            )}
          </form.AppField>

          <form.AppField name="accepted">
            {(field) => (
              <field.CheckboxField label="Accept terms" disabled={disabled} />
            )}
          </form.AppField>

          <form.SubmitButton disabled={disabled}>Save</form.SubmitButton>
        </FieldGroup>
      </form.AppForm>
    </form>
  )
}

describe('@lumavault/ui/form', () => {
  it('validates with Zod on submit, sets invalid attributes, and submits when valid', async () => {
    const onSubmit = vi.fn()
    render(<SampleForm onSubmit={onSubmit} />)

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Enter a valid email.')).toBeInTheDocument()
    expect(screen.getByText('Password too short.')).toBeInTheDocument()
    expect(screen.getByText('Accept the terms.')).toBeInTheDocument()

    const emailInput = screen.getByLabelText('Email')
    expect(emailInput).toHaveAttribute('aria-invalid', 'true')
    expect(emailInput.closest('[data-slot="field"]')).toHaveAttribute(
      'data-invalid',
      'true',
    )
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.change(emailInput, { target: { value: 'ada@example.com' } })
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), {
      target: { value: 'password1234' },
    })
    fireEvent.change(screen.getByLabelText('Bio'), {
      target: { value: 'Hello' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Accept terms' }))

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        email: 'ada@example.com',
        password: 'password1234',
        bio: 'Hello',
        role: 'member',
        accepted: true,
      })
    })
  })

  it('sets data-disabled on Field when controls are disabled', () => {
    render(<SampleForm onSubmit={vi.fn()} disabled />)

    const emailInput = screen.getByLabelText('Email')
    expect(emailInput).toBeDisabled()
    expect(emailInput.closest('[data-slot="field"]')).toHaveAttribute(
      'data-disabled',
      'true',
    )

    const passwordInput = screen.getByLabelText('Password', {
      selector: 'input',
    })
    expect(passwordInput).toBeDisabled()
    expect(passwordInput.closest('[data-slot="field"]')).toHaveAttribute(
      'data-disabled',
      'true',
    )
  })
})
