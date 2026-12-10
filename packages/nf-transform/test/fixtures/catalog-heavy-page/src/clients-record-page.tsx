import { query, useLocation, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { currentUser } from "karst/auth";
import { DetailList, RecordForm, RecordFormBody, RecordFormDialog, RecordFormButton, RecordFormSubmit, RecordValue, listHref, readableLabel } from "karst/catalog";
import { findById, relationshipOptions, update } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { Loading, Show, createMemo } from "solid-js";

/** @template-instance i:k1dcabde5ec r:a4c7ebca6c361e8095142e7457bfff66 */
export function ClientsRecordPage() {
  const collection = "clients";
  const params = useParams();
  const location = useLocation();
  const id: () => string | undefined = () => params.id;
  return (
    <main class="mx-auto grid w-full max-w-3xl gap-6 px-4 py-8 sm:px-6">
      <Show when={listHref(collection, location.pathname)}>
        {(href) => <nav>
  <a href={href()} class="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
    ← {readableLabel(collection)}
  </a>
</nav>}
      </Show>
      <Show when={id() !== undefined} fallback={
        <p role="alert">
          KST_ROUTE_PARAM_MISSING: This URL has no id parameter. End the route path with /:id.
        </p>
      }>
        <ClientsRecordPageDetail id={id} />
      </Show>
    </main>
  );
}
/** @template-instance-member i:k1dcabde5ec c:wkgdii 0 */
function ClientsRecordPageDetail(props: { id: () => string | undefined }) {
  const load = withLiveRefresh(query(async (id: string) => {
  "use server";
  const owner = undefined;
  const user = owner === undefined ? null : currentUser();
  const record = await findById({ collection: "clients", id: id, labels: true });
  return owner === undefined || user === null || record === null || (record as Readonly<Record<string, unknown>>)[owner] === user.id ? record : null;
}, "RecordDetail i:k1dcabde5ec/c:wkgdii/0;"));
  const id = props.id;
  const labelled = (rows2: readonly { readonly key: string; readonly header: string }[] | undefined) => rows2?.map((row2) => ({ key: row2.key, label: row2.header }));
  const colors = [] as readonly { readonly key: string; readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[];
  const fields = labelled([{ key: "name", header: "Name" }, { key: "email", header: "Email" }]);
  const actions = (rowId: string): JSX.Element => <>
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
</>;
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
