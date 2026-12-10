/**
 * Program gate harness (test-only). Reruns the probe's native/interpreted proof
 * through production compile, boot, admission and program client binding delivery:
 *
 * - Native arm: the application, including a native twin of the program
 *   module, goes through the real Karst client compile
 *   (`normalizeProjectModules` -> `clientInputForRevision` -> `emitRevision`)
 *   and boots in Chrome through the served library's `bootClientRevision`,
 *   over the one cold module and its store registry.
 * - program arm: the test issuer normalizes and derives the same declaration
 *   projection against the exact compiled application and library image, then
 *   `mountProgramClient` independently qualifies it with
 *   the library's `installedClientImagePort` in the page (`page.ts`).
 *
 * The twin is the program source with each exported function renamed
 * `Native<Name>`. Production durable publication issuance is exercised
 * separately by project-service.
 *
 * A successor application (`successor`) is compiled the same way and delivered
 * as a real patch: the linked delta modules of the changed declarations, applied and
 * committed through the served library's `bootClientRevision.applyPatch`. Its
 * certification fields (source target, application and signal plans) are the
 * empty plans `client-boot.test.ts` uses; the gate observes supersession, not
 * signal continuity.
 */
import { build } from "esbuild";
import { join } from "node:path";
import type { Page } from "playwright";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type ReleaseImageId,
  type SlotId,
} from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../../authoring/src/authored-site-occurrences";
import { programClientSuccessorFor } from "../../../client-runtime/test/image/fixtures/program-client-successor";
import { clientInputForRevision, type EmitRevisionInput } from "../../src";
import { emitRevision as emitRevisionWithAuthority } from "../../src/compile/emit-revision";
import type { EcosystemBundleBuilder } from "../../src/compile/emit-revision-core";
import { linkedDeltas } from "../linked-deltas";
import {
  frozenClientLibraryFixture,
  testEcosystemBundleBuilder,
} from "../frozen-client-library-fixture";
import { newChromeContext } from "../shared-chrome";
// @ts-expect-error serve.mjs is an untyped ESM differential harness helper.
import { serveMemory } from "../differential/serve.mjs";
import type { GateBootConfig, GateFailure, GateMountSpec, GatePageApi, GateThrown } from "./page";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

export type { GateFailure, GateThrown } from "./page";

export const PROGRAM_PATH = "karst-programs/gate/Main.tsx";
export const TWIN_PATH = "app/twin/Main.tsx";
const HOST_PATH = "app/host.tsx";
const MAIN_PATH = "app/main.tsx";
const BOOT_TIMEOUT_MS = 20_000;

const hex = (digit: string) => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const PROJECT_ID = `npr2_b3:${hex("1")}` as const;
const REVISION_ID = `mpr1_b3:${"c".repeat(32)}`;

/**
 * Every program mount's host: it renders `#mount-<id>` and records its own
 * Solid owner, so the program consumes the providers around this position.
 */
const HOST_SOURCE = `import { getOwner } from "solid-js";

export const hosts: Record<string, unknown> = {};

export function ProgramHost(props: { id: string }) {
  hosts[props.id] = getOwner();
  return <div id={"mount-" + props.id}></div>;
}
`;

const SOLID_TYPE_MEMBERSHIP = new Set([
  "Accessor",
  "Component",
  "Context",
  "Element",
  "JSX",
  "MemoOptions",
  "Owner",
  "ParentProps",
  "Signal",
  "SignalOptions",
]);

const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map([
    ["solid-js", SOLID_TYPE_MEMBERSHIP],
    ["@solidjs/signals", new Set(["ContextNotFoundError", "Owner"])],
  ]),
});

/** The program source with each exported function renamed `Native<Name>`. */
function twinSource(source: string): string {
  return source.replace(
    /export (async )?function (\w+)/g,
    (_match, async: string | undefined, name: string) =>
      `export ${async ?? ""}function Native${name}`,
  );
}

type AppFiles = Readonly<Record<string, string>>;

function withGateModules(app: AppFiles, program: string, twin: boolean): AppFiles {
  return {
    [HOST_PATH]: HOST_SOURCE,
    ...(twin ? { [TWIN_PATH]: twinSource(program) } : {}),
    ...app,
  };
}

let ecosystem: Promise<EcosystemBundleBuilder> | undefined;
function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  ecosystem ??= (async () => {
    const library = await frozenClientLibraryFixture();
    const installedGraphIdentity = `b3:${"a".repeat(32)}` as const;
    const builder = testEcosystemBundleBuilder(import.meta.dirname, installedGraphIdentity);
    return Object.defineProperties(
      async (options: Parameters<EcosystemBundleBuilder>[0]) => builder(options),
      { library: { value: library }, installedGraphIdentity: { value: installedGraphIdentity } },
    ) as EcosystemBundleBuilder;
  })();
  return ecosystem;
}

