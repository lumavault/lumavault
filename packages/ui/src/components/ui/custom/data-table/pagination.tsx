import type { RowData } from '@tanstack/react-table'
import { Button } from '#components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
} from 'lucide-react'

import type { DataTableInstance } from './features'

const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 30, 40, 50] as const

export interface DataTablePaginationProps<TData extends RowData> {
  table: DataTableInstance<TData>
  singular?: string
  plural?: string
  pageSizeOptions?: readonly number[]
}

export function DataTablePagination<TData extends RowData>({
  table,
  singular = 'row',
  plural = 'rows',
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
}: DataTablePaginationProps<TData>) {
  const rowCount = table.getRowCount()
  const pageCount = Math.max(table.getPageCount(), 1)
  const { pageIndex, pageSize } = table.state.pagination
  const label = rowCount === 1 ? singular : plural

  const sizeOptions = pageSizeOptions.includes(pageSize)
    ? pageSizeOptions
    : [...pageSizeOptions, pageSize].sort((a, b) => a - b)

  const selectItems = sizeOptions.map((size) => ({
    value: String(size),
    label: String(size),
  }))

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
      <div className="hidden flex-1 text-xs text-muted-foreground lg:block">
        {rowCount} {label}
      </div>
      <div className="flex w-full items-center justify-between gap-4 lg:w-fit lg:justify-end lg:gap-6">
        <div className="flex items-center gap-2">
          <p className="text-xs font-medium text-muted-foreground">
            Rows per page
          </p>
          <Select
            items={selectItems}
            value={String(pageSize)}
            onValueChange={(value) => {
              if (value !== null) {
                table.setPageSize(Number(value))
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-16"
              aria-label="Rows per page"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent side="top">
              <SelectGroup>
                {selectItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <div className="hidden text-xs font-medium text-muted-foreground sm:flex">
          Page {pageIndex + 1} of {pageCount}
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="hidden lg:inline-flex"
            onClick={() => table.firstPage()}
            disabled={!table.getCanPreviousPage()}
          >
            <span className="sr-only">Go to first page</span>
            <ChevronsLeftIcon />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            <span className="sr-only">Go to previous page</span>
            <ChevronLeftIcon />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            <span className="sr-only">Go to next page</span>
            <ChevronRightIcon />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="hidden lg:inline-flex"
            onClick={() => table.lastPage()}
            disabled={!table.getCanNextPage()}
          >
            <span className="sr-only">Go to last page</span>
            <ChevronsRightIcon />
          </Button>
        </div>
      </div>
    </div>
  )
}
