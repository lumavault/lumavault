import * as React from 'react'
import { Alert, AlertDescription, AlertTitle } from '#components/ui/alert'
import { Button } from '#components/ui/button'
import { Input } from '#components/ui/input'
import { copyText } from '#lib/clipboard'
import { CheckIcon, CopyIcon, LinkIcon } from 'lucide-react'

interface CopyLinkAlertProps {
  title: React.ReactNode
  description: React.ReactNode
  url: string
  inputLabel: string
  icon?: React.ReactNode
  copiedMessage?: string
}

function CopyLinkAlert({
  title,
  description,
  url,
  inputLabel,
  icon,
  copiedMessage = 'Link copied.',
}: CopyLinkAlertProps) {
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    setCopied(false)
  }, [url])

  async function handleCopy() {
    if (await copyText(url, { success: copiedMessage })) setCopied(true)
  }

  return (
    <Alert>
      {icon ?? <LinkIcon />}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>{description}</span>
        <div className="flex items-center gap-2">
          <Input readOnly value={url} aria-label={inputLabel} />
          <Button
            type="button"
            variant="outline"
            size="sm"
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
      </AlertDescription>
    </Alert>
  )
}

export { CopyLinkAlert }
export type { CopyLinkAlertProps }
