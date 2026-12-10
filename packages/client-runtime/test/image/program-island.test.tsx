// @vitest-environment jsdom
/**
 * A program client mount in an island document,
 * through the real island revision (`prepareUiIslandRevision`), its patch loader's binding-only
 * successor and the production image port, binding and mount.
 *
 * An island document never boots a whole root, so it registers its own store and loader as the
 * document's installed client image. The island's loader counts host (server) images; a program
 * envelope names the client application image, so the island reports that one:
 *
 * - after the reveal, `current()` names the client image, the island store and the library;
 * - a program mount binds against it, resolves roster rows in the island store and runs;
 * - an in-place successor (binding-only commit) passes `{imageId, generation, changedSlots}` with
 *   B's client image before B's bindings are visible; a qualified mount rebinds without
 *   disposal, an unqualified one stops with KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT;
 * - a successor whose client image the island was not given passes nothing; the mount stops;
 * - disposing the island (the document or root is replaced) stops the mount with no successor;
 * - a document holds one installation: a second island or a whole-root boot refuses.
 *
 * The island module is an honest island client closure: the one client site (`Editor`) reads `tick`
 * and renders `Label`, so both are in the closure the page ships. A program roster row outside
 * that closure resolves `module-missing`.
 *
 * ORDER MATTERS: a document hydrates once (KST_HYDRATION_FAILED otherwise), so the cases share one island
 * document and run in sequence against it.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import {
  createComponent,
  createRoot,
  createSignal,
  flush,
  getOwner,
  resetErrorHalt,
  type Component,
} from "solid-js";
import { render } from "@solidjs/web";
import { createFrameHost } from "@solidjs/web/frames";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import type { ProgramClientImageSuccessor } from "@karst/client-runtime/program-client-binding";
import {
  mountProgramClient,
  type ProgramClientMount,
  type ProgramClientMountInput,
} from "@karst/client-runtime/program-client-mount";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  type NativeSolidDataOperations,
  type ReleaseImageId,
  type RevisionManifest,
  type RuntimeSignalPlanV1,
  type UiPlanV1,
} from "@karst/atlas";

import { moduleScopeBindingName, moduleScopeSlot } from "../../src/image-shared/module-scope-slot";
import {
  bootClientRevision,
  installedClientImage,
  installIslandClientImage,
  resetBootState,
  type ClientBootPorts,
  type IslandClientImage,
} from "../../src/image/boot";
import { resetChildOwners } from "../../src/image/child-owner";
import { currentClient, type ClientExecutionContext } from "../../src/image/install";
import {
  installedClientImagePort,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import { clearStableHosts } from "../../src/image/stable-host";
import {
  prepareUiIslandRevision,
  type UiIslandRevisionHandleV1,
} from "../../src/image/ui-island-revision";
import {
  PROGRAM_CLIENT_LIBRARY_ID,
  programClientSuccessorFor,
} from "./fixtures/program-client-successor";

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
/** Host (server) images: the island loader's identities. */
const HOST_A = asReleaseImageId(`b3:${hex("a")}`);
const HOST_B = asReleaseImageId(`b3:${hex("b")}`);
const HOST_C = asReleaseImageId(`b3:${hex("e")}`);
const HOST_D = asReleaseImageId(`b3:${hex("f")}`);
/** Client application images: what a program successor names. */
const CLIENT_A = asReleaseImageId(`b3:${hex("1")}`);
const CLIENT_B = asReleaseImageId(`b3:${hex("2")}`);
const CLIENT_D = asReleaseImageId(`b3:${hex("4")}`);

/** The served library module: `@solidjs/web` and `solid-js` star-exported together. */
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;

const MODULE_KEY = `assets/m/b3-${hex("c")}.js`;
const EDITOR = "app/editor.tsx#Editor";
const LABEL = "src/Label.tsx#Label";
const STATE = moduleScopeSlot("src/state.ts");
const MAIN = "karst-programs/demo/Main.tsx";
const site = { container: { kind: "module", modulePath: "app/editor.tsx" }, siteId: "s1" };

