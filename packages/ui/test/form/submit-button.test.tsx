import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useAppForm } from '#form'
import { afterEach, describe, expect, it, vi } from 'vitest'

function NoteForm({
  onSubmit,
  disabled = false,
}: {
  onSubmit: (values: { note: string }) => void
  disabled?: boolean
}) {
  const form = useAppForm({
    defaultValues: { note: '' },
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
        <form.AppField name="note">
          {(field) => <field.TextareaField label="Note" />}
        </form.AppField>
        <form.SubmitButton disabled={disabled}>Save</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

function mockPlatform(platform: string) {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform)
}

describe('SubmitButton keyboard shortcut', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('submits with Control+Enter from a field outside Apple platforms', async () => {
    mockPlatform('Win32')
    const onSubmit = vi.fn()
    render(<NoteForm onSubmit={onSubmit} />)

    const button = screen.getByRole('button', { name: 'Save' })
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Control+Enter')

    const note = screen.getByLabelText('Note')
    fireEvent.change(note, { target: { value: 'Hello' } })
    fireEvent.keyDown(note, { key: 'Enter', metaKey: true })
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.keyDown(note, { key: 'Enter', ctrlKey: true })
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ note: 'Hello' })
    })
  })

  it('submits with Command+Enter on Apple platforms', async () => {
    mockPlatform('MacIntel')
    const onSubmit = vi.fn()
    render(<NoteForm onSubmit={onSubmit} />)

    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Meta+Enter',
    )

    const note = screen.getByLabelText('Note')
    fireEvent.keyDown(note, { key: 'Enter', ctrlKey: true })
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.keyDown(note, { key: 'Enter', metaKey: true })
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1)
    })
  })

  it('ignores the shortcut while the button is disabled', async () => {
    mockPlatform('Win32')
    const onSubmit = vi.fn()
    render(<NoteForm onSubmit={onSubmit} disabled />)

    fireEvent.keyDown(screen.getByLabelText('Note'), {
      key: 'Enter',
      ctrlKey: true,
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
