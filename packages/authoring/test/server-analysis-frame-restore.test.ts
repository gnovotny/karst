/**
 * A server-analysis frame restored from the restart snapshot is the frame derivation produces, by
 * every reader's use: the same values, the same frozen state and shared references, the same answers
 * from the provenance tables keyed on those objects, and the same retained parts under the same keys.
 * The project holds each part kind, with effects analysis on and off.
 */
import type { ClientRevisionClaimOwnerV1 } from "../src/client-revision-core.js";
import { asReleaseImageId } from "@karst/atlas";
import { createClientRestoreGuardV1 } from "@karst/client-compiler/session-compile";
import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import {
  admitNativeSolidDataCompileWitness,
  nativeFactsViewOfCompileWitnessV1,
  optimisticMappingsOfCompileWitness,
} from "../src/native-router-query-census.js";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree.js";
import { isAuthenticProjectExecutableProjectionV1 } from "../src/project-executable-projection.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import type { PreparedOwnerCompilerInputsV1 } from "../src/project-revision-preparer-join.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { serverAnalysisRetentionsOfV1 } from "../src/server-analysis-retention.js";
import {
  isAuthenticServerOperationDerivationRosterV1,
  serverCallableAnalysisAtPathV1,
  serverCallableAnalysisDerivationOriginV1,
  serverCommitTableV1,
  serverInlineCallableAnalysisV1,
  serverOperationContributorPathsV1,
  serverOperationDerivationOriginV1,
  serverOperationSourcePathV1,
} from "../src/server-operation-derive.js";
import { uiPlacementOriginV1 } from "../src/ui-placement-projection.js";

const E = new TextEncoder();

const FILES: Readonly<Record<string, string>> = {
  "src/ops.ts":
    'import { GET } from "@solidjs/web/server-functions";\nimport { clean } from "./format";\n' +
    'export async function save(title: string): Promise<number> { "use server"; return clean(title).length; }\n' +
    'export async function keep(title: string): Promise<number> { "use server"; "use autocommit"; return clean(title).length; }\n' +
    'export const read = GET(async (id: number): Promise<{ id: number; title: string }[]> => { "use server"; return [{ id, title: clean("x") }]; });\n',
  "src/format.ts": "export function clean(title: string): string { return title.trim(); }\n",
  "src/action.ts":
    'import { action, query } from "@solidjs/router";\n' +
    'import { withOptimism, createOptimisticView } from "karst/reactive-data";\n' +
    'async function readTasks(projectId: string) { "use server"; return [{ id: projectId, title: "old", done: false }]; }\n' +
    'async function createTask(projectId: string, title: string) { "use server"; return { id: projectId + title }; }\n' +
    'const tasks = query(readTasks, "tasks");\n' +
    'export const create = withOptimism(action(createTask, "create"), { updates: [{\n' +
    "  query: tasks, args: ([projectId]) => [projectId],\n" +
    '  predict: ([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result.id }],\n' +
    "}] });\n" +
    'export function Rows() { return createOptimisticView(tasks, () => ["p"], { key: "id" }); }\n',
  "src/inline.tsx":
    'import { query } from "@solidjs/router";\n' +
    'const inlined = query(async (): Promise<string> => { "use server"; return "inline"; }, "inlined");\n' +
    "export function Inline() { return <em>{inlined()}</em>; }\n",
  "src/island.tsx":
    'import { useAction, query } from "@solidjs/router";\nimport { createSignal } from "solid-js";\n' +
    'import { create } from "./action";\nimport { keep, read, save } from "./ops";\n' +
    'const rows = query(read, "rows");\n' +
    "export function Island() {\n  const run = useAction(create);\n  const [n, setN] = createSignal(0);\n" +
    '  return <button onClick={() => { setN(n() + 1); void run("p", "a"); void save("x"); void keep("y"); }}>{n()}{rows(1)}</button>;\n}\n',
  "src/page.tsx":
    'import { Rows } from "./action";\nimport { Inline } from "./inline";\nimport { Island } from "./island";\n' +
    "export function Page() { return <article><h1>page</h1><Inline/><Island/>{Rows()}</article>; }\n",
  "src/App.tsx":
    'import { createRouter, type RouteSectionProps } from "@solidjs/router";\n' +
    'import { Page } from "./page";\n' +
    "export function Shell(props: RouteSectionProps) { return <div>{props.children}</div>; }\n" +
    'const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: Page }] }] });\n' +
    "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
};

