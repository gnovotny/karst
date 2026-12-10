// @vitest-environment jsdom
/**
 * A live program client mount follows a
 * source edit instead of resetting, through the real boot, the real prepared
 * patch reveal and the production mount, binding and adapter.
 *
 * - An edit outside the mount's roster: the mount rebinds to the successor
 *   image; program DOM nodes, signals and live resolves stay.
 * - An edit of a roster entry slot (`Label`): the installed component the
 *   program renders is a native root of its own, so the application patch's
 *   in-place swap and signal continuity reach it exactly as they reach a
 *   native `Dynamic` Label: the host node is kept, the signal is carried, an
 *   added signal is reported reset in the application's continuity report,
 *   and the program prop getters it reads during the reveal resolve.
 * - An edit of a roster module scope (`src/state.ts`): the scope re-runs and
 *   recreates its signal; the program declarations reading it re-evaluate, so
 *   no program computation keeps the superseded signal.
 * - Stops, each with a code: an unqualified verdict, a cold replacement, a
 *   successor whose reveal fails after the rebind, and a signal without a
 *   successor (a live apply; the loader side is in `patch-loader.test.ts`).
 *
 * Bodies are hand-written in the shape the compiler emits (`_$origin` around
 * each tagged `createSignal`) and the signal plans are hand-built, as
 * `signal-continuity-install.test.tsx` explains: client-runtime cannot derive
 * a plan. JSX here compiles to the stable-host template path.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { Dynamic } from "@solidjs/web";
import { createSignal, flush, getOwner, resetErrorHalt, untrack, type Component } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import type {
  ProgramClientImagePort,
  ProgramClientImageSuccessor,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  mountProgramClient,
  type ProgramClientMount,
  type ProgramClientMountInput,
} from "@karst/client-runtime/program-client-mount";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  type AuthoredSiteAddress,
  type PatchManifest,
  type ReleaseImageId,
  type RevisionManifest,
  type SignalOriginV1,
  type SlotId,
} from "@karst/atlas";

import { moduleScopeBindingName, moduleScopeSlot } from "../../src/image-shared/module-scope-slot";
import {
  bootClientRevision,
  installedClientImage,
  resetBootState,
  type ClientBootPorts,
} from "../../src/image/boot";
import { childOwnerKeys, resetChildOwners } from "../../src/image/child-owner";
import { Program } from "../../src/image/program";
import { installProgramHost, type ProgramMountStatus } from "../../src/image/program-host";
import {
  currentClient,
  installClientExecution,
  type ClientExecutionContext,
} from "../../src/image/install";
import {
  clientHostDiagnostic,
  installedClientImagePort,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import { liveSignalOrigins } from "../../src/image/signal-origin";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import { clearStableHosts } from "../../src/image/stable-host";
import * as backend from "../../src/image/web-backend";
import { programClientSuccessorFor } from "./fixtures/program-client-successor";

// ── Identities ───────────────────────────────────────────────────────────────

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const b3 = (digit: string): string => `b3:${hex(digit)}`;
const V3 = asReleaseImageId(b3("3"));
const V4 = asReleaseImageId(b3("4"));
const V5 = asReleaseImageId(b3("5"));
const PROJECT_ID = `npr2_b3:${hex("8")}` as const;
const ROSTER = `b3:${hex("6")}` as const;
const LIBRARY_REF = { url: clientModuleUrl(b3("a")), hash: b3("a") };
const COLD_REF = { url: clientModuleUrl(b3("b")), hash: b3("b") };
const DELTA_REF = { url: clientModuleUrl(b3("c")), hash: b3("c") };

const APP = "app/main.tsx#App" as SlotId;
const OTHER = "app/main.tsx#Other" as SlotId;
const LABEL = "src/Label.tsx#Label" as SlotId;
const STATE = moduleScopeSlot("src/state.ts");
const MAIN = "karst-programs/demo/Main.tsx";

/** The served library module: `@solidjs/web` and `solid-js` star-exported together. */
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;

// ── The application, as the compiler lays it out ─────────────────────────────

/** Source the program assembly resolves the roster against; the store below matches it. */
const APP_SOURCE: Readonly<Record<string, string>> = Object.freeze({
  "src/Label.tsx": `export function Label(props: { label?: string }) { return <b class="label">{props.label}</b>; }\n`,
  "src/state.ts": `import { createSignal } from "solid-js";\nexport const [tick, setTick] = createSignal(0);\n`,
});

/** Every value a Label body read first, oldest first: `label|n`. */
let labelReads: string[] = [];
/** The Label signal setters, in creation order. */
let labelSetters: ((value: number) => void)[] = [];
let appOwner: unknown;

const key = (name: string): string => moduleScopeBindingName("src/state.ts", name);

/** `src/state.ts`: one module scope whose signal the scope body creates, so a re-run recreates it. */
function stateScope(initial: number) {
  return () => {
    const [tick, setTick] = createSignal(initial);
    return { [key("tick")]: tick, [key("setTick")]: setTick };
  };
}

/**
 * `Label`'s bodies clone their host through the client's stable-host wrapper
 * (`web-backend.ts`), as a compiled module linked to the served library does.
 */
function labelV1(client: ClientExecutionContext) {
  const hostTemplate = backend.template(`<b class="label"></b>`);
  return (props: { label?: string }) => {
    const [n, setN] = client._$origin(LABEL, "o0", createSignal(0));
    labelSetters.push(setN as (value: number) => void);
    labelReads.push(`${untrack(() => props.label)}|${untrack(n)}`);
    const host = hostTemplate() as HTMLElement;
    backend.insert(host, () => `${props.label} v1 ${n()}`);
    return host;
  };
}

