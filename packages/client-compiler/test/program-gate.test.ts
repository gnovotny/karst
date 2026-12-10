/**
 * Program gate: the probe's native/interpreted proof rerun through production
 * compile, boot, admission and program client binding delivery in Chrome (`program-gate/`).
 *
 * The native arm is the application compiled by the real Karst client
 * compile and booted by the served library's `bootClientRevision`; it renders
 * a native twin of the program module (`Native<Name>` exports). The program
 * arm is the same authored source assembled and issued by project-service and
 * mounted with `mountProgramClient` over the library's
 * `installedClientImagePort`, under the owner of an application `ProgramHost`.
 * Both arms read and write the same application module instances through the
 * one cold module's store registry.
 *
 * Each case compares full `innerHTML`, values and per-arm owner/cleanup logs
 * after each later update. Per-arm logs: `app/log.ts` hands out one log per
 * component instance in render order; the native twin renders at boot, before
 * any program mount, so log 0 is native and log 1 is program.
 *
 * The server rows of the gate (independent instances, exact image/entry,
 * shared-state lifecycle) are in `app-host/test/program-server-runtime.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { runProgramGate, PROGRAM_PATH, type ProgramGate } from "./program-gate/harness";

const BROWSER_TIMEOUT_MS = 180_000;

// ---------------------------------------------------------------------------
// Shared application modules and helpers
// ---------------------------------------------------------------------------

const LOG_SOURCE = `export const logs: string[][] = [];

export function openLog(): (event: string) => void {
  const log: string[] = [];
  logs.push(log);
  return (event: string) => {
    log.push(event);
  };
}
`;

const DATA_SOURCE = `interface Waiter {
  readonly key: number;
  readonly resolve: (value: string) => void;
  readonly reject: (error: unknown) => void;
}

const waiting: Waiter[] = [];
const thrown: unknown[] = [];

export function fetchLabel(key: number): Promise<string> {
  return new Promise((resolve, reject) => {
    waiting.push({ key, resolve, reject });
  });
}

export function pendingKeys(): number[] {
  return waiting.map((waiter) => waiter.key);
}

export function resolveAll(prefix: string): number {
  const settled = waiting.splice(0);
  for (const waiter of settled) waiter.resolve(prefix + ":" + waiter.key);
  return settled.length;
}

export function rejectAll(): number {
  const settled = waiting.splice(0);
  for (const waiter of settled) {
    const error = Object.assign(new Error("boom:" + waiter.key), { marker: "app-marker" });
    thrown.push(error);
    waiter.reject(error);
  }
  return settled.length;
}

/** Identity check made in the page: is this the exact object the app rejected with? */
export function describeError(error: unknown): string {
  return [
    thrown.includes(error) ? "original" : "copy",
    error instanceof Error ? "Error" : "other",
    (error as { marker?: string } | null)?.marker ?? "no-marker",
    (error as Error | null)?.message ?? "no-message",
  ].join("|");
}
`;

/** `app/main.tsx` rendering each twin next to its program host, optionally inside a wrapper. */
function mainSource(
  pairs: readonly { readonly native: string; readonly twin: string; readonly program: string }[],
  wrapper?: { readonly module: string; readonly name: string },
): string {
  const twins = [...new Set(pairs.map((pair) => pair.twin))];
  const body = pairs
    .map(
      (pair) =>
        `<div id="mount-${pair.native}"><${pair.twin} /></div><ProgramHost id="${pair.program}" />`,
    )
    .join("");
  return [
    `import { ProgramHost } from "./host";`,
    ...(twins.length === 0 ? [] : [`import { ${twins.join(", ")} } from "./twin/Main";`]),
    ...(wrapper === undefined ? [] : [`import { ${wrapper.name} } from "${wrapper.module}";`]),
    `export function App() {`,
    wrapper === undefined
      ? `  return <main>${body}</main>;`
      : `  return <main><${wrapper.name}>${body}</${wrapper.name}></main>;`,
    `}`,
    ``,
  ].join("\n");
}

const ARMS = ["native", "program"] as const;
type Arm = (typeof ARMS)[number];

interface Step {
  readonly label: string;
  /** Applied to each arm's mount in turn (native first). */
  readonly each?: (gate: ProgramGate, mount: Arm) => Promise<void>;
  /** Applied once to shared application state. */
  readonly both?: (gate: ProgramGate) => Promise<void>;
}

type Recorded<S> = Record<
  Arm,
  { readonly label: string; readonly html: string; readonly extra: S }[]
>;

async function record<S>(
  gate: ProgramGate,
  steps: readonly Step[],
  extra: (gate: ProgramGate, mount: Arm) => Promise<S>,
): Promise<Recorded<S>> {
  const out: Recorded<S> = { native: [], program: [] };
  const snapshot = async (label: string) => {
    for (const arm of ARMS)
      out[arm].push({ label, html: await gate.html(arm), extra: await extra(gate, arm) });
  };
  await gate.settle();
  await snapshot("initial");
  for (const step of steps) {
    for (const arm of ARMS) await step.each?.(gate, arm);
    await step.both?.(gate);
    await gate.settle();
    await snapshot(step.label);
  }
  return out;
}

async function logs(gate: ProgramGate): Promise<Record<Arm, string[]>> {
  const all = await gate.appValue<string[][]>("app/log.ts", "logs");
  expect(all).toHaveLength(2);
  return { native: all[0]!, program: all[1]! };
}

async function optionalText(
  gate: ProgramGate,
  mount: string,
  selector: string,
): Promise<string | null> {
  return (await gate.count(mount, selector)) === 0 ? null : gate.text(mount, selector);
}

const click = (selector: string) => (gate: ProgramGate, mount: Arm) => gate.click(mount, selector);
const count = (log: readonly string[], event: string) =>
  log.filter((entry) => entry === event).length;
const PAIR = [{ native: "native", twin: "", program: "program" }] as const;
const single = (twin: string) => mainSource([{ ...PAIR[0], twin }]);

/** One twin/program pair of component `entry`, logs and data modules included. */
function pairCase(program: string, entry: string, extraApp: Readonly<Record<string, string>> = {}) {
  return {
    app: { "app/log.ts": LOG_SOURCE, ...extraApp, "app/main.tsx": single(`Native${entry}`) },
    program,
    mounts: [{ id: "program", entry }],
  };
}

// ---------------------------------------------------------------------------
// Row 1: counter, memo and effect, later browser events
// ---------------------------------------------------------------------------

const COUNTER_SOURCE = `import { createEffect, createMemo, createSignal } from "solid-js";
import { openLog } from "../../app/log";