const provider = () =>
  createProjectOwnerProviderV1({
    projectId: "frame-restore",
    tenantId: "frame-restore",
    activationId: `b3:${"a".repeat(64)}`,
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "src/App.tsx",
    clientPorts: {
      publish: async (modules) => ({
        imageId: asReleaseImageId(
          hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
        ),
      }),
    },
    sourceRosterHead: (projectId) => ({
      sessionId: "frame-restore",
      walEpoch: "epoch",
      seq: 1,
      projectId,
    }),
  });

async function factsOf(effectsAnalysis: boolean, files: Readonly<Record<string, string>> = FILES) {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
    });
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: Object.entries(files).map(([path, text]) => ({
          path,
          kind: "module" as const,
          bytes: E.encode(text),
        })),
      },
      assets: { revision: 1, assets: [] },
      derivationContext: resolvedDerivationContextV1({
        revision: 1,
        admissionConfiguration: {
          ...DEFAULT_ADMISSION_CONFIGURATION_V1,
          ...(effectsAnalysis ? {} : { effectsAnalysis: false }),
          ssr: true,
        },
        parserCompiler: authority("parser-compiler"),
        catalogContracts: authority("catalog-contracts"),
        importResolution: authority("import-resolution"),
        correspondenceImpact: authority("correspondence-impact"),
        claimExtraction: authority("claim-extraction"),
        authorityInputDerivation: authority("authority-input-derivation"),
        preparationAlgorithm: authority("preparation-algorithm"),
      }),
    },
    new AbortController().signal,
  );
  return facts;
}

/**
 * Walk two values in step: identical objects stop the walk (the snapshot's own project); otherwise
 * each pair has one kind, one frozen state and the same keys, and a pair met again is met as a pair,
 * so what one side shares the other shares.
 */
function expectSameGraph(left: unknown, right: unknown, path = "$"): void {
  const seen = new Map<object, object>();
  const reverse = new Map<object, object>();
  const walk = (a: unknown, b: unknown, at: string): void => {
    if (a === b) return;
    if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
      throw new Error(`${at}: ${String(a)} differs from ${String(b)}`);
    }
    const known = seen.get(a);
    if (known !== undefined || reverse.has(b)) {
      if (known !== b) throw new Error(`${at}: sharing differs`);
      return;
    }
    seen.set(a, b);
    reverse.set(b, a);
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) throw new Error(`${at}: kind`);
    if (Object.isFrozen(a) !== Object.isFrozen(b)) throw new Error(`${at}: frozen state`);
    if (a instanceof Map && b instanceof Map) {
      walk([...a], [...b], at);
      return;
    }
    const keys = Reflect.ownKeys(a);
    const others = Reflect.ownKeys(b);
    if (keys.length !== others.length || keys.some((key) => !others.includes(key))) {
      throw new Error(`${at}: keys ${String(keys)} differ from ${String(others)}`);
    }
    for (const key of keys) {
      walk(
        (a as Record<PropertyKey, unknown>)[key],
        (b as Record<PropertyKey, unknown>)[key],
        `${at}.${String(key)}`,
      );
    }
  };
  walk(left, right, path);
}

const preparedOf = (attempt: Awaited<ReturnType<ReturnType<typeof provider>["prepare"]>>) => {
  if (attempt.kind !== "prepared") throw new Error(JSON.stringify(attempt));
  return attempt.prepared as PreparedOwnerCompilerInputsV1;
};

