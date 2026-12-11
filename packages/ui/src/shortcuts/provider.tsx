import * as React from 'react'

import { ShortcutRegistry, type ShortcutAction } from './registry'

const ShortcutsContext = React.createContext<ShortcutRegistry | null>(null)

const NO_ACTIONS: readonly ShortcutAction[] = []
const noopSubscribe = () => () => {}

export interface ShortcutsProviderProps {
  children: React.ReactNode
}

/** Owns the action registry and listens for shortcuts on the window. */
export function ShortcutsProvider({ children }: ShortcutsProviderProps) {
  const [registry] = React.useState(() => new ShortcutRegistry())

  React.useEffect(() => {
    window.addEventListener('keydown', registry.handleKeyDown)
    return () => {
      window.removeEventListener('keydown', registry.handleKeyDown)
      registry.dispose()
    }
  }, [registry])

  return (
    <ShortcutsContext.Provider value={registry}>
      {children}
    </ShortcutsContext.Provider>
  )
}

/**
 * Registers an action for as long as the calling component is mounted. Pass
 * null or false to register nothing. Without a ShortcutsProvider above it this
 * does nothing, so shared components can call it unconditionally.
 */
export function useShortcutAction(
  action: ShortcutAction | null | false | undefined,
): void {
  const registry = React.useContext(ShortcutsContext)
  const tokenRef = React.useRef<number | null>(null)
  const latest = React.useRef(action)
  const id = action ? action.id : null

  React.useLayoutEffect(() => {
    latest.current = action
  })

  React.useLayoutEffect(() => {
    const current = latest.current
    if (!registry || !current || id === null) return
    const token = registry.register(current)
    tokenRef.current = token
    return () => {
      registry.unregister(token)
      tokenRef.current = null
    }
  }, [registry, id])

  React.useLayoutEffect(() => {
    if (!registry || !action || tokenRef.current === null) return
    registry.update(tokenRef.current, action)
  })
}

/**
 * While active, makes this layer the innermost one: only actions with the same
 * scope, plus unscoped actions that allow dialogs, respond to keys.
 */
export function useShortcutScope(
  scope: string | null | false | undefined,
): void {
  const registry = React.useContext(ShortcutsContext)

  React.useLayoutEffect(() => {
    if (!registry || !scope) return
    const token = registry.pushScope(scope)
    return () => registry.popScope(token)
  }, [registry, scope])
}

/** Registers one action while mounted. Handy for lists, where hooks cannot be called in a loop. */
export function ShortcutRegistration(action: ShortcutAction): null {
  useShortcutAction(action)
  return null
}

/** Every mounted action, in registration order, including disabled and hidden ones. */
export function useShortcutActions(): readonly ShortcutAction[] {
  const registry = React.useContext(ShortcutsContext)
  return React.useSyncExternalStore(
    registry?.subscribe ?? noopSubscribe,
    registry?.getActions ?? (() => NO_ACTIONS),
    () => NO_ACTIONS,
  )
}

/** The first key of a sequence that is waiting for its second key, such as "g". */
export function usePendingShortcut(): string | null {
  const registry = React.useContext(ShortcutsContext)
  return React.useSyncExternalStore(
    registry?.subscribe ?? noopSubscribe,
    registry?.getPendingKeys ?? (() => null),
    () => null,
  )
}

/** Returns a function that runs a mounted action by id and reports whether one ran. */
export function useRunShortcutAction(): (id: string) => boolean {
  const registry = React.useContext(ShortcutsContext)
  return React.useCallback(
    (id: string) => registry?.run(id) ?? false,
    [registry],
  )
}
