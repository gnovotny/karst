// @vitest-environment jsdom
/**
 * A live program client mount updates in
 * place to another revision of its program, through the production mount,
 * adapter and interpreter over the page's installed Solid runtime.
 *
 * - Unchanged components keep their instances: DOM nodes, signal values and
 *   handlers stay; they do not re-run.
 * - A changed component re-runs in place under its parent; signals at uniquely corresponding unchanged
 *   source occurrences keep their values (the same pair), and a
 *   renamed one starts fresh and is reported.
 * - A changed helper is picked up by an unchanged caller on its next call.
 * - A failed re-run reverts every changed declaration, re-runs the affected
 *   instances with the running revision's bodies, and reports KST_PROGRAM_CLIENT_UPDATE_FAILED; the
 *   instance keeps running the previous revision.
 * - Retained callbacks: a closure a superseded component run created (handed
 *   out, or kept in carried state) refuses KST_INTERPRETER_EVALUATION_INVALID `superseded-run` once the
 *   update commits; a failed attempt's run closures refuse once it reverts. A
 *   module-level function or component held by the host runs its current
 *   declaration.
 * - An unchanged component or `const` that reads a changed value binding
 *   re-runs or re-evaluates; a component instance a parent creates after its
 *   body returned (a conditional branch) matches its predecessor too.
 * - Runtime tracking changes none of it: origin lookups, proof pairs, update
 *   results (identical siblings resolve by occurrence position either way), DOM and fuel charges
 *   are the same on and off.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import type {
  ProgramClientImagePort,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  mountProgramClient,
  type ProgramClientMount,
} from "@karst/client-runtime/program-client-mount";
import {
  createPageObservation,
  type PageObservationRuntime,
} from "@karst/client-runtime/page-observation";
import { FuelMeter } from "@karst/nf-interpreter/evaluator";
import type { NormNode } from "@karst/nf-core";
import { asReleaseImageId } from "@karst/atlas";
import {
  fillTemplate,
  normalizeProjectModulesSync,
  placeFilledTemplate,
  prepareTemplate,
  type ProjectSource,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";

import { moduleScopeBindingName, moduleScopeSlot } from "../../src/image-shared/module-scope-slot";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import { template } from "../../src/image/web-backend";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import { installedEcosystem } from "./fixtures/installed-ecosystem";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_ECOSYSTEM_ID,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/** State-transfer inputs, recorded only while `armed` (the tracking parity case). */
const probe = vi.hoisted(() => ({
  armed: false,
  origins: [] as string[],
  proofs: [] as unknown[],
}));
vi.mock("@karst/atlas", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/atlas")>();
  return {
    ...actual,
    interpreterSourceOriginForCallV1: (
      ...args: Parameters<typeof actual.interpreterSourceOriginForCallV1>
    ) => {
      const result = actual.interpreterSourceOriginForCallV1(...args);
      if (probe.armed)
        probe.origins.push(
          `${args[1]}:${args[2]}:${String(args[4])} -> ${result?.originId ?? "null"}`,
        );
      return result;
    },
    verifyInterpreterStateCorrespondenceV1: (
      ...args: Parameters<typeof actual.verifyInterpreterStateCorrespondenceV1>
    ) => {
      const proof = actual.verifyInterpreterStateCorrespondenceV1(...args);
      if (probe.armed) probe.proofs.push(proof.pairs);
      return proof;
    },
  };
});

const IMAGE = asReleaseImageId(`b3:${"5".repeat(32)}`);
const MAIN = "karst-programs/demo/Main.tsx";
const R = `mpr1_b3:${"c".repeat(32)}` as const;
const T = `mpr1_b3:${"d".repeat(32)}` as const;
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/state.ts": `import { createSignal } from "solid-js";
export const [tick, setTick] = createSignal(0);
export function explode(): number { throw new Error("app"); }
export function record(value: unknown): void {}
`,
  // Two modules exporting the same names.
  "src/a.ts": `export function title(): string { return "a"; }
export const KIND = "kind a";
`,
  "src/b.ts": `export function title(): string { return "b"; }
export const KIND = "kind b";
`,
});

interface App {
  readonly store: ClientExecutionContext;
  /** The application signal `src/state.ts` exports as `tick`. */
  readonly tick: () => unknown;
  readonly recorded: unknown[];
  readonly thrown: Error;
}

const stores: ClientExecutionContext[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const store of stores.splice(0)) store.dispose();
  flush();
  document.body.replaceChildren();
});

function installApp(): App {
  const store = installClientExecution();
  stores.push(store);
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
  for (const name of ["a", "b"]) {
    const path = `src/${name}.ts`;
    const scope = {
      [moduleScopeBindingName(path, "title")]: () => name,
      [moduleScopeBindingName(path, "KIND")]: `kind ${name}`,
    };
    store._$define(moduleScopeSlot(path), () => scope);
  }
  return { store, tick, recorded, thrown };
}

function imagePort(
  store: ClientExecutionContext,
  observation?: PageObservationRuntime,
): ProgramClientImagePort {
  const installed: ProgramClientInstalledImage = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
    runtimeTracking: observation !== undefined,
    ...(observation === undefined ? {} : { observation }),
  };
  return {
    current: () => installed,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
}

async function envelope(
  program: string,
  programRevisionId: string,
  activationId?: string,
  predecessorProgramRevisionId?: `mpr1_b3:${string}` | null,
): Promise<Uint8Array> {
  return (
    await programClientSuccessorFor({
      app: APP,
      programPath: MAIN,
      program,
      image: IMAGE,
      programRevisionId,
      ...(predecessorProgramRevisionId === undefined ? {} : { predecessorProgramRevisionId }),
      ...(activationId === undefined ? {} : { activationId }),
    })
  ).bytes;
}

async function mount(
  app: App,
  source: string,
  failures: ClientInterpreterFailure[],
  observation?: PageObservationRuntime,
): Promise<{ mount: ProgramClientMount; host: HTMLElement }> {
  const host = document.createElement("section");
  document.body.append(host);
  const result = await mountProgramClient(await envelope(source, R), {
    image: imagePort(app.store, observation),
    container: host,
    entryId: `client:${MAIN}#Main`,
    onFailure: (failure) => {
      failures.push(failure);
    },
  });
  if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
  cleanups.push(() => result.mount.dispose());
  return { mount: result.mount, host };
}

const click = (host: HTMLElement, id: string): void => {
  (host.querySelector(`#${id}`) as HTMLButtonElement).click();
  flush();
};
const text = (host: HTMLElement, id: string): string | null | undefined =>
  host.querySelector(`#${id}`)?.textContent;

/** The running revision: `Counter`, `Other` and `Main` stay unchanged by every target below. */
const RUNNING = `import { createSignal } from "solid-js";
import { record } from "../../src/state";

function label(n: number): string { return "count " + n; }

function note(): void { record("note R"); }

export function Counter() {
  const [count, setCount] = createSignal(0, { equals: false });
  return (
    <span>
      <button id="counter" onClick={() => setCount(count() + 1)}>{label(count())}</button>
      <button id="note" onClick={note}>note</button>
    </span>
  );
}

export function Panel() {
  const [clicks, setClicks] = createSignal(0);
  const [name, setName] = createSignal("n");
  record(clicks);
  record(() => setClicks(clicks() + 10));
  return (
    <div>
      <p id="panel">{"panel " + clicks() + " " + name()}</p>
      <button id="bump" onClick={() => setClicks(clicks() + 1)}>bump</button>
      <button id="rename" onClick={() => setName(name() + "!")}>rename</button>
    </div>
  );
}

export function Other() {
  return <p id="other">other R</p>;
}

export function Main() {
  return <main><Counter /><Panel /><Other /></main>;
}
`;

/** `Panel` changed: `clicks` kept at index 0, index 1 renamed to `title`. `label` and `note` changed. */
const PANEL_CHANGED = RUNNING.replace(
  `function label(n: number): string { return "count " + n; }`,
  `function label(n: number): string { return "total " + n; }`,
)
  .replace(`record("note R")`, `record("note T")`)
  .replace(
    `const [name, setName] = createSignal("n");`,
    `const [title, setTitle] = createSignal("t");`,
  )
  .replace(`{"panel " + clicks() + " " + name()}`, `{"PANEL " + clicks() + " " + title()}`)
  .replace(`onClick={() => setName(name() + "!")}`, `onClick={() => setTitle(title() + "?")}`);

/** Record work counter calls (`@karst/crypto/work`) made while `run` settles. */
async function countingAsync<T>(
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly calls: (name: string) => number }> {
  const calls = new Map<string, number>();
  const host = globalThis as { __karstWorkSinkV1?: unknown };
  const before = host.__karstWorkSinkV1;
  host.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => calls.set(name, (calls.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: await run(), calls: (name) => calls.get(name) ?? 0 };
  } finally {
    host.__karstWorkSinkV1 = before;
  }
}

