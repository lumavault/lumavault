import {
  describeShortcut,
  formatShortcut,
  isEditableTarget,
  matchesCombo,
  parseShortcut,
} from '#shortcuts'
import { describe, expect, it } from 'vitest'

function keyEvent(
  key: string,
  modifiers: Partial<{
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
    code: string
    altGraph: boolean
  }> = {},
) {
  return {
    key,
    code: modifiers.code,
    metaKey: modifiers.metaKey ?? false,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
    getModifierState: (name: string) =>
      name === 'AltGraph' && modifiers.altGraph === true,
  }
}

function combo(shortcut: string) {
  const [first] = parseShortcut(shortcut)
  if (!first) throw new Error('parse failed')
  return first
}

describe('parseShortcut', () => {
  it('splits sequences on spaces and combos on plus signs', () => {
    const [first, second] = parseShortcut('g h')
    expect(first?.key).toBe('g')
    expect(second?.key).toBe('h')

    const [combo] = parseShortcut('mod+shift+K')
    expect(combo).toMatchObject({ key: 'k', mod: true, shift: true })
  })

  it('understands aliases and the plus key itself', () => {
    expect(parseShortcut('esc')[0]?.key).toBe('escape')
    expect(parseShortcut('mod++')[0]).toMatchObject({ key: '+', mod: true })
  })
})

describe('matchesCombo', () => {
  const [modK] = parseShortcut('mod+k')

  it('maps mod to Command on Apple platforms and Control elsewhere', () => {
    if (!modK) throw new Error('parse failed')
    expect(matchesCombo(keyEvent('k', { metaKey: true }), modK, true)).toBe(
      true,
    )
    expect(matchesCombo(keyEvent('k', { ctrlKey: true }), modK, true)).toBe(
      false,
    )
    expect(matchesCombo(keyEvent('k', { ctrlKey: true }), modK, false)).toBe(
      true,
    )
  })

  it('requires exact modifiers for letters but ignores Shift for shifted symbols', () => {
    const [c] = parseShortcut('c')
    const [question] = parseShortcut('?')
    if (!c || !question) throw new Error('parse failed')
    expect(matchesCombo(keyEvent('c'), c)).toBe(true)
    expect(matchesCombo(keyEvent('C', { shiftKey: true }), c)).toBe(false)
    expect(matchesCombo(keyEvent('?', { shiftKey: true }), question)).toBe(true)
  })

  it('falls back to the physical key when Alt rewrites the character', () => {
    const [altG] = parseShortcut('alt+g')
    if (!altG) throw new Error('parse failed')
    expect(
      matchesCombo(keyEvent('©', { altKey: true, code: 'KeyG' }), altG),
    ).toBe(true)
  })

  it('ignores keydown events without a key, as Chrome autofill sends them', () => {
    const event = new Event('keydown') as unknown as KeyboardEvent
    expect(matchesCombo(event, combo('mod+k'))).toBe(false)
  })

  it('matches symbols and digits however the layout reaches them', () => {
    // German "/" is Shift+7, and AZERTY digits need Shift.
    expect(
      matchesCombo(
        keyEvent('/', { shiftKey: true, code: 'Digit7' }),
        combo('/'),
        false,
      ),
    ).toBe(true)
    expect(
      matchesCombo(
        keyEvent('1', { shiftKey: true, code: 'Digit1' }),
        combo('1'),
        false,
      ),
    ).toBe(true)
    // German "[" is Option+5 on a Mac and AltGr+8 on Windows.
    expect(
      matchesCombo(
        keyEvent('[', { altKey: true, code: 'Digit5' }),
        combo('['),
        true,
      ),
    ).toBe(true)
    expect(
      matchesCombo(
        keyEvent('[', {
          altKey: true,
          ctrlKey: true,
          altGraph: true,
          code: 'Digit8',
        }),
        combo('['),
        false,
      ),
    ).toBe(true)
  })

  it('still tells modified symbols apart from plain ones', () => {
    expect(
      matchesCombo(keyEvent('/', { ctrlKey: true }), combo('/'), false),
    ).toBe(false)
    expect(
      matchesCombo(keyEvent('[', { altKey: true }), combo('['), false),
    ).toBe(false)
    // Option+1 types an inverted exclamation mark on a US Mac, not a digit.
    expect(
      matchesCombo(
        keyEvent('¡', { altKey: true, code: 'Digit1' }),
        combo('1'),
        true,
      ),
    ).toBe(false)
  })

  it('falls back to the physical key on non-Latin layouts', () => {
    expect(
      matchesCombo(keyEvent('п', { code: 'KeyG' }), combo('g'), false),
    ).toBe(true)
    expect(
      matchesCombo(
        keyEvent('П', { shiftKey: true, code: 'KeyG' }),
        combo('g'),
        false,
      ),
    ).toBe(false)
    expect(
      matchesCombo(
        keyEvent('л', { ctrlKey: true, code: 'KeyK' }),
        combo('mod+k'),
        false,
      ),
    ).toBe(true)
  })
})

describe('formatShortcut', () => {
  it('uses symbols on Apple platforms and words elsewhere', () => {
    expect(formatShortcut('mod+k', true)).toEqual([['⌘', 'K']])
    expect(formatShortcut('mod+k', false)).toEqual([['Ctrl', 'K']])
    expect(formatShortcut('g h', true)).toEqual([['G'], ['H']])
    expect(describeShortcut('g h', true)).toBe('G then H')
    expect(describeShortcut('mod+enter', false)).toBe('Ctrl+↵')
  })
})

describe('isEditableTarget', () => {
  it('treats text inputs as editable and checkboxes as not', () => {
    const text = document.createElement('input')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const area = document.createElement('textarea')
    expect(isEditableTarget(text)).toBe(true)
    expect(isEditableTarget(checkbox)).toBe(false)
    expect(isEditableTarget(area)).toBe(true)
    expect(isEditableTarget(document.createElement('div'))).toBe(false)
  })
})
