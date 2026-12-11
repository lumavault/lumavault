import type * as React from 'react'

import {
  isActivatableTarget,
  isEditableTarget,
  isInBlockingPopup,
  matchesCombo,
  parseShortcut,
  type KeyCombo,
  type KeySequence,
} from './keys'

export interface ShortcutAction {
  /** Stable id, also used by runAction. */
  id: string
  /** Text shown in the command palette and the shortcut sheet. */
  label: string
  /** Heading the action is listed under, such as Navigation or Actions. */
  group?: string
  /** Shortcut string such as "c", "g h" or "mod+k". */
  keys?: string
  /** Extra words the command palette matches on. */
  keywords?: readonly string[]
  icon?: React.ComponentType<{ className?: string }>
  run: () => void
  /** Disabled actions neither fire nor show up. Defaults to true. */
  enabled?: boolean
  /** Keeps the action out of the command palette while its shortcut still works. */
  hidden?: boolean
  /** Lets the shortcut fire while focus is in a text field. */
  allowInInputs?: boolean
  /** Lets the shortcut fire while focus is in a dialog, menu or listbox. */
  allowInDialogs?: boolean
  /** Lets the shortcut fire again while the key is held down. */
  repeat?: boolean
  /**
   * Layer the action belongs to, such as a full-screen table view. Scoped actions
   * fire only while their layer is the innermost open one, and while any layer is
   * open, unscoped actions fire only if they allow dialogs.
   */
  scope?: string
}

interface Entry {
  order: number
  action: ShortcutAction
  sequence: KeySequence
}

const MODIFIER_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'CapsLock',
])
const SEQUENCE_TIMEOUT_MS = 1200
const EMPTY: readonly ShortcutAction[] = []

function sameCombo(a: KeyCombo, b: KeyCombo): boolean {
  return (
    a.key === b.key &&
    a.mod === b.mod &&
    a.ctrl === b.ctrl &&
    a.alt === b.alt &&
    a.shift === b.shift &&
    a.meta === b.meta
  )
}

function displayChanged(a: ShortcutAction, b: ShortcutAction): boolean {
  return (
    a.label !== b.label ||
    a.group !== b.group ||
    a.keys !== b.keys ||
    a.icon !== b.icon ||
    a.enabled !== b.enabled ||
    a.hidden !== b.hidden ||
    (a.keywords ?? EMPTY).join('|') !== (b.keywords ?? EMPTY).join('|')
  )
}

/**
 * Holds every mounted action and turns key presses into action runs. When two
 * actions share a shortcut, the one registered last wins, so an overlay can
 * take over keys from the page underneath it while it is open.
 */
export class ShortcutRegistry {
  private entries = new Map<number, Entry>()
  private nextToken = 1
  private nextOrder = 1
  private listeners = new Set<() => void>()
  private snapshot: readonly ShortcutAction[] = EMPTY
  private pendingPrefix: KeyCombo | null = null
  private pendingKeys: string | null = null
  private pendingTimer: ReturnType<typeof setTimeout> | null = null
  private scopes: { token: number; scope: string }[] = []

  register(action: ShortcutAction): number {
    const token = this.nextToken++
    this.entries.set(token, {
      order: this.nextOrder++,
      action,
      sequence: action.keys ? parseShortcut(action.keys) : [],
    })
    this.emit()
    return token
  }

  update(token: number, action: ShortcutAction): void {
    const entry = this.entries.get(token)
    if (!entry) return
    const changed = displayChanged(entry.action, action)
    if (entry.action.keys !== action.keys) {
      entry.sequence = action.keys ? parseShortcut(action.keys) : []
    }
    entry.action = action
    if (changed) this.emit()
  }

