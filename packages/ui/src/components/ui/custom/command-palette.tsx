import * as React from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '#components/ui/command'
import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog'
import { Kbd } from '#components/ui/kbd'
import {
  groupShortcutActions,
  useRunShortcutAction,
  useShortcutAction,
  useShortcutActions,
} from '#shortcuts'
import { CornerDownLeftIcon } from 'lucide-react'

export const COMMAND_PALETTE_ACTION_ID = 'command-palette.toggle'

export interface CommandPaletteProps {
  /** Group headings in display order. Groups not listed follow in first-seen order. */
  groupOrder?: readonly string[]
  placeholder?: string
  /** Shortcut that toggles the palette. */
  keys?: string
}

/**
 * A Cmd+K palette that lists every mounted, visible action. Pages add entries by
 * calling useShortcutAction, so the palette always matches what the page can do.
 */
export function CommandPalette({
  groupOrder = [],
  placeholder = 'Type a command or search…',
  keys = 'mod+k',
}: CommandPaletteProps) {
  const [open, setOpen] = React.useState(false)
  const pendingRun = React.useRef<string | null>(null)
  const actions = useShortcutActions()
  const runAction = useRunShortcutAction()

  useShortcutAction({
    id: COMMAND_PALETTE_ACTION_ID,
    label: 'Open command palette',
    group: 'Help',
    keys,
    hidden: true,
    allowInInputs: true,
    allowInDialogs: true,
    run: () => {
      // A pick waits only while the palette is closing, so this press reopens it.
      // Drop the pick, or it would run on the next ordinary close.
      pendingRun.current = null
      setOpen((value) => !value)
    },
  })

  const visible = React.useMemo(
    () =>
      actions.filter(
        (action) =>
          action.enabled !== false &&
          action.hidden !== true &&
          action.id !== COMMAND_PALETTE_ACTION_ID,
      ),
    [actions],
  )
  const grouped = React.useMemo(
    () => groupShortcutActions(visible, groupOrder),
    [visible, groupOrder],
  )

  function choose(id: string) {
    // Run after the palette has fully closed so a dialog the action opens keeps focus.
    pendingRun.current = id
    setOpen(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return
        const id = pendingRun.current
        pendingRun.current = null
        if (id) runAction(id)
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="command-palette top-[18%] translate-y-0 overflow-hidden rounded-xl! p-0 sm:max-w-xl"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Command palette</DialogTitle>
          <DialogDescription>
            Search for a page or an action to run.
          </DialogDescription>
        </DialogHeader>
        <Command loop>
          <CommandInput placeholder={placeholder} />
          <CommandList className="max-h-[min(24rem,60vh)]">
            <CommandEmpty>Nothing matches that.</CommandEmpty>
            {grouped.map(([group, items]) => (
              <CommandGroup key={group} heading={group}>
                {items.map((action) => (
                  <CommandItem
                    key={action.id}
                    value={action.id}
                    keywords={[
                      action.label,
                      action.group ?? '',
                      ...(action.keywords ?? []),
                    ]}
                    onSelect={() => choose(action.id)}
                  >
                    {action.icon ? (
                      <action.icon className="text-muted-foreground" />
                    ) : null}
                    <span className="truncate">{action.label}</span>
                    {action.keys ? (
                      <CommandShortcut className="tracking-normal">
                        <ShortcutKeys keys={action.keys} />
                      </CommandShortcut>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
          <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-[0.625rem] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Kbd aria-hidden>↑</Kbd>
              <Kbd aria-hidden>↓</Kbd>
              to move
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd aria-hidden>
                <CornerDownLeftIcon />
              </Kbd>
              to run
              <Kbd aria-hidden className="ml-2">
                Esc
              </Kbd>
              to close
            </span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
