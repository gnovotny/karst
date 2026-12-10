/**
 * Program lifetimes, probe-only rows.
 *
 * Disposing each of two live program roots and the native sibling runs the
 * same owned cleanups in the same order in every arm; an interpreter abort
 * stops the instance instead of rendering an authored fallback; an `await`
 * continuation refuses after disposal. The retired-callback refusals run on
 * the production boot in `program-gate.test.ts` (row 8).
 */
import { describe, expect, it } from "vitest";

import { runProgramProbe, type ProbeModule } from "./program-probe/harness";

const BROWSER_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------
// Shared application modules: compiled natively and imported by every mount.
// ---------------------------------------------------------------------------

const STATE_SOURCE = `import { createContext, createSignal, flush } from "solid-js";
import { createStore } from "solid-js";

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

export function removeItem(item: string): void {
  setList((draft) => {
    draft.items = draft.items.filter((entry) => entry !== item);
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

/** Mount order is config order; each mount claims the next name. */
const names = ["A", "B", "N"];
let claimed = 0;
export function claim(): string {
  return names[claimed++] ?? "?";
}

export const log: string[] = [];
export function record(entry: string): void {
  log.push(entry);
}

/** Retained callbacks a mount hands to the application after render. */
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

const APP_MODULES: readonly ProbeModule[] = [
  { path: "app/state.ts", source: STATE_SOURCE },
  { path: "app/shell.tsx", source: SHELL_SOURCE },
];

const WRAPPER = { module: "app/shell.tsx", export: "Shell" } as const;

// ---------------------------------------------------------------------------
// Case 1 program: effects, per-row cleanup, a handler, a retained callback.
// ---------------------------------------------------------------------------

const PANEL_SOURCE = `import { createEffect, For, onCleanup, useContext } from "solid-js";
import { claim, count, list, record, register, setCount, ThemeContext } from "./state";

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

const PANEL_MOUNTS = [
  { id: "A", arm: "program" },
  { id: "B", arm: "program" },
  { id: "N", arm: "native" },
] as const;

/** Mount HTML with its claimed name masked, so A, B and N compare directly. */
function masked(html: string, who: string): string {
  return html.replace(`<span id="who">${who}</span>`, `<span id="who">?</span>`);
}

function entriesFor(log: readonly string[], who: string): string[] {
  return log
    .filter((entry) => entry.startsWith(`${who}:`))
    .map((entry) => entry.slice(who.length + 1));
}

/** Log entries appended between two snapshots of the application log. */
function appended(before: readonly string[], after: readonly string[]): string[] {
  return after.slice(before.length);
}

