import { Show } from "solid-js"

import { Button } from "karst/catalog"

import { X } from "@lucide/solid"
import type { TaskColumn } from "./columns"
import { priorities, statuses } from "./data"
import { TableFacetedFilter } from "./table-faceted-filter"
import type { TaskTableState } from "./table-state"
import { PriorityIcon, StatusIcon } from "./task-icons"
import { TableViewOptions } from "./table-view-options"

type TableToolbarProps = {
  table: TaskTableState
  columns: TaskColumn[]
}

export function TableToolbar(props: TableToolbarProps) {
  return (
    <div class="flex items-center justify-between">
      <div class="flex flex-1 items-center space-x-2">
        <TableFacetedFilter
          table={props.table}
          column="status"
          title="Status"
          options={statuses}
          icon={StatusIcon}
        />
        <TableFacetedFilter
          table={props.table}
          column="priority"
          title="Priority"
          options={priorities}
          icon={PriorityIcon}
        />
        <Show when={props.table.isFiltered()}>
          <Button
            variant="ghost"
            onClick={() => props.table.resetFilters()}
            class="h-8 px-2 lg:px-3"
          >
            Reset
            <X />
          </Button>
        </Show>
      </div>
      <TableViewOptions table={props.table} columns={props.columns} />
    </div>
  )
}
