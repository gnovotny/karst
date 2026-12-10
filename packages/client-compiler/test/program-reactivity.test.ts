/**
 * Delayed reactive execution. Each case runs one authored program
 * TSX module twice in the same Chrome page and Solid runtime: compiled by the
 * installed native Solid compiler, and through the shared evaluator's relaxed
 * mode plus the probe browser adapter. Each case drives several later updates
 * and compares a recorded observation sequence (DOM, values, owner logs,
 * cleanup counts), not just the first render.
 *
 * Per-arm owner logs: `app/log.ts` hands out one log per component instance in
 * mount order. The harness renders the `native` mount before the `program`
 * mount, so log 0 is native and log 1 is program.
 */
import { describe, expect, it } from "vitest";

import { runProgramProbe, type ProgramProbe, type ProbeModule } from "./program-probe/harness";
import type { EntryCounts } from "./program-probe/harness";

const BROWSER_TIMEOUT_MS = 120_000;
const ARMS = ["native", "program"] as const;
type Arm = (typeof ARMS)[number];

const LOG_MODULE: ProbeModule = {
  path: "app/log.ts",
  source: `export const logs: string[][] = [];

export function openLog(): (event: string) => void {
  const log: string[] = [];
  logs.push(log);
  return (event: string) => {
    log.push(event);
  };
}
`,
};

interface Step {
  readonly label: string;
  /** Applied to each arm's mount in turn (native first). */
  readonly each?: (probe: ProgramProbe, mount: Arm) => Promise<void>;
  /** Applied once to shared application state. */
  readonly both?: (probe: ProgramProbe) => Promise<void>;
}

interface Recorded<S> {
  readonly native: { readonly label: string; readonly html: string; readonly extra: S }[];
  readonly program: { readonly label: string; readonly html: string; readonly extra: S }[];
  readonly entries: { readonly label: string; readonly counts: EntryCounts | null }[];
}

