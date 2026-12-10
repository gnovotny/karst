import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import ChevronDownIcon from "@lucide/solid/icons/chevron-down";
import ChevronLeftIcon from "@lucide/solid/icons/chevron-left";
import ChevronRightIcon from "@lucide/solid/icons/chevron-right";
import ChevronUpIcon from "@lucide/solid/icons/chevron-up";
import ChevronsUpDownIcon from "@lucide/solid/icons/chevrons-up-down";
import SearchIcon from "@lucide/solid/icons/search";

import { cn } from "../lib/utils";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { IconButton } from "../ui/icon-button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { TextField, TextFieldInput } from "../ui/text-field";
import { EmptyState } from "./empty-state";
import { createListEntry, LIST_FADE_CLASS } from "./list-entry";
import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  createTable,
  filterFns,
  flexRender,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  type ColumnDef,
  type RowSelectionState,
  type SortingState,
} from "../vendor/tanstack-solid-table";

import {
  compareRecordGroups,
  compareRecordValues,
  createRecordGroupResolver,
  liveRecord,
  recordText,
  shownText,
  type RecordGroupBy,
  type RecordInitialSort,
} from "./record-values";
import {
  createDateOnlyFields,
  DateOnlyFields,
  RecordFieldValue,
  recordSortValue,
  type RecordColors,
  type RecordDecimals,
} from "./record-value";

/** What a column's custom header content receives. */
type DataTableHeaderContext = {
  /** The column's current ordering. Read it in JSX or a memo so the content follows changes. */
  readonly sorted: "ascending" | "descending" | undefined;
  /** Orders the table by this column, or clears the column's ordering with null. A column with sortable false ignores it. */
  readonly sort: (direction: "ascending" | "descending" | null) => void;
};

type DataTableColumn<T extends object> = {
  /** The row property shown, sorted and searched in this column. A row's `_labels[key]` entry (a `labels: true` read) supplies the shown, sorted and searched label and its record link. */
  readonly key: keyof T & string;
  readonly header: string;
  /** Custom cell content; defaults to the row's label, FileView for blob values, a colored Badge for a value `colors` holds, and text otherwise. */
  readonly cell?: (row: T) => JSX.Element;
  /** Text the default cell shows in place of an empty value (null, absent or ""); sorting and search read the value. */
  readonly emptyText?: string;
  /** Defaults to true. */
  readonly sortable?: boolean;
  /** Custom header content in place of the header text and its sort button, for example a menu that orders or hides the column. */
  readonly headerCell?: (header: DataTableHeaderContext) => JSX.Element;
};

