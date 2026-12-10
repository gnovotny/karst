import { createMemo } from "solid-js"

import { DataTable } from "karst/catalog"

import {
  TaskIdCell,
  TaskPriorityCell,
  TaskStatusCell,
  TaskTitleCell,
  type TaskColumn
} from "./columns"
import type { Task } from "./data"
import { TableColumnHeader } from "./table-column-header"
import { TableRowActions } from "./table-row-actions"
import { createTaskTableState } from "./table-state"
import { TableToolbar } from "./table-toolbar"

type TaskTableProps = {
  data: Task[]
}

export function TaskTable(props: TaskTableProps) {
  const table = createTaskTableState(() => props.data)
  const hide = (key: keyof Task) => table.setVisible(key, false)
  // The title, status and priority headers are menus that order or hide their column.
  const columns: TaskColumn[] = [
    {
      key: "id",
      header: "Task",
      cell: (task) => <TaskIdCell task={task} />,
      sortable: false
    },
    {
      key: "title",
      header: "Title",
      headerCell: (header) => (
        <TableColumnHeader title="Title" header={header} onHide={() => hide("title")} />
      ),
      cell: (task) => <TaskTitleCell task={task} />,
      hideable: true
    },
    {
      key: "status",
      header: "Status",
      headerCell: (header) => (
        <TableColumnHeader title="Status" header={header} onHide={() => hide("status")} />
      ),
      cell: (task) => <TaskStatusCell task={task} />,
      hideable: true
    },
    {
      key: "priority",
      header: "Priority",
      headerCell: (header) => (
        <TableColumnHeader title="Priority" header={header} onHide={() => hide("priority")} />
      ),
      cell: (task) => <TaskPriorityCell task={task} />,
      hideable: true
    },
    {
      // The actions column shows no task field; DataTable needs a row key, so it borrows the id.
      key: "id",
      header: "",
      cell: (task) => <TableRowActions task={task} />,
      sortable: false
    }
  ]
  const visibleColumns = createMemo(() => columns.filter((column) => table.isVisible(column.key)))

  return (
    <div class="space-y-4">
      <TableToolbar table={table} columns={columns} />
      {/* The sort is held here by row key: DataTable's own sort follows a column's position,
          which shifts when the view options hide a column. */}
      <DataTable
        data={table.rows()}
        columns={visibleColumns()}
        getRowId={(task) => task.id}
        sort={table.sort()}
        onSortChange={(sort) => table.setSort(sort)}
        searchPlaceholder="Filter tasks..."
        pageSizeOptions={[10, 20, 30, 40, 50]}
        selectable
      />
    </div>
  )
}
