import type { JSX } from "@solidjs/web";
import { children, createMemo, createSignal, Errored, For, Loading, Show } from "solid-js";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ActionMenu } from "./action-menu";
import { DataTable } from "./data-table";
import { EmptyState } from "./empty-state";
import { ErrorState } from "./error-state";
import { FilterBar, filterBarQueryWhere } from "./filter-bar";
import { LoadingState } from "./loading-state";
import { RecordCards } from "./record-cards";
import { RecordValue } from "./record-value";

type RecordListColor =
  | "blue"
  | "green"
  | "amber"
  | "purple"
  | "teal"
  | "orange"
  | "pink"
  | "red"
  | "gray";

// FilterBar's preset entry, read off its props: this module imports only public values.
type PresetField = Extract<Parameters<typeof FilterBar>[0]["fields"][number], { kind: "preset" }>;
// FilterBar's URL query form, and a change to it.
type FilterBarQuery = NonNullable<Parameters<typeof FilterBar>[0]["query"]>;
type FilterBarQueryChange = Parameters<Parameters<typeof FilterBar>[0]["onChange"]>[1];
type FilterBarHistory = Parameters<Parameters<typeof FilterBar>[0]["onChange"]>[2];

type ListPage = { readonly rows: readonly object[]; readonly total?: number };

type RecordListViewProps = {
  /**
   * The page for the filter bar's `where` object (`{}` when nothing is picked) and the search text
   * ("" when none), read under this component's loading state: the rows and, while filters are
   * picked, the count without them. A row's `_rollups` entries show under their aggregate column's
   * key.
   */
  readonly page: (
    filters: Readonly<Record<string, unknown>>,
    search: string,
  ) => ListPage | Promise<ListPage>;
  /**
   * The URL's query, as the Router's `useSearchParams()` reads it. With onSearchParamsChange the
   * list keeps its filter bar's picks and its table search there, so a link or a reload shows
   * them and Back and Forward step through them: one key per filter field, `preset` for the
   * pressed presets' labels and `q` for the search text.
   */
  readonly searchParams?: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** Writes keys of the URL's query, null removing one: the Router's `setSearchParams`. */
  readonly onSearchParamsChange?: (
    params: Record<string, string | string[] | null>,
    options?: { readonly replace?: boolean },
  ) => void;
  /** False keeps the filters and search out of the URL even with searchParams. Defaults to true. */
  readonly urlFilters?: boolean;
  /**
   * The caller's search text, such as a Filter's, passed to page; while it is set, no rows shows
   * the table's own empty text.
   * @binding
   */
  readonly query?: () => string;
  /**
   * The field page searches by the search text. Without query, a table shows its search box
   * (placeholder Search unless searchPlaceholder), whose text, kept like the filters, is the search;
   * the rows page returns then stay, unfiltered by the box. Cards have no box and no search.
   */
  readonly searchKey?: string;
  readonly presentation: "table" | "cards";
  /** The field shown as each record's title: the title column, or the card title. */
  readonly titleKey: string;
  /** The field shown as each record's detail: the second default column, or the card description. */
  readonly descriptionKey?: string;
  /** A small label beside the title for each entry whose boolean `field` is true on the row, in order. */
  readonly badges?: readonly { readonly field: string; readonly label: string }[];
  /**
   * Table columns, or each card's lines (`RecordCards`' `fields`). Defaults to the title and
   * description columns.
   */
  readonly columns?: readonly { readonly key: string; readonly header: string }[];
  /**
   * Columns, or card lines, after `columns`, each showing the row's `_rollups` entry under its key; the
   * loader reads the measure its other members describe. A `remaining` column shows the row's
   * `totalField` less that entry, empty while the total is. An entry's `emptyText` shows in place
   * of an empty value, which the row keeps for sorting and search.
   */
  readonly aggregateColumns?: readonly {
    readonly key: string;
    readonly header: string;
    readonly [member: string]: unknown;
  }[];
  /** The initial sort field. Defaults to `titleKey`. */
  readonly sortKey?: string;
  readonly sortDescending?: boolean;
  /** Filter inputs at the toolbar's start, as FilterBar takes them; a relationship entry loads through `loadFilterOptions`. */
  readonly filterFields?: readonly {
    readonly name: string;
    readonly label: string;
    readonly kind: "enum" | "boolean" | "date" | "number" | "relationship";
    readonly options?: readonly string[];
    readonly colors?: readonly { readonly value: string; readonly color: RecordListColor }[];
    readonly multiple?: boolean;
  }[];
  /** Named one-click filters, FilterBar's presets after the field inputs; they alone also show the bar. */
  readonly filterPresets?: readonly {
    readonly label: string;
    readonly conditions: PresetField["conditions"];
  }[];
  /** Date filter fields whose values are instants, filtered by the viewer's local day: FilterBar's `dateTime`. */
  readonly dateTime?: readonly string[];
  /** A relationship filter's options, by the field's stored key. */
  readonly loadFilterOptions?: (
    field: string,
  ) => Promise<readonly { readonly value: string; readonly label: string }[]>;
  readonly groupKey?: string;
  readonly groupBucket?: "day" | "week" | "month";
  readonly groupOrder?: readonly string[];
  readonly tones?: readonly {
    readonly key: string;
    readonly value: string;
    readonly tone: "default" | "secondary" | "outline" | "success" | "warning" | "error";
  }[];
  readonly colors?: readonly {
    readonly key: string;
    readonly value: string;
    readonly color: RecordListColor;
  }[];
  /** Number digits after the decimal point by key, such as { price: 2 }, from field metadata: 5.2 shows "5.20". */
  readonly decimals?: Readonly<Record<string, number>>;
  /** The empty list's title. Defaults to "No records yet." */
  readonly emptyText?: string;
  /** True when a create button sits beside the list: the empty list says "Use <createLabel> to add one." */
  readonly newHint?: boolean;
  /** The create button's text that `newHint` names, such as "Add customer". Defaults to "New". */
  readonly createLabel?: string;
  /** The caller's fixed filter: when it is non-empty, no rows reads as no matches. */
  readonly where?: object;
  /** False shows titles as plain text. Defaults to true. */
  readonly titleLinks?: boolean;
  /** A title's link target by record, such as `recordHref("recipes", row)`; undefined shows plain text. */
  readonly titleHref?: (row: Row) => string | undefined;
  /**
   * Shows the table's search box with this placeholder. With searchKey and no query the box
   * searches that field through page; else it filters the loaded rows by every shown column.
   */
  readonly searchPlaceholder?: string;
  /** Table rows per page. Defaults to 10. */
  readonly pageSize?: number;
  /** A row's actions, the items of its "⋯" menu, given the row's id and record. */
  readonly rowActions?: (rowId: string, row: Row) => JSX.Element;
  /** A row's buttons, shown before its "⋯" menu: actions outside any menu render their own button. */
  readonly rowButtons?: (rowId: string, row: Row) => JSX.Element;
  /** Actions over the selected table rows; with any, rows have checkboxes. */
  readonly bulkActions?: (selectedIds: () => readonly string[]) => JSX.Element;
  /** Actions at the end of the toolbar row. */
  readonly toolbarActions?: JSX.Element;
};