interface CompiledApp {
  readonly files: AppFiles;
  readonly input: EmitRevisionInput;
  readonly emitted: Awaited<ReturnType<typeof emitRevisionWithAuthority>>;
  readonly imageId: ReleaseImageId;
}

async function compileApp(files: AppFiles, seq: number): Promise<CompiledApp> {
  const project = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    VEHICLE,
  );
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: PROJECT_ID,
    preferredModule: MAIN_PATH,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      project,
      Object.freeze({
        sessionId: "program-gate",
        walEpoch: "program-gate-v1",
        seq,
        projectId: PROJECT_ID,
      }),
    ),
  });
  const emitted = await emitRevisionWithAuthority(input, await ecosystemBuilder());
  return { files, input, emitted, imageId: asReleaseImageId(emitted.cold.hash) };
}

function revisionManifest(compiled: CompiledApp): Record<string, unknown> {
  const { input, emitted } = compiled;
  const library = [{ url: emitted.library.url, hash: emitted.library.hash }];
  if (emitted.ecosystem !== undefined)
    library.push({ url: emitted.ecosystem.url, hash: emitted.ecosystem.hash });
  return {
    imageId: compiled.imageId,
    // This map-disabled fixture uses the real executable bytes as its identity surrogate;
    // production certification mints the compiler link authority in the daemon.
    compilerExecutionId: emitted.cold.hash,
    projectId: input.projectId,
    library,
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.entry,
    ecosystemTouched: [...emitted.ecosystemTouched],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
  };
}

function patchCertification(imageId: ReleaseImageId, predecessorImageId: ReleaseImageId) {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "program-gate",
      walEpoch: "program-gate-v1",
      seq: 1,
      projectId: PROJECT_ID,
    },
    acceptedRevisionId: `apr2_b3:${hex("4")}`,
    acceptedTransitionId: `apt3_b3:${hex("5")}`,
    correspondenceId: `pci1_b3:${hex("7")}`,
    rosterId: `b3:${hex("6")}`,
  });
  return {
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId),
  };
}

async function messagesFor(program: string, app: CompiledApp, count: number): Promise<string[]> {
  // The fixture has authentic compiled bytes and normalized source, but no durable
  // publication archive. Its message uses that exact installed library identity;
  // production issuance is covered by project-service's durable publication tests.
  const out: string[] = [];
  for (let index = 0; index < count; index++) {
    const issued = await programClientSuccessorFor({
      app: app.files,
      programPath: PROGRAM_PATH,
      program,
      image: app.imageId,
      libraryId: app.emitted.library.hash,
      programRevisionId: REVISION_ID,
    });
    out.push(Buffer.from(issued.bytes).toString("base64"));
  }
  return out;
}

async function patchManifest(
  previous: CompiledApp,
  current: CompiledApp,
  files: Record<string, string | Buffer>,
) {
  const before = new Map(
    previous.input.declarations.map((declaration) => [declaration.def, declaration.source]),
  );
  const changed = current.input.declarations
    .filter((declaration) => before.get(declaration.def) !== declaration.source)
    .map((declaration) => declaration.def as SlotId);
  const linked = await linkedDeltas(current.input, current.emitted);
  const deltas = changed.map((slot) => {
    const module = linked.get(slot);
    if (module === undefined) throw new Error(`the link publishes no delta for ${slot}`);
    files[module.url] = Buffer.from(module.bytes);
    return { slot, url: module.url, hash: module.hash };
  });
  const base = revisionManifest(current);
  const manifest = admitPatchManifest({
    imageId: base.imageId,
    compilerExecutionId: base.compilerExecutionId,
    projectId: base.projectId,
    library: base.library,
    cold: base.cold,
    entry: base.entry,
    ecosystemTouched: base.ecosystemTouched,
    predecessorImageId: previous.imageId,
    deltas,
    removed: [],
    ...patchCertification(current.imageId, previous.imageId),
  });
  return { manifest: JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>, changed };
}

