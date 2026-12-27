import { createFileRoute } from '@tanstack/react-router'
import { AuthCard } from '#/components/auth/auth-card'
import { ForgotPasswordForm } from '#/components/auth/forgot-password-form'

interface ForgotPasswordSearch {
  returnTo?: string
}

function ForgotPasswordPage() {
  const search = Route.useSearch()

  return (
    <AuthCard
      title="Reset your password"
      description="Enter your email address and we will send you a password reset link."
    >
      <ForgotPasswordForm returnTo={search.returnTo} />
    </AuthCard>
  )
}

export const Route = createFileRoute('/forgot-password')({
  // The login page checks returnTo before using it, so it is only passed along here.
  validateSearch: (search: Record<string, unknown>): ForgotPasswordSearch => ({
    returnTo: typeof search.returnTo === 'string' ? search.returnTo : undefined,
  }),
  component: ForgotPasswordPage,
})
