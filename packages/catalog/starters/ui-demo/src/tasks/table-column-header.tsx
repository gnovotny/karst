import { Show } from "solid-js"

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "karst/catalog"

import { ArrowDown, ArrowUp, ChevronsUpDown, EyeOff } from "@lucide/solid"

// What DataTable hands a column's headerCell: the column's ordering and a way to change it.
export type ColumnHeader = {
  readonly sorted: "ascending" | "descending" | undefined
  readonly sort: (direction: "ascending" | "descending" | null) => void
}

type TableColumnHeaderProps = {
  title: string
  header: ColumnHeader
  onHide: () => void
}

export function TableColumnHeader(props: TableColumnHeaderProps) {
  return (
    <div class="flex items-center space-x-2">
      <DropdownMenu placement="bottom-start">
        <DropdownMenuTrigger
          as={Button}
          variant="ghost"
          size="sm"
          class="-ml-3 h-8 data-[expanded]:bg-accent"
        >
          <span>{props.title}</span>
          <Show when={props.header.sorted === "descending"}>
            <ArrowDown />
          </Show>
          <Show when={props.header.sorted === "ascending"}>
            <ArrowUp />
          </Show>
          <Show when={props.header.sorted === undefined}>
            <ChevronsUpDown />
          </Show>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onClick={() => props.header.sort("ascending")}>
            <ArrowUp class="size-3.5 text-muted-foreground/70" />
            Asc
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => props.header.sort("descending")}>
            <ArrowDown class="size-3.5 text-muted-foreground/70" />
            Desc
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => props.onHide()}>
            <EyeOff class="size-3.5 text-muted-foreground/70" />
            Hide
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
