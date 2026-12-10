import { query } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { currentUser } from "karst/auth";
import { Button, ConfirmedAction, DataTable, DetailList, Dialog, DialogContent, DialogTitle, RecordCards, RecordForm, RecordFormActions, RecordFormBack, RecordFormBody, RecordFormDialog, RecordFormButton, RecordFormSubmit, RecordValue, Sheet, SheetContent, SheetTitle, recordHref } from "karst/catalog";
import { create, find, findById, relationshipOptions, remove, update } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { Loading, Show, children, createMemo, createSignal } from "solid-js";

/** @template-instance i:k578edd29d0 r:f95c6a70823a3b127d3238f0bb4a2baa */
export function ClientsSelection() {
  const collection = "clients";
  const [selected, setSelected] = createSignal<string | undefined>(undefined);
  const selectedId: () => string | undefined = selected;
  const select: (id: string) => void = (id) => setSelected(id);
  const list = (): JSX.Element => <>
  <ClientsSelectionList select={select} />
</>;
  const detail = children(() => <>
  <ClientsSelectionDetail selectedId={selectedId} />
</>);
  const title = collection;
  const onOpenChange = (open: boolean): void => {
  if (!open) {
    setSelected(undefined);
  }
};
  const beside = (): JSX.Element => <div class="grid gap-4 md:grid-cols-2">
  {list()}
  {detail()}
</div>;
  const sheet = (): JSX.Element => <>
  {list()}
  <Sheet open={selectedId() !== undefined} onOpenChange={onOpenChange}>
    <SheetContent position="right">
      <SheetTitle class="sr-only">
        {title}
      </SheetTitle>
      {detail()}
    </SheetContent>
  </Sheet>
</>;
  const dialog = (): JSX.Element => <>
  {list()}
  <Dialog open={selectedId() !== undefined} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogTitle class="sr-only">
        {title}
      </DialogTitle>
      {detail()}
    </DialogContent>
  </Dialog>
</>;
  const views = { beside: beside, sheet: sheet, dialog: dialog };
  return views["beside"]();
}
/** @template-instance-member i:k578edd29d0 c:2zjt6m 0 */
function ClientsSelectionList(props: { select: (id: string) => void }) {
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
}, "RecordList i:k578edd29d0/c:2zjt6m/0;"));
  const titleField = "name";
  const detailField = "email";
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
  const rowActions = (rowId: string): JSX.Element => <>
  <Button variant="outline" size="sm" onClick={() => props.select(rowId)}>
    Open
  </Button>
  <RecordForm fields={([{ name: "name", label: "Name", input: "text", required: true }, { name: "email", label: "Email", input: "text", required: false }] as readonly ({ readonly name: string; readonly label: string; readonly input: "text" | "number" | "boolean" | "date"; readonly required: boolean } | { readonly name: string; readonly label: string; readonly input: "enum"; readonly required: boolean; readonly options: readonly string[]; readonly colors: readonly { readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[] } | { readonly name: string; readonly label: string; readonly input: "relationship"; readonly required: boolean; readonly collection: string })[]).map((field) => field.input === "relationship" ? { ...field, loadOptions: () => (async (name: string) => {
  "use server";
  return relationshipOptions({ collection: "clients", field: name as never });
})(field.name) } : field)} loadInitialValues={() => (async (id: string) => {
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
  const titleLinks = false;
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
      <RecordForm fields={([{ name: "name", label: "Name", input: "text", required: true }, { name: "email", label: "Email", input: "text", required: false }] as readonly ({ readonly name: string; readonly label: string; readonly input: "text" | "number" | "boolean" | "date"; readonly required: boolean } | { readonly name: string; readonly label: string; readonly input: "enum"; readonly required: boolean; readonly options: readonly string[]; readonly colors: readonly { readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[] } | { readonly name: string; readonly label: string; readonly input: "relationship"; readonly required: boolean; readonly collection: string } | { readonly name: string; readonly label: string; readonly fixed: null | boolean | number | string | readonly (null | boolean | number | string)[] | { readonly [key: string]: null | boolean | number | string } })[]).map((field) => "input" in field && field.input === "relationship" ? { ...field, loadOptions: () => (async (name: string) => {
  "use server";
  return relationshipOptions({ collection: "clients", field: name as never });
})(field.name) } : field)} run={(values) => (async (data: Readonly<Record<string, unknown>>) => {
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
/** @template-instance-member i:k578edd29d0 c:rxfhub 0 */
function ClientsSelectionDetail(props: { selectedId: () => string | undefined }) {
  const load = withLiveRefresh(query(async (id: string) => {
  "use server";
  const owner = undefined;
  const user = owner === undefined ? null : currentUser();
  const record = await findById({ collection: "clients", id: id, labels: true });
  return owner === undefined || user === null || record === null || (record as Readonly<Record<string, unknown>>)[owner] === user.id ? record : null;
}, "RecordDetail i:k578edd29d0/c:rxfhub/0;"));
  const id = props.selectedId;
  const labelled = (rows2: readonly { readonly key: string; readonly header: string }[] | undefined) => rows2?.map((row) => ({ key: row.key, label: row.header }));
  const colors = [] as readonly { readonly key: string; readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[];
  const fields = labelled(undefined);
  const actions = (rowId: string): JSX.Element => <></>;
  const record: () => Readonly<Record<string, unknown>> | null | undefined = createMemo(async () => {
  const current = id();
  if (current === undefined) {
    return undefined;
  }
  return await load(current);
});
  return (
    <Loading fallback={
      <p>
        Loading...
      </p>
    }>
      <Show when={record()?.id === id() && id() !== undefined}>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-2xl font-semibold tracking-tight">
            <RecordValue value={record()?._label ?? record()?.id} />
          </h2>
          <div class="flex flex-wrap gap-2">
            {actions(id()!)}
          </div>
        </div>
      </Show>
      <DetailList record={record()} fields={fields} colors={colors} />
      <Show when={record()?.id === id() && id() !== undefined}>
        <></>
      </Show>
    </Loading>
  );
}