/** Keeps `o0` and adds `o1`, which the plan reports reset. */
function labelV2(client: ClientExecutionContext) {
  const hostTemplate = backend.template(`<b class="label"></b>`);
  return (props: { label?: string }) => {
    const [n, setN] = client._$origin(LABEL, "o0", createSignal(0));
    const [extra] = client._$origin(LABEL, "o1", createSignal("fresh"));
    labelSetters.push(setN as (value: number) => void);
    labelReads.push(`${untrack(() => props.label)}|${untrack(n)}`);
    const host = hostTemplate() as HTMLElement;
    backend.insert(host, () => `${props.label} v2 ${n()} ${extra()}`);
    return host;
  };
}

const other = (text: string) => () => <i id="other-text">{text}</i>;

function cold(client: ClientExecutionContext): void {
  client._$define(STATE, stateScope(0));
  client._$define(LABEL, labelV1(client));
  client._$define(OTHER, other("other v1"));
  client._$define(APP, () => {
    appOwner = getOwner();
    const Label = client._$ref(LABEL) as Component<{ label?: string }>;
    const Other = client._$ref(OTHER) as Component;
    return (
      <main>
        <section id="native">
          <Dynamic component={Label} label="n" />
        </section>
        <section id="other">
          <Other />
        </section>
        <section id="program" />
      </main>
    );
  });
}

// ── Manifests and plans ──────────────────────────────────────────────────────

function sourceTarget(seq: number) {
  return certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "rebind", walEpoch: "rebind-v1", seq, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${hex("4")}`,
    acceptedTransitionId: `apt3_b3:${hex("5")}`,
    ...(seq === 0 ? {} : { correspondenceId: `pci1_b3:${hex("7")}` as const }),
    rosterId: ROSTER,
  });
}

function labelAddress(siteId: string): AuthoredSiteAddress {
  return {
    rosterId: ROSTER,
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/Label.tsx", localName: "Label" },
      },
      siteId,
    },
  };
}

function labelOrigin(id: string, predecessor: SignalOriginV1["predecessor"]): SignalOriginV1 {
  return {
    originId: id,
    declarationSlot: LABEL,
    declaration: labelAddress(id === "o0" ? "s1" : "s2"),
    fingerprint: b3("9") as SignalOriginV1["fingerprint"],
    transferable: true,
    predecessor,
  };
}

const PRESERVED_O0 = labelOrigin("o0", {
  kind: "preserved",
  originId: "o0",
  declarationSlot: LABEL,
});
const ADDED_O1 = labelOrigin("o1", { kind: "none", reason: "unmatched-target" });

function certification(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
  origins: readonly SignalOriginV1[],
) {
  const target = sourceTarget(predecessorImageId === null ? 0 : 1);
  return {
    sourceTarget: target,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget: target,
      imageId,
      predecessorImageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: runtimeSignalPlanV1({
      revision: 1,
      sourceTarget: target,
      imageId,
      predecessorImageId,
      origins,
      links: [],
      untagged: [],
      moves: [],
    }),
  };
}

function coldManifest(imageId: ReleaseImageId = V3): RevisionManifest {
  return {
    imageId,
    compilerExecutionId: imageId,
    projectId: PROJECT_ID,
    library: [LIBRARY_REF],
    cold: COLD_REF,
    entry: APP,
    ecosystemTouched: [],
    ...certification(imageId, null, [
      labelOrigin("o0", { kind: "none", reason: "unmatched-target" }),
    ]),
  };
}

function patchManifest(
  slot: SlotId,
  origins: readonly SignalOriginV1[] = [PRESERVED_O0],
): PatchManifest {
  return admitPatchManifest({
    imageId: V4,
    compilerExecutionId: V4,
    projectId: PROJECT_ID,
    library: [LIBRARY_REF],
    cold: COLD_REF,
    entry: APP,
    ecosystemTouched: [],
    predecessorImageId: V3,
    deltas: [{ slot, url: DELTA_REF.url, hash: DELTA_REF.hash }],
    removed: [],
    ...certification(V4, V3, origins),
  });
}

// ── Ports ────────────────────────────────────────────────────────────────────

interface Ports extends ClientBootPorts {
  readonly host: HTMLElement;
  readonly reports: Parameters<ClientBootPorts["report"]>[0][];
}

function makePorts(
  delta: (client: ClientExecutionContext) => void,
  initial: (client: ClientExecutionContext) => void = cold,
): Ports {
  const modules: Record<string, unknown> = {
    [LIBRARY_REF.url]: LIBRARY,
    [COLD_REF.url]: { default: initial },
    [DELTA_REF.url]: { default: delta },
  };
  const host = document.createElement("div");
  document.body.append(host);
  const reports: Parameters<ClientBootPorts["report"]>[0][] = [];
  return {
    host,
    reports,
    mount: host,
    moduleBroker: Object.freeze({
      importServed: async (ref: { readonly url: string }) => {
        if (!(ref.url in modules)) throw new Error(`missing module ${ref.url}`);
        return modules[ref.url];
      },
      importAuthored: async () => {
        throw new Error("no authored dynamic import table in this harness");
      },
    }) as ClientBootPorts["moduleBroker"],
    report: (diagnostic) => {
      reports.push(diagnostic);
    },
    invocation: createInvocationTransportPort(async () => {
      throw new Error("no invocation in this harness");
    }),
  };
}

// ── The program ──────────────────────────────────────────────────────

/**
 * `Main` reads no import, so it never re-runs; `Ticker` reads `tick` directly
 * and through `heldTick`, a module `const` holding the accessor; `Labelled`
 * renders the installed `Label` with a prop getter that reads `tick`.
 */
const PROGRAM = `import { createSignal } from "solid-js";
import { Label } from "../../src/Label";
import { tick } from "../../src/state";

const heldTick = tick;

function Ticker() {
  return <p id="tick">{"tick " + tick() + " held " + heldTick()}</p>;
}

function Labelled() {
  return <Label label={"m" + tick()} />;
}

export function Main() {
  const [local, setLocal] = createSignal(0);
  return (
    <div>
      <button id="bump" onClick={() => setLocal(local() + 1)}>bump</button>
      <p id="local">{"local " + local()}</p>
      <Ticker />
      <Labelled />
    </div>
  );
}
`;

interface Mounted {
  readonly mount: ProgramClientMount;
  readonly container: HTMLElement;
  readonly failures: ClientInterpreterFailure[];
  readonly rebound: string[];
}

async function mountProgram(
  ports: Ports,
  over: Partial<ProgramClientMountInput> = {},
  program = PROGRAM,
): Promise<Mounted> {
  const container = ports.host.querySelector("#program") as HTMLElement;
  const failures: ClientInterpreterFailure[] = [];
  const rebound: string[] = [];
  const { bytes } = await programClientSuccessorFor({
    libraryId: LIBRARY_REF.hash,
    app: APP_SOURCE,
    programPath: MAIN,
    program,
    image: V3,
  });
  const result = await mountProgramClient(bytes, {
    image: installedClientImagePort,
    container,
    owner: appOwner,
    entryId: `client:${MAIN}#Main`,
    onFailure: (failure) => {
      failures.push(failure);
    },
    qualifiedFor: () => true,
    onRebound: (imageId) => {
      rebound.push(imageId);
    },
    ...over,
  });
  if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
  flush();
  return { mount: result.mount, container, failures, rebound };
}

