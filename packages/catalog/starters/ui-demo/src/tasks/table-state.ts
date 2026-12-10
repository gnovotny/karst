import { createMemo, createSignal } from "solid-js"

import type { Task } from "./data"

export type FacetKey = "status" | "priority"
export type TaskSort = { key: keyof Task; descending?: boolean } | null

const facetKeys: FacetKey[] = ["status", "priority"]
const noFilters: Record<FacetKey, string[]> = { status: [], priority: [] }

export type TaskTableState = {
  rows: () => Task[]
  sort: () => TaskSort
  setSort: (sort: TaskSort) => void
  filter: (key: FacetKey) => string[]
  setFilter: (key: FacetKey, values: string[]) => void
  count: (key: FacetKey, value: string) => number
  isFiltered: () => boolean
  resetFilters: () => void
  isVisible: (key: string) => boolean
  setVisible: (key: string, visible: boolean) => void
}

// The state DataTable does not own: which facet values are selected, which columns are hidden,
// and the sort. DataTable keeps search, pagination and row selection to itself.
export function createTaskTableState(data: () => Task[]): TaskTableState {
  const [filters, setFilters] = createSignal(noFilters)
  const [hidden, setHidden] = createSignal<string[]>([])
  const [sort, setSort] = createSignal<TaskSort>(null)

  // A task passes a facet that has no selected values or that includes the task's value.
  const matches = (task: Task, except?: FacetKey) =>
    facetKeys.every((key) => {
      const selected = filters()[key]
      return key === except || selected.length === 0 || selected.includes(task[key])
    })

  const rows = createMemo(() => data().filter((task) => matches(task)))

  return {
    rows,
    sort,
    setSort: (next) => setSort(next),
    filter: (key: FacetKey) => filters()[key],
    setFilter: (key: FacetKey, values: string[]) =>
      setFilters((current) => ({ ...current, [key]: values })),
    // Counts skip the facet's own selection, so an unselected option still shows its rows.
    count: (key: FacetKey, value: string) =>
      data().filter((task) => task[key] === value && matches(task, key)).length,
    isFiltered: () => facetKeys.some((key) => filters()[key].length > 0),
    resetFilters: () => setFilters(noFilters),
    isVisible: (key: string) => !hidden().includes(key),
    setVisible: (key: string, visible: boolean) =>
      setHidden((current) => (visible ? current.filter((k) => k !== key) : [...current, key]))
  }
}
