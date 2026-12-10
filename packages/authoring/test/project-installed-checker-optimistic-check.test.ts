// The retained checker pass is the only semantic authority for optimistic
// mappings: the structural census decides no type. These cases drive the real
// installed backend through the daemon verdict provider, so a mapping whose
// predicted value cannot fit its row is refused as KST_OPTIMISTIC_MAPPING_UNSUPPORTED before anything is
// generated, and a mapping whose target moved because ANOTHER file changed is
// rechecked rather than kept against a stale target.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";
import { emitProjectDialectDts } from "@karst/nf-transform";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
  type OptimisticCheckTargetV1,
  type OptimisticPredictionV1,
} from "@karst/ts-checker";
import { admitCompleteCanonicalProjectSource } from "@karst/atlas";

import { installedTypeCheckerAuthority } from "../../project-service/src/installed-checker-authority.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testCheckerInputs,
} from "../../project-service/test/project-dependencies-fixture.js";
import {
  createProjectInstalledCheckerVerdictProviderV1,
  projectInstalledCheckerAuthorityComponentV1,
  type ProjectInstalledCheckerBackendFactoryV1,
} from "../src/project-installed-checker-verdict.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { deriveColdProjectFacts, type ColdFactSnapshot } from "../src/project-revision-preparer.js";

const E = new TextEncoder();
const roots: string[] = [];
const backends = new Set<InstalledCheckerVerdictBackendV1>();
let checkerFactory: ProjectInstalledCheckerBackendFactoryV1;

/** Recorded `prepare` inputs of the live backend, in call order. */
const prepared: { path: string; kind: string }[][] = [];
const invalidations: unknown[] = [];

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-optimistic-check-checker-"));
  roots.push(root);
  await installTestReleasePackages(root);
  const acquired = installedTypeCheckerAuthority(
    ...testCheckerInputs(await installTestDependencies(root)),
    installedCheckerProjectDialectV1(emitProjectDialectDts({ topicNames: [] })),
    "tsrs",
  );
  checkerFactory = Object.freeze({
    authorityId: acquired.authorityId,
    servingProjection: Object.freeze({ topicNames: Object.freeze([]) }),
    acquisitionWork: acquired.work,
    async create() {
      const attempt = await createInstalledCheckerVerdictBackendV1(acquired.authority);
      if (attempt.kind !== "ready") return attempt;
      const backend = attempt.backend;
      backends.add(backend);
      return Object.freeze({
        ...attempt,
        backend: Object.freeze({
          authorityId: backend.authorityId,
          open: (...args: Parameters<typeof backend.open>) => backend.open(...args),
          adopt: (...args: Parameters<typeof backend.adopt>) => backend.adopt(...args),
          prepare(...args: Parameters<typeof backend.prepare>) {
            prepared.push(
              args[0].changes.map((change) => ({
                path: change.path,
                kind: change.kind,
              })),
            );
            invalidations.push(args[0].invalidation);
            return backend.prepare(...args);
          },
          settle: (...args: Parameters<typeof backend.settle>) => backend.settle(...args),
          close: () => backend.close(),
          get closed() {
            return backend.closed;
          },
        }),
      });
    },
  });
}, 180_000);

