import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  ApprovePairingResponseSchema,
  GetViewerResponseSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

describe('Apple TV pairing route (/pair)', () => {
  it('submits ApprovePairing and shows the approved device name', async () => {
    let receivedCode = ''
    renderPortal({
      initialPath: '/pair',
      iamHandlers: {
        approvePairing: (req) => {
          receivedCode = req.code
          return create(ApprovePairingResponseSchema, {
            deviceName: 'Living Room',
          })
        },
      },
    })

    const input = await screen.findByLabelText('Pairing code')
    fireEvent.change(input, { target: { value: '482913' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve Apple TV' }))

    expect(await screen.findByText('TV signed in')).toBeInTheDocument()
    expect(
      screen.getByText(/Living Room is now signed in to Agrawal Home/),
    ).toBeInTheDocument()
    expect(receivedCode).toBe('482913')
  })

  it('drops letters, since codes are digits only', async () => {
    renderPortal({ initialPath: '/pair' })

    const input = await screen.findByLabelText('Pairing code')
    fireEvent.change(input, { target: { value: 'a4b8c2' } })

    expect(input).toHaveValue('482')
    expect(input).toHaveAttribute('inputmode', 'numeric')
  })

  it('shows clear errors for wrong/expired codes and rate limits', async () => {
    let attempts = 0
    renderPortal({
      initialPath: '/pair',
      iamHandlers: {
        approvePairing: () => {
          attempts += 1
          if (attempts === 1) {
            throw new ConnectError(
              'that code is wrong or expired',
              Code.NotFound,
            )
          }
          throw new ConnectError(
            'too many pairing attempts; wait a few minutes',
            Code.ResourceExhausted,
          )
        },
      },
    })

    const input = await screen.findByLabelText('Pairing code')
    fireEvent.change(input, { target: { value: '135790' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve Apple TV' }))

    expect(
      await screen.findByText(/code is wrong, expired, or already used/i),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Approve Apple TV' }))
    await waitFor(() => {
      expect(screen.getByText(/too many pairing attempts/i)).toBeInTheDocument()
    })
  })

  it('focuses the code with C and pastes a normalized code from the clipboard', async () => {
    let receivedCode = ''
    const readText = vi.fn(async () => ' 48-29 13 ')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText },
    })
    // The code input probes for password manager badges on focus, which jsdom cannot lay out.
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => null,
    })

    try {
      renderPortal({
        initialPath: '/pair',
        iamHandlers: {
          approvePairing: (req) => {
            receivedCode = req.code
            return create(ApprovePairingResponseSchema, {
              deviceName: 'Den',
            })
          },
        },
      })

      const input = await screen.findByLabelText('Pairing code')
      expect(input).not.toHaveFocus()
      fireEvent.keyDown(window, { key: 'c' })
      expect(input).toHaveFocus()

      fireEvent.click(screen.getByRole('button', { name: 'Paste code' }))
      await waitFor(() => {
        expect(input).toHaveValue('482913')
      })
      fireEvent.click(screen.getByRole('button', { name: 'Approve Apple TV' }))

      expect(await screen.findByText('TV signed in')).toBeInTheDocument()
      expect(readText).toHaveBeenCalled()
      expect(receivedCode).toBe('482913')
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
      Reflect.deleteProperty(document, 'elementFromPoint')
    }
  })

  it('hides Paste code when the clipboard API is missing, as on plain http hosts', async () => {
    // The palette list scrolls its active item into view, which jsdom does not implement.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
    try {
      renderPortal({ initialPath: '/pair' })

      await screen.findByLabelText('Pairing code')
      expect(screen.queryByRole('button', { name: 'Paste code' })).toBeNull()

      fireEvent.click(
        screen.getByRole('button', { name: 'Open command palette' }),
      )
      expect(await screen.findByText('Enter pairing code')).toBeInTheDocument()
      expect(screen.queryByText('Paste pairing code')).toBeNull()
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('drops the pairing actions from the palette while an approval is in flight', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: vi.fn(async () => 'ZZZZZZ') },
    })
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
    let finishApproval: () => void = () => {}
    try {
      renderPortal({
        initialPath: '/pair?code=482913',
        iamHandlers: {
          approvePairing: () =>
            new Promise((resolve) => {
              finishApproval = () =>
                resolve(
                  create(ApprovePairingResponseSchema, { deviceName: 'Den' }),
                )
            }),
        },
      })

      fireEvent.click(
        await screen.findByRole('button', { name: 'Approve Apple TV' }),
      )
      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'Paste code' }),
        ).toBeDisabled()
      })

      fireEvent.click(
        screen.getByRole('button', { name: 'Open command palette' }),
      )
      expect(await screen.findByText('Use light theme')).toBeInTheDocument()
      expect(screen.queryByText('Paste pairing code')).toBeNull()
      expect(screen.queryByText('Enter pairing code')).toBeNull()

      finishApproval()
      expect(await screen.findByText('TV signed in')).toBeInTheDocument()
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it.each(['234567', '012345'])(
    'prefills a code from the link that reads as a number (%s)',
    async (code) => {
      const { router } = renderPortal({ initialPath: `/pair?code=${code}` })

      expect(await screen.findByLabelText('Pairing code')).toHaveValue(code)
      expect(router.state.location.href).toBe(`/pair?code=${code}`)
    },
  )

  it('shows an empty state when a non-admin user has no household', async () => {
    renderPortal({
      initialPath: '/pair',
      iamHandlers: {
        getViewer: () =>
          create(GetViewerResponseSchema, {
            user: { id: 'u-solo', name: 'Solo', email: 'solo@example.com' },
          }),
      },
    })

    expect(
      await screen.findByText('Join a household first'),
    ).toBeInTheDocument()
  })

  it('allows a Super-Admin without a household to approve pairing', async () => {
    renderPortal({
      initialPath: '/pair?code=482913',
      iamHandlers: {
        getViewer: () =>
          create(GetViewerResponseSchema, {
            user: {
              id: 'u-admin',
              name: 'Admin',
              email: 'admin@example.com',
              isSuperAdmin: true,
            },
          }),
        approvePairing: () =>
          create(ApprovePairingResponseSchema, { deviceName: 'iPhone' }),
      },
    })

    fireEvent.click(
      await screen.findByRole('button', { name: 'Approve Apple TV' }),
    )
    expect(await screen.findByText('TV signed in')).toBeInTheDocument()
    expect(screen.getByText('iPhone is now signed in.')).toBeInTheDocument()
  })

  it('redirects to the allowlisted app scheme after approval and shows a fallback link', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })

    try {
      let receivedCode = ''
      renderPortal({
        initialPath: '/pair?code=482913&app=cinema',
        iamHandlers: {
          approvePairing: (req) => {
            receivedCode = req.code
            return create(ApprovePairingResponseSchema, {
              deviceName: 'iPhone',
            })
          },
        },
      })

      fireEvent.click(
        await screen.findByRole('button', { name: 'Approve LumaVault Cinema' }),
      )

      expect(await screen.findByText('Device signed in')).toBeInTheDocument()
      expect(receivedCode).toBe('482913')
      expect(assign).toHaveBeenCalledWith('lumavault-cinema://paired')
      expect(
        screen.getByRole('link', { name: 'Return to LumaVault Cinema' }),
      ).toHaveAttribute('href', 'lumavault-cinema://paired')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('ignores unknown app query parameters and does not redirect', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })

    try {
      renderPortal({
        initialPath: '/pair?code=482913&app=evil',
        iamHandlers: {
          approvePairing: () =>
            create(ApprovePairingResponseSchema, {
              deviceName: 'Living Room',
            }),
        },
      })

      fireEvent.click(
        await screen.findByRole('button', { name: 'Approve Apple TV' }),
      )

      expect(await screen.findByText('TV signed in')).toBeInTheDocument()
      expect(assign).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
