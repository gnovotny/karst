// @vitest-environment jsdom
import { createHash } from "node:crypto";

import * as solid from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import { isInterpreterHostAbort } from "@karst/nf-interpreter/evaluator";
import {
  bindProgramClientSuccessor,
  type ProgramClientBinding,
  type ProgramClientBindingDiagnostic,
  type ProgramClientCrossHostCall,
  type ProgramClientImagePort,
  type ProgramClientImageSuccessor,
  type ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import { asReleaseImageId, type SlotId } from "@karst/atlas";

import { moduleScopeBindingName, moduleScopeSlot } from "../../src/image-shared/module-scope-slot";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import { resolveClientImageExport } from "../../src/image/program-client-image";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";

// A program client roster row binds the live registry slot of the
// exact installed image; environment rows bind the page's library namespace.

const IMAGE = asReleaseImageId(`b3:${"1".repeat(32)}`);
const OTHER_IMAGE = asReleaseImageId(`b3:${"2".repeat(32)}`);
const MAIN = "karst-programs/demo/Main.tsx";
/** `save`'s server entry id, keyed by a digest of the server code it reaches. */
const SAVE_ENTRY = expect.stringMatching(new RegExp(`^server:${MAIN}#save@b3:[0-9a-f]+$`));
const ACTIVATION = "0f8fad5b-d9cb-469f-a165-70867728950e";

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
  "src/state.ts": `export let count = 0;\nexport function bump() { count = count + 1; return count; }\n`,
});

const PANEL = `import { createMemo } from "solid-js";
import { Row } from "../../src/Row";
import { count, bump } from "../../src/state";
export async function save(value: number) { "use server"; return value + 1; }
export function Panel() {
  const doubled = createMemo(() => count * 2);
  return <button onClick={() => { bump(); save(doubled()); }}><Row label="saved" /></button>;
}
`;

const stores: ClientExecutionContext[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
});

/**
 * An installed store laid out as the compiler lays out `APP`: `Row` owns its
 * entry slot, and `src/state.ts` owns one module-scope record whose `count`
 * key is a live getter.
 */
function installApp(
  options: { readonly bump?: unknown; readonly withRow?: boolean } = {},
): ClientExecutionContext {
  const store = installClientExecution();
  stores.push(store);
  if (options.withRow !== false) {
    store._$define("src/Row.tsx#Row" as SlotId, (props: { label: string }) => `row:${props.label}`);
  }
  let count = 0;
  const record = {};
  Object.defineProperty(record, moduleScopeBindingName("src/state.ts", "count"), {
    enumerable: true,
    get: () => count,
    set: (value: number) => {
      count = value;
    },
  });
  Object.defineProperty(record, moduleScopeBindingName("src/state.ts", "bump"), {
    enumerable: true,
    value:
      options.bump ??
      (() => {
        count = count + 1;
        return count;
      }),
  });
  store._$define(moduleScopeSlot("src/state.ts"), () => record);
  return store;
}

const LIBRARY = solid as unknown as Readonly<Record<string, unknown>>;

type ImageState = { current: ProgramClientInstalledImage | undefined };

function installed(
  store: ClientExecutionContext,
  revealGeneration = 0,
): ProgramClientInstalledImage {
  return {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
  };
}

type Listener = (successor?: ProgramClientImageSuccessor) => void;

/** Supersession listeners per installation, fired by `supersede`. */
const signals = new Map<object, Set<Listener>>();
afterEach(() => signals.clear());

/** Fire once, as boot does: the set is cleared before the listeners run, so a follower registers again. */
function supersede(installation: object, successor?: ProgramClientImageSuccessor): void {
  const listeners = [...(signals.get(installation) ?? [])];
  signals.delete(installation);
  for (const listener of listeners) listener(successor);
}

function imagePort(state: ImageState): ProgramClientImagePort {
  return {
    current: () => state.current,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: (installation, listener) => {
      const set = signals.get(installation) ?? new Set<Listener>();
      signals.set(installation, set);
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    // Binding does not render; these are the production port's, unexercised here.
    hostDiagnostic: () => undefined,
  };
}

async function envelope(program: string = PANEL): Promise<Uint8Array> {
  return (await programClientSuccessorFor({ app: APP, programPath: MAIN, program, image: IMAGE }))
    .bytes;
}

function bound(
  bytes: Uint8Array,
  state: ImageState,
  dispatch?: (call: ProgramClientCrossHostCall) => Promise<unknown>,
): ProgramClientBinding {
  const result = bindProgramClientSuccessor(bytes, {
    image: imagePort(state),
    ...(dispatch === undefined ? {} : { dispatch: { dispatch } }),
  });
  if (!result.ok) throw new Error(`bind refused: ${JSON.stringify(result.diagnostics)}`);
  return result.binding;
}

function refusal(bytes: Uint8Array, state: ImageState) {
  const result = bindProgramClientSuccessor(bytes, { image: imagePort(state) });
  if (result.ok) throw new Error("expected a bind refusal");
  expect(result.diagnostics).toHaveLength(1);
  return result;
}

function refusedWith(bytes: Uint8Array, state: ImageState): ProgramClientBindingDiagnostic {
  return refusal(bytes, state).diagnostics[0]!;
}

/** The coded host abort a refused resolve throws, flattened to `{code, fault, reason, repair}`. */
function thrown(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (!isInterpreterHostAbort(error)) throw error;
    return {
      code: error.code,
      fault: error.fault,
      reason: error.repair?.params.reason,
      repair: error.repair,
    };
  }
  throw new Error("expected an interpreter host abort");
}