describe.each([
  ["on", true],
  ["off", false],
])("a restored server-analysis frame, effects analysis %s", (_name, effectsAnalysis) => {
  test("equals the derived frame by every reader's use", { timeout: 60_000 }, async () => {
    const facts = await factsOf(effectsAnalysis);
    const head = Object.freeze({
      sessionId: "frame-restore",
      walEpoch: "epoch",
      seq: 1,
      projectId: facts.normalized.revision.normalizedProjectRevisionId,
    });
    const signal = new AbortController().signal;
    const coldProvider = provider();
    const cold = preparedOf(await coldProvider.prepareAccepted(facts, head, signal)).executable!;
    const bytes = await coldProvider.serverAnalysisFrameSnapshot!(
      facts,
      head,
      {} as ClientRevisionClaimOwnerV1,
    );

    const restoredProvider = provider();
    const guard = createClientRestoreGuardV1();
    let rejected = 0;
    const restored = preparedOf(
      await restoredProvider.prepareAccepted(facts, head, signal, undefined, undefined, guard, {
        bytes,
        rejected: () => (rejected += 1),
      }),
    ).executable!;
    expect(rejected).toBe(0);
    expect(guard.used).toBe(true);

    // Each part kind the frame stores is present in this project.
    expect(cold.serverOperations.length).toBeGreaterThan(1);
    expect(cold.serverCallableAnalysis.closures.length).toBeGreaterThan(1);
    expect(cold.nativeRouterQueries.queries.length).toBeGreaterThan(1);
    expect(cold.nativeRouterActions.actions.length).toBeGreaterThan(0);
    expect(cold.optimisticTargets.length).toBeGreaterThan(0);
    expect(cold.uiPlacement?.declarations.length).toBeGreaterThan(0);
    expect(optimisticMappingsOfCompileWitness(cold.nativeSolidDataCompileWitness).length).toBe(1);

    expect(restored).not.toBe(cold);
    expectSameGraph(cold, restored);

    // The tables keyed on these objects answer as they do for derived ones.
    expect(isAuthenticProjectExecutableProjectionV1(restored)).toBe(true);
    for (const rows of ["serverOperations", "nativeRouterQueryCallables"] as const) {
      expect(isAuthenticServerOperationDerivationRosterV1(restored[rows])).toBe(true);
      const origin = serverOperationDerivationOriginV1(restored[rows])!;
      const coldOrigin = serverOperationDerivationOriginV1(cold[rows])!;
      expect(origin.project.files).toBe(coldOrigin.project.files);
      expect(origin.project.id).toBe(coldOrigin.project.id);
      expect(origin.pins).toEqual(coldOrigin.pins);
      cold[rows].forEach((row, at) => {
        expect(serverOperationSourcePathV1(restored[rows][at]!)).toBe(
          serverOperationSourcePathV1(row),
        );
        expect(serverOperationContributorPathsV1(restored[rows][at]!)).toEqual(
          serverOperationContributorPathsV1(row),
        );
      });
    }
    const origin = serverCallableAnalysisDerivationOriginV1(restored.serverCallableAnalysis)!;
    expect(origin.project.files).toBe(
      serverCallableAnalysisDerivationOriginV1(cold.serverCallableAnalysis)!.project.files,
    );
    const commitModes = serverCommitTableV1(cold.serverCallableAnalysis);
    expect(commitModes.named.get("src/ops.ts\0keep")?.mode).toBe("autocommit");
    expect(commitModes.inline.length).toBeGreaterThan(0);
    expect(serverCommitTableV1(restored.serverCallableAnalysis)).toEqual(commitModes);
    let inlineRows = 0;
    for (const path of Object.keys(FILES)) {
      expect(serverCallableAnalysisAtPathV1(restored.serverCallableAnalysis, path)).toEqual(
        serverCallableAnalysisAtPathV1(cold.serverCallableAnalysis, path),
      );
    }
    for (const row of cold.serverOperations) {
      const closure = serverInlineCallableAnalysisV1(cold.serverCallableAnalysis, row.callableId);
      expect(
        serverInlineCallableAnalysisV1(restored.serverCallableAnalysis, row.callableId),
      ).toEqual(closure);
      if (closure !== undefined) inlineRows += 1;
    }
    for (const row of cold.nativeRouterQueryCallables) {
      const closure = serverInlineCallableAnalysisV1(cold.serverCallableAnalysis, row.callableId);
      expect(
        serverInlineCallableAnalysisV1(restored.serverCallableAnalysis, row.callableId),
      ).toEqual(closure);
      if (closure !== undefined) inlineRows += 1;
    }
    expect(inlineRows).toBeGreaterThan(0);

    const witness = restored.nativeSolidDataCompileWitness;
    const coldWitness = cold.nativeSolidDataCompileWitness;
    witness.project.files.forEach((file, at) => {
      expect(file.nf).toBe(coldWitness.project.files[at]!.nf);
    });
    expect(nativeFactsViewOfCompileWitnessV1(witness)).toBeDefined();
    expect(optimisticMappingsOfCompileWitness(witness)).toEqual(
      optimisticMappingsOfCompileWitness(coldWitness),
    );
    expect(await admitNativeSolidDataCompileWitness(witness, witness.project)).toEqual(
      await admitNativeSolidDataCompileWitness(coldWitness, coldWitness.project),
    );
    expect(deriveNativeRouterTreeFromWitness({ witness })).toEqual(
      deriveNativeRouterTreeFromWitness({ witness: coldWitness }),
    );
    expectSameGraph(
      uiPlacementOriginV1(cold.uiPlacement!),
      uiPlacementOriginV1(restored.uiPlacement!),
    );

    // Stored parts enter retention only when recovery accepts the attempt.
    const [retention] = serverAnalysisRetentionsOfV1(restoredProvider);
    expect(retention!.retainedParts().filter((part) => part.name !== "decl-index")).toEqual([]);
    guard.settle(true);
    const partsOf = (of: typeof retention) =>
      [...of!.retainedParts()].sort(
        (a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name),
      );
    const restoredParts = partsOf(retention);
    // The snapshot stores no census parts: the first attempt edit after a restart derives them.
    const coldParts = partsOf(serverAnalysisRetentionsOfV1(coldProvider)[0]).filter(
      (part) => part.name !== "action-census" && part.name !== "query-census",
    );
    expect(restoredParts.some((part) => part.name.endsWith("-census"))).toBe(false);
    expect(new Set(restoredParts.map((part) => part.name.split("\0")[0]))).toEqual(
      new Set([
        effectsAnalysis ? "callable-file" : "open-callable-file",
        "closure",
        "decl-index",
        "inline-sources",
        "native-data-rows",
        "router-render-edges",
        // Effects analysis restores each module's store summary.
        ...(effectsAnalysis ? ["store-summary"] : []),
      ]),
    );
    expect(restoredParts.map(({ path, name, key, reads }) => ({ path, name, key, reads }))).toEqual(
      coldParts.map(({ path, name, key, reads }) => ({ path, name, key, reads })),
    );
    expect(restoredParts.map((part) => part.value)).toEqual(coldParts.map((part) => part.value));
    // A part names the restored project's own NF.
    for (const part of restoredParts) {
      if (part.name !== "decl-index" && part.name !== "callable-file") continue;
      const file = witness.project.files.find((row) => row.path === part.path)!;
      expect((part.value as { nf: unknown }).nf).toBe(file.nf);
    }
  });

  test("a malformed frame is reported and the attempt derives", { timeout: 60_000 }, async () => {
    const facts = await factsOf(effectsAnalysis);
    const head = Object.freeze({
      sessionId: "frame-restore",
      walEpoch: "epoch",
      seq: 1,
      projectId: facts.normalized.revision.normalizedProjectRevisionId,
    });
    const guard = createClientRestoreGuardV1();
    let rejected = 0;
    const attempt = preparedOf(
      await provider().prepareAccepted(
        facts,
        head,
        new AbortController().signal,
        undefined,
        undefined,
        guard,
        { bytes: E.encode('[["O","pins",[9]]]'), rejected: () => (rejected += 1) },
      ),
    );
    expect(rejected).toBe(1);
    expect(attempt.executable?.serverOperations.length).toBeGreaterThan(0);
  });
});