async function boot(
  delta: (client: ClientExecutionContext) => void,
  initial?: (client: ClientExecutionContext) => void,
): Promise<Ports> {
  const ports = makePorts(delta, initial);
  await bootClientRevision(coldManifest(), ports);
  flush();
  return ports;
}

/** Prepare and commit a patch through the real boot, then let the mount settle. */
async function reveal(
  ports: Ports,
  manifest: PatchManifest,
): Promise<{
  readonly thrown: unknown;
  readonly handle: Awaited<ReturnType<typeof bootClientRevision.applyPatch>>;
}> {
  const handle = await bootClientRevision.applyPatch(manifest, ports);
  let thrown: unknown;
  try {
    handle.commit();
  } catch (error) {
    thrown = error;
  }
  flush();
  await microtask();
  flush();
  return { thrown, handle };
}

const microtask = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));

/** The application's current `setTick`, read from the live scope record as application code would. */
function appSetTick(value: number): void {
  const store = installedClientImage()!.installation;
  const resolution = resolveClientImageExport(store, "src/state.ts", "setTick");
  if (resolution.status !== "scope") throw new Error("setTick is not a scope binding");
  (resolution.read() as (next: number) => void)(value);
  flush();
}

const text = (root: ParentNode, selector: string): string | null | undefined =>
  root.querySelector(selector)?.textContent;

function click(root: ParentNode, selector: string): void {
  (root.querySelector(selector) as HTMLButtonElement).click();
  flush();
}

afterEach(() => {
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  clearStableHosts();
  resetChildOwners();
  flush();
  document.body.replaceChildren();
  labelReads = [];
  labelSetters = [];
  appOwner = undefined;
});

// ── Cases ────────────────────────────────────────────────────────────────────