function slotOf(binding: ProgramClientBinding, localName: string) {
  return binding.externalBindings.roster.find((slot) => slot.from.localName === localName)!;
}

function environmentSlotOf(binding: ProgramClientBinding, localName: string): string {
  return [...binding.units.values()]
    .flatMap((unit) => unit.unit.environment)
    .find((row) => row.localName === localName)!.localSlot;
}

describe("Program client binding: live slots of the installed image", () => {
  it("keys module-scope bindings exactly as the compiler's previous spelling did", () => {
    const previous = (path: string, name: string) =>
      `${name}$${createHash("sha256").update(`${path}#${name}`, "utf8").digest("hex").slice(0, 32)}`;
    for (const [path, name] of [
      ["src/state.ts", "count"],
      ["src/ü/ä.tsx", "Café"],
    ] as const) {
      expect(moduleScopeBindingName(path, name)).toBe(previous(path, name));
    }
  });

  it("reads a module-scope binding live and a component through its stable slot", async () => {
    const store = installApp();
    const state = { current: installed(store) };
    const binding = bound(await envelope(), state);

    expect(
      binding.externalBindings.roster.map((slot) => [slot.from.localName, slot.callAbi]),
    ).toEqual([
      ["Row", "linked-call/1"],
      ["bump", "linked-call/1"],
      ["count", "live-value/1"],
    ]);
    const Row = binding.externalBindings.resolve(slotOf(binding, "Row"));
    expect(typeof Row).toBe("function");
    expect(binding.externalBindings.resolve(slotOf(binding, "Row"))).toBe(Row);

    expect(binding.externalBindings.resolve(slotOf(binding, "count"))).toBe(0);
    const bump = binding.externalBindings.resolve(slotOf(binding, "bump")) as () => number;
    expect(bump()).toBe(1);
    // An application-side write through the same record is visible on the next read.
    const scope = store._$ref(moduleScopeSlot("src/state.ts"))({}) as () => Record<string, unknown>;
    scope()[moduleScopeBindingName("src/state.ts", "count")] = 41;
    expect(binding.externalBindings.resolve(slotOf(binding, "count"))).toBe(41);
  });

  it("binds solid-js rows to the page's library namespace, not a copy", async () => {
    const store = installApp();
    const binding = bound(await envelope(), { current: installed(store) });
    expect(binding.resolveEnvironment(environmentSlotOf(binding, "createMemo"))).toBe(
      solid.createMemo,
    );
  });

  it("refuses an image mismatch or no exactly installed image at bind", async () => {
    const store = installApp();
    const bytes = await envelope();
    expect(
      refusedWith(bytes, { current: { ...installed(store), releaseImageId: OTHER_IMAGE } }),
    ).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-mismatch",
      repair: {
        id: "readmit-program",
        params: { boundReleaseImageId: IMAGE, installedReleaseImageId: OTHER_IMAGE },
      },
    });
    expect(refusedWith(bytes, { current: undefined })).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-unavailable",
      repair: { params: { installedReleaseImageId: null } },
    });
  });

  it("refuses every resolve once a successor reveal starts or the store is replaced", async () => {
    const store = installApp();
    const state: ImageState = { current: installed(store) };
    const binding = bound(await envelope(), state);
    const count = slotOf(binding, "count");
    expect(binding.externalBindings.resolve(count)).toBe(0);

    // A patch reveal started: same image id until it commits, but the slots may be the successor's.
    state.current = installed(store, 1);
    expect(thrown(() => binding.externalBindings.resolve(count))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-superseded",
    });
    expect(
      thrown(() => binding.resolveEnvironment(environmentSlotOf(binding, "createMemo"))),
    ).toMatchObject({ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", reason: "image-superseded" });

    // A committed successor image, and a cold replacement with an equal image id.
    state.current = { ...installed(store, 1), releaseImageId: OTHER_IMAGE };
    expect(thrown(() => binding.externalBindings.resolve(count))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-superseded",
      repair: { params: { installedReleaseImageId: OTHER_IMAGE } },
    });
    state.current = installed(installApp());
    expect(thrown(() => binding.externalBindings.resolve(count))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-superseded",
    });
  });

  it("relays the supersession signal once, resolves inside it, and refuses every resolve after it", async () => {
    const store = installApp();
    // The real signal fires after the successor reveal started: the generation already moved.
    const state: ImageState = { current: installed(store) };
    const binding = bound(await envelope(), state);
    const count = slotOf(binding, "count");
    const seen: string[] = [];
    binding.onSuperseded(() => {
      seen.push("owner");
      // Inside the signal no successor body is visible: the owner's disposal still reads imports.
      seen.push(`count=${String(binding.externalBindings.resolve(count))}`);
    });
    const unsubscribed = binding.onSuperseded(() => seen.push("unsubscribed"));
    unsubscribed();

    state.current = installed(store, 1);
    supersede(store);
    supersede(store);
    expect(seen).toEqual(["owner", "count=0"]);
    expect(thrown(() => binding.externalBindings.resolve(count))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-superseded",
    });
    expect(
      thrown(() => binding.resolveEnvironment(environmentSlotOf(binding, "createMemo"))),
    ).toMatchObject({ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", reason: "image-superseded" });
    // A listener added after supersession runs at once.
    binding.onSuperseded(() => seen.push("late"));
    expect(seen).toEqual(["owner", "count=0", "late"]);
  });

  it("refuses an application error thrown while a module scope initializes, keeping the error", async () => {
    const store = installClientExecution();
    stores.push(store);
    store._$define("src/Row.tsx#Row" as SlotId, () => "row");
    const failure = new Error("state.ts top level threw");
    store._$define(moduleScopeSlot("src/state.ts"), () => {
      throw failure;
    });
    const result = refusal(await envelope(), { current: installed(store) });
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "initialization-failed",
      repair: { id: "report-system-fault", params: { module: "src/state.ts", export: "bump" } },
    });
    // The scope memo rethrows the body's error as Solid's StatusError, whose `cause` is the original.
    expect((result.cause as Error).cause).toBe(failure);
  });

  it("refuses library rows when the installed image reports no library namespace", async () => {
    const store = installApp();
    expect(
      refusedWith(await envelope(), { current: { ...installed(store), library: undefined } }),
    ).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "library-unavailable",
      repair: { params: { module: "solid-js", export: "createMemo" } },
    });
  });

  it("refuses a missing module, a missing export and a non-callable call target at bind", async () => {
    const bytes = await envelope();
    const missingRow = installApp({ withRow: false });
    expect(refusedWith(bytes, { current: installed(missingRow) })).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "module-missing",
      repair: { id: "report-system-fault", params: { module: "src/Row.tsx", export: "Row" } },
    });
    const noRow = installClientExecution();
    stores.push(noRow);
    noRow._$define("src/Row.tsx#Other" as SlotId, () => "other");
    noRow._$define(moduleScopeSlot("src/state.ts"), () => ({}));
    expect(refusedWith(bytes, { current: installed(noRow) })).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "export-missing",
      repair: { params: { module: "src/Row.tsx", export: "Row" } },
    });
    const notCallable = installApp({ bump: 5 });
    expect(refusedWith(bytes, { current: installed(notCallable) })).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "export-not-callable",
      repair: { params: { module: "src/state.ts", export: "bump" } },
    });
  });

  it("refuses an environment specifier outside the served library and a foreign slot", async () => {
    const store = installApp();
    const state = { current: installed(store) };
    const storeImport = PANEL.replace(
      `import { createMemo } from "solid-js";`,
      `import { createMemo } from "solid-js/store";`,
    );
    expect(refusedWith(await envelope(storeImport), state)).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "library-unavailable",
      repair: { params: { module: "solid-js/store", export: "createMemo" } },
    });
    const binding = bound(await envelope(), state);
    const row = slotOf(binding, "count");
    expect(
      thrown(() => binding.externalBindings.resolve({ ...row, exportName: "other" })),
    ).toMatchObject({ code: "KST_PROGRAM_CLIENT_BINDING_MISSING", reason: "binding-missing" });
  });
});