/**
 * A restart restores the stored witness with the modules it read and their correspondences. A
 * project edited while the service was down in a module only a hop reaches (`src/format.ts`, a
 * closure contributor of the `read` query's source) refuses that witness (KST_COMPILE_WITNESS_INVALID).
 */
test(
  "a restored witness refuses a project edited offline in a hop module it read",
  {
    timeout: 60_000,
  },
  async () => {
    const facts = await factsOf(true);
    const head = Object.freeze({
      sessionId: "frame-restore",
      walEpoch: "epoch",
      seq: 1,
      projectId: facts.normalized.revision.normalizedProjectRevisionId,
    });
    const signal = new AbortController().signal;
    const coldProvider = provider();
    const cold = preparedOf(await coldProvider.prepareAccepted(facts, head, signal)).executable!;
    const bytes = await coldProvider.serverAnalysisFrameSnapshot!(
      facts,
      head,
      {} as ClientRevisionClaimOwnerV1,
    );
    const restored = preparedOf(
      await provider().prepareAccepted(
        facts,
        head,
        signal,
        undefined,
        undefined,
        createClientRestoreGuardV1(),
        { bytes, rejected: () => expect.unreachable("the frame is rejected") },
      ),
    ).executable!.nativeSolidDataCompileWitness;
    expect(restored.readPaths).toEqual(cold.nativeSolidDataCompileWitness.readPaths);
    expect(restored.readPaths).toContain("src/format.ts");

    const editedFacts = await factsOf(true, {
      ...FILES,
      "src/format.ts":
        "export function clean(title: string): string { return title.trim().toLowerCase(); }\n",
    });
    const edited = preparedOf(
      await provider().prepareAccepted(
        editedFacts,
        { ...head, projectId: editedFacts.normalized.revision.normalizedProjectRevisionId },
        signal,
      ),
    ).executable!.nativeSolidDataCompileWitness;
    await expect(
      admitNativeSolidDataCompileWitness(restored, restored.project),
    ).resolves.toBeDefined();
    await expect(
      admitNativeSolidDataCompileWitness(restored, edited.project),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      params: { reason: "identity-mismatch" },
    });
  },
);
