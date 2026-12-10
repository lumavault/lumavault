import { AuditAction } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  [AuditAction.UNSPECIFIED]: 'Unknown action',
  [AuditAction.INSTANCE_STORAGE_LIMIT_SET]: 'Instance storage limit set',
  [AuditAction.INSTANCE_LIBRARY_CAP_SET]: 'Shared library cap set',
  [AuditAction.SETUP_COMPLETE]: 'Setup completed',
  [AuditAction.HOUSEHOLD_INVITE_CREATE]: 'Household invite created',
  [AuditAction.HOUSEHOLD_INVITE_REVOKE]: 'Household invite revoked',
  [AuditAction.HOUSEHOLD_ALLOWANCE_UPDATE]: 'Household allowance changed',
  [AuditAction.MEMBER_INVITE_CREATE]: 'Member invited',
  [AuditAction.MEMBER_INVITE_CANCEL]: 'Member invite cancelled',
  [AuditAction.MEMBER_ROLE_UPDATE]: 'Member role changed',
  [AuditAction.MEMBER_OWNERSHIP_TRANSFER]: 'Ownership transferred',
  [AuditAction.API_KEY_CREATE]: 'API key created',
  [AuditAction.API_KEY_REVOKE]: 'API key revoked',
  [AuditAction.WORKER_RUN]: 'Worker run started',
  [AuditAction.USER_PASSWORD_SET]: 'Password set',
  [AuditAction.AUTH_SIGN_IN]: 'Signed in',
  [AuditAction.AUTH_SIGN_IN_FAILED]: 'Sign-in failed',
  [AuditAction.AUTH_MAGIC_LINK_REQUEST]: 'Sign-in link requested',
  [AuditAction.AUTH_PASSWORD_RESET_REQUEST]: 'Password reset requested',
  [AuditAction.AUTH_PASSWORD_RESET]: 'Password reset',
  [AuditAction.CINEMA_MEDIA_FILE_DELETE]: 'Cinema file deleted',
  [AuditAction.CINEMA_MEDIA_FILE_EVICT]: 'Cinema file evicted',
  [AuditAction.CINEMA_SOURCE_ADD]: 'Cinema source added',
  [AuditAction.CINEMA_SOURCE_ENABLE]: 'Cinema source toggled',
  [AuditAction.CINEMA_SOURCE_REMOVE]: 'Cinema source removed',
}

/** Every real action, for the action filter, in the order the labels are listed. */
export const AUDIT_ACTION_OPTIONS = Object.entries(AUDIT_ACTION_LABELS)
  .map(([value, label]) => ({ value: Number(value) as AuditAction, label }))
  .filter((o) => o.value !== AuditAction.UNSPECIFIED)