describe("Program client binding: following a successor", () => {
  const successor = (
    generation: number,
    changed: readonly string[] = [],
  ): ProgramClientImageSuccessor =>
    Object.freeze({ imageId: OTHER_IMAGE, generation, changedSlots: new Set(changed) });

  it("follows a successor inside the signal: gates on the generation, not the image id, and registers again", async () => {
    const store = installApp();
    const state: ImageState = { current: installed(store) };
    const binding = bound(await envelope(), state);
    const count = slotOf(binding, "count");
    const heard: (ProgramClientImageSuccessor | undefined)[] = [];
    binding.onSuperseded((next) => {
      heard.push(next);
      if (next !== undefined) binding.rebind(next);
    });

    // The reveal started: the port still reports the predecessor id at the new generation.
    state.current = installed(store, 1);
    const first = successor(1);
    supersede(store, first);
    expect(heard).toEqual([first]);
    expect(binding.externalBindings.resolve(count)).toBe(0);
    expect(binding.clientReleaseImageId).toBe(IMAGE);
    expect(binding.releaseImageId).toBe(OTHER_IMAGE);
    // The reveal committed: the successor id at the same generation.
    state.current = { ...installed(store, 1), releaseImageId: OTHER_IMAGE };
    expect(binding.externalBindings.resolve(count)).toBe(0);
    expect(binding.resolveEnvironment(environmentSlotOf(binding, "createMemo"))).toBe(
      solid.createMemo,
    );
    // The relay registered again, and the same listener hears the next signal.
    expect(signals.get(store)?.size).toBe(1);
    state.current = { ...installed(store, 2), releaseImageId: OTHER_IMAGE };
    supersede(store);
    expect(heard).toEqual([first, undefined]);
    expect(thrown(() => binding.externalBindings.resolve(count))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      reason: "image-superseded",
      repair: {
        params: { boundReleaseImageId: OTHER_IMAGE, installedReleaseImageId: OTHER_IMAGE },
      },
    });
    expect(signals.get(store)).toBeUndefined();
  });

  it("stays superseded when no listener follows, and refuses a stale or late rebind", async () => {
    const store = installApp();
    const state: ImageState = { current: installed(store) };
    const binding = bound(await envelope(), state);
    expect(() => binding.rebind(successor(0))).toThrow(TypeError);
    binding.onSuperseded(() => undefined);
    state.current = installed(store, 1);
    supersede(store, successor(1));
    expect(thrown(() => binding.externalBindings.resolve(slotOf(binding, "count")))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
    });
    expect(() => binding.rebind(successor(1))).toThrow(TypeError);
    expect(binding.releaseImageId).toBe(IMAGE);
  });

  it("a detached binding follows through its owner's rebind", async () => {
    const store = installApp();
    const state: ImageState = { current: installed(store) };
    const binding = bound(await envelope(), state);
    binding.release();
    expect(signals.get(store)?.size ?? 0).toBe(0);
    state.current = installed(store, 1);
    expect(thrown(() => binding.externalBindings.resolve(slotOf(binding, "count")))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
    });
    binding.rebind(successor(1));
    expect(binding.externalBindings.resolve(slotOf(binding, "count"))).toBe(0);
  });

  it("names the roster rows whose resolved slot a reveal changes", async () => {
    const store = installApp();
    const binding = bound(await envelope(), { current: installed(store) });
    expect(binding.touchedRows(new Set())).toEqual([]);
    expect(binding.touchedRows(new Set(["src/Row.tsx#Row"]))).toEqual([
      { modulePath: MAIN, localName: "Row", kind: "entry" },
    ]);
    // A module scope re-runs whole: every row of the module is touched.
    expect(
      binding.touchedRows(new Set([moduleScopeSlot("src/state.ts"), "src/Other.tsx#Other"])),
    ).toEqual([
      { modulePath: MAIN, localName: "bump", kind: "scope" },
      { modulePath: MAIN, localName: "count", kind: "scope" },
    ]);
  });
});