describe("program lifetimes", () => {
  it(
    "disposing one program root stops its effects, rows and handlers while the sibling and borrowed state keep working",
    async () => {
      const started = performance.now();
      const { observed, errors } = await runProgramProbe({
        appModules: APP_MODULES,
        program: { path: "app/panel.tsx", source: PANEL_SOURCE, component: "Panel" },
        wrapper: WRAPPER,
        mounts: PANEL_MOUNTS,
        observe: async (probe) => {
          const snapshot = async () => ({
            A: masked(await probe.html("A"), "A"),
            B: masked(await probe.html("B"), "B"),
            N: masked(await probe.html("N"), "N"),
          });
          const log = () => probe.appValue<string[]>("app/state.ts", "log");
          const who = {
            A: await probe.text("A", "#who"),
            B: await probe.text("B", "#who"),
            N: await probe.text("N", "#who"),
          };
          const initial = await snapshot();

          // Live phase: a handler click in A and a store write reach every mount.
          await probe.click("A", "#inc");
          await probe.settle();
          await probe.callApp("app/state.ts", "addItem", "z");
          const live = await snapshot();
          const logBeforeDispose = await log();
          const entriesBeforeDispose = await probe.entries("A");

          await probe.dispose("A");
          await probe.settle();
          const logAtDispose = await log();
          const entriesAtDispose = await probe.entries("A");
          const htmlA = await probe.html("A");

          // Post-dispose writes to every borrowed resource: signal, store, provider value.
          const countAfter = await probe.callApp<number>("app/state.ts", "writeCount", 10);
          await probe.callApp("app/state.ts", "removeItem", "x");
          await probe.callApp("app/state.ts", "addItem", "w");
          const themeAfter = await probe.callApp<string>("app/state.ts", "writeTheme", "dark");
          await probe.click("B", "#inc");
          await probe.click("N", "#inc");
          await probe.settle();
          const after = await snapshot();
          const logAfter = await log();
          const entriesAfter = await probe.entries("A");
          const finalCount = await probe.callApp<number>("app/state.ts", "count");
          const text = {
            count: { B: await probe.text("B", "#count"), N: await probe.text("N", "#count") },
            theme: { B: await probe.text("B", "#theme"), N: await probe.text("N", "#theme") },
            rows: { B: await probe.text("B", "ul"), N: await probe.text("N", "ul") },
          };

          // Native disposal is the reference for the order Solid runs cleanups in.
          await probe.dispose("B");
          await probe.settle();
          const logAfterB = await log();
          await probe.dispose("N");
          await probe.settle();
          const logAfterN = await log();
          return {
            who,
            initial,
            live,
            after,
            lifeA: entriesFor(logAfter, "A"),
            disposalA: appended(logBeforeDispose, logAtDispose),
            afterDisposeA: appended(logAtDispose, logAfter),
            disposalB: appended(logAfter, logAfterB),
            disposalN: appended(logAfterB, logAfterN),
            historyB: entriesFor(logAfter, "B"),
            historyN: entriesFor(logAfter, "N"),
            htmlA,
            entriesBeforeDispose,
            entriesAtDispose,
            entriesAfter,
            countAfter,
            themeAfter,
            finalCount,
            text,
          };
        },
      });
      const elapsed = Math.round(performance.now() - started);

      expect(errors).toEqual([]);
      expect(observed.who).toEqual({ A: "A", B: "B", N: "N" });
      // Before disposal all three mounts render identically.
      expect(observed.initial.A).toBe(observed.initial.N);
      expect(observed.initial.B).toBe(observed.initial.N);
      expect(observed.live.A).toBe(observed.live.N);
      expect(observed.live.B).toBe(observed.live.N);

      // A's disposal ran each of its cleanups exactly once, in native order, and
      // touched nothing of B or N. Native N is the order reference.
      expect(observed.disposalN).toEqual([
        "N:row-cleanup:w",
        "N:row-cleanup:z",
        "N:row-cleanup:y",
        "N:effect-cleanup:12",
        "N:panel-cleanup",
      ]);
      expect(observed.disposalA).toEqual([
        "A:row-cleanup:z",
        "A:row-cleanup:y",
        "A:row-cleanup:x",
        "A:effect-cleanup:1",
        "A:panel-cleanup",
      ]);
      expect(observed.disposalB).toEqual(observed.disposalN.map((entry) => `B${entry.slice(1)}`));
      expect(observed.htmlA).toBe("");
      // A's whole life: effect for 0 and 1, then each cleanup once. Nothing after.
      expect(observed.lifeA).toEqual([
        "effect:0",
        "effect-cleanup:0",
        "effect:1",
        "row-cleanup:z",
        "row-cleanup:y",
        "row-cleanup:x",
        "effect-cleanup:1",
        "panel-cleanup",
      ]);
      expect(entriesFor(observed.afterDisposeA, "A")).toEqual([]);

      // Disposal entered A once per cleanup (five exposed closures); afterwards
      // A is never entered again: no effect, read, row or handler entry.
      expect(observed.entriesAtDispose?.callback).toBe(
        (observed.entriesBeforeDispose?.callback ?? 0) + 5,
      );
      expect(observed.entriesAtDispose?.read).toBe(observed.entriesBeforeDispose?.read);
      expect(observed.entriesAfter).toEqual(observed.entriesAtDispose);

      // B and N keep updating identically through every borrowed resource.
      expect(observed.countAfter).toBe(10);
      expect(observed.themeAfter).toBe("dark");
      expect(observed.finalCount).toBe(12);
      expect(observed.text).toEqual({
        count: { B: "12", N: "12" },
        theme: { B: "dark", N: "dark" },
        rows: { B: "yzw", N: "yzw" },
      });
      expect(observed.after.A).toBe("");
      expect(observed.after.B).toBe(observed.after.N);
      expect(observed.historyB).toEqual(observed.historyN);
      expect(observed.historyN).toEqual([
        "effect:0",
        "effect-cleanup:0",
        "effect:1",
        "effect-cleanup:1",
        "effect:10",
        "row-cleanup:x",
        "effect-cleanup:10",
        "effect:11",
        "effect-cleanup:11",
        "effect:12",
      ]);
      console.info(`[F3 case 1] ${elapsed} ms`);
    },
    BROWSER_TIMEOUT_MS,
  );

  /**
   * An interpreter abort (here KST_EVALUATION_DEPTH_EXCEEDED, a nested-entry cap of 8 on
   * mount A) must not render as an authored error. A's authored `Errored`
   * fallback never runs; A reports one KST_PROGRAM_CLIENT_INSTANCE_STOPPED stop and disposes, while the
   * native mount and program mount M, and ordinary authored errors through the
   * same `Errored`, behave as native.
   */
  it(
    "an interpreter abort stops the instance instead of rendering an authored Errored fallback",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [REPORT_MODULE],
        program: { path: "app/guarded.tsx", source: GUARDED_SOURCE, component: "Guarded" },
        mounts: [
          { id: "N", arm: "native" },
          { id: "M", arm: "program" },
          { id: "A", arm: "program", maxEntryDepth: 8 },
        ],
        observe: async (probe) => {
          const html = async () => ({
            N: await probe.html("N"),
            M: await probe.html("M"),
            A: await probe.html("A"),
          });
          const boot = await html();
          for (const mount of ["N", "M"]) await probe.click(mount, "#fail");
          await probe.settle();
          const failed = await html();
          for (const mount of ["N", "M", "A"]) await probe.click(mount, "#deep");
          await probe.settle();
          await probe.page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
          const deep = await html();
          for (const mount of ["N", "M"]) await probe.click(mount, "#inc");
          await probe.settle();
          return {
            boot,
            failed,
            deep,
            after: await html(),
            described: await probe.appValue<string[]>("app/report.ts", "described"),
            failures: { M: await probe.failures("M"), A: await probe.failures("A") },
          };
        },
      });

      expect(errors).toEqual([]);
      expect(observed.boot.M).toBe(observed.boot.N);
      expect(observed.boot.A).toBe(observed.boot.N);
      // The authored error reaches the authored Errored with its identity, as native.
      expect(observed.failed.N).toContain('<p class="err">Error:authored boom</p>');
      expect(observed.failed.M).toBe(observed.failed.N);
      expect(observed.deep.M).toBe(observed.deep.N);
      expect(observed.deep.N).toContain('<span class="leaf">leaf</span>');
      // A stopped: nothing rendered, and its fallback never described the abort.
      expect(observed.deep.A).toBe("");
      expect(observed.described).toEqual(["Error:authored boom", "Error:authored boom"]);
      expect(observed.failures.M).toEqual([]);
      expect(observed.failures.A).toEqual([
        {
          code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
          reason: "aborted",
          params: {
            reason: "aborted",
            activationId: "program:A",
            programRevisionId: "probe",
            causeCode: "KST_EVALUATION_DEPTH_EXCEEDED",
          },
          cause: {
            name: "InterpError",
            code: "KST_EVALUATION_DEPTH_EXCEEDED",
            message: expect.stringContaining("KST_EVALUATION_DEPTH_EXCEEDED"),
          },
        },
      ]);
      // The sibling mounts keep running.
      expect(observed.after.M).toBe(observed.after.N);
      expect(observed.after.N).toContain('<span id="count">1</span>');
      expect(observed.after.A).toBe("");
    },
    BROWSER_TIMEOUT_MS,
  );
});