describe("Program client mount: in-place update", () => {
  it("qualifies and binds origins only for the unit an update changes; an unchanged unit is reused", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "counter");
    expect(text(host, "counter")).toBe("count 1");
    // Another revision with the same module: the message carries no unit, the mount lends its own.
    const same = await programClientSuccessorFor({
      app: APP,
      programPath: MAIN,
      program: RUNNING,
      image: IMAGE,
      programRevisionId: T,
      units: "missing",
    });
    expect(same.message.units).toEqual([]);
    const kept = await countingAsync(() => running.update(same.bytes));
    expect(kept.value.ok).toBe(true);
    expect(kept.calls("nf.qualify-unit-host.checked")).toBe(0);
    expect(kept.calls("nf.qualify-unit-host.reused")).toBe(1);
    expect(kept.calls("client-runtime.interpreted-origins.bound")).toBe(0);
    expect(kept.calls("client-runtime.interpreted-origins.reused")).toBe(1);
    expect(kept.calls("client-runtime.interpreted-prepare.registry-reused")).toBe(1);
    expect(text(host, "counter")).toBe("count 1");
    // An edit of the module: it is qualified and walked for origins again.
    const U = `mpr1_b3:${"e".repeat(32)}` as const;
    const edited = await programClientSuccessorFor({
      app: APP,
      programPath: MAIN,
      program: PANEL_CHANGED,
      image: IMAGE,
      programRevisionId: U,
      predecessorProgramRevisionId: T,
      units: "missing",
    });
    const changed = await countingAsync(() => running.update(edited.bytes));
    expect(changed.value.ok).toBe(true);
    expect(changed.calls("nf.qualify-unit-host.checked")).toBe(1);
    expect(changed.calls("nf.qualify-unit-host.reused")).toBe(0);
    expect(changed.calls("client-runtime.interpreted-origins.bound")).toBe(1);
    expect(text(host, "counter")).toBe("total 1");
    expect(failures).toEqual([]);
  });

  it("re-runs changed components and those calling a changed helper; others keep DOM and state; matched signals keep values; a renamed one is reported", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    expect(running.programRevisionId).toBe(R);
    click(host, "counter");
    click(host, "bump");
    click(host, "bump");
    click(host, "rename");
    expect(text(host, "counter")).toBe("count 1");
    expect(text(host, "panel")).toBe("panel 2 n!");
    const counter = host.querySelector("#counter");
    const other = host.querySelector("#other");
    const oldPanel = host.querySelector("#panel");
    const heldClicks = app.recorded[0];
    const heldCallback = app.recorded[1] as () => void;

    const result = await running.update(await envelope(PANEL_CHANGED, T));
    expect(result).toEqual({
      ok: true,
      revisionId: T,
      changed: [
        { modulePath: MAIN, localName: "label" },
        { modulePath: MAIN, localName: "note" },
        { modulePath: MAIN, localName: "Panel" },
      ],
      removed: [],
      // `Counter` rendered with `label`'s old body: it re-runs, keeping `count`.
      affected: [{ modulePath: MAIN, localName: "Counter" }],
      resets: [
        {
          code: "KST_CLIENT_STATE_RESET",
          declaration: `${MAIN}#Panel`,
          index: 1,
          repair: {
            id: "inspect-state-reset",
            params: { declaration: `${MAIN}#Panel`, primitive: "createSignal", index: 1 },
          },
          binding: "title,setTitle",
          primitive: "createSignal",
          derived: false,
        },
      ],
    });
    expect(running.programRevisionId).toBe(T);
    expect(running.lastUpdate).toBe(result);

    // An unrelated component did not re-run: same node.
    expect(host.querySelector("#other")).toBe(other);
    // The caller of the changed helper re-ran with its body, as a fresh start of the target would render.
    expect(host.querySelector("#counter")).not.toBe(counter);
    expect(text(host, "counter")).toBe("total 1");
    // The changed component re-ran in place: new DOM, `clicks` carried (the same pair), `title` fresh.
    expect(host.querySelector("#panel")).not.toBe(oldPanel);
    expect(text(host, "panel")).toBe("PANEL 2 t");
    expect(app.recorded[2]).toBe(heldClicks);
    expect(host.querySelector("main")!.children).toHaveLength(3);

    // Its carried signal and live handler keep working.
    click(host, "counter");
    expect(text(host, "counter")).toBe("total 2");
    // The unchanged component's handler is the module function itself: held by the DOM, it runs the current body.
    click(host, "note");
    expect(app.recorded.at(-1)).toBe("note T");
    // The re-run's handlers are live.
    click(host, "bump");
    click(host, "rename");
    expect(text(host, "panel")).toBe("PANEL 3 t?");
    // A callback the running revision's Panel run handed out belongs to a superseded run: it refuses.
    expect(() => heldCallback()).toThrow(
      expect.objectContaining({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("superseded-run"),
      }),
    );
    expect(text(host, "panel")).toBe("PANEL 3 t?");
    // The refusal went to its caller; the instance keeps running.
    click(host, "bump");
    expect(text(host, "panel")).toBe("PANEL 4 t?");
    await Promise.resolve();
    expect(failures).toEqual([]);
  });

  it("resets changed state on a saved jump that does not name the running predecessor", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "counter");
    click(host, "bump");
    const other = host.querySelector("#other");
    // Another saved revision supplies its actual direct predecessor for the first update.
    const STREAMED = `mpr1_b3:${"e".repeat(32)}`;
    const candidate = RUNNING.replace(
      `{"panel " + clicks() + " " + name()}`,
      `{"streaming " + clicks() + " " + name()}`,
    );
    const streamed = await running.update(await envelope(candidate, STREAMED));
    expect(streamed).toMatchObject({
      ok: true,
      revisionId: STREAMED,
      changed: [{ modulePath: MAIN, localName: "Panel" }],
      resets: [],
    });
    expect(text(host, "panel")).toBe("streaming 1 n");
    click(host, "bump");
    expect(text(host, "panel")).toBe("streaming 2 n");
    // A backwards saved jump is not a direct successor and grants no state carry.
    const reverted = await running.update(await envelope(RUNNING, R));
    expect(reverted).toMatchObject({
      ok: true,
      revisionId: R,
      changed: [
        { modulePath: MAIN, localName: "Counter" },
        { modulePath: MAIN, localName: "Panel" },
        { modulePath: MAIN, localName: "Main" },
      ],
      resets: [
        expect.objectContaining({ binding: "count,setCount" }),
        expect.objectContaining({ binding: "clicks,setClicks" }),
        expect.objectContaining({ binding: "name,setName" }),
      ],
    });
    expect(running.programRevisionId).toBe(R);
    expect(text(host, "panel")).toBe("panel 0 n");
    expect(text(host, "counter")).toBe("count 0");
    expect(host.querySelector("#other")).not.toBe(other);
    await Promise.resolve();
    expect(failures).toEqual([]);
  });

  it("aborts a provisional candidate to the captured saved state, then authenticates saved redelivery without resetting", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "counter");
    click(host, "bump");
    click(host, "rename");
    const counter = host.querySelector("#counter");
    const other = host.querySelector("#other");
    const heldSaved = app.recorded[1] as () => void;
    expect((await running.preview(await envelope(PANEL_CHANGED, T))).ok).toBe(true);
    expect(running.programRevisionId).toBe(T);
    expect(text(host, "panel")).toBe("PANEL 1 t");
    const candidateCallback = app.recorded[3] as () => void;
    click(host, "rename");
    expect(text(host, "panel")).toBe("PANEL 1 t?");
    expect(await running.revertPreview()).toMatchObject({ ok: true, revisionId: R });
    expect(running.programRevisionId).toBe(R);
    expect(text(host, "panel")).toBe("panel 1 n!");
    expect(text(host, "counter")).toBe("count 1");
    expect(host.querySelector("#other")).toBe(other);
    expect(host.querySelector("#counter")).not.toBe(counter); // changed helper reran Counter
    expect(() => candidateCallback()).toThrow(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
    heldSaved();
    flush();
    expect(text(host, "panel")).toBe("panel 11 n!");
    const restored = host.querySelector("#panel");
    expect(await running.update(await envelope(RUNNING, R))).toMatchObject({
      ok: true,
      revisionId: R,
      changed: [],
      resets: [],
    });
    expect(host.querySelector("#panel")).toBe(restored);
    expect(text(host, "panel")).toBe("panel 11 n!");
    expect(failures).toEqual([]);
  });

  it("replaces provisional candidates against the captured saved basis and aborts them before a real saved successor", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "bump");
    click(host, "rename");
    expect((await running.preview(await envelope(PANEL_CHANGED, T))).ok).toBe(true);
    const NEXT = `mpr1_b3:${"e".repeat(32)}`;
    const candidate = RUNNING.replace(
      `{"panel " + clicks() + " " + name()}`,
      `{"preview " + clicks() + " " + name()}`,
    );
    expect(await running.preview(await envelope(candidate, NEXT, undefined, R))).toMatchObject({
      ok: true,
      revisionId: NEXT,
      resets: [],
    });
    expect(text(host, "panel")).toBe("preview 1 n!");
    expect(
      await running.update(await envelope(RUNNING.replace("other R", "other saved"), T)),
    ).toMatchObject({ ok: true, revisionId: T, resets: [] });
    expect(text(host, "panel")).toBe("panel 1 n!");
    expect(text(host, "other")).toBe("other saved");
    expect(await running.revertPreview()).toMatchObject({ ok: true, revisionId: T });
    expect(text(host, "other")).toBe("other saved");
    expect(failures).toEqual([]);
  });

  it("advances proved origins on unchanged actual instances across successive saved updates and preview abort", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "counter");
    click(host, "bump");
    click(host, "rename");
    const root = host.querySelector("main");
    const counter = host.querySelector("#counter");
    const other = host.querySelector("#other");
    const saved = RUNNING.replace(
      `{"panel " + clicks() + " " + name()}`,
      `{"saved " + clicks() + " " + name()}`,
    );
    expect(await running.update(await envelope(saved, T))).toMatchObject({ ok: true, resets: [] });
    const NEXT = `mpr1_b3:${"e".repeat(32)}`;
    const candidate = saved.replace(`{"saved "`, `{"preview "`);
    expect(await running.preview(await envelope(candidate, NEXT, undefined, T))).toMatchObject({
      ok: true,
      resets: [],
    });
    expect(host.querySelector("main")).toBe(root);
    expect(host.querySelector("#counter")).toBe(counter);
    expect(host.querySelector("#other")).toBe(other);
    expect(text(host, "panel")).toBe("preview 1 n!");
    expect(text(host, "counter")).toBe("count 1");
    expect(await running.revertPreview()).toMatchObject({ ok: true, revisionId: T });
    expect(host.querySelector("main")).toBe(root);
    expect(host.querySelector("#counter")).toBe(counter);
    expect(text(host, "panel")).toBe("saved 1 n!");
    expect(await running.update(await envelope(candidate, NEXT, undefined, T))).toMatchObject({
      ok: true,
      resets: [],
    });
    expect(host.querySelector("main")).toBe(root);
    expect(host.querySelector("#counter")).toBe(counter);
    click(host, "counter");
    click(host, "bump");
    expect(text(host, "counter")).toBe("count 2");
    expect(text(host, "panel")).toBe("preview 2 n!");
    expect(failures).toEqual([]);
  });

  it("fences canceled qualification and refuses a candidate that does not name the captured saved predecessor", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "bump");
    const panel = host.querySelector("#panel");
    const candidate = await envelope(PANEL_CHANGED, T);
    const pending = running.preview(candidate);
    await Promise.resolve(); // Qualification has started but has not published the target.
    const cancel = running.revertPreview();
    expect(await pending).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        { code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED", reason: "update-in-progress" },
      ],
    });
    expect(await cancel).toMatchObject({ ok: true, revisionId: R });
    expect(host.querySelector("#panel")).toBe(panel);
    expect(await running.preview(await envelope(PANEL_CHANGED, T, undefined, T))).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        { code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED", reason: "preview-basis-mismatch" },
      ],
    });
    expect(host.querySelector("#panel")).toBe(panel);
    expect(text(host, "panel")).toBe("panel 1 n");
    expect(failures).toEqual([]);
  });

  it("a failing changed component reverts every changed declaration; the instance reports the previous revision and keeps running", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "bump");
    click(host, "counter");
    const counter = host.querySelector("#counter");
    const heldClicks = app.recorded[0];

    // `Other` re-runs successfully under the target (it records that it ran, and a callback); `Panel` throws.
    const target = RUNNING.replace(
      `  return <p id="other">other R</p>;`,
      `  record("other T ran");\n  record(() => record("other T cb"));\n  return <p id="other">other T</p>;`,
    ).replace(
      `record(clicks);\n`,
      `record(clicks);\n  if (clicks() >= 0) throw new Error("panel T");\n`,
    );
    const result = await running.update(await envelope(target, T));
    expect(app.recorded).toContain("other T ran");
    const attemptCallback = app.recorded[app.recorded.indexOf("other T ran") + 1] as () => void;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.revisionId).toBe(R);
    expect(result.diagnostics).toEqual([
      {
        code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
        fault: "user",
        reason: "component-failed",
        repair: {
          id: "resubmit-program",
          params: {
            reason: "component-failed",
            activationId: running.activationId,
            programRevisionId: R,
            targetRevisionId: T,
            declaration: `${MAIN}#Panel`,
            causeCode: null,
          },
        },
      },
    ]);
    expect((result.cause as Error).message).toBe("panel T");
    expect(running.programRevisionId).toBe(R);
    expect(running.lastUpdate).toBe(result);

    // Both changed components run the previous revision again; matched state kept; unchanged untouched.
    expect(text(host, "other")).toBe("other R");
    expect(text(host, "panel")).toBe("panel 1 n");
    expect(app.recorded[app.recorded.length - 2]).toBe(heldClicks);
    expect(host.querySelector("#counter")).toBe(counter);
    expect(text(host, "counter")).toBe("count 1");
    // The failed attempt's run is retired with it.
    expect(() => attemptCallback()).toThrow(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
    // The failed attempt did not stop the instance.
    click(host, "bump");
    expect(text(host, "panel")).toBe("panel 2 n");
    expect(failures).toEqual([]);

    // A later valid update still applies.
    const next = await running.update(await envelope(RUNNING.replace(`other R`, `other T2`), T));
    expect(next.ok).toBe(true);
    expect(text(host, "other")).toBe("other T2");
    expect(text(host, "panel")).toBe("panel 2 n");
  });

  it("a re-run whose reactive read throws into the host boundary reverts and renders the view again with carried state", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "counter");
    click(host, "bump");
    click(host, "bump");
    // The body returns; the dynamic child throws when its effect first reads it.
    const result = await running.update(
      await envelope(
        RUNNING.replace(
          `{"panel " + clicks() + " " + name()}`,
          `{"panel " + JSON.parse("{" + clicks())}`,
        ),
        T,
      ),
    );
    expect(result).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
          reason: "component-failed",
          // A built-in's own throw names the interpreter's code, as an interpreter-raised error does.
          repair: { params: { declaration: null, causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED" } },
        },
      ],
    });
    expect(result.ok ? undefined : result.cause).toBeInstanceOf(SyntaxError);
    expect(text(host, "panel")).toBe("panel 2 n");
    expect(text(host, "counter")).toBe("count 1");
    click(host, "counter");
    expect(text(host, "counter")).toBe("count 2");
    expect(failures).toEqual([]);
  });

  it("a changed entry re-runs under the mount; the unchanged children it creates again carry state only at corresponding source occurrences", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "counter");
    click(host, "counter");
    click(host, "bump");
    const counter = host.querySelector("#counter");
    const result = await running.update(
      await envelope(
        RUNNING.replace(
          `return <main><Counter /><Panel /><Other /></main>;`,
          `return <main><h1 id="title">T</h1><Counter /><Panel /><Other /></main>;`,
        ),
        T,
      ),
    );
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      resets: [],
    });
    expect(text(host, "title")).toBe("T");
    // The children are new instances (new DOM) matched to their predecessors: state carried.
    expect(host.querySelector("#counter")).not.toBe(counter);
    expect(text(host, "counter")).toBe("count 2");
    expect(text(host, "panel")).toBe("panel 1 n");
    click(host, "counter");
    expect(text(host, "counter")).toBe("count 3");
    expect(failures).toEqual([]);
  });

  it("adding a component whose signal call equals an unchanged component's keeps the unchanged component's state (#1033)", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    click(host, "bump");
    click(host, "bump");
    // `Panel2`'s `createSignal(0)` is the same interned call node as `Panel`'s `clicks` call.
    const added = RUNNING.replace(
      `export function Other() {`,
      `export function Panel2() {
  const [hits, setHits] = createSignal(0);
  return <button id="panel2" onClick={() => setHits(hits() + 1)}>{"panel2 " + hits()}</button>;
}

export function Other() {`,
    ).replace(`<Panel /><Other />`, `<Panel /><Panel2 /><Other />`);
    const result = await running.update(await envelope(added, T));
    expect(result).toMatchObject({
      ok: true,
      changed: [
        { modulePath: MAIN, localName: "Panel2" },
        { modulePath: MAIN, localName: "Main" },
      ],
      resets: [],
    });
    expect(text(host, "panel")).toBe("panel 2 n");
    expect(text(host, "panel2")).toBe("panel2 0");
    click(host, "panel2");
    // A later successor still proves both sites: each keeps its own state.
    const next = await running.update(
      await envelope(
        added.replace(`<main>`, `<main title="next">`),
        `mpr1_b3:${"e".repeat(32)}`,
        undefined,
        T,
      ),
    );
    expect(next).toMatchObject({ ok: true, resets: [] });
    expect(text(host, "panel")).toBe("panel 2 n");
    expect(text(host, "panel2")).toBe("panel2 1");
    expect(failures).toEqual([]);
  });

  it("preserves filled declared children's equal signal calls through child text and parent layout edits, and keeps the child whose prop changed", async () => {
    const normalize = (sources: ProjectSource) =>
      normalizeProjectModulesSync(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map<string, ReadonlySet<string>>(),
      });
    const header = `import { createSignal } from "solid-js";
import { hole } from "karst/templates";
import { record } from "../src/state";
`;
    const project = normalize([
      ...Object.entries(APP).map(([path, source]) => ({ path, source })),
      {
        path: "templates/Parent.tsx",
        source: `${header}
export function Parent() {
  const [parent, setParent] = createSignal(0);
  const parentValue: () => number = parent;
  const alternateValue: () => number = () => -1;
  record({ id: "parent", state: parent });
  return <main class="before"><button id="parent" onClick={() => setParent(parent() + 1)}>{"parent " + parent()}</button>{hole<JSX.Element>("left")}{hole<JSX.Element>("right")}</main>;
}
`,
      },
      {
        path: "templates/Counter.tsx",
        source: `${header}
export function Counter() {
  const [count, setCount] = createSignal(0);
  const id: string = hole<string>("id");
  const label: string = hole<string>("label");
  record({ id, state: count });
  return <button id={id} onClick={() => setCount(count() + 1)}>{label + count() + "/" + hole<() => number>("parent", { kind: "scope-binding" })()}</button>;
}
`,
      },
    ]);
    const table = (name: string) => {
      const prepared = prepareTemplate(
        project.files.find((file) => file.path === `templates/${name}.tsx`)!,
        name,
      );
      if (!prepared.ok)
        throw new Error(`template preparation refused: ${JSON.stringify(prepared)}`);
      return prepared.table;
    };
    const counter = table("Counter");
    const filled = fillTemplate(
      table("Parent"),
      {
        left: {
          kind: "child-template",
          key: "c:left",
          table: counter,
          fills: {
            id: { kind: "literal", value: "left" },
            label: { kind: "literal", value: "left " },
            parent: { kind: "scope-binding", name: "parentValue" },
          },
        },
        right: {
          kind: "child-template",
          key: "c:right",
          table: counter,
          fills: {
            id: { kind: "literal", value: "right" },
            label: { kind: "literal", value: "right " },
            parent: { kind: "scope-binding", name: "parentValue" },
          },
        },
      },
      {
        program: null,
        instanceKey: "state",
        name: "Main",
        modules: project.files,
        profile: "relaxed",
      },
    );
    if (filled.kind !== "filled")
      throw new Error(`template fill refused: ${JSON.stringify(filled)}`);
    expect(filled.declarations.map(({ slot, name }) => ({ slot, name }))).toEqual([
      { slot: "left", name: "MainLeft" },
      { slot: "right", name: "MainRight" },
    ]);
    const placed = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: project.files,
      operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "named" }),
    });
    if (placed.kind !== "applied")
      throw new Error(`template placement refused: ${JSON.stringify(placed)}`);
    const source = placed.changed.find((file) => file.path === MAIN)!.text;
    expect(source.match(/createSignal\(0\)/gu)).toHaveLength(3);

    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: live, host } = await mount(app, source, failures);
    const signals = () =>
      new Map(
        (app.recorded as { id: string; state: () => number }[]).map(({ id, state }) => [id, state]),
      );
    const initial = signals();
    expect(new Set(initial.values()).size).toBe(3);
    click(host, "parent");
    click(host, "left");
    click(host, "left");
    click(host, "right");
    click(host, "right");
    click(host, "right");
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "left")).toBe("left 2/1");
    expect(text(host, "right")).toBe("right 3/1");
    const parentNode = host.querySelector("#parent");
    const rightNode = host.querySelector("#right");

    const edited = source.replace('"left "', '"LEFT "');
    expect(edited).not.toBe(source);
    expect(await live.update(await envelope(edited, T))).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "MainLeft" }],
      affected: [],
      resets: [],
    });
    expect(host.querySelector("#parent")).toBe(parentNode);
    expect(host.querySelector("#right")).toBe(rightNode);
    expect(signals()).toEqual(initial);
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "left")).toBe("LEFT 2/1");
    expect(text(host, "right")).toBe("right 3/1");

    const layoutRevision = `mpr1_b3:${"e".repeat(32)}` as const;
    const layout = edited.replace('class="before"', 'class="after"');
    expect(layout).not.toBe(edited);
    expect(await live.update(await envelope(layout, layoutRevision, undefined, T))).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      resets: [],
    });
    expect(host.querySelector("main")?.className).toBe("after");
    // The parent re-runs; corresponding child instances retain the exact signal pairs.
    expect(signals()).toEqual(initial);
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "left")).toBe("LEFT 2/1");
    expect(text(host, "right")).toBe("right 3/1");

    const propRevision = `mpr1_b3:${"f".repeat(32)}` as const;
    // The fill drops the unread `alternateValue` binding (its initializer has no effect), so the
    // edit writes its accessor in place.
    expect(layout).not.toContain("alternateValue");
    const prop = layout.replace(
      "<MainLeft parentValue={parentValue}",
      "<MainLeft parentValue={() => -1}",
    );
    expect(prop).not.toBe(layout);
    const result = await live.update(await envelope(prop, propRevision, undefined, layoutRevision));
    // The edited use keeps its site: the child keeps its signal and reads the new prop.
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      resets: [],
    });
    expect(signals()).toEqual(initial);
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "left")).toBe("LEFT 2/-1");
    expect(text(host, "right")).toBe("right 3/1");
    click(host, "parent");
    click(host, "left");
    click(host, "right");
    expect(text(host, "parent")).toBe("parent 2");
    expect(text(host, "left")).toBe("LEFT 3/-1");
    expect(text(host, "right")).toBe("right 4/2");
    expect(failures).toEqual([]);
  });

  it("keeps each declared list item's signal pair with its named element after source reorder and removal, preserving parent state", async () => {
    const normalize = (sources: ProjectSource) =>
      normalizeProjectModulesSync(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map<string, ReadonlySet<string>>(),
      });
    const header = `import { createSignal } from "solid-js";
import { hole } from "karst/templates";
import { record } from "../src/state";
`;
    const project = normalize([
      ...Object.entries(APP).map(([path, source]) => ({ path, source })),
      {
        path: "templates/Parent.tsx",
        source: `${header}
export function Parent() {
  const [parent, setParent] = createSignal(0);
  const parentValue: () => number = parent;
  record({ id: "parent", state: [parent, setParent] });
  return <main><button id="parent" onClick={() => setParent(parent() + 1)}>{"parent " + parent()}</button>{hole<JSX.Element[]>("counter")}</main>;
}
`,
      },
      {
        path: "templates/Counter.tsx",
        source: `${header}
export function Counter() {
  const [count, setCount] = createSignal(0);
  const id: string = hole<string>("id");
  record({ id, state: [count, setCount] });
  return <button id={id} onClick={() => setCount(count() + 1)}>{id + " " + count() + "/" + hole<() => number>("parent", { kind: "scope-binding" })()}</button>;
}
`,
      },
    ]);
    const table = (name: string) => {
      const prepared = prepareTemplate(
        project.files.find((file) => file.path === `templates/${name}.tsx`)!,
        name,
      );
      if (!prepared.ok)
        throw new Error(`template preparation refused: ${JSON.stringify(prepared)}`);
      return prepared.table;
    };
    const counter = table("Counter");
    const filled = fillTemplate(
      table("Parent"),
      {
        counter: {
          kind: "child-list",
          items: [
            {
              key: "c:left",
              table: counter,
              fills: {
                id: { kind: "literal", value: "left" },
                parent: { kind: "scope-binding", name: "parentValue" },
              },
            },
            {
              key: "c:right",
              table: counter,
              fills: {
                id: { kind: "literal", value: "right" },
                parent: { kind: "scope-binding", name: "parentValue" },
              },
            },
          ],
        },
      },
      {
        program: null,
        instanceKey: "list",
        name: "Main",
        modules: project.files,
        profile: "relaxed",
      },
    );
    if (filled.kind !== "filled")
      throw new Error(`template fill refused: ${JSON.stringify(filled)}`);
    expect(filled.declarations.map(({ slot, name }) => ({ slot, name }))).toEqual([
      { slot: "counter[0]", name: "MainCounter" },
      { slot: "counter[1]", name: "MainCounter2" },
    ]);
    const placed = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: project.files,
      operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "named" }),
    });
    if (placed.kind !== "applied")
      throw new Error(`template placement refused: ${JSON.stringify(placed)}`);
    const source = placed.changed.find((file) => file.path === MAIN)!.text;
    expect(source.match(/createSignal\(0\)/gu)).toHaveLength(3);
    const firstElement = source.match(/<MainCounter\b[^>]*\/>/u)![0];
    const secondElement = source.match(/<MainCounter2\b[^>]*\/>/u)![0];

    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: live, host } = await mount(app, source, failures);
    const signals = () =>
      new Map(
        (app.recorded as { id: string; state: readonly [() => number, unknown] }[]).map(
          ({ id, state }) => [id, state],
        ),
      );
    const initial = signals();
    expect(new Set([...initial.values()].map(([read]) => read)).size).toBe(3);
    expect(new Set([...initial.values()].map(([, write]) => write)).size).toBe(3);
    const order = () => [...host.querySelectorAll("main > button")].map((button) => button.id);
    expect(order()).toEqual(["parent", "left", "right"]);
    click(host, "parent");
    click(host, "left");
    click(host, "left");
    click(host, "right");
    click(host, "right");
    click(host, "right");
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "left")).toBe("left 2/1");
    expect(text(host, "right")).toBe("right 3/1");

    // Move the existing elements verbatim; declarations and passed props retain their content.
    const reordered = source.replace(/<MainCounter2?\b[^>]*\/>/gu, (element) =>
      element === firstElement ? secondElement : firstElement,
    );
    expect(reordered).not.toBe(source);
    expect(await live.update(await envelope(reordered, T))).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      removed: [],
      resets: [],
    });
    expect(order()).toEqual(["parent", "right", "left"]);
    expect(signals()).toEqual(initial);
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "left")).toBe("left 2/1");
    expect(text(host, "right")).toBe("right 3/1");
    click(host, "left");
    click(host, "right");
    expect(text(host, "left")).toBe("left 3/1");
    expect(text(host, "right")).toBe("right 4/1");

    // Remove the original first item; the surviving keyed declaration keeps its own state.
    const removed = reordered.replace(firstElement, "");
    expect(removed).not.toBe(reordered);
    const removedRevision = `mpr1_b3:${"e".repeat(32)}` as const;
    const result = await live.update(await envelope(removed, removedRevision, undefined, T));
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      resets: [
        {
          declaration: `${MAIN}#MainCounter`,
          index: 0,
          primitive: "createSignal",
          derived: false,
        },
      ],
    });
    if (!result.ok) throw new Error(`item removal refused: ${JSON.stringify(result)}`);
    expect(result.resets).toHaveLength(1);
    expect(order()).toEqual(["parent", "right"]);
    expect(text(host, "left")).toBeUndefined();
    expect(signals().get("parent")).toEqual(initial.get("parent"));
    expect(signals().get("right")).toEqual(initial.get("right"));
    expect(text(host, "parent")).toBe("parent 1");
    expect(text(host, "right")).toBe("right 4/1");
    click(host, "parent");
    click(host, "right");
    expect(text(host, "parent")).toBe("parent 2");
    expect(text(host, "right")).toBe("right 5/2");
    expect(failures).toEqual([]);
  });

  it("attributes an equal call to the helper that lexically contains it, not to the component run that reached it", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = `import { createSignal } from "solid-js";
function useHits() { return createSignal(0); }
export function Main() {
  const [own, setOwn] = createSignal(0);
  const [hits, setHits] = useHits();
  return <main><button id="own" onClick={() => setOwn(own() + 1)}>{"own " + own()}</button><button id="hits" onClick={() => setHits(hits() + 1)}>{"hits " + hits()}</button></main>;
}`;
    const { mount: live, host } = await mount(app, source, failures);
    click(host, "own");
    click(host, "hits");
    click(host, "hits");
    const result = await live.update(
      await envelope(source.replace("<main>", `<main title="next">`), T),
    );
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      resets: [],
    });
    expect(text(host, "own")).toBe("own 1");
    expect(text(host, "hits")).toBe("hits 2");
    // A failed activation restores each state from its own source occurrence.
    const failed = await live.update(
      await envelope(
        source.replace("<main>", `<main title={JSON.parse("{")}>`),
        `mpr1_b3:${"e".repeat(32)}`,
        undefined,
        T,
      ),
    );
    expect(failed).toMatchObject({
      ok: false,
      revisionId: T,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED" }],
    });
    expect(text(host, "own")).toBe("own 1");
    expect(text(host, "hits")).toBe("hits 2");
    click(host, "hits");
    expect(text(host, "hits")).toBe("hits 3");
    expect(failures).toEqual([]);
  });

  it("keeps each of two identical signal calls in one component across an update to another component (#1035)", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = `import { createSignal } from "solid-js";
export function Twice() {
  const [x, setX] = createSignal(0);
  const [y, setY] = createSignal(0);
  return <p><button id="x" onClick={() => setX(x() + 1)}>{"x " + x()}</button><button id="y" onClick={() => setY(y() + 1)}>{"y " + y()}</button></p>;
}
function Other() { return <span id="other">before</span>; }
export function Main() { return <main><Twice /><Other /></main>; }`;
    const { mount: live, host } = await mount(app, source, failures);
    click(host, "x");
    click(host, "y");
    click(host, "y");
    const result = await live.update(await envelope(source.replace(">before<", ">after<"), T));
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Other" }],
      resets: [],
    });
    expect(text(host, "other")).toBe("after");
    expect(text(host, "x")).toBe("x 1");
    expect(text(host, "y")).toBe("y 2");
    // An edit inside `Twice` carries both states too, and a failed activation restores each from its own occurrence.
    const edited = source.replace(">before<", ">after<").replace("<p>", `<p title="next">`);
    expect(
      await live.update(await envelope(edited, `mpr1_b3:${"e".repeat(32)}`, undefined, T)),
    ).toMatchObject({ ok: true, resets: [] });
    expect(text(host, "x")).toBe("x 1");
    expect(text(host, "y")).toBe("y 2");
    const failed = await live.update(
      await envelope(
        edited.replace(`title="next"`, `title={JSON.parse("{")}`),
        `mpr1_b3:${"f".repeat(32)}`,
        undefined,
        `mpr1_b3:${"e".repeat(32)}`,
      ),
    );
    expect(failed).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED" }],
    });
    expect(text(host, "x")).toBe("x 1");
    expect(text(host, "y")).toBe("y 2");
    click(host, "x");
    expect(text(host, "x")).toBe("x 2");
    expect(failures).toEqual([]);
  });

  it("a module-level signal declaration re-evaluates with matching; a throwing re-evaluation reverts as rebind-failed", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `import { createSignal } from "solid-js";
const [total, setTotal] = createSignal(5);
const LIMIT = 10;
export function Main() {
  return <button id="total" onClick={() => setTotal(total() + 1)}>{total() + "/" + LIMIT}</button>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    click(host, "total");
    expect(text(host, "total")).toBe("6/10");
    const button = host.querySelector("#total");

    // The initializer changed: the source call is replaced and its signal resets. `Main`
    // reads the changed binding, so it re-runs.
    const changed = running.replace("createSignal(5)", "createSignal(7)");
    const applied = await live.update(await envelope(changed, T));
    expect(applied).toMatchObject({
      ok: true,
      resets: [expect.objectContaining({ binding: "total,setTotal", primitive: "createSignal" })],
      affected: [{ modulePath: MAIN, localName: "Main" }],
    });
    expect(host.querySelector("#total")).not.toBe(button);
    click(host, "total");
    expect(text(host, "total")).toBe("8/10");

    // A re-evaluation that throws reverts before any component re-runs.
    const throwing = changed.replace("const LIMIT = 10;", 'const LIMIT = JSON.parse("{");');
    const reverted = await live.update(
      await envelope(throwing, `mpr1_b3:${"e".repeat(32)}`, undefined, T),
    );
    expect(reverted).toMatchObject({
      ok: false,
      revisionId: T,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED", reason: "rebind-failed" }],
    });
    click(host, "total");
    expect(text(host, "total")).toBe("9/10");
    expect(failures).toEqual([]);
  });

  it("keeps the restored module signal available for matching after a failed candidate", async () => {
    const source = `import { createSignal } from "solid-js";
const initial = 1;
const [total, setTotal] = createSignal(initial);
export function Main() { return <button id="total" onClick={() => setTotal(total() + 1)}>{total()}</button>; }`;
    const { mount: live, host } = await mount(installApp(), source, []);
    click(host, "total");
    const broken = source
      .replace("createSignal(initial)", "createSignal(99)")
      .replace("return <button", 'throw new Error("render failed"); return <button');
    expect(await live.update(await envelope(broken, T))).toMatchObject({
      ok: false,
      revisionId: R,
    });
    expect(text(host, "total")).toBe("2");
    const next = source.replace("initial = 1", "initial = 3");
    expect(await live.update(await envelope(next, `mpr1_b3:${"e".repeat(32)}`))).toMatchObject({
      ok: true,
    });
    expect(text(host, "total")).toBe("2");
  });

  it("re-evaluates an edited memo over a kept signal and a join over a kept literal in place", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `import { createSignal, createMemo } from "solid-js";
const [count, setCount] = createSignal(1);
const scaled = createMemo(() => count() * 2);
const config = { base: "/a" };
const url = [config.base, "x"].join("/");
export function Main() {
  return <button id="memo" onClick={() => setCount(count() + 1)}>{scaled() + " " + url}</button>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    click(host, "memo");
    expect(text(host, "memo")).toBe("4 /a/x");
    const edited = running.replace("count() * 2", "count() * 3").replace(`"x"]`, `"y"]`);
    const applied = await live.update(await envelope(edited, T));
    expect(applied).toMatchObject({ ok: true });
    // The signal kept its value; the memo and the join re-evaluated, as a fresh start computes them.
    expect(text(host, "memo")).toBe("6 /a/y");
    expect(failures).toEqual([]);
  });

  // The update guard lets a re-run read kept state and build reactive values over it.
  it.each([
    [
      "a memo filtering a kept signal's array",
      `const [todos, setTodos] = createSignal([{ done: true }, { done: false }]);\nconst m = createMemo(() => todos().filter((t) => t.done).length + k);`,
      "setTodos([])",
      "2",
      "3",
    ],
    [
      "a memo spreading a kept signal's array",
      `const [xs, setXs] = createSignal([1, 5, 3]);\nconst m = createMemo(() => Math.max(...xs()) + k);`,
      "setXs([0])",
      "6",
      "7",
    ],
    [
      "a memo, with a class defining toJSON elsewhere",
      `class Money { toJSON() { return 1; } }\nconst [count, setCount] = createSignal(1);\nconst m = createMemo(() => count() * (k + 1));`,
      "setCount(JSON.stringify(new Money()).length)",
      "2",
      "3",
    ],
  ])("re-evaluates %s in place", async (_label, body, set, before, after) => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `import { createSignal, createMemo } from "solid-js";
const k = 1;
${body}
export function Main() {
  return <button id="memo" onClick={() => ${set}}>{String(m())}</button>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    expect(text(host, "memo")).toBe(before);
    const applied = await live.update(await envelope(running.replace("k = 1", "k = 2"), T));
    expect(applied).toMatchObject({ ok: true });
    expect(text(host, "memo")).toBe(after);
    expect(failures).toEqual([]);
  });

  // Each target changes `k`; the initializer reading it re-runs code that is not proven inert.
  it.each([
    [
      "a conversion of an object with an authored toString",
      `const other = { toString() { count += 1; return "o"; } };\nconst config = { o: other };\nconst r = \`\${config.o}\${k}\`;`,
    ],
    [
      "a join over a member holding such an object",
      `const other = { toString() { count += 1; return "o"; } };\nconst config = { o: other };\nconst r = [config.o, k].join("/");`,
    ],
    [
      "a method call through a comma alias",
      `const store = { inc() { count += 1; return count; } };\nconst s = (0, store);\nconst r = s.inc() + k;`,
    ],
    [
      "a constructor writing kept state",
      `class C { static tag = "c"; constructor() { count += 1; } }\nconst r = new C() && k;`,
    ],
    [
      "a method of an object a let was reassigned to",
      `let api: any = null;\napi = { inc() { count += 1; return count; } };\nconst r = api.inc() + k;`,
    ],
    [
      "a reassigned signal getter",
      `let [get, set] = createSignal(1);\nget = () => { count += 1; return 1; };\nconst r = get() + k + (typeof set === "function" ? 0 : 1);`,
    ],
    // The update guard stops these re-runs as they run.
    [
      "a read of a member a later statement writes",
      `const st = { ready: false };\nconst r = st.ready ? 0 : k;\nst.ready = true;`,
    ],
    [
      "a read of an array a later statement fills",
      `const xs: number[] = [];\nconst r = [k].concat(xs);\nxs.push(5);`,
    ],
  ])("falls back for %s (module-state-written)", async (_label, body) => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `import { createSignal } from "solid-js";
let count = 0;
const k = 1;
${body}
export function Main() {
  return <p id="state">{String(count) + " " + typeof r}</p>;
}
`;
    const { mount: live } = await mount(app, running, failures);
    const refused = await live.update(await envelope(running.replace("k = 1", "k = 2"), T));
    expect(refused).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        { code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE", reason: "module-state-written" },
      ],
    });
    expect(failures).toEqual([]);
  });

  it("falls back when a re-evaluated initializer starts writing kept state, and keeps the running revision", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `const store = { n: 0 };
const k = 1;
const r = k;
export function Main() {
  return <p id="state">{String(store.n) + " " + r}</p>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    const refused = await live.update(
      await envelope(running.replace("const r = k;", "const r = (store.n++, k + 1);"), T),
    );
    expect(refused).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        { code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE", reason: "module-state-written" },
      ],
    });
    expect(text(host, "state")).toBe("0 1");
    expect(failures).toEqual([]);
  });

  it("restores captured state after failed activation when equal call nodes belong to different actual components", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = RUNNING.replace("createSignal(0, { equals: false })", "createSignal(0)");
    const { mount: live, host } = await mount(app, source, failures);
    click(host, "counter");
    click(host, "bump");
    click(host, "bump");
    const failed = source.replace(
      "record(clicks);",
      'record(clicks); throw new Error("failed activation");',
    );
    const result = await live.update(await envelope(failed, T));
    expect(result).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED", reason: "component-failed" }],
    });
    expect(text(host, "panel")).toBe("panel 2 n");
    expect(text(host, "counter")).toBe("count 1");
    click(host, "bump");
    expect(text(host, "panel")).toBe("panel 3 n");
    expect(failures).toEqual([]);
  });

  it("resets only the unpaired signal when a repeated call in one component initializes no declaration of its own", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    // `a`'s call is its declaration's initializer (#1035); the array element's equal call is not.
    const source = `import { createSignal } from "solid-js";
export function Main() { const [a, setA] = createSignal(0); const [[b]] = [createSignal(0)]; return <button id="value" onClick={() => setA(a() + 1)}>{a() + ":" + b()}</button>; }`;
    const { mount: live, host } = await mount(app, source, failures);
    click(host, "value");
    const result = await live.update(
      await envelope(source.replace("<button id=", '<button title="next" id='), T),
    );
    expect(result).toMatchObject({
      ok: true,
      revisionId: T,
      resets: expect.arrayContaining([expect.objectContaining({ code: "KST_CLIENT_STATE_RESET" })]),
    });
    expect(host.querySelector("button")?.title).toBe("next");
    expect(text(host, "value")).toBe("1:0");
    click(host, "value");
    expect(text(host, "value")).toBe("2:0");
    expect(failures).toEqual([]);
  });

  it("resets ambiguous signals when a nested declaration shadows a repeated signal call's names", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = `import { createSignal } from "solid-js";
export function Main() {
  const [x, setX] = createSignal(0);
  if (true) { const [x, setX] = createSignal(0); }
  return <button id="value" onClick={() => setX(x() + 1)}>{"x " + x()}</button>;
}`;
    const { mount: live, host } = await mount(app, source, failures);
    click(host, "value");
    click(host, "value");
    const result = await live.update(
      await envelope(source.replace("<button id=", '<button title="next" id='), T),
    );
    expect(result).toMatchObject({
      ok: true,
      revisionId: T,
      resets: expect.arrayContaining([expect.objectContaining({ code: "KST_CLIENT_STATE_RESET" })]),
    });
    expect(text(host, "value")).toBe("x 0");
    expect(failures).toEqual([]);
  });

  it("tells repeated child instances of one source container apart by position and keeps each one's state", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = `import { createSignal } from "solid-js";
export function Counter() { const [n, setN] = createSignal(1); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }
export function Main() { return <main><Counter /><Counter /></main>; }`;
    const { mount: live, host } = await mount(app, source, failures);
    const nodes = [...host.querySelectorAll("button")];
    nodes[0]!.click();
    flush();
    const result = await live.update(
      await envelope(source.replace("<main>", '<main title="next">'), T),
    );
    expect(result).toMatchObject({ ok: true, revisionId: T, resets: [] });
    flush();
    expect(host.textContent).toBe("21");
    ([...host.querySelectorAll("button")][1] as HTMLElement).click();
    flush();
    expect(host.textContent).toBe("22");
    expect(failures).toEqual([]);
  });

  const COUNTER = `import { createSignal } from "solid-js";
function Counter() { const [n, setN] = createSignal(0); return <button class="counter" onClick={() => setN(n() + 1)}>{n()}</button>; }
`;
  const counts = (host: HTMLElement) =>
    [...host.querySelectorAll("button.counter")].map((button) => button.textContent);
  const press = (host: HTMLElement, index: number) => {
    ([...host.querySelectorAll("button.counter")][index] as HTMLElement).click();
    flush();
  };
  const V = `mpr1_b3:${"e".repeat(32)}` as const;

  it("keeps identical siblings an unchanged component renders from its retained closure, across two updates", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    // Main changes, so the module's unit is new; Panel keeps its closure over the earlier root.
    const source =
      COUNTER +
      `function Panel() { return <div><Counter /><Counter /></div>; }
export function Main() { return <main><p id="note">R</p><Panel /></main>; }
`;
    const { mount: live, host } = await mount(app, source, failures);
    press(host, 0);
    press(host, 1);
    press(host, 1);
    expect(await live.update(await envelope(source.replace(">R<", ">T<"), T))).toMatchObject({
      ok: true,
      resets: [],
    });
    flush();
    expect(counts(host)).toEqual(["1", "2"]);
    press(host, 0);
    expect(
      await live.update(await envelope(source.replace(">R<", ">U<"), V, undefined, T)),
    ).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(counts(host)).toEqual(["2", "2"]);
    expect(failures).toEqual([]);
  });

  it("keeps identical siblings a retained closure renders after an update", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source =
      COUNTER +
      `const [on, setOn] = createSignal(false);
function Panel() { return <div><button id="toggle" onClick={() => setOn(!on())}>t</button>{on() ? <section><Counter /><Counter /></section> : null}</div>; }
export function Main() { return <main><p id="note">R</p><Panel /></main>; }
`;
    const { mount: live, host } = await mount(app, source, failures);
    expect(await live.update(await envelope(source.replace(">R<", ">T<"), T))).toMatchObject({
      ok: true,
    });
    flush();
    click(host, "toggle");
    press(host, 0);
    press(host, 1);
    press(host, 1);
    expect(
      await live.update(await envelope(source.replace(">R<", ">U<"), V, undefined, T)),
    ).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(counts(host)).toEqual(["1", "2"]);
    expect(failures).toEqual([]);
  });

  it("resets identical siblings moved into another syntactic role, reported", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source =
      COUNTER +
      `const yes = true;
export function Main() { return <main><Counter /><Counter /></main>; }
`;
    const { mount: live, host } = await mount(app, source, failures);
    press(host, 0);
    press(host, 1);
    press(host, 1);
    const result = await live.update(
      await envelope(
        source.replace(
          "<Counter /><Counter />",
          "{yes ? <Counter /> : null}{yes ? <Counter /> : null}",
        ),
        T,
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    flush();
    expect(counts(host)).toEqual(["0", "0"]);
    expect(result.resets.filter((reset) => reset.declaration === `${MAIN}#Counter`)).toHaveLength(
      2,
    );
    expect(failures).toEqual([]);
  });

  it("refuses a target of another activation, another external roster or a changed module statement, leaving the instance as it was", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mount(app, RUNNING, failures);
    const other = await running.update(
      await envelope(RUNNING, T, "7c9e6679-7425-40de-944b-e07fc1f90ae7"),
    );
    expect(other).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED",
          fault: "system",
          reason: "activation-mismatch",
        },
      ],
    });
    const roster = await running.update(
      await envelope(
        RUNNING.replace(
          `import { record } from "../../src/state";`,
          `import { record, tick } from "../../src/state";`,
        ).replace(`<p id="other">other R</p>`, `<p id="other">{"tick " + tick()}</p>`),
        T,
      ),
    );
    expect(roster).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          fault: "system",
          reason: "roster-changed",
          repair: { id: "readmit-program" },
        },
      ],
    });
    // A module-level statement that is not a declaration would have to run again: refused.
    const statement = await running.update(
      await envelope(
        RUNNING.replace(`function label(`, `record("module statement");\nfunction label(`),
        T,
      ),
    );
    expect(statement).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          reason: "module-statement-changed",
          repair: { params: { detail: MAIN } },
        },
      ],
    });
    expect(text(host, "other")).toBe("other R");
    expect(running.programRevisionId).toBe(R);
    expect(failures).toEqual([]);
  });

  it("refuses in place an import retargeted to another module's same-named export; a fresh mount binds the named module", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = `import { KIND, title } from "../../src/a";
export function Main() { return <p id="title">{title() + ", " + KIND}</p>; }
`;
    const { mount: live, host } = await mount(app, source, failures);
    expect(text(host, "title")).toBe("a, kind a");
    // Same local names, export names and ABIs; only the module the import names differs.
    const retargeted = source.replace(`"../../src/a"`, `"../../src/b"`);
    const result = await live.update(await envelope(retargeted, T));
    expect(result).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          fault: "system",
          reason: "roster-changed",
          repair: { id: "readmit-program" },
        },
      ],
    });
    // The instance still runs the revision that imports `src/a`.
    expect(live.programRevisionId).toBe(R);
    expect(text(host, "title")).toBe("a, kind a");
    live.dispose();
    const fresh = await mount(app, retargeted, failures);
    expect(text(fresh.host, "title")).toBe("b, kind b");
    expect(failures).toEqual([]);
  });

  it("refuses in place a changed class (class-changed); a fresh mount runs the new class while an instance held in an application signal keeps the old prototype and refuses once retired", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const source = `import { setTick } from "../../src/state";
class Counter {
  n = 0;
  increment(): number { this.n += 1; return this.n; }
}
export function Main() {
  return <button id="store" onClick={() => setTick(new Counter() as unknown as number)}>store</button>;
}
`;
    const { mount: live, host } = await mount(app, source, failures);
    click(host, "store");
    const held = app.tick() as { increment(): number };
    expect(held.increment()).toBe(1);
    const edited = source.replace("this.n += 1", "this.n += 10");
    const result = await live.update(await envelope(edited, T));
    expect(result).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          fault: "system",
          reason: "class-changed",
          repair: { id: "readmit-program", params: { detail: `${MAIN}#Counter` } },
        },
      ],
    });
    // The refused update left the instance running its revision.
    expect(held.increment()).toBe(2);
    live.dispose();
    click((await mount(app, edited, failures)).host, "store");
    const fresh = app.tick() as { increment(): number };
    expect(fresh.increment()).toBe(10);
    expect(Object.getPrototypeOf(held)).not.toBe(Object.getPrototypeOf(fresh));
    expect(() => held.increment()).toThrowError(
      expect.objectContaining({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("interpreter instance is retired"),
      }),
    );
    expect(failures).toEqual([]);
  });

  it("a child a conditional creates after its parent's body returned matches its predecessor; an unmatched one's state is reported", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `import { createSignal } from "solid-js";
export function Counter() {
  const [count, setCount] = createSignal(0, { equals: false });
  return <button id="counter" onClick={() => setCount(count() + 1)}>{"count " + count()}</button>;
}
export function Extra() {
  const [n, setN] = createSignal(0);
  return <button id="extra" onClick={() => setN(n() + 1)}>{"extra " + n()}</button>;
}
export function Main() {
  const [open, setOpen] = createSignal(false);
  return <main><Extra /><button id="open" onClick={() => setOpen(true)}>open</button>{open() ? <Counter /> : null}</main>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    // `Counter` is created after `Main`'s body returned, when the branch opens.
    click(host, "open");
    click(host, "counter");
    click(host, "counter");
    click(host, "extra");
    const titled = running.replace(
      `return <main><Extra />`,
      `return <main><h1 id="title">T</h1><Extra />`,
    );
    const result = await live.update(await envelope(titled, T));
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "Main" }],
      resets: [],
    });
    expect(text(host, "title")).toBe("T");
    // The exact child source occurrence and its actual parent instance correspond.
    expect(text(host, "counter")).toBe("count 2");
    expect(text(host, "extra")).toBe("extra 1");

    // The target drops the conditional child: its state is reported, not silently lost.
    const dropped = await live.update(
      await envelope(
        titled.replace(`{open() ? <Counter /> : null}`, ``),
        `mpr1_b3:${"e".repeat(32)}`,
        undefined,
        T,
      ),
    );
    expect(dropped).toMatchObject({
      ok: true,
      resets: [
        {
          declaration: `${MAIN}#Counter`,
          index: 0,
          binding: "count,setCount",
          primitive: "createSignal",
          derived: false,
        },
      ],
    });
    expect(text(host, "counter")).toBeUndefined();
    expect(text(host, "extra")).toBe("extra 1");
    expect(failures).toEqual([]);
  });

  it("a const reading a changed value re-evaluates, and a component reading either re-runs", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const running = `const BASE = 2;
const DOUBLE = BASE * 2;
export function Main() {
  return <p id="double">{"double " + DOUBLE}</p>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    expect(text(host, "double")).toBe("double 4");
    const result = await live.update(await envelope(running.replace("BASE = 2", "BASE = 3"), T));
    expect(result).toMatchObject({
      ok: true,
      changed: [{ modulePath: MAIN, localName: "BASE" }],
      affected: [
        { modulePath: MAIN, localName: "DOUBLE" },
        { modulePath: MAIN, localName: "Main" },
      ],
    });
    expect(text(host, "double")).toBe("double 6");
    expect(failures).toEqual([]);
  });

  it("a component value a re-evaluated const replaces: re-rendered through its reader, or reverted while it still renders elsewhere", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const direct = `function make(label: string) {
  return () => <p id="made">{label}</p>;
}
const made = make("a");
export function Main() {
  const Made = made;
  return <main><Made /></main>;
}
`;
    const { mount: live, host } = await mount(app, direct, failures);
    expect(text(host, "made")).toBe("a");
    // `Main` reads `Made`: it re-runs and renders the new value.
    const applied = await live.update(await envelope(direct.replace(`make("a")`, `make("b")`), T));
    expect(applied).toMatchObject({
      ok: true,
      affected: [{ modulePath: MAIN, localName: "Main" }],
    });
    expect(text(host, "made")).toBe("b");

    // Held where no re-evaluation reaches it (a cache the re-run reads), the old value would keep rendering: reverted.
    const indirect = direct.replace(
      `export function Main() {\n  const Made = made;`,
      `const box: { made?: () => unknown } = {};\nfunction pick() { if (box.made === undefined) box.made = made; return box.made; }\nexport function Main() {\n  const Made = pick();`,
    );
    live.dispose();
    const second = await mount(app, indirect, failures);
    expect(text(second.host, "made")).toBe("a");
    const reverted = await second.mount.update(
      await envelope(indirect.replace(`make("a")`, `make("b")`), T),
    );
    expect(reverted).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
          reason: "replaced-component-live",
          repair: { params: { declaration: `${MAIN}#made` } },
        },
      ],
    });
    expect(text(second.host, "made")).toBe("a");
    expect(failures).toEqual([]);
  });

  it("a removed component that still renders reverts the update", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    // A cache no re-evaluation refreshes keeps the removed component rendering after `Main` re-runs.
    const running = `export function Old() { return <p id="old">old</p>; }
export function Fresh() { return <p id="fresh">fresh</p>; }
const box: { picked?: () => unknown } = {};
function pick() { if (box.picked === undefined) box.picked = Old; return box.picked; }
export function Main() {
  const Picked = pick();
  return <main><Picked /></main>;
}
`;
    const { mount: live, host } = await mount(app, running, failures);
    const target = running
      .replace(`export function Old() { return <p id="old">old</p>; }\n`, ``)
      .replace(`box.picked = Old;`, `box.picked = Fresh;`);
    const result = await live.update(await envelope(target, T));
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
          reason: "removed-component-live",
          repair: { params: { declaration: `${MAIN}#Old` } },
        },
      ],
    });
    expect(text(host, "old")).toBe("old");
    expect(live.programRevisionId).toBe(R);
    expect(failures).toEqual([]);
  });

  it("update targets hold no image subscription of their own; disposal releases the mount's", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    let subscribed = 0;
    const port: ProgramClientImagePort = {
      ...imagePort(app.store),
      onSuperseded: () => {
        subscribed += 1;
        let active = true;
        return () => {
          if (active) subscribed -= 1;
          active = false;
        };
      },
    };
    const host = document.createElement("section");
    document.body.append(host);
    const mounted = await mountProgramClient(await envelope(RUNNING, R), {
      image: port,
      container: host,
      entryId: `client:${MAIN}#Main`,
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
    if (!mounted.ok) throw new Error("mount refused");
    cleanups.push(() => mounted.mount.dispose());
    expect(subscribed).toBe(1);
    const refused = await mounted.mount.update(
      await envelope(RUNNING.replace(`function label(`, `record("x");\nfunction label(`), T),
    );
    expect(refused.ok).toBe(false);
    expect(subscribed).toBe(1);
    // A kept target is detached at once: the mount follows image successors for it.
    expect((await mounted.mount.update(await envelope(PANEL_CHANGED, T))).ok).toBe(true);
    expect(subscribed).toBe(1);
    expect(
      (await mounted.mount.update(await envelope(RUNNING, `mpr1_b3:${"e".repeat(32)}`))).ok,
    ).toBe(true);
    expect(subscribed).toBe(1);
    mounted.mount.dispose();
    expect(subscribed).toBe(0);
    expect(failures).toEqual([]);
  });
});

