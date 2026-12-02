export {
  AuthProvider,
  useAuthClient,
  useAuthConfig,
  type AuthClient,
} from './client'
export {
  mapAuthError,
  mapMagicLinkUrlError,
  mapResetPasswordUrlError,
} from './errors'
export { useRefreshViewer, useSignOut } from './hooks'
export {
  buildPortalLoginUrl,
  isSameOriginReturnUrl,
  validateReturnUrl,
} from './return-url'
export { AuthGuard } from './route-guard'
export {
  changePasswordSchema,
  emailSchema,
  forgotPasswordSchema,
  magicLinkSchema,
  passwordSchema,
  resetPasswordSchema,
  signInPasswordSchema,
  signUpPasswordSchema,
} from './schemas'
