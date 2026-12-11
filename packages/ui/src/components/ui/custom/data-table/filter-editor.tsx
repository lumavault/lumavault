import * as React from 'react'
import type { RowData } from '@tanstack/react-table'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '#components/ui/command'
import { Input } from '#components/ui/input'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '#components/ui/input-group'
import { Label } from '#components/ui/label'
import { cn } from '#lib/utils'
import { CheckIcon } from 'lucide-react'

import { columnLabel } from './column-label'
import { BYTE_FILTER_UNIT_BYTES, BYTE_FILTER_UNIT_LABEL } from './constants'
import type { DataTableFacetedFilterOption } from './faceted-filter'
import type { DataTableColumn } from './features'
import {
  isDateFilter,
  isNumberFilter,
  type DataTableFilterVariant,
} from './filters'

function parseOptionalNumber(raw: string): number | undefined {
  if (raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function scaledText(value: number, scale: number): string {
  return String(Math.round((value / scale) * 100) / 100)
}

/**
 * One side of a number range. The typed text is kept locally so partial input
 * such as "1." survives, while the filter gets the value in base units.
 */
function RangeBoundInput({
  id,
  label,
  initial,
  scale,
  suffix,
  placeholder,
  fallbackPlaceholder,
  autoFocus,
  onValueChange,
}: {
  id: string
  label: string
  initial: number | undefined
  scale: number
  suffix?: string
  placeholder: number | undefined
  fallbackPlaceholder: string
  autoFocus?: boolean
  onValueChange: (value: number | undefined) => void
}) {
  const [draft, setDraft] = React.useState(() =>
    initial === undefined ? '' : scaledText(initial, scale),
  )
  const inputProps = {
    id,
    type: 'number',
    inputMode: 'decimal' as const,
    step: 'any',
    autoFocus,
    placeholder:
      placeholder === undefined
        ? fallbackPlaceholder
        : scaledText(placeholder, scale),
    value: draft,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setDraft(event.target.value)
      const parsed = parseOptionalNumber(event.target.value)
      onValueChange(
        parsed === undefined
          ? undefined
          : Math.round(parsed * scale * 1e6) / 1e6,
      )
    },
  }
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {suffix ? (
        <InputGroup>
          <InputGroupInput {...inputProps} />
          <InputGroupAddon align="inline-end">
            <InputGroupText>{suffix}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      ) : (
        <Input {...inputProps} />
      )}
    </div>
  )
}

/** The control that edits one column filter: options, a number range, a date range or text. */
export function FilterEditor<TData extends RowData>({
  column,
  variant,
  options,
}: {
  column: DataTableColumn<TData, unknown>
  variant: DataTableFilterVariant
  options: readonly DataTableFacetedFilterOption[]
}) {
  const value = column.getFilterValue()
  const inputId = React.useId()

  if (variant === 'select') {
    const selected = new Set(Array.isArray(value) ? (value as string[]) : [])
    const facets = column.getFacetedUniqueValues()
    return (
      <Command className="p-0">
        <CommandInput
          placeholder={`Find ${columnLabel(column).toLowerCase()}…`}
        />
        <CommandList>
          <CommandEmpty>No options.</CommandEmpty>
          <CommandGroup>
            {options.map((option) => {
              const isSelected = selected.has(option.value)
              const count = facets.get(option.value)
              return (
                <CommandItem
                  key={option.value}
                  value={`${option.label} ${option.value}`}
                  className="[&>svg:last-child]:hidden"
                  onSelect={() => {
                    const next = new Set(selected)
                    if (isSelected) next.delete(option.value)
                    else next.add(option.value)
                    column.setFilterValue(next.size > 0 ? [...next] : undefined)
                  }}
                >
                  <span
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded-sm border border-primary',
                      isSelected
                        ? 'bg-primary text-primary-foreground'
                        : 'opacity-50 [&_svg]:invisible',
                    )}
                  >
                    <CheckIcon className="size-3" />
                  </span>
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
        </CommandList>
      </Command>
    )
  }

  if (variant === 'number') {
    const range = isNumberFilter(value) ? value : { kind: 'number' as const }
    const [facetMin, facetMax] = column.getFacetedMinMaxValues?.() ?? []
    const scale =
      column.columnDef.meta?.filterUnit === 'bytes' ? BYTE_FILTER_UNIT_BYTES : 1
    const suffix = scale === 1 ? undefined : BYTE_FILTER_UNIT_LABEL
    return (
      <div className="grid grid-cols-2 gap-2 p-1">
        <RangeBoundInput
          id={`${inputId}-min`}
          label="At least"
          autoFocus
          initial={range.min}
          scale={scale}
          suffix={suffix}
          placeholder={facetMin}
          fallbackPlaceholder="Min"
          onValueChange={(min) => column.setFilterValue({ ...range, min })}
        />
        <RangeBoundInput
          id={`${inputId}-max`}
          label="At most"
          initial={range.max}
          scale={scale}
          suffix={suffix}
          placeholder={facetMax}
          fallbackPlaceholder="Max"
          onValueChange={(max) => column.setFilterValue({ ...range, max })}
        />
      </div>
    )
  }

  if (variant === 'date') {
    const range = isDateFilter(value) ? value : { kind: 'date' as const }
    return (
      <div className="grid grid-cols-2 gap-2 p-1">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${inputId}-from`}>From</Label>
          <Input
            id={`${inputId}-from`}
            type="date"
            autoFocus
            value={range.from ?? ''}
            onChange={(event) =>
              column.setFilterValue({
                ...range,
                from: event.target.value || undefined,
              })
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${inputId}-to`}>Until</Label>
          <Input
            id={`${inputId}-to`}
            type="date"
            value={range.to ?? ''}
            onChange={(event) =>
              column.setFilterValue({
                ...range,
                to: event.target.value || undefined,
              })
            }
          />
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1 p-1">
      <Label htmlFor={`${inputId}-text`}>Contains</Label>
      <Input
        id={`${inputId}-text`}
        autoFocus
        placeholder={`Filter ${columnLabel(column).toLowerCase()}…`}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => column.setFilterValue(event.target.value)}
      />
    </div>
  )
}
