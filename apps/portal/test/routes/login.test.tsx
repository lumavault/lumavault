import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { GetViewerResponseSchema } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { isApplePlatform } from '@lumavault/ui/shortcuts'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import {
  createFakeAuthClient,
  DEFAULT_TEST_VIEWER,
  renderPortal,
} from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

describe('Login route (/login)', () => {
  it('signs in with password and redirects to a safe same-origin returnTo', async () => {
    let signedIn = false
    const authClient = createFakeAuthClient({
      signIn: {
        email: vi.fn(async () => {
          signedIn = true
          return { data: {} }
        }),
        magicLink: vi.fn(async () => ({ data: {} })),
        passkey: vi.fn(async () => ({ data: {} })),
      },
    })

    const { router } = renderPortal({
      initialPath: '/login?returnTo=%2Fhousehold',
      unauthenticated: true,
      authClient,
      iamHandlers: {
        getViewer: () => {
          if (!signedIn) {
            throw new ConnectError('sign in required', Code.Unauthenticated)
          }
          return DEFAULT_TEST_VIEWER
        },
      },
    })

    expect(await screen.findByText('Sign in to LumaVault')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'vishrut@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), {
      target: { value: 'secret-password' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/household')
    })
  })

  it('rejects external returnTo URLs and falls back to /', async () => {
    let signedIn = false
    const authClient = createFakeAuthClient({
      signIn: {
        email: vi.fn(async () => {
          signedIn = true
          return { data: {} }
        }),
        magicLink: vi.fn(async () => ({ data: {} })),
        passkey: vi.fn(async () => ({ data: {} })),
      },
    })

    const { router } = renderPortal({
      initialPath: '/login?returnTo=https%3A%2F%2Fevil.example.com%2Fphish',
      unauthenticated: true,
      authClient,
      iamHandlers: {
        getViewer: () => {
          if (!signedIn) {
            throw new ConnectError('sign in required', Code.Unauthenticated)
          }
          return create(GetViewerResponseSchema, DEFAULT_TEST_VIEWER)
        },
      },
    })

    expect(await screen.findByText('Sign in to LumaVault')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'vishrut@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), {
      target: { value: 'secret-password' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/')
    })
  })

  it('sends magic link with callbackURL and errorCallbackURL back to /login', async () => {
    const magicLink = vi.fn(async () => ({ data: {} }))
    const authClient = createFakeAuthClient({
      signIn: {
        email: vi.fn(async () => ({ data: {} })),
        magicLink,
        passkey: vi.fn(async () => ({ data: {} })),
      },
    })

    renderPortal({
      initialPath: '/login?returnTo=http%3A%2F%2Flocalhost%3A3001%2Falbums',
      unauthenticated: true,
      authClient,
    })

    fireEvent.click(await screen.findByRole('tab', { name: 'Magic link' }))
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'user@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send sign-in link' }))

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(magicLink).toHaveBeenCalledWith({
      email: 'user@example.com',
      callbackURL: 'http://localhost:3001/albums',
      errorCallbackURL:
        'http://localhost:3000/login?returnTo=http%3A%2F%2Flocalhost%3A3001%2Falbums',
    })
  })

  it('displays magic-link URL errors and handles cancelled passkey prompts', async () => {
    const authClient = createFakeAuthClient({
      signIn: {
        email: vi.fn(async () => ({ data: {} })),
        magicLink: vi.fn(async () => ({ data: {} })),
        passkey: vi.fn(async () => {
          const err = new Error('The operation was not allowed.')
          err.name = 'NotAllowedError'
          throw err
        }),
      },
    })

    renderPortal({
      initialPath: '/login?error=TOKEN_EXPIRED',
      unauthenticated: true,
      authClient,
    })

    expect(
      await screen.findByText(/sign-in link has expired/i),
    ).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Sign in with a passkey' }),
    )
    expect(
      await screen.findByText('Passkey prompt was cancelled.'),
    ).toBeInTheDocument()
  })

  it('redirects once to a cross-origin app after password sign-in', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    let signedIn = false
    const authClient = createFakeAuthClient({
      signIn: {
        email: vi.fn(async () => {
          signedIn = true
          return { data: {} }
        }),
        magicLink: vi.fn(async () => ({ data: {} })),
        passkey: vi.fn(async () => ({ data: {} })),
      },
    })

    try {
      renderPortal({
        initialPath: '/login?returnTo=http%3A%2F%2Flocalhost%3A3001%2Falbums',
        unauthenticated: true,
        authClient,
        iamHandlers: {
          getViewer: () => {
            if (!signedIn) {
              throw new ConnectError('sign in required', Code.Unauthenticated)
            }
            return DEFAULT_TEST_VIEWER
          },
        },
      })

      fireEvent.change(await screen.findByLabelText('Email'), {
        target: { value: 'vishrut@example.com' },
      })
      fireEvent.change(
        screen.getByLabelText('Password', { selector: 'input' }),
        { target: { value: 'secret-password' } },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

      await waitFor(() => {
        expect(assign).toHaveBeenCalledWith('http://localhost:3001/albums')
      })
      expect(assign).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('hides the URL error once a new sign-in attempt starts', async () => {
    const authClient = createFakeAuthClient({
      signIn: {
        email: vi.fn(async () => ({ data: {} })),
        magicLink: vi.fn(async () => ({ data: {} })),
        passkey: vi.fn(async () => ({ data: {} })),
      },
    })

    renderPortal({
      initialPath: '/login?error=TOKEN_EXPIRED',
      unauthenticated: true,
      authClient,
    })

    expect(
      await screen.findByText(/sign-in link has expired/i),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Magic link' }))
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'user@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send sign-in link' }))

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(screen.queryByText(/sign-in link has expired/i)).toBeNull()
  })

  it('links to /forgot-password and shows the password-reset notice', async () => {
    renderPortal({
      initialPath: '/login?notice=password-reset',
      unauthenticated: true,
    })

    expect(await screen.findByText('Password updated')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Forgot password?' }),
    ).toHaveAttribute('href', '/forgot-password')
  })

  it('focuses Email on first load but keeps focus on the tab when returning to Password', async () => {
    renderPortal({ initialPath: '/login', unauthenticated: true })

    await waitFor(() => {
      expect(screen.getByLabelText('Email')).toHaveFocus()
    })

    const magicLinkTab = screen.getByRole('tab', { name: 'Magic link' })
    magicLinkTab.focus()
    fireEvent.click(magicLinkTab)
    expect(
      await screen.findByRole('button', { name: 'Send sign-in link' }),
    ).toBeInTheDocument()

    const passwordTab = screen.getByRole('tab', { name: 'Password' })
    passwordTab.focus()
    fireEvent.click(passwordTab)

    expect(
      await screen.findByRole('button', { name: 'Sign in' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).not.toHaveFocus()
    expect(passwordTab).toHaveFocus()
  })

  it('renders the title as the page heading and submits with Cmd or Ctrl+Enter', async () => {
    const email = vi.fn(async () => ({ data: {} }))
    const authClient = createFakeAuthClient({
      signIn: {
        email,
        magicLink: vi.fn(async () => ({ data: {} })),
        passkey: vi.fn(async () => ({ data: {} })),
      },
    })

    renderPortal({
      initialPath: '/login',
      unauthenticated: true,
      authClient,
    })

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Sign in to LumaVault',
      }),
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'vishrut@example.com' },
    })
    const password = screen.getByLabelText('Password', { selector: 'input' })
    fireEvent.change(password, { target: { value: 'secret-password' } })
    fireEvent.keyDown(password, {
      key: 'Enter',
      ...(isApplePlatform() ? { metaKey: true } : { ctrlKey: true }),
    })

    await waitFor(() => {
      expect(email).toHaveBeenCalledWith({
        email: 'vishrut@example.com',
        password: 'secret-password',
      })
    })
  })
})

