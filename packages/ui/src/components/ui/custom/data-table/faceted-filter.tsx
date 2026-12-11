import type * as React from 'react'
import type { RowData } from '@tanstack/react-table'
import { Badge } from '#components/ui/badge'
import { Button } from '#components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '#components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover'
import { Separator } from '#components/ui/separator'
import { cn } from '#lib/utils'
import { CheckIcon, PlusCircleIcon } from 'lucide-react'

import type { DataTableColumn } from './features'

export interface DataTableFacetedFilterOption {
  label: string
  value: string
  icon?: React.ComponentType<{ className?: string }>
}

export interface DataTableFacetedFilterProps<
  TData extends RowData,
  TValue = unknown,
> {
  column?: DataTableColumn<TData, TValue>
  title: string
  options: readonly DataTableFacetedFilterOption[]
  /** Trigger size, so it can line up with the controls beside it. */
  size?: 'sm' | 'default'
}

export function DataTableFacetedFilter<
  TData extends RowData,
  TValue = unknown,
>({
  column,
  title,
  options,
  size = 'sm',
}: DataTableFacetedFilterProps<TData, TValue>) {
  // Facets key on raw cell values, while options and filters use strings, so true matches "true".
  const counts = new Map<string, number>()
  for (const [value, count] of column?.getFacetedUniqueValues() ?? []) {
    const key = String(value)
    counts.set(key, (counts.get(key) ?? 0) + count)
  }
  const rawFilterValue = column?.getFilterValue()
  const selectedValues = new Set(
    Array.isArray(rawFilterValue) ? (rawFilterValue as string[]) : [],
  )

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size={size}
            className="border-dashed"
          />
        }
      >
        <PlusCircleIcon data-icon="inline-start" />
        {title}
        {selectedValues.size > 0 ? (
          <>
            <Separator orientation="vertical" className="mx-1 h-3.5" />
            <Badge
              variant="secondary"
              className="rounded-sm px-1 font-normal lg:hidden"
            >
              {selectedValues.size}
            </Badge>
            <div className="hidden items-center gap-1 lg:flex">
              {selectedValues.size > 2 ? (
                <Badge
                  variant="secondary"
                  className="rounded-sm px-1 font-normal"
                >
                  {selectedValues.size} selected
                </Badge>
              ) : (
                options
                  .filter((option) => selectedValues.has(option.value))
                  .map((option) => (
                    <Badge
                      variant="secondary"
                      key={option.value}
                      className="rounded-sm px-1 font-normal"
                    >
                      {option.label}
                    </Badge>
                  ))
              )}
            </div>
          </>
        ) : null}
      </PopoverTrigger>
      <PopoverContent className="w-56 p-0" align="start">
        <Command>
          <CommandInput placeholder={title} />
          <CommandList>
            <CommandEmpty>No results found.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const isSelected = selectedValues.has(option.value)
                const count = counts.get(option.value)

                return (
                  <CommandItem
                    key={option.value}
                    value={`${option.label} ${option.value}`}
                    className="[&>svg:last-child]:hidden"
                    onSelect={() => {
                      const next = new Set(selectedValues)
                      if (isSelected) {
                        next.delete(option.value)
                      } else {
                        next.add(option.value)
                      }
                      const filterValues = Array.from(next)
                      column?.setFilterValue(
                        filterValues.length > 0 ? filterValues : undefined,
                      )
                    }}
                  >
                    <div
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded-sm border border-primary',
                        isSelected
                          ? 'bg-primary text-primary-foreground'
                          : 'opacity-50 [&_svg]:invisible',
                      )}
                    >
                      <CheckIcon className="size-3" />
                    </div>
                    {option.icon ? (
                      <option.icon className="size-3.5 text-muted-foreground" />
                    ) : null}
                    <span className="truncate">{option.label}</span>
                    {count !== undefined ? (
                      <CommandShortcut className="font-mono tracking-normal">
                        {count}
                      </CommandShortcut>
                    ) : null}
                  </CommandItem>
                )
              })}
            </CommandGroup>
            {selectedValues.size > 0 ? (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    onSelect={() => column?.setFilterValue(undefined)}
                    className="justify-center text-center [&>svg:last-child]:hidden"
                  >
                    Clear filters
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
