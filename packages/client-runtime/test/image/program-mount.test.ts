// @vitest-environment jsdom
/**
 * The production program client mount (`mountProgramClient`)
 * over an installed store laid out as the compiler lays out the application,
 * with the page's Solid runtime as the served library namespace.
 *
 * Covers entry selection (a named entry, the default-exported component when
 * none is named) and the startup refusals (hydration guard, missing entry, no
 * default entry), the live
 * render against application slots and signals, abort routing versus
 * authored errors through `Errored`, a JSX-host refusal outside any entry,
 * and disposal: a throwing cleanup cannot cut Solid's owner walk short, and
 * disposing the application owner retires the mount. Cross-host calls reach
 * the injected dispatch port by exact activation and entry id.
 * Supersession through the real boot and patch path is in `client-boot.test.ts`.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import type {
  ProgramClientCrossHostCall,
  ProgramClientImagePort,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  mountProgramClient,
  type ProgramClientMountResult,
} from "@karst/client-runtime/program-client-mount";
import { asReleaseImageId, type SlotId } from "@karst/atlas";

import { issueProgramClientSuccessor } from "../../../project-service/src/program-client-successor-issuer";
import { savedBasis } from "../../../project-service/test/helpers/program-basis-port";
import { assembleProgram } from "../../../project-service/src/program-assembly";
import { moduleScopeBindingName, moduleScopeSlot } from "../../src/image-shared/module-scope-slot";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import { isManagedHost, stableHostAt } from "../../src/image/stable-host";
import * as backend from "../../src/image/web-backend";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"5".repeat(32)}`);
const MAIN = "karst-programs/demo/Main.tsx";

/** The served library module: `@solidjs/web` and `solid-js` star-exported together. */
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
  "src/Box.tsx": `export function Box(props: { ref?: unknown }) { return <i>box</i>; }\n`,
  "src/Label.tsx": `export function Label() { return <b class="label">l</b>; }\n`,
  "src/state.ts": `import { createSignal } from "solid-js";
export const [tick, setTick] = createSignal(0);
export function explode(): number { throw new Error("app"); }
export function record(value: unknown): void {}
`,
});

const PANEL = `import { Errored } from "solid-js";
import { Row } from "../../src/Row";
import { explode, record, tick } from "../../src/state";

function burn(n: number): number {
  if (n === 99) {
    let spent = 0;
    for (let i = 0; i < 100000000; i++) spent = spent + 1;
    return spent;
  }
  if (n === 7) return explode();
  return n;
}

export function Panel() {
  return (
    <Errored fallback={(err) => <p id="fallback">{record(err()) ?? "fallback"}</p>}>
      <ul>
        <Row label={"row " + tick()} />
        <li id="value">{burn(tick())}</li>
      </ul>
    </Errored>
  );
}
`;

interface App {
  readonly store: ClientExecutionContext;
  readonly tick: () => number;
  readonly setTick: (value: number) => void;
  readonly recorded: unknown[];
  readonly thrown: Error;
  /** The `ref` props `Box` received; a native component applies them later. */
  readonly refs: ((element: Element) => void)[];
}

const stores: ClientExecutionContext[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const store of stores.splice(0)) store.dispose();
  (solid.sharedConfig as { hydrating?: boolean }).hydrating = false;
  flush();
  document.body.replaceChildren();
});

/** `Row` owns its entry slot; `src/state.ts` owns one module-scope record. */
function installApp(): App {
  const store = installClientExecution();
  stores.push(store);
  store._$define(
    "src/Row.tsx#Row" as SlotId,
    (props: { label: string }) => () => `<${props.label}>`,
  );
  const refs: ((element: Element) => void)[] = [];
  store._$define("src/Box.tsx#Box" as SlotId, (props: { ref?: (element: Element) => void }) => {
    if (props.ref !== undefined) refs.push(props.ref);
    return "box";
  });
  const [tick, setTick] = createRoot(() => solid.createSignal(0));
  const recorded: unknown[] = [];
  const thrown = new Error("app");
  const record: Record<string, unknown> = {};
  const key = (name: string) => moduleScopeBindingName("src/state.ts", name);
  record[key("tick")] = tick;
  record[key("setTick")] = setTick;
  record[key("explode")] = () => {
    throw thrown;
  };
  record[key("record")] = (value: unknown) => {
    recorded.push(value);
  };
  store._$define(moduleScopeSlot("src/state.ts"), () => record);
  return {
    store,
    tick,
    setTick: (value) => {
      setTick(value);
      flush();
    },
    recorded,
    thrown,
    refs,
  };
}

