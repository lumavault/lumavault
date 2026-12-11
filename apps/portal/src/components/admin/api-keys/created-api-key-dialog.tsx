import * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { copyText } from '@lumavault/ui/lib/clipboard'
import { COPIED_RESET_MS } from '#/components/admin/constants'
import { DialogIconTitle } from '#/components/admin/dialog-icon-title'
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
} from 'lucide-react'

const MASK_LENGTH = 24

// The lvk_ prefix and short id are already public in the key list, so only the secret is masked.
const KEY_PREFIX = /^(lvk_[^_]+_)/

function maskKey(apiKey: string): string {
  const prefix = KEY_PREFIX.exec(apiKey)?.[1] ?? ''
  return `${prefix}${'•'.repeat(MASK_LENGTH)}`
}

export interface CreatedApiKeyDialogProps {
  apiKey: string | null
  onClose: () => void
}

export function CreatedApiKeyDialog({
  apiKey,
  onClose,
}: CreatedApiKeyDialogProps) {
  return (
    <Dialog
      open={apiKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogIconTitle icon={KeyRoundIcon} tone="success">
            <DialogTitle>Your new API key</DialogTitle>
          </DialogIconTitle>
          <DialogDescription>
            Use it in the x-api-key header. It acts as you.
          </DialogDescription>
        </DialogHeader>
        {apiKey ? <CreatedApiKeyValue key={apiKey} apiKey={apiKey} /> : null}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CreatedApiKeyValue({ apiKey }: { apiKey: string }) {
  const [visible, setVisible] = React.useState(false)
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), COPIED_RESET_MS)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function handleCopy() {
    const ok = await copyText(apiKey, {
      success: 'API key copied.',
      failure: 'Could not copy to clipboard. Copy the key by hand.',
    })
    if (ok) setCopied(true)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1.5 rounded-lg border bg-muted/40 py-1 pr-1 pl-3 has-[button:focus-visible]:border-ring">
        <div
          aria-label="API key"
          className="min-h-7 flex-1 py-1 font-mono text-xs break-all select-all"
        >
          {visible ? apiKey : maskKey(apiKey)}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={visible ? 'Hide API key' : 'Show API key'}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
        <Button
          type="button"
          variant={copied ? 'outline' : 'default'}
          aria-label="Copy API key"
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <CheckIcon data-icon="inline-start" />
          ) : (
            <CopyIcon data-icon="inline-start" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <StatusAlert
        variant="warning"
        description="Store this key somewhere safe. It will not be shown again."
      />
    </div>
  )
}
