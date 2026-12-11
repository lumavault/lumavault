// Shortcut strings look like "mod+k", "c", "?", "shift+enter" or a two-step
// sequence such as "g h". Steps are separated by spaces, keys inside a step by "+".
// "mod" is Command on Apple platforms and Control everywhere else.

export interface KeyCombo {
  key: string
  mod: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

export type KeySequence = readonly KeyCombo[]

const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  return: 'enter',
  space: ' ',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  del: 'delete',
  plus: '+',
}

export function parseShortcut(shortcut: string): KeySequence {
  return shortcut.trim().split(/\s+/).filter(Boolean).map(parseCombo)
}

function parseCombo(step: string): KeyCombo {
  // A trailing "+" means the plus key itself, as in "mod++".
  const parts = step.endsWith('++')
    ? [...step.slice(0, -2).split('+'), '+']
    : step.split('+')
  const combo: KeyCombo = {
    key: '',
    mod: false,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  }
  for (const raw of parts) {
    const part = raw.toLowerCase()
    if (part === 'mod') combo.mod = true
    else if (part === 'ctrl' || part === 'control') combo.ctrl = true
    else if (part === 'alt' || part === 'option') combo.alt = true
    else if (part === 'shift') combo.shift = true
    else if (part === 'meta' || part === 'cmd') combo.meta = true
    else combo.key = KEY_ALIASES[part] ?? part
  }
  return combo
}

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string }
  }
  const platform = nav.userAgentData?.platform ?? nav.platform ?? ''
  return /mac|iphone|ipad|ipod/i.test(platform)
}

export interface KeyboardEventLike {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  getModifierState?: (key: string) => boolean
}

function physicalKey(code: string | undefined): string | null {
  if (!code) return null
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter?.[1]) return letter[1].toLowerCase()
  return /^Digit([0-9])$/.exec(code)?.[1] ?? null
}

function eventKey(event: KeyboardEventLike, combo: KeyCombo): string {
  // Option on macOS rewrites letters (Option+G types a copyright sign), and
  // Cyrillic, Greek or Hebrew layouts type non-Latin letters, so both fall back
  // to the physical key. Latin layouts keep matching by the typed character.
  const nonLatin = event.key.length === 1 && event.key.charCodeAt(0) > 0x7f
  if (combo.alt || nonLatin) {
    const physical = physicalKey(event.code)
    if (physical) return physical
  }
  return event.key.toLowerCase()
}

// Digits and punctuation have no case, so the typed character already says
// which modifiers the layout needed to reach it.
function isLayoutSymbol(key: string): boolean {
  return key.length === 1 && key !== ' ' && key.toUpperCase() === key
}

export function matchesCombo(
  event: KeyboardEventLike,
  combo: KeyCombo,
  apple = isApplePlatform(),
): boolean {
  // Chrome autofill fires keydown events that carry no key.
  if (typeof event.key !== 'string') return false
  if (eventKey(event, combo) !== combo.key) return false

  const wantMeta = combo.meta || (combo.mod && apple)
  const wantCtrl = combo.ctrl || (combo.mod && !apple)
  // Layouts reach symbols with extra modifiers, such as Shift+7 for "/" on
  // German keyboards, Option+5 for "[" on a German Mac, or AltGr+8 on Windows,
  // where AltGr reports as Control plus Alt.
  const symbol =
    event.key.toLowerCase() === combo.key && isLayoutSymbol(combo.key)
  const altGraph = symbol && event.getModifierState?.('AltGraph') === true
  const ignoreCtrl = altGraph && !wantCtrl
  const ignoreAlt = symbol && !combo.alt && (apple || altGraph)
  const ignoreShift = symbol && !combo.shift

  if (event.metaKey !== wantMeta) return false
  if (!ignoreCtrl && event.ctrlKey !== wantCtrl) return false
  if (!ignoreAlt && event.altKey !== combo.alt) return false
  if (!ignoreShift && event.shiftKey !== combo.shift) return false
  return true
}

const APPLE_LABELS: Record<string, string> = {
  mod: '⌘',
  meta: '⌘',
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
}

const OTHER_LABELS: Record<string, string> = {
  mod: 'Ctrl',
  meta: 'Win',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
}

const KEY_LABELS: Record<string, string> = {
  enter: '↵',
  escape: 'Esc',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  backspace: '⌫',
  delete: 'Del',
  tab: 'Tab',
  ' ': 'Space',
}

function keyLabel(key: string): string {
  return KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key)
}

/** Turns a shortcut string into display labels, one array of keys per step. */
export function formatShortcut(
  shortcut: string,
  apple = isApplePlatform(),
): string[][] {
  const labels = apple ? APPLE_LABELS : OTHER_LABELS
  return parseShortcut(shortcut).map((combo) => {
    const keys: string[] = []
    if (combo.ctrl) keys.push(labels.ctrl ?? 'Ctrl')
    if (combo.mod) keys.push(labels.mod ?? 'Ctrl')
    if (combo.meta) keys.push(labels.meta ?? 'Meta')
    if (combo.alt) keys.push(labels.alt ?? 'Alt')
    if (combo.shift) keys.push(labels.shift ?? 'Shift')
    keys.push(keyLabel(combo.key))
    return keys
  })
}

/** A short plain-text form for tooltips and aria labels, such as "G then H" or "⌘K". */
export function describeShortcut(
  shortcut: string,
  apple = isApplePlatform(),
): string {
  return formatShortcut(shortcut, apple)
    .map((step) => step.join(apple ? '' : '+'))
    .join(' then ')
}

const EDITABLE_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'password',
  'number',
  'tel',
  'url',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
])

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target instanceof HTMLTextAreaElement) return !target.readOnly
  if (target instanceof HTMLSelectElement) return true
  if (target instanceof HTMLInputElement) {
    return EDITABLE_INPUT_TYPES.has(target.type) && !target.readOnly
  }
  return target.getAttribute('role') === 'textbox'
}

const ACTIVATABLE_SELECTOR =
  'button, a[href], summary, label, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="option"], [role="menuitem"]'

/** True when Enter or Space on this element already does something natively. */
export function isActivatableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return false
  return target.closest(ACTIVATABLE_SELECTOR) !== null
}

const POPUP_SCOPE_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

/**
 * True when focus sits inside a dialog, menu or listbox that has not opted in
 * to page shortcuts with a data-shortcut-scope attribute. Single-key shortcuts
 * would otherwise fight with typeahead and dialog forms.
 */
export function isInBlockingPopup(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return false
  const popup = target.closest(POPUP_SCOPE_SELECTOR)
  if (!popup) return false
  return !popup.closest('[data-shortcut-scope]')
}
