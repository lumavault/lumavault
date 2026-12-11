import { groupShortcutActions, type ShortcutAction } from '#shortcuts'
import { describe, expect, it } from 'vitest'

function action(id: string, group?: string): ShortcutAction {
  return { id, label: id, group, run: () => {} }
}

describe('groupShortcutActions', () => {
  it('lists ordered groups first, then the rest, and drops empty ones', () => {
    const grouped = groupShortcutActions(
      [action('a', 'Navigation'), action('b'), action('c', 'Actions')],
      ['Actions', 'Help', 'Navigation'],
    )
    expect(
      grouped.map(([group, items]) => [group, items.map((i) => i.id)]),
    ).toEqual([
      ['Actions', ['c']],
      ['Navigation', ['a']],
      ['Other', ['b']],
    ])
  })
})