const REPORT_MODULE: ProbeModule = {
  path: "app/report.ts",
  source: `export const described: string[] = [];

export function describe(error: unknown): string {
  const text = error instanceof Error ? error.name + ":" + error.message : "other";
  described.push(text);
  return text;
}
`,
};

const GUARDED_SOURCE = `import { createSignal, Errored, Show } from "solid-js";
import { describe } from "./report";

function Tree(props: { n: number }) {
  return <div>{props.n > 0 ? <Tree n={props.n - 1} /> : <span class="leaf">leaf</span>}</div>;
}

function boom(): string {
  throw new Error("authored boom");
}

export function Guarded() {
  const [deep, setDeep] = createSignal(false);
  const [fail, setFail] = createSignal(false);
  const [count, setCount] = createSignal(0);
  return (
    <section>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <span id="count">{count()}</span>
      <button id="deep" onClick={() => setDeep(true)}>deep</button>
      <button id="fail" onClick={() => setFail(true)}>fail</button>
      <Errored fallback={(err) => <p class="err">{describe(err())}</p>}>
        <Show when={deep()}><Tree n={6} /></Show>
      </Errored>
      <Errored fallback={(err) => <p class="err">{describe(err())}</p>}>
        <Show when={fail()}>{boom()}</Show>
      </Errored>
    </section>
  );
}
`;