/**
 * Two server functions of the program: each is a cross-host row whose entry id carries a digest
 * of the server code it reaches, so changing `save`'s body gives it a new entry id and leaves
 * `load`'s. `Saver` reads both and hands them, and a closure over `save`, to application state.
 */
const SERVER = `import { record } from "../../src/state";
export async function save(value: number) { "use server"; return value + 1; }
export async function load() { "use server"; return 0; }
export function Saver() {
  record(save);
  record(load);
  record(() => save(5));
  return (
    <div>
      <button id="save" onClick={() => { save(2); }}>save</button>
      <button id="load" onClick={() => { load(); }}>load</button>
    </div>
  );
}
export function Main() {
  return <main><Saver /></main>;
}
`;

describe("Program client mount: in-place update across changed server functions", () => {
  type Dispatched = { readonly activationId: string; readonly entryId: string };
  async function mountServer(app: App, calls: Dispatched[], failures: ClientInterpreterFailure[]) {
    const host = document.createElement("section");
    document.body.append(host);
    const result = await mountProgramClient(await envelope(SERVER, R), {
      image: imagePort(app.store),
      container: host,
      entryId: `client:${MAIN}#Main`,
      dispatch: {
        dispatch: async (call) => {
          if (call.entryId === undefined)
            throw new Error("server entry fixture received a readonly query dispatch");
          calls.push({ activationId: call.activationId, entryId: call.entryId });
          return undefined;
        },
      },
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    return { mount: result.mount, host };
  }
  const CHANGED = SERVER.replace("return value + 1;", "return value + 100;");
  const superseded = expect.objectContaining({
    code: "KST_INTERPRETER_EVALUATION_INVALID",
    message: expect.stringContaining("superseded-run"),
  });

  it("a changed server function's callers dispatch its new entry id; an unchanged one keeps its id and cell; held old calls refuse", async () => {
    const app = installApp();
    const calls: Dispatched[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const { mount: live, host } = await mountServer(app, calls, failures);
    click(host, "save");
    click(host, "load");
    const [oldSave, oldLoad] = calls.splice(0);
    const [heldSave, heldLoad, heldClosure] = app.recorded.splice(0) as (() => unknown)[];

    const result = await live.update(await envelope(CHANGED, T));
    // The client code is unchanged; `Saver` reads the rebound `save` and re-runs.
    expect(result).toEqual({
      ok: true,
      revisionId: T,
      changed: [],
      removed: [],
      affected: [{ modulePath: MAIN, localName: "Saver" }],
      resets: [],
    });
    click(host, "save");
    click(host, "load");
    const [newSave, newLoad] = calls.splice(0);
    expect(newSave!.entryId).toMatch(new RegExp(`^server:${MAIN}#save@b3:`));
    expect(newSave!.entryId).not.toBe(oldSave!.entryId);
    expect(newSave!.activationId).toBe(oldSave!.activationId);
    expect(newLoad).toEqual(oldLoad);
    // The re-run read the same `load` call (its cell kept) and a new `save`.
    expect(app.recorded[1]).toBe(heldLoad);
    expect(app.recorded[0]).not.toBe(heldSave);
    // What the superseded run handed out refuses instead of dispatching the old entry.
    expect(() => heldClosure()).toThrow(superseded);
    expect(() => heldSave()).toThrow(superseded);
    expect(calls).toEqual([]);
    await Promise.resolve();
    expect(failures).toEqual([]);
  });

  it("a retired async handler's continuation refuses only its own call; the mount keeps running and later clicks reach the new entry", async () => {
    const ASYNC = SERVER.replace(
      `onClick={() => { save(2); }}`,
      `onClick={async () => { const v = await save(2); record("R " + v); }}`,
    );
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const held: Array<{
      readonly entryId: string | undefined;
      readonly resolve: (value: unknown) => void;
    }> = [];
    const host = document.createElement("section");
    document.body.append(host);
    const result = await mountProgramClient(await envelope(ASYNC, R), {
      image: imagePort(app.store),
      container: host,
      entryId: `client:${MAIN}#Main`,
      dispatch: {
        dispatch: (call) =>
          new Promise((resolve) => {
            held.push({ entryId: call.entryId, resolve });
          }),
      },
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    // Clicked before the update commits: the handler awaits the running revision's entry.
    click(host, "save");
    expect(held).toHaveLength(1);
    const oldEntry = held[0]!.entryId;
    // A server body edit: `Saver` reads the rebound `save` and re-runs, retiring its handler's body.
    const updated = await result.mount.update(
      await envelope(ASYNC.replace("return value + 1;", "return value + 100;"), T),
    );
    expect(updated).toMatchObject({
      ok: true,
      revisionId: T,
      affected: [{ modulePath: MAIN, localName: "Saver" }],
    });
    const unhandled: unknown[] = [];
    const capture = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", capture);
    try {
      held.shift()!.resolve(3);
      for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      process.off("unhandledRejection", capture);
    }
    // The old body did not resume, nothing surfaced unhandled, and the mount did not stop.
    expect(app.recorded.filter((value) => typeof value === "string")).toEqual([]);
    expect(unhandled).toEqual([]);
    expect(failures).toEqual([]);
    // A click after the update dispatches the target's entry and its handler completes.
    click(host, "save");
    expect(held).toHaveLength(1);
    expect(held[0]!.entryId).toMatch(new RegExp(`^server:${MAIN}#save@b3:`));
    expect(held[0]!.entryId).not.toBe(oldEntry);
    held.shift()!.resolve(102);
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    expect(app.recorded.filter((value) => typeof value === "string")).toEqual(["R 102"]);
    expect(failures).toEqual([]);
  });

  it("a reverted update keeps dispatching the running revision's entry ids", async () => {
    const app = installApp();
    const calls: Dispatched[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const { mount: live, host } = await mountServer(app, calls, failures);
    click(host, "save");
    const [oldSave] = calls.splice(0);
    const [heldSave] = app.recorded as (() => unknown)[];

    // The target's `Saver` throws when it re-runs: the update reverts.
    const failing = CHANGED.replace(
      "  record(save);\n",
      '  record(save);\n  if (save !== undefined) throw new Error("saver T");\n',
    );
    const result = await live.update(await envelope(failing, T));
    expect(result).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED", reason: "component-failed" }],
    });
    // The attempt read the target's `save` before it threw; that call does not outlive the revert.
    const attemptSave = app.recorded[3] as () => unknown;
    expect(attemptSave).not.toBe(heldSave);
    expect(() => attemptSave()).toThrow(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
    // The revert's re-run reads the running `save` again.
    expect(app.recorded.at(-3)).toBe(heldSave);
    click(host, "save");
    expect(calls).toEqual([oldSave]);
    expect(live.programRevisionId).toBe(R);
    await Promise.resolve();
    expect(failures).toEqual([]);
  });
});

/**
 * A library component a changed component renders at a proved single source
 * site keeps its native instance (state and DOM) and receives the new props; any other position is
 * created again and reported KST_CLIENT_STATE_RESET `library-component`.
 */
describe("Program client mount: library component instances", () => {
  let created = 0;
  const disposed: number[] = [];
  /** Each instance's label at creation, by instance number. */
  const createdWith = new Map<number, string>();
  /** Runs of each instance's reader of the absent `open` prop. */
  const absentReads = new Map<number, number>();
  let release: (value: string) => void = () => undefined;
  /** A library component with native state: an unsent input value, a click count and its instance number. */
  function Draft(props: { readonly label: string }): HTMLElement {
    const instance = ++created;
    createdWith.set(
      instance,
      solid.untrack(() => props.label),
    );
    const [clicks, setClicks] = solid.createSignal(0);
    const root = document.createElement("span");
    root.className = "draft";
    root.dataset.instance = String(instance);
    const input = document.createElement("input");
    const button = document.createElement("button");
    button.addEventListener("click", () => setClicks(clicks() + 1));
    root.append(input, button);
    // Applied once at creation, as a spread onto the native element does.
    const ref = (props as { readonly ref?: unknown }).ref;
    if (typeof ref === "function") solid.untrack(() => ref(input));
    solid.createRenderEffect(
      () => `${props.label} ${clicks()}`,
      (value: string) => {
        button.textContent = value;
      },
    );
    // A controllable default reads a prop the program never passes (Kobalte's `open`, BUG-027).
    solid.createRenderEffect(
      () => (props as { readonly open?: boolean }).open,
      () => {
        absentReads.set(instance, (absentReads.get(instance) ?? 0) + 1);
      },
    );
    solid.onCleanup(() => {
      disposed.push(instance);
    });
    return root;
  }
  /** A second library component, for a changed tag. */
  function Badge(props: { readonly label: string }): HTMLElement {
    const root = document.createElement("b");
    root.className = "badge";
    solid.createRenderEffect(
      () => props.label,
      (value: string) => {
        root.textContent = value;
      },
    );
    return root;
  }
  /** A library component that renders its children, as a dialog's content does. */
  function Panel(props: { readonly title: string; readonly children?: unknown }): HTMLElement {
    const root = document.createElement("section");
    root.className = "panel";
    const heading = document.createElement("h2");
    root.append(heading);
    const resolved = solid.children(() => props.children as never);
    solid.createRenderEffect(
      () => props.title,
      (value: string) => {
        heading.textContent = value;
      },
    );
    solid.createRenderEffect(
      () => [resolved()].flat(),
      (nodes: unknown[]) => {
        root.replaceChildren(
          heading,
          ...nodes.filter((node): node is Node => node instanceof Node),
        );
      },
    );
    return root;
  }
  /** Panel's shape built from a package template clone, so runtime tracking registers its output. */
  const cardTemplate = template(`<section class="card"><h2></h2><div></div></section>`);
  function Card(props: { readonly title: string; readonly children?: unknown }): HTMLElement {
    const root = cardTemplate() as HTMLElement;
    const heading = root.firstChild as HTMLElement;
    const body = root.lastChild as HTMLElement;
    const resolved = solid.children(() => props.children as never);
    solid.createRenderEffect(
      () => props.title,
      (value: string) => {
        heading.textContent = value;
      },
    );
    solid.createRenderEffect(
      () => [resolved()].flat(),
      (nodes: unknown[]) => {
        body.replaceChildren(...nodes.filter((node): node is Node => node instanceof Node));
      },
    );
    return root;
  }
  /** A context a library exports: its provider reads `value` once. */
  const Theme = solid.createContext("light");
  interface Tally {
    readonly count: () => number;
    readonly add: () => void;
  }
  const TallyContext = solid.createContext<Tally | undefined>(undefined);
  /** A library root with native state that provides it to its children, as Ark's `DatePicker.Root` does. */
  function TallyRoot(props: { readonly children?: unknown }): unknown {
    const [count, setCount] = solid.createSignal(0);
    return solidWeb.createComponent(TallyContext as never, {
      value: { count, add: () => setCount(count() + 1) },
      get children() {
        return props.children;
      },
    });
  }
  /** Calls its render-prop child once with the root's state, as Ark's `DatePicker.Context` does. */
  function TallyView(props: { readonly children: (tally: Tally) => unknown }): unknown {
    return props.children(solid.useContext(TallyContext)!);
  }
  const UI_KIT = Object.freeze({
    Draft,
    Copy: Draft,
    Badge,
    Panel,
    Card,
    Theme,
    TallyRoot,
    TallyView,
    later: () =>
      new Promise<string>((resolve) => {
        release = resolve;
      }),
  });
  const MEMBERSHIP = new Map([
    [
      "ui-kit",
      new Set([
        "Draft",
        "Copy",
        "Badge",
        "Panel",
        "Card",
        "Theme",
        "TallyRoot",
        "TallyView",
        "later",
      ]),
    ],
  ]);

  async function libraryEnvelope(
    program: string,
    programRevisionId: string,
    predecessorProgramRevisionId?: `mpr1_b3:${string}`,
  ): Promise<Uint8Array> {
    return (
      await programClientSuccessorFor({
        app: APP,
        programPath: MAIN,
        program,
        image: IMAGE,
        programRevisionId,
        ...(predecessorProgramRevisionId === undefined ? {} : { predecessorProgramRevisionId }),
        authorImportableMembership: MEMBERSHIP,
      })
    ).bytes;
  }

  async function mountLibrary(
    app: App,
    source: string,
    failures: ClientInterpreterFailure[],
    observation?: PageObservationRuntime,
  ) {
    const host = document.body.appendChild(document.createElement("section"));
    const installed: ProgramClientInstalledImage = {
      releaseImageId: IMAGE,
      installation: app.store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: LIBRARY,
      runtimeTracking: observation !== undefined,
      ...(observation === undefined ? {} : { observation }),
      ecosystem: installedEcosystem(
        { "ui-kit": PROGRAM_CLIENT_ECOSYSTEM_ID },
        { "ui-kit": UI_KIT },
      ),
    };
    const result = await mountProgramClient(await libraryEnvelope(source, R), {
      image: { ...imagePort(app.store), current: () => installed },
      container: host,
      entryId: `client:${MAIN}#Main`,
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    return { mount: result.mount, host };
  }

  const drafts = (host: HTMLElement): HTMLElement[] => [
    ...host.querySelectorAll<HTMLElement>(".draft"),
  ];
  const instanceOf = (draft: HTMLElement | undefined): number => Number(draft?.dataset.instance);
  /** Type an unsent value and click the count once. */
  const touch = (draft: HTMLElement, value: string): void => {
    draft.querySelector("input")!.value = value;
    draft.querySelector("button")!.click();
    flush();
  };
  const libraryResets = (resets: readonly { readonly primitive: string }[] = []) =>
    resets.filter((reset) => reset.primitive === "library-component");

  const SHELF = `import { Draft } from "ui-kit";

export function Main() {
  const title = "Create";
  const rows = ["a", "b"];
  return <main><Draft label={title} /><p id="note">R</p>{rows.map((row) => <Draft label={row} />)}</main>;
}
`;

  it("adopts the single-site instance with its state and DOM and forwards new props; repeated sites are created again and reported", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SHELF, failures);
    const [create, ...rows] = drafts(host);
    touch(create!, "unsent");
    expect(create!.querySelector("button")!.textContent).toBe("Create 1");

    const result = await running.update(
      await libraryEnvelope(SHELF.replace(`"Create"`, `"Create!"`).replace(">R</p>", ">T</p>"), T),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(text(host, "note")).toBe("T");
    const [kept, ...rerendered] = drafts(host);
    expect(kept).toBe(create);
    expect(kept!.querySelector("input")!.value).toBe("unsent");
    expect(kept!.querySelector("button")!.textContent).toBe("Create! 1");
    expect(disposed).not.toContain(instanceOf(create));
    expect(absentReads.get(instanceOf(create))).toBe(1);
    // The rows' site is below a callback: each row is a new instance, and the update says so.
    expect(rerendered.map(instanceOf)).not.toEqual(rows.map(instanceOf));
    expect(disposed).toEqual(expect.arrayContaining(rows.map(instanceOf)));
    expect(libraryResets(result.resets)).toEqual(
      [0, 1].map((index) =>
        expect.objectContaining({
          code: "KST_CLIENT_STATE_RESET",
          declaration: `${MAIN}#Main`,
          index,
          binding: "Draft",
          primitive: "library-component",
          derived: false,
        }),
      ),
    );
    expect(failures).toEqual([]);
  });

  it("keeps a library instance and an interpreted child whose own element was edited; a changed tag resets both", async () => {
    const USES = `import { createSignal } from "solid-js";
import { Draft, Badge } from "ui-kit";

function Counter(props: { readonly label: string; readonly children?: JSX.Element }) {
  const [count, setCount] = createSignal(0);
  return <button id="counter" onClick={() => setCount(count() + 1)}>{props.label + " " + count()}</button>;
}

function Other(props: { readonly label: string }) {
  return <i id="other">{props.label}</i>;
}

export function Main() {
  return <main><Draft label="Edit" /><Counter label="Count" /></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, USES, failures);
    const [edit] = drafts(host);
    touch(edit!, "unsent");
    click(host, "counter");
    expect(text(host, "counter")).toBe("Count 1");

    // Attributes.
    const attributes = USES.replace(`label="Edit"`, `label="Edit task"`).replace(
      `label="Count"`,
      `label="Total"`,
    );
    const first = await running.update(await libraryEnvelope(attributes, T));
    expect(first).toMatchObject({ ok: true, resets: [] });
    expect(drafts(host)).toEqual([edit]);
    expect(edit!.querySelector("input")!.value).toBe("unsent");
    expect(edit!.querySelector("button")!.textContent).toBe("Edit task 1");
    expect(text(host, "counter")).toBe("Total 1");

    // Children.
    const U = `mpr1_b3:${"7".repeat(32)}` as const;
    const children = attributes
      .replace(`<Draft label="Edit task" />`, `<Draft label="Edit task"><b>x</b></Draft>`)
      .replace(`<Counter label="Total" />`, `<Counter label="Total"><b>y</b></Counter>`);
    const second = await running.update(await libraryEnvelope(children, U, T));
    expect(second).toMatchObject({ ok: true, resets: [] });
    expect(drafts(host)).toEqual([edit]);
    expect(edit!.querySelector("input")!.value).toBe("unsent");
    expect(text(host, "counter")).toBe("Total 1");

    // A changed tag is another component: both reset, reported.
    const V = `mpr1_b3:${"8".repeat(32)}` as const;
    const tags = children
      .replace(`<Draft label="Edit task"><b>x</b></Draft>`, `<Badge label="Edit task" />`)
      .replace(`<Counter label="Total"><b>y</b></Counter>`, `<Other label="Total" />`);
    const third = await running.update(await libraryEnvelope(tags, V, U));
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(drafts(host)).toEqual([]);
    expect(disposed).toContain(instanceOf(edit));
    expect(text(host, "other")).toBe("Total");
    expect(third.resets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          declaration: `${MAIN}#Main`,
          binding: "Draft",
          primitive: "library-component",
        }),
        expect.objectContaining({ declaration: `${MAIN}#Counter`, primitive: "createSignal" }),
      ]),
    );
    expect(failures).toEqual([]);
  });

  it("names each reset's kind in its repair and counts its index within that kind", async () => {
    const MIXED = `import { createSignal } from "solid-js";
import { Draft } from "ui-kit";

export function Main() {
  const [first] = createSignal(1);
  const [second] = createSignal(1);
  const rows = ["x"];
  return <main>{first() + second()}{rows.map((row) => <Draft label={row} />)}</main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running } = await mountLibrary(app, MIXED, failures);
    const result = await running.update(
      await libraryEnvelope(
        MIXED.replace("const [second] = createSignal(1);", "const [second] = createSignal(2);"),
        T,
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resets).toHaveLength(2);
    expect(result.resets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          primitive: "createSignal",
          index: 1,
          binding: "second",
          repair: {
            id: "inspect-state-reset",
            params: { declaration: `${MAIN}#Main`, primitive: "createSignal", index: 1 },
          },
        }),
        expect.objectContaining({
          primitive: "library-component",
          index: 0,
          binding: "Draft",
          repair: {
            id: "inspect-state-reset",
            params: { declaration: `${MAIN}#Main`, primitive: "library-component", index: 0 },
          },
        }),
      ]),
    );
    expect(failures).toEqual([]);
  });

  it("creates a library's context provider again on a re-run, so its children read the new value", async () => {
    const THEMED = `import { useContext } from "solid-js";
import { Theme } from "ui-kit";

function Label() {
  return <p id="tone">{useContext(Theme)}</p>;
}

export function Main() {
  const tone = "dark";
  return <main><Theme value={tone}><Label /></Theme></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, THEMED, failures);
    expect(text(host, "tone")).toBe("dark");
    const result = await running.update(
      await libraryEnvelope(THEMED.replace(`"dark"`, `"night"`), T),
    );
    expect(result).toMatchObject({ ok: true, resets: [] });
    expect(text(host, "tone")).toBe("night");
    expect(failures).toEqual([]);
  });

  it("applies the re-run's ref to an adopted instance's element", async () => {
    const REFERRED = `import { Draft } from "ui-kit";

export function Main() {
  let field;
  return <main><p id="note">R</p><Draft label="a" ref={field} /><button id="mark" onClick={() => { field.value = field.value + "!"; }}>mark</button></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, REFERRED, failures);
    const [draft] = drafts(host);
    draft!.querySelector("input")!.value = "typed";
    const result = await running.update(
      await libraryEnvelope(REFERRED.replace(">R</p>", ">T</p>"), T),
    );
    expect(result).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(drafts(host)).toEqual([draft]);
    click(host, "mark");
    expect(draft!.querySelector("input")!.value).toBe("typed!");
    expect(failures).toEqual([]);
  });

  it("adopts an instance through an import that gains a binding or renames its alias; a re-pointed binding never hands it over", async () => {
    const SOURCE = `import { Draft } from "ui-kit";

export function Main() {
  const title = "A";
  return <main><Draft label={title} /></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SOURCE, failures);
    const [draft] = drafts(host);
    touch(draft!, "unsent");
    // Each step also edits Main, so Main re-runs and claims its library site.
    const steps = [
      [`import { Badge, Draft } from "ui-kit";`, "Draft", T, R],
      [`import { Badge, Draft as Entry } from "ui-kit";`, "Entry", `mpr1_b3:${"7".repeat(32)}`, T],
    ] as const;
    for (const [index, [imports, tag, revision, predecessor]] of steps.entries()) {
      const edited = SOURCE.replace(`import { Draft } from "ui-kit";`, imports)
        .replace(`"A"`, `"A${String(index)}"`)
        .replace("<Draft", `<${tag}`);
      const result = await running.update(await libraryEnvelope(edited, revision, predecessor));
      expect(result).toMatchObject({ ok: true, resets: [] });
      expect(drafts(host)).toEqual([draft]);
      expect(draft!.querySelector("input")!.value).toBe("unsent");
    }
    // `Copy` is the same function exported under another name: a different import, so a new head.
    // Re-pointing the same local changes its host binding, which an instance never takes in place.
    const sameLocal = await running.update(
      await libraryEnvelope(
        SOURCE.replace(`import { Draft } from "ui-kit";`, `import { Copy as Entry } from "ui-kit";`)
          .replace(`"A"`, `"A2"`)
          .replace("<Draft", "<Entry"),
        `mpr1_b3:${"8".repeat(32)}`,
        `mpr1_b3:${"7".repeat(32)}`,
      ),
    );
    expect(sameLocal).toMatchObject({ ok: false, diagnostics: [{ reason: "roster-changed" }] });
    expect(drafts(host)).toEqual([draft]);
    // Renamed as well, the binding is new to the instance, which updates in place without
    // handing the old head's instance over.
    const repointed = await running.update(
      await libraryEnvelope(
        SOURCE.replace(
          `import { Draft } from "ui-kit";`,
          `import { Copy as Draft } from "ui-kit";`,
        ),
        `mpr1_b3:${"9".repeat(32)}`,
        `mpr1_b3:${"7".repeat(32)}`,
      ),
    );
    expect(repointed.ok).toBe(true);
    if (!repointed.ok) return;
    const [fresh] = drafts(host);
    expect(fresh).not.toBe(draft);
    expect(fresh!.querySelector("input")!.value).toBe("");
    expect(disposed).toContain(instanceOf(draft));
    expect(libraryResets(repointed.resets)).toEqual([
      expect.objectContaining({ declaration: `${MAIN}#Main`, binding: "Draft" }),
    ]);
    expect(failures).toEqual([]);
  });

  it("creates a render-prop instance again when its children change, so the superseded run's child does not outlive the commit", async () => {
    const TALLY = `import { TallyRoot, TallyView } from "ui-kit";

function Example() {
  return <TallyRoot><TallyView>{(tally) => <button id="add" onClick={tally.add}>{"count " + tally.count()}</button>}</TallyView></TallyRoot>;
}

export function Main() {
  return <main id="shell" class="before"><Example /></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, TALLY, failures);
    click(host, "add");
    expect(text(host, "add")).toBe("count 1");
    const result = await running.update(
      await libraryEnvelope(TALLY.replace(`class="before"`, `class="after"`), T),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(libraryResets(result.resets)).toEqual([
      expect.objectContaining({
        code: "KST_CLIENT_STATE_RESET",
        declaration: `${MAIN}#Example`,
        binding: "TallyView",
      }),
    ]);
    // The adopted root keeps its count; the new view's child is the running revision's.
    click(host, "add");
    expect(host.querySelector("main")?.className).toBe("after");
    expect(text(host, "add")).toBe("count 2");
    expect(failures).toEqual([]);
  });

  it("disposes and reports a held instance when its re-run renders the corresponding site with another component", async () => {
    const PICKED = `import { Draft, Badge } from "ui-kit";

export function Main() {
  const pick = "draft";
  const Field = pick === "draft" ? Draft : Badge;
  const title = "Edit";
  return <main><Field label={title} /></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, PICKED, failures);
    const [edit] = drafts(host);
    // The local \`Field\` keeps its spelling, so the site corresponds; the component it holds does not.
    const result = await running.update(
      await libraryEnvelope(PICKED.replace(`const pick = "draft"`, `const pick = "badge"`), T),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(drafts(host)).toEqual([]);
    expect(host.querySelector(".badge")?.textContent).toBe("Edit");
    expect(disposed).toContain(instanceOf(edit));
    expect(libraryResets(result.resets)).toEqual([
      expect.objectContaining({ declaration: `${MAIN}#Main`, index: 0, binding: "Field" }),
    ]);
    expect(failures).toEqual([]);
  });

  it("keeps an interpreted child's state in a once-called arrow; a second reference makes its site repeat, so it resets", async () => {
    const ARROW = `import { createSignal } from "solid-js";

function Counter() {
  const [count, setCount] = createSignal(0);
  return <button id="counter" onClick={() => setCount(count() + 1)}>{"count " + count()}</button>;
}

export function Main() {
  const Actions = () => <Counter />;
  return <main><p id="note">R</p>{Actions()}</main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, ARROW, failures);
    click(host, "counter");
    const once = await running.update(await libraryEnvelope(ARROW.replace(">R</p>", ">T</p>"), T));
    expect(once).toMatchObject({ ok: true, resets: [] });
    expect(text(host, "counter")).toBe("count 1");

    // Rendered as a tag and called: two references, so Counter's site can repeat.
    const U = `mpr1_b3:${"7".repeat(32)}` as const;
    const twice = await running.update(
      await libraryEnvelope(
        ARROW.replace(">R</p>", ">T</p>").replace("{Actions()}", "{Actions()}<Actions />"),
        U,
        T,
      ),
    );
    expect(twice.ok).toBe(true);
    if (!twice.ok) return;
    expect(twice.resets).toEqual([
      expect.objectContaining({
        declaration: `${MAIN}#Counter`,
        primitive: "createSignal",
        index: 0,
      }),
    ]);
    expect([...host.querySelectorAll("#counter")].map((node) => node.textContent)).toEqual([
      "count 0",
      "count 0",
    ]);
    expect(failures).toEqual([]);
  });

  it("a refused update leaves no instance of the library output it created observed", async () => {
    const SRC = `import { Panel } from "ui-kit";
function Kid() { return <i id="kid">k</i>; }
function Boom() { return <b>ok</b>; }
export function Main() {
  return <main><Boom /></main>;
}
`;
    const NEXT = SRC.replace(
      "<main><Boom /></main>",
      `<main><Panel title="X"><Kid /></Panel><Boom /></main>`,
    ).replace("return <b>ok</b>;", `throw new Error("boom");`);
    const page = createPageObservation({ tracking: true });
    cleanups.push(() => page.dispose());
    const events: string[] = [];
    page.subscribe((batch) => {
      events.push(...batch.map((event) => event.kind));
    });
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SRC, failures, page);
    const names = () => page.instances().map((row) => row.component.declaration.localName);
    const before = names();
    await Promise.resolve();
    events.length = 0;
    expect((await running.update(await libraryEnvelope(NEXT, T))).ok).toBe(false);
    flush();
    await Promise.resolve();
    expect(host.querySelector("#kid")).toBeNull();
    expect(names()).toEqual(before);
    expect(events).not.toContain("mount");
  });

  it("resolves an adopted instance's output to its edited use once the update commits, and to the running use after a revert", async () => {
    const SRC = `import { Card } from "ui-kit";
function Boom() { return <b>ok</b>; }
export function Main() {
  return <main><Card title="Edit"><Card title="Inner"><p id="passed">p</p></Card></Card><Boom /></main>;
}
`;
    const EDITED = SRC.replace(`<Card title="Edit">`, `<Card title="Edit task">`).replace(
      `<Card title="Inner">`,
      `<Card title="Inner task">`,
    );
    const page = createPageObservation({ tracking: true });
    cleanups.push(() => page.dispose());
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SRC, failures, page);
    const [outer, inner] = [...host.querySelectorAll<HTMLElement>("section.card")];
    const resolved = () =>
      [outer!, inner!, host.querySelector("#passed")!].map((node) => {
        const resolution = page.resolve(node);
        if (resolution.kind !== "exact")
          throw new Error(`not exact: ${JSON.stringify(resolution)}`);
        return resolution;
      });
    const before = resolved();

    // Adopted by the refused attempt's re-run, then re-adopted by the revert: the running uses stand.
    expect(
      (
        await running.update(
          await libraryEnvelope(EDITED.replace("return <b>ok</b>;", `throw new Error("boom");`), T),
        )
      ).ok,
    ).toBe(false);
    flush();
    expect([...host.querySelectorAll("section.card")]).toEqual([outer, inner]);
    expect(resolved()).toEqual(before);

    const U = `mpr1_b3:${"6".repeat(32)}` as const;
    expect(await running.update(await libraryEnvelope(EDITED, U))).toMatchObject({
      ok: true,
      resets: [],
    });
    flush();
    expect([...host.querySelectorAll("section.card")]).toEqual([outer, inner]);
    expect(inner!.querySelector("h2")!.textContent).toBe("Inner task");
    const [card, nested, passed] = resolved();
    expect(card!.occurrence.basis).not.toEqual(before[0]!.occurrence.basis);
    expect(page.resolve(outer!.querySelector("h2")!)).toEqual(card);
    expect(nested!.uses.links).toEqual([card!.occurrence]);
    expect(passed!.uses.links).toEqual([nested!.occurrence, card!.occurrence]);
    expect(page.matches(card!.occurrence)).toEqual([{ instance: card!.instance, roots: [outer] }]);
    expect(failures).toEqual([]);
  });

  /** Identical siblings: one NF node, told apart by occurrence position and paired in order. */
  const SIBLINGS = `import { createSignal } from "solid-js";
import { Draft } from "ui-kit";
function Counter() {
  const [n, setN] = createSignal(0);
  return <button class="counter" onClick={() => setN(n() + 1)}>{n()}</button>;
}
export function Main() {
  return <main><p id="note">R</p><Counter /><Counter /><Draft label="a" /><Draft label="a" /></main>;
}
`;
  const counters = (host: HTMLElement) =>
    [...host.querySelectorAll("button.counter")] as HTMLElement[];

  it("keeps identical sibling children and library instances across an edit of their parent", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SIBLINGS, failures);
    const [first, second] = counters(host);
    first!.click();
    second!.click();
    flush();
    second!.click();
    flush();
    const [left, right] = drafts(host);
    touch(left!, "left");
    touch(right!, "right");
    const result = await running.update(
      await libraryEnvelope(SIBLINGS.replace(">R</p>", ">T</p>"), T),
    );
    expect(result).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(text(host, "note")).toBe("T");
    expect(counters(host).map((button) => button.textContent)).toEqual(["1", "2"]);
    expect(drafts(host)).toEqual([left, right]);
    expect(drafts(host).map((draft) => draft.querySelector("input")!.value)).toEqual([
      "left",
      "right",
    ]);
    expect(failures).toEqual([]);
  });

  it("resets identical siblings whose number changes, without refusing the update", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SIBLINGS, failures);
    for (const button of counters(host)) button.click();
    flush();
    const result = await running.update(
      await libraryEnvelope(
        SIBLINGS.replace("<Counter /><Counter />", "<Counter /><Counter /><Counter />"),
        T,
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    flush();
    expect(counters(host).map((button) => button.textContent)).toEqual(["0", "0", "0"]);
    expect(result.resets.filter((reset) => reset.declaration === `${MAIN}#Counter`)).toEqual([
      expect.objectContaining({ primitive: "createSignal", index: 0 }),
      expect.objectContaining({ primitive: "createSignal", index: 0 }),
    ]);
    expect(failures).toEqual([]);
  });

  it("adopts a library instance passed as a child of an adopted library instance", async () => {
    const NESTED = `import { Draft, Panel } from "ui-kit";

export function Main() {
  return <main><Panel title="Edit"><Draft label="Field" /></Panel></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, NESTED, failures);
    const [field] = drafts(host);
    touch(field!, "unsent");
    const result = await running.update(
      await libraryEnvelope(NESTED.replace(`title="Edit"`, `title="Edit task"`), T),
    );
    expect(result).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(host.querySelector(".panel h2")?.textContent).toBe("Edit task");
    expect(drafts(host)).toEqual([field]);
    expect(field!.querySelector("input")!.value).toBe("unsent");
    expect(disposed).not.toContain(instanceOf(field));
    expect(failures).toEqual([]);
  });

  /** The record page's shape: the site is in a once-called arrow, in a branch that renders after async data. */
  const DETAIL = `import { createMemo, Loading, Show } from "solid-js";
import { Draft, later } from "ui-kit";

export function Main() {
  const record = createMemo(async () => await later());
  const title = "Edit";
  const actions = () => <Draft label={title} />;
  return <main><Loading fallback={<p id="loading">loading</p>}><Show when={record()}><p id="record">{record()}</p>{actions()}</Show></Loading></main>;
}
`;

  it("keeps the instance through a preview and its revert", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SHELF, failures);
    const [create] = drafts(host);
    touch(create!, "unsent");
    expect(
      (await running.preview(await libraryEnvelope(SHELF.replace(`"Create"`, `"Create!"`), T))).ok,
    ).toBe(true);
    expect(drafts(host)[0]).toBe(create);
    expect(create!.querySelector("button")!.textContent).toBe("Create! 1");
    expect(await running.revertPreview()).toMatchObject({ ok: true, revisionId: R });
    expect(drafts(host)[0]).toBe(create);
    expect(create!.querySelector("input")!.value).toBe("unsent");
    expect(create!.querySelector("button")!.textContent).toBe("Create 1");
    expect(disposed).not.toContain(instanceOf(create));
    expect(failures).toEqual([]);
  });

  it("a branch the user hides during a preview unmounts its instance when the preview settles", async () => {
    const PANEL = `import { createSignal, Show } from "solid-js";
import { Draft } from "ui-kit";

export function Main() {
  const [shown, setShown] = createSignal(true);
  const title = "Panel";
  return <main><button id="toggle" onClick={() => setShown(!shown())}>toggle</button><Show when={shown()}><Draft label={title} /></Show></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, PANEL, failures);
    const [panel] = drafts(host);
    expect(
      (await running.preview(await libraryEnvelope(PANEL.replace(`"Panel"`, `"Panel!"`), T))).ok,
    ).toBe(true);
    expect(drafts(host)).toEqual([panel]);
    click(host, "toggle");
    expect(drafts(host)).toEqual([]);
    expect(await running.revertPreview()).toMatchObject({ ok: true, revisionId: R });
    expect(disposed).toContain(instanceOf(panel));
    // Shown again, the branch renders a new instance.
    click(host, "toggle");
    expect(drafts(host)).toHaveLength(1);
    expect(drafts(host)[0]).not.toBe(panel);
    expect(failures).toEqual([]);
  });

  it("unmount disposes an instance held for a branch that has not rendered yet", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, DETAIL, failures);
    release("one");
    await vi.waitFor(() => {
      flush();
      expect(drafts(host)).toHaveLength(1);
    });
    const [edit] = drafts(host);
    expect(
      (await running.update(await libraryEnvelope(DETAIL.replace(`"Edit"`, `"Edit!"`), T))).ok,
    ).toBe(true);
    flush();
    expect(disposed).not.toContain(instanceOf(edit));
    running.dispose();
    expect(disposed).toContain(instanceOf(edit));
    expect(failures).toEqual([]);
  });

  it("holds the instance through a re-run whose branch renders after async data, then adopts it there", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, DETAIL, failures);
    release("one");
    await vi.waitFor(() => {
      flush();
      expect(drafts(host)).toHaveLength(1);
    });
    const [edit] = drafts(host);
    touch(edit!, "unsent edit");

    const result = await running.update(
      await libraryEnvelope(DETAIL.replace(`"Edit"`, `"Edit!"`), T),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(libraryResets(result.resets)).toEqual([]);
    // The re-run's data is pending: the branch is not rendered, the instance is held, not disposed.
    flush();
    expect(text(host, "loading")).toBe("loading");
    expect(disposed).not.toContain(instanceOf(edit));
    release("two");
    await vi.waitFor(() => {
      flush();
      expect(text(host, "record")).toBe("two");
    });
    expect(drafts(host)).toEqual([edit]);
    expect(edit!.querySelector("input")!.value).toBe("unsent edit");
    expect(edit!.querySelector("button")!.textContent).toBe("Edit! 1");
    expect(failures).toEqual([]);
  });

  it("holds an interpreted child and its library instance through updates whose branch renders after async data, then claims them", async () => {
    const PAGE = `import { createMemo, createSignal, Loading, Show } from "solid-js";
import { Draft, later } from "ui-kit";

function Actions(props: { readonly title: string }) {
  const [count, setCount] = createSignal(0);
  return <div><button id="actions" onClick={() => setCount(count() + 1)}>{props.title + " " + count()}</button><Draft label={props.title} /></div>;
}

export function Main() {
  const record = createMemo(async () => await later());
  const title = "Edit";
  return <main><Loading fallback={<p id="loading">loading</p>}><Show when={record()}><p id="record">{record()}</p><Actions title={title} /></Show></Loading></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, PAGE, failures);
    release("one");
    await vi.waitFor(() => {
      flush();
      expect(drafts(host)).toHaveLength(1);
    });
    const [edit] = drafts(host);
    touch(edit!, "unsent");
    click(host, "actions");
    expect(text(host, "actions")).toBe("Edit 1");

    const first = await running.update(await libraryEnvelope(PAGE.replace(`"Edit"`, `"Edit!"`), T));
    expect(first).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(text(host, "loading")).toBe("loading");
    expect(disposed).not.toContain(instanceOf(edit));
    // The parent re-runs again before the branch renders: both stay held.
    const U = `mpr1_b3:${"7".repeat(32)}` as const;
    const second = await running.update(
      await libraryEnvelope(PAGE.replace(`"Edit"`, `"Edit!!"`), U, T),
    );
    expect(second).toMatchObject({ ok: true, resets: [] });
    flush();
    expect(disposed).not.toContain(instanceOf(edit));
    release("two");
    await vi.waitFor(() => {
      flush();
      expect(text(host, "record")).toBe("two");
    });
    expect(text(host, "actions")).toBe("Edit!! 1");
    expect(drafts(host)).toEqual([edit]);
    expect(edit!.querySelector("input")!.value).toBe("unsent");
    expect(edit!.querySelector("button")!.textContent).toBe("Edit!! 1");
    running.dispose();
    expect(disposed).toContain(instanceOf(edit));
    expect(failures).toEqual([]);
  });

  /** A stateful child holding a library instance, below a branch that renders after async data. */
  const ACTIONS = `function Actions(props: { readonly title: string }) {
  const [count, setCount] = createSignal(0);
  return <div><button id="actions" onClick={() => setCount(count() + 1)}>{props.title + " " + count()}</button><Draft label={props.title} /></div>;
}
`;

  it("a held child whose branch renders while a preview is provisional keeps its state there", async () => {
    const PAGE = `import { createMemo, createSignal, Loading, Show } from "solid-js";
import { Draft, later } from "ui-kit";

${ACTIONS}
export function Main() {
  const record = createMemo(async () => await later());
  const title = "Edit";
  return <main><Loading fallback={<p id="loading">loading</p>}><Show when={record()}><p id="record">{record()}</p><Actions title={title} /></Show></Loading></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, PAGE, failures);
    release("one");
    await vi.waitFor(() => {
      flush();
      expect(drafts(host)).toHaveLength(1);
    });
    const [edit] = drafts(host);
    touch(edit!, "unsent");
    click(host, "actions");
    expect(
      (await running.preview(await libraryEnvelope(PAGE.replace(`"Edit"`, `"Edit!"`), T))).ok,
    ).toBe(true);
    flush();
    expect(text(host, "loading")).toBe("loading");
    release("two");
    await vi.waitFor(() => {
      flush();
      expect(text(host, "record")).toBe("two");
    });
    expect(text(host, "actions")).toBe("Edit! 1");
    expect(drafts(host)).toEqual([edit]);
    expect(edit!.querySelector("input")!.value).toBe("unsent");
    expect(await running.revertPreview()).toMatchObject({ ok: true, revisionId: R });
    expect(failures).toEqual([]);
  });

  it("reports the children a dropped component holds", async () => {
    const PAGE = `import { createMemo, createSignal, Loading, Show } from "solid-js";
import { Draft, later } from "ui-kit";

${ACTIONS}
function Page() {
  const record = createMemo(async () => await later());
  const title = "Edit";
  return <Loading fallback={<p id="loading">loading</p>}><Show when={record()}><p id="record">{record()}</p><Actions title={title} /></Show></Loading>;
}

export function Main() {
  return <main><Page /></main>;
}
`;
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, PAGE, failures);
    release("one");
    await vi.waitFor(() => {
      flush();
      expect(drafts(host)).toHaveLength(1);
    });
    const [edit] = drafts(host);
    // Page re-runs and its branch waits: Actions is held in Page's record, unreported.
    const edited = PAGE.replace(`"Edit"`, `"Edit!"`);
    expect(await running.update(await libraryEnvelope(edited, T))).toMatchObject({
      ok: true,
      resets: [],
    });
    flush();
    // Main stops rendering Page: Page's state, and the child it holds, are reported.
    const U = `mpr1_b3:${"7".repeat(32)}` as const;
    const removed = await running.update(
      await libraryEnvelope(edited.replace("<main><Page /></main>", "<main></main>"), U, T),
    );
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.resets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          declaration: `${MAIN}#Actions`,
          primitive: "createSignal",
          index: 0,
        }),
        expect.objectContaining({
          declaration: `${MAIN}#Actions`,
          primitive: "library-component",
          binding: "Draft",
        }),
      ]),
    );
    expect(disposed).toContain(instanceOf(edit));
    expect(failures).toEqual([]);
  });

  it("a reverted update leaves the running revision's instance intact and leaks none of its own", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SHELF, failures);
    const [create] = drafts(host);
    touch(create!, "unsent");
    const before = created;

    // The target's Main adopts the instance and creates one at a new site, then its new child throws: the update reverts.
    const failing = SHELF.replace(`"Create"`, `"Create!"`)
      .replace(`<p id="note">R</p>`, `<p id="note">T</p><Draft label="new" /><Boom />`)
      .replace(
        "export function Main",
        `function Boom(): never { throw new Error("boom T"); }\n\nexport function Main`,
      );
    const result = await running.update(await libraryEnvelope(failing, T));
    expect(result).toMatchObject({
      ok: false,
      revisionId: R,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED", reason: "component-failed" }],
    });
    const [kept] = drafts(host);
    expect(kept).toBe(create);
    expect(kept!.querySelector("input")!.value).toBe("unsent");
    expect(kept!.querySelector("button")!.textContent).toBe("Create 1");
    expect(disposed).not.toContain(instanceOf(create));
    // Every instance the attempt or the revert created is rendered or disposed: none leaks.
    const live = drafts(host).map(instanceOf);
    expect(live).toHaveLength(3);
    for (let instance = before + 1; instance <= created; instance++)
      expect(live.includes(instance) || disposed.includes(instance)).toBe(true);
    // The attempt's own instance is disposed and not reported; the revert reports only the re-created rows.
    const attempted = [...createdWith]
      .filter(([instance, label]) => instance > before && label === "new")
      .map(([instance]) => instance);
    expect(attempted).toHaveLength(1);
    expect(disposed).toContain(attempted[0]);
    expect(libraryResets(result.resets)).toEqual(
      [0, 1].map((index) =>
        expect.objectContaining({ declaration: `${MAIN}#Main`, index, binding: "Draft" }),
      ),
    );
    expect(text(host, "note")).toBe("R");
    expect(failures).toEqual([]);
  });

  it("disposes an instance whose site the update removes at commit and reports it; unmount disposes the rest", async () => {
    const app = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const { mount: running, host } = await mountLibrary(app, SHELF, failures);
    const [create] = drafts(host);

    const result = await running.update(
      await libraryEnvelope(SHELF.replace(`<Draft label={title} />`, ""), T),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(disposed).toContain(instanceOf(create));
    expect(drafts(host)).toHaveLength(2);
    expect(libraryResets(result.resets)).toHaveLength(3);
    // After the two re-created rows, which share Main's reset indices.
    expect(libraryResets(result.resets)).toContainEqual(
      expect.objectContaining({
        declaration: `${MAIN}#Main`,
        index: 2,
        binding: "Draft",
        primitive: "library-component",
      }),
    );
    const live = drafts(host).map(instanceOf);
    running.dispose();
    expect(disposed).toEqual(expect.arrayContaining(live));
    expect(failures).toEqual([]);
  });
});