type DataTableProps<T extends object> = {
  /** The rows shown in the table. */
  readonly data: readonly T[];
  /** One entry per column, with a row key and its displayed header. */
  readonly columns: readonly DataTableColumn<T>[];
  /** Initial ordering; the key may name a row property outside the visible columns. */
  readonly initialSort?: RecordInitialSort<T>;
  /** Controlled ordering; null leaves rows in their input order.
   * @templateOnly
   */
  readonly sort?: RecordInitialSort<T> | null;
  /** Called when a sortable header changes the controlled ordering.
   * @templateOnly
   */
  readonly onSortChange?: (sort: RecordInitialSort<T> | null) => void;
  /** Derived templates group enum values by label; schema order is supplied by authored list templates. Date buckets use the viewer's time zone, default day; weeks start Monday. */
  readonly groupBy?: RecordGroupBy<T>;
  /** Badge tones for matching field text; booleans use "true" and "false".
   * @templateOnly
   */
  readonly tones?: readonly {
    readonly key: keyof T & string;
    readonly value: string;
    readonly tone: NonNullable<BadgeProps["variant"]>;
  }[];
  /** Enum value colors as [{ key, value, color }], from field metadata: a default cell shows such a value as a Badge in its hue. A matching tone wins.
   * @templateOnly
   */
  readonly colors?: RecordColors<T>;
  /** Number digits after the decimal point by key, such as { price: 2 }, from field metadata: a default cell shows 5.2 as "5.20".
   * @templateOnly
   */
  readonly decimals?: RecordDecimals<T>;
  /** Stable row identity for selection; defaults to the row index. */
  readonly getRowId?: (row: T) => string;
  /** Shows one search box over every column. Defaults to whether searchPlaceholder is set. */
  readonly searchable?: boolean;
  /** Search input placeholder. Defaults to Search; setting it enables search unless searchable is false. */
  readonly searchPlaceholder?: string;
  /**
   * The search text, such as a URL's: the table starts with it and takes each later value; the
   * box's own changes go to onSearchChange.
   * @templateOnly
   */
  readonly search?: string;
  /** Called with the search text after each change in the box, Clear search included. */
  readonly onSearchChange?: (search: string) => void;
  /**
   * False: the box's text only goes to onSearchChange, for a caller that searches the rows itself,
   * such as on the server, and the table keeps every row it is given. Defaults to true.
   * @templateOnly
   */
  readonly searchRows?: boolean;
  /** Rows per page; pagination controls appear when rows exceed it. Defaults to the first pageSizeOptions entry, or 10. */
  readonly pageSize?: number;
  /** Page lengths the viewer can choose. Adds a rows-per-page select and First and Last buttons, and keeps the pagination controls visible on a single page. */
  readonly pageSizeOptions?: readonly number[];
  /** Adds a checkbox column. */
  readonly selectable?: boolean;
  /**
   * Actions over the selected rows, such as a bulk remove button. While rows are selected, a bar
   * with "n selected", these actions and Clear takes the toolbar's start. Needs selectable.
   */
  readonly bulkActions?: JSX.Element;
  /** Controls at the end of the toolbar row, such as a create button. */
  readonly actions?: JSX.Element;
  /** Filter inputs at the toolbar's start, after the search box, such as a FilterBar. */
  readonly filters?: JSX.Element;
  /**
   * The row count before filters applied outside the table, such as a list's server filters. While
   * set, the toolbar's end reads "3 of 12" against it, as it does against data during a search.
   * @templateOnly
   */
  readonly unfilteredCount?: number;
  /** Controlled selection by getRowId, or the row index when getRowId is omitted.
   * @templateOnly
   */
  readonly selectedIds?: readonly string[];
  /** Called with the selected rows when selection changes. */
  readonly onSelectionChange?: (rows: T[]) => void;
  /** Text shown when there are no rows. Defaults to "No results." */
  readonly emptyText?: string;
  /** Shown instead of emptyText when there are no rows, such as an EmptyState with Clear filters. */
  readonly empty?: JSX.Element;
  readonly class?: string;
};

// A record list reads one line per row, after openclaw's data table (`ui/src/styles/components.css`
// `.data-table th`, `td`): headers and cells do not wrap, cells sit in the row's middle, and only
// rows are ruled. The catalog Table keeps its column rules for prose; a row-action cell
// (an ActionMenu) shrinks to its trigger at the row's end and stays there while a wide table
// scrolls sideways under it. It must stay opaque and show the row's color: the body's background,
// plus on a hovered or selected row the row's one `accent` layer drawn over it. `accent` may be
// translucent, so painting it alone would let the columns show through and, over the row's own
// fill, tint the cell twice. The row is the one hover surface: the trigger only brightens its icon
// on hover and takes its fill while its menu is open.
const filled = (value: unknown) => value !== null && value !== undefined && value !== "";
// A default cell is a one-track grid around its truncating text. A long value's track is
// `minmax(6rem, max-content)`: its min-content width is 6 rem, so a table wider than its frame
// first narrows its long values toward 6 rem and only then scrolls (a truncating block's
// min-content width is its whole text). A short value, about 6 rem of text or less, keeps its
// text width, since a 6 rem minimum would only widen it.
const LONG_VALUE = 12;
// A column's id names its field, so a sort (TanStack keeps it by column id) stays on that field when
// the columns change; a key the columns repeat, such as an actions column borrowing `id`, takes
// `#<n>` from its second use. A position id would hand the sort to whatever column moved there.
const columnIds = (columns: readonly { readonly key: string }[]): readonly string[] => {
  const seen = new Map<string, number>();
  return columns.map(({ key }) => {
    const repeat = seen.get(key) ?? 0;
    seen.set(key, repeat + 1);
    return repeat === 0 ? `field:${key}` : `field:${key}#${repeat}`;
  });
};
const valueCellClass = (text: string): string =>
  text.length > LONG_VALUE
    ? "grid max-w-80 grid-cols-[minmax(6rem,max-content)]"
    : "grid max-w-80 grid-cols-[max-content]";