describe("Program client mount rebinds across source edits", () => {
  it("an edit outside the roster keeps the program DOM, signals and live resolves; the mount reports the successor", async () => {
    const ports = await boot((client) => client._$define(OTHER, other("other v2")));
    const { mount, container, failures, rebound } = await mountProgram(ports);
    click(container, "#bump");
    click(container, "#bump");
    const nodes = ["#bump", "#local", "#tick", "b.label"].map((selector) =>
      container.querySelector(selector),
    );
    expect(text(container, "#local")).toBe("local 2");
    expect(text(container, "#tick")).toBe("tick 0 held 0");

    const { thrown } = await reveal(ports, patchManifest(OTHER));
    expect(thrown).toBeUndefined();
    expect(text(ports.host, "#other-text")).toBe("other v2");
    // Nothing of the program tree re-ran or was replaced.
    expect(
      ["#bump", "#local", "#tick", "b.label"].map((selector) => container.querySelector(selector)),
    ).toEqual(nodes);
    expect(text(container, "#local")).toBe("local 2");
    click(container, "#bump");
    expect(text(container, "#local")).toBe("local 3");
    // Resolves stay live against the successor image.
    appSetTick(4);
    expect(text(container, "#tick")).toBe("tick 4 held 4");
    expect(text(container, "b.label")).toBe("m4 v1 0");
    expect(mount.releaseImageId).toBe(V4);
    expect(mount.lastRebind).toEqual({ releaseImageId: V4, touched: [], affected: [], resets: [] });
    expect(rebound).toEqual([V4]);
    expect(failures).toEqual([]);
    expect(installedClientImage()).toMatchObject({ releaseImageId: V4, revealGeneration: 1 });
  });

  it("an edited roster entry reaches the installed component as it reaches a native Dynamic one", async () => {
    const ports = await boot((client) => client._$define(LABEL, labelV2(client)));
    const { mount, container, failures, rebound } = await mountProgram(ports);
    const native = ports.host.querySelector("#native b.label")!;
    const program = container.querySelector("b.label")!;
    expect(native.textContent).toBe("n v1 0");
    expect(program.textContent).toBe("m0 v1 0");
    // One setter per root: the native Label first (the app rendered it), then the program one.
    expect(labelSetters).toHaveLength(2);
    labelSetters[0]!(3);
    labelSetters[1]!(5);
    flush();
    labelReads = [];

    const { thrown, handle } = await reveal(ports, patchManifest(LABEL, [PRESERVED_O0, ADDED_O1]));
    expect(thrown).toBeUndefined();
    // Stable hosts, carried signals (each in its own root), the new body and the added signal.
    expect(ports.host.querySelector("#native b.label")).toBe(native);
    expect(container.querySelector("b.label")).toBe(program);
    expect(native.textContent).toBe("n v2 3 fresh");
    expect(program.textContent).toBe("m0 v2 5 fresh");
    // The program prop getter ran inside the reveal, before the successor image committed.
    expect(labelReads.sort()).toEqual(["m0|5", "n|3"]);
    const continuity = handle.continuity?.();
    expect(continuity?.transferred).toBe(2);
    expect(continuity?.totalResets).toBe(2);
    expect(continuity?.resets.map((row) => [row.declaration.ref.siteId, row.reason])).toEqual([
      ["s2", "unmatched-target"],
      ["s2", "unmatched-target"],
    ]);
    // No host collision, no refusal into the application patch; the two Labels live in two
    // distinct native roots, both started by the Label declaration's bare mount.
    expect(ports.reports.map((report) => report.code)).not.toContain(
      "KST_SITE_IDENTITY_CORRESPONDENCE_INVALID",
    );
    const labelOrigins = [...liveSignalOrigins(installedClientImage()!.installation).values()]
      .flatMap((origins) => [...origins])
      .filter((origin) => origin.declarationSlot === LABEL && origin.originId === "o0");
    expect(labelOrigins.map((origin) => origin.rootDeclaration)).toEqual([LABEL, LABEL]);
    expect(new Set(labelOrigins.map((origin) => origin.rootKey)).size).toBe(2);
    expect(labelOrigins.every((origin) => origin.rootKey.length > 0)).toBe(true);
    expect(mount.releaseImageId).toBe(V4);
    expect(mount.lastRebind).toEqual({
      releaseImageId: V4,
      touched: [{ modulePath: MAIN, localName: "Label", kind: "entry" }],
      affected: [],
      resets: [],
    });
    expect(rebound).toEqual([V4]);
    expect(failures).toEqual([]);
    // The program Label still reads the live import through its prop getter.
    appSetTick(2);
    expect(program.textContent).toBe("m2 v2 5 fresh");
  });

  it("an edited roster module scope re-evaluates its program readers, so no computation keeps the old signal", async () => {
    const ports = await boot((client) => client._$define(STATE, stateScope(7)));
    const { mount, container, failures, rebound } = await mountProgram(ports);
    click(container, "#bump");
    const bump = container.querySelector("#bump");
    appSetTick(1);
    expect(text(container, "#tick")).toBe("tick 1 held 1");

    const { thrown } = await reveal(ports, patchManifest(STATE));
    expect(thrown).toBeUndefined();
    // The scope re-ran with a new signal (initial 7): every reader shows it, the held const included.
    expect(text(container, "#tick")).toBe("tick 7 held 7");
    expect(text(container, "b.label")).toBe("m7 v1 0");
    // `Main` reads no import: it did not re-run.
    expect(container.querySelector("#bump")).toBe(bump);
    expect(text(container, "#local")).toBe("local 1");
    // The application's new setter reaches the program UI: nothing is subscribed to the old signal.
    appSetTick(9);
    expect(text(container, "#tick")).toBe("tick 9 held 9");
    expect(text(container, "b.label")).toBe("m9 v1 0");
    expect(mount.lastRebind?.touched).toEqual([
      { modulePath: MAIN, localName: "tick", kind: "scope" },
    ]);
    expect(mount.lastRebind?.affected).toEqual(
      expect.arrayContaining([
        { modulePath: MAIN, localName: "heldTick" },
        { modulePath: MAIN, localName: "Ticker" },
        { modulePath: MAIN, localName: "Labelled" },
      ]),
    );
    expect(mount.lastRebind?.affected).not.toContainEqual({ modulePath: MAIN, localName: "Main" });
    // `Labelled` re-ran: the installed `Label` it renders started a fresh native root, reported reset.
    expect(mount.lastRebind?.resets).toEqual([
      {
        declaration: `${MAIN}#Labelled`,
        index: 0,
        binding: "Label",
        primitive: "installed-component",
        derived: false,
        code: "KST_CLIENT_STATE_RESET",
        repair: {
          id: "inspect-state-reset",
          params: { declaration: `${MAIN}#Labelled`, primitive: "installed-component", index: 0 },
        },
      },
    ]);
    expect(rebound).toEqual([V4]);
    expect(failures).toEqual([]);
  });
});

