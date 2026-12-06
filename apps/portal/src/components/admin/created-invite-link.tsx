import { Button } from '@lumavault/ui/components/ui/button'
import { CopyLinkAlert } from '@lumavault/ui/components/ui/custom/copy-link-alert'
import { MailPlusIcon, XIcon } from 'lucide-react'

export interface CreatedInviteLinkProps {
  email: string
  url: string
  onDismiss: () => void
}

/** The one-time link for a new household invite, shown once with a way to put it away. */
export function CreatedInviteLink({
  email,
  url,
  onDismiss,
}: CreatedInviteLinkProps) {
  return (
    <div className="relative *:data-[slot=alert]:pr-9">
      <CopyLinkAlert
        icon={<MailPlusIcon />}
        title={`One-time invite link for ${email}`}
        description="This link was emailed and will not be shown again because the server only stores its hash. Copy it now if you want to share it directly."
        url={url}
        inputLabel="One-time household invite link"
        copiedMessage="Invite link copied."
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Dismiss invite link"
        className="absolute top-1.5 right-1.5 text-muted-foreground"
        onClick={onDismiss}
      >
        <XIcon />
      </Button>
    </div>
  )
}
