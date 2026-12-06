import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import { usePendingShortcut } from '#shortcuts'

/** A small corner chip shown after the first key of a sequence such as "g", until the second key or a timeout. */
export function PendingShortcutIndicator() {
  const pending = usePendingShortcut()

  // The live region stays mounted so screen readers announce text added to it.
  return (
    <div
      role="status"
      className="pointer-events-none fixed right-4 bottom-4 z-50"
    >
      {pending ? (
        <div className="flex items-center gap-2 rounded-lg border bg-popover/90 px-3 py-2 text-xs text-muted-foreground shadow-lg backdrop-blur animate-in fade-in-0 slide-in-from-bottom-2 duration-150">
          <ShortcutKeys keys={pending} announce />
          <span>then…</span>
        </div>
      ) : null}
    </div>
  )
}