function imagePort(store: ClientExecutionContext): ProgramClientImagePort {
  const installed: ProgramClientInstalledImage = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
  };
  return {
    current: () => installed,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
}

/** An image port whose installation the test supersedes, as a patch reveal does. */
function supersedingImagePort(store: ClientExecutionContext): {
  readonly port: ProgramClientImagePort;
  supersede(): void;
} {
  const base = imagePort(store);
  let current: ProgramClientInstalledImage | undefined = base.current();
  const listeners: (() => void)[] = [];
  return {
    port: {
      current: () => current,
      resolveExport: base.resolveExport,
      onSuperseded: (_installation, listener) => {
        listeners.push(listener);
        return () => undefined;
      },
      hostDiagnostic: base.hostDiagnostic,
    },
    supersede() {
      // Listeners run before the successor is visible; then nothing is exactly installed.
      for (const listener of listeners.splice(0)) listener();
      current = undefined;
    },
  };
}

async function envelope(program: string = PANEL): Promise<Uint8Array> {
  return (
    await programClientSuccessorFor({
      app: APP,
      programPath: MAIN,
      program,
      image: IMAGE,
    })
  ).bytes;
}

/** Client entry id of an exported component of MAIN, as program assembly derives it. */
const entry = (component: string): string => `client:${MAIN}#${component}`;

/** Two exported components; the default export is the default mount entry. */
const DEFAULTED = `export function Side() { return <aside>side</aside>; }
export default function Main() { return <main>main</main>; }
`;

/** Exported components, none of them the default export. */
const NAMED_ONLY = `export function Side() { return <aside>side</aside>; }
export function Other() { return <p>other</p>; }
`;

/** Two cleanups in one owner; the first throws an application error. */
const CLEANUPS = `import { onCleanup } from "solid-js";
import { explode, record } from "../../src/state";
export function Cleanups() {
  onCleanup(() => { explode(); });
  onCleanup(() => { record("second cleanup"); });
  return <p>cleanups</p>;
}
`;

/** A component `ref` that is neither a function, an array nor an assignable binding. */
const BAD_REF = `import { Box } from "../../src/Box";
const target = 42;
export function BadRef() {
  return <div><Box ref={target} /></div>;
}
`;

/** An effect that writes a signal during the first render's flush. */
const EFFECT_WRITE = `import { createEffect, createSignal } from "solid-js";
export function Ready() {
  const [shown, setShown] = createSignal("waiting");
  createEffect(() => true, () => { setShown("ready"); });
  return <p>{shown()}</p>;
}
`;

/** No authored boundary: a later update spreads a non-iterable. */
const SPREADS = `import { tick } from "../../src/state";
export function Spreads() {
  return <p>{tick() === 3 ? [...(5 as any)].length : tick()}</p>;
}
`;

const BROKEN = `import { explode } from "../../src/state";
export function Broken() {
  return <p>{explode()}</p>;
}
`;

function container(): HTMLElement {
  const element = document.createElement("section");
  document.body.append(element);
  return element;
}

async function mounted(
  app: App,
  host: HTMLElement,
  failures: ClientInterpreterFailure[],
  program: {
    readonly entry: string;
    readonly source: string;
  } = { entry: "Panel", source: PANEL },
  owner?: unknown,
) {
  const result = await mountProgramClient(await envelope(program.source), {
    image: imagePort(app.store),
    container: host,
    entryId: entry(program.entry),
    ...(owner === undefined ? {} : { owner }),
    onFailure: (failure) => {
      failures.push(failure);
    },
  });
  if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
  cleanups.push(() => result.mount.dispose());
  return result.mount;
}

const microtask = () => new Promise<void>((resolve) => queueMicrotask(resolve));

type AcceptedProjectRevisionSelectorV2 = Parameters<typeof assembleProgram>[0]["selector"];

function refusal(result: ProgramClientMountResult) {
  if (result.ok) throw new Error("expected a mount refusal");
  return result.diagnostics[0];
}

/**
 * A client component calling a server function of the same program: `save` is
 * a cross-host row (`cross-host:<MAIN>#save` -> `server:<MAIN>#save@<digest>`). The
 * component hands the cell to application state (`record`).
 */
