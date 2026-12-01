import type * as React from 'react'
import type { RowData } from '@tanstack/react-table'
import { Button } from '#components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/ui/dropdown-menu'
import { cn } from '#lib/utils'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronsUpDownIcon,
  EyeOffIcon,
} from 'lucide-react'

import type { DataTableColumn } from './features'

const ALIGN_CLASSES = {
  left: 'justify-start',
  center: 'justify-center',
  right: 'justify-end',
} as const

export interface DataTableColumnHeaderProps<
  TData extends RowData,
  TValue = unknown,
> extends React.ComponentProps<'div'> {
  column: DataTableColumn<TData, TValue>
  title: string
  hideable?: boolean
  align?: keyof typeof ALIGN_CLASSES
}

export function DataTableColumnHeader<TData extends RowData, TValue = unknown>({
  column,
  title,
  hideable = false,
  align = 'left',
  className,
  ...props
}: DataTableColumnHeaderProps<TData, TValue>) {
  const alignClass = ALIGN_CLASSES[align]

  if (!column.getCanSort()) {
    return (
      <div
        className={cn('flex items-center', alignClass, className)}
        {...props}
      >
        {title}
      </div>
    )
  }

  const sorted = column.getIsSorted()
  const showHide = hideable && column.getCanHide()

  return (
    <div className={cn('flex items-center', alignClass, className)} {...props}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                align === 'left' && '-ml-2',
                align === 'right' && '-mr-2',
              )}
            />
          }
        >
          <span>{title}</span>
          {sorted === 'desc' ? (
            <ArrowDownIcon data-icon="inline-end" />
          ) : sorted === 'asc' ? (
            <ArrowUpIcon data-icon="inline-end" />
          ) : (
            <ChevronsUpDownIcon data-icon="inline-end" />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align === 'right' ? 'end' : 'start'}>
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => column.toggleSorting(false)}>
              <ArrowUpIcon className="text-muted-foreground" />
              Asc
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => column.toggleSorting(true)}>
              <ArrowDownIcon className="text-muted-foreground" />
              Desc
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {showHide ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  onClick={() => column.toggleVisibility(false)}
                >
                  <EyeOffIcon className="text-muted-foreground" />
                  Hide
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
