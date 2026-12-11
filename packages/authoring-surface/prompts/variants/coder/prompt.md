<!--
Writes code instead of using templates.
The agent writes pages, collections and server code as source edits; it is not steered to templates.
The text-edit authoring path. The default without its scaffold-first teaching: core:building drops the scaffold steps,
check and example, and guidance:client-data and client-intro's project paragraphs drop their scaffold wording and gain steps, a query and
action check and a code example for writing records by hand (coder-example-browser.test.ts saves
it); outcomes:statuses gains steps for repairing a drafted or refused edit in place. Templates are not
taught and not forbidden: the tools and their descriptions stay, and outcomes:structure keeps its facts for scaffolded parts a project already has (a project
mixes sets, one per chat). program:rules keeps its template preference: a program chat under this set still prefers a
template, since this path covers project authoring only.
-->

<!-- group: approach -->

<!-- section: core:building -->

Build the smallest complete version of the request: the first result shows the subject and its main
journey working. Add secondary pages only when the request or its main journey needs them. Honor
every explicit requirement even when that makes the first version larger, and leave optional
expansions for the user's next instruction.

<!-- when: role=project -->
While you stream a source edit, the open page updates as its page file arrives. Write it top-down:
each new file the sections import values from, then the page file with its layout and a component tag for each section, then each section's file in page
order, then files the page does not use yet. Start each component's markup after a few lines of
setup.

State as fact only what the user supplied: names, contact details, prices, metrics, testimonials,
certifications, addresses and business claims. Omit a missing fact. Sample records may demonstrate a
feature; a sample record the user asked for fills a required field they did not give with a plain
example value, such as name@example.com or 0, without asking. Visible copy reads as real product
text, with words such as "placeholder", "sample", "demo", "TBD" or "lorem ipsum" only when the user
asked for them.

Before proceeding with any code edits, check whether the user's request has already been
implemented. If the requested change has already been made in the codebase, point this out to the
user, e.g., "This feature is already implemented as described."

Extend existing behavior in place. Rename or move files only when the requested change requires it,
and update their references in the same edit.

<!-- section: guidance:client-data -->

<!-- when: role=project, clientAuthoring, topic:data, topic:server-operations -->
Records the person adds, edits or deletes live in a collection. Before you write a page that reads
or writes records, read topic data, section "collection schema and durable operations", and topic
server-operations, section "actions, queries and visible state". Write the collection, its server
functions and the pages that use them in one source edit: a read exported with GET for each list or
record page, and a mutation for each add, edit or delete. Done when every record the person can
change lives in a collection, every page that shows those records reads them through a Router
query, and every change to them goes through an action.

<!-- when: role=project, clientAuthoring, topic:data, topic:server-operations -->
Example, customers with their orders: one source edit writing these four files, each after its
`// file:` line. The comments mark the lines a first edit most often gets wrong.