const HEAD_CLASS = "whitespace-nowrap [&:not(:last-child)]:border-e-0";
const CELL_CLASS =
  "whitespace-nowrap align-middle [&:not(:last-child)]:border-e-0 has-[[data-slot=action-menu]]:sticky has-[[data-slot=action-menu]]:end-0 has-[[data-slot=action-menu]]:w-px has-[[data-slot=action-menu]]:bg-background has-[[data-slot=action-menu]]:py-1 has-[[data-slot=action-menu]]:text-end [@media(hover:hover)]:[tr:hover>&]:has-[[data-slot=action-menu]]:[background:linear-gradient(var(--color-accent),var(--color-accent)),var(--color-background)] [tr[data-state=selected]>&]:has-[[data-slot=action-menu]]:[background:linear-gradient(var(--color-accent),var(--color-accent)),var(--color-background)] [&_[data-slot=action-menu]_button:hover:not([aria-expanded=true])]:bg-transparent";

// Static by design (TanStack v9): features and row models are registered once, outside components.
const features = tableFeatures({
  columnFilteringFeature,
  columnVisibilityFeature,
  globalFilteringFeature,
  rowSortingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns,
  sortFns,
});

// The look, with openclaw's bulk bar as the idea: a toolbar row (search with a leading icon), sort
// as a chevron beside the label, 13 px muted group headings with counts, EmptyState messages for
// no rows and no matches, and
// a pager of "1-10 of 42" with icon steps. A selection replaces the toolbar's start with
// "n selected", the bulk actions and Clear, entering over 160 ms.
/**
 * Sortable, searchable, paginated table over an array of rows, with optional row selection.
 * Built from the catalog Table, TextField, Button and Checkbox over TanStack Table.
 */