const PLAN = {
  entry: { server: { declarationSlot: "app/main.tsx#App" }, client: null },
  routeIds: [],
  browserEntryKey: MODULE_KEY,
  modules: [{ side: "client", entryKey: MODULE_KEY }],
  sites: [{ site, placement: "client", client: { entryKey: MODULE_KEY, declarationSlot: EDITOR } }],
  slots: [
    { component: site, occurrence: { declarationSlot: "app/main.tsx#App", siteId: "site-1" } },
  ],
} as unknown as UiPlanV1;
const NATIVE_DATA = {
  serverReferences: [],
  actions: [],
  queries: [],
  reads: [],
  activeView: [],
  routes: [],
  router: {
    rootRouteId: "route:root",
    routes: [
      { routeId: "route:root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] },
    ],
  },
} as unknown as NativeSolidDataOperations;

/** Source the program assembly resolves the roster against; the island module matches it. */
const APP_SOURCE: Readonly<Record<string, string>> = Object.freeze({
  "src/Label.tsx": `export function Label(props: { label?: string }) { return <b class="label">{props.label}</b>; }\n`,
  "src/state.ts": `import { createSignal } from "solid-js";\nexport const [tick, setTick] = createSignal(0);\n`,
  "src/admin.ts": `export const rows = ["a", "b"];\n`,
});

/** Classes, not ids: two mounts share the document, and jsdom resolves `#id` document-wide. */
const PROGRAM = `import { createSignal } from "solid-js";
import { Label } from "../../src/Label";
import { tick } from "../../src/state";

export function Main() {
  const [local, setLocal] = createSignal(0);
  return (
    <div>
      <button class="bump" onClick={() => setLocal(local() + 1)}>bump</button>
      <p class="local">{"local " + local()}</p>
      <p class="tick">{"tick " + tick()}</p>
      <Label label="m" />
    </div>
  );
}
`;

/** Reads a module no island reads, so the island document does not ship it. */
const ADMIN_PROGRAM = `import { rows } from "../../src/admin";

export function Main() {
  return <p class="rows">{rows.join(",")}</p>;
}
`;

const key = (name: string): string => moduleScopeBindingName("src/state.ts", name);

/** The projected island module: the client declarations the server-owned document admits. */
function islandModule(client: ClientExecutionContext): void {
  client._$define(STATE, () => {
    const [tick, setTick] = createSignal(0);
    return { [key("tick")]: tick, [key("setTick")]: setTick };
  });
  client._$define(LABEL, (props: { label?: string }) => {
    const host = document.createElement("b");
    host.className = "label";
    host.textContent = props.label ?? "";
    return host;
  });
  // The client site: reads `tick` and renders `Label`, as its compiled body would.
  client._$define(EDITOR, () => {
    const Label = client._$ref(LABEL) as Component<{ label?: string }>;
    const scope = client._$ref(STATE)({}) as () => Record<string, unknown>;
    const tick = scope()[key("tick")] as () => number;
    const host = document.createElement("p");
    host.className = "editor";
    solidWeb.insert(host, () => `editor ${tick()}`);
    solidWeb.insert(host, () => createComponent(Label, { label: "e" }));
    return host;
  });
}

let handle: UiIslandRevisionHandleV1 | undefined;
const owners: (() => void)[] = [];
const reports: unknown[] = [];

/** Reveal the island into a document whose server-owned root is the native Frame. */
function revealIsland(): void {
  vi.stubGlobal("_$HY", { r: {} });
  const mount = document.createElement("main");
  mount.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
  document.body.append(mount);
  handle = prepareUiIslandRevision({
    plan: PLAN,
    releaseImageId: HOST_A,
    clientImageId: CLIENT_A,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
    signalPlan: { imageId: HOST_A } as RuntimeSignalPlanV1,
    nativeData: NATIVE_DATA,
    routeId: null,
    projectedModule: { default: islandModule },
    projectedModuleUrl: `/${MODULE_KEY.slice("assets/".length)}`,
    invocation: createInvocationTransportPort(async () => {
      throw new Error("no invocation in this harness");
    }),
    moduleBroker: {
      importAuthored: async () => {
        throw new Error("no authored import in this harness");
      },
      importServed: async () => {
        throw new Error("no served import in this harness");
      },
    } as never,
    report: (diagnostic) => {
      reports.push(diagnostic);
    },
    mount,
    hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
    frameHost: createFrameHost(),
  });
  handle.reveal();
  flush();
}

interface Mounted {
  readonly container: HTMLElement;
  readonly failures: ClientInterpreterFailure[];
  readonly rebound: string[];
  readonly judged: string[];
}

async function mountProgram(
  image: ReleaseImageId,
  over: Partial<ProgramClientMountInput> = {},
  program: string = PROGRAM,
) {
  const container = document.body.appendChild(document.createElement("section"));
  const mounted: Mounted = { container, failures: [], rebound: [], judged: [] };
  let owner: unknown;
  createRoot((dispose) => {
    owner = getOwner();
    owners.push(dispose);
  });
  const { bytes } = await programClientSuccessorFor({
    app: APP_SOURCE,
    programPath: MAIN,
    program,
    image,
  });
  const result = await mountProgramClient(bytes, {
    image: installedClientImagePort,
    container,
    owner,
    entryId: `client:${MAIN}#Main`,
    onFailure: (failure) => {
      mounted.failures.push(failure);
    },
    qualifiedFor: (imageId) => {
      mounted.judged.push(imageId);
      return true;
    },
    onRebound: (imageId) => {
      mounted.rebound.push(imageId);
    },
    ...over,
  });
  flush();
  return { result, ...mounted };
}

function running(result: Awaited<ReturnType<typeof mountProgramClient>>): ProgramClientMount {
  if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
  return result.mount;
}

function setTick(value: number): void {
  const resolution = resolveClientImageExport(
    installedClientImage()!.installation,
    "src/state.ts",
    "setTick",
  );
  if (resolution.status !== "scope") throw new Error("setTick is not a scope binding");
  (resolution.read() as (next: number) => void)(value);
  flush();
}

const microtask = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));
const text = (root: ParentNode, selector: string): string | null | undefined =>
  root.querySelector(selector)?.textContent;