describe("Program client mount stops across source edits it cannot follow", () => {
  function imageFailure(reason: string, bound: string, installed: string | null) {
    return {
      diagnostic: {
        code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        fault: "system",
        reason,
        repair: {
          id: "readmit-program",
          params: { reason, boundReleaseImageId: bound, installedReleaseImageId: installed },
        },
      },
    };
  }

  it("an unqualified verdict stops the mount at the reveal", async () => {
    const ports = await boot((client) => client._$define(OTHER, other("other v2")));
    const seen: string[] = [];
    const { mount, container, failures, rebound } = await mountProgram(ports, {
      qualifiedFor: (imageId) => {
        seen.push(imageId);
        return false;
      },
    });
    const { thrown } = await reveal(ports, patchManifest(OTHER));
    expect(thrown).toBeUndefined();
    expect(seen).toEqual([V4]);
    expect(container.innerHTML).toBe("");
    expect(failures).toMatchObject([imageFailure("rebind-unqualified", V3, V4)]);
    expect(mount.releaseImageId).toBe(V3);
    expect(rebound).toEqual([]);
    expect(text(ports.host, "#other-text")).toBe("other v2");
  });

  it("a cold replacement stops the mount: no successor to follow", async () => {
    const ports = await boot((client) => client._$define(OTHER, other("other v2")));
    const { container, failures } = await mountProgram(ports);
    await bootClientRevision(coldManifest(V5), ports);
    await microtask();
    expect(container.innerHTML).toBe("");
    expect(ports.host.querySelector("#tick")).toBeNull();
    // Reported at a microtask while the replacement boots, so nothing is exactly installed yet.
    expect(failures).toMatchObject([imageFailure("image-superseded", V3, null)]);
  });

  it("a successor whose reveal fails after the rebind stops the mount; the application rolls back", async () => {
    const boom = new Error("successor Label threw");
    const ports = await boot((client) =>
      client._$define(LABEL, () => {
        throw boom;
      }),
    );
    const { container, failures, rebound } = await mountProgram(ports);
    const { thrown } = await reveal(ports, patchManifest(LABEL));
    expect(thrown).toBeDefined();
    // The application restored its last-good Label; the program mount stopped with a code.
    expect(text(ports.host, "#native b.label")).toBe("n v1 0");
    // The restored predecessor is installed again; the mount stopped regardless.
    expect(installedClientImage()?.releaseImageId).toBe(V3);
    expect(container.innerHTML).toBe("");
    expect(failures).toMatchObject([imageFailure("rebind-failed", V4, V3)]);
    expect(rebound).toEqual([]);
  });

  it("a successor no program reader can call fails the reveal and stops the mount once", async () => {
    // The successor scope exports a `tick` no reader can call. The native Label's render effect
    // reads the program's prop first (rc.21's effect order) and its error reaches the patch
    // transaction: the reveal fails and rolls back, and the followed mount stops at settlement.
    const ports = await boot((client) =>
      client._$define(STATE, () => ({ [key("tick")]: 5, [key("setTick")]: () => undefined })),
    );
    const { container, failures, rebound } = await mountProgram(ports);
    const { thrown } = await reveal(ports, patchManifest(STATE));
    expect(thrown).toMatchObject({
      code: "KST_ACTIVATION_TRANSACTION_FAILED",
      params: { phase: "apply" },
    });
    await microtask();
    await microtask();
    expect(container.innerHTML).toBe("");
    expect(failures.map((failure) => [failure.diagnostic.code, failure.diagnostic.reason])).toEqual(
      [["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", "rebind-failed"]],
    );
    expect(rebound).toEqual([]);
  });

  it("a refresh that throws past its own failure paths stops the mount once", async () => {
    // No native component reads `tick` here, so the reveal commits. The refresh's re-runs throw at
    // the program's own reader, and so does its revert, which re-runs the same reader.
    const ports = await boot((client) =>
      client._$define(STATE, () => ({ [key("tick")]: 5, [key("setTick")]: () => undefined })),
    );
    const { container, failures, rebound } = await mountProgram(
      ports,
      {},
      `import { tick } from "../../src/state";
export function Main() {
  return <p id="tick">{"tick " + tick()}</p>;
}
`,
    );
    expect(text(container, "#tick")).toBe("tick 0");
    const { thrown } = await reveal(ports, patchManifest(STATE));
    expect(thrown).toBeUndefined();
    await microtask();
    await microtask();
    expect(container.innerHTML).toBe("");
    expect(failures.map((failure) => [failure.diagnostic.code, failure.diagnostic.reason])).toEqual(
      [["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", "rebind-failed"]],
    );
    expect(rebound).toEqual([]);
  });
});