type Row = Readonly<Record<string, unknown>> & { readonly id: string };
/** What DataTable and RecordCards read once: the sort they start from and the page size. */
type Seed = { readonly key: string; readonly descending: boolean; readonly pageSize?: number };

/** Equal JSON content: a re-run page passes equal fills and pages as new values, which must keep the DOM. */
const sameContent = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

// Every prop is read where it renders, in a tracked scope, and render props when they are called,
// so an adopted instance shows the props a re-run of its page passes. Values passed down are
// compared by content first: new equal columns or rows would rebuild the table and reset its page.
// DataTable and RecordCards read the sort and the page size once, so a change of their content
// makes the presentation again; equal ones keep it, with the user's sort, page and search.
/**
 * One collection's records as a table or as cards: a filter bar, a title linking to the record, a
 * "⋯" menu of row actions, selection with bulk actions, and empty states for no records, no
 * matches and a fixed filter. A loading skeleton shows while the page reads, and ErrorState with
 * Try again in its place when the read fails.
 */
const RecordListView = (props: RecordListViewProps): JSX.Element => {
  const presentation = createMemo(() => props.presentation);
  const titleKey = createMemo(() => props.titleKey);
  const seed = createMemo(
    (): Seed => ({
      key: props.sortKey ?? props.titleKey,
      descending: props.sortDescending ?? false,
      pageSize: props.pageSize,
    }),
    { equals: sameContent },
  );
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  // The user's sort, until the seed changes.
  const [sort, setSort] = createSignal<{
    readonly key: string;
    readonly descending?: boolean;
  } | null>(() => ({ key: seed().key, descending: seed().descending }));
  const bulk = children(() => props.bulkActions?.(selected));
  const selectable = createMemo(() => bulk.toArray().length > 0);
  // The bar's inputs, then its presets; a relationship entry loads its options through the caller.
  const barFields = createMemo(
    () => [
      ...(props.filterFields ?? []).map((field) =>
        field.kind === "relationship"
          ? {
              name: field.name,
              label: field.label,
              kind: "relationship" as const,
              loadOptions: () =>
                props.loadFilterOptions?.(field.name) ??
                Promise.reject(new Error("No loadFilterOptions for this list.")),
            }
          : { ...field, kind: field.kind },
      ),
      ...(props.filterPresets ?? []).map((preset, index) => ({
        name: `preset:${index}`,
        label: preset.label,
        kind: "preset" as const,
        conditions: preset.conditions,
      })),
    ],
    { equals: sameContent },
  );
  const filtered = createMemo(() => barFields().length > 0);
  // With the URL's query the filters and search live there; else the filters are the bar's.
  const url = createMemo(
    () =>
      props.urlFilters !== false &&
      props.searchParams !== undefined &&
      props.onSearchParamsChange !== undefined,
  );
  // Off the URL the picks are a query of the list's own, in the same form.
  const [ownQuery, setOwnQuery] = createSignal<FilterBarQuery>({});
  const query = (): FilterBarQuery => (url() ? props.searchParams! : ownQuery());
  const where = createMemo(() => filterBarQueryWhere(barFields(), query(), props.dateTime), {
    equals: sameContent,
  });
  // A searchKey without the caller's query searches by a table's box: its text is the URL's q, or
  // the view's own off the URL.
  const ownSearch = createMemo(
    () =>
      props.searchKey !== undefined && props.query === undefined && props.presentation === "table",
  );
  const placeholder = () => props.searchPlaceholder ?? (ownSearch() ? "Search" : undefined);
  // The table search's text in the URL: a new search adds a history entry, typing more replaces it.
  // Without its search box the table ignores q: another list's search, such as a Filter's.
  const search = (): string | undefined => {
    if (!url() || placeholder() === undefined) return undefined;
    const value = props.searchParams!.q;
    return (typeof value === "string" ? value : value?.[0]) ?? "";
  };
  const searchChange = (text: string): void =>
    props.onSearchParamsChange!({ q: text === "" ? null : text }, { replace: search() !== "" });
  const [ownText, setOwnText] = createSignal("");
  const searchText = (): string =>
    props.query?.() ?? (!ownSearch() ? "" : url() ? (search() ?? "") : ownText());
  const page = createMemo(() => props.page(where(), searchText()));
  // Typing in a date or number field replaces the history entry its first keystroke added.
  const queryChange = (change: FilterBarQueryChange, history?: FilterBarHistory): void => {
    if (url()) {
      props.onSearchParamsChange!(change, history);
      return;
    }
    const next: Record<string, string | readonly string[]> = {};
    for (const [key, value] of Object.entries({ ...ownQuery(), ...change }))
      if (value !== null && value !== undefined) next[key] = value;
    setOwnQuery(next);
  };
  // The bar shows the query's picks, and makes itself again for another query: Clear filters,
  // which goes with the empty state, or Back and Forward.
  const clearFilters = (): void => {
    const cleared: Record<string, null> = {};
    for (const field of barFields())
      if (field.name !== "q") cleared[field.kind === "preset" ? "preset" : field.name] = null;
    queryChange(cleared);
  };
  const filterBar = createMemo(() =>
    filtered() ? (
      <FilterBar
        fields={barFields()}
        dateTime={props.dateTime}
        query={query()}
        onChange={(_where, change, history) => queryChange(change, history)}
      />
    ) : undefined,
  );
  // An aggregate column reads its rollup under its key, beside the stored fields. The same page, or
  // one of equal content, keeps the previous rows. An undefined page shows no rows.
  let last:
    | { page: unknown; aggregates: unknown; text: string; value: { rows: Row[]; total?: number } }
    | undefined;
  const loaded = createMemo(() => {
    const loadedPage = page() as
      | {
          readonly rows: readonly (Row & {
            readonly _rollups?: Readonly<Record<string, unknown>>;
          })[];
          readonly total?: number;
        }
      | undefined;
    // Read before the shortcut, so a change of the columns alone recomputes a remaining value.
    const aggregates = props.aggregateColumns ?? [];
    if (loadedPage === undefined) return undefined;
    if (last?.page === loadedPage && last.aggregates === aggregates) return last.value;
    const value = {
      rows: loadedPage.rows.map((row) => {
        const rolled: Record<string, unknown> = { ...row, ...row._rollups };
        // A remaining column: the row's total less the count of its linked records.
        for (const { key, aggregate, totalField } of aggregates)
          if (aggregate === "remaining") {
            const total = row[totalField as string];
            const used = rolled[key];
            rolled[key] =
              typeof total === "number" && typeof used === "number" ? total - used : null;
          }
        return rolled as Row;
      }),
      total: loadedPage.total,
    };
    const text = JSON.stringify(value);
    last = {
      page: loadedPage,
      aggregates,
      text,
      value: last?.text === text ? last.value : value,
    };
    return last.value;
  });
  // Undefined before a page: the presentation renders only once it is set.
  const rows = () => loaded()?.rows;
  const columns = createMemo(
    () => [
      ...(props.columns ?? [
        { key: props.titleKey, header: props.titleKey },
        ...(props.descriptionKey === undefined
          ? []
          : [{ key: props.descriptionKey, header: props.descriptionKey }]),
      ]),
      // An empty value stays in the row, which sorts and searches by it, and shows emptyText.
      ...(props.aggregateColumns ?? []).map(({ key, header, emptyText }) =>
        typeof emptyText === "string" ? { key, header, emptyText } : { key, header },
      ),
    ],
    { equals: sameContent },
  );
  const grouping = createMemo(
    () =>
      props.groupKey === undefined
        ? undefined
        : { key: props.groupKey, bucket: props.groupBucket, order: props.groupOrder },
    { equals: sameContent },
  );
  // One "⋯" at the row's end, named after the row's title. A row with buttons shows them before it in
  // one span; without buttons the cell holds the menu alone.
  const rowMenu = (row: Row) => {
    const title = titleLabel(row) ?? row[titleKey()];
    const buttons = children(() => props.rowButtons?.(row.id, row));
    const menu = () => (
      <ActionMenu
        label={`Actions for ${typeof title === "string" || typeof title === "number" ? title : "record"}`}
      >
        {props.rowActions?.(row.id, row)}
      </ActionMenu>
    );
    return (
      <Show when={buttons.toArray().length > 0} fallback={menu()}>
        <span class="inline-flex items-center gap-2">
          {buttons()}
          {menu()}
        </span>
      </Show>
    );
  };
  const titleHref = (row: Row): string | undefined =>
    props.titleLinks === false ? undefined : props.titleHref?.(row);
  // A relationship title shows its label without its own link: the cell is the record's link, or plain text.
  const titleLabel = (row: Readonly<Record<string, unknown>>): unknown => {
    const labels = (row._labels ?? {}) as Readonly<
      Record<string, { readonly label: unknown } | undefined>
    >;
    const entry = labels[titleKey()];
    return entry === undefined ? undefined : entry.label;
  };
  // An enum title shows its value's color.
  const titleColor = (row: Readonly<Record<string, unknown>>) => {
    const value = row[titleKey()];
    return props.colors?.find((entry) => entry.key === titleKey() && entry.value === value)?.color;
  };
  const titleCell = (row: Row): JSX.Element => (
    // At least 10 rem, so the title stays readable beside wide columns; badges wrap after it.
    <div class="flex min-w-40 flex-wrap items-center gap-x-2 gap-y-1">
      <Show
        when={titleHref(row)}
        fallback={
          <RecordValue
            value={row[titleKey()]}
            label={titleLabel(row)}
            color={titleColor(row)}
            decimals={props.decimals?.[titleKey()]}
          />
        }
      >
        {(href) => (
          <a href={href()} class="underline-offset-4 hover:underline">
            <RecordValue
              value={row[titleKey()]}
              label={titleLabel(row)}
              color={titleColor(row)}
              decimals={props.decimals?.[titleKey()]}
            />
          </a>
        )}
      </Show>
      <For each={props.badges?.filter((badge) => row[badge.field] === true)}>
        {(badge) => (
          <Badge variant="secondary" data-slot="record-badge">
            {badge.label}
          </Badge>
        )}
      </For>
    </div>
  );
  const tableColumns = createMemo(() => [
    ...columns().map((column) =>
      column.key === titleKey() ? { ...column, cell: titleCell } : column,
    ),
    { key: "id", header: "", sortable: false, cell: rowMenu },
  ]);
  const toolbar = children(() => props.toolbarActions);
  const actions = () => (toolbar.toArray().length > 0 ? toolbar() : undefined);
  // A filter that leaves no rows says so and offers Clear filters; a list with neither filters
  // nor search text is empty because the collection is.
  const empty = (): JSX.Element =>
    Object.keys(where()).length > 0 ? (
      <EmptyState
        title="No matches."
        description="No record matches the filters."
        action={
          <Button variant="secondary" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    ) : searchText() !== "" ? undefined : Object.keys(props.where ?? {}).length > 0 ? (
      // A fixed where that matches nothing reads as no matches, with nothing to clear.
      <EmptyState title="No matches." description="No record matches this list's filter." />
    ) : (
      <EmptyState
        title={props.emptyText ?? "No records yet."}
        description={
          props.newHint === true
            ? `Use ${props.createLabel ?? "New"} to add one.`
            : "Records you add show here."
        }
      />
    );
  const table = (seeded: Seed): JSX.Element => (
    <DataTable
      filters={filterBar()}
      unfilteredCount={loaded()?.total}
      actions={actions()}
      empty={empty()}
      data={rows()!}
      getRowId={(row) => row.id}
      columns={tableColumns()}
      sort={sort()}
      onSortChange={setSort}
      groupBy={grouping()}
      tones={props.tones}
      colors={props.colors}
      decimals={props.decimals}
      selectable={selectable()}
      bulkActions={bulk()}
      selectedIds={selected()}
      onSelectionChange={(records) => setSelected(records.map((record) => record.id))}
      searchPlaceholder={placeholder()}
      search={search()}
      onSearchChange={url() ? searchChange : ownSearch() ? setOwnText : undefined}
      searchRows={!ownSearch()}
      pageSize={seeded.pageSize}
      emptyText={props.emptyText}
    />
  );
  const cards = (seeded: Seed): JSX.Element => (
    <RecordCards
      data={rows()!}
      getRowId={(row) => row.id}
      titleKey={titleKey()}
      titleHref={titleHref}
      descriptionKey={props.descriptionKey}
      fields={columns()}
      badges={props.badges}
      initialSort={seeded}
      groupBy={grouping()}
      tones={props.tones}
      colors={props.colors}
      decimals={props.decimals}
      content={rowMenu}
      emptyText={props.emptyText}
      empty={empty()}
    />
  );
  return (
    <section class="grid grid-cols-1 gap-3">
      {/* One toolbar row, filters at the start and actions at the end: the table's own, or this
          one above the cards. */}
      <Show
        when={presentation() === "cards" && (filterBar() !== undefined || actions() !== undefined)}
      >
        <div class="flex flex-wrap items-center gap-2">
          {filterBar()}
          <div class="ms-auto flex flex-wrap items-center gap-2 empty:hidden">
            {/* Its own boundaries: the bar stays while the rows load, or after they failed. */}
            <Errored fallback={null}>
              <Loading fallback={null}>
                <Show when={loaded()?.total}>
                  {(total) => (
                    <span class="text-sm text-muted-foreground tabular-nums">
                      {rows()?.length} of {total()}
                    </span>
                  )}
                </Show>
              </Loading>
            </Errored>
            {actions()}
          </div>
        </div>
      </Show>
      {/* A failed read replaces what the loading state replaces; Try again reads the page again. */}
      <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
        <Loading fallback={<LoadingState shape={presentation() === "cards" ? "cards" : "rows"} />}>
          <Show when={rows() !== undefined}>
            <Show when={seed()} keyed>
              {(seeded: Seed) => <>{presentation() === "cards" ? cards(seeded) : table(seeded)}</>}
            </Show>
          </Show>
        </Loading>
      </Errored>
    </section>
  );
};

export { RecordListView };
export type { RecordListViewProps };