const SAVER = `import { createSignal } from "solid-js";
import { record } from "../../src/state";
export async function save(value: number, item: { n: number }) { "use server"; return value + item.n; }
export function Saver() {
  const [result, setResult] = createSignal("none");
  record(save);
  return (
    <div>
      <button id="save" onClick={() => { save(2, { n: 1 }).then((value) => setResult("got " + value)); }}>save</button>
      <button id="guarded" onClick={() => { try { save(1, { n: 0 }); } catch (error) { record("caught"); } }}>guarded</button>
      <button id="burn" onClick={() => { let spent = 0; for (let i = 0; i < 100000000; i++) spent = spent + 1; }}>burn</button>
      <p id="result">{result()}</p>
    </div>
  );
}
`;

describe("Program client cross-host calls", () => {
  // The entry id carries a digest of the server code `save` reaches.
  const SAVE_ENTRY = expect.stringMatching(new RegExp(`^server:${MAIN}#save@b3:[0-9a-f]+$`));
  const ACTIVATION = "0f8fad5b-d9cb-469f-a165-70867728950e";

  async function mountSaver(
    app: App,
    host: HTMLElement,
    options: {
      readonly image?: ProgramClientImagePort;
      readonly dispatch?: (call: ProgramClientCrossHostCall) => Promise<unknown>;
      readonly failures?: ClientInterpreterFailure[];
    } = {},
  ) {
    const result = await mountProgramClient(await envelope(SAVER), {
      image: options.image ?? imagePort(app.store),
      container: host,
      entryId: entry("Saver"),
      ...(options.dispatch === undefined ? {} : { dispatch: { dispatch: options.dispatch } }),
      onFailure: (failure) => {
        options.failures?.push(failure);
      },
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    return result.mount;
  }

  it("an interpreted click dispatches the exact activation and entry with live arguments; the result renders", async () => {
    const app = installApp();
    const host = container();
    const calls: ProgramClientCrossHostCall[] = [];
    await mountSaver(app, host, {
      dispatch: async (call) => {
        calls.push(call);
        return 3;
      },
    });
    expect(host.querySelector("#result")!.textContent).toBe("none");
    (host.querySelector("#save") as HTMLButtonElement).click();
    expect(calls).toEqual([{ activationId: ACTIVATION, entryId: SAVE_ENTRY, args: [2, { n: 1 }] }]);
    await microtask();
    await microtask();
    flush();
    expect(host.querySelector("#result")!.textContent).toBe("got 3");
    // The cell the program handed to application state is one stable function.
    expect(app.recorded).toHaveLength(1);
    expect(typeof app.recorded[0]).toBe("function");
  });

  it("with no dispatch port the call refuses KST_PROGRAM_CROSS_HOST_PORT_UNBOUND, which interpreted catch cannot intercept", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mountSaver(app, host, { failures });
    const button = host.querySelector("#guarded") as HTMLButtonElement;
    const reported: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      button.click();
    } finally {
      window.removeEventListener("error", onError);
    }
    // The abort left the handler toward the host; the authored catch never ran.
    expect(reported).toEqual([
      expect.objectContaining({ code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND" }),
    ]);
    expect(app.recorded.filter((value) => value === "caught")).toEqual([]);
    await microtask();
    await microtask();
    expect(failures.map((failure) => failure.diagnostic)).toEqual([
      {
        code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND",
        fault: "system",
        reason: "dispatch-unbound",
        repair: {
          id: "report-system-fault",
          params: { reason: "dispatch-unbound", entryId: SAVE_ENTRY },
        },
      },
    ]);
    expect(host.innerHTML).toBe("");
  });

  it("a stopped instance's held cell refuses before its disposal microtask and dispatches nothing", async () => {
    const app = installApp();
    const host = container();
    const calls: ProgramClientCrossHostCall[] = [];
    const failures: ClientInterpreterFailure[] = [];
    await mountSaver(app, host, {
      dispatch: async (call) => {
        calls.push(call);
        return 0;
      },
      failures,
    });
    const held = app.recorded[0] as (...args: unknown[]) => unknown;
    const swallow = (event: ErrorEvent) => {
      event.preventDefault();
    };
    window.addEventListener("error", swallow);
    try {
      // Fuel (KST_FUEL_EXHAUSTED) stops the instance; disposal waits for the next microtask.
      (host.querySelector("#burn") as HTMLButtonElement).click();
    } finally {
      window.removeEventListener("error", swallow);
    }
    expect(host.innerHTML).not.toBe("");
    let refused: unknown;
    try {
      held(1, { n: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED" });
    expect(calls).toEqual([]);
    await microtask();
    await microtask();
    expect(failures.map((failure) => failure.diagnostic)).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
        reason: "aborted",
        repair: expect.objectContaining({
          params: expect.objectContaining({ causeCode: "KST_FUEL_EXHAUSTED" }),
        }),
      }),
    ]);
  });

  it("a supersession-disposed mount's cell refuses and dispatches nothing", async () => {
    const app = installApp();
    const host = container();
    const calls: ProgramClientCrossHostCall[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const image = supersedingImagePort(app.store);
    await mountSaver(app, host, {
      image: image.port,
      dispatch: async (call) => {
        calls.push(call);
        return 0;
      },
      failures,
    });
    const held = app.recorded[0] as (...args: unknown[]) => unknown;
    image.supersede();
    expect(host.innerHTML).toBe("");
    let refused: unknown;
    try {
      held(4, { n: 4 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
    expect(calls).toEqual([]);
    await microtask();
    expect(failures.map((failure) => failure.diagnostic)).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        reason: "image-superseded",
      }),
    ]);
  });
});

describe("Program client mount", () => {
  it("renders the entry against live application slots and updates on later writes", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    const mount = await mounted(app, host, failures);
    expect(mount.activationId).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(host.innerHTML).toBe('<ul><!--$-->&lt;row 0&gt;<!--/--><li id="value">0</li></ul>');
    app.setTick(3);
    expect(host.innerHTML).toBe('<ul><!--$-->&lt;row 3&gt;<!--/--><li id="value">3</li></ul>');
    mount.dispose();
    expect(host.innerHTML).toBe("");
    app.setTick(4);
    expect(host.innerHTML).toBe("");
    expect(failures).toEqual([]);
  });

  it("runs callbacks a host call makes during module initialization", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures, {
      entry: "Listed",
      // Module initialization qualification admits a callback passed to a
      // host root call.
      source: `const LABELS = { a: 1, b: 2 };
const ROWS = Array.from(Object.entries(LABELS), ([key, value]) => key + value);
const DOUBLED = Array.from([1, 2], (n) => n * 2);
export function Listed() { return <p>{[...ROWS, ...DOUBLED].join(",")}</p>; }
`,
    });
    expect(host.innerHTML).toBe("<p>a1,b2,2,4</p>");
    expect(failures).toEqual([]);
  });

  it("host code constructs a minted class through its constructor callable until the mount retires", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    const mount = await mounted(app, host, failures, {
      entry: "Classes",
      source: `import { record } from "../../src/state";
class Counter {
  n: number;
  constructor(start: number) { this.n = start; }
  increment() { return ++this.n; }
}
class Sub extends Counter {}
record(Counter);
record(Sub);
export function Classes() { return <p>{new Sub(1).increment()}</p>; }
`,
    });
    expect(host.innerHTML).toBe("<p>2</p>");
    const [Counter, Sub] = app.recorded as [
      new (start: number) => { n: number; increment(): number },
      Function,
    ];
    const counter = new Counter(3);
    expect([counter.n, counter.increment(), counter instanceof Counter]).toEqual([3, 4, true]);
    const sub = Reflect.construct(Counter, [7], Sub) as { n: number };
    expect([sub.n, sub instanceof Sub]).toEqual([7, true]);
    expect(() => (Counter as unknown as (start: number) => unknown)(1)).toThrow(
      new TypeError("Class constructor Counter cannot be invoked without 'new'"),
    );
    mount.dispose();
    expect(() => new Counter(1)).toThrow(
      expect.objectContaining({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("retired"),
      }),
    );
    expect(failures).toEqual([]);
  });

  it("renders from a module-scope class instance that a click handler advances", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures, {
      entry: "Clicker",
      // Module initialization only constructs: qualification refuses a method call there.
      source: `import { createSignal } from "solid-js";
class Counter {
  private value = 0;
  label?: string;
  increment() { this.value++; return this.value; }
  get doubled(): number { return this.value * 2; }
}
const counter = new Counter();
export function Clicker() {
  const [count, setCount] = createSignal(0);
  return (
    <p>
      <button id="inc" onClick={() => setCount(counter.increment())}>{count()}</button>
      <i>{count() === 0 ? Object.keys(counter).join(",") : String(counter.doubled)}</i>
    </p>
  );
}
`,
    });
    expect(host.innerHTML).toBe('<p><button id="inc">0</button><i>value,label</i></p>');
    const button = host.querySelector("#inc") as HTMLButtonElement;
    button.click();
    button.click();
    flush();
    expect(host.innerHTML).toBe('<p><button id="inc">2</button><i>4</i></p>');
    expect(failures).toEqual([]);
  });

  it("refuses under an active hydration context before instantiating", async () => {
    const app = installApp();
    const host = container();
    (solid.sharedConfig as { hydrating?: boolean }).hydrating = true;
    const result = await mountProgramClient(await envelope(), {
      image: imagePort(app.store),
      container: host,
      entryId: entry("Panel"),
      onFailure: () => {
        throw new Error("no failure is reported for a refused mount");
      },
    });
    expect(refusal(result)).toMatchObject({
      code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
      fault: "system",
      reason: "hydration-active",
      repair: { id: "report-system-fault" },
    });
    expect(host.innerHTML).toBe("");
  });

  it("stops a running instance that re-renders under an active hydration context instead of claiming nodes", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures);
    (solid.sharedConfig as { hydrating?: boolean }).hydrating = true;
    app.setTick(1);
    (solid.sharedConfig as { hydrating?: boolean }).hydrating = false;
    await microtask();
    await microtask();
    // A system-fault cause reports its own diagnostic, not the user-fault KST_PROGRAM_CLIENT_INSTANCE_STOPPED.
    expect(failures.map((failure) => failure.diagnostic)).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
        fault: "system",
        reason: "hydration-active",
        repair: expect.objectContaining({ id: "report-system-fault" }),
      }),
    ]);
    expect(host.innerHTML).toBe("");
    expect(app.recorded).toEqual([]);
  });

  it("refuses an entry the program does not publish", async () => {
    const app = installApp();
    for (const entryId of [entry("Missing"), "Panel"]) {
      const result = await mountProgramClient(await envelope(), {
        image: imagePort(app.store),
        container: container(),
        entryId,
        onFailure: () => undefined,
      });
      expect(refusal(result)).toMatchObject({
        code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
        reason: "entry-missing",
        repair: { params: { detail: entryId } },
      });
    }
  });

  it("renders the default-exported component when the mount names no entry", async () => {
    const app = installApp();
    const host = container();
    const result = await mountProgramClient(await envelope(DEFAULTED), {
      image: imagePort(app.store),
      container: host,
      onFailure: () => undefined,
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    expect(host.innerHTML).toBe("<main>main</main>");
    // A named non-default entry of the same program still mounts.
    const side = container();
    const named = await mountProgramClient(await envelope(DEFAULTED), {
      image: imagePort(app.store),
      container: side,
      entryId: entry("Side"),
      onFailure: () => undefined,
    });
    if (!named.ok) throw new Error(`mount refused: ${JSON.stringify(named.diagnostics)}`);
    cleanups.push(() => named.mount.dispose());
    expect(side.innerHTML).toBe("<aside>side</aside>");
  });

  it("mounts the default entry of a program assembled and issued by project-service", async () => {
    const selector = {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    } as AcceptedProjectRevisionSelectorV2;
    const history = {
      loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
        ({
          kind: "loaded",
          value: {
            ...at,
            admissionConfiguration: {
              defaultExecutor: { client: "interpreter", server: "interpreter" },
              interpreterProfile: "relaxed",
              ssr: false,
              candidateDiscoveryMode: "nf",
            },
          },
          material: {
            source: {
              revision: 1,
              files: Object.entries(APP).map(([path, source]) => ({
                path,
                kind: "module",
                bytes: new TextEncoder().encode(source),
              })),
            },
            deliveryIntent: { clientArtifactId: IMAGE },
          },
          work: {},
        }) as never,
    };
    const assembled = await assembleProgram(
      {
        programId: "demo",
        files: [
          {
            path: MAIN,
            source: `import { Row } from "../../src/Row";
import { tick } from "../../src/state";
export function Side() { return <aside>side</aside>; }
export default function Main() { return <ul><Row label={"row " + tick()} /></ul>; }
`,
          },
        ],
        selector,
      },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history,
        dependencies: { dependsOn: () => false },
      },
    );
    if (!assembled.ok)
      throw new Error(`assembly refused: ${JSON.stringify(assembled.diagnostics, null, 2)}`);
    const issued = await issueProgramClientSuccessor(
      {
        revision: {
          revisionId: `mpr1_b3:${"c".repeat(32)}`,
          baseRevisionId: null,
          material: assembled.material,
        },
        occurrence: await history.loadAcceptedRevision(selector),
      },
      { bases: savedBasis(assembled.basis) },
    );
    if (!issued.ok)
      throw new Error(`issuance refused: ${JSON.stringify(issued.diagnostics, null, 2)}`);
    // The message carries no default; the mount derives it from the program's `defaultExport` flag.
    const message = issued.successor({ basis: null });
    expect(new TextDecoder().decode(message)).not.toContain("defaultEntryId");

    const app = installApp();
    const host = container();
    const result = await mountProgramClient(message, {
      image: imagePort(app.store),
      container: host,
      onFailure: () => undefined,
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    expect(result.mount.activationId).toBe(issued.activationId);
    expect(result.mount.recordId).toBe(issued.record.id);
    expect(host.innerHTML).toBe("<ul>&lt;row 0&gt;</ul>");
    app.setTick(2);
    expect(host.innerHTML).toBe("<ul>&lt;row 2&gt;</ul>");
  });

  it("refuses a mount that names no entry when the program has no default export", async () => {
    const app = installApp();
    for (const [source, candidates] of [
      [NAMED_ONLY, [entry("Other"), entry("Side")]],
      [`function Hidden() { return <p>hidden</p>; }\nexport const LABEL = "x";\n`, []],
    ] as const) {
      const host = container();
      const result = await mountProgramClient(await envelope(source), {
        image: imagePort(app.store),
        container: host,
        onFailure: () => undefined,
      });
      expect(refusal(result)).toEqual({
        code: "KST_PROGRAM_CLIENT_ENTRY_INVALID",
        fault: "user",
        reason: "no-default-entry",
        repair: {
          id: "resubmit-program",
          params: { reason: "no-default-entry", candidates },
        },
      });
      expect(host.innerHTML).toBe("");
    }
  });

  it("a first render that throws is a startup refusal with the thrown value, leaving nothing mounted", async () => {
    const app = installApp();
    const host = container();
    const result = await mountProgramClient(await envelope(BROKEN), {
      image: imagePort(app.store),
      container: host,
      entryId: entry("Broken"),
      onFailure: () => {
        throw new Error("a startup failure is returned, not reported");
      },
    });
    expect(refusal(result)).toMatchObject({
      code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
      reason: "startup-failed",
      repair: { params: { reason: "startup-failed", causeCode: null } },
    });
    expect(result.ok ? undefined : result.cause).toBe(app.thrown);
    expect(host.innerHTML).toBe("");
    await microtask();
  });

  it("a throwing cleanup does not cut the owner walk short: later cleanups run, the container empties, one report", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    const mount = await mounted(app, host, failures, { entry: "Cleanups", source: CLEANUPS });
    expect(host.innerHTML).toBe("<p>cleanups</p>");
    mount.dispose();
    expect(app.recorded).toEqual(["second cleanup"]);
    expect(host.innerHTML).toBe("");
    await microtask();
    expect(failures).toHaveLength(1);
    expect(failures[0]!.diagnostic).toMatchObject({
      code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
      fault: "user",
      reason: "cleanup-failed",
      repair: { params: { reason: "cleanup-failed", causeCode: null } },
    });
    expect(failures[0]!.cause).toBe(app.thrown);
  });

  it("disposing the application owner retires the mount, completing a walk with a throwing cleanup", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    const { owner, disposeOwner } = createRoot((dispose) => ({
      owner: solid.getOwner(),
      disposeOwner: dispose,
    }));
    await mounted(app, host, failures, { entry: "Cleanups", source: CLEANUPS }, owner);
    expect(host.innerHTML).toBe("<p>cleanups</p>");
    disposeOwner();
    expect(app.recorded).toEqual(["second cleanup"]);
    expect(host.innerHTML).toBe("");
    await microtask();
    expect(failures.map((failure) => failure.diagnostic.reason)).toEqual(["cleanup-failed"]);
  });

  it("under an application owner, the first render's effects write signals; disposing the owner retires the mount", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    const { owner, disposeOwner } = createRoot((dispose) => ({
      owner: solid.getOwner(),
      disposeOwner: dispose,
    }));
    await mounted(app, host, failures, { entry: "Ready", source: EFFECT_WRITE }, owner);
    solid.flush();
    expect(host.innerHTML).toBe("<p>ready</p>");
    disposeOwner();
    expect(host.innerHTML).toBe("");
    await microtask();
    expect(failures).toEqual([]);
  });

  it("binds the page's browser globals: FormData from a submitted form, instanceof, an absent global's typeof", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures, {
      entry: "Signup",
      source: `import { createSignal } from "solid-js";
export function Signup() {
  const [sent, setSent] = createSignal("none");
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const data = new FormData(form);
    setSent(String(data.get("email")) + "|" + (form instanceof HTMLElement) + "|" + typeof AudioDecoder);
  };
  return <form onSubmit={submit}><input name="email" value="a@b.test" /><p>{sent()}</p></form>;
}
`,
    });
    const form = host.querySelector("form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    flush();
    expect(host.querySelector("p")!.textContent).toBe("a@b.test|true|undefined");
    expect(failures).toEqual([]);
  });

  it("a JSX-host refusal raised outside any entry stops the instance before an authored fallback can run", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures, { entry: "BadRef", source: BAD_REF });
    expect(host.innerHTML).toBe("<div>box</div>");
    expect(app.refs).toHaveLength(1);
    // A native component applies the ref later, outside every program entry.
    let thrown: unknown;
    try {
      app.refs[0]!(document.createElement("b"));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED" });
    await microtask();
    await microtask();
    expect(failures.map((failure) => failure.diagnostic)).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
        reason: "aborted",
        repair: expect.objectContaining({
          params: expect.objectContaining({ causeCode: "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED" }),
        }),
      }),
    ]);
    expect(host.innerHTML).toBe("");
  });

  it("an authored error reaches the authored Errored with its identity; the instance keeps running", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures);
    app.setTick(7);
    await microtask();
    expect(app.recorded).toEqual([app.thrown]);
    expect(app.recorded[0]).toBe(app.thrown);
    expect(host.innerHTML).toBe('<p id="fallback">fallback</p>');
    expect(failures).toEqual([]);
  });

  it("an uncaught relaxed non-iterable spread stops the instance as uncaught-error naming KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures, { entry: "Spreads", source: SPREADS });
    expect(host.innerHTML).toBe("<p>0</p>");
    app.setTick(3);
    await microtask();
    await microtask();
    expect(failures).toHaveLength(1);
    expect(failures[0]!.diagnostic).toMatchObject({
      code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
      fault: "user",
      reason: "uncaught-error",
      repair: {
        id: "resubmit-program",
        params: { reason: "uncaught-error", causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED" },
      },
    });
    expect(failures[0]!.cause).toBeInstanceOf(TypeError);
    expect(host.innerHTML).toBe("");
  });

  it("an interpreter abort never renders in Errored: the mount reports it and disposes, the app keeps running", async () => {
    const app = installApp();
    const host = container();
    const failures: ClientInterpreterFailure[] = [];
    await mounted(app, host, failures);
    // A native root over the same application signal.
    const nativeHost = container();
    const disposeNative = solidWeb.render(
      () => solidWeb.memo(() => `native ${app.tick()}`) as never,
      nativeHost,
    );
    cleanups.push(disposeNative);
    expect(nativeHost.textContent).toBe("native 0");

    app.setTick(99);
    await microtask();
    await microtask();
    // The authored fallback never ran for the abort.
    expect(app.recorded).toEqual([]);
    expect(host.innerHTML).toBe("");
    expect(failures).toHaveLength(1);
    expect(failures[0]!.diagnostic).toMatchObject({
      code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
      fault: "user",
      reason: "aborted",
      repair: {
        id: "resubmit-program",
        params: {
          reason: "aborted",
          activationId: "0f8fad5b-d9cb-469f-a165-70867728950e",
          programRevisionId: `mpr1_b3:${"c".repeat(32)}`,
          causeCode: "KST_FUEL_EXHAUSTED",
        },
      },
    });
    expect((failures[0]!.cause as { code?: unknown }).code).toBe("KST_FUEL_EXHAUSTED");
    // The document's reactive system is not halted and the native root still updates.
    app.setTick(5);
    expect(nativeHost.textContent).toBe("native 5");
    expect(host.innerHTML).toBe("");
  });
});