const click = (root: ParentNode, selector: string): void => {
  (root.querySelector(selector) as HTMLButtonElement).click();
  flush();
};

afterAll(() => {
  handle?.dispose();
  for (const dispose of owners) dispose();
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
  vi.unstubAllGlobals();
  flush();
  document.body.replaceChildren();
});

describe("Program client mount in an island document", () => {
  /** Live across the cases: the one that follows B, and the one that is not qualified for it. */
  let follower: Awaited<ReturnType<typeof mountProgram>> & { readonly mount: ProgramClientMount };
  let unqualified: Awaited<ReturnType<typeof mountProgram>> & {
    readonly mount: ProgramClientMount;
  };
  /** Mounted on D, after the image the island was not told about. */
  let survivor: Awaited<ReturnType<typeof mountProgram>> & { readonly mount: ProgramClientMount };

  it("reports the island's client image, binds and runs mounts against the island store", async () => {
    revealIsland();
    const installed = installedClientImage();
    expect(installed).toMatchObject({
      releaseImageId: CLIENT_A,
      revealGeneration: 0,
      library: LIBRARY,
      island: true,
    });
    expect(installed!.installation).toBe(currentClient());
    expect(installedClientImagePort.current()).toEqual(installed);
    // Roster rows resolve in the island store.
    expect(resolveClientImageExport(installed!.installation, "src/state.ts", "tick")).toMatchObject(
      { status: "scope" },
    );
    expect(
      resolveClientImageExport(installed!.installation, "src/Label.tsx", "Label"),
    ).toMatchObject({ status: "entry" });
    // A module outside the page's client-site closure is not in the island store.
    expect(resolveClientImageExport(installed!.installation, "src/admin.ts", "rows")).toEqual({
      status: "module-missing",
    });
    // The client site itself runs against the same store.
    const editor = document.body.appendChild(document.createElement("div"));
    owners.push(
      render(() => createComponent(currentClient()._$ref(EDITOR) as Component, {}), editor),
    );
    flush();
    expect(text(editor, "p.editor")).toBe("editor 0e");

    // The host image is not the image a program successor binds.
    const host = await mountProgram(HOST_A);
    expect(host.result.ok).toBe(false);
    if (!host.result.ok)
      expect(host.result.diagnostics[0]).toMatchObject({
        code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        reason: "image-mismatch",
      });

    // A roster row outside the islands' closure is a user-fault refusal, not a system fault.
    const admin = await mountProgram(CLIENT_A, {}, ADMIN_PROGRAM);
    expect(admin.result.ok).toBe(false);
    if (!admin.result.ok)
      expect(admin.result.diagnostics[0]).toMatchObject({
        code: "KST_PROGRAM_ROW_OUTSIDE_ISLAND",
        fault: "user",
        reason: "outside-island-closure",
        repair: {
          id: "remove-program-import",
          params: { reason: "outside-island-closure", module: "src/admin.ts", export: "rows" },
        },
      });

    const first = await mountProgram(CLIENT_A);
    follower = { ...first, mount: running(first.result) };
    const second = await mountProgram(CLIENT_A, {
      qualifiedFor: (imageId) => {
        second.judged.push(imageId);
        return false;
      },
    });
    unqualified = { ...second, mount: running(second.result) };
    expect(text(follower.container, ".tick")).toBe("tick 0");
    expect(text(follower.container, "b.label")).toBe("m");
    click(follower.container, ".bump");
    expect(text(follower.container, ".local")).toBe("local 1");
    setTick(3);
    expect(text(editor, "p.editor")).toBe("editor 3e");
    expect(text(follower.container, ".tick")).toBe("tick 3");
    expect(text(unqualified.container, ".tick")).toBe("tick 3");
    expect(follower.failures).toEqual([]);
    expect(unqualified.failures).toEqual([]);
    expect(reports).toEqual([]);
  });

  it("an in-place successor passes B's client image before B's bindings are visible; a qualified mount rebinds, an unqualified one stops", async () => {
    const installation = installedClientImage()!.installation;
    const nodes = [".bump", ".local", ".tick", "b.label"].map((selector) =>
      follower.container.querySelector(selector),
    );

    // A further listener sees the payload and the image as it stands inside the signal.
    let signalled:
      | {
          successor?: ProgramClientImageSuccessor;
          during?: ReturnType<typeof installedClientImage>;
        }
      | undefined;
    installedClientImagePort.onSuperseded(installation, (successor) => {
      signalled = {
        ...(successor === undefined ? {} : { successor }),
        during: installedClientImage(),
      };
    });
    // A → B in place, as the shell's `prepareUiSuccessor` commits it.
    handle!
      .prepareBindingSuccessor({
        predecessorImageId: HOST_A,
        successorImageId: HOST_B,
        successorClientImageId: CLIENT_B,
        signalPlan: { imageId: HOST_B, predecessorImageId: HOST_A } as RuntimeSignalPlanV1,
        nativeData: NATIVE_DATA,
      })
      .commit();
    flush();

    expect(signalled?.successor?.imageId).toBe(CLIENT_B);
    expect(signalled?.successor?.generation).toBe(1);
    expect([...signalled!.successor!.changedSlots]).toEqual([]);
    // Inside the signal the generation moved and the installed image is still A.
    expect(signalled?.during).toMatchObject({ releaseImageId: CLIENT_A, revealGeneration: 1 });
    expect(follower.judged).toEqual([CLIENT_B]);
    expect(unqualified.judged).toEqual([CLIENT_B]);

    await microtask();
    flush();
    expect(installedClientImage()).toMatchObject({
      releaseImageId: CLIENT_B,
      revealGeneration: 1,
      installation,
    });
    // The qualified mount followed B: nothing of its tree was replaced; state and resolves stay.
    expect(follower.mount.releaseImageId).toBe(CLIENT_B);
    expect(follower.mount.lastRebind).toEqual({
      releaseImageId: CLIENT_B,
      touched: [],
      affected: [],
      resets: [],
    });
    expect(follower.rebound).toEqual([CLIENT_B]);
    expect(follower.failures).toEqual([]);
    expect(
      [".bump", ".local", ".tick", "b.label"].map((selector) =>
        follower.container.querySelector(selector),
      ),
    ).toEqual(nodes);
    expect(text(follower.container, ".local")).toBe("local 1");
    setTick(5);
    expect(text(follower.container, ".tick")).toBe("tick 5");
    // The unqualified mount stopped at the reveal.
    expect(unqualified.container.querySelector(".tick")).toBeNull();
    expect(unqualified.rebound).toEqual([]);
    expect(
      unqualified.failures.map((failure) => [failure.diagnostic.code, failure.diagnostic.reason]),
    ).toEqual([["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", "rebind-unqualified"]]);
  });

  it("a successor without its client image passes nothing: the mount stops image-superseded", async () => {
    const judgedBefore = follower.judged.length;
    handle!
      .prepareBindingSuccessor({
        predecessorImageId: HOST_B,
        successorImageId: HOST_C,
        signalPlan: { imageId: HOST_C, predecessorImageId: HOST_B } as RuntimeSignalPlanV1,
        nativeData: NATIVE_DATA,
      })
      .commit();
    flush();
    await microtask();
    flush();
    // No successor to judge: the mount never asked for a verdict.
    expect(follower.judged).toHaveLength(judgedBefore);
    expect(follower.container.querySelector(".tick")).toBeNull();
    expect(
      follower.failures.map((failure) => [failure.diagnostic.code, failure.diagnostic.reason]),
    ).toEqual([["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", "image-superseded"]]);
    // C's client image is unknown, so no image is installed for program bindings.
    expect(installedClientImage()).toBeUndefined();

    // A later successor that names its client image installs it again.
    handle!
      .prepareBindingSuccessor({
        predecessorImageId: HOST_C,
        successorImageId: HOST_D,
        successorClientImageId: CLIENT_D,
        signalPlan: { imageId: HOST_D, predecessorImageId: HOST_C } as RuntimeSignalPlanV1,
        nativeData: NATIVE_DATA,
      })
      .commit();
    flush();
    expect(installedClientImage()).toMatchObject({ releaseImageId: CLIENT_D, revealGeneration: 3 });
    const mounted = await mountProgram(CLIENT_D);
    survivor = { ...mounted, mount: running(mounted.result) };
    expect(text(survivor.container, ".tick")).toBe("tick 5");
  });

  it("a document holds one installation: a second island or a whole-root boot refuses", async () => {
    const installed = installedClientImage()!;
    const second: IslandClientImage = {
      installation: installed.installation,
      loader: {} as IslandClientImage["loader"],
      clientImageId: () => CLIENT_A,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: LIBRARY,
    };
    expect(() => installIslandClientImage(second)).toThrow(/already has an installed client image/);
    await expect(bootClientRevision({} as RevisionManifest, {} as ClientBootPorts)).rejects.toThrow(
      /already has an installed island client image/,
    );
    await expect(
      bootClientRevision.prepareCold({} as RevisionManifest, {} as ClientBootPorts),
    ).rejects.toThrow(/already has an installed island client image/);
    // The island stays installed and its mount keeps running.
    expect(installedClientImage()).toEqual(installed);
    expect(survivor.failures).toEqual([]);
  });

  it("disposing the island (a document or root replacement) stops the mount with no successor", async () => {
    handle!.dispose();
    handle = undefined;
    await microtask();
    flush();
    expect(survivor.container.querySelector(".tick")).toBeNull();
    expect(
      survivor.failures.map((failure) => [failure.diagnostic.code, failure.diagnostic.reason]),
    ).toEqual([["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT", "image-superseded"]]);
    expect(installedClientImage()).toBeUndefined();
  });
});
