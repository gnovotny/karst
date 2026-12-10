import { query } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { currentUser } from "karst/auth";
import { DataTable, RecordCards, RecordValue, recordHref } from "karst/catalog";
import { find } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { Loading, Show, children, createMemo, createSignal } from "solid-js";

/** @template-instance i:k2322b66d29 r:7a4695f37f77149adae79259eba09cc4 */
export function ClientsRecordList() {
  const load = withLiveRefresh(query(async (search: string, filters: Readonly<Record<string, unknown>>) => {
  "use server";
  const plain = (value: unknown): boolean => typeof value === "object" && value !== null && !Array.isArray(value);
  const entryFits = (entry: unknown): boolean => {
  if (!plain(entry) || Object.keys(entry as object).length !== 1) {
    return false;
  }
  const [name, raw] = Object.entries(entry as Readonly<Record<string, unknown>>)[0]!;
  if (name === "and" || name === "or" || !plain(raw)) {
    return false;
  }
  const operators = raw as Readonly<Record<string, unknown>>;
  const keys = Object.keys(operators).sort().join(",");
  if (keys === "in") {
    return Array.isArray(operators.in) && operators.in.length > 0 && operators.in.every((item) => typeof item === "string");
  }
  if (keys === "equals") {
    return typeof operators.equals === "boolean";
  }
  const bounds = Object.values(operators);
  return ["greater_than_equal", "less_than", "greater_than_equal,less_than"].includes(keys) && bounds.every((bound) => bound instanceof Date) || ["greater_than_equal", "less_than_equal", "greater_than_equal,less_than_equal"].includes(keys) && bounds.every((bound) => typeof bound === "number" && Number.isFinite(bound));
};
  const filterKeys = plain(filters) ? Object.keys(filters) : [""];
  if (filterKeys.length > 0 && !(filterKeys.length === 1 && filterKeys[0] === "and" && Array.isArray(filters.and) && filters.and.length > 0 && filters.and.every(entryFits))) {
    throw Object.assign(new Error("KST_COLLECTION_OPERATION_INVALID: invalid-filter"), { code: "KST_COLLECTION_OPERATION_INVALID", fault: "user", repair: { id: "correct-collection-operation", params: { reason: "invalid-filter", operation: "find", path: "filters" } } });
  }
  const owner = undefined;
  const user = owner === undefined ? null : currentUser();
  const searchField = undefined;
  const sortField = "name";
  const direction: "asc" | "desc" = false ? "desc" : "asc";
  const listed = undefined;
  return find({ collection: "clients", where: { and: [{}, searchField === undefined || search === "" ? {} : { [searchField]: { contains: search } }, owner === undefined || user === null ? {} : { [owner]: { equals: user.id } }, filters] } as {}, sort: [{ [sortField]: direction }], limit: null, labels: true, counts: (listed ?? []).flatMap((column: { readonly key: string; readonly count?: boolean }) => column.count === true ? [column.key] : []) as never[] });
}, "RecordList i:k2322b66d29/root/0;"));
  const titleField = "name";
  const detailField = undefined;
  const columns = [{ key: titleField, header: titleField }, ...detailField === undefined ? [] : [{ key: detailField, header: detailField }]];
  const sortField = titleField;
  const descending = false;
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [sort, setSort] = createSignal<{ readonly key: string; readonly descending?: boolean } | null>({ key: sortField, descending: descending });
  const selectedIds: () => readonly string[] = selected;
  const bulk = children(() => <></>);
  const searchQuery: () => string = () => "";
  const filterQuery: () => Readonly<Record<string, unknown>> = () => ({});
  const rows2 = createMemo(async () => (await load(searchQuery(), filterQuery()) as (Readonly<Record<string, unknown>> & { readonly id: string; readonly _counts?: Readonly<Record<string, number>> })[]).map((row) => ({ ...row, ...row._counts })));
  const currentPath: () => string | undefined = () => undefined;
  const rowActions = (rowId: string): JSX.Element => <></>;
  const emptyText = undefined;
  const groupField = undefined;
  const bucket = undefined;
  const groupOrder = undefined;
  const tones = undefined;
  const colors = [] as readonly { readonly key: string; readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[];
  const grouping = groupField === undefined ? undefined : { key: groupField, bucket: bucket, order: groupOrder };
  const collection = "clients";
  const titleLinks = true;
  const titleHref = (row: { readonly id: string }): string | undefined => titleLinks ? recordHref(collection, row.id, currentPath()) : undefined;
  const titleLabel = (row: Readonly<Record<string, unknown>>): unknown => {
  const labels = (row._labels ?? {}) as Readonly<Record<string, { readonly label: unknown } | undefined>>;
  const entry = labels[titleField];
  return entry === undefined ? undefined : entry.label;
};
  const titleColor = (row: Readonly<Record<string, unknown>>) => {
  const value = row[titleField];
  return colors?.find((entry) => entry.key === titleField && entry.value === value)?.color;
};
  const titleCell = (row: Readonly<Record<string, unknown>> & { readonly id: string }): JSX.Element => <Show when={titleHref(row)} fallback={
  <RecordValue value={row[titleField]} label={titleLabel(row)} color={titleColor(row)} />
}>
  {(href) => <a href={href()} class="underline-offset-4 hover:underline">
  <RecordValue value={row[titleField]} label={titleLabel(row)} color={titleColor(row)} />
</a>}
</Show>;
  const tableColumns = [...columns.map((column) => column.key === titleField ? { ...column, cell: titleCell } : column), { key: "id", header: "", sortable: false, cell: (row: { readonly id: string }) => rowActions(row.id) }];
  const table = (): JSX.Element => <DataTable data={rows2()} getRowId={(row) => row.id} columns={tableColumns} sort={sort()} onSortChange={setSort} groupBy={grouping} tones={tones} colors={colors} selectable={bulk.toArray().length > 0} selectedIds={selected()} onSelectionChange={(records) => setSelected(records.map((record) => record.id))} emptyText={emptyText} />;
  const cards = (): JSX.Element => <RecordCards data={rows2()} getRowId={(row) => row.id} titleKey={titleField} titleHref={titleHref} descriptionKey={detailField} initialSort={{ key: sortField, descending: descending }} groupBy={grouping} tones={tones} colors={colors} content={(row) => rowActions(row.id)} emptyText={emptyText} />;
  const views = { table: table, cards: cards };
  return (
    <section>
      {bulk()}
      <Loading fallback={
        <p>
          Loading...
        </p>
      }>
        <Show when={rows2() !== undefined}>
          {views["cards"]()}
        </Show>
      </Loading>
    </section>
  );
}
