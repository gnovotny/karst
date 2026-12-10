/**
 * The ESM attachment corpus for binding facts: the sources the client-compiler attachment tests
 * (`attachment-hooks`, `attachment-contract`, `attachment-runtime`, `attachment-activation`, the
 * attachment cost fixtures) and the identity-transform tests compile with hooks on, plus shapes
 * those tests do not reach (patterns, nested scopes, row callbacks of every native control).
 */
type Corpus = Readonly<Record<string, readonly { path: string; source: string }[]>>;

const main = (source: string) => [{ path: "app/main.tsx", source }];

const THING = {
  path: "app/thing.tsx",
  source: `import { createContext } from "solid-js";
export const Ctx = createContext("light");
export function useThing() { return [1, (value: number) => value]; }
`,
};

const ROWS = (meta: string) => `import { createSignal, createStore, For } from "solid-js";
function Row(props: { row: { id: string }; log: (entry: string) => void }) {
  const [editing, setEditing] = createSignal(false);
  const [meta, setMeta] = createSignal<{ text: string } | null>(${meta});
  const [draft, setDraft] = createStore({ nested: { edits: 0 } });
  return <tr><td><button onClick={() => { setEditing(!editing()); setDraft((d) => { d.nested.edits += 1; }); props.log("native:" + props.row.id); }}>Edit</button></td><td>{editing() ? "editing" : "idle"}</td><td>{props.row.id + ":" + draft.nested.edits}</td></tr>;
}
export function label() { return "label"; }
export default function Orders(props: { rows: { id: string }[]; log: (entry: string) => void }) {
  const [title, setTitle] = createSignal("orders");
  return <table><caption>{title()}</caption><tbody><For each={props.rows}>{(row) => <Row row={row} log={props.log} />}</For></tbody></table>;
}
`;

