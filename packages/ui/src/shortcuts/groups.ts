import type { ShortcutAction } from './registry'

const FALLBACK_GROUP = 'Other'

/**
 * Buckets actions under their group headings. Groups in groupOrder come first
 * in that order, the rest follow in first-seen order, and empty groups are dropped.
 */
export function groupShortcutActions(
  actions: readonly ShortcutAction[],
  groupOrder: readonly string[],
): Array<[string, ShortcutAction[]]> {
  const groups = new Map<string, ShortcutAction[]>()
  for (const group of groupOrder) groups.set(group, [])
  for (const action of actions) {
    const group = action.group ?? FALLBACK_GROUP
    const list = groups.get(group) ?? []
    list.push(action)
    groups.set(group, list)
  }
  return [...groups.entries()].filter(([, list]) => list.length > 0)
}
