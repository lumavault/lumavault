import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import { useQuery } from '@lumavault/ui/rpc'
import { useRunShortcutAction } from '@lumavault/ui/shortcuts'
import { MailPlusIcon } from 'lucide-react'

import { INVITE_MEMBER_ACTION_ID } from './constants'

// Runs the same action as the C key, which jumps to the invite form further down the page.
export function InviteMemberButton() {
  const runAction = useRunShortcutAction()
  const membersQuery = useQuery(IamService.method.listMembers)
  const noSeats = membersQuery.data?.seatsRemaining === 0

  return (
    <Button
      type="button"
      size="sm"
      aria-keyshortcuts="C"
      disabled={noSeats}
      onClick={() => runAction(INVITE_MEMBER_ACTION_ID)}
    >
      <MailPlusIcon data-icon="inline-start" />
      Invite member
      {/* Mirrors the ShortcutButton keycap, which cannot run an action registered elsewhere. */}
      <ShortcutKeys
        keys="c"
        className="ml-1 hidden sm:inline-flex"
        kbdClassName="h-4 min-w-4 border-primary-foreground/25 bg-primary-foreground/15 text-primary-foreground shadow-none"
      />
    </Button>
  )
}