// A TV shows a QR code for /pair?code=..., and an app adds its own app parameter.
describe('Pairing link opened signed out', () => {
  function renderSignedOut(initialPath: string) {
    let signedIn = false
    const signIn = vi.fn(async () => {
      signedIn = true
      return { data: {} }
    })
    const magicLink = vi.fn(async () => ({ data: {} }))
    const rendered = renderPortal({
      initialPath,
      unauthenticated: true,
      authClient: createFakeAuthClient({
        signIn: { email: signIn, magicLink, passkey: signIn },
      }),
      iamHandlers: {
        getViewer: () => {
          if (!signedIn) {
            throw new ConnectError('sign in required', Code.Unauthenticated)
          }
          return DEFAULT_TEST_VIEWER
        },
      },
    })
    return { ...rendered, magicLink }
  }

  it('keeps the pairing link on the Forgot password link', async () => {
    renderSignedOut('/pair?code=482913&app=cinema')

    expect(
      await screen.findByRole('link', { name: 'Forgot password?' }),
    ).toHaveAttribute(
      'href',
      '/forgot-password?returnTo=%2Fpair%3Fcode%3D482913%26app%3Dcinema',
    )
  })

  it('returns to the approve page with the code filled in after password sign-in', async () => {
    const { router } = renderSignedOut('/pair?code=482913&app=cinema')

    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'user@example.com' },
    })
    expect(router.state.location.search).toEqual({
      returnTo: '/pair?code=482913&app=cinema',
    })
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), {
      target: { value: 'secret-password' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByLabelText('Pairing code')).toHaveValue('482913')
    expect(
      screen.getByRole('button', { name: 'Approve LumaVault Cinema' }),
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/pair')
    expect(router.state.location.search).toEqual({
      code: '482913',
      app: 'cinema',
    })
  })

  it('returns to the approve page with the code filled in after passkey sign-in', async () => {
    renderSignedOut('/pair?code=482913')

    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in with a passkey' }),
    )

    expect(await screen.findByLabelText('Pairing code')).toHaveValue('482913')
    expect(
      screen.getByRole('button', { name: 'Approve Apple TV' }),
    ).toBeInTheDocument()
  })

  it('sends a magic link that comes back to the approve page with the code', async () => {
    const { magicLink } = renderSignedOut('/pair?code=482913&app=cinema')

    fireEvent.click(await screen.findByRole('tab', { name: 'Magic link' }))
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'user@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send sign-in link' }))

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(magicLink).toHaveBeenCalledWith({
      email: 'user@example.com',
      callbackURL: 'http://localhost:3000/pair?code=482913&app=cinema',
      errorCallbackURL:
        'http://localhost:3000/login?returnTo=%2Fpair%3Fcode%3D482913%26app%3Dcinema',
    })
  })
})
