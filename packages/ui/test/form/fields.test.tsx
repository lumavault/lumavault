import { fireEvent, render, screen } from '@testing-library/react'
import { useAppForm } from '#form'
import { KeyRoundIcon, MailIcon, NotebookIcon } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

const schema = z.object({
  email: z.email('Enter a valid email.'),
  password: z.string(),
  note: z.string(),
})

function IconForm({ withIcons }: { withIcons: boolean }) {
  const form = useAppForm({
    defaultValues: { email: '', password: '', note: '' },
    validators: { onSubmit: schema },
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
        <form.AppField name="email">
          {(field) => (
            <field.TextField
              label="Email"
              type="email"
              description="We only use it to sign you in."
              icon={withIcons ? MailIcon : undefined}
            />
          )}
        </form.AppField>
        <form.AppField name="password">
          {(field) => (
            <field.PasswordField
              label="Password"
              icon={withIcons ? KeyRoundIcon : undefined}
              showStrength
            />
          )}
        </form.AppField>
        <form.AppField name="note">
          {(field) => (
            <field.TextareaField
              label="Note"
              icon={withIcons ? NotebookIcon : undefined}
            />
          )}
        </form.AppField>
        <form.SubmitButton>Save</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

describe('form field icons', () => {
  it('keeps labels, descriptions and invalid state on fields with a leading icon', async () => {
    render(<IconForm withIcons />)

    const email = screen.getByLabelText('Email')
    expect(email.tagName).toBe('INPUT')
    expect(email.closest('[data-slot="input-group"]')).not.toBeNull()
    expect(
      email
        .closest('[data-slot="input-group"]')
        ?.querySelector(
          '[data-slot="input-group-addon"][aria-hidden="true"] svg',
        ),
    ).not.toBeNull()
    expect(
      screen.getByText('We only use it to sign you in.'),
    ).toBeInTheDocument()

    const password = screen.getByLabelText('Password')
    expect(password.tagName).toBe('INPUT')
    expect(
      password
        .closest('[data-slot="input-group"]')
        ?.querySelectorAll('[data-slot="input-group-addon"]'),
    ).toHaveLength(2)

    const note = screen.getByLabelText('Note')
    expect(note.tagName).toBe('TEXTAREA')
    expect(note.closest('[data-slot="input-group"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Enter a valid email.')).toBeInTheDocument()
    expect(email).toHaveAttribute('aria-invalid', 'true')
  })

  it('renders plain controls when no icon is given', () => {
    render(<IconForm withIcons={false} />)

    const email = screen.getByLabelText('Email')
    expect(email).toHaveAttribute('data-slot', 'input')
    expect(email.closest('[data-slot="input-group"]')).toBeNull()
    expect(screen.getByLabelText('Note')).toHaveAttribute(
      'data-slot',
      'textarea',
    )
  })
})

describe('PasswordField strength meter', () => {
  it('stays hidden while empty and scores the typed value', () => {
    render(<IconForm withIcons={false} />)

    expect(screen.queryByText(/^Strength:/)).not.toBeInTheDocument()

    const password = screen.getByLabelText('Password')
    fireEvent.change(password, { target: { value: 'Password1' } })
    expect(screen.getByText('Strength: Good')).toBeInTheDocument()

    fireEvent.change(password, { target: { value: 'Password1!' } })
    expect(screen.getByText('Strength: Strong')).toBeInTheDocument()

    fireEvent.change(password, { target: { value: '' } })
    expect(screen.queryByText(/^Strength:/)).not.toBeInTheDocument()
  })
})
