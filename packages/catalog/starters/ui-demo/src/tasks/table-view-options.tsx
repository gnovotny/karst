import { For } from "solid-js"

import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "karst/catalog"

import { Settings } from "@lucide/solid"
import type { TaskColumn } from "./columns"
import type { TaskTableState } from "./table-state"

type TableViewOptionsProps = {
  table: TaskTableState
  columns: TaskColumn[]
}

export function TableViewOptions(props: TableViewOptionsProps) {
  return (
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger
        as={Button}
        variant="secondary"
        size="sm"
        class="ml-auto hidden h-8 lg:flex"
      >
        <Settings />
        View
      </DropdownMenuTrigger>
      <DropdownMenuContent class="w-[150px]">
        <DropdownMenuLabel>Toggle columns</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <For each={props.columns.filter((column) => column.hideable)}>
          {(column) => (
            <DropdownMenuCheckboxItem
              class="capitalize"
              checked={props.table.isVisible(column.key)}
              onChange={(value) => props.table.setVisible(column.key, value)}
            >
              {column.key}
            </DropdownMenuCheckboxItem>
          )}
        </For>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