// ---------------------------------------------------------------------------
// An `await` continuation after disposal. Native code keeps running
// after its owner is disposed; a retired program instance refuses the
// continuation instead (an intended divergence).
// ---------------------------------------------------------------------------

const LATE_APP_SOURCE = `export const log: string[] = [];
export function record(entry: string): void {
  log.push(entry);
}

const waiting: ((value: string) => void)[] = [];
export function later(): Promise<string> {
  return new Promise((resolve) => {
    waiting.push(resolve);
  });
}
export function resolveAll(value: string): number {
  const settled = waiting.splice(0);
  for (const resolve of settled) resolve(value);
  return settled.length;
}

/** A \`this\`-using callback each mount hands over, called with a receiver. */
const held: Record<string, () => string> = {};
export function hold(who: string, callback: () => string): void {
  held[who] = callback;
}
export function callHeld(who: string) {
  try {
    return { ok: held[who]!.call({ tag: "t" }) };
  } catch (error) {
    const e = error as { code?: unknown; message?: unknown };
    return { threw: { code: e.code, message: e.message } };
  }
}

/** Mount order is config order; each mount claims the next name. */
const names = ["N", "M"];
let claimed = 0;
export function claim(): string {
  return names[claimed++] ?? "?";
}
`;

const LATE_SOURCE = `import { claim, hold, later, record } from "./late";

export function Late() {
  const who = claim();
  hold(who, function () {
    return who + ":" + this.tag;
  });
  return (
    <button id="go" onClick={async () => {
      record(who + ":before");
      const value = await later();
      record(who + ":after:" + value);
    }}>go</button>
  );
}
`;

describe("program lifetimes: await continuations", () => {
  it(
    "a continuation refuses after its instance is disposed, while native code keeps running",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [{ path: "app/late.ts", source: LATE_APP_SOURCE }],
        program: { path: "app/late-view.tsx", source: LATE_SOURCE, component: "Late" },
        mounts: [
          { id: "N", arm: "native" },
          { id: "M", arm: "program" },
        ],
        observe: async (probe) => {
          await probe.click("N", "#go");
          await probe.click("M", "#go");
          await probe.settle();
          const pending = await probe.appValue<string[]>("app/late.ts", "log");
          const held = async () => ({
            N: await probe.callApp("app/late.ts", "callHeld", "N"),
            M: await probe.callApp("app/late.ts", "callHeld", "M"),
          });
          const heldLive = await held();
          await probe.dispose("N");
          await probe.dispose("M");
          const heldRetired = await held();
          const settled = await probe.callApp<number>("app/late.ts", "resolveAll", "x");
          await probe.page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
          return {
            pending,
            heldLive,
            heldRetired,
            settled,
            log: await probe.appValue<string[]>("app/late.ts", "log"),
            failures: await probe.failures("M"),
          };
        },
      });

      expect(observed.pending).toEqual(["N:before", "M:before"]);
      // A receiver-form callback receives the host's `this`; once its instance is retired it
      // refuses before entering, while the native one keeps running.
      expect(observed.heldLive).toEqual({ N: { ok: "N:t" }, M: { ok: "M:t" } });
      expect(observed.heldRetired).toEqual({
        N: { ok: "N:t" },
        M: {
          threw: {
            code: "KST_INTERPRETER_EVALUATION_INVALID",
            message: expect.stringContaining("interpreter instance is retired"),
          },
        },
      });
      expect(observed.settled).toBe(2);
      // Native resumes after disposal; the retired program instance runs nothing.
      expect(observed.log).toEqual(["N:before", "M:before", "N:after:x"]);
      // The handler's Promise rejects with the retirement code; the host sees
      // it as an unhandled rejection, not as an instance stop.
      expect(observed.failures).toEqual([]);
      expect(errors).toEqual([expect.stringContaining("KST_INTERPRETER_EVALUATION_INVALID")]);
      expect(errors[0]).toMatch(/retired/);
    },
    BROWSER_TIMEOUT_MS,
  );
});