describe("Program client mount: a supersession signal without a successor", () => {
  it("stops even when qualified: a live apply carries no slot set to follow", async () => {
    const store = installClientExecution();
    try {
      store._$define(STATE, stateScope(0));
      store._$define(LABEL, labelV1(store));
      let current: ProgramClientInstalledImage | undefined = {
        releaseImageId: V3,
        installation: store,
        revealGeneration: 0,
        libraryId: LIBRARY_REF.hash,
        library: LIBRARY,
      };
      const listeners: ((successor?: undefined) => void)[] = [];
      const port: ProgramClientImagePort = {
        current: () => current,
        resolveExport: (installation, modulePath, exportName) =>
          resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
        onSuperseded: (_installation, listener) => {
          listeners.push(listener);
          return () => undefined;
        },
        hostDiagnostic: clientHostDiagnostic,
      };
      const container = document.createElement("section");
      document.body.append(container);
      const failures: ClientInterpreterFailure[] = [];
      const { bytes } = await programClientSuccessorFor({
        libraryId: LIBRARY_REF.hash,
        app: APP_SOURCE,
        programPath: MAIN,
        program: PROGRAM,
        image: V3,
      });
      const result = await mountProgramClient(bytes, {
        image: port,
        container,
        entryId: `client:${MAIN}#Main`,
        onFailure: (failure) => {
          failures.push(failure);
        },
        qualifiedFor: () => true,
      });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      flush();
      expect(text(container, "#tick")).toBe("tick 0 held 0");
      current = { ...current!, revealGeneration: 1 };
      for (const listener of listeners.splice(0)) listener();
      current = undefined;
      expect(container.innerHTML).toBe("");
      await microtask();
      expect(failures).toMatchObject([imageFailure("image-superseded", V3, null)]);
    } finally {
      store.dispose();
    }
  });

  function imageFailure(reason: string, bound: string, installed: string | null) {
    return {
      diagnostic: {
        code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        reason,
        repair: {
          params: { reason, boundReleaseImageId: bound, installedReleaseImageId: installed },
        },
      },
    };
  }
});

