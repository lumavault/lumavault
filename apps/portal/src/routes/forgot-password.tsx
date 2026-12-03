import { createFileRoute } from '@tanstack/react-router'
import { AuthCard } from '#/components/auth/auth-card'
import { ForgotPasswordForm } from '#/components/auth/forgot-password-form'

function ForgotPasswordPage() {
  return (
    <AuthCard
      title="Reset your password"
      description="Enter your email address and we will send you a password reset link."
    >
      <ForgotPasswordForm />
    </AuthCard>
  )
}

export const Route = createFileRoute('/forgot-password')({
  component: ForgotPasswordPage,
})
