import { mapResetPasswordUrlError } from '@lumavault/ui/auth'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { AuthCard } from '#/components/auth/auth-card'
import { ResetPasswordForm } from '#/components/auth/reset-password-form'

interface ResetPasswordSearch {
  token?: string
  error?: string
}

function ResetPasswordPage() {
  const search = Route.useSearch()
  const router = useRouter()
  const urlError = mapResetPasswordUrlError(search.error)

  return (
    <AuthCard
      title="Set a new password"
      description="Choose a new password for your LumaVault account."
    >
      <ResetPasswordForm
        token={search.token}
        urlError={urlError}
        onSuccess={() =>
          router.navigate({
            to: '/login',
            search: { notice: 'password-reset' },
            replace: true,
          })
        }
      />
    </AuthCard>
  )
}

export const Route = createFileRoute('/reset-password')({
  validateSearch: (search: Record<string, unknown>): ResetPasswordSearch => ({
    token: typeof search.token === 'string' ? search.token : undefined,
    error: typeof search.error === 'string' ? search.error : undefined,
  }),
  component: ResetPasswordPage,
})