describe("Program client mount: follow edge cases", () => {
  const R = `mpr1_b3:${"c".repeat(32)}` as const;
  const T = `mpr1_b3:${"d".repeat(32)}` as const;

  /** An installation whose reveals the test drives: each fires the signal, then installs its image. */
  function drivenImage() {
    const store = installClientExecution();
    store._$define(STATE, stateScope(0));
    store._$define(LABEL, labelV1(store));
    let current: ProgramClientInstalledImage = {
      releaseImageId: V3,
      installation: store,
      revealGeneration: 0,
      libraryId: LIBRARY_REF.hash,
      library: LIBRARY,
    };
    let listeners: ((successor?: ProgramClientImageSuccessor) => void)[] = [];
    const port: ProgramClientImagePort = {
      current: () => current,
      resolveExport: (installation, modulePath, exportName) =>
        resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
      onSuperseded: (_installation, listener) => {
        listeners.push(listener);
        return () => {
          listeners = listeners.filter((candidate) => candidate !== listener);
        };
      },
      hostDiagnostic: clientHostDiagnostic,
    };
    return {
      store,
      port,
      reveal(imageId: ReleaseImageId, changedSlots: readonly SlotId[]): void {
        const generation = current.revealGeneration + 1;
        const fired = listeners;
        listeners = [];
        for (const listener of fired)
          listener({ imageId, generation, changedSlots: new Set(changedSlots) });
        current = { ...current, releaseImageId: imageId, revealGeneration: generation };
      },
    };
  }

  async function mountDriven(
    image: ReturnType<typeof drivenImage>,
    over: Partial<ProgramClientMountInput> = {},
  ) {
    const container = document.createElement("section");
    document.body.append(container);
    const failures: ClientInterpreterFailure[] = [];
    const rebound: string[] = [];
    const { bytes } = await programClientSuccessorFor({
      libraryId: LIBRARY_REF.hash,
      app: APP_SOURCE,
      programPath: MAIN,
      program: PROGRAM,
      image: V3,
      programRevisionId: R,
    });
    const result = await mountProgramClient(bytes, {
      image: image.port,
      container,
      entryId: `client:${MAIN}#Main`,
      onFailure: (failure) => {
        failures.push(failure);
      },
      qualifiedFor: () => true,
      onRebound: (imageId) => {
        rebound.push(imageId);
      },
      ...over,
    });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    flush();
    return { mount: result.mount, container, failures, rebound };
  }

  it("two followed reveals before the mount settles accumulate their touched rows and settle once, on the last", async () => {
    const image = drivenImage();
    try {
      const verdicts: [string, string][] = [];
      const rebinding: string[] = [];
      const { mount, container, failures, rebound } = await mountDriven(image, {
        qualifiedFor: (imageId, programRevisionId) => {
          verdicts.push([imageId, programRevisionId]);
          return true;
        },
        onRebinding: (imageId) => {
          rebinding.push(imageId);
        },
      });
      image.reveal(V4, [STATE]);
      image.reveal(V5, [LABEL]);
      // Each follow is announced synchronously, in its signal, before any refresh runs.
      expect(rebinding).toEqual([V4, V5]);
      expect(mount.lastRebind).toBeUndefined();
      // Each verdict is asked for the revision the mount runs.
      expect(verdicts).toEqual([
        [V4, R],
        [V5, R],
      ]);
      await microtask();
      flush();
      expect(rebound).toEqual([V5]);
      expect(mount.releaseImageId).toBe(V5);
      expect(mount.lastRebind?.touched).toEqual([
        { modulePath: MAIN, localName: "tick", kind: "scope" },
        { modulePath: MAIN, localName: "Label", kind: "entry" },
      ]);
      expect(text(container, "#tick")).toBe("tick 0 held 0");
      expect(failures).toEqual([]);
    } finally {
      image.store.dispose();
    }
  });

  it("a reveal the mount follows while an update qualifies refuses the update; the mount keeps running", async () => {
    const image = drivenImage();
    try {
      const { mount, container, failures, rebound } = await mountDriven(image);
      const { bytes } = await programClientSuccessorFor({
        libraryId: LIBRARY_REF.hash,
        app: APP_SOURCE,
        programPath: MAIN,
        program: PROGRAM.replace(`"tick " + tick()`, `"TICK " + tick()`),
        image: V3,
        programRevisionId: T,
        predecessorProgramRevisionId: R,
      });
      const pending = mount.update(bytes);
      // The update has bound its target and is qualifying it in the page.
      await microtask();
      await microtask();
      image.reveal(V4, []);
      const result = await pending;
      expect(result).toMatchObject({
        ok: false,
        revisionId: R,
        diagnostics: [{ reason: "image-mismatch" }],
      });
      expect(mount.programRevisionId).toBe(R);
      await microtask();
      flush();
      expect(rebound).toEqual([V4]);
      expect(text(container, "#tick")).toBe("tick 0 held 0");
      expect(failures).toEqual([]);
    } finally {
      image.store.dispose();
    }
  });

  it("after following an edit outside the roster, an update issued for the successor image applies in place; a roster change still refuses", async () => {
    const image = drivenImage();
    try {
      const { mount, container, failures, rebound } = await mountDriven(image);
      click(container, "#bump");
      image.reveal(V4, []);
      await microtask();
      flush();
      expect(rebound).toEqual([V4]);
      // The target's roster rows name V4 and its partition digest; the running rows name V3.
      const { bytes } = await programClientSuccessorFor({
        libraryId: LIBRARY_REF.hash,
        app: APP_SOURCE,
        programPath: MAIN,
        program: PROGRAM.replace(`"tick " + tick()`, `"TICK " + tick()`),
        image: V4,
        programRevisionId: T,
        predecessorProgramRevisionId: R,
      });
      const result = await mount.update(bytes);
      expect(result).toMatchObject({ ok: true, revisionId: T });
      flush();
      expect(mount.programRevisionId).toBe(T);
      expect(text(container, "#tick")).toBe("TICK 0 held 0");
      expect(text(container, "#local")).toBe("local 1");
      // The running external cells still read the live application export.
      const setTick = resolveClientImageExport(image.store, "src/state.ts", "setTick");
      if (setTick.status !== "scope") throw new Error("setTick is not a scope binding");
      (setTick.read() as (next: number) => void)(3);
      flush();
      expect(text(container, "#tick")).toBe("TICK 3 held 3");

      const roster = await mount.update(
        (
          await programClientSuccessorFor({
            libraryId: LIBRARY_REF.hash,
            app: APP_SOURCE,
            programPath: MAIN,
            program: PROGRAM.replace(
              `import { tick } from "../../src/state";`,
              `import { tick, setTick } from "../../src/state";`,
            ).replace(`setLocal(local() + 1)`, `setTick(local() + 1)`),
            image: V4,
            programRevisionId: `mpr1_b3:${"e".repeat(32)}`,
          })
        ).bytes,
      );
      expect(roster).toMatchObject({
        ok: false,
        revisionId: T,
        diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE", reason: "roster-changed" }],
      });
      expect(failures).toEqual([]);
    } finally {
      image.store.dispose();
    }
  });

  it("a follow that throws stops the mount with one coded stop", async () => {
    const image = drivenImage();
    try {
      const { container, failures, rebound } = await mountDriven(image, {
        onRebinding: () => {
          throw new Error("controller");
        },
      });
      image.reveal(V4, []);
      expect(container.innerHTML).toBe("");
      await microtask();
      expect(
        failures.map((failure) => [failure.diagnostic.code, failure.diagnostic.reason]),
      ).toEqual([["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", "rebind-failed"]]);
      expect(rebound).toEqual([]);
    } finally {
      image.store.dispose();
    }
  });

  it("a reverted update reports the installed components its revert restarted", async () => {
    const image = drivenImage();
    try {
      const { mount, container, failures } = await mountDriven(image);
      const { bytes } = await programClientSuccessorFor({
        libraryId: LIBRARY_REF.hash,
        app: APP_SOURCE,
        programPath: MAIN,
        program: PROGRAM.replace(
          `function Labelled() {\n`,
          `function Labelled() {\n  if (tick() >= 0) throw new Error("labelled T");\n`,
        ),
        image: V3,
        programRevisionId: T,
        predecessorProgramRevisionId: R,
      });
      const result = await mount.update(bytes);
      expect(result).toMatchObject({
        ok: false,
        revisionId: R,
        diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED", reason: "component-failed" }],
      });
      // The revert re-ran `Labelled` with the running body: its installed `Label` started afresh.
      expect(result.ok === false && result.resets).toEqual([
        {
          declaration: `${MAIN}#Labelled`,
          index: 0,
          binding: "Label",
          primitive: "installed-component",
          derived: false,
          code: "KST_CLIENT_STATE_RESET",
          repair: {
            id: "inspect-state-reset",
            params: { declaration: `${MAIN}#Labelled`, primitive: "installed-component", index: 0 },
          },
        },
      ]);
      expect(text(container, "b.label")).toBe("m0 v1 0");
      await microtask();
      expect(failures).toEqual([]);
    } finally {
      image.store.dispose();
    }
  });
});

// ── A lifted <Program> whose placing application body re-runs ──

/** A counter program: its component-local signal is the state an application edit must carry. */
const COUNTER_PROGRAM = `import { createSignal } from "solid-js";
export function Main() {
  const [count, setCount] = createSignal(0);
  return <button id="mcount" onClick={() => setCount(count() + 1)}>{"count " + count()}</button>;
}
`;

