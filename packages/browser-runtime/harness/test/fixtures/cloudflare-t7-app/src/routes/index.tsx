import { createMemo, createSignal, For, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { Button } from "karst/catalog";
import { Plus, Trash2 } from "@lucide/solid";
import { update } from "karst/db";
import { addItem, listItems, removeItem } from "../operations";

const items = query(listItems, "items");
const add = action(addItem);
const drop = action(removeItem);
/** Module scope: the inline server function below closes over it. */
const NOTE_PREFIX = "inline";

export default function Home() {
  const rows = createMemo(() => items());
  const runAdd = useAction(add);
  const runDrop = useAction(drop);
  const [last, setLast] = createSignal("none");
  /** An inline server function: declared inside the component, closing over module bindings. */
  async function annotate(id: string, note: string) {
    "use server";
    "use autocommit";
    return update({ collection: "item", id, data: { title: `${NOTE_PREFIX}:${note}` } });
  }
  return (
    <main class="mx-auto max-w-2xl p-6">
      <h1 class="text-3xl font-semibold tracking-tight">Items page</h1>
      <nav class="mt-2 flex gap-4 text-sm text-muted-foreground"><a href="/about">About</a></nav>
      <div class="mt-6 flex gap-2">
        <Button id="add" onClick={async () => { const r = await runAdd("from-click"); setLast(`${r.id}:${r.by}:${r.runtime}`); }}><Plus class="size-4" /> Add</Button>
        <Button id="annotate" variant="outline" onClick={async () => { const first = rows()[0]; if (!first) return; const r = await annotate(first.id, "closure"); setLast(`annotated:${r?.title}:${r?.by}`); }}>Annotate first</Button>
        <Button id="double" variant="ghost" onClick={async () => { const v = await (async (n: number) => { "use server"; return n * NOTE_PREFIX.length; })(3); setLast(`double:${v}`); }}>Arrow</Button>
      </div>
      <p id="last" class="mt-4 font-mono text-sm">{last()}</p>
      <Loading fallback={<p>Loading</p>}>
        <p id="count">count={rows().length}</p>
        <ul class="mt-2 divide-y">
          <For each={rows()} keyed={(r) => r.id}>{(r) => (
            <li class="flex items-center justify-between py-2"><a href={`/items/${r().id}`}>{r().title}</a> <span class="text-xs">({r().by})</span>
              <Button variant="ghost" size="icon" aria-label="Delete" onClick={() => runDrop(r().id)}><Trash2 class="size-4" /></Button></li>
          )}</For>
        </ul>
      </Loading>
    </main>
  );
}