/** Two macrotask turns: lets Solid's microtask flush and queued effects run. */
async function settle(probe: ProgramProbe): Promise<void> {
  for (let turn = 0; turn < 2; turn++) {
    await probe.page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

async function record<S>(
  probe: ProgramProbe,
  steps: readonly Step[],
  extra: (probe: ProgramProbe, mount: Arm) => Promise<S>,
): Promise<Recorded<S>> {
  const out: {
    native: Recorded<S>["native"][number][];
    program: Recorded<S>["program"][number][];
  } = {
    native: [],
    program: [],
  };
  const entries: Recorded<S>["entries"][number][] = [];
  const snapshot = async (label: string) => {
    for (const arm of ARMS) {
      out[arm].push({ label, html: await probe.html(arm), extra: await extra(probe, arm) });
    }
    entries.push({ label, counts: await probe.entries("program") });
  };
  await settle(probe);
  await snapshot("initial");
  for (const step of steps) {
    for (const arm of ARMS) await step.each?.(probe, arm);
    await step.both?.(probe);
    await settle(probe);
    await snapshot(step.label);
  }
  return { ...out, entries };
}

async function logs(probe: ProgramProbe): Promise<Record<Arm, string[]>> {
  const all = await probe.appValue<string[][]>("app/log.ts", "logs");
  expect(all).toHaveLength(2);
  return { native: all[0]!, program: all[1]! };
}

async function optionalText(p: ProgramProbe, mount: Arm, selector: string): Promise<string | null> {
  return (await p.page.locator(`#mount-${mount} ${selector}`).count()) === 0
    ? null
    : p.text(mount, selector);
}

const click = (selector: string) => (probe: ProgramProbe, mount: Arm) =>
  probe.click(mount, selector);

// ---------------------------------------------------------------------------
// 2. Interpreted reactive props into an exact installed component.
// ---------------------------------------------------------------------------

const LABEL_MODULE: ProbeModule = {
  path: "app/label.tsx",
  source: `export let labelRenders = 0;
/** Per Label render: each own prop key -> "get" (getter) or "value" (plain). */
export const propShapes: Record<string, string>[] = [];

export function Label(props: {
  label: number;
  get: () => number;
  relayed: number;
  tag: string;
  plain?: () => number;
  lit?: string;
  obj?: { a: number };
  cond?: number;
}) {
  labelRenders += 1;
  const shape: Record<string, string> = {};
  const descriptors = Object.getOwnPropertyDescriptors(props);
  for (const [key, descriptor] of Object.entries(descriptors)) {
    shape[key] = descriptor.get !== undefined ? "get" : "value";
  }
  propShapes.push(shape);
  return (
    <span class="label" data-tag={props.tag}>
      <b class="label-value">{props.label}</b>
      <i class="accessor-value">{props.get()}</i>
      <u class="relayed-value">{props.relayed}</u>
      <s class="accessor-kind">{typeof props.get}</s>
      <em class="extra-value">{typeof props.plain}:{props.lit}:{props.obj?.a}:{props.cond}</em>
    </span>
  );
}
`,
};

const PROPS_SOURCE = `import { createSignal } from "solid-js";
import { Label } from "./label";

function Relay(props: { value: number; get: () => number }) {
  return <Label label={props.value * 10} get={props.get} relayed={props.value} tag="relay" />;
}

export function Panel() {
  const [count, setCount] = createSignal(1);
  const accessor = count;
  const o = { x: 7 };
  return (
    <div>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <Label
        label={count()}
        get={accessor}
        relayed={count() + 100}
        tag="direct"
        plain={accessor}
        lit="x"
        obj={{ a: count() }}
        cond={count() > 2 ? o.x : 0}
      />
      <Relay value={count()} get={accessor} />
    </div>
  );
}
`;

// ---------------------------------------------------------------------------
// 3. Async reads under Errored. The Show, For, Loading and inline-Errored rows,
// the await handler and the shared store/context rows run on the production
// boot in `program-gate.test.ts`; this file keeps the probe-only rows. The application module owns the
// promises; the test settles them from Node, once for both arms.
// ---------------------------------------------------------------------------

const DATA_MODULE: ProbeModule = {
  path: "app/data.ts",
  source: `interface Waiter {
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
`,
};

const ERROR_PANEL_MODULE: ProbeModule = {
  path: "app/error-panel.tsx",
  source: `import { describeError } from "./data";

/** A two-parameter fallback render function, not a component. */
export function renderErrorPanel(err: () => unknown, reset: () => void) {
  return (
    <div id="error">
      <span id="described">{describeError(err())}</span>
      <button id="retry" onClick={() => reset()}>retry</button>
    </div>
  );
}
`,
};

/** Same view with the fallback render function taken from an installed module. */
const ERRORED_INSTALLED_FALLBACK_SOURCE = `import { createMemo, Errored, Loading } from "solid-js";
import { fetchLabel } from "./data";
import { renderErrorPanel } from "./error-panel";
import { openLog } from "./log";

export function Failing() {
  const log = openLog();
  const label = createMemo(() => {
    log("fetch");
    return fetchLabel(1);
  });
  return (
    <div>
      <Errored fallback={renderErrorPanel}>
        <Loading fallback={<p id="loading">loading</p>}>
          <p id="value">{label()}</p>
        </Loading>
      </Errored>
    </div>
  );
}
`;

const ARITY_MODULE: ProbeModule = {
  path: "app/arity.ts",
  source: `export function arity(fn: (a: number, b: number) => number): number {
  return fn.length;
}
`,
};

const ARITY_SOURCE = `import { arity } from "./arity";

export function ArityView() {
  return <span id="arity">{arity((a: number, b: number) => a + b)}</span>;
}
`;

async function runErroredCase(source: string, extraModules: readonly ProbeModule[]) {
  return runProgramProbe({
    appModules: [LOG_MODULE, DATA_MODULE, ...extraModules],
    program: { path: "app/failing.tsx", source, component: "Failing" },
    observe: async (probe) => {
      const steps: Step[] = [
        { label: "reject", both: async (p) => void (await p.callApp("app/data.ts", "rejectAll")) },
        { label: "retry", each: click("#retry") },
        {
          label: "resolve",
          both: async (p) => void (await p.callApp("app/data.ts", "resolveAll", "ok")),
        },
      ];
      const recorded = await record(probe, steps, async (p, mount) => ({
        loading: await p.page.locator(`#mount-${mount} #loading`).count(),
        described: await optionalText(p, mount, "#described"),
        value: await optionalText(p, mount, "#value"),
      }));
      return { recorded, logs: await logs(probe) };
    },
  });
}

function expectErroredParity(
  observed: Awaited<ReturnType<typeof runErroredCase>>["observed"],
): void {
  const { recorded } = observed;
  expect(recorded.native.map((s) => s.extra)).toEqual([
    { loading: 1, described: null, value: null },
    // The fallback received the exact object the application rejected with.
    { loading: 0, described: "original|Error|app-marker|boom:1", value: null },
    // After reset() the refetch is pending; Solid keeps the fallback content.
    { loading: 0, described: "original|Error|app-marker|boom:1", value: null },
    { loading: 0, described: null, value: "ok:1" },
  ]);
  expect(recorded.program).toEqual(recorded.native);
  // `reset()` recomputed the failing memo once.
  expect(observed.logs.native).toEqual(["fetch", "fetch"]);
  expect(observed.logs.program).toEqual(observed.logs.native);
}

describe("program F1: delayed reactive execution", () => {
  it(
    "interpreted reactive props flow into an exact installed component after initial render",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [LABEL_MODULE],
        program: { path: "app/panel.tsx", source: PROPS_SOURCE, component: "Panel" },
        observe: async (probe) => {
          const steps: Step[] = [
            { label: "inc", each: click("#inc") },
            { label: "inc", each: click("#inc") },
            { label: "inc", each: click("#inc") },
          ];
          const labels = async (p: ProgramProbe, mount: Arm) =>
            p.page.locator(`#mount-${mount} .label`).evaluateAll((nodes) =>
              nodes.map((node) => ({
                tag: node.getAttribute("data-tag"),
                label: node.querySelector(".label-value")?.textContent,
                accessor: node.querySelector(".accessor-value")?.textContent,
                relayed: node.querySelector(".relayed-value")?.textContent,
                accessorKind: node.querySelector(".accessor-kind")?.textContent,
              })),
            );
          const recorded = await record(probe, steps, labels);
          return {
            recorded,
            labelRenders: await probe.appValue<number>("app/label.tsx", "labelRenders"),
            propShapes: await probe.appValue<Record<string, string>[]>(
              "app/label.tsx",
              "propShapes",
            ),
            extras: await Promise.all(
              ARMS.map((arm) => probe.text(arm, ".label[data-tag=direct] .extra-value")),
            ),
          };
        },
      });

      expect(errors).toEqual([]);
      const { recorded } = observed;
      const expected = (n: number) => [
        {
          tag: "direct",
          label: `${n}`,
          accessor: `${n}`,
          relayed: `${n + 100}`,
          accessorKind: "function",
        },
        {
          tag: "relay",
          label: `${n * 10}`,
          accessor: `${n}`,
          relayed: `${n}`,
          accessorKind: "function",
        },
      ];
      expect(recorded.native.map((s) => s.extra)).toEqual([
        expected(1),
        expected(2),
        expected(3),
        expected(4),
      ]);
      expect(recorded.program).toEqual(recorded.native);
      // The installed Label body ran once per Label per arm: updates flowed
      // through prop getters, not re-renders.
      expect(observed.labelRenders).toBe(4);
      // Getter placement: the installed Label sees the compiler's descriptor
      // shape in both arms (render order: native direct, native relay, program
      // direct, program relay). Dynamic props are getters; `plain={accessor}`
      // (identifier) and `lit="x"` are plain values; an object literal with a
      // call and a condition with a dynamic branch are getters.
      const direct = {
        label: "get",
        get: "value",
        relayed: "get",
        tag: "value",
        plain: "value",
        lit: "value",
        obj: "get",
        cond: "get",
      };
      const relay = { label: "get", get: "get", relayed: "get", tag: "value" };
      expect(observed.propShapes).toEqual([direct, relay, direct, relay]);
      expect(observed.extras).toEqual(["function:x:4:7", "function:x:4:7"]);
      // Panel is the only component entry; the interpreted Relay renders once,
      // as one exposed-closure callback at mount, and each click adds exactly one
      // callback (the handler): neither Relay nor Panel re-renders.
      expect(recorded.entries.every((e) => e.counts!.component === 1)).toBe(true);
      const callbacks = recorded.entries.map((e) => e.counts!.callback);
      expect(callbacks).toEqual([1, 2, 3, 4]);
    },
    BROWSER_TIMEOUT_MS,
  );

  // Solid branches on callback arity: `Errored` calls `fallback(err, reset)`
  // only when `fallback.length > 0`, `mapArray` passes an index accessor only
  // when `map.length > 1`, and `Show` calls function children only when
  // `child.length > 0`. Exposed interpreted closures must report their declared
  // arity (initially they reported 0 and the inline Errored fallback was
  // inserted as an element, then called without arguments: KST_INTERPRETED_FORM_UNSUPPORTED).
  it(
    "exposed interpreted closures report their declared arity",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [ARITY_MODULE],
        program: { path: "app/arity-view.tsx", source: ARITY_SOURCE, component: "ArityView" },
        observe: async (probe) => ({
          native: await probe.text("native", "#arity"),
          program: await probe.text("program", "#arity"),
        }),
      });
      expect(errors).toEqual([]);
      expect(observed.native).toBe("2");
      expect(observed.program).toBe(observed.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "a rejected async read reaches an installed Errored fallback with the original error object",
    async () => {
      const { observed, errors } = await runErroredCase(ERRORED_INSTALLED_FALLBACK_SOURCE, [
        ERROR_PANEL_MODULE,
      ]);
      expect(errors).toEqual([]);
      expectErroredParity(observed);
    },
    BROWSER_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// Statement-level `await`. The same authored `async` functions run
// natively and through the evaluator's resumable statement layer; every
// continuation after an `await` is a fresh entry with no Solid owner.
// ---------------------------------------------------------------------------

/** Reads before the `await` are tracked; `suffix()` after it is not, in native Solid 2. */
const AWAIT_TRACKING_SOURCE = `import { createMemo, createSignal, Loading } from "solid-js";
import { fetchLabel } from "./data";
import { openLog } from "./log";

export function AwaitView() {
  const log = openLog();
  const [key, setKey] = createSignal(1);
  const [suffix, setSuffix] = createSignal("a");
  const label = createMemo(async () => {
    const current = key();
    log("fetch:" + current);
    const fetched = await fetchLabel(current);
    log("resumed:" + current);
    return fetched + ":" + suffix();
  });
  return (
    <div>
      <button id="next" onClick={() => setKey(key() + 1)}>next</button>
      <button id="suffix" onClick={() => setSuffix(suffix() + "b")}>suffix</button>
      <span id="suffix-now">{suffix()}</span>
      <Loading fallback={<p id="loading">loading</p>}>
        <p id="value">{label()}</p>
      </Loading>
    </div>
  );
}
`;

/** A loop whose body awaits: each iteration resumes in a later entry. */
const AWAIT_LOOP_SOURCE = `import { createSignal } from "solid-js";
import { fetchLabel } from "./data";
import { openLog } from "./log";

export function Stepper() {
  const log = openLog();
  const [steps, setSteps] = createSignal("");
  return (
    <div>
      <button id="run" onClick={async () => {
        const seen: string[] = [];
        for (let key = 1; key <= 3; key++) {
          const label = await fetchLabel(key);
          if (key === 2) continue;
          seen.push(label);
          setSteps(seen.join(","));
        }
        log("done:" + seen.length);
      }}>run</button>
      <span id="steps">{steps()}</span>
    </div>
  );
}
`;

/** The Errored case with the async read written as `await`. */
const AWAIT_ERRORED_SOURCE = `import { createMemo, Errored, Loading } from "solid-js";
import { describeError, fetchLabel } from "./data";
import { openLog } from "./log";

export function Failing() {
  const log = openLog();
  const label = createMemo(async () => {
    log("fetch");
    const value = await fetchLabel(1);
    return value;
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

const resolveAll = (label: string, prefix: string): Step => ({
  label,
  both: async (p) => void (await p.callApp("app/data.ts", "resolveAll", prefix)),
});

describe("program: statement-level await", () => {
  it(
    "an async memo under Loading tracks reads before its await and not after",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [LOG_MODULE, DATA_MODULE],
        program: {
          path: "app/await-view.tsx",
          source: AWAIT_TRACKING_SOURCE,
          component: "AwaitView",
        },
        observe: async (probe) => {
          const steps: Step[] = [
            resolveAll("resolve-1", "v"),
            // `suffix()` is read only after the await: no refetch.
            { label: "suffix", each: click("#suffix") },
            { label: "next", each: click("#next") },
            resolveAll("resolve-2", "w"),
          ];
          const recorded = await record(probe, steps, async (p, mount) => ({
            loading: await p.page.locator(`#mount-${mount} #loading`).count(),
            suffix: await p.text(mount, "#suffix-now"),
            value: await optionalText(p, mount, "#value"),
          }));
          return { recorded, logs: await logs(probe) };
        },
      });

      expect(errors).toEqual([]);
      const { recorded } = observed;
      expect(recorded.native.map((s) => s.extra)).toEqual([
        { loading: 1, suffix: "a", value: null },
        { loading: 0, suffix: "a", value: "v:1:a" },
        { loading: 0, suffix: "ab", value: "v:1:a" },
        { loading: 0, suffix: "ab", value: "v:1:a" },
        { loading: 0, suffix: "ab", value: "w:2:ab" },
      ]);
      expect(recorded.program).toEqual(recorded.native);
      expect(observed.logs.native).toEqual(["fetch:1", "resumed:1", "fetch:2", "resumed:2"]);
      expect(observed.logs.program).toEqual(observed.logs.native);
      // Each resolution resumes the memo in one fresh evaluator-minted entry.
      const counts = recorded.entries.map((e) => e.counts!);
      expect(counts[1]!.read).toBeGreaterThan(counts[0]!.read);
      expect(counts[4]!.read).toBeGreaterThan(counts[3]!.read);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "a loop with an await resumes each iteration in order",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [LOG_MODULE, DATA_MODULE],
        program: { path: "app/stepper.tsx", source: AWAIT_LOOP_SOURCE, component: "Stepper" },
        observe: async (probe) => {
          const steps: Step[] = [
            { label: "run", each: click("#run") },
            resolveAll("resolve-1", "a"),
            resolveAll("resolve-2", "b"),
            resolveAll("resolve-3", "c"),
          ];
          const recorded = await record(probe, steps, async (p, mount) => p.text(mount, "#steps"));
          return { recorded, logs: await logs(probe) };
        },
      });

      expect(errors).toEqual([]);
      const { recorded } = observed;
      expect(recorded.native.map((s) => s.extra)).toEqual(["", "", "a:1", "a:1", "a:1,c:3"]);
      expect(recorded.program).toEqual(recorded.native);
      expect(observed.logs.native).toEqual(["done:2"]);
      expect(observed.logs.program).toEqual(observed.logs.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "a rejected await reaches an Errored fallback with the original error object",
    async () => {
      const { observed, errors } = await runErroredCase(AWAIT_ERRORED_SOURCE, []);
      expect(errors).toEqual([]);
      expectErroredParity(observed);
    },
    BROWSER_TIMEOUT_MS,
  );
});