afterAll(async () => {
  await Promise.all([...backends].map((backend) => backend.close()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: [
        { revision: 1, name: "parser-compiler", version: "1", bytes: E.encode("parser-compiler") },
        projectInstalledCheckerAuthorityComponentV1(checkerFactory.authorityId),
      ],
    }),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

const MAP_PATH = "app/map.ts";
const VIEW_PATH = "app/view.ts";

// `mapping` holds both wrapper values in one statement, which is where the
// renderer places the generated witness. The row type is the query's awaited
// result; the action's argument tuple supplies every `argument` term.
const MAP_SOURCE = [
  'export async function listTasks(owner: number): Promise<{ id: number; title: string; done: boolean }[]> { "use server"; return []; }',
  'export async function completeTask(id: number): Promise<{ id: number }> { "use server"; return { id }; }',
  "export const mapping = [completeTask, listTasks];",
  "",
].join("\n");

/** The authored view key lives in another file; the mapping target carries it. */
const viewSource = (key: string) => `export const viewKey = ${JSON.stringify(key)};\n`;

const MAPPING_STATEMENT = "export const mapping = [completeTask, listTasks];";
const SITE_START = MAP_SOURCE.indexOf(MAPPING_STATEMENT);
const SITE_END = SITE_START + MAPPING_STATEMENT.length;
const ACTION_START = MAP_SOURCE.indexOf("completeTask", SITE_START);
const QUERY_START = MAP_SOURCE.indexOf("listTasks", SITE_START);

function mappingTarget(
  key: string,
  predictions: readonly OptimisticPredictionV1[],
): OptimisticCheckTargetV1 {
  return Object.freeze({
    kind: "mapping" as const,
    targetId: `${MAP_PATH}:${SITE_START}:${SITE_END}`,
    site: Object.freeze({ start: SITE_START, end: SITE_END }),
    action: Object.freeze({
      span: Object.freeze({ start: ACTION_START, end: ACTION_START + "completeTask".length }),
    }),
    query: Object.freeze({
      span: Object.freeze({ start: QUERY_START, end: QUERY_START + "listTasks".length }),
    }),
    shape: Object.freeze({ kind: "list" as const, key }),
    queryArguments: Object.freeze([
      Object.freeze({
        kind: "argument" as const,
        index: 0,
        path: Object.freeze([]),
      }),
    ]),
    predictions: Object.freeze(predictions),
    diagnostic: Object.freeze({
      path: MAP_PATH,
      start: SITE_START,
      end: SITE_END,
      mapping: `${MAP_PATH}:${SITE_START}`,
      action: "action-root",
      query: "query-root",
    }),
  });
}

const SET_DONE = Object.freeze({
  op: "set" as const,
  key: Object.freeze({ kind: "argument" as const, index: 0, path: Object.freeze([]) }),
  fields: Object.freeze({ done: Object.freeze({ kind: "literal" as const, value: true }) }),
});

const BAD_FIELD_SET = Object.freeze({
  op: "set" as const,
  key: Object.freeze({ kind: "argument" as const, index: 0, path: Object.freeze([]) }),
  fields: Object.freeze({ title: Object.freeze({ kind: "literal" as const, value: 7 }) }),
});

function projectSource(viewKey: string) {
  return admitCompleteCanonicalProjectSource({
    revision: 1,
    files: Object.freeze([
      Object.freeze({ path: MAP_PATH, kind: "module" as const, bytes: E.encode(MAP_SOURCE) }),
      Object.freeze({
        path: VIEW_PATH,
        kind: "module" as const,
        bytes: E.encode(viewSource(viewKey)),
      }),
    ]),
  });
}

async function openingFacts(
  derivationContext: ReturnType<typeof context>,
  viewKey: string,
): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: projectSource(viewKey),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext,
      },
      new AbortController().signal,
    )
  ).facts;
}

async function successorFacts(
  derivationContext: ReturnType<typeof context>,
  predecessorFacts: ColdFactSnapshot,
  viewKey: string,
): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: projectSource(viewKey),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext,
        changedSourcePaths: Object.freeze([VIEW_PATH]),
        predecessorFacts,
        coldReason: "accepted-facts-missing",
      },
      new AbortController().signal,
    )
  ).facts;
}

const targetsFor = (target: OptimisticCheckTargetV1) =>
  Object.freeze([Object.freeze({ path: MAP_PATH, targets: Object.freeze([target]) })]);

test("admits a well-typed mapping and refuses a predicted field its row rejects", async () => {
  const derivationContext = context();
  const facts = await openingFacts(derivationContext, "id");

  const valid = createProjectInstalledCheckerVerdictProviderV1(checkerFactory);
  try {
    const attempt = await valid.opening(
      facts,
      targetsFor(mappingTarget("id", [SET_DONE])),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("checked");
  } finally {
    await valid.reset();
  }

  const refusing = createProjectInstalledCheckerVerdictProviderV1(checkerFactory);
  try {
    const attempt = await refusing.opening(
      facts,
      targetsFor(mappingTarget("id", [BAD_FIELD_SET])),
      new AbortController().signal,
    );
    expect(attempt).toMatchObject({
      kind: "refused",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
          fault: "user",
          repair: expect.objectContaining({
            id: "fix-optimistic-mapping",
            params: expect.objectContaining({
              path: MAP_PATH,
              reason: "field-type",
              field: "title",
            }),
          }),
        }),
      ]),
    });
  } finally {
    await refusing.reset();
  }
}, 180_000);

test("rechecks a mapping whose target moved because another file changed", async () => {
  const derivationContext = context();
  const before = await openingFacts(derivationContext, "id");
  // The edit is confined to the view file, which the mapping file does not
  // import: nothing in the impact schedule reaches `app/map.ts`.
  const after = await successorFacts(derivationContext, before, "title");
  expect(after.impact.changedPaths).toEqual([VIEW_PATH]);
  expect(after.impact.affectedPaths).not.toContain(MAP_PATH);

  const provider = createProjectInstalledCheckerVerdictProviderV1(checkerFactory);
  prepared.length = 0;
  invalidations.length = 0;
  try {
    const opened = await provider.opening(
      before,
      targetsFor(mappingTarget("id", [SET_DONE])),
      new AbortController().signal,
    );
    if (opened.kind !== "checked") throw new Error(JSON.stringify(opened));
    expect((await provider.settle(opened.candidate, "accepted")).kind).toBe("settled");

    // The view-key edit changes the mapping's target text while `app/map.ts`
    // keeps its exact bytes. Without the retained target digest the compiler
    // would keep checking the stale `id` target and admit this candidate.
    const attempt = await provider.successor(
      before,
      after,
      targetsFor(mappingTarget("title", [SET_DONE])),
      new AbortController().signal,
    );
    expect(prepared).toHaveLength(1);
    expect(prepared[0]).toEqual(
      expect.arrayContaining([
        { path: MAP_PATH, kind: "changed" },
        { path: VIEW_PATH, kind: "changed" },
      ]),
    );
    expect(invalidations[0]).toMatchObject({
      kind: "affected",
      paths: expect.arrayContaining([MAP_PATH]),
    });
    expect(attempt).toMatchObject({
      kind: "refused",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
          repair: expect.objectContaining({
            params: expect.objectContaining({ reason: "field-type", field: "key" }),
          }),
        }),
      ]),
    });
  } finally {
    await provider.reset();
  }
}, 180_000);