/** Two positions of one installed component, compiled by the application. */
const LABELS = `import { Label } from "../../src/Label";
export function Labels() {
  return <p><Label /><Label /></p>;
}
`;

/** The same two positions through the library's `Dynamic`, as compiled code links it too. */
const DYNAMIC_LABELS = `import { Dynamic } from "@solidjs/web";
import { Label } from "../../src/Label";
export function Labels() {
  return <p><Dynamic component={Label} /><Dynamic component={Label} /></p>;
}
`;

describe("Program client mount: installed components under an application owner (#1015)", () => {
  const HOST = "src/Host.tsx#Host" as SlotId;
  const LABEL = "src/Label.tsx#Label" as SlotId;

  /**
   * The application renders `Host` at site `s1`; its body clones one stable
   * host (`<div id="app-host">`) at chain `["s1"]` and records its owner, as
   * the gate's `ProgramHost` does. `Label` is an installed component whose
   * body clones a template through the client's stable-host wrapper.
   */
  function hostedApp(): {
    readonly app: App;
    readonly element: HTMLElement;
    readonly owner: unknown;
  } {
    const app = installApp();
    const hostTemplate = backend.template(`<div id="app-host"></div>`);
    const labelTemplate = backend.template(`<b class="label">l</b>`);
    let owner: unknown;
    app.store._$define(HOST, () => {
      owner = solid.getOwner();
      return hostTemplate();
    });
    app.store._$define(LABEL, () => labelTemplate());
    const Host = app.store._$at(
      app.store._$ref(HOST),
      { id: "s1", nfId: "nf-s1", decl: HOST, span: [1, 0, 1, 0] },
      "site",
    );
    const root = container();
    cleanups.push(solidWeb.render(() => solid.createComponent(Host as never, {}) as never, root));
    flush();
    const element = root.querySelector("#app-host") as HTMLElement;
    expect(stableHostAt(["s1"], 0)).toBe(element);
    return { app, element, owner };
  }

  async function mountLabels(
    app: App,
    element: HTMLElement,
    owner: unknown,
    image: ProgramClientImagePort,
    failures: ClientInterpreterFailure[],
    source: string | Uint8Array = LABELS,
  ) {
    return mountProgramClient(typeof source === "string" ? await envelope(source) : source, {
      image,
      container: element,
      owner,
      entryId: entry("Labels"),
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
  }

  // Formerly #1015's isolated host link: an installed component the program renders is not placed
  // by `_$at`, so it starts a native root of its own whose hosts key under their own root key, never
  // under the application owner's chain (bare-mount roots, 7cef61b36).
  it("each installed component position starts a native root of its own; the owner's host is neither claimed nor adopted", async () => {
    const { app, element, owner } = hostedApp();
    const failures: ClientInterpreterFailure[] = [];
    const result = await mountLabels(app, element, owner, imagePort(app.store), failures);
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    flush();
    expect(element.innerHTML).toBe(
      '<p><!--$--><b class="label">l</b><!--/--><!--$--><b class="label">l</b><!--/--></p>',
    );
    // The application's own host keeps its identity and its record.
    expect(stableHostAt(["s1"], 0)).toBe(element);
    expect(element.isConnected).toBe(true);
    result.mount.dispose();
    await microtask();
    expect(element.innerHTML).toBe("");
    expect(stableHostAt(["s1"], 0)).toBe(element);
    expect(isManagedHost(element)).toBe(true);
    expect(failures).toEqual([]);
  });

  it("each Dynamic position of an installed component starts a root of its own too", async () => {
    const { app, element, owner } = hostedApp();
    const failures: ClientInterpreterFailure[] = [];
    const result = await mountLabels(
      app,
      element,
      owner,
      imagePort(app.store),
      failures,
      DYNAMIC_LABELS,
    );
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    flush();
    expect(element.querySelectorAll("b.label")).toHaveLength(2);
    expect(stableHostAt(["s1"], 0)).toBe(element);
    result.mount.dispose();
    expect(element.innerHTML).toBe("");
    expect(stableHostAt(["s1"], 0)).toBe(element);
    expect(failures).toEqual([]);
  });

  it("the same envelope mounted twice under one owner keeps its nodes apart; disposing one leaves the other", async () => {
    const { app, element, owner } = hostedApp();
    const failures: ClientInterpreterFailure[] = [];
    const bytes = await envelope(LABELS);
    const first = container();
    const second = container();
    const a = await mountLabels(app, first, owner, imagePort(app.store), failures, bytes);
    const b = await mountLabels(app, second, owner, imagePort(app.store), failures, bytes);
    if (!a.ok || !b.ok)
      throw new Error(
        `mount refused: ${JSON.stringify(a.ok ? (b as { diagnostics: unknown }).diagnostics : a.diagnostics)}`,
      );
    // One envelope, one activation id: identities must not depend on it alone.
    expect(a.mount.activationId).toBe(b.mount.activationId);
    flush();
    const labelsOf = (host: HTMLElement) => [...host.querySelectorAll("b.label")];
    const [a1, a2] = labelsOf(first);
    const [b1, b2] = labelsOf(second);
    expect(new Set([a1, a2, b1, b2]).size).toBe(4);
    a.mount.dispose();
    flush();
    expect(first.innerHTML).toBe("");
    // The sibling mount kept its own nodes.
    expect(labelsOf(second)).toEqual([b1, b2]);
    expect(b1!.isConnected && b2!.isConnected).toBe(true);
    b.mount.dispose();
    expect(stableHostAt(["s1"], 0)).toBe(element);
    expect(failures).toEqual([]);
  });
});
