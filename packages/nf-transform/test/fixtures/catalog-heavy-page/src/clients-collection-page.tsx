import { query, useLocation } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { currentUser } from "karst/auth";
import { Button, ConfirmedAction, DataTable, RecordCards, RecordForm, RecordFormActions, RecordFormBack, RecordFormBody, RecordFormDialog, RecordFormButton, RecordFormSubmit, RecordValue, readableLabel, recordHref } from "karst/catalog";
import { create, find, findById, relationshipOptions, remove, update } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { Loading, Show, children, createMemo, createSignal } from "solid-js";

/** @template-instance i:k0ec0dc4b09 r:b75d8e3553f717a666c05b77cfece6af */
export function ClientsCollectionPage() {
  const collection = "clients";
  const location = useLocation();
  const pathname: () => string = () => location.pathname;
  return (
    <main class="mx-auto grid w-full max-w-5xl gap-6 px-4 py-8 sm:px-6">
      <h1 class="text-2xl font-semibold tracking-tight">
        {readableLabel(collection)}
      </h1>
      <ClientsCollectionPageList pathname={pathname} />
    </main>
  );
}
/** @template-instance-member i:k0ec0dc4b09 c:fafc4k 0 */
function ClientsCollectionPageList(props: { pathname: () => string }) {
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
  const listed = [{ key: "name", header: "Name" }, { key: "email", header: "Email" }];
  return find({ collection: "clients", where: { and: [{}, searchField === undefined || search === "" ? {} : { [searchField]: { contains: search } }, owner === undefined || user === null ? {} : { [owner]: { equals: user.id } }, filters] } as {}, sort: [{ [sortField]: direction }], limit: null, labels: true, counts: (listed ?? []).flatMap((column: { readonly key: string; readonly count?: boolean }) => column.count === true ? [column.key] : []) as never[] });
}, "RecordList i:k0ec0dc4b09/c:fafc4k/0;"));
  const titleField = "name";
  const detailField = undefined;
  const columns = [{ key: "name", header: "Name" }, { key: "email", header: "Email" }];
  const sortField = titleField;
  const descending = false;
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [sort, setSort] = createSignal<{ readonly key: string; readonly descending?: boolean } | null>({ key: sortField, descending: descending });
  const selectedIds: () => readonly string[] = selected;
  const bulk = children(() => <></>);
  const searchQuery: () => string = () => "";
  const filterQuery: () => Readonly<Record<string, unknown>> = () => ({});
  const rows2 = createMemo(async () => (await load(searchQuery(), filterQuery()) as (Readonly<Record<string, unknown>> & { readonly id: string; readonly _counts?: Readonly<Record<string, number>> })[]).map((row2) => ({ ...row2, ...row2._counts })));
  const currentPath: () => string | undefined = props.pathname ?? (() => undefined);
  const rowActions = (rowId: string): JSX.Element => <>
  <ClientsCollectionPageListRowActions pathname={props.pathname} rowId={rowId} />
  <RecordForm fields={([{ name: "name", label: "Name", input: "text", required: true }, { name: "email", label: "Email", input: "text", required: false }] as readonly ({ readonly name: string; readonly label: string; readonly input: "text" | "number" | "boolean" | "date"; readonly required: boolean } | { readonly name: string; readonly label: string; readonly input: "enum"; readonly required: boolean; readonly options: readonly string[]; readonly colors: readonly { readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[] } | { readonly name: string; readonly label: string; readonly input: "relationship"; readonly required: boolean; readonly collection: string })[]).map((field) => field.input === "relationship" ? { ...field, loadOptions: () => (async (name: string) => {
  "use server";
  return relationshipOptions({ collection: "clients", field: name as never });
})(field.name) } : field)} multiline={[]} loadInitialValues={() => (async (id: string) => {
  "use server";
  const record = await findById({ collection: "clients", id: id });
  if (record === null) {
    throw new Error("The record no longer exists.");
  }
  return record;
})(rowId)} run={(values) => (async (id: string, data: Readonly<Record<string, unknown>>) => {
  "use server";
  await update({ collection: "clients", id: id, data: data as never });
})(rowId, values)}>
    <RecordFormButton>
      Edit
    </RecordFormButton>
    <RecordFormDialog title="Edit">
      <RecordFormBody>
        <RecordFormSubmit>
          Save
        </RecordFormSubmit>
      </RecordFormBody>
    </RecordFormDialog>
  </RecordForm>
  <ConfirmedAction label="Delete" confirmation={`Delete this record from ${String("clients")}`} variant="destructive" run={() => (async (id: string) => {
  "use server";
  await remove({ collection: "clients", id: id });
})(rowId)} />
</>;
  const emptyText = undefined;
  const groupField = undefined;
  const bucket = undefined;
  const groupOrder = undefined;
  const tones = undefined;
  const colors = [] as readonly { readonly key: string; readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[];
  const grouping = groupField === undefined ? undefined : { key: groupField, bucket: bucket, order: groupOrder };
  const collection = "clients";
  const titleLinks = true;
  const titleHref = (row2: { readonly id: string }): string | undefined => titleLinks ? recordHref(collection, row2.id, currentPath()) : undefined;
  const titleLabel = (row2: Readonly<Record<string, unknown>>): unknown => {
  const labels = (row2._labels ?? {}) as Readonly<Record<string, { readonly label: unknown } | undefined>>;
  const entry = labels[titleField];
  return entry === undefined ? undefined : entry.label;
};
  const titleColor = (row2: Readonly<Record<string, unknown>>) => {
  const value = row2[titleField];
  return colors?.find((entry) => entry.key === titleField && entry.value === value)?.color;
};
  const titleCell = (row2: Readonly<Record<string, unknown>> & { readonly id: string }): JSX.Element => <Show when={titleHref(row2)} fallback={
  <RecordValue value={row2[titleField]} label={titleLabel(row2)} color={titleColor(row2)} />
}>
  {(href) => <a href={href()} class="underline-offset-4 hover:underline">
  <RecordValue value={row2[titleField]} label={titleLabel(row2)} color={titleColor(row2)} />
</a>}
</Show>;
  const tableColumns = [...columns.map((column) => column.key === titleField ? { ...column, cell: titleCell } : column), { key: "id", header: "", sortable: false, cell: (row2: { readonly id: string }) => rowActions(row2.id) }];
  const table = (): JSX.Element => <DataTable data={rows2()} getRowId={(row2) => row2.id} columns={tableColumns} sort={sort()} onSortChange={setSort} groupBy={grouping} tones={tones} colors={colors} selectable={bulk.toArray().length > 0} selectedIds={selected()} onSelectionChange={(records) => setSelected(records.map((record) => record.id))} emptyText={emptyText} />;
  const cards = (): JSX.Element => <RecordCards data={rows2()} getRowId={(row2) => row2.id} titleKey={titleField} titleHref={titleHref} descriptionKey={detailField} initialSort={{ key: sortField, descending: descending }} groupBy={grouping} tones={tones} colors={colors} content={(row2) => rowActions(row2.id)} emptyText={emptyText} />;
  const views = { table: table, cards: cards };
  return (
    <section>
      <RecordForm fields={([{ name: "name", label: "Name", input: "text", required: true }, { name: "email", label: "Email", input: "text", required: false }] as readonly ({ readonly name: string; readonly label: string; readonly input: "text" | "number" | "boolean" | "date"; readonly required: boolean } | { readonly name: string; readonly label: string; readonly input: "enum"; readonly required: boolean; readonly options: readonly string[]; readonly colors: readonly { readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[] } | { readonly name: string; readonly label: string; readonly input: "relationship"; readonly required: boolean; readonly collection: string } | { readonly name: string; readonly label: string; readonly fixed: null | boolean | number | string | readonly (null | boolean | number | string)[] | { readonly [key: string]: null | boolean | number | string } })[]).map((field) => "input" in field && field.input === "relationship" ? { ...field, loadOptions: () => (async (name: string) => {
  "use server";
  return relationshipOptions({ collection: "clients", field: name as never });
})(field.name) } : field)} multiline={[]} run={(values) => (async (data: Readonly<Record<string, unknown>>) => {
  "use server";
  const owner = undefined;
  const user = owner === undefined ? null : currentUser();
  const stamped = owner === undefined ? data : { ...data, [owner]: user === null ? null : user.id };
  await create({ collection: "clients", data: stamped as never });
})(values)}>
        <RecordFormBody>
          <RecordFormActions>
            <RecordFormBack />
            <RecordFormSubmit>
              Create
            </RecordFormSubmit>
          </RecordFormActions>
        </RecordFormBody>
      </RecordForm>
      {bulk()}
      <Loading fallback={
        <p>
          Loading...
        </p>
      }>
        <Show when={rows2() !== undefined}>
          {views["table"]()}
        </Show>
      </Loading>
    </section>
  );
}
/** @template-instance-member i:k0ec0dc4b09 c:7um7of 0 */
function ClientsCollectionPageListRowActions(props: { pathname: () => string; rowId: string }) {
  const currentPath: () => string | undefined = props.pathname ?? (() => undefined);
  return (
    <Show when={recordHref("clients", props.rowId, currentPath())}>
      {(href) => <Button as="a" variant="outline" size="sm" href={href()}>
  Open
</Button>}
    </Show>
  );
}
