import * as React from 'react'
import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog'
import {
  groupShortcutActions,
  useShortcutAction,
  useShortcutActions,
} from '#shortcuts'
import { KeyboardIcon } from 'lucide-react'

export const SHORTCUTS_DIALOG_ACTION_ID = 'shortcuts-dialog.open'

export interface ShortcutsDialogProps {
  /** Group headings in display order. Groups not listed follow in first-seen order. */
  groupOrder?: readonly string[]
  keys?: string
}

/** A cheat sheet of every shortcut that works on the current page, opened with "?". */
export function ShortcutsDialog({
  groupOrder = [],
  keys = '?',
}: ShortcutsDialogProps) {
  const [open, setOpen] = React.useState(false)
  const actions = useShortcutActions()

  useShortcutAction({
    id: SHORTCUTS_DIALOG_ACTION_ID,
    label: 'Keyboard shortcuts',
    group: 'Help',
    keys,
    icon: KeyboardIcon,
    keywords: ['help', 'keys', 'hotkeys', 'cheat sheet'],
    run: () => setOpen(true),
  })

  const groups = React.useMemo(() => {
    const seen = new Set<string>()
    const listed = actions.filter((action) => {
      if (!action.keys || action.enabled === false) return false
      // Several tables can register the same row keys; list each key once.
      const dedupeKey = `${action.group ?? ''}|${action.label}|${action.keys}`
      if (seen.has(dedupeKey)) return false
      seen.add(dedupeKey)
      return true
    })
    return groupShortcutActions(listed, groupOrder)
  }, [actions, groupOrder])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyboardIcon className="size-4 text-primary" />
            Keyboard shortcuts
          </DialogTitle>
          <DialogDescription>
            Shortcuts that work on this page. Single keys are ignored while you
            type in a field.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {groups.map(([group, items]) => (
            <section key={group} className="flex flex-col gap-1.5">
              <h3 className="text-[0.625rem] font-semibold tracking-wider text-muted-foreground uppercase">
                {group}
              </h3>
              <ul className="flex flex-col">
                {items.map((action) => (
                  <li
                    key={`${action.id}-${action.keys}`}
                    className="flex items-center justify-between gap-4 border-b border-dashed border-border/60 py-1.5 last:border-0"
                  >
                    <span className="truncate">{action.label}</span>
                    {action.keys ? (
                      <ShortcutKeys keys={action.keys} announce />
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