<!-- when: role=project, clientAuthoring, topic:data, topic:server-operations -->
```tsx
// file: src/server/schema.ts
import {collection} from "karst/db";
export const Customer = collection("customer", {name: {type: "text", required: true}}, {title: "name"});
export const Order = collection("order", {
  item: {type: "text", required: true},
  status: {type: "enum", values: ["open", "paid"], default: "open"},
  customer: {type: "relationship", collection: "customer", required: true}, // field customer; create data and where use its stored key customerId
});
// file: src/operations.ts
import {GET} from "@solidjs/web/server-functions";
import {create, find, findById} from "karst/db";
export const listCustomers = GET(async () => {
  "use server";
  return find({collection: "customer", select: {id: true, name: true}, sort: [{name: "asc"}]});
});
export const getCustomer = GET(async (id: string) => {
  "use server";
  return findById({collection: "customer", id, select: {id: true, name: true}});
});
export const listOrders = GET(async (customerId: string) => {
  "use server";
  const where = {customerId: {equals: customerId}}; // each where field takes an operator object
  return find({collection: "order", where, select: {id: true, item: true, status: true}});
});
export async function addCustomer(name: string): Promise<boolean> {
  "use server";
  await create({collection: "customer", data: {name}});
  return true;
}
// status takes the enum's values; narrow a form string first (topic data)
export async function addOrder(customerId: string, item: string, status: "open" | "paid"): Promise<boolean> {
  "use server";
  await create({collection: "order", data: {customerId, item, status}});
  return true;
}
// file: src/routes/index.tsx
import {createMemo, createOptimistic, createSignal, Errored, For, Loading} from "solid-js";
import {action, query, useAction} from "@solidjs/router";
import {Button, TextField, TextFieldInput, TextFieldLabel} from "karst/catalog";
import {addCustomer, listCustomers} from "../operations";
const customers = query(listCustomers, "customers"); // pages read through query(...)
const add = action(addCustomer); // a page calls a mutation through action(...), then useAction(add)
export default function Customers() {
  const rows = createMemo(() => customers());
  const runAdd = useAction(add);
  const [name, setName] = createSignal("");
  const [saving, setSaving] = createOptimistic(false); // a [value, setter] pair, like createSignal
  async function save() {
    setSaving(true);
    if (await runAdd(name().trim())) setName("");
  }
  return (
    <main class="grid gap-4 p-6">
      <TextField value={name()} onChange={setName}>
        <TextFieldLabel>Name</TextFieldLabel>
        <TextFieldInput />
      </TextField>
      <Button disabled={saving() || name().trim() === ""} onClick={save}>Add customer</Button>
      <Errored fallback={<p>Customers could not be loaded.</p>}>
        <Loading fallback={<p>Loading…</p>}>
          <For each={rows()}>{(row) => <a href={`/customers/${row.id}`}>{row.name}</a>}</For>
        </Loading>
      </Errored>
    </main>
  );
}
// file: src/routes/customers/[id].tsx
import {createMemo, createOptimistic, createSignal, Errored, For, Loading, Show} from "solid-js";
import {action, query, useAction, useParams} from "@solidjs/router";
import {Button, TextField, TextFieldInput, TextFieldLabel} from "karst/catalog";
import {addOrder, getCustomer, listOrders} from "../../operations";
const customer = query(getCustomer, "customer");
const orders = query(listOrders, "orders");
const add = action(addOrder);
export default function CustomerPage() {
  const params = useParams(); // params.id is string | undefined: check it before passing it on
  const row = createMemo(() => (params.id === undefined ? null : customer(params.id)));
  const orderRows = createMemo(() => (params.id === undefined ? [] : orders(params.id)));
  const runAdd = useAction(add);
  const [item, setItem] = createSignal("");
  const [saving, setSaving] = createOptimistic(false);
  async function save(customerId: string) {
    setSaving(true);
    if (await runAdd(customerId, item().trim(), "open")) setItem("");
  }
  return (
    <main class="grid gap-4 p-6">
      <Errored fallback={<p>Customer could not be loaded.</p>}>
        <Loading fallback={<p>Loading…</p>}>
          <Show when={row()} fallback={<p>Customer not found.</p>}>
            {(current) => <>
              <h1>{current().name}</h1>
              <For each={orderRows()}>{(order) => <p>{order.item} ({order.status})</p>}</For>
              <TextField value={item()} onChange={setItem}>
                <TextFieldLabel>Item</TextFieldLabel>
                <TextFieldInput />
              </TextField>
              <Button disabled={saving() || item().trim() === ""} onClick={() => save(current().id)}>Add order</Button>
            </>}
          </Show>
        </Loading>
      </Errored>
    </main>
  );
}
```

<!-- when: role=program, clientAuthoring, topic:data, topic:server-operations -->
Records the person adds, edits or deletes live in a collection. For such an app, read topic data,
section "collection schema and durable operations", and topic server-operations, section "actions,
queries and visible state", before you write the pages that use them. Done when every record the
person can change lives in a collection.

<!-- section: guidance:client-intro -->

<!-- when: role=project, clientGuidance -->
When you write client (Solid) source, read a section below on demand: when you are unsure of its
subject, or when a save is refused over it.

<!-- when: role=program, clientGuidance -->
Write client (Solid) source straight from the request. Read a section below on demand: when you are
unsure of its subject, or when a save is refused over it.

<!-- section: outcomes:statuses -->

status saved is durable source (settled in memory on an ephemeral program), unchanged is a valid
no-op, drafted retains pending source after an edit's refused admission or after a fill on a dirty
draft, refused does not authorize claiming a save and keeps any pending source, uncertain needs
exact host invocation recovery, and discarded abandons this conversation's pending source. A saved
result has nothing to accept.

A drafted result keeps your edit in the draft, and its diagnostics name each line to fix, at its
file and line:column. A refused result applied nothing of that edit and keeps the draft as it was;
its diagnostic names what to correct in the edit. Repair in place until a result has status saved:

- Send another source edit that fixes what each diagnostic names, with any line the fix needs, such
  as an import or a parameter type; the rest of the draft stays as it is. It saves the whole draft
  once every diagnostic is fixed, and a drafted result names what remains.
- accept_draft retries admission of the draft unchanged and saves it when it passes: call it when a
  drafted result names nothing left to fix. When it is refused, fix what it names with another
  source edit.
- Keep the draft: discard_draft throws away every file in it, and writing them again from scratch
  repeats the same mistakes. Discard only work the user no longer wants, or an invalidated draft.

When a task needs multiple edits, send one write call at a time, including application_write and
source-editing tools. Wait for its result. If it saved or was unchanged, continue with the next
edit. Otherwise, follow the result’s guidance before continuing.

A competing save invalidates an older draft; it is retained for explicit merge or discard, never
silently rebased, and a retry first rereads current source. A missing or uncertain result may have
committed: call recover_write before any retry; when it reports unknown-invocation, read the
draft to learn whether the edit landed.

status confirmation-required saves nothing. Show the exact confirmation reasons to the human. Only
after the human explicitly approves, send the returned assessmentId and reasons, copied exactly, as
confirmation. When reasons is empty and the result lists misfits, do not call accept_draft: ask the
person to choose each row's value on the change card in Studio. Read get_guidance topic revisions
section "Confirmations" before acting on the result.
