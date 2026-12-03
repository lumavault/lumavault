import {
  ActionButton,
  Layout,
  Note,
  Paragraph,
} from '#/email/components/layout.js'

export interface ResetPasswordEmailProps {
  url: string
}

export const resetPasswordSubject = () => 'Reset your LumaVault password'

export default function ResetPasswordEmail({ url }: ResetPasswordEmailProps) {
  return (
    <Layout
      preview="Reset your LumaVault password"
      heading="Reset your password"
    >
      <Paragraph>
        Use this link to choose a new password for your LumaVault account. It
        works once and expires soon.
      </Paragraph>
      <ActionButton href={url}>Reset password</ActionButton>
      <Note>
        If you did not ask to reset your password, you can ignore this email.
      </Note>
    </Layout>
  )
}

ResetPasswordEmail.PreviewProps = {
  url: 'http://localhost:3000/reset-password?token=preview',
} satisfies ResetPasswordEmailProps
