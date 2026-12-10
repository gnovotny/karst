import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
// packages/client-compiler/test/differential.gate.test.ts — Karst-authored.
// The differential fixture as a CI gate.
// Chrome legs run only under SOLID_DIFFERENTIAL=1 (job solid-differential).
// Needs system Chrome (ENVIRONMENT D1, playwright channel: "chrome").
// The harness call is inside beforeAll on purpose: describe.skipIf still runs
// the suite factory (vitest 4).
// Cases that need no Chrome (harness self-tests, ledger mutations, T6C server rendering) run always.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { delimiter, join } from "node:path";

import { transformAsync, type PluginItem } from "@babel/core";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  asReleaseImageId,
  nativeServerIdentitiesV1,
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
} from "@karst/atlas";
import {
  createQueryResponseMetadataV3,
  decodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
import { build } from "esbuild";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compileRevisionImage } from "../../authoring/src/client-revision";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import type { EcosystemBundleBuilder } from "../src/compile/emit-revision-core";
import { buildClientLibrary } from "../src/compile/library-bundle";
import {
  clientLibraryAssemblyFixture,
  testEcosystemBundleBuilder,
} from "./frozen-client-library-fixture";
import { createQueryRefreshBindingRegistry } from "../../app-host/src/query-refresh-binding";
import { openQueryWire } from "../../app-host/src/query-wire";
import { serveHostExchange } from "../../app-host/src/http-exchange";
import { readBodyBytes } from "../../app-host/src/json-body";
import { nodeHttpEndpoints } from "../../os/src/node/http";
import {
  emptyAfterHeadRead,
  factAfterHeadRead,
  mintQueryWireIdentity,
  QUERY_WIRE_HEAD,
  QUERY_WIRE_PINS,
  scriptedScan,
  UNKNOWN_READS,
} from "../../app-host/test/query-wire-support";
import { bundleUiRenderer, compileUiProject, renderBuffered } from "./ui-render-fixture";
import { uiRenderHydrationOfPlanV1, type UiRenderHydrationV1 } from "../src/server/ui-render";

const testRequire = createRequire(import.meta.url);

// leftover.mjs / known-refusals.mjs are the gate + browser helpers. bundler
// resolution has no types for .mjs; the casts below are the types.
// @ts-expect-error leftover.mjs is untyped ESM
import * as leftoverJs from "./differential/leftover.mjs";
// @ts-expect-error walker.mjs is untyped ESM
import * as walkerJs from "./differential/walker.mjs";
// @ts-expect-error known-refusals.mjs is untyped ESM
import { KNOWN_REFUSALS as knownRefusalsJs } from "./differential/known-refusals.mjs";
// @ts-expect-error gate.mjs is an untyped ESM harness entry
import * as gateJs from "./differential/gate.mjs";
// @ts-expect-error drive.mjs is an untyped ESM harness entry
import { settleReloadApplication as settleReloadApplicationJs } from "./differential/drive.mjs";
// @ts-expect-error steps.mjs is an untyped ESM fixture contract
import * as stageAStepsJs from "./differential/steps.mjs";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import { solidBuildTokensPlugin } from "../../karst/scripts/solid-build-tokens.mjs";
import {
  COMPILED_BY,
  FALSE_PATHS,
  IMAGE_ACTIVATION_RECEIPTS,
  INTEGRATION_UNREACHABLE_REF,
  blockingPatchDiagnostics,
  PRODUCTION_OBSERVATION_ROSTER,
  PRODUCTION_OBJECTS,
  SUCCESSOR_CHANNEL_RECEIPTS,
  evaluateProductionDelivery,
  observeMissingNamedReceipts,
  observeSameManifestReboot,
  runIntegration as runIntegrationJs,
  validateChannelProductionEvidence,
  validateImageProductionEvidence,
  validateClientCompilerProductionEvidence,
  // @ts-expect-error integration.mjs is an untyped ESM harness entry
} from "./differential/integration.mjs";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

type LeftoverOpts = {
  before?: { nodes: Set<unknown>; paths?: Map<unknown, string> };
  mustLeave?: Set<unknown>;
  legitimateNew?: Set<unknown>;
  minDrop?: number;
  expectedLeave?: { drop: number; kinds: Record<string, number>; keys?: string[] };
};
type LeftoverDeps = {
  walk: (
    roots: unknown[],
    opts?: { followSubs?: boolean; followDeps?: boolean; followOwners?: boolean },
  ) => {
    links: Array<{ sub?: { _flags?: number }; dep?: { _flags?: number } }>;
    nodes?: Set<unknown>;
  };
  F: { DISPOSED: number; ZOMBIE?: number };
};
type LeftoverHeuristics = {
  disposed: { armed: boolean; count: number; reason?: string };
  kept: {
    armed: boolean;
    count: number;
    reason?: string;
    mustLeaveSize: number;
    beforeSize: number;
    tightMustLeave: boolean;
  };
  extras: { armed: boolean; count: number; reason?: string };
  newFirstChild: { armed: boolean; count: number; reason?: string };
  minDrop: { armed: boolean; reason: string; drop: number | null; minDrop: number | null };
  leaveSet: {
    armed: boolean;
    count: number;
    reason?: string;
    kind?: string;
    drop: number | null;
    kinds: Record<string, number> | null;
    keys?: string[] | null;
    unpathed?: number;
    expected?: { drop: number; kinds: Record<string, number>; keys: string[] };
    added?: string[];
    removed?: string[];
  };
};
const leftoverCount = leftoverJs.leftoverCount as (
  root: unknown,
  deps: LeftoverDeps,
  opts?: LeftoverOpts,
) => number | null;
const leftoverReport = leftoverJs.leftoverReport as (
  root: unknown,
  deps: LeftoverDeps,
  opts?: LeftoverOpts,
) => {
  leftover: number | null;
  reason: string | null;
  beforeSize: number;
  afterSize: number;
  heuristics: LeftoverHeuristics;
};
const snapshotGraph = leftoverJs.snapshotGraph as (
  root: unknown,
  deps: LeftoverDeps,
) => Set<unknown> | null;
const snapshotSubtree = leftoverJs.snapshotSubtree as (
  root: unknown,
  deps: LeftoverDeps,
) => Set<unknown> | null;
const leaveFingerprint = leftoverJs.leaveFingerprint as (
  before: Set<unknown>,
  after: Set<unknown>,
  paths?: Map<unknown, string>,
) => { drop: number; kinds: Record<string, number>; keys: string[]; unpathed: number };
const structuralPaths = leftoverJs.structuralPaths as (nodes: Set<unknown>) => Map<unknown, string>;
const leaveSetEqual = leftoverJs.leaveSetEqual as (
  a: { drop: number; kinds: Record<string, number>; keys?: string[] },
  b: { drop: number; kinds: Record<string, number>; keys?: string[] },
) => boolean;
const KNOWN_REFUSALS = knownRefusalsJs as ReadonlyArray<{
  construct: string;
  code?: string;
  reason: string;
}>;
const STAGE_A_READY_CASES = stageAStepsJs.STAGE_A_READY_CASES as readonly string[];
const STAGE_A_PENDING_CASES = stageAStepsJs.STAGE_A_PENDING_CASES as Readonly<
  Record<string, string>
>;
type StageAEvidence = {
  handlers: Record<"H1" | "H2" | "H3" | "H4" | "H5", string | null>;
  getter: {
    same: string | null;
    immediate: string | null;
    retained: string | null;
    subscribeCount: number;
    unsubscribeCount: number;
    cleanupAttempts: number;
    cleanupOwner: string | null;
  };
  writes: Record<"W1" | "W2" | "W3", string | null>;
  forRows: Record<"F1" | "F2", string | null>;
  forLifecycle: Record<
    "F1Keyed" | "F1Indexed" | "F2Keyed" | "F2Indexed" | "F1Selected" | "F2Selected",
    string
  >;
  forModes: Record<"F1" | "F2", string | null>;
  data: Record<"G1" | "G2" | "C2", string | null>;
};
type StageACanonicalObservation = {
  initial: StageAEvidence;
  held: StageAEvidence;
  f2Ready1: StageAEvidence;
  f2Loading2: StageAEvidence;
  final: StageAEvidence;
  errors: string[];
};
type StageAObservation = StageACanonicalObservation & { mutation: StageACanonicalObservation };
type StageAEvaluation = {
  cases: string[];
  passed: boolean;
  failures: string[];
  byCase: Record<string, { passed: boolean; failures: string[] }>;
};
type PatchObservation = {
  version: string;
  applied: { landed: string[]; failed: Array<{ code: string }> };
  transientBefore: { focused: boolean; scrollTop: number };
  transientLost: {
    sameFocusNode: boolean;
    sameScrollNode: boolean;
    unmatchedRemounted: boolean;
    focusLost: boolean;
    scrollLost: boolean;
    scrollTop: number | null;
  };
  successorHostBefore: { present: boolean; count: number };
  successorHostAfter: { sameHost: boolean; count: number };
  clientState: {
    draft: string;
    rows: Array<{ done: string; rev: string }>;
    branchRev: string;
  };
  stockState: {
    draft: string;
    rows: Array<{ done: string; rev: string }>;
    branchRev: string;
  };
};
const evaluateStageAMutations = stageAStepsJs.evaluateStageAMutations as (
  observation: StageACanonicalObservation,
) => Array<{ id: string; cases: string[]; rejected: boolean; failures: string[] }>;
const evaluateLedger = gateJs.evaluateLedger as (
  cases: {
    twoArm: Array<{ id: string; stock: unknown; client: unknown }>;
    clientOnly: Array<{ id: string; [key: string]: unknown }>;
    reveal: { stock: unknown; client: unknown };
  },
  patchDiff: { clientVsStock: number },
) => {
  twoArm: { total: number; declared: number; undeclared: number };
  clientOnly: { total: number; held: number };
  failures: string[];
};
const evaluatePatchExit = gateJs.evaluatePatchExit as (patches: PatchObservation[]) => boolean;
const settleReloadApplication = settleReloadApplicationJs as (
  application: Promise<unknown>,
  provenance?: () => Promise<{ navigations: number; inPageFailure: string | null }>,
) => Promise<void>;
const runIntegration = runIntegrationJs as (input: {
  clientDom?: string;
  integrationDom?: string;
  sentinelBeforeBoot?: boolean;
  booted?: boolean;
  successorDeltaUrls?: string[];
  fetchedSuccessorUrls?: string[];
  delivery?: Record<string, unknown>;
}) => Promise<{
  viaImage: boolean;
  viaChannel: boolean;
  successorDeltaReached: boolean;
  falsePaths: Record<string, boolean>;
  observed: {
    compiledBy: string | null;
    clientRevision: { imageId: string | null; projectId: string | null } | null;
    integrationRevision: { imageId: string | null; projectId: string | null } | null;
    receipts: readonly string[];
    production: unknown;
  };
  productionObjects: typeof PRODUCTION_OBJECTS;
  unreachable: { reason: string; ref: string };
}>;

const REVISION_A = Object.freeze({
  imageId: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  projectId: "todo",
});
const REVISION_B = Object.freeze({
  imageId: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  projectId: "todo",
});

const ENABLED = process.env.SOLID_DIFFERENTIAL === "1";
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const DISPOSED = 1 << 6;
const F = { DISPOSED };

let defaultBrowserProofEcosystemRoot: Promise<string> | undefined;