/** The compiled ESM `App` (no signals): `<section id="program"><Program id={programId} /></section>`. */
function liftedApp(client: ClientExecutionContext) {
  const sites = { s1: { id: "s1", nfId: "n-s1", decl: "App", span: [1, 0, 1, 40] } } as never;
  client._$sites(APP, sites);
  client._$define(APP, () => {
    appOwner = getOwner();
    const At = client._$at(
      Program as never,
      (sites as Record<string, never>).s1,
      "site",
    ) as Component<Record<string, unknown>>;
    return (
      <main>
        <section id="program">
          <At
            id="counter"
            entry={`client:${MAIN}#Main`}
            __karstProgramSite={{
              container: {
                kind: "declaration",
                declaration: { scope: "module", modulePath: "app/main.tsx", localName: "App" },
              },
              siteId: "s1",
            }}
          />
        </section>
      </main>
    );
  });
}

const RUNNING_STATUS: ProgramMountStatus = Object.freeze({
  phase: "running",
  settledHead: null,
  compatibility: "eligible",
  runningRevision: null,
  streaming: false,
  error: null,
  resetSignals: Object.freeze([]),
});

/** One page host for this file: each request mounts the production program client runtime. */
const liftedMounts: Array<{
  container: Element;
  disposed: boolean;
  mount?: ProgramClientMount;
  failures: ClientInterpreterFailure[];
}> = [];
let liftedBytes: Uint8Array | undefined;
let liftedHostInstalled = false;
function installLiftedHost(): void {
  liftedMounts.length = 0;
  if (liftedHostInstalled) return;
  liftedHostInstalled = true;
  installProgramHost({
    mount(request) {
      const row: (typeof liftedMounts)[number] = {
        container: request.container,
        disposed: false,
        failures: [],
      };
      liftedMounts.push(row);
      // The page host opens a mount against the installed image, which the boot installs after
      // its first render.
      const installed = async (): Promise<void> => {
        while (installedClientImagePort.current() === undefined) await microtask();
      };
      void installed()
        .then(() =>
          mountProgramClient(liftedBytes!, {
            image: installedClientImagePort,
            container: request.container,
            owner: request.owner,
            ...(request.entryId === undefined ? {} : { entryId: request.entryId }),
            onFailure: (failure) => {
              row.failures.push(failure);
            },
            qualifiedFor: () => true,
          }),
        )
        .then((result) => {
          if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
          if (row.disposed) result.mount.dispose();
          else row.mount = result.mount;
        });
      return {
        status: () => RUNNING_STATUS,
        subscribe: () => () => undefined,
        dispose() {
          row.disposed = true;
          row.mount?.dispose();
        },
      };
    },
  });
}

describe("a lifted Program across its application body's re-run", () => {
  it("an application patch that re-runs the placing body keeps the mount, its container and its counter", async () => {
    installLiftedHost();
    liftedBytes = (
      await programClientSuccessorFor({
        libraryId: LIBRARY_REF.hash,
        app: APP_SOURCE,
        programPath: MAIN,
        program: COUNTER_PROGRAM,
        image: V3,
      })
    ).bytes;
    // The delta re-lands App unchanged, as a salted delta hash makes the loader do.
    const ports = await boot((client) => liftedApp(client), liftedApp);
    for (let i = 0; i < 5 && ports.host.querySelector("#mcount") === null; i += 1) {
      await microtask();
      flush();
    }
    expect(text(ports.host, "#mcount")).toBe("count 0");
    click(ports.host, "#mcount");
    expect(text(ports.host, "#mcount")).toBe("count 1");
    expect(liftedMounts).toHaveLength(1);
    const container = liftedMounts[0]!.container;
    const keysBefore = childOwnerKeys();

    const { thrown } = await reveal(ports, patchManifest(APP, []));
    expect(thrown).toBeUndefined();
    await microtask();
    flush();

    expect({
      mounts: liftedMounts.length,
      disposed: liftedMounts.map((row) => row.disposed),
      failures: liftedMounts[0]!.failures,
    }).toEqual({ mounts: 1, disposed: [false], failures: [] });
    expect(ports.host.contains(container)).toBe(true);
    expect(childOwnerKeys()).toEqual(keysBefore);
    expect(text(ports.host, "#mcount")).toBe("count 1");
    expect(installedClientImage()).toMatchObject({ releaseImageId: V4 });
  });
});

describe("a stateful program reader of an edited application module scope", () => {
  /** `Counter` holds a component-local signal and reads the application's `tick`, as `c0.tsx` reads `appLabel`. */
  const STATEFUL_READER = `import { createSignal } from "solid-js";
import { tick } from "../../src/state";

export function Main() {
  const [count, setCount] = createSignal(0);
  return <button id="mcount" onClick={() => setCount(count() + 1)}>{"count " + count() + " tick " + tick()}</button>;
}
`;

  it("keeps the reader's local counter across the post-reveal refresh", async () => {
    const ports = await boot((client) => client._$define(STATE, stateScope(7)));
    const { container, failures, rebound, mount } = await mountProgram(ports, {}, STATEFUL_READER);
    click(container, "#mcount");
    expect(text(container, "#mcount")).toBe("count 1 tick 0");

    const { thrown } = await reveal(ports, patchManifest(STATE));
    expect(thrown).toBeUndefined();
    expect(failures).toEqual([]);
    expect(rebound).toEqual([V4]);
    expect(mount.lastRebind?.affected).toContainEqual({ modulePath: MAIN, localName: "Main" });
    // The reader re-read the recreated signal (initial 7) and kept its own state.
    expect(text(container, "#mcount")).toBe("count 1 tick 7");
    expect(mount.lastRebind?.resets).toEqual([]);
  });
});
