import * as React from 'react'
import { Button } from '#components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip'
import { cn } from '#lib/utils'
import { Rows2Icon, Rows3Icon, Rows4Icon } from 'lucide-react'

import { DEFAULT_DENSITY, DENSITY_STORAGE_KEY } from './constants'

export type DataTableDensity = 'compact' | 'comfortable' | 'spacious'

const DENSITIES: ReadonlyArray<{
  value: DataTableDensity
  label: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { value: 'compact', label: 'Compact rows', icon: Rows4Icon },
  { value: 'comfortable', label: 'Comfortable rows', icon: Rows3Icon },
  { value: 'spacious', label: 'Spacious rows', icon: Rows2Icon },
]

function isDensity(value: unknown): value is DataTableDensity {
  return DENSITIES.some((item) => item.value === value)
}

function readDensity(): DataTableDensity {
  try {
    const stored = window.localStorage.getItem(DENSITY_STORAGE_KEY)
    return isDensity(stored) ? stored : DEFAULT_DENSITY
  } catch {
    return DEFAULT_DENSITY
  }
}

/** Row density for the maximized view, remembered in this browser across tables. */
export function useDataTableDensity(): [
  DataTableDensity,
  (density: DataTableDensity) => void,
] {
  const [density, setDensity] = React.useState<DataTableDensity>(readDensity)
  const update = React.useCallback((next: DataTableDensity) => {
    setDensity(next)
    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, next)
    } catch {
      // Storage can be blocked; the choice still applies until the view closes.
    }
  }, [])
  return [density, update]
}

export interface DataTableDensityToggleProps {
  value: DataTableDensity
  onValueChange: (density: DataTableDensity) => void
}

export function DataTableDensityToggle({
  value,
  onValueChange,
}: DataTableDensityToggleProps) {
  // Toggle buttons rather than radios: radios promise arrow-key moves, and the
  // view already uses the arrow keys to move between rows.
  return (
    <div
      role="group"
      aria-label="Row density"
      className="inline-flex h-7 items-center rounded-md border bg-muted/40 p-0.5"
    >
      {DENSITIES.map((item) => {
        const checked = item.value === value
        return (
          <Tooltip key={item.value}>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  aria-pressed={checked}
                  aria-label={item.label}
                  variant="ghost"
                  size="icon-sm"
                  className={cn(
                    'size-5.5 text-muted-foreground',
                    checked &&
                      'bg-background text-foreground shadow-xs hover:bg-background',
                  )}
                  onClick={() => onValueChange(item.value)}
                />
              }
            >
              <item.icon />
            </TooltipTrigger>
            <TooltipContent>{item.label}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