export const ATTACHMENT_FACT_CORPUS: Corpus = Object.freeze({
  "attachment-hooks rows": [
    {
      path: "app/rows.tsx",
      source: `import { createSignal, For, Show } from "solid-js";
import { Card } from "./card";
export default function Rows(props: { rows: string[] }) {
  let count = 0;
  const [editing, setEditing] = createSignal(false);
  const edit = () => setEditing(true);
  const cell = () => <i>helper</i>;
  return <table><tbody><For each={props.rows}>{(row) => <tr><td>{row}</td><td><button onClick={edit}>Edit</button></td></tr>}</For></tbody>
    <tfoot><tr><td {...props}><b>x</b></td><td><em onMouseEnter={() => setEditing(false)}>t</em>{cell()}</td>
    <td><Show when={editing()}><>a<b>frag</b></></Show><Card /><a>z</a></td></tr></tfoot></table>;
}
`,
    },
    { path: "app/card.tsx", source: `export const Card = () => <p><b>card</b></p>;\n` },
  ],
  "attachment-hooks svg": main(`import { For } from "solid-js";
export function Chart(props: { w: number }) { return <g><circle r={1} /><rect width={props.w} /></g>; }
export default function Plot(props: { rows: string[] }) {
  return <svg><For each={props.rows}>{(r) => <g><text>{r}</text><circle r={2} /></g>}</For></svg>;
}
`),
  "attachment-contract kinds": [
    THING,
    {
      path: "app/kinds.tsx",
      source: `import { createMemo, createOptimistic, createOptimisticStore, createProjection, createSignal, createStore, For,
  getOwner, useContext as readContext } from "solid-js";
import * as Solid from "solid-js";
import { useThing, Ctx } from "./thing";
export default function Kinds(props: { rows: string[]; initial: boolean }) {
  let count = 0;
  const [editing, setEditing] = createSignal(false);
  const [follows, setFollows] = createSignal(() => props.initial);
  const [initial] = createSignal(props.initial);
  const [store, setStore] = createStore({ a: 1 });
  const [derivedStore, setDerivedStore] = createStore((draft: { a: number }) => { draft.a = count; }, { a: 0 });
  const [ns] = Solid.createSignal(1);
  const memo = createMemo(() => count);
  const projection = createProjection((draft: { a: number }) => { draft.a = 1; }, { a: 0 });
  const [optimistic, setOptimistic] = createOptimistic(0);
  const [optimisticFrom] = createOptimistic(() => count);
  const [optimisticStore, setOptimisticStore] = createOptimisticStore({ a: 1 });
  const [optimisticDerived, setOptimisticDerived] = createOptimisticStore((draft: { a: number }) => { draft.a = count; }, { a: 0 });
  const [nsDerived] = Solid.createSignal(() => count);
  const theme = readContext(Ctx);
  const owner = getOwner();
  const [thing, setThing] = useThing();
  const sig = createSignal(0);
  const label = "x";
  function helper() { return 1; }
  const rows = <For each={props.rows}>{(row, index) => {
    const label = "x";
    return <tr><td><button onClick={() => setEditing(index() > 0)}>{row}</button></td></tr>;
  }}</For>;
  const [late, setLate] = createSignal(0);
  return <table><tbody>{rows}</tbody><tfoot><tr><td><b>{label}</b></td></tr></tfoot></table>;
}
`,
    },
  ],
  "attachment-contract shadow":
    main(`import { createSignal as signal, createStore } from "solid-js";
export default function Shadow(props: { start: number }) {
  const createSignal = (value: number) => [() => value, (next: number) => next];
  const [local, setLocal] = createSignal(1);
  const [aliased] = signal(1);
  const [fromCall] = signal(props.start + 1);
  const [fromMember] = signal(props.start);
  const [fromCallee] = signal(Math.max(1, 2));
  const [templated] = signal(\`a\${props.start}\`);
  const [store] = createStore(props as { start: number });
  const [first, second, third] = signal(0);
  const element = signal(0)[0];
  const sum = props.start + Math.max(1, 2);
  const choice = props.start > 0 ? "a" : "b";
  const record = { at: Date.now() };
  const lazy = () => Math.max(props.start, 1);
  return <p><i>{local()}</i></p>;
}
`),
  "attachment-contract rows": [
    THING,
    {
      path: "app/rows.tsx",
      source: `import { createSignal, For } from "solid-js";
import { useThing } from "./thing";
export default function Rows(props: { rows: string[] }) {
  let count = 0;
  const [editing, setEditing] = createSignal(false);
  const [thing, setThing] = useThing();
  const label = "rows";
  const edit = () => setEditing(true);
  return <table><tbody><For each={props.rows}>{(row, index) => <tr><td>{row}</td><td><button onClick={edit}>Edit</button></td></tr>}</For></tbody>
    <tfoot><tr><td><b>{label}</b></td></tr></tfoot></table>;
}
`,
    },
  ],
  "attachment-runtime rows": main(`import { createSignal, For } from "solid-js";
export default function Rows(props: { rows: string[] }) {
  const [picked, setPicked] = createSignal("none");
  const pick = (row: string) => setPicked(row);
  return <section><p onMouseEnter={() => setPicked("hover")}>{picked()}</p><ul><For each={props.rows}>{(row) => <li><button onClick={() => pick(row)}>{row}</button><i>{row}</i></li>}</For></ul></section>;
}
`),
  "attachment-runtime show": main(`import { Show } from "solid-js";
export function Wrap(props: { children?: any }) { return <div>{props.children}{props.children}</div>; }
export default function App(props: { on: () => boolean }) {
  return <main><Show when={props.on()}><p><b>shown</b><i>tail</i></p></Show><Wrap><p><s>s</s><u>u</u></p></Wrap></main>;
}
`),
  "attachment-runtime lexical": main(`import { For } from "solid-js";
export default function Lex(props: { rows: string[]; probe: () => unknown }) {
  const seen = props.probe();
  let late = 1;
  const fixed = 2;
  const label = "outer";
  function show() { late = late + 1; return late; }
  return <ul><li><button onClick={show}>{seen}</button></li><For each={props.rows}>{(label) => <li><b onClick={show}>{label}</b></li>}</For></ul>;
}
`),
  "attachment-activation orders": main(`import { createSignal, For } from "solid-js";
export default function Orders(props: { rows: { id: string }[]; log: (entry: string) => void }) {
  const [title, setTitle] = createSignal("orders");
  return <table><caption>{title()}</caption><tbody><For each={props.rows}>{(row) => {
    const [editing, setEditing] = createSignal(false);
    const [meta, setMeta] = createSignal<{ text: string } | null>({ text: row.id });
    return <tr><td><input /><button onClick={() => { setEditing(!editing()); props.log("native:" + row.id); }}>Edit</button></td><td><b onClick={() => setMeta(null)}>clear</b></td><td>{editing() ? "editing" : "idle"}</td></tr>;
  }}</For></tbody></table>;
}
`),
  "attachment-activation programs": main(`import { createSignal } from "solid-js";
const [confirming, setConfirming] = createSignal(false);
export function Delete(scope: { meta: () => { text: string }; editing: () => boolean }) {
  return <button class="delete" onClick={() => setConfirming(!confirming())}>{(confirming() ? "Confirm " : "Delete ") + scope.meta().text + (scope.editing() ? "*" : "")}</button>;
}
export function edit(scope: { setEditing: (value: boolean) => void }, event: Event) {
  scope.setEditing(true);
}
`),
  "attachment-activation optional handler":
    main(`export default function Orders(props: { onEdit?: () => void }) {
  return <table><tbody><tr><td><button onClick={props.onEdit}>Edit</button></td></tr></tbody></table>;
}
`),
  "attachment-activation panel": main(`import { createSignal, Show } from "solid-js";
export default function Panel(props: { open: () => boolean }) {
  const [label, setLabel] = createSignal("panel");
  return <section><Show when={props.open()}><div class="branch"><p class="anchor" onClick={() => setLabel("clicked")}>{label()}</p></div></Show><footer>end</footer></section>;
}
`),
  "attachment-activation rows v1": main(ROWS("{ text: props.row.id }")),
  "attachment-activation rows meta": main(
    ROWS(`props.row.id === "c" ? null : { text: props.row.id + "2" }`),
  ),
  "attachment-activation delete":
    main(`import { createSignal, createStore, onCleanup } from "solid-js";
const [audit, setAudit] = createStore({ entries: [] as string[] });
export async function remove(id: string) { "use server"; return "removed " + id; }
async function act(id: string) {
  const answer = await remove(id);
  setAudit((state) => { state.entries.push(answer); });
}
export function Delete(scope: {
  editing: () => boolean; setEditing: (value: boolean) => void; meta: () => { text: string } | null;
  draft: { nested: { edits: number } };
}) {
  const editing = scope.editing;
  const setEditing = scope.setEditing;
  const draft = scope.draft;
  const text = scope.meta()!.text;
  const [confirming, setConfirming] = createSignal(false);
  return <button class="delete" onClick={() => {
    if (!confirming()) { setConfirming(true); setAudit((state) => { state.entries.push("confirm"); }); return; }
    setEditing(false);
    void act(text);
  }}>{(confirming() ? "Confirm " : "Delete ") + text + " " + draft.nested.edits + (editing() ? "*" : "") + " #" + audit.entries.length}</button>;
}
`),
  "identity-transform cards": main(`export function App(props: {}) {
  return (
    <div>
      <Card />
      <Inner />
    </div>
  );
}
export function Card(props: {}) { return <div>c</div>; }
export function Inner(props: {}) { return <div>i</div>; }
`),
  "attachment-cost rows":
    main(`import { createSignal, createStore, For, onCleanup } from "solid-js";

type Item = { id: number; label: string };

const setters = new Map<number, (value: number) => void>();

export function Row(props: { row: Item }) {
  const [count, setCount] = createSignal(0);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [meta, setMeta] = createStore({ tags: { kind: "row", rank: props.row.id % 7 }, notes: ["n"] });
  setters.set(props.row.id, setCount);
  onCleanup(() => setters.delete(props.row.id));
  return (
    <tr data-row={props.row.id}>
      <td>{props.row.id}</td>
      <td>{props.row.label}</td>
      <td>{count()}</td>
      <td>{editing() ? "editing" : "idle"}</td>
      <td>{draft()}</td>
      <td>{meta.tags.kind}</td>
      <td class="edit" onClick={() => { setEditing(!editing()); setMeta((state) => { state.tags.rank = state.tags.rank + 1; }); }}>Edit</td>
      <td class="draft" onDblClick={() => setDraft(draft() + "x")}>Draft</td>
    </tr>
  );
}

export default function App() {
  const rows = Array.from({ length: 3 }, (_, id) => ({ id, label: "row " + id }));
  return (
    <table>
      <tbody>
        <For each={rows}>{(row) => <Row row={row} />}</For>
      </tbody>
    </table>
  );
}
`),
  // Shapes the attachment tests do not reach.
  "destructured props": main(`import { createSignal, For } from "solid-js";
export default function Plain({ title, rows }: { title: string; rows: string[] }) {
  const [open, setOpen] = createSignal(false);
  return <section><h1 onClick={() => setOpen(!open())}>{title}</h1><For each={rows}>{(row) => <p>{row}</p>}</For></section>;
}
export function Aliased({ title: heading, rows: items }: { title: string; rows: string[] }) {
  return <section><h1>{heading}</h1><For each={items}>{(item, at) => <p>{item}</p>}</For></section>;
}
`),
  patterns: main(`import { createSignal, For } from "solid-js";
export default function Patterns(props: { rows: { id: string; tags: string[] }[]; pair: [number, { k: string }, number] }) {
  const [a, { k }, c] = props.pair;
  const { x: [y], z } = { x: [1], z: 2 };
  const { p = 1, q, ...others } = { q: 2, r: 3 } as { p?: number; q: number; r: number };
  const [first = 0, , ...tail] = [1, 2, 3];
  let unset: number | undefined;
  const [value, setValue] = createSignal<number>(0);
  return <ul><For each={props.rows}>{({ id, tags: [tag] }, index) => <li><b onClick={() => setValue(index())}>{id + tag}</b></li>}</For>{a + k + c + y + z + p + q + first + tail.length + String(others) + String(unset) + value()}</ul>;
}
`),
  "nested scopes": main(`import { createSignal, For, Show, Switch, Match } from "solid-js";
export default function Nested(props: { rows: string[]; groups: string[][]; mode: string; item?: { name: string } }) {
  const [sel, setSel] = createSignal("");
  function format(text: string) { return text.toUpperCase(); }
  const named = function inner(n: number): number { return n <= 0 ? 0 : inner(n - 1); };
  if (props.mode === "groups") {
    const banner = "groups";
    return <div><h2>{banner}</h2>{props.groups.map((group, g) => <For each={group}>{(cell) => <span onClick={() => setSel(cell + g)}>{format(cell)}</span>}</For>)}</div>;
  }
  return <div>
    <Show when={props.item}>{(item) => <p onClick={() => setSel(item().name)}>{item().name}</p>}</Show>
    <Switch><Match when={props.item}>{(found) => <em>{found().name + named(1)}</em>}</Match></Switch>
    <For each={props.rows}>{function row(text, index) { const shown = format(text); return <i onClick={() => setSel(shown)}>{shown + index()}</i>; }}</For>
  </div>;
}
`),
  "overload literals": main(`import { createSignal, createMemo } from "solid-js";
export default function Literals(props: { n: number }) {
  const [wrapped] = createSignal((1));
  const [cast] = createSignal(2 as number);
  const [neg] = createSignal(-1);
  const [sum] = createSignal(props.n + 1);
  const [tpl] = createSignal(\`a\${props.n}\`);
  const [arr] = createSignal([1]);
  const [ident] = createSignal(props.n);
  const [nested] = createSignal({ at: Date.now() });
  const memo = createMemo(() => props.n) as () => number;
  const twice = (createMemo(() => props.n));
  const plain = \`x\` + String(props.n);
  const lazy = { run: () => Date.now() };
  const created = new Map<string, number>();
  return <p>{wrapped + cast + neg + sum + tpl() + arr + ident + nested + memo() + twice() + plain + lazy + created}</p>;
}
`),
  // Hosts inside loops see the loop binders.
  loops: main(`import { createSignal, For, Show } from "solid-js";
export default function Loops(props: { rows: string[]; grid: string[][] }) {
  const [sel, setSel] = createSignal("");
  const out = [];
  for (const [first, second = "d"] of props.grid) {
    const inner = first;
    out.push(<Show when={first}>{(v) => <b onClick={() => setSel(inner)}>{v() + second}</b>}</Show>);
  }
  for (let at = 0, cell = createSignal(0); at < 2; at += 1) {
    out.push(<Show when={props.rows[at]}>{(v) => <i>{v() + at + cell[0]()}</i>}</Show>);
  }
  return <div>{out}</div>;
}
`),
  // Hosts inside catch blocks see the catch binder, a pattern's names included.
  "catch patterns": main(`import { createSignal, For } from "solid-js";
export default function Caught(props: { rows: string[]; run: () => void }) {
  const [sel, setSel] = createSignal("");
  try {
    props.run();
  } catch ({ message, createSignal, detail: [first = 1, ...rest] }) {
    const [inner, setInner] = createSignal(message);
    return <ul><For each={props.rows}>{(row) => <li onClick={() => setInner(row + first + rest.length)}>{inner()}</li>}</For></ul>;
  }
  try {
    props.run();
  } catch (error) {
    const local = 1;
    return <ul><For each={props.rows}>{(row) => <li onClick={() => setSel(row + String(error) + local)}>{sel()}</li>}</For></ul>;
  }
  return <p>x</p>;
}
`),
  // Two row callbacks of one control element: neither is a host.
  "several row callbacks": main(`import { createSignal, For, Show } from "solid-js";
export default function Several(props: { on: boolean; item?: { name: string } }) {
  const [sel, setSel] = createSignal("");
  const b = "outer";
  return <div>
    <Show when={props.item}>{(a) => <For each={[a().name]}>{(n) => <i onClick={() => setSel(n)}>{b}</i>}</For>}{(b) => <u onClick={() => setSel(b().name)}>u</u>}</Show>
    <Show when={props.on}>{(one) => <s onClick={() => setSel("one")}>{String(one())}</s>}</Show>
  </div>;
}
`),
  "server function in a component": main(`import { createSignal, For } from "solid-js";
export default function Saver(props: { rows: string[] }) {
  const [saved, setSaved] = createSignal("");
  const save = async (text: string) => { "use server"; return text.trim(); };
  return <ul><For each={props.rows}>{(row) => <li><button onClick={async () => setSaved(await save(row))}>{saved()}</button></li>}</For></ul>;
}
`),
});