const DataTable = <T extends object>(props: DataTableProps<T>): JSX.Element => {
  const initialSort = props.initialSort;
  const ids = createMemo(() => columnIds(props.columns));
  const authoredOf = (id: string) => {
    const index = ids().indexOf(id);
    return index < 0 ? undefined : props.columns[index];
  };
  const initialSortIndex = props.columns.findIndex(
    (column) => column.key === initialSort?.key && column.sortable !== false,
  );
  const hiddenSortKey = createMemo(() => {
    const sort = props.sort === undefined ? initialSort : props.sort;
    return sort &&
      !props.columns.some((column) => column.key === sort.key && column.sortable !== false)
      ? sort.key
      : undefined;
  });
  const [sorting, setSorting] = createSignal<SortingState>(
    initialSort
      ? [
          {
            id: initialSortIndex < 0 ? "initial-sort" : columnIds(props.columns)[initialSortIndex]!,
            desc: initialSort.descending ?? false,
          },
        ]
      : [],
  );
  const activeSorting = createMemo((): SortingState => {
    // A sorted column the columns no longer hold drops its sort.
    if (props.sort === undefined)
      return sorting().filter(
        (entry) =>
          (entry.id === "initial-sort" && hiddenSortKey() !== undefined) ||
          ids().includes(entry.id),
      );
    if (props.sort === null) return [];
    const index = props.columns.findIndex(
      (column) => column.key === props.sort!.key && column.sortable !== false,
    );
    return [
      { id: index < 0 ? "initial-sort" : ids()[index]!, desc: props.sort.descending ?? false },
    ];
  });
  const [rowSelection, setRowSelection] = createSignal<RowSelectionState>({});
  const activeSelection = createMemo((): RowSelectionState =>
    props.selectedIds === undefined
      ? rowSelection()
      : Object.fromEntries(props.selectedIds.map((id) => [id, true])),
  );
  const rowId = (row: T, index: number) => props.getRowId?.(row) ?? String(index);
  const dateOnly = createDateOnlyFields(() => props.data);
  const groupOf = createMemo(() =>
    createRecordGroupResolver(
      props.groupBy && { ...props.groupBy, dateOnly: dateOnly(props.groupBy.key) },
    ),
  );
  const groupForRow = (row: T) => groupOf()(row[props.groupBy!.key]);
  const columns = createMemo((): ColumnDef<typeof features, T, unknown>[] => [
    ...(props.selectable
      ? [
          {
            id: "select",
            header: (context) => (
              <Checkbox
                checked={context.table.getIsAllPageRowsSelected()}
                indeterminate={
                  context.table.getIsSomePageRowsSelected() &&
                  !context.table.getIsAllPageRowsSelected()
                }
                onChange={(value: boolean) => context.table.toggleAllPageRowsSelected(value)}
                aria-label="Select all rows"
              />
            ),
            cell: (context) => (
              <Checkbox
                checked={context.row.getIsSelected()}
                onChange={(value: boolean) => context.row.toggleSelected(value)}
                aria-label={
                  props.getRowId === undefined
                    ? "Select row"
                    : `Select row ${props.getRowId(context.row.original)}`
                }
              />
            ),
            enableSorting: false,
            enableGlobalFilter: false,
          } satisfies ColumnDef<typeof features, T, unknown>,
        ]
      : []),
    ...props.columns.map((column, index): ColumnDef<typeof features, T, unknown> => ({
      id: ids()[index]!,
      // Sorting and search read the label when the row carries one.
      accessorFn: (row) => recordSortValue(row, column.key),
      header: column.header,
      // The body renders a cell once per row id and column; `row` follows the current row, so
      // reads in JSX update after a refetch while `column.cell` content stays mounted.
      cell: (context) => {
        const row = liveRecord(() => context.row.original);
        return (
          <Show
            when={props.tones?.find(
              (rule) =>
                rule.key === column.key &&
                rule.value === recordText(row[column.key], dateOnly(column.key)),
            )}
            fallback={
              <>
                {column.cell ? (
                  untrack(() => column.cell!(row))
                ) : (
                  // One line per row: a long value truncates at 20 rem, its full text on hover.
                  <span
                    class={valueCellClass(
                      shownText(recordSortValue(row, column.key), dateOnly(column.key)),
                    )}
                    title={shownText(recordSortValue(row, column.key), dateOnly(column.key))}
                  >
                    <span class="min-w-0 truncate [&_[data-slot=record-value-badges]]:flex-nowrap">
                      <Show
                        when={column.emptyText === undefined || filled(row[column.key])}
                        fallback={column.emptyText}
                      >
                        <RecordFieldValue
                          row={row}
                          field={column.key}
                          colors={props.colors}
                          decimals={props.decimals}
                        />
                      </Show>
                    </span>
                  </span>
                )}
              </>
            }
          >
            {(rule) => (
              <Badge variant={rule().tone}>
                {column.cell ? (
                  untrack(() => column.cell!(row))
                ) : (
                  <RecordFieldValue row={row} field={column.key} />
                )}
              </Badge>
            )}
          </Show>
        );
      },
      sortFn: (left, right, key) => compareRecordValues(left.getValue(key), right.getValue(key)),
      enableSorting: column.sortable ?? true,
    })),
    ...(hiddenSortKey() === undefined
      ? []
      : [
          {
            id: "initial-sort",
            accessorFn: (row: T) => recordSortValue(row, hiddenSortKey()!),
            sortFn: (left, right, key) =>
              compareRecordValues(left.getValue(key), right.getValue(key)),
            enableGlobalFilter: false,
          } satisfies ColumnDef<typeof features, T, unknown>,
        ]),
    ...(props.groupBy === undefined
      ? []
      : [
          {
            id: "group",
            accessorFn: (row: T) => groupForRow(row).key,
            sortFn: (left, right) =>
              compareRecordGroups(groupForRow(left.original), groupForRow(right.original)),
            enableGlobalFilter: false,
          } satisfies ColumnDef<typeof features, T, unknown>,
        ]),
  ]);

  const table = createTable({
    features,
    get data() {
      return props.data as T[];
    },
    get columns() {
      return columns();
    },
    getRowId: rowId,
    // A date or a boolean matches as its column shows it.
    globalFilterFn: (row, key, query) =>
      props.searchRows === false ||
      shownText(row.getValue(key), dateOnly(authoredOf(key)?.key ?? ""))
        .toLowerCase()
        .includes(String(query).toLowerCase()),
    getColumnCanGlobalFilter: () => true,
    onSortingChange: (updater) => {
      const current = props.groupBy
        ? [{ id: "group", desc: false }, ...activeSorting()]
        : activeSorting();
      const next = typeof updater === "function" ? updater(current) : updater;
      const sorting = next.filter((entry) => entry.id !== "group");
      if (props.sort === undefined) setSorting(sorting);
      else {
        const first = sorting[0];
        const key =
          first?.id === "initial-sort"
            ? hiddenSortKey()
            : first
              ? authoredOf(first.id)?.key
              : undefined;
        props.onSortChange?.(key === undefined ? null : { key, descending: first!.desc });
      }
    },
    onRowSelectionChange: (updater) => {
      const next = typeof updater === "function" ? updater(activeSelection()) : updater;
      if (props.selectedIds === undefined) setRowSelection(next);
      else props.onSelectionChange?.(props.data.filter((row, index) => next[rowId(row, index)]));
    },
    state: {
      get sorting() {
        return props.groupBy ? [{ id: "group", desc: false }, ...activeSorting()] : activeSorting();
      },
      get rowSelection() {
        return activeSelection();
      },
    },
    initialState: {
      globalFilter: props.search,
      pagination: { pageIndex: 0, pageSize: props.pageSize ?? props.pageSizeOptions?.[0] ?? 10 },
      columnVisibility: { group: false, "initial-sort": false },
    },
  });

  const groupCounts = createMemo(() => {
    const counts = new Map<string, number>();
    if (props.groupBy)
      for (const row of table.getFilteredRowModel().rows) {
        const key = groupForRow(row.original).key;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    return counts;
  });

  createEffect(
    () => table.getSelectedRowModel().rows.map((row) => row.original),
    (rows) => {
      if (props.selectedIds === undefined) props.onSelectionChange?.(rows);
    },
    { defer: true },
  );

  const searchable = () => props.searchable ?? props.searchPlaceholder !== undefined;
  const query = () => (table.atoms.globalFilter.get() as string | undefined) ?? "";
  const setSearch = (value: string): void => {
    table.setGlobalFilter(value);
    props.onSearchChange?.(value);
  };
  // A later search value, such as the URL's after Back, replaces the box's text.
  createEffect(
    () => props.search,
    (search) => {
      if (search !== undefined && search !== untrack(query)) table.setGlobalFilter(search);
    },
    { defer: true },
  );
  const selectedCount = () => table.getFilteredSelectedRowModel().rows.length;
  const pagination = () => table.atoms.pagination.get();
  const total = () => table.getFilteredRowModel().rows.length;
  const pageText = () => {
    const { pageIndex, pageSize } = pagination();
    const first = Math.min(total(), pageIndex * pageSize + 1);
    return `${first}\u2013${Math.min(total(), (pageIndex + 1) * pageSize)} of ${total()}`;
  };
  const enter = createListEntry();
  const selecting = () => props.selectable === true && selectedCount() > 0;
  let root: HTMLDivElement | undefined;
  let search: HTMLInputElement | undefined;
  // Set while focus is in the bulk bar. The bar unmounts with the selection (Clear, or a bulk remove
  // whose refetch empties it), and focus moves to the search that returns, else to Select all.
  let barFocused = false;
  const BulkBar = (): JSX.Element => {
    onCleanup(() => {
      if (!barFocused) return;
      barFocused = false;
      queueMicrotask(() =>
        (search?.isConnected
          ? search
          : root?.querySelector<HTMLElement>('[aria-label="Select all rows"]')
        )?.focus(),
      );
    });
    return (
      <div
        data-slot="data-table-bulk-bar"
        class="flex flex-wrap items-center gap-2 animate-in fade-in-0 slide-in-from-top-1 duration-160 ease-out"
        onFocusIn={() => (barFocused = true)}
        onFocusOut={(event: FocusEvent) => {
          if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null))
            barFocused = false;
        }}
      >
        <span class="text-sm font-medium tabular-nums">{selectedCount()} selected</span>
        {props.bulkActions}
        <Button variant="ghost" size="sm" onClick={() => table.resetRowSelection(true)}>
          Clear
        </Button>
      </div>
    );
  };
  return (
    <DateOnlyFields value={dateOnly}>
      <div ref={(element) => (root = element)} class={cn("w-full space-y-3", props.class)}>
        {/* Mounted before the first selection, so "1 selected" is announced. */}
        <span class="sr-only" aria-live="polite">
          {selecting() ? `${selectedCount()} selected` : ""}
        </span>
        {/* Rendered whenever a selection could show the bar, so the first selection does not move the table. */}
        <Show
          when={
            searchable() ||
            (props.selectable === true && props.bulkActions !== undefined) ||
            props.actions !== undefined ||
            props.filters !== undefined
          }
        >
          <div class="flex min-h-8 flex-wrap items-center gap-2" data-slot="data-table-toolbar">
            <Show
              when={selecting()}
              fallback={
                <>
                  <Show when={searchable()}>
                    <TextField
                      class="relative w-full max-w-sm"
                      value={query()}
                      onChange={setSearch}
                    >
                      <SearchIcon class="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <TextFieldInput
                        ref={(element: HTMLInputElement) => {
                          search = element;
                        }}
                        type="search"
                        aria-label={props.searchPlaceholder ?? "Search"}
                        placeholder={props.searchPlaceholder ?? "Search"}
                        class="h-8 ps-8"
                      />
                    </TextField>
                  </Show>
                  {props.filters}
                </>
              }
            >
              <BulkBar />
            </Show>
            <div class="ms-auto flex flex-wrap items-center gap-2 empty:hidden">
              <Show when={(searchable() && query() !== "") || props.unfilteredCount !== undefined}>
                <span class="text-sm text-muted-foreground tabular-nums">
                  {total()} of {props.unfilteredCount ?? props.data.length}
                </span>
              </Show>
              {props.actions}
            </div>
          </div>
        </Show>
        <Table>
          <TableHeader>
            <For each={table.getHeaderGroups()}>
              {(headerGroup) => (
                <TableRow>
                  <For each={headerGroup.headers}>
                    {(header) => {
                      const sorted = () =>
                        header.column.getIsSorted() === "asc"
                          ? "ascending"
                          : header.column.getIsSorted() === "desc"
                            ? "descending"
                            : undefined;
                      const authored = () => authoredOf(header.column.id);
                      const context: DataTableHeaderContext = {
                        get sorted() {
                          return sorted();
                        },
                        sort: (direction) => {
                          if (!header.column.getCanSort()) return;
                          if (direction === null) header.column.clearSorting();
                          else header.column.toggleSorting(direction === "descending");
                        },
                      };
                      return (
                        <TableHead aria-sort={sorted()} class={HEAD_CLASS}>
                          <Show
                            when={authored()?.headerCell}
                            fallback={
                              <Show
                                when={header.column.getCanSort()}
                                fallback={<table.FlexRender header={header} />}
                              >
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  class="group/sort -ms-2 gap-1 text-sm"
                                  onClick={() => header.column.toggleSorting()}
                                >
                                  <table.FlexRender header={header} />
                                  <Show
                                    when={sorted()}
                                    fallback={
                                      <ChevronsUpDownIcon class="size-3.5 opacity-0 transition-opacity duration-120 ease-out group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60" />
                                    }
                                  >
                                    {(direction) =>
                                      direction() === "ascending" ? (
                                        <ChevronUpIcon class="size-3.5" />
                                      ) : (
                                        <ChevronDownIcon class="size-3.5" />
                                      )
                                    }
                                  </Show>
                                </Button>
                              </Show>
                            }
                          >
                            {(headerCell) => headerCell()(context)}
                          </Show>
                        </TableHead>
                      );
                    }}
                  </For>
                </TableRow>
              )}
            </For>
          </TableHeader>
          <TableBody>
            {/* Keyed by row id: TanStack builds new Row and Cell objects on every data change, and
                identity keys would remount each row's content (and its local state) on a refetch. */}
            <For
              each={table.getRowModel().rows}
              keyed={(row) => row.id}
              fallback={
                <TableRow class="hover:bg-transparent">
                  <TableCell colspan={table.getVisibleLeafColumns().length} class="p-0">
                    <Show
                      when={props.data.length > 0 && query() !== ""}
                      fallback={
                        props.empty ?? <EmptyState title={props.emptyText ?? "No results."} />
                      }
                    >
                      <EmptyState
                        title="No matches."
                        description={`No row matches \u201c${query()}\u201d.`}
                        action={
                          <Button variant="secondary" size="sm" onClick={() => setSearch("")}>
                            Clear search
                          </Button>
                        }
                      />
                    </Show>
                  </TableCell>
                </TableRow>
              }
            >
              {(row, index) => {
                const entry = enter();
                return (
                  <>
                    <Show
                      when={
                        props.groupBy &&
                        (index() === 0 ||
                          groupForRow(table.getRowModel().rows[index() - 1]!.original).key !==
                            groupForRow(row().original).key)
                      }
                    >
                      <TableRow
                        data-group={groupForRow(row().original).key}
                        class="bg-popover hover:bg-popover"
                      >
                        <TableCell
                          colspan={table.getVisibleLeafColumns().length}
                          class="py-1.5 text-xs font-medium text-muted-foreground"
                        >
                          {groupForRow(row().original).label}{" "}
                          <span class="tabular-nums">
                            ({groupCounts().get(groupForRow(row().original).key)})
                          </span>
                        </TableCell>
                      </TableRow>
                    </Show>
                    {/* A fade only: a rising row would overflow the scrolling frame (D6). */}
                    <TableRow
                      data-state={row().getIsSelected() ? "selected" : undefined}
                      class={entry && LIST_FADE_CLASS}
                      style={entry}
                    >
                      <For each={row().getVisibleCells()} keyed={(cell) => cell.column}>
                        {(cell) => {
                          // The context's `row` reads the current Row of this id.
                          const context = untrack(() => ({
                            ...cell().getContext(),
                            get row() {
                              return cell().row;
                            },
                          }));
                          return (
                            <TableCell class={CELL_CLASS}>
                              {flexRender(context.column.columnDef.cell, context)}
                            </TableCell>
                          );
                        }}
                      </For>
                    </TableRow>
                  </>
                );
              }}
            </For>
          </TableBody>
        </Table>
        <Show when={table.getPageCount() > 1 || props.pageSizeOptions !== undefined}>
          <div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sm text-muted-foreground">
            <Show when={props.pageSizeOptions}>
              {(options) => (
                <div class="flex items-center gap-2">
                  <span>Rows per page</span>
                  <Select
                    value={pagination().pageSize}
                    onChange={(value: number | null) => {
                      if (value !== null) table.setPageSize(value);
                    }}
                    options={[...options()]}
                    disallowEmptySelection
                    itemComponent={(item) => (
                      <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>
                    )}
                  >
                    <SelectTrigger aria-label="Rows per page" class="h-8 w-20">
                      <SelectValue<number>>{(state) => state.selectedOption()}</SelectValue>
                    </SelectTrigger>
                    <SelectContent />
                  </Select>
                </div>
              )}
            </Show>
            <div class="flex items-center gap-1">
              <span class="me-1 tabular-nums" data-slot="data-table-page">
                {pageText()}
              </span>
              <IconButton
                label="Previous page"
                variant="ghost"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
              >
                <ChevronLeftIcon class="size-4" />
              </IconButton>
              <IconButton
                label="Next page"
                variant="ghost"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
              >
                <ChevronRightIcon class="size-4" />
              </IconButton>
            </div>
          </div>
        </Show>
      </div>
    </DateOnlyFields>
  );
};

export { DataTable };
export type { DataTableColumn, DataTableHeaderContext, DataTableProps };