// An early check (before owner preparation) supplies no targets, so it checks the moved mapping
// under the basis's stale `id` target and admits. Adopting it would admit this candidate: the
// prepared `title` target must reject the adoption, and the late check refuses.
test("does not adopt an early check whose mapping target moved because another file changed", async () => {
  const derivationContext = context();
  const before = await openingFacts(derivationContext, "id");
  const after = await successorFacts(derivationContext, before, "title");
  const provider = createProjectInstalledCheckerVerdictProviderV1(checkerFactory);
  try {
    const opened = await provider.opening(
      before,
      targetsFor(mappingTarget("id", [SET_DONE])),
      new AbortController().signal,
    );
    if (opened.kind !== "checked") throw new Error(JSON.stringify(opened));
    expect((await provider.settle(opened.candidate, "accepted")).kind).toBe("settled");

    const early = provider.earlySuccessor(before, after, new AbortController().signal);
    await early.sent;
    const { attempt, adopts } = await early.checked;
    if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt));
    expect(adopts(targetsFor(mappingTarget("id", [SET_DONE])))).toBe(true);
    const moved = targetsFor(mappingTarget("title", [SET_DONE]));
    expect(adopts(moved)).toBe(false);
    expect((await provider.settle(attempt.candidate, "abandoned")).kind).toBe("settled");

    const late = await provider.successor(before, after, moved, new AbortController().signal);
    expect(late).toMatchObject({
      kind: "refused",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED" }),
      ]),
    });
  } finally {
    await provider.reset();
  }
}, 180_000);

test("resends a collection typings dependent whose mapping target moved in the same edit", async () => {
  const derivationContext = context();
  // `app/map.ts` names the global registry, so a collection change queries it; its own bytes and
  // offsets stay those of `MAP_SOURCE`.
  const source = (fields: string) =>
    admitCompleteCanonicalProjectSource({
      revision: 1,
      files: Object.freeze([
        Object.freeze({
          path: MAP_PATH,
          kind: "module" as const,
          bytes: E.encode(
            `${MAP_SOURCE}export type Collections = keyof KarstCollectionRegistry;\n`,
          ),
        }),
        Object.freeze({
          path: "app/schema.ts",
          kind: "module" as const,
          bytes: E.encode(
            `import { collection } from "karst/db";\nexport const Notes = collection("notes", { ${fields} });\n`,
          ),
        }),
      ]),
    });
  const derive = async (fields: string, predecessorFacts?: ColdFactSnapshot) =>
    (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(fields),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext,
          ...(predecessorFacts === undefined
            ? {}
            : { predecessorFacts, changedSourcePaths: Object.freeze(["app/schema.ts"]) }),
        },
        new AbortController().signal,
      )
    ).facts;
  const before = await derive('body: { type: "text" }');
  const after = await derive('body: { type: "text" }, title: { type: "text" }', before);
  expect(after.impact.affectedPaths).not.toContain(MAP_PATH);
  const setTitle = Object.freeze({
    op: "set" as const,
    key: Object.freeze({ kind: "argument" as const, index: 0, path: Object.freeze([]) }),
    fields: Object.freeze({ title: Object.freeze({ kind: "literal" as const, value: "x" }) }),
  });

  const provider = createProjectInstalledCheckerVerdictProviderV1(checkerFactory);
  prepared.length = 0;
  invalidations.length = 0;
  try {
    const opened = await provider.opening(
      before,
      targetsFor(mappingTarget("id", [SET_DONE])),
      new AbortController().signal,
    );
    if (opened.kind !== "checked") throw new Error(JSON.stringify(opened));
    expect((await provider.settle(opened.candidate, "accepted")).kind).toBe("settled");

    // The contract the mapping predicts moved while `app/map.ts` kept its bytes: it is both a
    // typings dependent and a moved target owner, and must arrive with its new target.
    const attempt = await provider.successor(
      before,
      after,
      targetsFor(mappingTarget("id", [setTitle])),
      new AbortController().signal,
    );
    if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt));
    expect(prepared).toEqual([
      [
        { path: MAP_PATH, kind: "changed" },
        { path: "app/schema.ts", kind: "changed" },
      ],
    ]);
    expect(invalidations).toEqual([{ kind: "affected", paths: [MAP_PATH, "app/schema.ts"] }]);
  } finally {
    await provider.reset();
  }
}, 180_000);