export function Counter() {
  const log = openLog();
  const [count, setCount] = createSignal(0);
  const doubled = createMemo(() => {
    log("memo:" + count());
    return count() * 2;
  });
  createEffect(() => doubled(), (value) => {
    log("effect:" + value);
  });
  return (
    <div>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <button id="add5" onClick={() => setCount(count() + 5)}>add5</button>
      <span id="count">{count()}</span>
      <span id="doubled" data-parity={doubled() % 4 === 0 ? "even" : "odd"}>{doubled()}</span>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 2: application context and hook at the actual mount's provider
// ---------------------------------------------------------------------------

const ACCOUNT_APP = `import { createContext, createSignal, useContext } from "solid-js";

export const GUEST = { name: () => "guest", tier: "none" };
export const AccountContext = createContext(GUEST);

export function useAccount() {
  return useContext(AccountContext);
}

const [name, setName] = createSignal("ada");
export const PROVIDED = { name, tier: "gold" };

export function rename(next: string) {
  setName(next);
}

export function AccountProvider(props: { children?: unknown }) {
  return <AccountContext value={PROVIDED}>{props.children}</AccountContext>;
}
`;

const ACCOUNT_PANEL = `import { useContext } from "solid-js";
import { AccountContext, GUEST, PROVIDED, useAccount } from "../../app/account";

export function Panel() {
  const viaHook = useAccount();
  const viaContext = useContext(AccountContext);
  return (
    <div>
      <span id="hook">{viaHook.name()}</span>
      <span id="ctx">{viaContext.name()}</span>
      <span id="tier">{viaContext.tier}</span>
      <span id="same">{viaHook === viaContext ? "same" : "different"}</span>
      <span id="source">{viaContext === PROVIDED ? "provided" : viaContext === GUEST ? "default" : "copy"}</span>
    </div>
  );
}
`;

const ACCOUNT_MAIN = `import { ProgramHost } from "./host";
import { AccountProvider } from "./account";
import { NativePanel } from "./twin/Main";

export function App() {
  return (
    <main>
      <AccountProvider>
        <div id="mount-native"><NativePanel /></div>
        <ProgramHost id="program" />
      </AccountProvider>
      <div id="mount-native-out"><NativePanel /></div>
      <ProgramHost id="program-out" />
    </main>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 3: an exported store and signal written from both sides
// ---------------------------------------------------------------------------

const CART_APP = `import { createSignal, createStore } from "solid-js";

export const [cart, setCart] = createStore({
  owner: { name: "ada" },
  items: [{ id: 1, label: "apple" }],
});
export const [count, setCount] = createSignal(0);

export function addItem(label: string) {
  setCart((draft) => {
    draft.items.push({ id: draft.items.length + 100, label });
  });
}

export function renameOwner(name: string) {
  setCart((draft) => {
    draft.owner.name = name;
  });
}

export function labels() {
  return cart.items.map((item) => item.label).join(",");
}

export const items = () => cart.items;
`;

const CART_VIEW = `import { For } from "solid-js";
import { cart, count, items, setCart, setCount } from "../../app/cart";

export function CartView() {
  return (
    <div>
      <span id="owner">{cart.owner.name}</span>
      <span id="size">{cart.items.length}</span>
      <ul id="rows">
        <For each={cart.items}>{(item) => <li>{item.label}</li>}</For>
      </ul>
      <p id="mapped">{items().map((item) => item.label).join("|")}</p>
      <span id="value">{count()}</span>
      <button id="add" onClick={() => setCart((draft) => { draft.items.push({ id: draft.items.length + 200, label: "pear" }); })}>add</button>
      <button id="rename" onClick={() => setCart((draft) => { draft.owner.name = "grace"; })}>rename</button>
      <button id="drop" onClick={() => setCart((draft) => { draft.items.splice(0, 1); })}>drop</button>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <button id="times" onClick={() => setCount((prev) => prev * 10)}>times</button>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 4: exported functions and retained callbacks
// ---------------------------------------------------------------------------

const EVENTS_APP = `import { createSignal } from "solid-js";

const [log, setLog] = createSignal("");
export const logText = () => log();

export function record(entry: string) {
  setLog(log() === "" ? entry : log() + "," + entry);
}

const listeners: ((tick: number) => void)[] = [];
let ticks = 0;

export function onTick(listener: (tick: number) => void) {
  listeners.push(listener);
}

export function tick() {
  ticks += 1;
  for (const listener of listeners) listener(ticks);
  return listeners.length;
}
`;

const EVENTS_VIEW = `import { createSignal } from "solid-js";
import { logText, onTick, record } from "../../app/events";

export function Retained() {
  const [seen, setSeen] = createSignal(0);
  onTick((tick) => setSeen(tick * 2));
  return (
    <div>
      <button id="rec" onClick={() => record("r" + seen())}>rec</button>
      <span id="log">{logText()}</span>
      <span id="seen">{seen()}</span>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 5: Show and For ownership and cleanup
// ---------------------------------------------------------------------------

const SHOW_SOURCE = `import { createSignal, onCleanup, Show } from "solid-js";
import { openLog } from "../../app/log";

function On(props: { log: (event: string) => void; n: number }) {
  props.log("on:mount");
  onCleanup(() => props.log("on:cleanup"));
  return <p id="on">on {props.n}</p>;
}

function Off(props: { log: (event: string) => void }) {
  props.log("off:mount");
  onCleanup(() => props.log("off:cleanup"));
  return <p id="off">off</p>;
}

export function Toggle() {
  const log = openLog();
  const [on, setOn] = createSignal(false);
  const [n, setN] = createSignal(0);
  return (
    <div>
      <button id="toggle" onClick={() => setOn(!on())}>toggle</button>
      <button id="bump" onClick={() => setN(n() + 1)}>bump</button>
      <Show when={on()} fallback={<Off log={log} />}>
        <On log={log} n={n()} />
      </Show>
    </div>
  );
}
`;

const FOR_SOURCE = `import { createEffect, createSignal, For, onCleanup } from "solid-js";
import { openLog } from "../../app/log";

function Row(props: { item: string; index: () => number; selected: () => string; log: (event: string) => void }) {
  props.log("mount:" + props.item);
  onCleanup(() => props.log("cleanup:" + props.item));
  createEffect(() => props.selected() === props.item, (isSelected) => {
    props.log("effect:" + props.item + ":" + isSelected);
  });
  return <li class={props.selected() === props.item ? "row selected" : "row"}>{props.index()}:{props.item}</li>;
}

export function List() {
  const log = openLog();
  const [items, setItems] = createSignal(["a", "b", "c"]);
  const [selected, setSelected] = createSignal("a");
  return (
    <div>
      <button id="add" onClick={() => setItems([...items(), "d"])}>add</button>
      <button id="remove-b" onClick={() => setItems(items().filter((item) => item !== "b"))}>remove</button>
      <button id="reverse" onClick={() => setItems(items().slice().reverse())}>reverse</button>
      <button id="select-d" onClick={() => setSelected("d")}>select</button>
      <button id="clear" onClick={() => setItems([])}>clear</button>
      <ul>
        <For each={items()} fallback={<li id="empty">empty</li>}>
          {(item, index) => <Row item={item} index={index} selected={selected} log={log} />}
        </For>
      </ul>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 6: async memo under Loading; a rejected read reaching Errored
// ---------------------------------------------------------------------------

const LOADING_SOURCE = `import { createMemo, createSignal, isPending, Loading } from "solid-js";
import { fetchLabel } from "../../app/data";
import { openLog } from "../../app/log";

export function AsyncView() {
  const log = openLog();
  const [key, setKey] = createSignal(1);
  const label = createMemo(() => {
    log("fetch:" + key());
    return fetchLabel(key());
  });
  return (
    <div>
      <button id="next" onClick={() => setKey(key() + 1)}>next</button>
      <Loading fallback={<p id="loading">loading</p>}>
        <p id="value">{label()}</p>
        <span id="pending">{isPending(() => label()) ? "pending" : "idle"}</span>
      </Loading>
    </div>
  );
}
`;

const ERRORED_SOURCE = `import { createMemo, Errored, Loading } from "solid-js";
import { describeError, fetchLabel } from "../../app/data";
import { openLog } from "../../app/log";

export function Failing() {
  const log = openLog();
  const label = createMemo(() => {
    log("fetch");
    return fetchLabel(1);
  });
  return (
    <div>
      <Errored fallback={(err, reset) => (
        <div id="error">
          <span id="described">{describeError(err())}</span>
          <button id="retry" onClick={() => reset()}>retry</button>
        </div>
      )}>
        <Loading fallback={<p id="loading">loading</p>}>
          <p id="value">{label()}</p>
        </Loading>
      </Errored>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 7: await handler
// ---------------------------------------------------------------------------

const AWAIT_HANDLER_SOURCE = `import { createSignal } from "solid-js";
import { describeError, fetchLabel } from "../../app/data";
import { openLog } from "../../app/log";

export function Saver() {
  const log = openLog();
  const [status, setStatus] = createSignal("idle");
  return (
    <div>
      <button id="save" onClick={async () => {
        setStatus("saving");
        try {
          const saved = await fetchLabel(7);
          setStatus("saved:" + saved);
        } catch (error) {
          setStatus("failed:" + describeError(error));
        } finally {
          log("finally");
        }
      }}>save</button>
      <span id="status">{status()}</span>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 8: dispose one of two program mounts; its retained callbacks refuse
// ---------------------------------------------------------------------------

const STATE_SOURCE = `import { createContext, createSignal, createStore, flush } from "solid-js";

export const [count, setCount] = createSignal(0);
export const [theme, setTheme] = createSignal("light");
export const [list, setList] = createStore<{ items: string[] }>({ items: ["x", "y"] });
export const ThemeContext = createContext<() => string>();

export function addItem(item: string): void {
  setList((draft) => {
    draft.items.push(item);
  });
  flush();
}

export function writeCount(value: number): number {
  setCount(value);
  flush();
  return count();
}

export function writeTheme(value: string): string {
  setTheme(value);
  flush();
  return theme();
}

/** Render order: the native twin boots first, then the program mounts in order. */
const names = ["N", "A", "B"];
let claimed = 0;
export function claim(): string {
  return names[claimed++] ?? "?";
}

export const log: string[] = [];
export function record(entry: string): void {
  log.push(entry);
}

const registry: Record<string, (delta: number) => string> = {};
export function register(who: string, callback: (delta: number) => string): void {
  registry[who] = callback;
}

export function callRegistered(who: string, delta: number) {
  const callback = registry[who];
  if (callback === undefined) return { missing: who };
  try {
    const value = callback(delta);
    flush();
    return { ok: value };
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; message?: unknown };
    return { threw: { name: e.name, code: e.code, message: e.message } };
  }
}
`;

const SHELL_SOURCE = `import type { JSX } from "solid-js";
import { theme, ThemeContext } from "./state";

export function Shell(props: { children?: JSX.Element }) {
  return <ThemeContext value={theme}>{props.children}</ThemeContext>;
}
`;

const PANEL_SOURCE = `import { createEffect, For, onCleanup, useContext } from "solid-js";
import { claim, count, list, record, register, setCount, ThemeContext } from "../../app/state";

export function Panel() {
  const who = claim();
  const theme = useContext(ThemeContext);
  createEffect(
    () => count(),
    (value) => {
      record(who + ":effect:" + value);
      return () => record(who + ":effect-cleanup:" + value);
    },
  );
  onCleanup(() => record(who + ":panel-cleanup"));
  register(who, (delta) => {
    setCount(count() + delta);
    return who + ":" + count();
  });
  return (
    <div>
      <span id="who">{who}</span>
      <span id="count">{count()}</span>
      <span id="theme">{theme()}</span>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <ul>
        <For each={list.items}>
          {(item) => {
            onCleanup(() => record(who + ":row-cleanup:" + item));
            return <li>{item}</li>;
          }}
        </For>
      </ul>
    </div>
  );
}
`;

const PANEL_MAIN = `import { ProgramHost } from "./host";
import { Shell } from "./shell";
import { NativePanel } from "./twin/Main";

export function App() {
  return (
    <Shell>
      <div id="mount-N"><NativePanel /></div>
      <ProgramHost id="A" />
      <ProgramHost id="B" />
    </Shell>
  );
}
`;

/** Mount HTML with its claimed name masked, so N, A and B compare directly. */
function masked(html: string, who: string): string {
  return html.replace(`<span id="who">${who}</span>`, `<span id="who">?</span>`);
}

const appended = (before: readonly string[], after: readonly string[]) =>
  after.slice(before.length);

// ---------------------------------------------------------------------------
// Row 9: supersession by a real application patch
// ---------------------------------------------------------------------------

const badge = (version: string) => `export function Badge() {
  return <b id="badge">${version}</b>;
}
`;

const JOURNAL_SOURCE = `export const entries: string[] = [];
export function note(entry: string): void {
  entries.push(entry);
}
`;

const BADGE_PANEL = `import { onCleanup } from "solid-js";
import { Badge } from "../../app/badge";
import { note } from "../../app/journal";

export function Panel() {
  onCleanup(() => note(typeof Badge === "function" ? "cleanup:bound" : "cleanup:unbound"));
  return <p><Badge /></p>;
}
`;

const field = (version: string) => `export function Field(props: { label: string }) {
  return <label>{props.label} ${version} <input id="field" /></label>;
}
`;

const other = (version: string) => `export function Other() {
  return <i>${version}</i>;
}
`;

/** Rows 9b/9c: program state beside an installed component holding an input. */
const FIELD_PANEL = `import { createSignal } from "solid-js";
import { Field } from "../../app/field";

export function Panel() {
  const [count, setCount] = createSignal(0);
  return (
    <div>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <span id="count">{count()}</span>
      <Field label="m" />
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 11: a cross-host call through an injected dispatch port
// ---------------------------------------------------------------------------

const SAVE_STATE = `export const recorded: unknown[] = [];
export function record(value: unknown): void {
  recorded.push(value);
}
export function recordedKinds(): string[] {
  return recorded.map((value) => typeof value === "function" ? "function" : String(value));
}
`;

const SAVE_SOURCE = `import { createSignal } from "solid-js";
import { record } from "../../app/state";

export async function save(value: number, item: { n: number }) {
  "use server";
  return value + item.n;
}

export function Saver() {
  const [result, setResult] = createSignal("none");
  record(save);
  return (
    <div>
      <button id="save" onClick={() => { save(2, { n: 1 }).then((value) => setResult("got " + value)); }}>save</button>
      <button id="guarded" onClick={() => { try { save(1, { n: 0 }); } catch (error) { record("caught"); } }}>guarded</button>
      <p id="result">{result()}</p>
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// Row 12: interpreted reactive props into an exact installed component
// ---------------------------------------------------------------------------

const LABEL_SOURCE = `export let labelRenders = 0;
/** Per Label render: each own prop key -> "get" (getter) or "value" (plain). */
export const propShapes: Record<string, string>[] = [];

export function Label(props: { label: number; get: () => number; relayed: number; tag: string; plain?: () => number; lit?: string }) {
  labelRenders += 1;
  const shape: Record<string, string> = {};
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(props))) {
    shape[key] = descriptor.get !== undefined ? "get" : "value";
  }
  propShapes.push(shape);
  return (
    <span class="label" data-tag={props.tag}>
      <b class="label-value">{props.label}</b>
      <i class="accessor-value">{props.get()}</i>
      <u class="relayed-value">{props.relayed}</u>
      <em class="extra-value">{typeof props.plain}:{props.lit}</em>
    </span>
  );
}
`;

const PROPS_SOURCE = `import { createSignal } from "solid-js";
import { Label } from "../../app/label";

function Relay(props: { value: number; get: () => number }) {
  return <Label label={props.value * 10} get={props.get} relayed={props.value} tag="relay" />;
}

export function Panel() {
  const [count, setCount] = createSignal(1);
  const accessor = count;
  return (
    <div>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <Label label={count()} get={accessor} relayed={count() + 100} tag="direct" plain={accessor} lit="x" />
      <Relay value={count()} get={accessor} />
    </div>
  );
}
`;

async function installedComponentCase(owner: boolean) {
  return runProgramGate({
    app: { "app/label.tsx": LABEL_SOURCE, "app/main.tsx": single("NativePanel") },
    program: PROPS_SOURCE,
    mounts: [{ id: "program", entry: "Panel", owner }],
    observe: async (gate) => {
      const steps: Step[] = [1, 2, 3].map(() => ({ label: "inc", each: click("#inc") }));
      const recorded = await record(gate, steps, async (g, mount) => g.text(mount, "div"));
      return {
        recorded,
        labelRenders: await gate.appValue<number>("app/label.tsx", "labelRenders"),
        propShapes: await gate.appValue<Record<string, string>[]>("app/label.tsx", "propShapes"),
      };
    },
  });
}

function expectInstalledComponentParity(
  result: Awaited<ReturnType<typeof installedComponentCase>>,
): void {
  expect(result.errors).toEqual([]);
  const { recorded } = result.observed;
  expect(recorded.native.map((s) => s.extra)).toEqual(
    [1, 2, 3, 4].map((n) => `inc${n}${n}${n + 100}function:x${n * 10}${n}${n}undefined:`),
  );
  expect(recorded.program).toEqual(recorded.native);
  // The installed Label body ran once per Label per arm: updates flowed through prop getters.
  expect(result.observed.labelRenders).toBe(4);
  const direct = {
    label: "get",
    get: "value",
    relayed: "get",
    tag: "value",
    plain: "value",
    lit: "value",
  };
  const relay = { label: "get", get: "get", relayed: "get", tag: "value" };
  expect(result.observed.propShapes).toEqual([direct, relay, direct, relay]);
}

// ---------------------------------------------------------------------------

describe("Program gate: client rows on the real boot and program client binding delivery", () => {
  it(
    "row 1: a counter, memo and effect update identically on later browser events",
    async () => {
      const { observed, errors } = await runProgramGate({
        ...pairCase(COUNTER_SOURCE, "Counter"),
        observe: async (gate) => {
          const steps: Step[] = [
            { label: "inc", each: click("#inc") },
            { label: "inc", each: click("#inc") },
            { label: "add5", each: click("#add5") },
            { label: "inc", each: click("#inc") },
          ];
          const recorded = await record(gate, steps, async (g, mount) => ({
            count: await g.text(mount, "#count"),
            doubled: await g.text(mount, "#doubled"),
          }));
          return { recorded, logs: await logs(gate) };
        },
      });
      expect(errors).toEqual([]);
      const { recorded } = observed;
      expect(recorded.native.map((s) => s.extra)).toEqual([
        { count: "0", doubled: "0" },
        { count: "1", doubled: "2" },
        { count: "2", doubled: "4" },
        { count: "7", doubled: "14" },
        { count: "8", doubled: "16" },
      ]);
      expect(recorded.program).toEqual(recorded.native);
      expect(observed.logs.native).toEqual([
        "memo:0",
        "effect:0",
        "memo:1",
        "effect:2",
        "memo:2",
        "effect:4",
        "memo:7",
        "effect:14",
        "memo:8",
        "effect:16",
      ]);
      expect(observed.logs.program).toEqual(observed.logs.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 2: the application context and hook resolve at the actual mount's provider, inside and outside it",
    async () => {
      const selectors = ["#hook", "#ctx", "#tier", "#same", "#source"];
      const { observed, errors } = await runProgramGate({
        app: { "app/account.tsx": ACCOUNT_APP, "app/main.tsx": ACCOUNT_MAIN },
        program: ACCOUNT_PANEL,
        mounts: [
          { id: "program", entry: "Panel" },
          { id: "program-out", entry: "Panel" },
        ],
        observe: async (gate) => {
          const read = async () => {
            const out: Record<string, Record<string, string | null>> = {};
            for (const mount of ["native", "program", "native-out", "program-out"]) {
              out[mount] = {};
              for (const selector of selectors)
                out[mount][selector] = await gate.text(mount, selector);
            }
            return out;
          };
          const html = async () => ({
            inside: [await gate.html("native"), await gate.html("program")],
            outside: [await gate.html("native-out"), await gate.html("program-out")],
          });
          const steps = [{ view: await read(), html: await html() }];
          for (const name of ["grace", "linus"]) {
            await gate.callApp("app/account.tsx", "rename", name);
            await gate.settle();
            steps.push({ view: await read(), html: await html() });
          }
          return steps;
        },
      });
      expect(errors).toEqual([]);
      const provided = (name: string) => ({
        "#hook": name,
        "#ctx": name,
        "#tier": "gold",
        "#same": "same",
        "#source": "provided",
      });
      const guest = {
        "#hook": "guest",
        "#ctx": "guest",
        "#tier": "none",
        "#same": "same",
        "#source": "default",
      };
      expect(observed.map((step) => step.view.native)).toEqual([
        provided("ada"),
        provided("grace"),
        provided("linus"),
      ]);
      expect(observed.map((step) => step.view["native-out"])).toEqual([guest, guest, guest]);
      for (const step of observed) {
        expect(step.view.program).toEqual(step.view.native);
        expect(step.view["program-out"]).toEqual(step.view["native-out"]);
        expect(step.html.inside[1]).toBe(step.html.inside[0]);
        expect(step.html.outside[1]).toBe(step.html.outside[0]);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 3: one exported store and signal are written from both sides and update both arms",
    async () => {
      const selectors = ["#owner", "#size", "#rows", "#mapped", "#value"];
      const { observed, errors } = await runProgramGate({
        app: { "app/cart.ts": CART_APP, "app/main.tsx": single("NativeCartView") },
        program: CART_VIEW,
        mounts: [{ id: "program", entry: "CartView" }],
        observe: async (gate) => {
          const steps: {
            step: string;
            labels: string;
            count: number;
            native: unknown;
            program: unknown;
            html: string[];
          }[] = [];
          const snap = async (step: string) => {
            await gate.settle();
            const view = async (mount: string) => {
              const out: Record<string, string | null> = {};
              for (const selector of selectors) out[selector] = await gate.text(mount, selector);
              return out;
            };
            steps.push({
              step,
              labels: await gate.callApp<string>("app/cart.ts", "labels"),
              count: await gate.callApp<number>("app/cart.ts", "count"),
              native: await view("native"),
              program: await view("program"),
              html: [await gate.html("native"), await gate.html("program")],
            });
          };
          await snap("initial");
          await gate.callApp("app/cart.ts", "addItem", "banana");
          await snap("app addItem");
          await gate.click("program", "#add");
          await snap("program push");
          await gate.click("program", "#rename");
          await snap("program nested write");
          await gate.callApp("app/cart.ts", "renameOwner", "linus");
          await snap("app nested write");
          await gate.click("native", "#drop");
          await snap("native splice");
          await gate.click("program", "#inc");
          await snap("program setter");
          await gate.click("native", "#inc");
          await snap("native setter");
          await gate.click("program", "#times");
          await snap("program updater");
          await gate.callApp("app/cart.ts", "setCount", 5);
          await snap("app setter");
          return steps;
        },
      });
      expect(errors).toEqual([]);
      const view = (owner: string, labels: readonly string[], value: number) => ({
        "#owner": owner,
        "#size": String(labels.length),
        "#rows": labels.join(""),
        "#mapped": labels.join("|"),
        "#value": String(value),
      });
      expect(
        observed.map(({ step, labels, count, native }) => ({ step, labels, count, native })),
      ).toEqual([
        { step: "initial", labels: "apple", count: 0, native: view("ada", ["apple"], 0) },
        {
          step: "app addItem",
          labels: "apple,banana",
          count: 0,
          native: view("ada", ["apple", "banana"], 0),
        },
        {
          step: "program push",
          labels: "apple,banana,pear",
          count: 0,
          native: view("ada", ["apple", "banana", "pear"], 0),
        },
        {
          step: "program nested write",
          labels: "apple,banana,pear",
          count: 0,
          native: view("grace", ["apple", "banana", "pear"], 0),
        },
        {
          step: "app nested write",
          labels: "apple,banana,pear",
          count: 0,
          native: view("linus", ["apple", "banana", "pear"], 0),
        },
        {
          step: "native splice",
          labels: "banana,pear",
          count: 0,
          native: view("linus", ["banana", "pear"], 0),
        },
        {
          step: "program setter",
          labels: "banana,pear",
          count: 1,
          native: view("linus", ["banana", "pear"], 1),
        },
        {
          step: "native setter",
          labels: "banana,pear",
          count: 2,
          native: view("linus", ["banana", "pear"], 2),
        },
        {
          step: "program updater",
          labels: "banana,pear",
          count: 20,
          native: view("linus", ["banana", "pear"], 20),
        },
        {
          step: "app setter",
          labels: "banana,pear",
          count: 5,
          native: view("linus", ["banana", "pear"], 5),
        },
      ]);
      for (const step of observed) {
        expect(step.program).toEqual(step.native);
        expect(step.html[1]).toBe(step.html[0]);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 4: exported functions called after render and retained callbacks run in fresh entries",
    async () => {
      const { observed, errors } = await runProgramGate({
        app: { "app/events.ts": EVENTS_APP, "app/main.tsx": single("NativeRetained") },
        program: EVENTS_VIEW,
        mounts: [{ id: "program", entry: "Retained" }],
        observe: async (gate) => {
          const steps: {
            step: string;
            native: unknown;
            program: unknown;
            html: string[];
            listeners?: number;
          }[] = [];
          const snap = async (step: string, listeners?: number) => {
            await gate.settle();
            const view = async (mount: string) => ({
              log: await gate.text(mount, "#log"),
              seen: await gate.text(mount, "#seen"),
            });
            steps.push({
              step,
              native: await view("native"),
              program: await view("program"),
              html: [await gate.html("native"), await gate.html("program")],
              ...(listeners === undefined ? {} : { listeners }),
            });
          };
          await snap("initial");
          await gate.click("program", "#rec");
          await snap("program rec");
          await gate.click("native", "#rec");
          await snap("native rec");
          await snap("tick 1", await gate.callApp<number>("app/events.ts", "tick"));
          await gate.click("program", "#rec");
          await snap("program rec after tick");
          await snap("tick 2", await gate.callApp<number>("app/events.ts", "tick"));
          return steps;
        },
      });
      expect(errors).toEqual([]);
      expect(observed.map(({ step, native }) => ({ step, native }))).toEqual([
        { step: "initial", native: { log: "", seen: "0" } },
        { step: "program rec", native: { log: "r0", seen: "0" } },
        { step: "native rec", native: { log: "r0,r0", seen: "0" } },
        { step: "tick 1", native: { log: "r0,r0", seen: "2" } },
        { step: "program rec after tick", native: { log: "r0,r0,r2", seen: "2" } },
        { step: "tick 2", native: { log: "r0,r0,r2", seen: "4" } },
      ]);
      for (const step of observed) {
        expect(step.program).toEqual(step.native);
        expect(step.html[1]).toBe(step.html[0]);
      }
      // Each arm registered exactly one retained listener at render.
      expect(
        observed.filter((step) => step.listeners !== undefined).map((step) => step.listeners),
      ).toEqual([2, 2]);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 5a: Show toggles with matching branch mounts and cleanups",
    async () => {
      const { observed, errors } = await runProgramGate({
        ...pairCase(SHOW_SOURCE, "Toggle"),
        observe: async (gate) => {
          const steps: Step[] = ["show", "bump", "hide", "bump-hidden", "show", "hide", "show"].map(
            (label) => ({
              label,
              each: click(label.startsWith("bump") ? "#bump" : "#toggle"),
            }),
          );
          const recorded = await record(gate, steps, async (g, mount) => g.text(mount, "p"));
          return { recorded, logs: await logs(gate) };
        },
      });
      expect(errors).toEqual([]);
      const { recorded } = observed;
      expect(recorded.native.map((s) => s.extra)).toEqual([
        "off",
        "on 0",
        "on 1",
        "off",
        "off",
        "on 2",
        "off",
        "on 2",
      ]);
      expect(recorded.program).toEqual(recorded.native);
      expect(observed.logs.native).toEqual([
        "off:mount",
        "on:mount",
        "off:cleanup",
        "off:mount",
        "on:cleanup",
        "on:mount",
        "off:cleanup",
        "off:mount",
        "on:cleanup",
        "on:mount",
        "off:cleanup",
      ]);
      expect(observed.logs.program).toEqual(observed.logs.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 5b: For rows add, remove and reorder with matching row ownership, effects and cleanups",
    async () => {
      const { observed, errors } = await runProgramGate({
        ...pairCase(FOR_SOURCE, "List"),
        observe: async (gate) => {
          const steps: Step[] = ["add", "remove-b", "reverse", "select-d", "clear", "add"].map(
            (label) => ({
              label,
              each: click(`#${label}`),
            }),
          );
          const recorded = await record(gate, steps, async (g, mount) =>
            g.page
              .locator(`#mount-${mount} li`)
              .evaluateAll((nodes) => nodes.map((node) => `${node.className}:${node.textContent}`)),
          );
          return { recorded, logs: await logs(gate) };
        },
      });
      expect(errors).toEqual([]);
      const { recorded } = observed;
      expect(recorded.native.map((s) => s.extra)).toEqual([
        ["row selected:0:a", "row:1:b", "row:2:c"],
        ["row selected:0:a", "row:1:b", "row:2:c", "row:3:d"],
        ["row selected:0:a", "row:1:c", "row:2:d"],
        ["row:0:d", "row:1:c", "row selected:2:a"],
        ["row selected:0:d", "row:1:c", "row:2:a"],
        [":empty"],
        ["row selected:0:d"],
      ]);
      expect(recorded.program).toEqual(recorded.native);
      expect(observed.logs.program).toEqual(observed.logs.native);
      for (const log of [observed.logs.native, observed.logs.program]) {
        expect(count(log, "mount:b")).toBe(1);
        expect(count(log, "cleanup:b")).toBe(1);
        expect(
          log.slice(log.indexOf("cleanup:b")).some((entry) => entry.startsWith("effect:b:")),
        ).toBe(false);
        // Reordering kept every row alive; `d` mounted again after `clear`.
        expect(count(log, "mount:a")).toBe(1);
        expect(count(log, "cleanup:a")).toBe(1);
        expect(count(log, "mount:d")).toBe(2);
        expect(count(log, "cleanup:d")).toBe(1);
        expect(log.filter((entry) => entry.startsWith("cleanup:"))).toEqual([
          "cleanup:b",
          "cleanup:d",
          "cleanup:c",
          "cleanup:a",
        ]);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 6a: an async memo under Loading suspends, resolves and updates through later pending periods",
    async () => {
      const resolveStep = (label: string, prefix: string, pending: number[][]): Step => ({
        label,
        both: async (g) => {
          pending.push(await g.callApp<number[]>("app/data.ts", "pendingKeys"));
          await g.callApp("app/data.ts", "resolveAll", prefix);
        },
      });
      const { observed, errors } = await runProgramGate({
        ...pairCase(LOADING_SOURCE, "AsyncView", { "app/data.ts": DATA_SOURCE }),
        observe: async (gate) => {
          const pending: number[][] = [];
          const steps: Step[] = [
            resolveStep("resolve-1", "v", pending),
            { label: "next", each: click("#next") },
            resolveStep("resolve-2", "w", pending),
            { label: "next", each: click("#next") },
            resolveStep("resolve-3", "x", pending),
          ];
          const recorded = await record(gate, steps, async (g, mount) => ({
            loading: await g.count(mount, "#loading"),
            pending: await optionalText(g, mount, "#pending"),
            value: await optionalText(g, mount, "#value"),
          }));
          return { recorded, pending, logs: await logs(gate) };
        },
      });
      expect(errors).toEqual([]);
      expect(observed.pending).toEqual([
        [1, 1],
        [2, 2],
        [3, 3],
      ]);
      expect(observed.recorded.native.map((s) => s.extra)).toEqual([
        { loading: 1, pending: null, value: null },
        { loading: 0, pending: "idle", value: "v:1" },
        { loading: 0, pending: "pending", value: "v:1" },
        { loading: 0, pending: "idle", value: "w:2" },
        { loading: 0, pending: "pending", value: "w:2" },
        { loading: 0, pending: "idle", value: "x:3" },
      ]);
      expect(observed.recorded.program).toEqual(observed.recorded.native);
      expect(observed.logs.native).toEqual(["fetch:1", "fetch:2", "fetch:3"]);
      expect(observed.logs.program).toEqual(observed.logs.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 6b: a rejected async read reaches an interpreted Errored fallback with the original error object",
    async () => {
      const { observed, errors } = await runProgramGate({
        ...pairCase(ERRORED_SOURCE, "Failing", { "app/data.ts": DATA_SOURCE }),
        observe: async (gate) => {
          const steps: Step[] = [
            {
              label: "reject",
              both: async (g) => void (await g.callApp("app/data.ts", "rejectAll")),
            },
            { label: "retry", each: click("#retry") },
            {
              label: "resolve",
              both: async (g) => void (await g.callApp("app/data.ts", "resolveAll", "ok")),
            },
          ];
          const recorded = await record(gate, steps, async (g, mount) => ({
            loading: await g.count(mount, "#loading"),
            described: await optionalText(g, mount, "#described"),
            value: await optionalText(g, mount, "#value"),
          }));
          return { recorded, logs: await logs(gate) };
        },
      });
      expect(errors).toEqual([]);
      expect(observed.recorded.native.map((s) => s.extra)).toEqual([
        { loading: 1, described: null, value: null },
        { loading: 0, described: "original|Error|app-marker|boom:1", value: null },
        { loading: 0, described: "original|Error|app-marker|boom:1", value: null },
        { loading: 0, described: null, value: "ok:1" },
      ]);
      expect(observed.recorded.program).toEqual(observed.recorded.native);
      expect(observed.logs.native).toEqual(["fetch", "fetch"]);
      expect(observed.logs.program).toEqual(observed.logs.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 7: an async handler's try/catch receives the original rejection and finally runs",
    async () => {
      const { observed, errors } = await runProgramGate({
        ...pairCase(AWAIT_HANDLER_SOURCE, "Saver", { "app/data.ts": DATA_SOURCE }),
        observe: async (gate) => {
          const steps: Step[] = [
            { label: "save", each: click("#save") },
            {
              label: "reject",
              both: async (g) => void (await g.callApp("app/data.ts", "rejectAll")),
            },
            { label: "save-again", each: click("#save") },
            {
              label: "resolve",
              both: async (g) => void (await g.callApp("app/data.ts", "resolveAll", "ok")),
            },
          ];
          const recorded = await record(gate, steps, async (g, mount) => g.text(mount, "#status"));
          return { recorded, logs: await logs(gate) };
        },
      });
      expect(errors).toEqual([]);
      expect(observed.recorded.native.map((s) => s.extra)).toEqual([
        "idle",
        "saving",
        "failed:original|Error|app-marker|boom:7",
        "saving",
        "saved:ok:7",
      ]);
      expect(observed.recorded.program).toEqual(observed.recorded.native);
      expect(observed.logs.native).toEqual(["finally", "finally"]);
      expect(observed.logs.program).toEqual(observed.logs.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 8: disposing one of two program mounts retires its callbacks; the sibling, the native twin and borrowed state keep working",
    async () => {
      const { observed, errors } = await runProgramGate({
        app: {
          "app/state.ts": STATE_SOURCE,
          "app/shell.tsx": SHELL_SOURCE,
          "app/main.tsx": PANEL_MAIN,
        },
        program: PANEL_SOURCE,
        mounts: [
          { id: "A", entry: "Panel" },
          { id: "B", entry: "Panel" },
        ],
        observe: async (gate) => {
          const snapshot = async () => ({
            N: masked(await gate.html("N"), "N"),
            A: masked(await gate.html("A"), "A"),
            B: masked(await gate.html("B"), "B"),
          });
          const log = () => gate.appValue<string[]>("app/state.ts", "log");
          const call = (who: string) => gate.callApp("app/state.ts", "callRegistered", who, 1);
          const who = {
            N: await gate.text("N", "#who"),
            A: await gate.text("A", "#who"),
            B: await gate.text("B", "#who"),
          };
          const initial = await snapshot();
          await gate.click("A", "#inc");
          await gate.callApp("app/state.ts", "addItem", "z");
          await gate.settle();
          const live = await snapshot();
          const liveA = await call("A");
          await gate.settle();
          const captured = await gate.captureHandler("A", "#inc");
          const logBefore = await log();
          await gate.dispose("A");
          await gate.settle();
          const logAtDispose = await log();
          const countBefore = await gate.callApp<number>("app/state.ts", "count");
          const retiredA = await call("A");
          const retiredHandler = await gate.callCaptured();
          const countAfterRefusals = await gate.callApp<number>("app/state.ts", "count");
          const logAfterRefusals = await log();
          const liveB = await call("B");
          const liveN = await call("N");
          await gate.callApp("app/state.ts", "writeTheme", "dark");
          await gate.click("B", "#inc");
          await gate.click("N", "#inc");
          await gate.settle();
          return {
            who,
            initial,
            live,
            liveA,
            captured,
            countBefore,
            retiredA,
            retiredHandler,
            countAfterRefusals,
            disposalA: appended(logBefore, logAtDispose),
            refusalLog: appended(logAtDispose, logAfterRefusals),
            liveB,
            liveN,
            after: await snapshot(),
            failures: { A: await gate.failures("A"), B: await gate.failures("B") },
          };
        },
      });
      expect(errors).toEqual([]);
      expect(observed.who).toEqual({ N: "N", A: "A", B: "B" });
      expect(observed.initial.A).toBe(observed.initial.N);
      expect(observed.initial.B).toBe(observed.initial.N);
      expect(observed.live.A).toBe(observed.live.N);
      expect(observed.live.B).toBe(observed.live.N);
      expect(observed.live.N).toContain('<span id="count">1</span>');
      expect(observed.liveA).toEqual({ ok: "A:1" });
      expect(observed.captured).toBe("function");
      // A's disposal ran its row, effect and panel cleanups once each.
      expect(observed.disposalA).toEqual([
        "A:row-cleanup:z",
        "A:row-cleanup:y",
        "A:row-cleanup:x",
        "A:effect-cleanup:2",
        "A:panel-cleanup",
      ]);
      const refusal = {
        name: "InterpError",
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: "KST_INTERPRETER_EVALUATION_INVALID: interpreter instance is retired",
      };
      expect(observed.retiredA).toEqual({ threw: refusal });
      expect(observed.retiredHandler).toEqual({ threw: refusal });
      expect(observed.countAfterRefusals).toBe(observed.countBefore);
      expect(observed.refusalLog).toEqual([]);
      expect(observed.liveB).toEqual({ ok: `B:${observed.countBefore}` });
      expect(observed.liveN).toEqual({ ok: `N:${observed.countBefore + 1}` });
      expect(observed.after.A).toBe("");
      expect(observed.after.B).toBe(observed.after.N);
      expect(observed.after.N).toContain(
        `<span id="count">${observed.countBefore + 4}</span><span id="theme">dark</span>`,
      );
      expect(observed.failures).toEqual({ A: [], B: [] });
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 9: a real application patch supersedes the image; the program mount disposes before the reveal",
    async () => {
      const { observed, errors } = await runProgramGate({
        app: {
          "app/badge.tsx": badge("v1"),
          "app/journal.ts": JOURNAL_SOURCE,
          "app/main.tsx": single("NativePanel"),
        },
        program: BADGE_PANEL,
        mounts: [{ id: "program", entry: "Panel" }],
        successor: { "app/badge.tsx": badge("v2") },
        successorMounts: [{ id: "program", entry: "Panel" }],
        observe: async (gate) => {
          await gate.settle();
          const before = { native: await gate.html("native"), program: await gate.html("program") };
          const imageBefore = await gate.installedImageId();
          const atSignal = await gate.patch();
          await gate.settle();
          const after = { native: await gate.html("native"), program: await gate.html("program") };
          const imageAfter = await gate.installedImageId();
          const failures = await gate.failures("program");
          const journal = await gate.appValue<string[]>("app/journal.ts", "entries");
          const reports = await gate.reports();
          await gate.mountSuccessor({ id: "program", entry: "Panel" });
          await gate.settle();
          return {
            before,
            imageBefore,
            atSignal,
            after,
            imageAfter,
            failures,
            journal,
            reports,
            remounted: { native: await gate.html("native"), program: await gate.html("program") },
          };
        },
      });
      expect(errors).toEqual([]);
      expect(observed.before.native).toBe('<p><b id="badge">v1</b></p>');
      expect(observed.before.program).toBe(observed.before.native);
      // At the signal the program root is already gone and no successor body is visible.
      expect(observed.atSignal).toEqual([
        { "mount-native": '<p><b id="badge">v1</b></p>', "mount-program": "" },
      ]);
      expect(observed.after).toEqual({ native: '<p><b id="badge">v2</b></p>', program: "" });
      expect(observed.imageAfter).not.toBe(observed.imageBefore);
      // The authored cleanup still read its import inside the signal.
      expect(observed.journal).toEqual(["cleanup:bound"]);
      expect(observed.failures).toEqual([
        {
          code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
          reason: "image-superseded",
          params: {
            reason: "image-superseded",
            boundReleaseImageId: observed.imageBefore,
            installedReleaseImageId: observed.imageAfter,
          },
          cause: null,
        },
      ]);
      expect(observed.reports).toEqual([]);
      // A fresh successor message issued against the successor image mounts at the same host.
      expect(observed.remounted).toEqual({
        native: '<p><b id="badge">v2</b></p>',
        program: '<p><b id="badge">v2</b></p>',
      });
    },
    BROWSER_TIMEOUT_MS,
  );

  // A qualified mount follows the patch instead of stopping. The typed text, focus and
  // node of an input inside an installed component survive, whether or not the edit reaches it.
  for (const [row, edit, successor] of [
    ["row 9b", "an unrelated edit", { "app/other.tsx": other("v2") }],
    [
      "row 9c",
      "an edit of the installed component the program renders",
      { "app/field.tsx": field("v2") },
    ],
  ] as const) {
    it(
      `${row}: ${edit} rebinds a qualified mount; state, DOM and focus survive`,
      async () => {
        const { observed, errors } = await runProgramGate({
          app: {
            "app/field.tsx": field("v1"),
            "app/other.tsx": other("v1"),
            "app/main.tsx": single("NativePanel"),
          },
          program: FIELD_PANEL,
          mounts: [{ id: "program", entry: "Panel", rebind: true }],
          successor,
          observe: async (gate) => {
            await gate.settle();
            await gate.click("program", "#inc");
            await gate.click("program", "#inc");
            const input = gate.page.locator("#mount-program #field");
            await input.click();
            await input.pressSequentially("hello");
            await gate.page.evaluate(() => {
              (
                document.querySelector("#mount-program #field") as unknown as { __kept: boolean }
              ).__kept = true;
            });
            const imageBefore = await gate.installedImageId();
            await gate.patch();
            await gate.settle();
            const state = await gate.page.evaluate(() => {
              const field = document.querySelector("#mount-program #field") as HTMLInputElement & {
                __kept?: boolean;
              };
              return {
                kept: field.__kept === true,
                value: field.value,
                focused: document.activeElement === field,
                label: document.querySelector("#mount-program label")?.textContent ?? null,
              };
            });
            await gate.click("program", "#inc");
            return {
              imageBefore,
              imageAfter: await gate.installedImageId(),
              state,
              count: await gate.text("program", "#count"),
              failures: await gate.failures("program"),
              reports: await gate.reports(),
            };
          },
        });
        expect(errors).toEqual([]);
        expect(observed.imageAfter).not.toBe(observed.imageBefore);
        expect(observed.state).toEqual({
          kept: true,
          value: "hello",
          focused: true,
          label: row === "row 9c" ? "m v2 " : "m v1 ",
        });
        expect(observed.count).toBe("3");
        expect(observed.failures).toEqual([]);
        expect(observed.reports).toEqual([]);
      },
      BROWSER_TIMEOUT_MS,
    );
  }

  it(
    "row 12a: interpreted reactive props flow into an exact installed component (mount at a fresh root)",
    async () => {
      expectInstalledComponentParity(await installedComponentCase(false));
    },
    BROWSER_TIMEOUT_MS,
  );

  /**
   * #1015: an installed application component rendered by a program
   * under an application owner renders under a host identity of its own (one
   * per component position), so its template clones never claim the stable
   * host of the owner's site chain (KST_SITE_IDENTITY_CORRESPONDENCE_INVALID before the fix).
   */
  it(
    "row 12b: the same installed component under the ProgramHost owner",
    async () => {
      expectInstalledComponentParity(await installedComponentCase(true));
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "row 11: an interpreted click dispatches a cross-host call through the injected port; without a port it refuses",
    async () => {
      const { observed, errors } = await runProgramGate({
        twin: false,
        app: {
          "app/state.ts": SAVE_STATE,
          "app/main.tsx": `import { ProgramHost } from "./host";
export function App() {
  return <main><ProgramHost id="program" /><ProgramHost id="unbound" /></main>;
}
`,
        },
        program: SAVE_SOURCE,
        mounts: [
          { id: "program", entry: "Saver", dispatch: true },
          { id: "unbound", entry: "Saver" },
        ],
        observe: async (gate) => {
          await gate.settle();
          const activation = await gate.activation("program");
          await gate.click("program", "#save");
          const dispatched = await gate.dispatched();
          const settled = await gate.settleDispatch(3);
          await gate.settle();
          const result = await gate.text("program", "#result");
          await gate.click("unbound", "#guarded");
          await gate.settle();
          return {
            activation,
            dispatched,
            settled,
            result,
            unboundHtml: await gate.html("unbound"),
            failures: {
              program: await gate.failures("program"),
              unbound: await gate.failures("unbound"),
            },
            recorded: await gate.callApp<string[]>("app/state.ts", "recordedKinds"),
            calls: (await gate.dispatched()).length,
          };
        },
      });
      const entryId = expect.stringMatching(
        new RegExp(`^server:${PROGRAM_PATH}#save@b3:[0-9a-f]+$`),
      );
      expect(observed.dispatched).toEqual([
        { activationId: observed.activation, entryId, args: [2, { n: 1 }] },
      ]);
      expect(observed.settled).toBe(1);
      expect(observed.result).toBe("got 3");
      // The unbound cell refused KST_PROGRAM_CROSS_HOST_PORT_UNBOUND past the authored catch; the instance stopped.
      expect(errors).toEqual([expect.stringContaining("KST_PROGRAM_CROSS_HOST_PORT_UNBOUND")]);
      expect(observed.recorded).toEqual(["function", "function"]);
      expect(observed.unboundHtml).toBe("");
      expect(observed.failures.program).toEqual([]);
      expect(observed.failures.unbound).toEqual([
        {
          code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND",
          reason: "dispatch-unbound",
          params: { reason: "dispatch-unbound", entryId },
          cause: expect.objectContaining({ code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND" }),
        },
      ]);
      expect(observed.calls).toBe(1);
    },
    BROWSER_TIMEOUT_MS,
  );
});
