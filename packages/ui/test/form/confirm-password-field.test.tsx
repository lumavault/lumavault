import { fireEvent, render, screen } from '@testing-library/react'
import { useAppForm } from '#form'
import { describe, expect, it } from 'vitest'

function ConfirmForm() {
  const form = useAppForm({
    defaultValues: { password: '', confirm: '' },
  })

  return (
    <form.AppForm>
      <form.AppField name="password">
        {(field) => <field.PasswordField label="New password" />}
      </form.AppField>
      <form.AppField name="confirm">
        {(field) => (
          <field.ConfirmPasswordField
            label="Confirm password"
            matchField="password"
          />
        )}
      </form.AppField>
    </form.AppForm>
  )
}

describe('ConfirmPasswordField', () => {
  it('says the passwords match only once the confirmation repeats the password', () => {
    render(<ConfirmForm />)
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'Correct-Horse-9' },
    })
    const confirm = screen.getByLabelText('Confirm password')

    fireEvent.change(confirm, { target: { value: 'Correct-Horse' } })
    expect(screen.queryByText('Passwords match')).not.toBeInTheDocument()

    fireEvent.change(confirm, { target: { value: 'Correct-Horse-9' } })
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
  })
})
