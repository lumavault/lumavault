import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useAppForm } from '#form'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

const schema = z.object({
  expiresAt: z.date('Pick an expiry date.').nullable(),
})

function ExpiryForm({
  onSubmit,
  required = true,
}: {
  onSubmit: (values: { expiresAt: Date | null }) => void
  required?: boolean
}) {
  const form = useAppForm({
    defaultValues: { expiresAt: null as Date | null },
    validators: {
      onSubmit: required
        ? schema.refine((v) => v.expiresAt !== null, {
            message: 'Pick an expiry date.',
            path: ['expiresAt'],
          })
        : schema,
    },
    onSubmit: ({ value }) => onSubmit(value),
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
        <form.AppField name="expiresAt">
          {(field) => <field.DateField label="Expires" disablePast />}
        </form.AppField>
        <form.SubmitButton>Save</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

describe('DateField', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 12))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('validates, picks a date, shows it, and submits it', async () => {
    const onSubmit = vi.fn()
    render(<ExpiryForm onSubmit={onSubmit} />)

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Pick an expiry date.')).toBeInTheDocument()
    expect(screen.getByLabelText('Expires')).toHaveAttribute(
      'aria-invalid',
      'true',
    )

    fireEvent.click(screen.getByLabelText('Expires'))
    fireEvent.click(await screen.findByRole('button', { name: /June 20th/ }))

    const picked = new Date(2026, 5, 20)
    const shown = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
    }).format(picked)
    await waitFor(() => {
      expect(screen.getByLabelText('Expires')).toHaveTextContent(shown)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ expiresAt: picked })
    })
  })

  it('disables days before today when disablePast is set', async () => {
    render(<ExpiryForm onSubmit={vi.fn()} required={false} />)

    fireEvent.click(screen.getByLabelText('Expires'))

    expect(
      await screen.findByRole('button', { name: /June 14th/ }),
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: /June 15th/ })).toBeEnabled()
  })
})