let pageBundle: Promise<string> | undefined;
function bundlePage(): Promise<string> {
  pageBundle ??= build({
    entryPoints: [join(import.meta.dirname, "page.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    plugins: [
      {
        name: "gate-page-guard",
        setup(pluginBuild) {
          // The page may reach Solid only through the served library the image names.
          pluginBuild.onResolve(
            { filter: /^(solid-js|@solidjs\/web|@solidjs\/signals)(\/.*)?$/ },
            (args) => ({
              errors: [{ text: `gate page must not import ${args.path}` }],
            }),
          );
          pluginBuild.onResolve({ filter: /^node:/ }, (args) => ({
            errors: [{ text: `gate page must not import ${args.path}` }],
          }));
        },
      },
    ],
    logLevel: "silent",
    write: false,
  }).then((bundled) => bundled.outputFiles[0]!.text);
  return pageBundle;
}

const INDEX_HTML = `<!doctype html><html><body><div id="root"></div>
<script type="module">
  import { bootGate } from "/gate/page.js";
  globalThis.__GATE_BOOT = async (config) => {
    try {
      globalThis.__GATE = await bootGate(config);
      globalThis.__GATE_READY = true;
    } catch (error) {
      globalThis.__GATE_ERROR = error instanceof Error ? (error.stack ?? error.message) : String(error);
    }
  };
  globalThis.__GATE_LOADED = true;
</script></body></html>`;

interface GateGlobals {
  __GATE_LOADED?: boolean;
  __GATE_READY?: boolean;
  __GATE_ERROR?: string;
  __GATE_BOOT: (config: GateBootConfig) => Promise<void>;
  __GATE: GatePageApi;
}

export interface GateMount {
  readonly id: string;
  readonly entry?: string;
  readonly dispatch?: boolean;
  /** Render under the `ProgramHost` owner (default true); false mounts at a fresh root. */
  readonly owner?: boolean;
  /** Follow every patch successor (`qualifiedFor` answers true); absent, the mount stops. */
  readonly rebind?: boolean;
}

export interface ProgramGate {
  readonly page: Page;
  text(mount: string, selector?: string): Promise<string | null>;
  html(mount: string): Promise<string>;
  count(mount: string, selector: string): Promise<number>;
  click(mount: string, selector: string): Promise<void>;
  /** Two macrotask turns: Solid's microtask flush and queued effects run. */
  settle(): Promise<void>;
  appValue<T = unknown>(modulePath: string, name: string): Promise<T>;
  callApp<T = unknown>(modulePath: string, name: string, ...args: unknown[]): Promise<T>;
  failures(mount: string): Promise<readonly GateFailure[]>;
  dispose(mount: string): Promise<void>;
  activation(mount: string): Promise<string>;
  installedImageId(): Promise<string | null>;
  /** The booted and successor image ids. */
  readonly images: { readonly base: string; readonly successor: string | null };
  /** The declarations the successor patch replaces. */
  readonly changed: readonly string[];
  /** Apply and commit the successor patch; returns each `#mount-*` innerHTML at the supersession signal. */
  patch(): Promise<readonly Record<string, string>[]>;
  /** Mount a fresh message issued against the successor image. */
  mountSuccessor(mount: GateMount): Promise<void>;
  dispatched(): Promise<readonly { activationId: string; entryId: string; args: unknown[] }[]>;
  settleDispatch(value: unknown): Promise<number>;
  captureHandler(mount: string, selector: string): Promise<string>;
  callCaptured(): Promise<GateThrown>;
  reports(): Promise<readonly unknown[]>;
}

export async function runProgramGate<T>(options: {
  /** Application modules; `app/main.tsx` exports `App`. `app/host.tsx` is added. */
  readonly app: AppFiles;
  readonly program: string;
  /** Add the native twin at `app/twin/Main.tsx` (default true). */
  readonly twin?: boolean;
  readonly mounts: readonly GateMount[];
  /** Successor application modules replacing `app` entries for `patch()`. */
  readonly successor?: AppFiles;
  readonly successorMounts?: readonly GateMount[];
  readonly observe: (gate: ProgramGate) => Promise<T>;
}): Promise<{ readonly observed: T; readonly errors: readonly string[] }> {
  const twin = options.twin ?? true;
  const base = await compileApp(withGateModules(options.app, options.program, twin), 0);
  const successor =
    options.successor === undefined
      ? undefined
      : await compileApp(
          withGateModules({ ...options.app, ...options.successor }, options.program, twin),
          1,
        );
  const baseMessages = await messagesFor(options.program, base, options.mounts.length);
  const successorMessages =
    successor === undefined
      ? []
      : await messagesFor(options.program, successor, options.successorMounts?.length ?? 0);

  const files: Record<string, string | Buffer> = {
    "/index.html": INDEX_HTML,
    "/gate/page.js": await bundlePage(),
  };
  for (const compiled of successor === undefined ? [base] : [base, successor]) {
    const { emitted } = compiled;
    files[emitted.cold.url] = Buffer.from(emitted.cold.bytes);
    files[emitted.library.url] = Buffer.from(emitted.library.bytes);
    for (const module of emitted.dynamicModules) files[module.url] = Buffer.from(module.bytes);
    if (emitted.ecosystem !== undefined)
      files[emitted.ecosystem.url] = Buffer.from(emitted.ecosystem.bytes);
  }
  const patch = successor === undefined ? undefined : await patchManifest(base, successor, files);

  const spec = (mount: GateMount, messageBase64: string): GateMountSpec => ({
    id: mount.id,
    messageBase64,
    ...(mount.entry === undefined ? {} : { entry: mount.entry }),
    ...(mount.dispatch === undefined ? {} : { dispatch: mount.dispatch }),
    ...(mount.owner === undefined ? {} : { owner: mount.owner }),
    ...(mount.rebind === undefined ? {} : { rebind: mount.rebind }),
  });
  const config: GateBootConfig = {
    manifest: revisionManifest(base),
    programPath: PROGRAM_PATH,
    hostModule: HOST_PATH,
    mounts: options.mounts.map((mount, index) => spec(mount, baseMessages[index]!)),
  };

  const server = await serveMemory({ files });
  try {
    const context = await newChromeContext();
    try {
      const page = await context.newPage();
      try {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
        });
        await page.goto(`${server.origin as string}/index.html`);
        await page.waitForFunction(
          () => (globalThis as unknown as GateGlobals).__GATE_LOADED === true,
        );
        await page.evaluate((value) => {
          void (globalThis as unknown as GateGlobals).__GATE_BOOT(value);
        }, config);
        await page.waitForFunction(
          () => {
            const state = globalThis as unknown as GateGlobals;
            return state.__GATE_READY === true || state.__GATE_ERROR !== undefined;
          },
          undefined,
          { timeout: BOOT_TIMEOUT_MS },
        );
        const bootError = await page.evaluate(
          () => (globalThis as unknown as GateGlobals).__GATE_ERROR ?? null,
        );
        if (bootError !== null) throw new Error(`gate boot failed: ${bootError}`);

        const inMount = (mount: string, selector?: string) => {
          const container = page.locator(`#mount-${mount}`);
          return selector === undefined ? container : container.locator(selector);
        };
        let successorIndex = 0;
        const gate: ProgramGate = {
          page,
          text: (mount, selector) => inMount(mount, selector).textContent(),
          html: (mount) => inMount(mount).innerHTML(),
          count: (mount, selector) => inMount(mount, selector).count(),
          click: (mount, selector) => inMount(mount, selector).click(),
          settle: async () => {
            for (let turn = 0; turn < 2; turn++) {
              await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
            }
          },
          appValue: (modulePath, name) =>
            page.evaluate(
              ([path, key]) => (globalThis as unknown as GateGlobals).__GATE.appValue(path!, key!),
              [modulePath, name] as const,
            ) as never,
          callApp: (modulePath, name, ...args) =>
            page.evaluate(
              ([path, key, callArgs]) =>
                (globalThis as unknown as GateGlobals).__GATE.callApp(path, key, callArgs),
              [modulePath, name, args] as const,
            ) as never,
          failures: (mount) =>
            page.evaluate(
              (id) => (globalThis as unknown as GateGlobals).__GATE.failures(id),
              mount,
            ),
          dispose: (mount) =>
            page.evaluate((id) => (globalThis as unknown as GateGlobals).__GATE.dispose(id), mount),
          activation: (mount) =>
            page.evaluate(
              (id) => (globalThis as unknown as GateGlobals).__GATE.activation(id),
              mount,
            ),
          installedImageId: () =>
            page.evaluate(() => (globalThis as unknown as GateGlobals).__GATE.installedImageId()),
          images: { base: base.imageId, successor: successor?.imageId ?? null },
          changed: patch?.changed ?? [],
          patch: async () => {
            if (patch === undefined) throw new Error("gate: no successor application");
            const { atSignal } = await page.evaluate(
              (manifest) => (globalThis as unknown as GateGlobals).__GATE.patch(manifest),
              patch.manifest,
            );
            return atSignal;
          },
          mountSuccessor: async (mount) => {
            const message = successorMessages[successorIndex++];
            if (message === undefined) throw new Error("gate: no successor message left");
            await page.evaluate(
              (value) => (globalThis as unknown as GateGlobals).__GATE.mount(value),
              spec(mount, message),
            );
          },
          dispatched: () =>
            page.evaluate(() =>
              (globalThis as unknown as GateGlobals).__GATE.dispatched(),
            ) as never,
          settleDispatch: (value) =>
            page.evaluate(
              (settled) => (globalThis as unknown as GateGlobals).__GATE.settleDispatch(settled),
              value,
            ),
          captureHandler: (mount, selector) =>
            page.evaluate(
              ([id, sel]) =>
                (globalThis as unknown as GateGlobals).__GATE.captureHandler(id!, sel!),
              [mount, selector] as const,
            ),
          callCaptured: () =>
            page.evaluate(() => (globalThis as unknown as GateGlobals).__GATE.callCaptured()),
          reports: () =>
            page.evaluate(() => (globalThis as unknown as GateGlobals).__GATE.reports()),
        };
        return { observed: await options.observe(gate), errors };
      } finally {
        await page.close();
      }
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
}