  unregister(token: number): void {
    if (this.entries.delete(token)) this.emit()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getActions = (): readonly ShortcutAction[] => this.snapshot

  getPendingKeys = (): string | null => this.pendingKeys

  /** Opens a layer that takes over the keyboard until its token is popped. */
  pushScope(scope: string): number {
    const token = this.nextToken++
    this.scopes.push({ token, scope })
    this.clearPending()
    return token
  }

  popScope(token: number): void {
    this.scopes = this.scopes.filter((layer) => layer.token !== token)
    this.clearPending()
  }

  private inActiveScope(action: ShortcutAction): boolean {
    const active = this.scopes.at(-1)?.scope
    if (active === undefined) return action.scope === undefined
    return (
      action.scope === active ||
      (action.scope === undefined && action.allowInDialogs === true)
    )
  }

  run(id: string): boolean {
    const entry = this.byPriority().find(
      (item) => item.action.id === id && item.action.enabled !== false,
    )
    if (!entry) return false
    entry.action.run()
    return true
  }

  handleKeyDown = (event: KeyboardEvent): void => {
    // Chrome autofill fires keydown events that carry no key.
    if (typeof event.key !== 'string') return
    if (event.defaultPrevented || event.isComposing) return
    if (MODIFIER_KEYS.has(event.key)) return

    // Leave Enter and Space to buttons, links and other controls that use them.
    if (
      (event.key === 'Enter' || event.key === ' ') &&
      isActivatableTarget(event.target)
    ) {
      return
    }

    const editable = isEditableTarget(event.target)
    const inPopup = isInBlockingPopup(event.target)
    const candidates = this.byPriority().filter(
      (entry) =>
        entry.action.enabled !== false &&
        entry.sequence.length > 0 &&
        this.inActiveScope(entry.action) &&
        (!editable || entry.action.allowInInputs === true) &&
        (!inPopup || entry.action.allowInDialogs === true) &&
        (!event.repeat || entry.action.repeat === true),
    )

    const prefix = this.pendingPrefix
    if (prefix) {
      this.clearPending()
      const completed = candidates.find((entry) => {
        const [first, second] = entry.sequence
        return (
          entry.sequence.length === 2 &&
          first !== undefined &&
          second !== undefined &&
          sameCombo(first, prefix) &&
          matchesCombo(event, second)
        )
      })
      if (completed) {
        event.preventDefault()
        completed.action.run()
        return
      }
      // A plain key after a prefix ends the sequence; it must not also fire as its own shortcut.
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        return
      }
    }

    const single = candidates.find((entry) => {
      const [first] = entry.sequence
      return (
        entry.sequence.length === 1 &&
        first !== undefined &&
        matchesCombo(event, first)
      )
    })
    if (single) {
      event.preventDefault()
      single.action.run()
      return
    }

    const starter = candidates.find((entry) => {
      const [first] = entry.sequence
      return (
        entry.sequence.length === 2 &&
        first !== undefined &&
        matchesCombo(event, first)
      )
    })
    const starterCombo = starter?.sequence[0]
    if (starter && starterCombo) {
      event.preventDefault()
      this.setPending(
        starterCombo,
        starter.action.keys?.trim().split(/\s+/)[0] ?? '',
      )
    }
  }

  dispose(): void {
    this.clearPending()
    this.listeners.clear()
  }

  private byPriority(): Entry[] {
    return [...this.entries.values()].sort((a, b) => b.order - a.order)
  }

  private setPending(combo: KeyCombo, keys: string): void {
    this.clearPending(false)
    this.pendingPrefix = combo
    this.pendingKeys = keys
    this.pendingTimer = setTimeout(
      () => this.clearPending(),
      SEQUENCE_TIMEOUT_MS,
    )
    this.notify()
  }

  private clearPending(notify = true): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer)
    this.pendingTimer = null
    const hadPending = this.pendingKeys !== null
    this.pendingPrefix = null
    this.pendingKeys = null
    if (notify && hadPending) this.notify()
  }

  private emit(): void {
    this.snapshot = [...this.entries.values()]
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.action)
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
