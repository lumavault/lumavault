import * as React from 'react'
import { act, renderHook } from '@testing-library/react'
import {
  SEARCH_DEBOUNCE_MS,
  useDebouncedSearch,
} from '#hooks/use-debounced-search'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function renderSearch(initialQuery = '') {
  const onQueryChange = vi.fn()
  const view = renderHook(() => {
    const [applied, setApplied] = React.useState(initialQuery)
    const search = useDebouncedSearch(applied, (next) => {
      onQueryChange(next)
      setApplied(next)
    })
    return { search, setApplied }
  })
  return { ...view, onQueryChange }
}

describe('useDebouncedSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends one trimmed query after typing pauses', () => {
    const { result, onQueryChange } = renderSearch()

    for (const text of ['d', 'du', 'dun', ' dune ']) {
      act(() => result.current.search.setDraft(text))
      act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1))
    }
    expect(onQueryChange).not.toHaveBeenCalled()

    act(() => vi.advanceTimersByTime(1))
    expect(onQueryChange).toHaveBeenCalledOnce()
    expect(onQueryChange).toHaveBeenCalledWith('dune')
    expect(result.current.search.draft).toBe(' dune ')
  })

  it('submits right away and does not send the same query twice', () => {
    const { result, onQueryChange } = renderSearch('dune')

    act(() => result.current.search.setDraft('dune '))
    act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
    expect(onQueryChange).not.toHaveBeenCalled()

    act(() => result.current.search.setDraft('bear'))
    act(() => result.current.search.submit())
    expect(onQueryChange).toHaveBeenCalledWith('bear')

    act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
    expect(onQueryChange).toHaveBeenCalledOnce()
  })

  it('clears the box and sends an empty query right away', () => {
    const { result, onQueryChange } = renderSearch('dune')

    act(() => result.current.search.clear())
    expect(result.current.search.draft).toBe('')
    expect(onQueryChange).toHaveBeenCalledWith('')
  })

  it('follows a query changed from elsewhere', () => {
    const { result, onQueryChange } = renderSearch('dune')

    act(() => result.current.setApplied('bear'))
    expect(result.current.search.draft).toBe('bear')

    act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
    expect(onQueryChange).not.toHaveBeenCalled()
  })
})