async function createBrowserProofEcosystemRoot(): Promise<string> {
  const root = await mkdtemp(join(REPO, ".browser-proof-ecosystem-"));
  try {
    for (const [scope, name] of [
      ["@kobalte", "core"],
      ["@solid-primitives", "refs"],
      ["@solidjs", "router"],
      ["@solidjs", "web"],
    ] as const) {
      const scopeRoot = join(root, "node_modules", scope);
      await mkdir(scopeRoot, { recursive: true });
      await symlink(
        join(REPO, "node_modules/.pnpm/node_modules", scope, name),
        join(scopeRoot, name),
        "dir",
      );
    }
    const karstPackage = join(root, "node_modules/karst");
    await mkdir(karstPackage, { recursive: true });
    const reactiveDataBuild = await build({
      entryPoints: [join(REPO, "packages/karst/src/exports/reactive-data/index.ts")],
      bundle: true,
      external: ["solid-js", "@solidjs/router", "@solidjs/web", "@solidjs/web/*"],
      nodePaths: [join(REPO, "node_modules/.pnpm/node_modules")],
      platform: "browser",
      format: "esm",
      target: "es2022",
      write: false,
      logLevel: "silent",
    });
    await writeFile(
      join(karstPackage, "package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: { "./reactive-data": "./reactive-data.js" },
      }),
    );
    await writeFile(
      join(karstPackage, "reactive-data.js"),
      reactiveDataBuild.outputFiles![0]!.contents,
    );
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

afterAll(async () => {
  if (defaultBrowserProofEcosystemRoot === undefined) return;
  await rm(await defaultBrowserProofEcosystemRoot, { recursive: true, force: true });
});

async function browserProofEcosystemBuilder(projectRoot?: string): Promise<EcosystemBundleBuilder> {
  const installedRoot =
    projectRoot ?? (await (defaultBrowserProofEcosystemRoot ??= createBrowserProofEcosystemRoot()));
  const installedGraphIdentity = `b3:${"6".repeat(32)}` as const;
  const library = await buildClientLibrary({
    dev: false,
    inputs: await clientLibraryAssemblyFixture(),
  });
  return Object.assign(testEcosystemBundleBuilder(installedRoot, installedGraphIdentity), {
    library,
    installedGraphIdentity,
  }) as EcosystemBundleBuilder;
}

type T6CServerProbeMode =
  | "live"
  | "plain"
  | "source-id-drift"
  | "missing-binding"
  | "malformed-envelope"
  | "query-key-drift"
  | "serializer-drift"
  | "cached-first-pair"
  | "reverse-pair";

const T6C_PINS = Object.freeze({
  programId: "program:t6c-browser",
  activationId: "activation:t6c-browser",
});
/**
 * The entry module: its default `Root` renders the Router. Without it the fallback rungs select
 * the exported route component `App`, which then renders outside the Router.
 */
const T6C_ENTRY = "app/linked.tsx";

function t6cSources(mode: T6CServerProbeMode = "live") {
  const pair = mode === "reverse-pair" || mode === "cached-first-pair";
  return [
    {
      path: "app/linked.tsx",
      source: [
        'import { createRouter, query } from "@solidjs/router";',
        'import { createLoadingBoundary, createMemo } from "solid-js";',
        'import { withLiveRefresh } from "karst/reactive-data";',
        "export async function loadTasks(): Promise<string> {",
        '  "use server";',
        '  return "server:initial";',
        "}",
        mode === "plain"
          ? 'export const tasks = query(loadTasks, "t6c-query");'
          : 'export const tasks = withLiveRefresh(query(loadTasks, "t6c-query"));',
        ...(pair
          ? ['export const secondTasks = withLiveRefresh(query(loadTasks, "t6c-query-second"));']
          : []),
        "export function App() {",
        "  const value = createMemo(() => tasks());",
        ...(pair
          ? [
              mode === "cached-first-pair"
                ? "  const secondValue = createMemo(async () => { await tasks(); return secondTasks(); });"
                : "  const secondValue = createMemo(() => secondTasks());",
            ]
          : []),
        '  const visible = createLoadingBoundary(() => value(), () => "loading");',
        ...(pair
          ? [
              '  const secondVisible = createLoadingBoundary(() => secondValue(), () => "loading");',
              '  return <main id="t6c-value">{visible()}:{secondVisible()}</main>;',
            ]
          : [
              '  return <main id="t6c-app"><span>ready</span><output id="t6c-value">{visible()}</output></main>;',
            ]),
        "}",
        'const Router = createRouter({ routes: [{ path: "/", preload: () => tasks(), component: App }] });',
        "export default function Root() { return <Router>{(props) => props.children}</Router>; }",
        "",
      ].join("\n"),
    },
  ];
}

/** Production UI emission and renderer; only the host read response is supplied by the test. */
async function renderT6CBindingFixture(binding: string, mode: T6CServerProbeMode = "live") {
  const compiled = await compileUiProject(t6cSources(mode), T6C_PINS, false, {
    preferredModule: T6C_ENTRY,
  });
  const renderer = await bundleUiRenderer(compiled);
  const sourceId = compiled.derived.nativeSolidDataCompileWitness!.serverReferences.find(
    (row) => row.exportName === "loadTasks",
  )!.serverReferenceId;
  const hydration = uiRenderHydrationOfPlanV1(compiled.plan);
  const requests: string[] = [];
  const completions: string[] = [];
  const pair = mode === "reverse-pair" || mode === "cached-first-pair";
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const writes: { part: "shell" | "chunk"; html: string }[] = [];
  const outcome = await renderBuffered(
    renderer.install(),
    {
      url: "http://127.0.0.1/",
      hydration,
      read: async (call) => {
        expect(call.serverReferenceId).toBe(sourceId);
        const queryKey = call.queryKey!;
        expect(["t6c-query[]", "t6c-query-second[]"]).toContain(queryKey);
        requests.push(queryKey);
        const first = queryKey === "t6c-query[]";
        if (mode === "reverse-pair" && first) await firstGate;
        const value = pair ? (first ? "server:1" : "server:2") : "server:initial";
        const queryBinding = pair ? (first ? "binding_1" : "binding_2") : binding;
        const encodedArguments = encodeTransportTuple(call.args);
        if (!encodedArguments.ok) throw new Error("T6C query arguments cannot encode");
        const metadata = createQueryResponseMetadataV3({
          queryKey: mode === "query-key-drift" ? "foreign[]" : queryKey,
          sourceServerReferenceId: mode === "source-id-drift" ? `${sourceId}:drifted` : sourceId,
          encodedArguments: encodedArguments.encoded,
          binding: queryBinding,
          head: { streamId: "stream:t6c", position: "1" },
          value,
          coverage: null,
        });
        if (metadata === undefined) throw new Error("T6C query response metadata cannot encode");
        if (mode === "serializer-drift") {
          const context = renderer.solid.sharedConfig.context;
          expect(context).toBeDefined();
          Reflect.set(context!, "async", false);
        }
        completions.push(queryKey);
        if (mode === "reverse-pair" && !first) releaseFirst();
        return {
          status: 200,
          headers: [
            ["content-type", "application/json"],
            ["x-server-function-format", "8"],
            ["x-karst-query-envelope", "3"],
            ...(mode === "missing-binding"
              ? []
              : [["x-karst-query-binding", queryBinding] as const]),
          ] as const,
          body: new TextEncoder().encode(
            JSON.stringify(mode === "malformed-envelope" ? value : { value, karstQuery: metadata }),
          ),
        };
      },
    },
    writes,
  );
  return {
    outcome,
    rendered: writes.map((write) => write.html).join(""),
    hydrationScript: outcome.kind === "complete" ? outcome.hydrationScript : "",
    hydration,
    serverRequests: requests.length,
    requests,
    completions,
    cacheKey: "t6c-query[]",
    secondCacheKey: "t6c-query-second[]",
    sourceId,
  };
}

/** Read the serializer's records as the browser does, independently of emitted JS formatting. */
function t6cHydrationRecords(rendered: string): Record<string, unknown> {
  // rc.15 fragment scripts also register document load/error listeners for asset tracking.
  const context = {
    _$HY: { r: {} as Record<string, unknown> },
    document: { getElementById: () => null, addEventListener: () => undefined },
    self: {} as unknown,
  };
  context.self = context;
  for (const [, script] of rendered.matchAll(/<script>([\s\S]*?)<\/script>/gu)) {
    runInNewContext(script!, context);
  }
  return context._$HY.r;
}

async function buildT6CBindingClient(
  sourceId: string,
  hydration: UiRenderHydrationV1,
): Promise<{
  readonly bootstrap: Uint8Array;
  readonly modules: ReadonlyMap<string, Uint8Array>;
}> {
  const sources = t6cSources();
  const derived = await deriveProject(sources, { routing: undefined, artifactPins: T6C_PINS });
  const derivedSourceId = derived.nativeSolidDataCompileWitness?.serverReferences.find(
    (row) => row.exportName === "loadTasks",
  )?.serverReferenceId;
  if (derivedSourceId !== sourceId) {
    throw new Error(`T6C generated source identity mismatch: ${derivedSourceId} !== ${sourceId}`);
  }
  if (
    derived.nativeSolidDataCompileWitness === undefined ||
    derived.nativeServerReferences === undefined
  )
    throw new Error("T6C generated native-data authority missing");
  const project = {
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
  };
  const published = new Map<string, Uint8Array>();
  const ecosystemRoot = await mkdtemp(join(REPO, ".t6c-ecosystem-"));
  const karstPackage = join(ecosystemRoot, "node_modules/karst");
  const solidScope = join(ecosystemRoot, "node_modules/@solidjs");
  await mkdir(karstPackage, { recursive: true });
  await mkdir(solidScope, { recursive: true });
  await symlink(
    join(REPO, "packages/client-compiler/node_modules/@solidjs/router"),
    join(solidScope, "router"),
    "dir",
  );
  await symlink(
    join(REPO, "packages/client-compiler/node_modules/@solidjs/web"),
    join(solidScope, "web"),
    "dir",
  );
  const reactiveDataBuild = await build({
    entryPoints: [join(REPO, "packages/karst/src/exports/reactive-data/index.ts")],
    bundle: true,
    external: ["solid-js", "@solidjs/router", "@solidjs/web", "@solidjs/web/*"],
    nodePaths: [join(REPO, "node_modules/.pnpm/node_modules")],
    platform: "browser",
    format: "esm",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  await writeFile(
    join(karstPackage, "package.json"),
    JSON.stringify({
      name: "karst",
      type: "module",
      exports: { "./reactive-data": "./reactive-data.js" },
    }),
  );
  await writeFile(
    join(karstPackage, "reactive-data.js"),
    reactiveDataBuild.outputFiles![0]!.contents,
  );
  const manifest = await (async () => {
    try {
      let artifact: AdmittedNativeSolidDataOperationsArtifact | undefined;
      const compiled = await compileRevisionImage({
        project,
        projectId: "t6c-native-browser",
        preferredModule: T6C_ENTRY,
        // The entry renders the Router table as a component, which compiles against the roster.
        authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
          derived,
          Object.freeze({
            sessionId: "t6c-native-browser",
            walEpoch: "t6c-native-browser-v1",
            seq: 0,
            projectId: `npr2_b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          }),
        ),
        admittedServerReferences: derived.nativeServerReferences,
        nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
        nativeRouterActions: derived.nativeRouterActions,
        clientEcosystemBuilder: await browserProofEcosystemBuilder(ecosystemRoot),
        ports: {
          publish: async (modules, admitted) => {
            for (const module of modules) published.set(module.url, module.bytes);
            artifact = admitted;
            return { imageId: asReleaseImageId(`b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
          },
        },
      });
      if (artifact === undefined)
        throw new Error("T6C production compile omitted its admitted artifact");
      // As `publication-store.ts` derives it: the table the compiled stubs resolve through.
      return {
        ...compiled,
        serverIdentities: nativeServerIdentitiesV1(nativeSolidDataOperationsOf(artifact)),
      };
    } finally {
      await rm(ecosystemRoot, { recursive: true, force: true });
    }
  })();
  const coldSource = new TextDecoder().decode(published.get(manifest.cold.url));
  if (!coldSource.includes("_$bindNativeRouterQuery")) {
    throw new Error("T6C generated client omitted its native Router query binder");
  }
  const queryLocalName = /\bconst (tasks\$[\w$]+) = (?:[\w$]+\s*\?\?=\s*)?withLiveRefresh/.exec(
    coldSource,
  )?.[1];
  if (queryLocalName === undefined) {
    throw new Error("T6C generated client omitted its admitted live-query binding");
  }
  const libraryUrl = manifest.library[0]!.url;
  const bootstrapSource = `
import { createHttpInvocationTransport } from ${JSON.stringify(join(REPO, "packages/client-runtime/src/invocation-transport.ts"))};
import { bootClientRevision, currentClient } from ${JSON.stringify(libraryUrl)};
let networkRequests = 0;
const connections = [];
const evidence = globalThis.__t6c = {
  booted: false,
  diagnostics: [],
  connections,
  get networkRequests() { return networkRequests; },
};
const invocation = createHttpInvocationTransport({ fetch: async (url, init) => {
  if (new URL(url, location.origin).pathname.startsWith("/_server/data/")) networkRequests += 1;
  return fetch(url, init);
} });
const query = { open(request, sink) {
  const abort = new AbortController();
  const connection = { binding: request.binding, disposed: false, events: [], dispose() { this.disposed = true; abort.abort(); } };
  connections.push(connection);
  void fetch("/_server/query-refresh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bindings: [request.binding] }),
    signal: abort.signal,
  }).then(async (response) => {
    if (!response.ok) {
      connection.events.push("failure");
      sink.publish({
        type: "failure",
        generation: connections.length,
        failure: { code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN", fault: "system", message: "system fault", retryable: true },
      });
      return;
    }
    const reader = response.body.getReader();
    let pending = "";
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      pending += new TextDecoder().decode(next.value);
      let newline;
      while ((newline = pending.indexOf("\\n")) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line) {
          const event = JSON.parse(line).event;
          connection.events.push(event.type);
          sink.publish(event);
        }
      }
    }
  }).catch((error) => { if (!abort.signal.aborted) globalThis.__t6cFault = String(error); });
  return connection;
} };
evidence.handle = await bootClientRevision(${JSON.stringify(manifest)}, {
  mount: document.querySelector("#root"),
  hydration: ${JSON.stringify(hydration)},
  moduleBroker: {
    importServed: (reference) => import(reference.url),
    importAuthored: () => Promise.reject(new Error("unexpected authored import")),
  },
  invocation,
  query,
  report: (diagnostic) => evidence.diagnostics.push(diagnostic),
});
evidence.read = () => currentClient()._$ref("app/linked.tsx#<module-scope>")({})()[${JSON.stringify(queryLocalName)}]();
evidence.readState = { status: "idle" };
evidence.acceptedValue = undefined;
evidence.startRead = () => {
  evidence.readState = { status: "pending" };
  void Promise.resolve(evidence.read()).then(
    (value) => {
      evidence.acceptedValue = value;
      evidence.readState = { status: "succeeded", value };
    },
    () => { evidence.readState = { status: "rejected" }; },
  );
};
evidence.booted = true;
`;
  const result = await build({
    stdin: {
      contents: bootstrapSource,
      resolveDir: join(REPO, "packages/client-compiler"),
      sourcefile: "t6c-browser-bootstrap.js",
      loader: "js",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    conditions: ["browser", "import"],
    nodePaths: [join(REPO, "node_modules/.pnpm/node_modules")],
    external: ["/m/*"],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    plugins: [solidBuildTokensPlugin(false)],
    logLevel: "silent",
    write: false,
  });
  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error("T6C client fixture bundle missing");
  return Object.freeze({ bootstrap: output.contents, modules: published });
}

const t7bComponents = [
  "export function App() {",
  "  const rows = createMemo(() => tasks());",
  '  const visibleRows = createLoadingBoundary(() => rows().join(","), () => "loading");',
  '  const [imperativeOutcome, setImperativeOutcome] = createSignal("pending");',
  "  imperativeSave.onSettled((submission) => {",
  '    setImperativeOutcome(submission.error ? "error" : "ok:" + submission.result.saved);',
  "  });",
  '  const boundFormSave = formSave.with("form");',
  "  const invoke = useAction(imperativeSave);",
  "  function runImperative() {",
  "    void invoke();",
  "  }",
  "  function refresh() {",
  "    void revalidate(tasks.key);",
  "  }",
  '  return <main id="t7b-app">',
  '    <form id="t7b-form" action={boundFormSave} method="post">',
  '      <input name="value" value="form" />',
  '      <button id="t7b-form-submit" type="submit">form</button>',
  "    </form>",
  '    <button id="t7b-imperative" type="button" onClick={runImperative}>imperative</button>',
  '    <button id="t7b-revalidate" type="button" onClick={refresh}>revalidate</button>',
  '    <output id="t7b-query">{visibleRows()}</output>',
  '    <output id="t7b-imperative-outcome">{imperativeOutcome()}</output>',
  "  </main>;",
  "}",
].join("\n");

/** Each id is a callable key, the id emitted server references render (`/_server/<key>`). */
async function renderT7BServerFixture(input: {
  readonly queryCallableKey: string;
  readonly formCallableKey: string;
  readonly imperativeCallableKey: string;
}): Promise<{
  readonly rendered: string;
  readonly hydrationScript: string;
  readonly serverRequests: number;
  readonly cacheKey: string;
  readonly pendingBeforeReady: boolean;
}> {
  const authored = [
    'import { action, createRouter, query, revalidate, useAction } from "@solidjs/router";',
    'import { createComponent, createLoadingBoundary, createMemo, createSignal } from "solid-js";',
    'import { createRequestEvent, generateHydrationScript, renderToStream } from "@solidjs/web";',
    'import { GET, createServerReference, registerServerReference } from "@solidjs/web/server-functions";',
    'import { provideRequestEvent } from "@solidjs/web/storage";',
    "export async function renderFixture() {",
    "  let serverRequests = 0;",
    "  let releaseInitial;",
    "  const initialGate = new Promise((resolve) => { releaseInitial = resolve; });",
    "  let observeInitial;",
    "  const initialObserved = new Promise((resolve) => { observeInitial = resolve; });",
    `  const loadTasks = GET(createServerReference(registerServerReference(${JSON.stringify(input.queryCallableKey)}, async () => { serverRequests += 1; observeInitial(); await initialGate; return ["initial"]; })));`,
    `  const saveForm = createServerReference(registerServerReference(${JSON.stringify(input.formCallableKey)}, async (prefix, form) => ({ saved: prefix + ":" + form.get("value") })));`,
    `  const saveImperative = createServerReference(registerServerReference(${JSON.stringify(input.imperativeCallableKey)}, async () => ({ saved: "imperative" })));`,
    '  const tasks = query(loadTasks, "t7b-tasks");',
    '  const formSave = action(saveForm, "t7b-form-save");',
    '  const imperativeSave = action(saveImperative, "t7b-imperative-save");',
    t7bComponents.replace("export function", "function"),
    '  const Router = createRouter({ routes: [{ path: "/", component: App, preload: () => tasks() }] });',
    '  const event = createRequestEvent(new Request("http://127.0.0.1/"));',
    "  const rendering = provideRequestEvent(event, () => renderToStream(",
    '    () => createComponent(Router, { url: "/" }),',
    '    { renderId: "t7b" },',
    "  ));",
    "  await initialObserved;",
    "  const pendingBeforeReady = serverRequests === 1;",
    "  releaseInitial();",
    "  const rendered = await rendering;",
    "  return { rendered, hydrationScript: generateHydrationScript(), serverRequests, cacheKey: tasks.keyFor(), pendingBeforeReady };",
    "}",
  ].join("\n");
  const transformed = await transformAsync(authored, {
    filename: "t7b-server-fixture.tsx",
    babelrc: false,
    configFile: false,
    presets: [
      [
        testRequire("@babel/preset-typescript") as PluginItem,
        {
          isTSX: true,
          allExtensions: true,
        },
      ],
    ],
    plugins: [
      [
        testRequire("@solidjs/babel-plugin") as PluginItem,
        {
          moduleName: "@solidjs/web",
          generate: "ssr",
          hydratable: true,
          builtIns: [],
          wrapConditionals: true,
          contextToCustomElements: false,
          delegateEvents: true,
        },
      ],
    ],
  });
  if (transformed?.code == null) throw new Error("T7B server JSX backend produced no code");
  const result = await build({
    stdin: {
      contents: transformed.code,
      resolveDir: join(REPO, "packages/client-compiler"),
      sourcefile: "t7b-server-fixture.js",
      loader: "js",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    ...solidForkEsbuild("server"),
    logLevel: "silent",
    write: false,
  });
  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error("T7B server fixture bundle missing");
  const href = `data:text/javascript;base64,${Buffer.from(output.contents).toString("base64")}`;
  const fixture = (await import(href)) as {
    renderFixture(): Promise<{
      readonly rendered: string;
      readonly hydrationScript: string;
      readonly serverRequests: number;
      readonly cacheKey: string;
      readonly pendingBeforeReady: boolean;
    }>;
  };
  return fixture.renderFixture();
}

function emptyWalk() {
  return { links: [], nodes: new Set() };
}

function correctStageASecondInteraction(): StageACanonicalObservation {
  const final: StageAEvidence = {
    handlers: {
      H1: "stage-a-h1:mutated",
      H2: "stage-a-h2:mutated",
      H3: "stage-a-h3:mutated",
      H4: "after",
      H5: "caught:stage-a-h5|finally",
    },
    getter: {
      same: "same",
      immediate: "later",
      retained: "later",
      subscribeCount: 1,
      unsubscribeCount: 2,
      cleanupAttempts: 2,
      cleanupOwner: "subscription-1",
    },
    writes: {
      W1: "after-w1|same|2|rhs>observerhs>observe",
      W2: "after-w2|same|2|rhs>observerhs>observe",
      W3: "after-w3|same|2|rhs>observerhs>observe",
    },
    forRows: { F1: "betagammaalpha", F2: "second|third|" },
    forLifecycle: {
      F1Keyed: "beta|@2,gamma|@3,alpha|@1",
      F1Indexed: "beta|@1,gamma|@2,alpha|@3",
      F2Keyed: "second|@2,third|@3",
      F2Indexed: "second|@1,third|@2",
      F1Selected: "beta|@2,gamma|@3,alpha|@1",
      F2Selected: "second|@2,third|@3",
    },
    forModes: { F1: "keyed", F2: "keyed" },
    data: {
      G1: '[{"title":"beta"}]',
      G2: '[{"title":"beta"}]',
      C2: "same",
    },
  };
  const initial = structuredClone(final);
  initial.getter.immediate = "initial";
  initial.getter.retained = "initial";
  initial.forLifecycle.F1Keyed = "alpha|@1,beta|@2";
  initial.forLifecycle.F1Indexed = "alpha|@1,beta|@2";
  initial.data.G1 = '[{"title":"alpha"}]';
  initial.data.G2 = '[{"title":"alpha"}]';
  const held = structuredClone(final);
  held.handlers.H4 = "before";
  held.handlers.H5 = "before:stage-a-h5";
  const f2Ready1 = structuredClone(final);
  f2Ready1.forRows.F2 = "first|";
  f2Ready1.forLifecycle.F2Keyed = "first|@1";
  f2Ready1.forLifecycle.F2Indexed = "first|@1";
  const f2Loading2 = structuredClone(f2Ready1);
  return { initial, held, f2Ready1, f2Loading2, final, errors: [] };
}

describe("Stage A fault mutation causality", () => {
  const affectedCases = ["H1", "H2", "H3", "C1", "W1", "W2", "W3"] as const;
  const plantFault: Record<
    (typeof affectedCases)[number],
    (observation: StageACanonicalObservation) => void
  > = {
    H1: ({ final }) => {
      final.handlers.H1 = "ignored-event";
    },
    H2: ({ final }) => {
      final.handlers.H2 = "mutated";
    },
    H3: ({ final }) => {
      final.handlers.H3 = "ignored-event";
    },
    C1: ({ final }) => {
      final.getter.unsubscribeCount = 1;
    },
    W1: ({ final }) => {
      final.writes.W1 = "after-w1|same|1|rhs>observe>observe";
    },
    W2: ({ final }) => {
      final.writes.W2 = "after-w2|same|2|rhs>observe>observerhs";
    },
    W3: ({ final }) => {
      final.writes.W3 = "after-w3|different|2|rhs>observerhs>observe";
    },
  };

  it("passes each fault-disabled second interaction and rejects only its planted fault", () => {
    for (const caseId of affectedCases) {
      const faultDisabled = evaluateStageAMutations(correctStageASecondInteraction());
      expect(faultDisabled.find((row) => row.cases[0] === caseId)).toMatchObject({
        rejected: false,
        failures: [],
      });

      const faultEnabled = correctStageASecondInteraction();
      plantFault[caseId](faultEnabled);
      const rows = evaluateStageAMutations(faultEnabled);
      expect(rows.find((row) => row.cases[0] === caseId)).toMatchObject({ rejected: true });
      for (const otherCase of affectedCases) {
        if (otherCase === caseId) continue;
        expect(rows.find((row) => row.cases[0] === otherCase)).toMatchObject({
          rejected: false,
          failures: [],
        });
      }
    }
  });
});

describe("reload navigation rejection handling", () => {
  it("does not consult provenance for an ordinary application rejection", async () => {
    const failure = new Error("probe ordinary application rejection");
    let provenanceConsulted = false;
    const navigation = Promise.resolve();
    const provenance = async () => {
      provenanceConsulted = true;
      await navigation;
      return { navigations: 1, inPageFailure: null };
    };

    await expect(settleReloadApplication(Promise.reject(failure), provenance)).rejects.toBe(
      failure,
    );
    expect(provenanceConsulted).toBe(false);
  });

  it("requires exact teardown text, one navigation, and no in-page failure", async () => {
    await expect(
      settleReloadApplication(Promise.reject(new Error("unexpected applyPatch rejection"))),
    ).rejects.toThrow("unexpected applyPatch rejection");
    const platform =
      "page.evaluate: Execution context was destroyed, most likely because of a navigation.";
    const evidence = (navigations: number, inPageFailure: string | null) => async () => ({
      navigations,
      inPageFailure,
    });
    await expect(settleReloadApplication(Promise.reject(new Error(platform)))).rejects.toThrow(
      platform,
    );
    await expect(
      settleReloadApplication(
        Promise.reject(new Error(`authored collision: ${platform}`)),
        evidence(1, null),
      ),
    ).rejects.toThrow(`authored collision: ${platform}`);
    await expect(
      settleReloadApplication(Promise.reject(new Error(platform)), evidence(0, null)),
    ).rejects.toThrow(platform);
    const platformFailure = new Error(platform);
    await expect(
      settleReloadApplication(Promise.reject(platformFailure), async () => {
        throw new Error("probe provenance collection failed");
      }),
    ).rejects.toBe(platformFailure);
    await expect(
      settleReloadApplication(
        Promise.reject(new Error(platform)),
        evidence(1, "authored failure survived navigation"),
      ),
    ).rejects.toThrow("authored failure survived navigation");
    await expect(
      settleReloadApplication(Promise.reject(new Error(platform)), evidence(1, null)),
    ).resolves.toBeUndefined();
  });
});

describe("exact-successor native-state and transient contract", () => {
  const validPatch = (): PatchObservation => ({
    version: "v2",
    applied: { landed: ["app/main.tsx#TaskList"], failed: [] },
    transientBefore: { focused: true, scrollTop: 31 },
    transientLost: {
      sameFocusNode: true,
      sameScrollNode: true,
      unmatchedRemounted: true,
      focusLost: false,
      scrollLost: false,
      scrollTop: 31,
    },
    successorHostBefore: { present: true, count: 1 },
    successorHostAfter: { sameHost: true, count: 1 },
    // Continuity carries the draft typed before the patch; the rows reset.
    clientState: { draft: "beta", rows: [], branchRev: "2" },
    stockState: { draft: "", rows: [], branchRev: "2" },
  });

  it("accepts retained focus and scroll nodes with carried client state", () => {
    expect(evaluatePatchExit([validPatch()])).toBe(true);
  });

  it("accepts continuity reports after install and rejects a blocking patch diagnostic", () => {
    const reported = validPatch();
    reported.applied.failed = [
      { code: "KST_SIGNAL_STATE_REINITIALIZED" },
      { code: "KST_SIGNAL_INSTALLATION_INCONSISTENT" },
    ];
    expect(evaluatePatchExit([reported])).toBe(true);
    reported.applied.failed.push({ code: "KST_ACTIVATION_TRANSACTION_FAILED" });
    expect(evaluatePatchExit([reported])).toBe(false);
  });

  it("rejects each incompatible focus or scroll observation", () => {
    const mutations: Array<(patch: PatchObservation) => void> = [
      (patch) => {
        patch.transientBefore.focused = false;
      },
      (patch) => {
        patch.transientBefore.scrollTop = 0;
      },
      (patch) => {
        patch.transientLost.sameFocusNode = false;
      },
      (patch) => {
        patch.transientLost.focusLost = true;
      },
      (patch) => {
        patch.transientLost.sameScrollNode = false;
      },
      (patch) => {
        patch.transientLost.scrollLost = true;
      },
      (patch) => {
        patch.transientLost.scrollTop = 0;
      },
      (patch) => {
        patch.transientLost.unmatchedRemounted = false;
      },
    ];
    for (const mutate of mutations) {
      const patch = validPatch();
      mutate(patch);
      expect(evaluatePatchExit([patch])).toBe(false);
    }
  });

  it("rejects a missing, replaced, or duplicated live successor host", () => {
    const mutations: Array<(patch: PatchObservation) => void> = [
      (patch) => {
        patch.successorHostBefore.present = false;
      },
      (patch) => {
        patch.successorHostBefore.count = 0;
      },
      (patch) => {
        patch.successorHostAfter.sameHost = false;
      },
      (patch) => {
        patch.successorHostAfter.count = 2;
      },
    ];
    for (const mutate of mutations) {
      const patch = validPatch();
      mutate(patch);
      expect(evaluatePatchExit([patch])).toBe(false);
    }
  });

  it("rejects a client draft that did not carry and stock state that is not fresh", () => {
    for (const draft of ["", "carried"]) {
      const clientMutation = validPatch();
      clientMutation.clientState.draft = draft;
      expect(evaluatePatchExit([clientMutation])).toBe(false);
    }

    const stockMutation = validPatch();
    stockMutation.stockState.rows = [{ done: "x", rev: "2" }];
    expect(evaluatePatchExit([stockMutation])).toBe(false);
  });
});

describe("leftoverCount distinguishes no-owner from no-leftovers", () => {
  it("no owner is not-measured (null), not 0", () => {
    expect(leftoverCount(null, { walk: emptyWalk, F })).toBeNull();
    expect(leftoverCount(undefined, { walk: emptyWalk, F })).toBeNull();
  });

  it("a walked owner with no disposed links is 0 leftovers", () => {
    const owner = { _parent: null };
    expect(leftoverCount(owner, { walk: emptyWalk, F })).toBe(0);
  });

  it("a disposed link still in the walk is a leftover", () => {
    const owner = { _parent: null };
    const disposed = { _flags: DISPOSED };
    expect(
      leftoverCount(owner, {
        walk: () => ({ links: [{ sub: disposed, dep: {} }], nodes: new Set() }),
        F,
      }),
    ).toBe(1);
  });

  it("the same disposed node on both link ends counts once (nodes, not link ends)", () => {
    const owner = { _parent: null };
    const disposed = { _flags: DISPOSED };
    expect(
      leftoverCount(owner, {
        walk: () => ({
          links: [
            { sub: disposed, dep: {} },
            { sub: {}, dep: disposed },
          ],
          nodes: new Set([disposed]),
        }),
        F,
      }),
    ).toBe(1);
  });

  it("a kept node: same identity from the pre-teardown branch set still reachable after is a leftover", () => {
    const owner = { _parent: null };
    const live = { _flags: 0 };
    expect(
      leftoverCount(
        owner,
        {
          walk: () => ({ links: [{ sub: live, dep: {} }], nodes: new Set([live]) }),
          F,
        },
        { mustLeave: new Set([live]) },
      ),
    ).toBe(1);
  });

  it("a kept node is a leftover at production before sizes (tight is not a gate)", () => {
    const owner = { _parent: null };
    const keep = { _flags: 0 };
    const beforeNodes = new Set<unknown>([owner, keep]);
    for (let i = 0; i < 170; i += 1) beforeNodes.add({ i });
    const afterNodes = new Set<unknown>([owner, keep]);
    expect(
      leftoverCount(
        owner,
        { walk: () => ({ links: [], nodes: afterNodes }), F },
        { before: { nodes: beforeNodes }, mustLeave: new Set([keep]) },
      ),
    ).toBe(1);
  });

  it("empty mustLeave is not-measured (null), not 0", () => {
    const owner = { _parent: null };
    const beforeNodes = new Set<unknown>([owner]);
    for (let i = 0; i < 170; i += 1) beforeNodes.add({ i });
    expect(
      leftoverCount(
        owner,
        { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
        { before: { nodes: beforeNodes }, mustLeave: new Set() },
      ),
    ).toBeNull();
    const report = leftoverReport(
      owner,
      { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
      { before: { nodes: beforeNodes }, mustLeave: new Set() },
    );
    expect(report.reason).toBe("mustLeave-empty");
    expect(report.heuristics.kept.armed).toBe(false);
    expect(report.heuristics.kept.reason).toBe("mustLeave-empty");
  });

  it("snapshotSubtree walks the given node, not ownerRoot", () => {
    const parent = { _parent: null };
    const child = { _parent: parent };
    const seen: unknown[] = [];
    snapshotSubtree(child, {
      walk: (roots) => {
        seen.push(roots[0]);
        return { links: [], nodes: new Set(roots) };
      },
      F,
    });
    expect(seen[0]).toBe(child);
    seen.length = 0;
    snapshotGraph(child, {
      walk: (roots) => {
        seen.push(roots[0]);
        return { links: [], nodes: new Set(roots) };
      },
      F,
    });
    expect(seen[0]).toBe(parent);
  });

  it("an unowned new node is a leftover", () => {
    const owner = { _parent: null };
    const planted = { _flags: 0 };
    expect(
      leftoverCount(
        owner,
        {
          walk: () => ({ links: [], nodes: new Set([planted]) }),
          F,
        },
        { before: { nodes: new Set() }, legitimateNew: new Set() },
      ),
    ).toBe(1);
  });

  it("distinguishes new work under surviving and departing owners", () => {
    const root = { _parent: null, _firstChild: null as unknown };
    const surviving = { _parent: root, _firstChild: null as unknown, _nextSibling: null };
    root._firstChild = surviving;
    const newEffect = { _parent: surviving, _flags: 0 };
    const before = { nodes: new Set<unknown>([root, surviving]) };
    const walk = () => ({ links: [], nodes: new Set<unknown>([root, surviving, newEffect]) });
    const deps = { walk, F };
    expect(
      leftoverReport(root, deps, { before, mustLeave: new Set([surviving]) }).heuristics.extras
        .count,
    ).toBe(1);
    expect(
      leftoverReport(root, deps, { before, mustLeave: new Set([{}]) }).heuristics.extras.count,
    ).toBe(0);
  });

  it("a legitimate-new fallback node is not a leftover", () => {
    const owner = { _parent: null };
    const fallback = { _flags: 0 };
    expect(
      leftoverCount(
        owner,
        {
          walk: () => ({ links: [], nodes: new Set([fallback]) }),
          F,
        },
        { before: { nodes: new Set() }, legitimateNew: new Set([fallback]) },
      ),
    ).toBe(0);
  });

  it("leaveSet is unarmed when no pin is provided and does not invent leftover nodes", () => {
    const owner = { _parent: null, _root: true, _deps: null as unknown };
    const gone = { _flags: 0, _subs: null as unknown };
    const link = { _dep: gone, _sub: owner, _nextDep: undefined };
    owner._deps = link;
    gone._subs = link;
    const beforeNodes = new Set<unknown>([owner, gone]);
    const report = leftoverReport(
      owner,
      { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
      { before: { nodes: beforeNodes } },
    );
    expect(report.leftover).toBe(0);
    expect(report.heuristics.leaveSet.armed).toBe(false);
    expect(report.heuristics.leaveSet.reason).toBe("expectedLeave-not-provided");
    expect(report.heuristics.leaveSet.drop).toBe(1);
    expect(report.heuristics.leaveSet.kind).toBe("set");
    expect(report.heuristics.leaveSet.keys).toEqual(["root/_deps[0]:signal"]);
  });

  it("leaveSet is unarmed when the pin is a histogram (no keys)", () => {
    const owner = { _parent: null, _root: true, _deps: null as unknown };
    const gone = { _flags: 0, _subs: null as unknown };
    const link = { _dep: gone, _sub: owner, _nextDep: undefined };
    owner._deps = link;
    gone._subs = link;
    const report = leftoverReport(
      owner,
      { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
      {
        before: { nodes: new Set<unknown>([owner, gone]) },
        mustLeave: new Set([gone]),
        expectedLeave: { drop: 1, kinds: { signal: 1 } },
      },
    );
    expect(report.leftover).toBeNull();
    expect(report.reason).toBe("expectedLeave-not-a-set");
    expect(report.heuristics.leaveSet.armed).toBe(false);
    expect(report.heuristics.leaveSet.reason).toBe("expectedLeave-not-a-set");
  });

  it("leaveSet reds when the teardown set does not match the pin", () => {
    const owner = { _parent: null, _root: true, _deps: null as unknown };
    const gone = { _flags: 0, _subs: null as unknown };
    const link = { _dep: gone, _sub: owner, _nextDep: undefined };
    owner._deps = link;
    gone._subs = link;
    const beforeNodes = new Set<unknown>([owner, gone]);
    const report = leftoverReport(
      owner,
      { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
      {
        before: { nodes: beforeNodes },
        mustLeave: new Set([gone]),
        expectedLeave: {
          drop: 2,
          kinds: { signal: 2 },
          keys: ["root/_deps[0]:signal", "root/_deps[1]:signal"],
        },
      },
    );
    expect(report.leftover).toBeGreaterThan(0);
    expect(report.heuristics.leaveSet.armed).toBe(true);
    expect(report.heuristics.leaveSet.count).toBe(1);
    expect(report.heuristics.leaveSet.drop).toBe(1);
    expect(report.heuristics.leaveSet.kind).toBe("set");
    expect(report.heuristics.leaveSet.removed).toEqual(["root/_deps[1]:signal"]);
    expect(report.heuristics.leaveSet.expected?.drop).toBe(2);
  });

  it("leaveSet is 0 when drop, kinds, and keys match the pin", () => {
    const owner = { _parent: null, _root: true, _deps: null as unknown };
    const gone = { _flags: 0, _subs: null as unknown };
    const link = { _dep: gone, _sub: owner, _nextDep: undefined };
    owner._deps = link;
    gone._subs = link;
    const beforeNodes = new Set<unknown>([owner, gone]);
    const report = leftoverReport(
      owner,
      { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
      {
        before: { nodes: beforeNodes },
        mustLeave: new Set([gone]),
        expectedLeave: { drop: 1, kinds: { signal: 1 }, keys: ["root/_deps[0]:signal"] },
      },
    );
    expect(report.heuristics.leaveSet.armed).toBe(true);
    expect(report.heuristics.leaveSet.count).toBe(0);
    expect(report.heuristics.leaveSet.kind).toBe("set");
    expect(report.leftover).toBe(0);
  });

  it("leaveSet reds a same-kind identity swap that a histogram cannot see", () => {
    const root = { _parent: null, _root: true, _firstChild: null as unknown };
    const fxLeave = {
      _parent: root,
      _type: 1,
      _nextSibling: null as unknown,
      _deps: null as unknown,
    };
    const fxStay = {
      _parent: root,
      _type: 1,
      _nextSibling: null as unknown,
      _deps: null as unknown,
    };
    root._firstChild = fxLeave;
    fxLeave._nextSibling = fxStay;
    const sigLeave = { _subs: null as unknown };
    const sigStay = { _subs: null as unknown };
    const linkLeave = { _dep: sigLeave, _sub: fxLeave, _nextDep: undefined };
    const linkStay = { _dep: sigStay, _sub: fxStay, _nextDep: undefined };
    fxLeave._deps = linkLeave;
    sigLeave._subs = linkLeave;
    fxStay._deps = linkStay;
    sigStay._subs = linkStay;
    const before = new Set<unknown>([root, fxLeave, fxStay, sigLeave, sigStay]);
    const afterClean = new Set<unknown>([root, fxStay, sigStay]);
    const pin = leaveFingerprint(before, afterClean);
    expect(pin.drop).toBe(2);
    expect(pin.kinds.signal).toBe(1);
    expect(pin.kinds["render-effect"]).toBe(1);
    expect(pin.keys).toHaveLength(2);
    expect(pin.unpathed).toBe(0);

    // Leak sigLeave (a live-outside leaver) and extra-drop sigStay. Drop and
    // kind counts stay 2 / {render-effect:1, signal:1}; the key set does not.
    const afterSwap = new Set<unknown>([root, fxStay, sigLeave]);
    const swap = leaveFingerprint(before, afterSwap);
    expect(swap.drop).toBe(pin.drop);
    expect(swap.kinds).toEqual(pin.kinds);
    expect(leaveSetEqual(swap, pin)).toBe(false);

    const report = leftoverReport(
      root,
      { walk: () => ({ links: [], nodes: afterSwap }), F },
      { before: { nodes: before }, mustLeave: new Set([fxLeave]), expectedLeave: pin },
    );
    expect(report.heuristics.kept.count).toBe(0);
    expect(report.heuristics.leaveSet.armed).toBe(true);
    expect(report.heuristics.leaveSet.count).toBe(1);
    expect(report.heuristics.leaveSet.added?.length).toBeGreaterThan(0);
    expect(report.heuristics.leaveSet.removed?.length).toBeGreaterThan(0);
    expect(report.leftover).toBe(1);
  });

  it("structural keys are taken at before-time; post-teardown links cannot name leavers", () => {
    const root = { _parent: null, _root: true, _firstChild: null as unknown };
    const fxLeave = {
      _parent: root,
      _type: 1,
      _nextSibling: null as unknown,
      _deps: null as unknown,
    };
    const fxStay = {
      _parent: root,
      _type: 1,
      _nextSibling: null as unknown,
      _deps: null as unknown,
    };
    root._firstChild = fxLeave;
    fxLeave._nextSibling = fxStay;
    const sigLeave = { _subs: null as unknown };
    const sigStay = { _subs: null as unknown };
    const linkLeave = { _dep: sigLeave, _sub: fxLeave, _nextDep: undefined };
    const linkStay = { _dep: sigStay, _sub: fxStay, _nextDep: undefined };
    fxLeave._deps = linkLeave;
    sigLeave._subs = linkLeave;
    fxStay._deps = linkStay;
    sigStay._subs = linkStay;
    const before = new Set<unknown>([root, fxLeave, fxStay, sigLeave, sigStay]);
    const afterClean = new Set<unknown>([root, fxStay, sigStay]);
    const afterSwap = new Set<unknown>([root, fxStay, sigLeave]);
    const paths = structuralPaths(before);
    expect([...paths.values()].some((p) => p.startsWith("unpathed:"))).toBe(false);

    // Teardown rewrites live links. Recomputing paths now cannot see the
    // incoming `_deps` that named the signals.
    fxLeave._deps = null;
    fxStay._deps = null;
    root._firstChild = fxStay;
    fxStay._nextSibling = null;
    const late = structuralPaths(before);
    expect([...late.values()].filter((p) => p.startsWith("unpathed:")).length).toBe(2);

    const pin = leaveFingerprint(before, afterClean, paths);
    const swap = leaveFingerprint(before, afterSwap, paths);
    expect(pin.unpathed).toBe(0);
    expect(leaveSetEqual(swap, pin)).toBe(false);
    expect(pin.keys.some((k) => k.includes("_deps["))).toBe(true);
  });

  it("the gate and leftover detector do not write leave-set.json", () => {
    const dir = fileURLToPath(new URL("./differential/", import.meta.url));
    const gate = readFileSync(`${dir}gate.mjs`, "utf8");
    const leftover = readFileSync(`${dir}leftover.mjs`, "utf8");
    const testSrc = readFileSync(fileURLToPath(import.meta.url), "utf8");
    const writer = /writeFileSync\s*\([^)]*leave-set/;
    expect(gate).not.toMatch(writer);
    expect(leftover).not.toMatch(writer);
    expect(testSrc).not.toMatch(writer);
  });

  it("minDrop is reported unarmed and does not invent leftover nodes", () => {
    const owner = { _parent: null };
    const beforeNodes = new Set<unknown>([owner]);
    for (let i = 0; i < 10; i += 1) beforeNodes.add({ i });
    const report = leftoverReport(
      owner,
      { walk: () => ({ links: [], nodes: new Set([owner]) }), F },
      { before: { nodes: beforeNodes } },
    );
    expect(report.leftover).toBe(0);
    expect(report.heuristics.minDrop.armed).toBe(false);
    expect(report.heuristics.minDrop.reason).toBe("proxy-not-definition");
  });

  it("staySet includes reused owners and does not descend them", () => {
    const staySet = leftoverJs.staySet as (
      roots: unknown[],
      opts: { reusedOwners?: unknown[]; walls?: Set<unknown> },
    ) => Set<unknown>;
    const root = { _parent: null, _firstChild: null as unknown };
    const reused = { _parent: root, _firstChild: null as unknown, _nextSibling: null };
    const exclusiveGone = { _parent: reused, _nextSibling: null };
    root._firstChild = reused;
    reused._firstChild = exclusiveGone;
    const stay = staySet([root], { reusedOwners: [reused], walls: new Set() });
    expect(stay.has(root)).toBe(true);
    expect(stay.has(reused)).toBe(true);
    expect(stay.has(exclusiveGone)).toBe(false);
  });

  it("staySet refuses walls that are not reused", () => {
    const staySet = leftoverJs.staySet as (
      roots: unknown[],
      opts: { reusedOwners?: unknown[]; walls?: Set<unknown> },
    ) => Set<unknown>;
    const root = { _parent: null, _firstChild: null as unknown };
    const wall = { _parent: root, _nextSibling: null };
    root._firstChild = wall;
    const stay = staySet([root], { walls: new Set([wall]) });
    expect(stay.has(root)).toBe(true);
    expect(stay.has(wall)).toBe(false);
  });

  it("exclusiveLeave is empty when no leaving owner is given", () => {
    const exclusiveLeave = leftoverJs.exclusiveLeave as (
      before: Set<unknown>,
      opts: { leavingOwners?: unknown[] },
      deps: LeftoverDeps,
    ) => Set<unknown>;
    const root = { _parent: null };
    expect(
      exclusiveLeave(new Set([root]), { leavingOwners: [] }, { walk: emptyWalk, F }).size,
    ).toBe(0);
  });

  it("exclusiveLeave includes a leaving owner's subtree", () => {
    const exclusiveLeave = leftoverJs.exclusiveLeave as (
      before: Set<unknown>,
      opts: { leavingOwners?: unknown[]; survivingRoots?: unknown[]; reusedOwners?: unknown[] },
      deps: LeftoverDeps,
    ) => Set<unknown>;
    const root = { _parent: null, _firstChild: null as unknown };
    const leaving = { _parent: root, _nextSibling: null, _firstChild: null as unknown };
    const child = { _parent: leaving, _nextSibling: null };
    root._firstChild = leaving;
    leaving._firstChild = child;
    const before = new Set<unknown>([root, leaving, child]);
    const out = exclusiveLeave(
      before,
      { leavingOwners: [leaving], survivingRoots: [root], reusedOwners: [] },
      {
        walk: (roots, opts) => {
          const start = roots[0] as { _firstChild?: { _nextSibling?: unknown } };
          const nodes = new Set<unknown>([start]);
          if (opts && opts.followOwners === true) {
            for (let c = start._firstChild; c; c = c._nextSibling as typeof c) nodes.add(c);
          }
          return { links: [], nodes };
        },
        F,
      },
    );
    expect(out.has(leaving)).toBe(true);
    expect(out.has(child)).toBe(true);
    expect(out.has(root)).toBe(false);
  });

  it("exclusiveLeave adds an exclusive dep and refuses a stay signal", () => {
    const exclusiveLeave = leftoverJs.exclusiveLeave as (
      before: Set<unknown>,
      opts: { leavingOwners?: unknown[]; survivingRoots?: unknown[]; reusedOwners?: unknown[] },
      deps: LeftoverDeps,
    ) => Set<unknown>;
    const root = { _parent: null, _firstChild: null as unknown };
    const stayFx = { _parent: root, _nextSibling: null as unknown, _deps: null as unknown };
    const leaving = { _parent: root, _nextSibling: null, _deps: null as unknown };
    root._firstChild = stayFx;
    stayFx._nextSibling = leaving;
    const shared = { _subs: null as unknown };
    const exclusive = { _subs: null as unknown };
    const sharedLinkStay = { _dep: shared, _sub: stayFx, _nextDep: undefined, _nextSub: undefined };
    const sharedLinkLeave = {
      _dep: shared,
      _sub: leaving,
      _nextDep: undefined,
      _nextSub: sharedLinkStay,
    };
    shared._subs = sharedLinkLeave;
    stayFx._deps = sharedLinkStay;
    const exclLink = {
      _dep: exclusive,
      _sub: leaving,
      _nextDep: sharedLinkLeave,
      _nextSub: undefined,
    };
    exclusive._subs = exclLink;
    leaving._deps = exclLink;
    const before = new Set<unknown>([root, stayFx, leaving, shared, exclusive]);
    const out = exclusiveLeave(
      before,
      { leavingOwners: [leaving], survivingRoots: [root], reusedOwners: [] },
      {
        walk: (roots, opts) => {
          const start = roots[0] as { _firstChild?: unknown };
          const nodes = new Set<unknown>([start]);
          if (opts && opts.followOwners === true) {
            for (
              let c = start._firstChild as { _nextSibling?: unknown } | undefined;
              c;
              c = c._nextSibling as typeof c
            )
              nodes.add(c);
          }
          return { links: [], nodes };
        },
        F,
      },
    );
    expect(out.has(leaving)).toBe(true);
    expect(out.has(exclusive)).toBe(true);
    expect(out.has(shared)).toBe(false);
    expect(out.has(stayFx)).toBe(false);
    expect(out.has(root)).toBe(false);
  });

  it("exclusiveLeave does not take ancestor-exclusive owner children of a reused parent", () => {
    const exclusiveLeave = leftoverJs.exclusiveLeave as (
      before: Set<unknown>,
      opts: { leavingOwners?: unknown[]; survivingRoots?: unknown[]; reusedOwners?: unknown[] },
      deps: LeftoverDeps,
    ) => Set<unknown>;
    const root = { _parent: null, _firstChild: null as unknown };
    const reused = { _parent: root, _firstChild: null as unknown, _nextSibling: null };
    const leaving = { _parent: reused, _nextSibling: null as unknown };
    const exclusiveGone = { _parent: reused, _nextSibling: null };
    root._firstChild = reused;
    reused._firstChild = leaving;
    leaving._nextSibling = exclusiveGone;
    const before = new Set<unknown>([root, reused, leaving, exclusiveGone]);
    const out = exclusiveLeave(
      before,
      { leavingOwners: [leaving], survivingRoots: [root], reusedOwners: [reused] },
      {
        walk: (roots, opts) => {
          const start = roots[0] as { _firstChild?: { _nextSibling?: unknown } };
          const nodes = new Set<unknown>([start]);
          if (opts && opts.followOwners === true) {
            for (let c = start._firstChild; c; c = c._nextSibling as typeof c) nodes.add(c);
          }
          return { links: [], nodes };
        },
        F,
      },
    );
    expect(out.has(leaving)).toBe(true);
    expect(out.has(exclusiveGone)).toBe(false);
    expect(out.has(reused)).toBe(false);
  });

  it("a parked frame still reachable after flush is a leftover; an unparked owner tree is not", () => {
    const ZOMBIE = 1 << 5;
    const deps = {
      walk: walkerJs.walk as LeftoverDeps["walk"],
      F: walkerJs.F as LeftoverDeps["F"],
    };
    const live = {
      _parent: null as unknown,
      _firstChild: null,
      _nextSibling: null,
      _flags: 0,
      _x: null as unknown,
    };
    const root = {
      _parent: null,
      _root: true,
      _firstChild: live as unknown,
      _nextSibling: null,
      _x: null as unknown,
    };
    live._parent = root;
    expect(leftoverCount(root, deps)).toBe(0);
    const parked = {
      _parent: live,
      _firstChild: null,
      _nextSibling: null,
      _flags: ZOMBIE,
      _x: null,
    };
    live._x = { _pendingFirstChild: parked };
    expect(leftoverCount(root, deps)).toBe(1);
  });
});

describe("knownRefusals is the refusals the implementer hit, not a complement", () => {
  it("is non-empty and matches the pinned set", () => {
    expect(KNOWN_REFUSALS.length).toBeGreaterThan(0);
    expect(KNOWN_REFUSALS.map((row) => row.construct).sort()).toEqual(
      [
        "For item body expression over the row binder",
        "TextField",
        "createEffect one-arg",
        "globalThis",
      ].sort(),
    );
  });
});

describe("production-delivery false paths (T0B)", () => {
  it("freezes the exact production observation roster", () => {
    expect(PRODUCTION_OBSERVATION_ROSTER).toEqual([
      "initial client compiler publication",
      "successor client compiler publication",
      "ordered compiler revision identity",
      "VersionArtifact",
      "validated ReleaseImageId",
      "RevisionManifest.imageId",
      "RevisionManifest.projectId",
      "RevisionManifest.cold",
      "RevisionManifest.library",
      "RevisionManifest.deltas",
      "RevisionManifest sequence order",
      "FsArtifactStore publication",
      "ServerHost.activate",
      "GET status",
      "GET exact bytes",
      "GET immutable cache headers",
      "browser publisher/channel receipt",
      "applyPatch install result",
      "one-instance sentinel",
      "final DOM",
    ]);
    expect(PRODUCTION_OBJECTS.roster).toBe(PRODUCTION_OBSERVATION_ROSTER);
    expect(PRODUCTION_OBJECTS.viaImage).toEqual(IMAGE_ACTIVATION_RECEIPTS);
    expect(PRODUCTION_OBJECTS.viaChannel).toEqual(SUCCESSOR_CHANNEL_RECEIPTS);
  });

  it("keeps both flags false without privately validated evidence", () => {
    const out = evaluateProductionDelivery({
      compilerRoute: { compiledBy: COMPILED_BY.clientCompiler },
      clientRevision: REVISION_A,
      integrationRevision: REVISION_A,
      receipts: {},
    });
    expect(out.viaImage).toBe(false);
    expect(out.viaChannel).toBe(false);
    expect(out.falsePaths).toEqual({
      [FALSE_PATHS.sameManifestReboot]: true,
      [FALSE_PATHS.missingImageActivation]: true,
      [FALSE_PATHS.missingSuccessorChannel]: true,
    });
    expect(out.observed.compiledBy).toBe(COMPILED_BY.clientCompiler);
    expect(out.observed.receipts).toEqual([]);
    expect(out.productionObjects).toBe(PRODUCTION_OBJECTS);
  });

  it("same-manifest reboot comes from matching client/integration revision identity", () => {
    expect(observeSameManifestReboot(REVISION_A, REVISION_A)).toBe(true);
    const out = evaluateProductionDelivery({
      clientRevision: REVISION_A,
      integrationRevision: REVISION_A,
    });
    expect(out.falsePaths[FALSE_PATHS.sameManifestReboot]).toBe(true);
    expect(out.viaImage).toBe(false);
    expect(out.viaChannel).toBe(false);
  });

  it("does not treat a /client.html path as same-manifest reboot", () => {
    expect(observeSameManifestReboot(REVISION_A, REVISION_B)).toBe(false);
    expect(
      observeSameManifestReboot(REVISION_A, {
        path: "/client.html",
        imageId: "",
        projectId: "todo",
      }),
    ).toBe(false);
    const out = evaluateProductionDelivery({
      clientRevision: REVISION_A,
      integrationRevision: { path: "/client.html" },
    });
    expect(out.falsePaths[FALSE_PATHS.sameManifestReboot]).toBe(false);
    expect(out.viaImage).toBe(false);
    expect(
      observeSameManifestReboot(
        { imageId: "/client.html", projectId: "todo" },
        { imageId: "/client.html", projectId: "todo" },
      ),
    ).toBe(false);
  });

  it("missing image activation is absence of named receipts", () => {
    expect(observeMissingNamedReceipts({}, IMAGE_ACTIVATION_RECEIPTS)).toBe(true);
    expect(
      observeMissingNamedReceipts({ "ServerHost.activate": true }, IMAGE_ACTIVATION_RECEIPTS),
    ).toBe(true);
    const out = evaluateProductionDelivery({
      compilerRoute: { compiledBy: "unknown-compiler" },
      clientRevision: REVISION_A,
      integrationRevision: REVISION_B,
      receipts: {},
    });
    expect(out.falsePaths[FALSE_PATHS.sameManifestReboot]).toBe(false);
    expect(out.falsePaths[FALSE_PATHS.missingImageActivation]).toBe(true);
    expect(out.viaImage).toBe(false);
  });

  it("missing successor channel is absence of named receipts", () => {
    expect(observeMissingNamedReceipts(undefined, SUCCESSOR_CHANNEL_RECEIPTS)).toBe(true);
    const out = evaluateProductionDelivery({
      compilerRoute: { compiledBy: "unknown-compiler" },
      clientRevision: REVISION_A,
      integrationRevision: REVISION_B,
      receipts: {},
    });
    expect(out.falsePaths[FALSE_PATHS.missingSuccessorChannel]).toBe(true);
    expect(out.viaChannel).toBe(false);
  });

  it("successor asset fetch alone remains insufficient for viaChannel", async () => {
    const integration = await runIntegration({
      clientDom: '<div id="task-list"></div>',
      integrationDom: '<div id="task-list"></div>',
      sentinelBeforeBoot: true,
      booted: true,
      successorDeltaUrls: ["/m/b3-handwritten.js"],
      fetchedSuccessorUrls: ["/m/b3-handwritten.js"],
      delivery: {
        compilerRoute: { compiledBy: "unknown-compiler" },
        clientRevision: REVISION_A,
        integrationRevision: REVISION_B,
        receipts: {},
      },
    });
    expect(integration.successorDeltaReached).toBe(true);
    expect(integration.viaChannel).toBe(false);
    expect(integration.falsePaths[FALSE_PATHS.missingSuccessorChannel]).toBe(true);
    expect(integration.unreachable).toEqual({
      reason: [FALSE_PATHS.missingImageActivation, FALSE_PATHS.missingSuccessorChannel].join(" · "),
      ref: INTEGRATION_UNREACHABLE_REF,
    });
  });

  it("dummy objects cannot earn viaImage or viaChannel", async () => {
    const dummyBooleans = Object.fromEntries(
      [...IMAGE_ACTIVATION_RECEIPTS, ...SUCCESSOR_CHANNEL_RECEIPTS].map((name) => [name, true]),
    );
    const dummyObjects = Object.fromEntries(
      [...IMAGE_ACTIVATION_RECEIPTS, ...SUCCESSOR_CHANNEL_RECEIPTS].map((name) => [name, {}]),
    );
    const fromBooleans = evaluateProductionDelivery({
      compilerRoute: { compiledBy: COMPILED_BY.clientCompiler },
      clientRevision: REVISION_A,
      integrationRevision: REVISION_B,
      receipts: dummyBooleans,
      serverHostActivate: true,
      publishedClientImage: REVISION_A.imageId,
    });
    expect(fromBooleans.falsePaths[FALSE_PATHS.missingImageActivation]).toBe(true);
    expect(fromBooleans.falsePaths[FALSE_PATHS.missingSuccessorChannel]).toBe(true);
    expect(fromBooleans.viaImage).toBe(false);
    expect(fromBooleans.viaChannel).toBe(false);

    const fromObjects = evaluateProductionDelivery({
      compilerRoute: { compiledBy: COMPILED_BY.clientCompiler },
      clientRevision: REVISION_A,
      integrationRevision: REVISION_B,
      receipts: dummyObjects,
    });
    expect(fromObjects.falsePaths[FALSE_PATHS.missingImageActivation]).toBe(true);
    expect(fromObjects.falsePaths[FALSE_PATHS.missingSuccessorChannel]).toBe(true);
    expect(fromObjects.observed.receipts).toEqual([]);
    expect(fromObjects.viaImage).toBe(false);
    expect(fromObjects.viaChannel).toBe(false);

    await expect(validateClientCompilerProductionEvidence({})).rejects.toThrow(
      "production evidence refused: actual FsArtifactStore instance missing",
    );
    await expect(
      validateClientCompilerProductionEvidence({
        stage: "initial",
        store: {},
        tenantId: "synthetic-tenant",
        artifact: { tenantId: "synthetic-tenant", v: "synthetic-version", assets: [] },
        imageId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        manifest: {
          imageId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          projectId: "synthetic-project",
        },
      }),
    ).rejects.toThrow("production evidence refused: actual FsArtifactStore instance missing");
    await expect(validateImageProductionEvidence({}, {})).rejects.toThrow(
      "production evidence refused: client compiler evidence token is not private evidence",
    );
    await expect(validateChannelProductionEvidence({}, {})).rejects.toThrow(
      "production evidence refused: image evidence token is not private evidence",
    );
    const fromArbitraryEvidence = evaluateProductionDelivery({
      compilerRoute: { compiledBy: COMPILED_BY.clientCompiler },
      imageEvidence: { kind: "karst-image-production-evidence" },
      channelEvidence: { kind: "karst-channel-production-evidence" },
    });
    expect(fromArbitraryEvidence.viaImage).toBe(false);
    expect(fromArbitraryEvidence.viaChannel).toBe(false);
  });
});

describe.skipIf(!ENABLED)("direct compiler production delivery", () => {
  it("publishes, activates, and installs the exact successor through Chrome", async () => {
    // @ts-expect-error differential harness entries are untyped ESM
    const { buildStock } = await import("./differential/build-stock.mjs");
    // @ts-expect-error differential harness entries are untyped ESM
    const { buildClient } = await import("./differential/build-client.mjs");
    // @ts-expect-error differential harness entries are untyped ESM
    const { driveCompilerProductionDelivery } = await import("./differential/drive.mjs");
    const stockV2 = await buildStock({ version: "v2" });
    const clientBuild = await buildClient();
    const delivery = await driveCompilerProductionDelivery({
      stockBuilds: { v2: stockV2 },
      clientBuild,
    });
    const evaluated = evaluateProductionDelivery({
      compilerRoute: clientBuild.delivery.compilerRoute,
      clientRevision: clientBuild.delivery.clientRevision,
      integrationRevision: delivery.revision,
      imageEvidence: delivery.imageEvidence,
      channelEvidence: delivery.channelEvidence,
    });
    expect(evaluated.viaImage).toBe(true);
    expect(evaluated.viaChannel).toBe(true);
    expect(evaluated.falsePaths).toEqual({
      [FALSE_PATHS.sameManifestReboot]: false,
      [FALSE_PATHS.missingImageActivation]: false,
      [FALSE_PATHS.missingSuccessorChannel]: false,
    });
    expect(delivery.mutations.compilerCorrespondence).toEqual({
      refused: true,
      reason: "production evidence refused: successor predecessor is not the initial image",
    });
    expect(delivery.mutations.missingActivation).toMatchObject({ refused: true, falsePath: true });
    expect(delivery.mutations.missingChannel).toMatchObject({ refused: true, falsePath: true });
    expect(delivery.initialHtml).not.toContain('id="branch-rev"');
    expect(delivery.finalHtml).toContain('id="branch-rev">2</span>');
    expect(delivery.fetchedSuccessors).toEqual([
      clientBuild.delivery.production.manifests[1].deltas[0].url,
    ]);
  }, 960_000);
});

describe.skipIf(!ENABLED)("ordinary Solid production browser proof", () => {
  it("compiles through the daemon, serves the production client, and runs the full ordinary surface", async () => {
    const clientEcosystemBuilder = await browserProofEcosystemBuilder();
    const sources = [
      {
        path: "app/child.tsx",
        source: 'export function Child(props: {}) { return <span id="lazy-child">lazy</span>; }\n',
      },
      {
        path: "app/lazy.tsx",
        source: `import { lazy } from "solid-js";
export function LazyChild(props: {}) {
  return <span>{lazy(() => import("./child").then((module) => ({ default: module.Child })))({})}</span>;
}
`,
      },
      {
        path: "app/router.tsx",
        source: `import { createRouter } from "@solidjs/router";
export const appRouter = createRouter({ routes: [{ path: "/", component: () => "routed" }] });
`,
      },
      {
        path: "app/main.tsx",
        source: `import { Ref } from "@solid-primitives/refs";
import { Button } from "@kobalte/core/button";
import { createContext, createEffect, createMemo, createSignal, createStore, onCleanup, useContext } from "solid-js";
import { LazyChild } from "./lazy";
import { appRouter as Router } from "./router";
const Context = createContext("context");
function Retired(props: {}) {
  const [retired, setRetired] = createSignal("retired");
  return <span id="retired-value">{retired()}</span>;
}
function Badge(props: {}) { return <span><span id="patch-value">v1</span><Retired /></span>; }
export function App(props: {}) {
  const context = useContext(Context);
  const [store] = createStore({ value: "store" });
  const [selected, setSelected] = createSignal(true);
  const [left, setLeft] = createSignal("left");
  const [right, setRight] = createSignal("right");
  const [nativeValue, setNativeValue] = createSignal("idle");
  const [haltProbe, setHaltProbe] = createSignal("ready");
  const [cycleA, setCycleA] = createSignal(0);
  const [cycleB, setCycleB] = createSignal(0);
  const dependencyValue = createMemo(() => selected() ? left() : right());
  const asyncValue = createMemo(() => Promise.resolve("async-ready"));
  createEffect(() => cycleA(), (value) => { if (value > 0) setCycleB(value + 1); });
  createEffect(() => cycleB(), (value) => { if (value > 0) setCycleA(value + 1); });
  let input: HTMLInputElement;
  const timer = setTimeout(() => {}, 60000);
  const media = matchMedia("(max-width: 1px)");
  onCleanup(() => clearTimeout(timer));
  const loadSelected = () => import(media.matches ? "@solid-primitives/refs" : "solid-js");
  const selectSecond = () => setSelected(false);
  const selectNative = () => setNativeValue("native");
  return <section id="ordinary-solid">
    <input id="callback-ref" ref={(element) => { input = element; element.dataset.refReady = "yes"; }} />
    <span id="context-value">{context}</span>
    <span id="store-value">{store.value}</span>
    <span id="selection-value">{selected() ? "first" : "second"}</span>
    <span id="dependency-value">{dependencyValue()}</span>
    <span id="async-value">{asyncValue()}</span>
    <span id="router-value"><Router /></span>
    <LazyChild />
    <Badge />
    <button id="dynamic-import" onClick={loadSelected}>load</button>
    <Button id="kobalte-button" onClick={selectSecond}>kobalte</Button>
    <button id="cycle-event" onClick={() => setCycleA(1)}>cycle</button>
    <button id="halt-probe" onClick={() => setHaltProbe("changed")}>probe</button>
    <span id="cycle-value">{cycleA()}</span>
    <span id="halt-probe-value">{haltProbe()}</span>
    <button id="native-event" ref={(element) => {
      element.addEventListener("click", selectNative);
      onCleanup(() => element.removeEventListener("click", selectNative));
    }}>native</button>
    <span id="native-value">{nativeValue()}</span>
  </section>;
}
`,
      },
    ];
    const vehicle = {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([
        ["@kobalte/core/button", new Set(["Button"])],
        ["@solid-primitives/refs", new Set(["Ref"])],
        ["@solidjs/router", new Set(["createRouter"])],
        [
          "solid-js",
          new Set([
            "createContext",
            "createEffect",
            "createMemo",
            "createSignal",
            "createStore",
            "lazy",
            "onCleanup",
            "useContext",
          ]),
        ],
      ]),
    };
    const [derived, project] = await Promise.all([
      deriveProject(sources, { routing: undefined, ...vehicle }),
      normalizeProjectModules(sources, vehicle),
    ]);
    const published = new Map<string, Uint8Array>();
    const manifest = await compileRevisionImage({
      project,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
        derived,
        Object.freeze({
          sessionId: "task9-ordinary-solid-browser",
          walEpoch: "task9-ordinary-solid-browser-v1",
          seq: 0,
          projectId: `npr2_b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      ),
      projectId: "task9-ordinary-solid-browser",
      clientEcosystemBuilder,
      ports: {
        publish: async (modules) => {
          for (const module of modules) published.set(module.url, module.bytes);
          return { imageId: asReleaseImageId(`b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
        },
      },
    });
    // This case owns ordinary Solid cold parity. Accepted predecessor/delta
    // continuity and disposal are exercised by the authenticated differential
    // fixture below, whose manifests come from the real project-authoring host.
    const table = manifest.authoredImportTables?.find((row) => row.importer === "app/main.tsx");
    expect(table?.entries.map((entry) => entry.authoredSpecifier).sort()).toEqual([
      "./lazy.tsx",
      "./router.tsx",
      "@kobalte/core/button",
      "@solid-primitives/refs",
      "solid-js",
    ]);
    const lazyTable = manifest.authoredImportTables?.find((row) => row.importer === "app/lazy.tsx");
    expect(lazyTable?.entries.map((entry) => entry.authoredSpecifier).sort()).toEqual([
      "./child",
      "solid-js",
    ]);

    const server = createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<!doctype html><meta charset=utf-8><div id=root></div>");
        return;
      }
      const bytes = published.get(path);
      if (bytes === undefined) {
        response.writeHead(404);
        response.end("missing");
        return;
      }
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(Buffer.from(bytes));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.goto(`http://127.0.0.1:${address.port}/`);
      const cdp = await page.context().newCDPSession(page);
      const journalRecords: Array<{
        txnId: number;
        cause: { kind: string; site?: string; txn?: number };
        rounds: number;
        capVerdict: "ok" | "breached";
        complete: boolean;
        commits: Array<{ cell: string; valueHash: string; round: number }>;
        edgesAdded: Array<{ consumer: string; producer: string; ordinal: number }>;
        edgesRemoved: Array<{ consumer: string; producer: string; ordinal: number }>;
        occurrences: Record<string, string[]>;
        disposed: string[];
        halt?: {
          diagnostic: "KST_SETTLING_ROUND_LIMIT_EXCEEDED";
          sites: string[];
          sitesComplete: boolean;
        };
        stateRoot: string | null;
      }> = [];
      const scriptUrls = new Map<string, string>();
      let closeName: string | undefined;
      let readName: string | undefined;
      let pauseTail = Promise.resolve();
      let debuggerFailure: unknown;
      await cdp.send("Debugger.enable");
      const instrumentation = await cdp.send("Debugger.setInstrumentationBreakpoint", {
        instrumentation: "beforeScriptExecution",
      });
      cdp.on("Debugger.scriptParsed", (event) => {
        scriptUrls.set(event.scriptId, event.url);
      });
      cdp.on("Debugger.paused", (event) => {
        pauseTail = pauseTail.then(async () => {
          try {
            const frame = event.callFrames[0];
            if (frame === undefined) return;
            const scriptUrl = scriptUrls.get(frame.location.scriptId) ?? "";
            if (event.reason === "instrumentation") {
              if (!scriptUrl.endsWith(manifest.library[0]!.url) || closeName !== undefined) return;
              const loaded = await cdp.send("Debugger.getScriptSource", {
                scriptId: frame.location.scriptId,
              });
              const source = loaded.scriptSource;
              const drain = /_drainClose\([^)]*\)\{[^}]*?&&([A-Za-z_$][\w$]*)\(/.exec(source);
              if (drain === null) throw new Error("journal close function not found in library");
              closeName = drain[1];
              const closeStart = source.indexOf(`function ${closeName}(`);
              const closeEnd = source.indexOf("}function", closeStart);
              const closeSource = source.slice(closeStart, closeEnd);
              const closesOpen = /,[A-Za-z_$][\w$]*\+\+,([A-Za-z_$][\w$]*)=!1,/.exec(closeSource);
              if (closesOpen === null) throw new Error("journal close tail not found in library");
              const capVerdict = source.indexOf("capVerdict:");
              const functions = [
                ...source.slice(0, capVerdict).matchAll(/function\s+([A-Za-z_$][\w$]*)\(/g),
              ];
              readName = functions.at(-1)?.[1];
              if (readName === undefined) throw new Error("journal reader not found in library");
              const breakpointOffset = closeStart + closesOpen.index + closesOpen[0].length;
              const lineStart = source.lastIndexOf("\n", breakpointOffset - 1);
              const lineNumber = source.slice(0, breakpointOffset).split("\n").length - 1;
              await cdp.send("Debugger.setBreakpoint", {
                location: {
                  scriptId: frame.location.scriptId,
                  lineNumber,
                  columnNumber: breakpointOffset - lineStart - 1,
                },
              });
              await cdp.send("Debugger.removeBreakpoint", {
                breakpointId: instrumentation.breakpointId,
              });
            } else if (
              closeName !== undefined &&
              readName !== undefined &&
              frame.functionName === closeName
            ) {
              const observed = await cdp.send("Debugger.evaluateOnCallFrame", {
                callFrameId: frame.callFrameId,
                expression: `(() => { const r = ${readName}().at(-1); return {
                  txnId: r.txnId,
                  cause: r.cause,
                  rounds: r.rounds,
                  capVerdict: r.capVerdict,
                  complete: r.complete,
                  commits: r.commits,
                  edgesAdded: r.edgesAdded,
                  edgesRemoved: r.edgesRemoved,
                  occurrences: r.occurrences,
                  disposed: r.disposed,
                  halt: r.halt,
                  stateRoot: r.stateRoot,
                }; })()`,
                returnByValue: true,
              });
              const value = observed.result.value as (typeof journalRecords)[number] | undefined;
              if (value === undefined)
                throw new Error("journal close breakpoint returned no record");
              journalRecords.push(value);
            }
          } catch (error) {
            debuggerFailure = error;
          } finally {
            await cdp.send("Debugger.resume");
          }
        });
      });
      await page.addScriptTag({
        type: "module",
        content: "globalThis.__karstImport = (url) => import(url);",
      });
      const bootRevision = (revision: typeof manifest) =>
        page.evaluate(async (revision) => {
          const diagnostics: unknown[] = [];
          const browserGlobal = globalThis as typeof globalThis & {
            __karstImport(url: string): Promise<Record<string, unknown>>;
            __authoredRequests: string[];
            __stage5: unknown;
          };
          const dynamicImport = browserGlobal.__karstImport;
          browserGlobal.__authoredRequests = [];
          const library = (await dynamicImport(revision.library[0]!.url)) as {
            assertSingleReactiveInstance(): void;
            bootClientRevision(nextRevision: typeof revision, ports: unknown): Promise<unknown>;
            currentClient(): {
              projectNamespace(namespaceId: string): (() => unknown) | undefined;
            };
          };
          let broker: {
            importServed(ref: { url: string }): Promise<unknown>;
            importAuthored(request: {
              tableId: string;
              authoredSpecifier: string;
            }): Promise<unknown>;
          };
          broker = {
            importServed: (ref) => dynamicImport(ref.url),
            importAuthored: async (request) => {
              browserGlobal.__authoredRequests.push(request.authoredSpecifier);
              const admitted = revision.authoredImportTables?.find(
                (row) => row.tableId === request.tableId,
              );
              const entry = admitted?.entries.find(
                (candidate) => candidate.authoredSpecifier === request.authoredSpecifier,
              );
              if (entry === undefined) throw new Error(`unadmitted ${request.authoredSpecifier}`);
              if (entry.target.kind === "module") return broker.importServed(entry.target.ref);
              const namespace = library.currentClient().projectNamespace(entry.target.namespaceId);
              if (namespace === undefined) throw new Error("project namespace missing");
              return namespace();
            },
          };
          const mount = document.querySelector("#root");
          if (!(mount instanceof HTMLElement)) throw new Error("mount missing");
          const bootPorts = {
            moduleBroker: broker,
            importModule: dynamicImport,
            mount,
            invocation: {
              accept: async () => ({
                ok: false as const,
                code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
                fault: "system" as const,
                message: "pre-accept transport/session infrastructure refusal",
                repair: { id: "retry-after" as const, params: { phase: "pre-accept" as const } },
              }),
              acceptServerReference: async () => ({
                ok: false as const,
                code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
                fault: "system" as const,
                message: "pre-accept transport/session infrastructure refusal",
                repair: { id: "retry-after" as const, params: { phase: "pre-accept" as const } },
              }),
            },
            report: (diagnostic: unknown) => diagnostics.push(diagnostic),
          };
          // The journal records read below need `execution.reactiveJournal` on; the settling cap does not.
          await library.bootClientRevision({ ...revision, reactiveJournal: true }, bootPorts);
          browserGlobal.__stage5 = { library, ports: bootPorts, diagnostics };
          library.assertSingleReactiveInstance();
          await new Promise((resolve) => setTimeout(resolve, 0));
          browserGlobal.__authoredRequests = [];
          return {
            diagnostics,
            html: mount.innerHTML,
            callbackRef: document.querySelector("#callback-ref")?.getAttribute("data-ref-ready"),
          };
        }, revision);
      const observed = await bootRevision(manifest);
      expect(observed.diagnostics).toEqual([]);
      await page.waitForFunction(
        () => document.querySelector("#async-value")?.textContent === "async-ready",
      );
      await pauseTail;
      expect(debuggerFailure).toBeUndefined();
      expect(journalRecords.map((record) => record.cause)).toEqual([
        { kind: "explicit", site: "initial-mount" },
        { kind: "async-resume", txn: 1 },
        { kind: "async-resume", txn: 1 },
      ]);
      const mountRecord = journalRecords[0];
      expect(mountRecord).toMatchObject({
        txnId: 1,
        capVerdict: "ok",
        complete: true,
      });
      const dependencyMountEdges =
        mountRecord?.edgesAdded.filter(
          (edge) =>
            edge.producer.startsWith("fw:~signal#") &&
            /^fw:site:app\/main\.tsx#App@~mount#\d+~memo#/.test(edge.consumer),
        ) ?? [];
      const dependencyConsumers = new Map<string, Set<string>>();
      for (const edge of dependencyMountEdges) {
        let producers = dependencyConsumers.get(edge.consumer);
        if (producers === undefined)
          dependencyConsumers.set(edge.consumer, (producers = new Set()));
        producers.add(edge.producer);
      }
      const dependencyEntries = [...dependencyConsumers].filter(
        ([, producers]) => producers.size === 2,
      );
      expect(dependencyEntries, JSON.stringify(mountRecord, null, 2)).toHaveLength(1);
      const [dependencyConsumer, initialDependencyProducers] = dependencyEntries[0]!;
      const asyncRecords = journalRecords.slice(1);
      expect(
        asyncRecords.every(
          (record) =>
            record.cause.kind === "async-resume" &&
            record.cause.txn === mountRecord?.txnId &&
            record.complete,
        ),
      ).toBe(true);
      expect(new Set(asyncRecords.map((record) => record.txnId)).size).toBe(asyncRecords.length);
      expect(asyncRecords.some((record) => record.commits.length > 0)).toBe(true);
      journalRecords.length = 0;
      expect(observed.html).toContain("dynamic-import");
      await page
        .locator("#dynamic-import")
        .evaluate((element: HTMLButtonElement) => element.click());
      await page.waitForFunction(
        () =>
          (globalThis as typeof globalThis & { __authoredRequests?: string[] }).__authoredRequests
            ?.length === 1,
      );
      const firstRequests = await page.evaluate(() =>
        (
          globalThis as typeof globalThis & { __authoredRequests: string[] }
        ).__authoredRequests.splice(0),
      );
      await pauseTail;
      expect(journalRecords.map((record) => record.cause)).toEqual([
        { kind: "explicit", site: "delegated-event" },
      ]);
      journalRecords.length = 0;
      await page.setViewportSize({ width: 1, height: 600 });
      await page
        .locator("#dynamic-import")
        .evaluate((element: HTMLButtonElement) => element.click());
      await page.waitForFunction(
        () =>
          (globalThis as typeof globalThis & { __authoredRequests?: string[] }).__authoredRequests
            ?.length === 1,
      );
      const secondRequests = await page.evaluate(() =>
        (
          globalThis as typeof globalThis & { __authoredRequests: string[] }
        ).__authoredRequests.splice(0),
      );
      await pauseTail;
      expect(journalRecords.map((record) => record.cause)).toEqual([
        { kind: "explicit", site: "delegated-event" },
      ]);
      journalRecords.length = 0;
      expect(observed.callbackRef).toBe("yes");
      expect(observed.html).toContain("context");
      expect(observed.html).toContain("store");
      expect(observed.html).toContain("first");
      expect(observed.html).toContain("routed");
      expect(observed.html).toContain("lazy");
      await page
        .locator("#kobalte-button")
        .evaluate((element: HTMLButtonElement) => element.click());
      await expect(page.locator("#selection-value").textContent()).resolves.toBe("second");
      await expect(page.locator("#async-value").textContent()).resolves.toBe("async-ready");
      await pauseTail;
      expect(journalRecords.map((record) => record.cause)).toEqual([
        { kind: "explicit", site: "delegated-event" },
      ]);
      const dependencyEvent = journalRecords[0];
      const removedLeft = dependencyEvent?.edgesRemoved.find(
        (edge) =>
          edge.consumer === dependencyConsumer && initialDependencyProducers.has(edge.producer),
      );
      const addedRight = dependencyEvent?.edgesAdded.find(
        (edge) =>
          edge.consumer === dependencyConsumer &&
          edge.producer.startsWith("fw:~signal#") &&
          !initialDependencyProducers.has(edge.producer),
      );
      expect(dependencyEvent).toMatchObject({ capVerdict: "ok", complete: true });
      expect(addedRight, JSON.stringify(dependencyEvent, null, 2)).toBeDefined();
      expect(removedLeft?.consumer).toBe(addedRight?.consumer);
      const selectedProducer = [...initialDependencyProducers].find(
        (producer) => producer !== removedLeft?.producer,
      );
      expect(selectedProducer).toBeDefined();
      await expect(page.locator("#dependency-value").textContent()).resolves.toBe("right");
      journalRecords.length = 0;
      await page.locator("#native-event").evaluate((element: HTMLButtonElement) => element.click());
      await page.waitForFunction(
        () => document.querySelector("#native-value")?.textContent === "native",
      );
      await pauseTail;
      expect(journalRecords.map((record) => record.cause)).toEqual([
        { kind: "unattributed", site: "flush" },
      ]);
      journalRecords.length = 0;
      await page.locator("#cycle-event").evaluate((element: HTMLButtonElement) => {
        try {
          element.click();
        } catch {
          // The permanent reactive halt is the expected terminal result of this event.
        }
      });
      await page.waitForFunction(
        () =>
          (
            globalThis as typeof globalThis & {
              __stage5?: { diagnostics?: Array<{ code?: string }> };
            }
          ).__stage5?.diagnostics?.some(
            (diagnostic) => diagnostic.code === "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
          ) === true,
      );
      await pauseTail;
      expect(debuggerFailure).toBeUndefined();
      expect(journalRecords.map((record) => record.cause)).toEqual([
        { kind: "explicit", site: "delegated-event" },
      ]);
      const breachRecord = journalRecords[0];
      expect(breachRecord).toMatchObject({
        rounds: 100,
        capVerdict: "breached",
        complete: true,
        halt: {
          diagnostic: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
          sitesComplete: true,
        },
      });
      expect(breachRecord?.halt?.sites.length).toBeGreaterThan(0);
      expect(breachRecord?.halt?.sites.length).toBeLessThanOrEqual(256);
      expect(breachRecord?.halt?.sites).toEqual([...(breachRecord?.halt?.sites ?? [])].sort());
      expect(new Set(breachRecord?.halt?.sites).size).toBe(breachRecord?.halt?.sites.length);
      expect(breachRecord?.halt?.sites.every((site) => site.includes("app/main.tsx#App"))).toBe(
        true,
      );
      const terminalDiagnostics = await page.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __stage5: { diagnostics: Array<Record<string, unknown>> };
            }
          ).__stage5.diagnostics,
      );
      expect(terminalDiagnostics).toEqual([
        expect.objectContaining({
          code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
          fault: "user",
          repairId: "break-write-cycle",
          params: expect.objectContaining({
            transaction: String(breachRecord?.txnId),
            rounds: 100,
            limit: 100,
            sites: breachRecord?.halt?.sites,
            sitesComplete: true,
          }),
        }),
      ]);
      const committedCycleValue = Number(await page.locator("#cycle-value").textContent());
      expect(committedCycleValue).toBeGreaterThan(0);
      await page.locator("#halt-probe").evaluate((element: HTMLButtonElement) => {
        try {
          element.click();
        } catch {
          // A halted document rejects later reactive work.
        }
      });
      await expect(page.locator("#halt-probe-value").textContent()).resolves.toBe("ready");
      await expect(page.locator("#cycle-value").textContent()).resolves.toBe(
        String(committedCycleValue),
      );
      await expect(page.locator("#patch-value").textContent()).resolves.toBe("v1");

      await page.reload();
      await page.addScriptTag({
        type: "module",
        content: "globalThis.__karstImport = (url) => import(url);",
      });
      const reloaded = await bootRevision(manifest);
      expect(reloaded.diagnostics).toEqual([]);
      await page.locator("#halt-probe").evaluate((element: HTMLButtonElement) => element.click());
      await page.waitForFunction(
        () => document.querySelector("#halt-probe-value")?.textContent === "changed",
      );
      await expect(page.locator("#halt-probe-value").textContent()).resolves.toBe("changed");
      expect(firstRequests).toEqual(["solid-js"]);
      expect(secondRequests).toEqual(["@solid-primitives/refs"]);
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 60_000);
});

describe("T6C pin-owned query binding server rendering", () => {
  it("production renderer pairs query metadata and refuses hostile carriers", async () => {
    const expectPair = async (
      records: Record<string, unknown>,
      queryKey: string,
      sourceId: string,
      binding: string,
      value: string,
    ) => {
      expect(records[`_$karst.query-binding:${queryKey}`]).toMatchObject({
        revision: 3,
        queryKey,
        sourceServerReferenceId: sourceId,
        binding,
      });
      expect(await records[queryKey]).toBe(value);
    };
    const plain = await renderT6CBindingFixture("binding_plain", "plain");
    expect(plain.outcome).toMatchObject({
      kind: "complete",
      failedFragments: [],
      handledErrors: [],
    });
    expect(plain.serverRequests).toBe(1);
    // The current UI renderer pairs every admitted query value, including non-live queries.
    await expectPair(
      t6cHydrationRecords(plain.rendered),
      plain.cacheKey,
      plain.sourceId,
      "binding_plain",
      "server:initial",
    );
    for (const mode of ["reverse-pair", "cached-first-pair"] as const) {
      const fixture = await renderT6CBindingFixture("unused", mode);
      expect(fixture.outcome).toMatchObject({
        kind: "complete",
        failedFragments: [],
        handledErrors: [],
      });
      expect(fixture.requests).toEqual([fixture.cacheKey, fixture.secondCacheKey]);
      expect(fixture.completions).toEqual(
        mode === "reverse-pair"
          ? [fixture.secondCacheKey, fixture.cacheKey]
          : [fixture.cacheKey, fixture.secondCacheKey],
      );
      const records = t6cHydrationRecords(fixture.rendered);
      await expectPair(records, fixture.cacheKey, fixture.sourceId, "binding_1", "server:1");
      if (mode === "reverse-pair") {
        await expectPair(
          records,
          fixture.secondCacheKey,
          fixture.sourceId,
          "binding_2",
          "server:2",
        );
      } else {
        // The second read runs after a native `await` with no owner. Router next.40 writes a query
        // value only where Solid's `isHydratable()` holds, so only its metadata ships (the client
        // drops unpaired metadata); the memo's own record carries the value.
        expect(Object.keys(records).filter((key) => key.includes(fixture.secondCacheKey))).toEqual([
          `_$karst.query-binding:${fixture.secondCacheKey}`,
        ]);
        expect(fixture.rendered).toContain("server:2");
      }
    }
    for (const [mode, reason] of [
      ["source-id-drift", "native-query-metadata-invalid"],
      ["missing-binding", "native-query-metadata-invalid"],
      ["malformed-envelope", "native-query-envelope-missing"],
      ["query-key-drift", "native-query-metadata-invalid"],
      ["serializer-drift", "hydration-serializer-unavailable"],
    ] as const) {
      const fixture = await renderT6CBindingFixture("binding_hostile", mode);
      expect(fixture.outcome, mode).toMatchObject({
        diagnostic: { code: "KST_QUERY_CAPABILITY_INVALID", params: { reason } },
      });
      expect(fixture.rendered, mode).not.toContain("server:initial");
      expect(fixture.rendered, mode).not.toContain("_$karst.query-binding:");
    }
  }, 60_000);
});

describe.skipIf(!ENABLED)("T6C pin-owned query binding hydration proof", () => {
  // Opening B detaches A in the same turn (data.md, "Opening a binding detaches the query's previous
  // binding"), so A's stream closes before B is ready; the accepted value Q stays until a binding is.
  it("withholds replacement Q until B is ready, detaches A when B opens, and keeps Q across one bounded recovery", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity();
    const firstBinding = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const fixture = await renderT6CBindingFixture(firstBinding.handle);
    expect(fixture.rendered).toContain('id="t6c-value"');
    expect(fixture.rendered).toContain("server:initial");
    const client = await buildT6CBindingClient(fixture.sourceId, fixture.hydration);
    expect(fixture.serverRequests).toBe(1);
    expect(fixture.rendered).toContain(`_$karst.query-binding:${fixture.cacheKey}`);
    let streamAClosed = false;
    let replacementGets = 0;
    let releaseStreamA!: () => void;
    let observeStreamB!: () => void;
    let releaseStreamB!: () => void;
    let observeStreamC!: () => void;
    let releaseStreamC!: () => void;
    let observeStreamAClosed!: () => void;
    const streamAGate = new Promise<void>((resolve) => {
      releaseStreamA = resolve;
    });
    const streamBOpened = new Promise<void>((resolve) => {
      observeStreamB = resolve;
    });
    const streamBGate = new Promise<void>((resolve) => {
      releaseStreamB = resolve;
    });
    const streamCOpened = new Promise<void>((resolve) => {
      observeStreamC = resolve;
    });
    const streamCGate = new Promise<void>((resolve) => {
      releaseStreamC = resolve;
    });
    const streamAClosedEvent = new Promise<void>((resolve) => {
      observeStreamAClosed = resolve;
    });
    let successorBinding: ReturnType<typeof registry.mint> | undefined;
    let recoveredBinding: ReturnType<typeof registry.mint> | undefined;
    // The query wire is a host route: serve it as the host serves its routes.
    const server = await nodeHttpEndpoints.serve({ host: "127.0.0.1", port: 0 }, (incoming) =>
      serveHostExchange(
        incoming,
        async (request, response) => {
          const requestPath = new URL(request.url, "http://127.0.0.1").pathname;
          if (requestPath === "/client.js") {
            response.respond(200, { "content-type": "text/javascript" }, client.bootstrap);
            return;
          }
          if (requestPath === `/_server/data/${encodeURIComponent(fixture.sourceId)}`) {
            replacementGets += 1;
            const binding = registry.mint(
              identity,
              {
                streamId: QUERY_WIRE_HEAD.streamId,
                position: String(replacementGets),
              },
              UNKNOWN_READS,
            );
            if (replacementGets === 1) successorBinding = binding;
            else if (replacementGets === 2) recoveredBinding = binding;
            else throw new Error("unexpected extra replacement GET");
            response.respond(
              200,
              {
                "content-type": "application/json",
                "x-server-function-format": "8",
                "x-karst-invocation-id": `inv:t6c:${replacementGets}`,
                "x-karst-query-binding": binding.handle,
              },
              JSON.stringify(replacementGets === 1 ? "server:rejected" : "server:replacement"),
            );
            return;
          }
          if (requestPath === "/_server/query-refresh") {
            {
              const binding = JSON.parse(new TextDecoder().decode(await readBodyBytes(request)))
                .bindings[0];
              if (binding === firstBinding.handle) {
                response.onClosed(() => {
                  streamAClosed = true;
                  observeStreamAClosed();
                });
              }
              const result = await openQueryWire({
                attachment: {
                  lookup: registry.lookup,
                  scanBinding: scriptedScan(registry, async (handle) => {
                    if (handle === firstBinding.handle) {
                      await streamAGate;
                      return factAfterHeadRead();
                    }
                    if (successorBinding?.handle === handle) {
                      observeStreamB();
                      await streamBGate;
                      throw new Error("candidate B failed before ready");
                    }
                    if (recoveredBinding?.handle === handle) {
                      observeStreamC();
                      await streamCGate;
                    }
                    return emptyAfterHeadRead();
                  }),
                },
                pinned: {
                  v: "t6c-browser",
                  releaseImageId: identity.releaseImageId,
                  release() {},
                } as never,
                session: {
                  sessionId: identity.sessionId,
                  incarnation: identity.sessionIncarnation,
                },
                userId: null,
                callerRoles: null,
                activationId: QUERY_WIRE_PINS.activationId,
                wireRequest: { bindings: [binding] },
                response,
              });
              if (!result.ok && !response.committed) {
                response.respond(503, { "content-type": "text/plain" }, "query stream refused");
              }
            }
            return;
          }
          const bytes = client.modules.get(request.url ?? "");
          if (bytes !== undefined) {
            response.respond(200, { "content-type": "text/javascript" }, bytes);
            return;
          }
          const dropSibling =
            request.url === "/missing"
              ? `<script>delete _$HY.r[${JSON.stringify(`_$karst.query-binding:${fixture.cacheKey}`)}]</script>`
              : "";
          response.respond(
            200,
            { "content-type": "text/html" },
            `<!doctype html><meta charset=utf-8>${fixture.hydrationScript}<div id=root>${fixture.rendered}</div>${dropSibling}<script type=module src=/client.js></script>`,
          );
        },
        (response, error) => {
          if (!response.committed)
            response.respond(500, { "content-type": "text/plain" }, String(error));
        },
      ),
    );
    const address = { port: server.port };
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/`);
      try {
        await page.waitForFunction(
          () =>
            (globalThis as typeof globalThis & { __t6c?: { booted?: boolean } }).__t6c?.booted ===
            true,
          undefined,
          { timeout: 5_000 },
        );
      } catch (error) {
        const state = await page.evaluate(() => ({
          fault: (globalThis as typeof globalThis & { __t6cFault?: unknown }).__t6cFault,
          body: document.body.innerHTML,
        }));
        throw new Error(`T6C hydration did not settle: ${JSON.stringify({ pageErrors, state })}`, {
          cause: error,
        });
      }
      const evidence = await page.evaluate(() => {
        const current = (
          globalThis as typeof globalThis & {
            __t6c: {
              readState: unknown;
              networkRequests: number;
              diagnostics: unknown[];
              connections: Array<{ binding: string }>;
            };
          }
        ).__t6c;
        return {
          readState: current.readState,
          networkRequests: current.networkRequests,
          diagnostics: current.diagnostics,
          connections: current.connections,
        };
      });
      expect(evidence).toEqual({
        readState: { status: "idle" },
        networkRequests: 0,
        diagnostics: [],
        connections: [expect.objectContaining({ binding: firstBinding.handle })],
      });
      expect(await page.locator("#t6c-value").textContent()).toBe("server:initial");
      const siblingPresent = await page.evaluate(
        (cacheKey) =>
          Object.hasOwn(
            (globalThis as typeof globalThis & { _$HY?: { r?: Record<string, unknown> } })._$HY
              ?.r ?? {},
            `_$karst.query-binding:${cacheKey}`,
          ),
        fixture.cacheKey,
      );
      expect(siblingPresent).toBe(false);
      const refreshConnection = await page.evaluate(() => {
        const connection = (
          globalThis as typeof globalThis & {
            __t6c: { connections: Array<{ binding: string }> };
          }
        ).__t6c.connections[0]!;
        return connection.binding;
      });
      expect(refreshConnection).toBe(firstBinding.handle);
      await page.evaluate(() =>
        (globalThis as typeof globalThis & { __t6c: { startRead(): void } }).__t6c.startRead(),
      );
      // A read of the checked hydrated value does not wait for its first binding to attach.
      await page.waitForFunction(() => {
        const state = (
          globalThis as typeof globalThis & {
            __t6c?: { readState?: { status?: string; value?: unknown } };
          }
        ).__t6c?.readState;
        return state?.status === "succeeded" && state.value === "server:initial";
      });
      releaseStreamA();
      try {
        await Promise.all([
          Promise.race([
            streamBOpened,
            new Promise<never>((_resolve, reject) =>
              setTimeout(() => reject(new Error("successor stream did not open")), 5_000),
            ),
          ]),
          page.waitForFunction(() => {
            const state = (
              globalThis as typeof globalThis & {
                __t6c?: { readState?: { status?: string; value?: unknown } };
              }
            ).__t6c?.readState;
            return state?.status === "succeeded" && state.value === "server:initial";
          }),
        ]);
      } catch (error) {
        const state = await page.evaluate(() => ({
          evidence: (globalThis as typeof globalThis & { __t6c?: unknown }).__t6c,
          fault: (globalThis as typeof globalThis & { __t6cFault?: unknown }).__t6cFault,
          body: document.body.innerHTML,
        }));
        throw new Error(
          `T6C successor did not open: ${JSON.stringify({ replacementGets, pageErrors, state })}`,
          {
            cause: error,
          },
        );
      }
      await Promise.race([
        streamAClosedEvent,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("predecessor stream did not close")), 5_000),
        ),
      ]);
      expect(streamAClosed).toBe(true);
      const beforeReady = await page.evaluate(() => {
        const evidence = (
          globalThis as typeof globalThis & {
            __t6c: {
              acceptedValue: unknown;
              networkRequests: number;
              connections: Array<{ binding: string; disposed: boolean; events: string[] }>;
            };
          }
        ).__t6c;
        return {
          acceptedValue: evidence.acceptedValue,
          networkRequests: evidence.networkRequests,
          connections: evidence.connections.map(({ binding, disposed, events }) => ({
            binding,
            disposed,
            events,
          })),
        };
      });
      expect(beforeReady).toEqual({
        acceptedValue: "server:initial",
        networkRequests: 1,
        connections: [
          { binding: firstBinding.handle, disposed: true, events: ["refresh"] },
          { binding: successorBinding!.handle, disposed: false, events: [] },
        ],
      });
      expect(await page.locator("#t6c-value").textContent()).toBe("server:initial");
      await page.evaluate(() =>
        (globalThis as typeof globalThis & { __t6c: { startRead(): void } }).__t6c.startRead(),
      );
      await Promise.resolve();
      await expect(
        page.evaluate(
          () =>
            (globalThis as typeof globalThis & { __t6c: { readState: unknown } }).__t6c.readState,
        ),
      ).resolves.toEqual({ status: "pending" });
      releaseStreamB();
      await Promise.all([
        Promise.race([
          streamCOpened,
          new Promise<never>((_resolve, reject) =>
            setTimeout(() => reject(new Error("bounded recovery stream did not open")), 5_000),
          ),
        ]),
        page.waitForFunction(
          () =>
            (globalThis as typeof globalThis & { __t6c?: { readState?: { status?: string } } })
              .__t6c?.readState?.status === "rejected",
        ),
      ]);
      const afterFailure = await page.evaluate(() => {
        const evidence = (
          globalThis as typeof globalThis & {
            __t6c: {
              acceptedValue: unknown;
              networkRequests: number;
              connections: Array<{ binding: string; disposed: boolean; events: string[] }>;
            };
          }
        ).__t6c;
        return {
          acceptedValue: evidence.acceptedValue,
          networkRequests: evidence.networkRequests,
          connections: evidence.connections.map(({ binding, disposed, events }) => ({
            binding,
            disposed,
            events,
          })),
        };
      });
      expect(afterFailure).toEqual({
        acceptedValue: "server:initial",
        networkRequests: 2,
        connections: [
          { binding: firstBinding.handle, disposed: true, events: ["refresh"] },
          { binding: successorBinding!.handle, disposed: true, events: ["failure"] },
          { binding: recoveredBinding!.handle, disposed: false, events: [] },
        ],
      });
      expect(await page.locator("#t6c-value").textContent()).toBe("server:initial");
      await page.evaluate(() =>
        (globalThis as typeof globalThis & { __t6c: { startRead(): void } }).__t6c.startRead(),
      );
      await expect(
        page.evaluate(
          () =>
            (globalThis as typeof globalThis & { __t6c: { readState: unknown } }).__t6c.readState,
        ),
      ).resolves.toEqual({ status: "pending" });
      releaseStreamC();
      await page.waitForFunction(() => {
        const connections = (
          globalThis as typeof globalThis & {
            __t6c?: { connections: Array<{ events: string[] }> };
          }
        ).__t6c?.connections;
        return connections?.[2]?.events.length === 1 && connections[2].events[0] === "ready";
      });
      await page.waitForFunction(() => {
        const state = (
          globalThis as typeof globalThis & {
            __t6c?: { readState?: { status?: string; value?: unknown } };
          }
        ).__t6c?.readState;
        return state?.status === "succeeded" && state.value === "server:replacement";
      });
      expect(await page.locator("#t6c-value").textContent()).toBe("server:replacement");
      expect(pageErrors).toEqual([]);

      expect(replacementGets).toBe(2);
    } finally {
      await browser.close();
      await server.close();
    }
  }, 60_000);
});

describe.skipIf(!ENABLED)("T7B representative native data browser journey", () => {
  it("hydrates, settles form and imperative actions, installs committed data, and disposes", async () => {
    const sources = [
      {
        path: "app/main.tsx",
        source: [
          'import { action, createRouter, query, revalidate, useAction } from "@solidjs/router";',
          'import { createLoadingBoundary, createMemo, createSignal } from "solid-js";',
          'export async function loadTasks(): Promise<readonly string[]> { "use server"; return ["initial"]; }',
          'export async function saveFormTask(prefix: string, form: URLSearchParams): Promise<{ readonly saved: string }> { "use server"; return { saved: prefix + ":form" }; }',
          'export async function saveImperativeTask(): Promise<{ readonly saved: string }> { "use server"; return { saved: "imperative" }; }',
          'export const tasks = query(loadTasks, "t7b-tasks");',
          'export const formSave = action(saveFormTask, "t7b-form-save");',
          'export const imperativeSave = action(saveImperativeTask, "t7b-imperative-save");',
          t7bComponents,
          'const Router = createRouter({ routes: [{ path: "/", component: App, preload: () => tasks() }] });',
          "export default function Root() { return <Router>{(props) => props.children}</Router>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: Object.freeze({
        programId: "program:t7b-browser",
        activationId: "activation:t7b-browser",
      }),
    });
    if (
      derived.nativeSolidDataCompileWitness === undefined ||
      derived.nativeRouterActions === undefined ||
      derived.nativeServerReferences === undefined
    )
      throw new Error("T7B derived native-data authority missing");
    const references = [
      ...derived.nativeSolidDataCompileWitness.serverReferences,
      ...derived.nativeServerReferences.references,
    ];
    const queryReference = references.find((row) => row.exportName === "loadTasks");
    const formReference = references.find((row) => row.exportName === "saveFormTask");
    const imperativeReference = references.find((row) => row.exportName === "saveImperativeTask");
    if (
      queryReference === undefined ||
      formReference === undefined ||
      imperativeReference === undefined
    )
      throw new Error(
        `T7B server references missing: ${references.map((row) => row.exportName).join(",")}`,
      );

    const project = {
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
      autofixCount: derived.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
    };
    const published = new Map<string, Uint8Array>();
    let artifact: AdmittedNativeSolidDataOperationsArtifact | undefined;
    const manifest = await compileRevisionImage({
      project,
      projectId: "t7b-native-browser",
      // The entry renders the Router table as a component, which compiles against the roster.
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
        derived,
        Object.freeze({
          sessionId: "t7b-native-browser",
          walEpoch: "t7b-native-browser-v1",
          seq: 0,
          projectId: `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      ),
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
      nativeRouterActions: derived.nativeRouterActions,
      clientEcosystemBuilder: await browserProofEcosystemBuilder(),
      ports: {
        publish: async (modules, admitted) => {
          for (const module of modules) published.set(module.url, module.bytes);
          artifact = admitted;
          return { imageId: asReleaseImageId(`b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
        },
      },
    });
    if (artifact === undefined)
      throw new Error("T7B production compile omitted its admitted artifact");
    const coldSource = new TextDecoder().decode(published.get(manifest.cold.url));
    expect(coldSource).toContain("getNextElement");
    const admitted = artifact as AdmittedNativeSolidDataOperationsArtifact;
    expect(admitted.operations.actions).toHaveLength(2);
    expect(admitted.operations.queries).toHaveLength(1);
    expect(admitted.operations.serverReferences.map((row) => row.serverReferenceId).sort()).toEqual(
      [
        queryReference.serverReferenceId,
        formReference.serverReferenceId,
        imperativeReference.serverReferenceId,
      ].sort(),
    );

    const serverIdentities = nativeServerIdentitiesV1(nativeSolidDataOperationsOf(admitted));
    const callableKeyOf = (serverReferenceId: string): string => {
      const row = serverIdentities.callables.find(
        (callable) => callable.serverReferenceId === serverReferenceId,
      );
      if (row === undefined) throw new Error(`T7B callable key missing: ${serverReferenceId}`);
      return row.callableKey;
    };
    const serverFixture = await renderT7BServerFixture({
      queryCallableKey: callableKeyOf(queryReference.serverReferenceId),
      formCallableKey: callableKeyOf(formReference.serverReferenceId),
      imperativeCallableKey: callableKeyOf(imperativeReference.serverReferenceId),
    });
    expect(serverFixture.serverRequests).toBe(1);
    expect(serverFixture.pendingBeforeReady).toBe(true);
    expect(serverFixture.rendered).toContain("initial");

    const libraryUrl = manifest.library[0]!.url;
    const bootstrap = await build({
      stdin: {
        contents: `
import { createHttpInvocationTransport } from ${JSON.stringify(join(REPO, "packages/client-runtime/src/invocation-transport.ts"))};
import { bootClientRevision } from ${JSON.stringify(libraryUrl)};
const root = document.querySelector("#root");
const evidence = globalThis.__t7b = {
  booted: false,
  diagnostics: [],
  disposed: false,
  events: [],
  remainingChildren: null,
  responses: [],
};
new MutationObserver((records) => {
  for (const record of records) {
    const target = record.target.nodeType === Node.TEXT_NODE
      ? record.target.parentElement
      : record.target;
    if (target instanceof HTMLElement && target.id.startsWith("t7b-")) {
      evidence.events.push(record.type === "attributes"
        ? target.id + ":busy:" + target.getAttribute("aria-busy")
        : target.id + ":" + target.textContent);
    }
  }
}).observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
const invocation = createHttpInvocationTransport({ fetch: async (url, init) => {
  const requestHeaders = new Headers(init?.headers);
  const requestUrl = new URL(url, location.origin);
  const response = await fetch(url, init);
  const payload = await response.clone().json();
  evidence.responses.push({
    serverReferenceId: decodeURIComponent(
      requestUrl.pathname.slice("/_server/data/".length),
    ),
    invocationId: response.headers.get("x-karst-invocation-id"),
    result: payload.value?.saved,
  });
  return response;
} });
const booted = await bootClientRevision(${JSON.stringify({
          ...manifest,
          // As `publication-store.ts` derives it: the table the compiled stubs resolve through.
          serverIdentities,
        })}, {
  mount: root,
  hydration: { renderId: "t7b", clientOnlySlots: [], derivedRegions: [] },
  moduleBroker: {
    importServed: (reference) => import(reference.url),
    importAuthored: () => Promise.reject(new Error("unexpected authored import")),
  },
  invocation,
  report: (diagnostic) => evidence.diagnostics.push(diagnostic),
});
evidence.dispose = () => {
  booted.dispose?.();
  evidence.disposed = true;
  evidence.remainingChildren = root.childElementCount;
};
evidence.booted = true;
`,
        resolveDir: join(REPO, "packages/client-compiler"),
        sourcefile: "t7b-browser-bootstrap.js",
        loader: "js",
      },
      bundle: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      conditions: ["browser", "import"],
      nodePaths: [join(REPO, "node_modules/.pnpm/node_modules")],
      external: ["/m/*"],
      define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
      plugins: [solidBuildTokensPlugin(false)],
      logLevel: "silent",
      write: false,
    });
    const bootstrapBytes = bootstrap.outputFiles?.[0]?.contents;
    if (bootstrapBytes === undefined) throw new Error("T7B browser bootstrap bundle missing");

    type BrowserRequest = Readonly<{
      method: string;
      serverReferenceId: string;
      format: string | null;
      singleFlight: string | null;
      activeKeys: string | null;
      url: string;
      body: string;
    }>;
    const requests: BrowserRequest[] = [];
    let releaseForm!: () => void;
    let releaseImperative!: () => void;
    let observeForm!: () => void;
    let observeImperative!: () => void;
    const formGate = new Promise<void>((resolve) => {
      releaseForm = resolve;
    });
    const imperativeGate = new Promise<void>((resolve) => {
      releaseImperative = resolve;
    });
    const formObserved = new Promise<void>((resolve) => {
      observeForm = resolve;
    });
    const imperativeObserved = new Promise<void>((resolve) => {
      observeImperative = resolve;
    });
    const server = createServer((request, response) => {
      void (async () => {
        const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
        if (requestUrl.pathname === "/") {
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          response.end(
            `<!doctype html><meta charset=utf-8>${serverFixture.hydrationScript}<div id=root>${serverFixture.rendered}</div><script type=module src=/client.js></script>`,
          );
          return;
        }
        if (requestUrl.pathname === "/client.js") {
          response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
          response.end(Buffer.from(bootstrapBytes));
          return;
        }
        if (requestUrl.pathname.startsWith("/_server/data/")) {
          const chunks: Buffer[] = [];
          for await (const chunk of request) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
          }
          const body = Buffer.concat(chunks).toString("utf8");
          const headers = new Headers(request.headers as Record<string, string>);
          const serverReferenceId = decodeURIComponent(
            requestUrl.pathname.slice("/_server/data/".length),
          );
          requests.push(
            Object.freeze({
              method: request.method ?? "",
              serverReferenceId,
              format: headers.get("x-server-function-format"),
              singleFlight: headers.get("x-single-flight"),
              activeKeys: headers.get("x-karst-active-query-keys"),
              url: requestUrl.pathname + requestUrl.search,
              body,
            }),
          );
          if (request.method === "GET") {
            response.writeHead(200, {
              "content-type": "application/json",
              "x-server-function-format": "8",
              "x-karst-invocation-id": "inv:t7b:initial",
            });
            response.end(JSON.stringify(["explicit"]));
            return;
          }
          let saved: string;
          let invocationId: string;
          if (serverReferenceId === formReference.serverReferenceId) {
            observeForm();
            await formGate;
            const prefix = JSON.parse(requestUrl.searchParams.get("args") ?? "[]") as unknown[];
            saved = String(prefix[0]) + ":" + new URLSearchParams(body).get("value");
            invocationId = "inv:t7b:form";
          } else if (serverReferenceId === imperativeReference.serverReferenceId) {
            observeImperative();
            await imperativeGate;
            JSON.parse(body);
            saved = "imperative";
            invocationId = "inv:t7b:imperative";
          } else {
            response.writeHead(500);
            response.end("unexpected reference");
            return;
          }
          response.writeHead(200, {
            "content-type": "application/json",
            "x-server-function-format": "8",
            "x-single-flight": "true",
            "x-karst-invocation-id": invocationId,
          });
          response.end(
            JSON.stringify({
              value: { saved },
              data: { [serverFixture.cacheKey]: [saved] },
            }),
          );
          return;
        }
        const bytes = published.get(requestUrl.pathname);
        if (bytes === undefined) {
          response.writeHead(404);
          response.end("missing");
          return;
        }
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        response.end(Buffer.from(bytes));
      })().catch((error: unknown) => {
        if (response.headersSent) response.end();
        else {
          response.writeHead(500);
          response.end(error instanceof Error ? error.message : String(error));
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/`);
      try {
        await page.waitForFunction(
          () =>
            (globalThis as typeof globalThis & { __t7b?: { booted?: boolean } }).__t7b?.booted ===
            true,
          undefined,
          { timeout: 5_000 },
        );
      } catch (error) {
        const state = await page.evaluate(() => ({
          evidence: (globalThis as typeof globalThis & { __t7b?: unknown }).__t7b,
          body: document.body.innerHTML,
        }));
        throw new Error(`T7B hydration did not settle: ${JSON.stringify({ pageErrors, state })}`, {
          cause: error,
        });
      }
      await page.waitForFunction(
        () => document.querySelector("#t7b-query")?.textContent === "initial",
      );
      await expect(page.locator("#t7b-imperative-outcome").textContent()).resolves.toBe("pending");
      expect(requests).toEqual([]);

      await page.locator("#t7b-form-submit").click();
      await formObserved;
      await expect(page.locator("#t7b-query").textContent()).resolves.toBe("initial");
      await expect(page.locator("#t7b-form").getAttribute("aria-busy")).resolves.toBe("true");
      expect(requests).toHaveLength(1);
      releaseForm();
      await page.waitForFunction(
        () => document.querySelector("#t7b-query")?.textContent === "form:form",
      );
      expect({
        busy: await page.locator("#t7b-form").getAttribute("aria-busy"),
        errors: pageErrors,
      }).toEqual({ busy: null, errors: [] });
      await expect(page.locator("#t7b-query").textContent()).resolves.toBe("form:form");

      await page.locator("#t7b-imperative").click();
      await imperativeObserved;
      await expect(page.locator("#t7b-query").textContent()).resolves.toBe("form:form");
      await expect(page.locator("#t7b-imperative-outcome").textContent()).resolves.toBe("pending");
      expect(requests).toHaveLength(2);
      releaseImperative();
      await page.waitForFunction(
        () => document.querySelector("#t7b-imperative-outcome")?.textContent === "ok:imperative",
      );
      await expect(page.locator("#t7b-query").textContent()).resolves.toBe("imperative");

      const [formRequest, imperativeRequest] = requests;
      expect(formRequest).toMatchObject({
        method: "POST",
        serverReferenceId: formReference.serverReferenceId,
        format: "3",
        singleFlight: "true",
        body: "value=form",
      });
      expect(
        JSON.parse(new URL(formRequest!.url, "http://t7b.invalid").searchParams.get("args")!),
      ).toEqual(["form"]);
      expect(imperativeRequest).toMatchObject({
        method: "POST",
        serverReferenceId: imperativeReference.serverReferenceId,
        format: "8",
        singleFlight: "true",
      });
      const queryRecord = admitted.operations.queries[0]!;
      for (const actionRequest of requests) {
        const active = decodeActiveQueryKeyRequest(actionRequest.activeKeys);
        expect(active).toMatchObject({
          ok: true,
          request: {
            keys: [{ queryVersion: queryRecord.queryVersion, arguments: [] }],
          },
        });
      }
      const evidence = await page.evaluate(() => {
        const value = (
          globalThis as typeof globalThis & {
            __t7b: {
              booted: boolean;
              diagnostics: unknown[];
              events: string[];
              responses: Array<{
                serverReferenceId: string;
                invocationId: string;
                result: string;
              }>;
            };
          }
        ).__t7b;
        return {
          booted: value.booted,
          diagnostics: value.diagnostics,
          events: value.events,
          responses: value.responses,
        };
      });
      expect(pageErrors).toEqual([]);
      expect(evidence).toEqual({
        booted: true,
        diagnostics: [],
        events: expect.any(Array),
        responses: [
          {
            serverReferenceId: formReference.serverReferenceId,
            invocationId: "inv:t7b:form",
            result: "form:form",
          },
          {
            serverReferenceId: imperativeReference.serverReferenceId,
            invocationId: "inv:t7b:imperative",
            result: "imperative",
          },
        ],
      });
      expect(evidence.events.indexOf("t7b-query:form:form")).toBeGreaterThanOrEqual(0);
      expect(evidence.events.indexOf("t7b-form:busy:null")).toBeGreaterThan(
        evidence.events.indexOf("t7b-query:form:form"),
      );
      expect(evidence.events.indexOf("t7b-query:imperative")).toBeGreaterThanOrEqual(0);
      expect(evidence.events.indexOf("t7b-imperative-outcome:ok:imperative")).toBeGreaterThan(
        evidence.events.indexOf("t7b-query:imperative"),
      );
      expect(requests).toHaveLength(2);

      await page.locator("#t7b-revalidate").click();
      await page.waitForFunction(
        () => document.querySelector("#t7b-query")?.textContent === "explicit",
      );
      expect(requests).toHaveLength(3);
      expect(requests[2]).toMatchObject({
        method: "GET",
        serverReferenceId: queryReference.serverReferenceId,
        format: null,
      });

      await page.evaluate(() =>
        (globalThis as typeof globalThis & { __t7b: { dispose(): void } }).__t7b.dispose(),
      );
      await page.waitForFunction(
        () =>
          (globalThis as typeof globalThis & { __t7b?: { disposed?: boolean } }).__t7b?.disposed ===
          true,
      );
      const cleanup = await page.evaluate(() => {
        const value = (
          globalThis as typeof globalThis & {
            __t7b: { disposed: boolean; remainingChildren: number | null };
          }
        ).__t7b;
        return {
          disposed: value.disposed,
          remainingChildren: value.remainingChildren,
          rootChildren: document.querySelector("#root")?.childElementCount ?? -1,
        };
      });
      expect(cleanup).toEqual({ disposed: true, remainingChildren: 0, rootChildren: 0 });
      expect(requests).toHaveLength(3);
    } finally {
      releaseForm();
      releaseImperative();
      await browser.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 120_000);
});

type SelectiveBoundaryArm = {
  html: string;
  caught: { name: string; message: string } | null;
  errors: string[];
  diagnostics: Array<{
    code: string;
    fault?: string;
    contained?: boolean;
    params?: Record<string, unknown>;
  }>;
};

function ledgerMutationCases() {
  const deliverySlot = "app/main.tsx#TaskList";
  const failedHash = `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const failedImage = `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const failedUrl = `/m/${failedHash.replace(":", "-")}.js`;
  const deliveryParams = {
    kind: "fetch",
    imageId: failedImage,
    fault: "client",
    slot: deliverySlot,
    url: failedUrl,
    hash: failedHash,
  };
  const deliveryAttribution = { fault: "system", repairId: "report-system-fault" } as const;
  const validDelivery = {
    id: "ruling-34d-delivery-failure",
    held: true,
    documentToken: true,
    failed: {
      landed: [],
      failed: [
        {
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          ...deliveryAttribution,
          params: deliveryParams,
        },
      ],
    },
    covering: { landed: [], failed: [] },
    coveringState: {
      reloads: 1,
      coveringSlotPresent: true,
      stableSibling: {
        sameNode: true,
        parentId: "root",
        text: "stable-outside-task-list",
      },
    },
    healed: { landed: [deliverySlot], failed: [{ code: "KST_SIGNAL_STATE_REINITIALIZED" }] },
    fallbackState: {
      failedSlotAbsent: false,
      rootChildIds: ["task-list", "delivery-stable-sibling"],
      stableSibling: {
        sameNode: true,
        parentId: "root",
        text: "stable-outside-task-list",
      },
    },
    healedState: {
      healedSlotPresent: true,
      stableSibling: {
        sameNode: true,
        parentId: "root",
        text: "stable-outside-task-list",
      },
    },
    state: {
      draft: "beta",
      rows: [],
      branchRev: "2",
    },
    pageState: {
      sameDocument: true,
      reloads: 0,
      diagnostics: [
        {
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          ...deliveryAttribution,
          message: "KST_CLIENT_REVISION_DELIVERY_REFUSED: patch delivery refused",
          params: deliveryParams,
        },
      ],
    },
  };
  const validUnclaimed = {
    id: "ruling-34c-unclaimed-authored-error",
    stock: { halted: true, lastGood: true },
    client: {
      halted: false,
      lastGood: true,
      state: { sibling: "sibling-after-recover" },
      diagnostic: { code: "KST_UNCAUGHT_REACTIVE_ERROR" },
    },
  };
  const caught = { name: "Error", message: "authored boundary fixture" };
  const fallbackHtml = '<span id="authored-fallback">authored fallback</span>';
  const selectiveParams = {
    slot: "app/main.tsx#BoundaryFixture",
    url: "http://127.0.0.1:1/host.mjs",
    line: "1",
    column: "1",
    causeMessage: caught.message,
  };
  const selectiveMessage = "KST_UNCAUGHT_REACTIVE_ERROR: authored component or node threw";
  const selectiveReport = {
    code: "KST_UNCAUGHT_REACTIVE_ERROR",
    fault: "user",
    repairId: "fix-node-body",
    message: selectiveMessage,
    params: selectiveParams,
    contained: true as boolean | undefined,
  };
  const validSelective = {
    id: "selective-authored-boundary",
    stock: {
      html: fallbackHtml,
      caught,
      errors: [] as string[],
      diagnostics: [] as (typeof selectiveReport)[],
    },
    client: {
      html: fallbackHtml,
      caught,
      errors: [
        `KST_UNCAUGHT_REACTIVE_ERROR:${selectiveMessage}:${JSON.stringify(selectiveParams)}`,
      ],
      diagnostics: [selectiveReport],
    },
  };
  const baseCases = {
    twoArm: [validUnclaimed, validSelective],
    clientOnly: [validDelivery],
    reveal: {
      stock: { bareHolds: true, latestStreams: true },
      client: { bareHolds: true, latestStreams: true },
    },
  };
  return {
    baseCases,
    deliveryParams,
    deliverySlot,
    validDelivery,
    validSelective,
    validUnclaimed,
  };
}

describe("differential ledger rejects mutated rows", () => {
  it("rejects undeclared, stopped, suppressed and extra rows", () => {
    const { baseCases, validDelivery, validUnclaimed } = ledgerMutationCases();
    expect(evaluateLedger(baseCases, { clientVsStock: 0 }).failures).toEqual([]);

    const undeclaredPatch = evaluateLedger(baseCases, { clientVsStock: 1 });
    expect(undeclaredPatch.twoArm).toEqual({ total: 3, declared: 2, undeclared: 1 });
    expect(undeclaredPatch.failures).toContain("undeclared two-arm divergence: patch-path");

    const declaredStops = evaluateLedger(
      {
        ...baseCases,
        twoArm: [{ ...validUnclaimed, client: validUnclaimed.stock }, baseCases.twoArm[1]!],
      },
      { clientVsStock: 0 },
    );
    expect(declaredStops.twoArm.declared).toBe(1);
    expect(declaredStops.failures).toContain(
      "declared divergence stopped diverging: unhandled-error hook",
    );

    const suppressedDiag3327 = evaluateLedger(
      {
        ...baseCases,
        clientOnly: [
          {
            ...validDelivery,
            pageState: { ...validDelivery.pageState, diagnostics: [] },
          },
        ],
      },
      { clientVsStock: 0 },
    );
    expect(suppressedDiag3327.clientOnly.held).toBe(0);
    expect(suppressedDiag3327.failures).toContain("client-only delivery failure row did not hold");

    const extraTwoArm = evaluateLedger(
      {
        ...baseCases,
        twoArm: [
          ...baseCases.twoArm,
          { id: "undeclared-extra", stock: { value: 1 }, client: { value: 2 } },
        ],
      },
      { clientVsStock: 0 },
    );
    expect(extraTwoArm.twoArm).toEqual({ total: 3, declared: 2, undeclared: 1 });
    expect(extraTwoArm.failures).toContain("undeclared two-arm divergence: undeclared-extra");
  });

  // The declared divergence is the client's one contained user-fault report alone: a different
  // fallback, caught error, code, slot or cause, no report, two reports, a report not contained, or
  // a stock log fails the row.
  it("rejects a selective authored-boundary divergence beyond the declared report", () => {
    const { baseCases, validUnclaimed, validSelective } = ledgerMutationCases();
    const failed =
      "selective authored boundary did not hold: same fallback plus one contained report";
    const report = validSelective.client.diagnostics[0]!;
    const withReport = (changed: Partial<typeof report>) => ({
      ...validSelective,
      client: { ...validSelective.client, diagnostics: [{ ...report, ...changed }] },
    });
    const mutations = [
      { ...validSelective, client: { ...validSelective.client, html: "<span>other</span>" } },
      {
        ...validSelective,
        client: {
          ...validSelective.client,
          errors: [...validSelective.client.errors, ...validSelective.client.errors],
          diagnostics: [report, report],
        },
      },
      {
        ...validSelective,
        client: {
          ...validSelective.client,
          errors: [
            validSelective.client.errors[0]!.replaceAll(
              "KST_UNCAUGHT_REACTIVE_ERROR",
              "KST_AUTHORED_CODE_FAILED",
            ),
          ],
          diagnostics: [{ ...report, code: "KST_AUTHORED_CODE_FAILED" }],
        },
      },
      withReport({ params: { ...report.params, causeMessage: "another cause" } }),
      withReport({ contained: undefined }),
      withReport({ fault: "system" }),
      {
        ...validSelective,
        client: { ...validSelective.client, caught: { name: "Error", message: "other" } },
      },
      { ...validSelective, client: { ...validSelective.client, errors: [] } },
      withReport({ params: { ...report.params, slot: "app/main.tsx#Other" } }),
      { ...validSelective, stock: { ...validSelective.stock, errors: ["window.error: x"] } },
    ];
    for (const selective of mutations) {
      const mutation = evaluateLedger(
        { ...baseCases, twoArm: [validUnclaimed, selective] },
        { clientVsStock: 0 },
      );
      expect(mutation.failures).toContain(failed);
    }
  });

  it("rejects an independent client-only raw fresh-state failure", () => {
    const { baseCases, validDelivery } = ledgerMutationCases();
    const mutation = evaluateLedger(
      {
        ...baseCases,
        clientOnly: [
          {
            ...validDelivery,
            state: { ...validDelivery.state, draft: "carried" },
          },
        ],
      },
      { clientVsStock: 0 },
    );
    expect(mutation.clientOnly.held).toBe(0);
    expect(mutation.failures).toContain("client-only delivery failure row did not hold");
  });
});

describe.skipIf(!ENABLED)("differential gate", () => {
  let out: {
    stockVerified: boolean;
    usedBarePlugin: boolean;
    usedPreset: boolean;
    steps: { stock: number; client: number };
    backend: { optionsEqual: boolean };
    divergences: {
      clientVsStock: number;
      edges: number | null;
      effectOrder: number | null;
      errorLog: number;
      errorLogEmpty: boolean;
      emptySnapshots: number;
      dom: number;
      notMeasured?: Record<string, { reason: string }>;
    };
    liveness: { client: { nodeIds: number | null; sites: number } };
    leftovers: {
      showStock: number | null;
      showClient: number | null;
      forStock: number | null;
      forClient: number | null;
    };
    leftoverHeuristics: {
      showStock: LeftoverHeuristics | null;
      showClient: LeftoverHeuristics | null;
      forStock: LeftoverHeuristics | null;
      forClient: LeftoverHeuristics | null;
    };
    integration: {
      booted: boolean;
      viaChannel: boolean;
      viaImage: boolean;
      domMatchesClient: boolean;
      singleInstanceEnforced: boolean;
      successorDeltaReached: boolean;
      successorDeltaUrls: string[];
      falsePaths: Record<string, boolean>;
      observed: {
        compiledBy: string | null;
        clientRevision: { imageId: string | null; projectId: string | null } | null;
        integrationRevision: { imageId: string | null; projectId: string | null } | null;
        receipts: readonly string[];
        production: null | {
          tenantId: string;
          artifacts: Array<{
            v: string;
            tenantId: string;
            imageId: string;
            assets: string[];
          }>;
          manifests: Array<{
            imageId: string;
            projectId: string;
            cold: { url: string; hash: string };
            library: Array<{ url: string; hash: string }>;
            applicationPlan: {
              imageId: string;
              disposals: readonly unknown[];
            };
            predecessorImageId?: string;
            deltas?: Array<{ slot: string; url: string; hash: string }>;
          }>;
          imageActivation: {
            requestedVersion: string;
            currentVersion: string;
            healthStatus: number;
            healthServing: string;
          };
          channelActivation: {
            requestedVersion: string;
            currentVersion: string;
            healthStatus: number;
            healthServing: string;
          };
          channelEvent: {
            type: string;
            dispatched: boolean;
            received: boolean;
            receiver: string;
            imageId: string;
            projectId: string;
          };
          applyResult: { landed: string[]; failed: unknown[] };
          gets: {
            initial: Array<{
              path: string;
              status: number;
              cacheControl: string;
              exactBytes: boolean;
            }>;
            successor: Array<{
              path: string;
              status: number;
              cacheControl: string;
              exactBytes: boolean;
            }>;
          };
          finalDom: string;
        };
      };
      productionObjects: {
        roster: readonly string[];
        viaImage: readonly string[];
        viaChannel: readonly string[];
      };
      mutations: {
        compilerCorrespondence: {
          refused: boolean;
          reason: string;
        };
        missingActivation: {
          refused: boolean;
          viaImage: boolean;
          viaChannel: boolean;
          falsePath: boolean;
        };
        missingChannel: {
          refused: boolean;
          viaImage: boolean;
          viaChannel: boolean;
          falsePath: boolean;
        };
      };
      unreachable?: { reason: string; ref: string };
    };
    knownRefusals: Array<{ construct: string; code?: string; reason: string }>;
    baseline: { stepsPassed: number; stepsTotal: number; errors: unknown[] };
    prePatchFunctional: {
      clientVsStock: number;
      dom: number;
      effectOrder: number | null;
      errorLog: number;
    };
    patchDivergences: {
      clientVsStock: number;
      dom: number;
      effectOrder: number;
      errorLog: number;
      errorLogEmpty: boolean;
      emptySnapshots: number;
    };
    patchExit: {
      passed: boolean;
      patches: PatchObservation[];
    };
    ledger: {
      twoArm: { total: number; declared: number; undeclared: number };
      clientOnly: { total: number; held: number };
      failures: string[];
    };
    differentialSummary: string;
    reveal: {
      stock: { bareHolds: boolean; latestStreams: boolean };
      client: { bareHolds: boolean; latestStreams: boolean };
    };
    selectiveBoundary: {
      stock: SelectiveBoundaryArm;
      client: SelectiveBoundaryArm;
    };
    unclaimedError: {
      stock: { halted: boolean; lastGood: boolean };
      client: {
        halted: boolean;
        lastGood: boolean;
        state: { sibling: string };
        diagnostic: { code: string; params: Record<string, string> } | null;
      };
    };
    deliveryFailure: {
      held: boolean;
      documentToken: boolean;
      failedIdentity: {
        imageId: string;
        slot: string;
        url: string;
        hash: string;
      };
      failed: unknown;
      covering: unknown;
      coveringState: unknown;
      healed: unknown;
      fallbackState: unknown;
      healedState: unknown;
      pageState: { diagnostics: unknown[]; sameDocument: boolean; reloads: number };
    };
    reloadInstrumentation: {
      requested: number;
      navigationObserved: boolean;
      readyAfterNavigation: boolean;
      applicationFailure: string | null;
      inPageFailure: string | null;
      collision: {
        requested: number;
        navigationObserved: boolean;
        readyAfterNavigation: boolean;
        applicationFailure: string | null;
        inPageFailure: string | null;
      };
      preNavigationFailure: {
        requested: number;
        navigationObserved: boolean;
        readyAfterNavigation: boolean;
        applicationFailure: string | null;
        inPageFailure: string | null;
      };
    };
    sourcePolicy: {
      importsStable: boolean;
      revealRewriteFree: boolean;
      successorStockBackendsVerified: boolean;
    };
    componentResults: {
      stock: unknown;
      client: unknown;
      productionInitial: unknown;
      productionSuccessor: unknown;
      agreement: boolean;
    };
    stageA: {
      stock: StageAObservation;
      client: StageAObservation;
      productionImage: StageAObservation;
      productionChannel: StageAObservation;
      pending: Record<string, string>;
      evaluations: {
        stock: StageAEvaluation;
        client: StageAEvaluation;
        productionImage: StageAEvaluation;
        productionChannel: StageAEvaluation;
      };
      agreement: boolean;
      errorsEmpty: boolean;
      mutations: Array<{
        id: string;
        cases: string[];
        rejected: boolean;
        failures: string[];
      }>;
      mutationSensitive: boolean;
      wrongModeMutations: Array<{
        id: string;
        cases: string[];
        expected: string;
        actual: string;
        textMatches: boolean;
        rejected: boolean;
      }>;
      wrongModeSensitive: boolean;
    };
    lifecycle: {
      exactSuccessor: {
        patches: Array<{
          version: string;
          plannedDisposals: number;
          stateContinued: boolean;
          disposedAndRemounted: boolean;
          sameHost: boolean;
          taskListCount: number | null;
        }>;
        stateContinued: boolean;
        disposedAndRemounted: boolean;
        singleMount: boolean;
      };
    };
  };

  beforeAll(() => {
    const child = spawnSync(
      process.execPath,
      ["packages/client-compiler/test/differential/gate.mjs", "--json"],
      {
        cwd: REPO,
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_PATH: [join(REPO, "node_modules/.pnpm/node_modules"), process.env.NODE_PATH]
            .filter(Boolean)
            .join(delimiter),
          KARST_DIFFERENTIAL_ACCEPTED_CACHE_PRODUCER:
            process.env.KARST_DIFFERENTIAL_ACCEPTED_CACHE_PRODUCER ?? String(process.pid),
        },
        maxBuffer: 64 << 20,
      },
    );
    expect(child.status, child.stderr).toBe(0);
    process.stderr.write(child.stderr);
    out = JSON.parse(child.stdout);
  }, 600_000);

  it("the stock arm compiled the fixture with the bare plugin and a pinned babel digest", () => {
    expect(out.stockVerified).toBe(true);
    expect(out.usedBarePlugin).toBe(true);
    expect(out.usedPreset).toBe(false);
  });

  it("both arms ran the same non-zero number of steps", () => {
    expect(out.steps.stock).toBe(out.steps.client);
    expect(out.steps.client).toBeGreaterThan(0);
  });

  it("every step snapshot is non-empty", () => {
    expect(out.divergences.emptySnapshots).toBe(0);
  });

  it("both arms' merged backend options are equal", () => {
    expect(out.backend.optionsEqual).toBe(true);
  });

  it("client vs stock: 0 divergences over the covered surface (includes edges)", () => {
    expect(out.divergences.clientVsStock).toBe(0);
    expect(out.divergences.dom).toBe(0);
    expect(out.divergences.errorLog).toBe(0);
    expect(out.divergences.errorLogEmpty).toBe(true);
  });

  it("effectOrder is not-measured: fixture has no createEffect", () => {
    expect(out.divergences.effectOrder).toBeNull();
    expect(out.divergences.notMeasured?.effectOrder?.reason).toBe("fixture-has-no-createEffect");
  });

  it("edge lifetime: 0 leftover nodes after Show-off and For-remove, and kept is armed", () => {
    expect(out.divergences.edges).toBe(0);
    expect(out.leftovers.showStock).toBe(0);
    expect(out.leftovers.showClient).toBe(0);
    expect(out.leftovers.forStock).toBe(0);
    expect(out.leftovers.forClient).toBe(0);
    for (const key of ["showStock", "showClient", "forStock", "forClient"] as const) {
      const h = out.leftoverHeuristics[key];
      expect(h, `${key} heuristics present`).toBeTruthy();
      expect(h!.kept.armed, `${key} kept armed`).toBe(true);
      expect(h!.kept.mustLeaveSize, `${key} mustLeave non-empty`).toBeGreaterThan(0);
      expect(h!.kept.mustLeaveSize, `${key} mustLeave is a subset`).toBeLessThan(
        h!.kept.beforeSize,
      );
      expect(h!.disposed.armed, `${key} disposed armed`).toBe(true);
      expect(h!.leaveSet.armed, `${key} leaveSet armed`).toBe(true);
      expect(h!.leaveSet.count, `${key} leaveSet matches pin`).toBe(0);
      expect(h!.leaveSet.kind, `${key} leaveSet is a set`).toBe("set");
      expect(h!.leaveSet.drop, `${key} leaveSet drop`).toBeGreaterThan(0);
      expect(h!.leaveSet.keys?.length, `${key} leaveSet keys`).toBe(h!.leaveSet.drop);
      expect(h!.leaveSet.unpathed ?? 0, `${key} leaveSet unpathed`).toBe(0);
    }
    expect(out.leftoverHeuristics.showStock!.kept.tightMustLeave).toBe(true);
    expect(out.leftoverHeuristics.showClient!.kept.tightMustLeave).toBe(true);
  });

  it("leftover walk had an owner: nodeIds is non-zero (not the empty-emit floor)", () => {
    // nodeIds is Math.max(_nodeId count, walked nodes.size). The floor is sites.
    expect(out.liveness.client.nodeIds).toBeGreaterThan(0);
  });

  it("liveness is above a floor in the production build", () => {
    expect(out.liveness.client.sites).toBeGreaterThanOrEqual(6);
  });

  it("boots the accepted image and installs the accepted successor through the browser channel", () => {
    expect(out.integration.booted).toBe(true);
    expect(out.integration.domMatchesClient).toBe(true);
    expect(out.integration.singleInstanceEnforced).toBe(true);
    expect(out.integration.successorDeltaReached).toBe(true);
    expect(out.integration.successorDeltaUrls).toHaveLength(1);
    expect(out.integration.viaImage).toBe(true);
    expect(out.integration.viaChannel).toBe(true);
    const { preNavigationFailure: _preNavigationFailure, ...reloadInstrumentation } =
      out.reloadInstrumentation;
    expect(reloadInstrumentation).toEqual({
      requested: 1,
      navigationObserved: true,
      readyAfterNavigation: true,
      applicationFailure: null,
      inPageFailure: null,
      collision: {
        requested: 1,
        navigationObserved: true,
        readyAfterNavigation: true,
        applicationFailure:
          "applyPatch invariant failed after: Execution context was destroyed, most likely because of a navigation.",
        inPageFailure:
          "applyPatch invariant failed after: Execution context was destroyed, most likely because of a navigation.",
      },
    });
    expect(out.integration.falsePaths).toEqual({
      [FALSE_PATHS.sameManifestReboot]: false,
      [FALSE_PATHS.missingImageActivation]: false,
      [FALSE_PATHS.missingSuccessorChannel]: false,
    });
    expect(out.integration.mutations).toEqual({
      compilerCorrespondence: {
        refused: true,
        reason: "production evidence refused: successor predecessor is not the initial image",
      },
      missingActivation: {
        refused: true,
        viaImage: false,
        viaChannel: false,
        falsePath: true,
      },
      missingChannel: {
        refused: true,
        viaImage: true,
        viaChannel: false,
        falsePath: true,
      },
    });
    expect(out.integration.observed.compiledBy).toBe(COMPILED_BY.clientCompiler);
    expect(out.integration.observed.clientRevision).not.toEqual(
      out.integration.observed.integrationRevision,
    );
    expect(out.integration.observed.integrationRevision?.imageId).toEqual(
      expect.stringMatching(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`)),
    );
    expect(out.integration.observed.integrationRevision?.projectId).toMatch(
      new RegExp(`^npr2_b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
    expect(out.integration.observed.receipts).toEqual(PRODUCTION_OBSERVATION_ROSTER);
    expect(out.integration.productionObjects).toEqual(PRODUCTION_OBJECTS);
    const production = out.integration.observed.production;
    expect(production).not.toBeNull();
    if (production === null) throw new Error("production evidence missing");
    expect(production.tenantId).toBe("solid-differential-todo");
    expect(production.artifacts).toHaveLength(2);
    for (const artifact of production.artifacts) {
      expect(artifact.tenantId).toBe(production.tenantId);
      expect(artifact.v).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(artifact.imageId).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(artifact.assets.length).toBeGreaterThan(0);
    }
    const [initialManifest, successorManifest] = production.manifests;
    expect(out.integration.observed.integrationRevision?.projectId).toBe(
      successorManifest!.projectId,
    );
    expect(out.integration.observed.integrationRevision?.imageId).toBe(successorManifest!.imageId);
    expect(initialManifest!.imageId).toBe(initialManifest!.applicationPlan.imageId);
    expect(successorManifest!.imageId).toBe(successorManifest!.applicationPlan.imageId);
    expect(production.artifacts[0]!.assets).toContain(initialManifest!.cold.url.slice(1));
    expect(production.artifacts[1]!.assets).toContain(successorManifest!.cold.url.slice(1));
    expect(successorManifest!.imageId).not.toBe(initialManifest!.imageId);
    expect(successorManifest!.projectId).not.toBe(initialManifest!.projectId);
    expect(initialManifest!.cold.url).toBe(`/m/${initialManifest!.cold.hash.replace(":", "-")}.js`);
    expect(initialManifest!.library.length).toBeGreaterThan(0);
    expect(initialManifest!.deltas).toBeUndefined();
    expect(successorManifest!.predecessorImageId).toBe(initialManifest!.imageId);
    expect(successorManifest!.deltas).toEqual([
      {
        slot: "app/main.tsx#TaskList",
        url: expect.stringMatching(
          new RegExp(`^/m/b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js$`),
        ),
        hash: expect.stringMatching(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`)),
      },
    ]);
    expect(production.imageActivation).toEqual({
      requestedVersion: production.artifacts[0]!.v,
      currentVersion: production.artifacts[0]!.v,
      healthStatus: 200,
      healthServing: production.artifacts[0]!.v,
    });
    expect(production.channelActivation).toEqual({
      requestedVersion: production.artifacts[1]!.v,
      currentVersion: production.artifacts[1]!.v,
      healthStatus: 200,
      healthServing: production.artifacts[1]!.v,
    });
    const gets = [...production.gets.initial, ...production.gets.successor];
    expect(gets.length).toBeGreaterThanOrEqual(4);
    for (const get of gets) {
      expect(get.status).toBe(200);
      // A project module at `/m/`, or a release library module at `/m/r/`.
      expect(get.path).toMatch(
        new RegExp(`^/m/(?:r/)?b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js$`),
      );
      expect(get.cacheControl).toBe("public, max-age=31536000, immutable");
      expect(get.exactBytes).toBe(true);
    }
    expect(production.gets.successor.map((get) => get.path)).toEqual(
      out.integration.successorDeltaUrls,
    );
    expect(production.channelEvent).toEqual({
      type: "karst:client-revision",
      dispatched: true,
      received: true,
      receiver: "__KARST_APPLY_PATCH",
      imageId: successorManifest!.imageId,
      projectId: successorManifest!.projectId,
    });
    // The successor carries state, so its one failed row is the KST_SIGNAL_STATE_REINITIALIZED continuity report.
    expect(production.applyResult.landed).toEqual(["app/main.tsx#TaskList"]);
    expect(blockingPatchDiagnostics(production.applyResult.failed)).toEqual([]);
    expect(
      (production.applyResult.failed as readonly { readonly code: string }[]).map(
        (row) => row.code,
      ),
    ).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(production.finalDom).toContain('id="branch-rev">2</span>');
    expect(out.integration.unreachable).toEqual({
      reason: "",
      ref: INTEGRATION_UNREACHABLE_REF,
    });
  });

  it("propagates an application failure before navigation reaches the reload port", () => {
    const authored = "probe authored failure before navigation";
    expect(out.reloadInstrumentation.preNavigationFailure).toMatchObject({
      requested: 0,
      navigationObserved: false,
      readyAfterNavigation: true,
      inPageFailure: authored,
    });
    expect(out.reloadInstrumentation.preNavigationFailure.applicationFailure).toBe(authored);
  });

  it("knownRefusals is non-empty and matches the pinned set", () => {
    expect(out.knownRefusals.length).toBeGreaterThan(0);
    expect(out.knownRefusals).toEqual(KNOWN_REFUSALS);
  });

  it("known-good baseline: every stock expectation holds", () => {
    expect(out.baseline.stepsPassed).toBe(out.baseline.stepsTotal);
  });

  it("known-good baseline: stock error log empty", () => {
    expect(out.baseline.errors).toEqual([]);
  });

  it("keeps the functional baseline and has no undeclared patch divergence", () => {
    expect(out.prePatchFunctional).toEqual({
      clientVsStock: 0,
      dom: 0,
      effectOrder: null,
      errorLog: 0,
    });
    expect(out.patchDivergences).toMatchObject({
      clientVsStock: 0,
      dom: 0,
      effectOrder: 0,
      errorLog: 0,
      errorLogEmpty: true,
      emptySnapshots: 0,
    });
  });

  it("carries the draft and resets the rows through both exact-successor patches", () => {
    expect(out.patchExit.passed).toBe(true);
    expect(out.patchExit.patches.map((patch) => patch.version)).toEqual(["v2", "v3"]);
    const v2 = out.patchExit.patches[0]!;
    const v3 = out.patchExit.patches[1]!;

    expect(v2.applied?.landed).toEqual(["app/main.tsx#TaskList"]);
    expect(v3.applied?.landed).toEqual(["app/main.tsx#TaskList"]);
    expect(blockingPatchDiagnostics(v2.applied?.failed)).toEqual([]);
    expect(blockingPatchDiagnostics(v3.applied?.failed)).toEqual([]);
    expect(v2.clientState).toMatchObject({
      draft: "beta",
      rows: [],
      branchRev: "2",
    });
    expect(v2.stockState).toMatchObject({
      draft: "",
      rows: [],
      branchRev: "2",
    });
    expect(v3.clientState).toMatchObject({ draft: "saved", rows: [], branchRev: "3" });
    expect(v3.stockState).toMatchObject({ draft: "", rows: [], branchRev: "3" });
  });

  it("retains corresponding focus and scroll nodes while remounting an unmatched button", () => {
    for (const patch of out.patchExit.patches) {
      expect(patch.transientBefore).toEqual({ focused: true, scrollTop: 31 });
      expect(patch.transientLost).toMatchObject({
        sameFocusNode: true,
        sameScrollNode: true,
        unmatchedRemounted: true,
        focusLost: false,
        scrollLost: false,
        scrollTop: 31,
      });
    }
  });

  it("exercises exactly the three ledger rows", () => {
    expect(out.differentialSummary).toBe(
      "two-arm divergences: 2 (declared: 2, undeclared: 0); client-only rows: 1 (held: 1)",
    );
    expect(out.ledger).toMatchObject({
      twoArm: { total: 2, declared: 2, undeclared: 0 },
      clientOnly: { total: 1, held: 1 },
      failures: [],
    });
    expect(out.unclaimedError).toMatchObject({
      stock: { halted: true, lastGood: true },
      client: {
        halted: false,
        lastGood: true,
        state: { sibling: "sibling-after-recover" },
        diagnostic: { code: "KST_UNCAUGHT_REACTIVE_ERROR" },
      },
    });
    expect(out.unclaimedError.client.diagnostic?.params).toEqual({
      causeMessage: "unclaimed authored error",
      slot: "app/main.tsx#UnclaimedFixture",
      url: expect.stringMatching(/\/host\.mjs$/),
      line: expect.stringMatching(/^\d+$/),
      column: expect.stringMatching(/^\d+$/),
    });
    expect(
      readFileSync(fileURLToPath(new URL("./differential/host.mjs", import.meta.url)), "utf8"),
    ).not.toContain("error.stack =");

    const { deliveryParams, deliverySlot } = ledgerMutationCases();
    expect(out.deliveryFailure.held).toBe(true);
    expect(out.deliveryFailure.failedIdentity).toEqual({
      imageId: out.integration.observed.production?.manifests[1]?.imageId,
      slot: deliveryParams.slot,
      url: deliveryParams.url,
      hash: deliveryParams.hash,
    });
    const observedDeliveryParams = {
      ...deliveryParams,
      imageId: out.deliveryFailure.failedIdentity.imageId,
    };
    // The attribution pair travels with the diagnostic from the emit site to
    // the page port. Pinning it here is the end-to-end half of the fix: the
    // shell used to stamp system/report-system-fault on everything itself.
    const deliveryAttribution = { fault: "system", repairId: "report-system-fault" };
    expect(out.deliveryFailure.failed).toEqual({
      landed: [],
      failed: [
        {
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          ...deliveryAttribution,
          params: observedDeliveryParams,
        },
      ],
    });
    expect(out.deliveryFailure.pageState.diagnostics).toEqual([
      {
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        ...deliveryAttribution,
        message: "KST_CLIENT_REVISION_DELIVERY_REFUSED: patch delivery refused",
        params: observedDeliveryParams,
      },
    ]);
    expect(out.deliveryFailure.fallbackState).toEqual({
      failedSlotAbsent: false,
      rootChildIds: ["task-list", "delivery-stable-sibling"],
      sameTaskList: true,
      taskListCount: 1,
      stableSibling: {
        sameNode: true,
        parentId: "root",
        text: "stable-outside-task-list",
      },
    });
    // The covering successor names the failed image without covering its slot: one exact reload.
    expect(out.deliveryFailure.covering).toEqual({ landed: [], failed: [] });
    expect(out.deliveryFailure.coveringState).toEqual({
      reloads: 1,
      coveringSlotPresent: true,
      sameTaskList: true,
      taskListCount: 1,
      stableSibling: {
        sameNode: true,
        parentId: "root",
        text: "stable-outside-task-list",
      },
    });
    // The healing install carries state, so its one failed row is the KST_SIGNAL_STATE_REINITIALIZED continuity report.
    const healed = out.deliveryFailure.healed as {
      readonly landed: readonly string[];
      readonly failed: readonly { readonly code: string }[];
    };
    expect(healed.landed).toEqual([deliverySlot]);
    expect(healed.failed.map((row) => row.code)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(out.deliveryFailure.healedState).toEqual({
      healedSlotPresent: true,
      taskListCount: 1,
      stableSibling: {
        sameNode: true,
        parentId: "root",
        text: "stable-outside-task-list",
      },
    });
  });

  it("keeps reveal policy identical and the authored boundary equal but for the declared report", () => {
    expect(out.reveal.client).toEqual(out.reveal.stock);
    expect(out.reveal.stock).toMatchObject({ bareHolds: true, latestStreams: true });
    // The ledger's declared divergence: the same fallback and caught error, plus the client's
    // contained report for the slot that renders the Errored.
    const { stock, client } = out.selectiveBoundary;
    expect(client.html).toBe(stock.html);
    expect(client.caught).toEqual(stock.caught);
    expect(stock.errors).toEqual([]);
    expect(stock.diagnostics).toEqual([]);
    expect(client.errors).toEqual([
      expect.stringMatching(
        /^KST_UNCAUGHT_REACTIVE_ERROR:.*"slot":"app\/main\.tsx#BoundaryFixture".*"causeMessage":"authored boundary fixture"/,
      ),
    ]);
    expect(client.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_UNCAUGHT_REACTIVE_ERROR",
        fault: "user",
        contained: true,
        params: expect.objectContaining({
          slot: "app/main.tsx#BoundaryFixture",
          causeMessage: "authored boundary fixture",
        }),
      }),
    ]);
    expect(out.sourcePolicy).toEqual({
      importsStable: true,
      revealRewriteFree: true,
      successorStockBackendsVerified: true,
    });
  });

  it("keeps the pinned Solid component-result set identical through client and production delivery", () => {
    const expected = {
      fragment: ["fragment-one", "fragment-two"],
      emptyFragment: "",
      scalar: { string: "scalar", number: "7" },
      emptyValues: {
        boolean: "",
        null: "",
        undefined: "",
        object: "",
        promise: "",
      },
      branches: { early: "early", middle: "middle", late: "late" },
      postReturn: { value: "post-return", order: "before" },
      componentCount: 1,
      duplicateResultIds: [],
    };
    expect(out.componentResults.agreement).toBe(true);
    expect(out.componentResults.stock).toEqual(expected);
    expect(out.componentResults.client).toEqual(expected);
    expect(out.componentResults.productionInitial).toEqual(expected);
    expect(out.componentResults.productionSuccessor).toEqual(expected);
  });

  it("runs the ready Stage A rows against stock, Karst, image boot, and channel delivery", () => {
    expect(out.stageA.evaluations.stock).toMatchObject({
      cases: STAGE_A_READY_CASES,
      passed: true,
      failures: [],
    });
    expect(Object.values(out.stageA.evaluations.stock.byCase).every((row) => row.passed)).toBe(
      true,
    );
    expect(out.stageA.evaluations.client).toEqual(out.stageA.evaluations.stock);
    expect(out.stageA.evaluations.productionImage).toEqual(out.stageA.evaluations.stock);
    expect(out.stageA.evaluations.productionChannel).toEqual(out.stageA.evaluations.stock);
    expect(out.stageA.stock.errors).toEqual([]);
    expect(out.stageA.client.errors).toEqual([]);
    expect(out.stageA.productionImage.errors).toEqual([]);
    expect(out.stageA.productionChannel.errors).toEqual([]);
    expect(out.stageA.errorsEmpty).toBe(true);
    expect(out.stageA.client).toEqual(out.stageA.stock);
    expect(out.stageA.productionImage).toEqual(out.stageA.stock);
    expect(out.stageA.productionChannel).toEqual(out.stageA.stock);
    expect(out.stageA.agreement).toBe(true);
    expect(out.stageA.stock.held.handlers).toMatchObject({
      H4: "before",
      H5: "before:stage-a-h5",
    });
    expect(out.stageA.stock.final).toEqual({
      handlers: {
        H1: "stage-a-h1:one",
        H2: "stage-a-h2:two",
        H3: "stage-a-h3:three",
        H4: "after",
        H5: "caught:stage-a-h5|finally",
      },
      getter: {
        same: "same",
        immediate: "later",
        retained: "later",
        subscribeCount: 1,
        unsubscribeCount: 1,
        cleanupAttempts: 1,
        cleanupOwner: "subscription-1",
      },
      writes: {
        W1: "after-w1|same|1|rhs>observe",
        W2: "after-w2|same|1|rhs>observe",
        W3: "after-w3|same|1|rhs>observe",
      },
      forRows: {
        F1: "betagammaalpha",
        F2: "second|third|",
      },
      forLifecycle: {
        F1Keyed: "beta|@2,gamma|@3,alpha|@1",
        F1Indexed: "beta|@1,gamma|@2,alpha|@3",
        F2Keyed: "second|@2,third|@3",
        F2Indexed: "second|@1,third|@2",
        F1Selected: "beta|@2,gamma|@3,alpha|@1",
        F2Selected: "second|@2,third|@3",
      },
      forModes: { F1: "keyed", F2: "keyed" },
      data: {
        G1: '[{"title":"beta"}]',
        G2: '[{"title":"beta"}]',
        C2: "same",
      },
    });
    expect(out.stageA.stock.f2Ready1.forRows.F2).toBe("first|");
    expect(out.stageA.stock.f2Loading2.forRows.F2).toBe("first|");
    expect(out.stageA.stock.f2Ready1.forLifecycle).toMatchObject({
      F2Keyed: "first|@1",
      F2Indexed: "first|@1",
    });
    expect(out.stageA.stock.f2Loading2.forLifecycle).toMatchObject({
      F2Keyed: "first|@1",
      F2Indexed: "first|@1",
    });
    expect(out.stageA.stock.final.forLifecycle.F1Keyed.replace(/@\d+/g, "")).toBe(
      out.stageA.stock.final.forLifecycle.F1Indexed.replace(/@\d+/g, ""),
    );
    expect(out.stageA.stock.final.forLifecycle.F1Keyed).not.toBe(
      out.stageA.stock.final.forLifecycle.F1Indexed,
    );
    expect(out.stageA.stock.final.forLifecycle.F2Keyed.replace(/@\d+/g, "")).toBe(
      out.stageA.stock.final.forLifecycle.F2Indexed.replace(/@\d+/g, ""),
    );
    expect(out.stageA.stock.final.forLifecycle.F2Keyed).not.toBe(
      out.stageA.stock.final.forLifecycle.F2Indexed,
    );
    expect(out.stageA.stock.initial.getter).toMatchObject({
      immediate: "initial",
      retained: "initial",
      subscribeCount: 1,
      unsubscribeCount: 0,
      cleanupAttempts: 0,
      cleanupOwner: "missing",
    });
    expect(out.stageA.stock.initial.data).toEqual({
      G1: '[{"title":"alpha"}]',
      G2: '[{"title":"alpha"}]',
      C2: "same",
    });
    expect(out.stageA.pending).toEqual(STAGE_A_PENDING_CASES);
  });

  it("rejects every bounded executable Stage A behavior mutation independently", () => {
    expect(out.stageA.mutationSensitive).toBe(true);
    expect(out.stageA.mutations.map((mutation) => mutation.cases[0])).toEqual(STAGE_A_READY_CASES);
    expect(out.stageA.mutations).toHaveLength(STAGE_A_READY_CASES.length);
    for (const mutation of out.stageA.mutations) {
      expect(mutation.cases).toHaveLength(1);
      expect(mutation.id).toBe(`executable-${mutation.cases[0]?.toLowerCase()}`);
      expect(mutation.rejected, mutation.id).toBe(true);
      expect(mutation.failures.length, mutation.id).toBeGreaterThan(0);
    }
    expect(out.stageA.stock.mutation.final).toMatchObject({
      handlers: {
        H1: "ignored-event",
        H2: "mutated",
        H3: "ignored-event",
        H4: "before",
        H5: "before:stage-a-h5",
      },
      getter: {
        same: "different",
        immediate: "wrong-cell",
        retained: "wrong-cell",
        subscribeCount: 1,
        unsubscribeCount: 1,
        cleanupAttempts: 2,
        cleanupOwner: "subscription-1",
      },
      writes: {
        W1: "after-w1|same|1|rhs>observe>observe",
        W2: "after-w2|same|2|rhs>observe>observerhs",
        W3: "after-w3|different|2|rhs>observerhs>observe",
      },
      forModes: { F1: "indexed", F2: "indexed" },
      data: {
        G1: '[{"title":"alpha"}]',
        G2: '[{"title":"alpha"}]',
        C2: "different",
      },
    });
    expect(out.stageA.stock.mutation.final.forLifecycle.F1Selected).not.toBe(
      out.stageA.stock.final.forLifecycle.F1Selected,
    );
    expect(out.stageA.stock.mutation.final.forLifecycle.F2Selected).not.toBe(
      out.stageA.stock.final.forLifecycle.F2Selected,
    );
  });

  it("rejects live F1/F2 wrong modes even when their text is equal", () => {
    expect(out.stageA.wrongModeSensitive).toBe(true);
    expect(out.stageA.wrongModeMutations).toEqual([
      expect.objectContaining({
        id: "executable-wrong-mode-f1",
        cases: ["F1"],
        textMatches: true,
        rejected: true,
      }),
      expect.objectContaining({
        id: "executable-wrong-mode-f2",
        cases: ["F2"],
        textMatches: true,
        rejected: true,
      }),
    ]);
    for (const mutation of out.stageA.wrongModeMutations) {
      expect(mutation.actual).not.toBe(mutation.expected);
    }
  });

  it("continues state into and transactionally remounts each disposed exact successor once", () => {
    expect(out.lifecycle.exactSuccessor).toMatchObject({
      stateContinued: true,
      disposedAndRemounted: true,
      singleMount: true,
      patches: [
        {
          version: "v2",
          stateContinued: true,
          disposedAndRemounted: true,
          sameHost: true,
          taskListCount: 1,
        },
        {
          version: "v3",
          stateContinued: true,
          disposedAndRemounted: true,
          sameHost: true,
          taskListCount: 1,
        },
      ],
    });
    for (const patch of out.lifecycle.exactSuccessor.patches) {
      expect(patch.plannedDisposals).toBeGreaterThan(0);
    }
  });
});