describe("Program client cross-host cells", () => {
  it("refuses a call with no dispatch port bound, synchronously", async () => {
    const store = installApp();
    const binding = bound(await envelope(), { current: installed(store) });
    const save = binding.resolveCrossHost(`cross-host:${MAIN}#save`);
    // A thrown host abort, not a rejection: interpreted code cannot catch it.
    let error: unknown;
    try {
      void save(1);
    } catch (caught) {
      error = caught;
    }
    expect(isInterpreterHostAbort(error)).toBe(true);
    expect(error).toMatchObject({
      code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { reason: "dispatch-unbound", entryId: SAVE_ENTRY },
      },
    });
  });

  it("dispatches the exact activation and entry identity through the port", async () => {
    const store = installApp();
    const calls: ProgramClientCrossHostCall[] = [];
    const binding = bound(await envelope(), { current: installed(store) }, async (call) => {
      calls.push(call);
      return "saved";
    });
    const save = binding.resolveCrossHost(`cross-host:${MAIN}#save`);
    expect(binding.resolveCrossHost(`cross-host:${MAIN}#save`)).toBe(save);
    await expect(save(2, "x")).resolves.toBe("saved");
    expect(calls).toEqual([{ activationId: ACTIVATION, entryId: SAVE_ENTRY, args: [2, "x"] }]);
    expect(thrown(() => binding.resolveCrossHost(`cross-host:${MAIN}#other`))).toMatchObject({
      code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
      reason: "binding-missing",
    });
  });
});
