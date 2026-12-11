import { toast } from 'sonner'

const COPY_FAILED_MESSAGE = 'Could not copy to clipboard.'

/**
 * Copies text and toasts the outcome, resolving true on success.
 * The await sits inside try because navigator.clipboard is undefined on plain http LAN hosts.
 */
export async function copyText(
  text: string,
  messages: { success: string; failure?: string },
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(messages.success)
    return true
  } catch {
    toast.error(messages.failure ?? COPY_FAILED_MESSAGE)
    return false
  }
}