describe("Program client mount: runtime tracking parity", () => {
  const CASES = `import { createSignal, For } from "solid-js";
function Card(props: { children?: unknown }) { return <div class="card">{props.children}</div>; }
function Counter() { const [n, setN] = createSignal(0); return <button id="counter" onClick={() => setN(n() + 1)}>{n()}</button>; }
export function Main() {
  const [on, setOn] = createSignal(true);
  const [n, setN] = createSignal(0);
  return <main>
    <button id="toggle" onClick={() => setOn(!on())}>t</button>
    <button id="inc" onClick={() => setN(n() + 1)}>{n()}</button>
    <ul><li>Item</li><li>Item</li></ul>
    <ol>{on() ? <li>Item</li> : <li>Item</li>}</ol>
    <ul><For each={[1, 2, 3]}>{(row) => <li>Item</li>}</For></ul>
    <Card><li>Item</li></Card>
    <Counter />
  </main>;
}
`;
  const REPEATED = `import { createSignal } from "solid-js";
export function Counter() { const [n, setN] = createSignal(1); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }
export function Main() { return <main><Counter /><Counter /></main>; }
`;

  /** Every fuel charge while recording, in order. */
  function fuelTrace(): { readonly trace: [string, number][]; restore(): void } {
    const trace: [string, number][] = [];
    const proto = FuelMeter.prototype as unknown as {
      spend: (label: string, cost: number, node: NormNode) => void;
    };
    const original = proto.spend;
    proto.spend = function (this: unknown, label: string, cost: number, node: NormNode) {
      trace.push([label, cost]);
      return original.call(this, label, cost, node);
    };
    return {
      trace,
      restore: () => {
        proto.spend = original;
      },
    };
  }

  async function arm(tracking: boolean) {
    const page = tracking ? createPageObservation({ tracking: true }) : undefined;
    probe.armed = true;
    probe.origins = [];
    probe.proofs = [];
    const fuel = fuelTrace();
    try {
      const app = installApp();
      const failures: ClientInterpreterFailure[] = [];
      const { mount: live, host } = await mount(app, CASES, failures, page);
      click(host, "inc");
      click(host, "inc");
      click(host, "toggle");
      click(host, "counter");
      const before = host.innerHTML;
      const update = await live.update(
        await envelope(
          CASES.replace("<main>", `<main title="next">`).replace(
            `class="card"`,
            `class="card next"`,
          ),
          T,
        ),
      );
      flush();
      click(host, "inc");
      click(host, "toggle");
      click(host, "counter");
      const after = host.innerHTML;
      const tracked = page?.resolve(host.querySelector("main")!).kind;
      const second = await mount(app, REPEATED, failures, page);
      (second.host.querySelectorAll("button")[0] as HTMLElement).click();
      flush();
      const repeated = await second.mount.update(
        await envelope(REPEATED.replace("<main>", `<main title="next">`), T),
      );
      return {
        tracked,
        observed: {
          before,
          after,
          ambiguous: second.host.innerHTML,
          update: JSON.parse(JSON.stringify(update)),
          repeated: JSON.parse(JSON.stringify(repeated)),
          origins: [...probe.origins],
          proofs: JSON.parse(JSON.stringify(probe.proofs)),
          failures: failures.length,
          fuel: [...fuel.trace],
        },
      };
    } finally {
      fuel.restore();
      probe.armed = false;
      page?.dispose();
    }
  }

  it("keeps state transfer, refusals, DOM and fuel charges identical with tracking on and off", async () => {
    const on = await arm(true);
    for (const cleanup of cleanups.splice(0)) cleanup();
    document.body.replaceChildren();
    const off = await arm(false);
    expect(on.tracked).toBe("exact");
    expect(off.tracked).toBeUndefined();
    expect(on.observed.update).toMatchObject({ ok: true });
    // Identical siblings resolve by occurrence position whether or not tracking is on.
    expect(on.observed.repeated).toMatchObject({ ok: true, resets: [] });
    expect(on.observed.origins.length).toBeGreaterThan(0);
    expect(on.observed.proofs.length).toBeGreaterThan(0);
    expect(on.observed.fuel.length).toBeGreaterThan(0);
    expect(on.observed).toEqual(off.observed);
  });
});
