import type { JSX } from "@solidjs/web"
import { Show } from "solid-js"

import { Badge } from "karst/catalog"

import type { Task } from "./data"
import { labels, priorities, statuses } from "./data"
import type { ColumnHeader } from "./table-column-header"
import { PriorityIcon, StatusIcon } from "./task-icons"

// A DataTable column, plus whether the view options may hide it.
export type TaskColumn = {
  key: keyof Task
  header: string
  headerCell?: (header: ColumnHeader) => JSX.Element
  cell: (task: Task) => JSX.Element
  sortable?: boolean
  hideable?: boolean
}

type TaskCellProps = {
  task: Task
}

export function TaskIdCell(props: TaskCellProps) {
  return <div class="w-[80px]">{props.task.id}</div>
}

export function TaskTitleCell(props: TaskCellProps) {
  const label = () => labels.find((label) => label.value === props.task.label)

  return (
    <div class="flex space-x-2">
      <Show when={label()} keyed>
        {(label) => <Badge variant="outline">{label.label}</Badge>}
      </Show>
      <span class="max-w-[500px] truncate font-medium">{props.task.title}</span>
    </div>
  )
}

export function TaskStatusCell(props: TaskCellProps) {
  const status = () => statuses.find((status) => status.value === props.task.status)

  return (
    <Show when={status()} keyed>
      {(status) => (
        <div class="flex w-[100px] items-center">
          <StatusIcon value={status.value} class="mr-2 size-4 text-muted-foreground" />
          <span>{status.label}</span>
        </div>
      )}
    </Show>
  )
}

export function TaskPriorityCell(props: TaskCellProps) {
  const priority = () => priorities.find((priority) => priority.value === props.task.priority)

  return (
    <Show when={priority()} keyed>
      {(priority) => (
        <div class="flex items-center">
          <PriorityIcon value={priority.value} class="mr-2 size-4 text-muted-foreground" />
          <span>{priority.label}</span>
        </div>
      )}
    </Show>
  )
}
