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
import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon } from 'lucide-react'
import { toast } from 'sonner'

const MASKED_KEY = '•'.repeat(24)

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
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Your new API key</DialogTitle>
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

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(apiKey)
      setCopied(true)
      toast.success('API key copied.')
    } catch {
      toast.error('Could not copy to clipboard. Copy the key by hand.')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <StatusAlert
        variant="destructive"
        description="Store this key somewhere safe. It will not be shown again."
      />
      <div className="flex items-center gap-2">
        <div
          aria-label="API key"
          className="bg-muted min-h-9 flex-1 rounded-md px-3 py-2 font-mono text-sm break-all"
        >
          {visible ? apiKey : MASKED_KEY}
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={visible ? 'Hide API key' : 'Show API key'}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Copy API key"
          onClick={() => void handleCopy()}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </div>
  )
}
