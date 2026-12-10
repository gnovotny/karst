/**
 * Defect C repro: warm fact derivation keeps a stale `usedByNativeCall` on an unchanged (or
 * isolated-reparsed) server module when a caller adds or keeps a native use. Each case prepares the
 * edit through the warm preparer (the workspace-save path), then prepares owners for the successor
 * warm (`prepareAffected`) and complete (`prepare` on the warm facts and on freshly derived facts).
 */
import { hashCanonicalId } from "@karst/crypto";
import {
  acceptedProjectRevisionIdV2,
  asReleaseImageId,
  sourceCompleteAcceptedTransitionV3,
} from "@karst/atlas";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { nativeFactsViewV1, sourceContentHash } from "@karst/nf-transform";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { CompileRevisionPorts } from "../src/client-revision-core.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
} from "../src/project-revision-preparer.js";
import {
  adaptPreparationFailureV1,
  currentClientEntrySelectionV1,
  currentOwnerCompilerFactsV1,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
} from "../src/project-revision-preparer-join.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { uiEcosystemBuilder } from "../../client-compiler/test/ui-render-fixture.js";

const E = new TextEncoder();
const SESSION = "new-server-file-incremental";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];
const project = (files: Readonly<Record<string, string>>): ProjectSource => ({
  revision: 1,
  files: Object.entries(files).map(([path, text]) => ({
    path,
    kind: "module" as const,
    bytes: E.encode(text),
  })),
});

const OPENING_APP = `export default function App() {
  return <main><h1 id="label">Opening</h1></main>;
}
`;
const VISITS = `export async function recordVisit(label: string): Promise<string> {
  "use server";
  return label;
}
`;
const ACTION_APP = `import { action, useAction } from "@solidjs/router";
import { recordVisit } from "./visits";

const record = action(recordVisit, "record");

export default function App() {
  const run = useAction(record);
  return <main><button id="go" onClick={async () => { await run("x"); }}>go</button></main>;
}
`;

async function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const original = await clientEcosystemBuilderFixture();
  const library = original.library!;
  const root = await original({
    specifiers: [],
    libraryHash: library.hash,
    libraryUrl: library.url,
    dev: false,
  });
  const base = uiEcosystemBuilder(library, root);
  const candidates = new WeakMap<object, EcosystemCandidateIdentityV1>();
  const installedGraphIdentity = id("b3:", `${SESSION}-installed-graph`) as `b3:${string}`;
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      candidates.set(
        module,
        Object.freeze({
          revision: 1 as const,
          ecosystemCandidateDigest: hashCanonicalId(
            "b3:",
            E.encode(
              JSON.stringify({
                installedGraphIdentity,
                sortedRequestedSpecifiers,
                library: options.libraryHash,
                module: module.hash,
              }),
            ),
          ),
          installedGraphIdentity,
          sortedRequestedSpecifiers,
          baseClientLibraryHash: options.libraryHash as `b3:${string}`,
          ecosystemModuleHash: module.hash as `b3:${string}`,
          ecosystemModuleUrl: module.url,
        }),
      );
      return module;
    },
    {
      library: base.library,
      libraryModulesOf: base.libraryModulesOf,
      installedGraphIdentity,
      candidateFor: (
        _options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(module),
    },
  );
}

const contextFor = (ssr: boolean) =>
  resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr,
    }),
    ...(Object.fromEntries(
      [
        "parser-compiler",
        "catalog-contracts",
        "import-resolution",
        "correspondence-impact",
        "claim-extraction",
        "authority-input-derivation",
        "preparation-algorithm",
      ].map((kind) => [
        kind.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
        derivationAuthorityV1({
          revision: 1,
          kind: kind as Parameters<typeof derivationAuthorityV1>[0]["kind"],
          components: [
            { revision: 1, name: `${kind}-fixture`, version: "v1", bytes: E.encode(kind) },
          ],
        }),
      ]),
    ) as unknown as Omit<
      Parameters<typeof resolvedDerivationContextV1>[0],
      "revision" | "admissionConfiguration"
    >),
  });

async function material(files: ProjectSource, context = contextFor(false)) {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: files,
      assets,
      derivationContext: context,
    },
    new AbortController().signal,
  );
  const head = {
    sessionId: SESSION,
    walEpoch: "wal",
    seq: 0,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const roster = deriveAuthoredSiteRoster(result.facts.derived, head);
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: context.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: { rosterId: roster.rosterId, lineageWitnessIds: [] },
  });
  const value: ColdAcceptedMaterial = {
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  };
  return { accepted: value, facts: result.facts };
}

function provider(value: ColdAcceptedMaterial): ColdFactProvider {
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => value.accepted,
    loadAccepted: async () => ({ kind: "loaded", material: value }),
    loadAcceptedTransitionAuthority: async () => ({
      kind: "loaded",
      authority: {
        accepted: value.accepted,
        transition: sourceCompleteAcceptedTransitionV3({
          revision: 3,
          kind: "opening",
          from: null,
          to: {
            head: value.accepted.head,
            acceptedRevisionId: value.accepted.acceptedRevisionId,
            sourceManifestId: value.accepted.sourceManifestId,
            projectAssetManifestId: value.accepted.projectAssetManifestId,
            normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
          },
        }),
      },
    }),
  };
}

async function emitted(
  owners: ReturnType<typeof createProjectOwnerProviderV1>,
  pending: Promise<ColdPreparationOwnerCompileAttemptV1>,
): Promise<ColdPreparationOwnerAttemptV1> {
  const prepared = await pending;
  if (prepared.kind !== "prepared") return prepared;
  return owners.emit(prepared.prepared.facts, prepared.prepared, new AbortController().signal);
}

/** Outcome as the join would report it: prepared, or the adapted diagnostic code and message. */
async function outcome(run: () => Promise<ColdPreparationOwnerAttemptV1>): Promise<string> {
  try {
    const result = await run();
    return result.kind;
  } catch (error) {
    const adapted = adaptPreparationFailureV1(error);
    return `${adapted.kind} ${adapted.diagnostics.map((row) => `${row.code}: ${row.message}`).join("; ")}`;
  }
}

async function scenario(
  opening: Readonly<Record<string, string>>,
  changes: Readonly<Record<string, string>>,
  ssr: boolean,
) {
  const context = contextFor(ssr);
  const initial = await material(project(opening), context);
  const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: initial.accepted.accepted,
      derivationContext: context,
    },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  const heads = new Map([
    [initial.accepted.accepted.head.projectId, initial.accepted.accepted.head],
  ]);
  const owners = createProjectOwnerProviderV1({
    projectId: SESSION,
    tenantId: SESSION,
    activationId: id("b3:", `${SESSION}-activation`),
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "src/App.tsx",
    clientPorts: Object.freeze({
      publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
        Object.freeze({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
          ),
        }),
    }),
    sourceRosterHead: (projectId) => {
      const head = heads.get(projectId);
      if (head === undefined) throw new Error(`no source-roster head for ${projectId}`);
      return head;
    },
    clientEcosystemBuilder: await ecosystemBuilder(),
  });
  const initialOwners = await emitted(
    owners,
    owners.prepare(initial.facts, new AbortController().signal),
  );
  if (initialOwners.kind !== "prepared")
    throw new Error(`initial owner preparation ${initialOwners.kind}`);

  const attempt = await preparer.prepare(
    {
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: {
            acceptedRevisionId: initial.accepted.accepted.acceptedRevisionId,
            acceptedRecordId: initial.accepted.accepted.acceptedRecordId,
          },
          head: initial.accepted.accepted.head,
          derivationContextId: context.id,
        },
        changes: await Promise.all(
          Object.entries(changes).map(async ([path, text]) => {
            const prior = initial.accepted.source.files.find((file) => file.path === path);
            return prior === undefined
              ? { operation: "create-source-unit", path, source: E.encode(text) }
              : {
                  operation: "replace-source-unit",
                  path,
                  expectedContentHash: await sourceContentHash(prior.bytes),
                  source: E.encode(text),
                };
          }),
        ),
      },
      derivationContext: context,
    } as unknown as PreparationRequest,
    new AbortController().signal,
  );
  if (attempt.kind !== "prepared") throw new Error(`source edit preparation ${attempt.kind}`);
  const prospective = attempt.prepared.facts;
  heads.set(
    prospective.normalized.revision.normalizedProjectRevisionId,
    attempt.prepared.authoredSites!.nextRoster.head,
  );
  const entry = currentClientEntrySelectionV1(
    initial.facts,
    prospective,
    prospective.impact.affectedPaths,
    initialOwners.owners.client,
    () => {},
  );
  const fresh = (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: project({ ...opening, ...changes }),
        assets,
        derivationContext: context,
      },
      new AbortController().signal,
    )
  ).facts;
  heads.set(
    fresh.normalized.revision.normalizedProjectRevisionId,
    attempt.prepared.authoredSites!.nextRoster.head,
  );
  return {
    warmFacts: prospective,
    freshFacts: fresh,
    warm: () =>
      outcome(() =>
        emitted(
          owners,
          owners.prepareAffected!(
            {
              beforeFacts: initial.facts,
              before: initialOwners.owners,
              prospective,
              affectedPaths: entry.affectedPaths,
              currentEntryChanged: entry.changed,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                entry.affectedPaths,
                entry.entry,
                () => {},
              ),
              observe: () => {},
            },
            new AbortController().signal,
          ),
        ),
      ),
    coldOnWarmFacts: () =>
      outcome(() => emitted(owners, owners.prepare(prospective, new AbortController().signal))),
    coldOnFreshFacts: () =>
      outcome(() => emitted(owners, owners.prepare(fresh, new AbortController().signal))),
  };
}

const serverRows = (facts: Awaited<ReturnType<typeof scenario>>["warmFacts"]) => {
  const view = nativeFactsViewV1(facts.derived);
  return facts.derived.files.flatMap((file) =>
    view.serverFunctions(file.path).map((row) => ({ path: file.path, used: row.usedByNativeCall })),
  );
};

/**
 * `usedByNativeCall` is a cross-file fact stored on the declaring module's row. Warm derivation
 * must still produce the cold value, and a complete owner preparation over the warm facts (what
 * the join runs on any complete rebuild) must prepare instead of holding with KST_AUTHORING_COORDINATION_FAILED.
 */
describe("warm usedByNativeCall of a server function (defect C)", () => {
  it(
    "an edit that creates a server module together with its first use",
    { timeout: 300_000 },
    async () => {
      const run = await scenario(
        { "src/App.tsx": OPENING_APP },
        { "src/visits.ts": VISITS, "src/App.tsx": ACTION_APP },
        false,
      );
      expect({
        warmRows: serverRows(run.warmFacts),
        freshRows: serverRows(run.freshFacts),
        warm: await run.warm(),
        coldOnWarmFacts: await run.coldOnWarmFacts(),
      }).toEqual({
        warmRows: [{ path: "src/visits.ts", used: true }],
        freshRows: [{ path: "src/visits.ts", used: true }],
        warm: "prepared",
        coldOnWarmFacts: "prepared",
      });
    },
  );

  for (const ssr of [false, true]) {
    it(
      `the first use of an existing unused server module, UI artifact ${ssr ? "on" : "off"}`,
      { timeout: 300_000 },
      async () => {
        const run = await scenario(
          { "src/App.tsx": OPENING_APP, "src/visits.ts": VISITS },
          { "src/App.tsx": ACTION_APP },
          ssr,
        );
        expect({
          warmRows: serverRows(run.warmFacts),
          freshRows: serverRows(run.freshFacts),
          warm: await run.warm(),
          coldOnWarmFacts: await run.coldOnWarmFacts(),
          coldOnFreshFacts: await run.coldOnFreshFacts(),
        }).toEqual({
          warmRows: [{ path: "src/visits.ts", used: true }],
          freshRows: [{ path: "src/visits.ts", used: true }],
          warm: "prepared",
          coldOnWarmFacts: "prepared",
          coldOnFreshFacts: "prepared",
        });
      },
    );
  }

  const firstUses: ReadonlyArray<
    readonly [string, Readonly<Record<string, string>>, Readonly<Record<string, string>>]
  > = [
    [
      "a const alias",
      { "src/visits.ts": VISITS },
      {
        "src/App.tsx": ACTION_APP.replace(
          "const record = action(recordVisit,",
          "const visit = recordVisit;\nconst record = action(visit,",
        ),
      },
    ],
  ];
  for (const [form, opening, changes] of firstUses) {
    it(`the first use through ${form}`, { timeout: 300_000 }, async () => {
      const run = await scenario({ "src/App.tsx": OPENING_APP, ...opening }, changes, false);
      expect({
        warmRows: serverRows(run.warmFacts),
        freshRows: serverRows(run.freshFacts),
      }).toEqual({
        warmRows: [{ path: "src/visits.ts", used: true }],
        freshRows: [{ path: "src/visits.ts", used: true }],
      });
    });
  }

  // A cross-module query source declares GET at its definition; a call-site GET(imported) is refused.
  const GET_VISITS = `import { GET } from "@solidjs/web/server-functions";
export const readVisits = GET(async (): Promise<string[]> => {
  "use server";
  return ["x"];
});
export const listed = 1;
`;
  const GET_APP = `import { query } from "@solidjs/router";
import { readVisits } from "./visits";

export const visits = query(readVisits, "visits");

${OPENING_APP}`;
  it(
    "a GET source of a server function declared in another module, editing the declaring module",
    { timeout: 300_000 },
    async () => {
      const run = await scenario(
        { "src/App.tsx": GET_APP, "src/visits.ts": GET_VISITS },
        {
          "src/visits.ts": GET_VISITS.replace(
            "export const listed",
            "const unused = 1;\nexport const listed",
          ),
        },
        false,
      );
      expect({
        warmRows: serverRows(run.warmFacts),
        freshRows: serverRows(run.freshFacts),
      }).toEqual({
        warmRows: [{ path: "src/visits.ts", used: true }],
        freshRows: [{ path: "src/visits.ts", used: true }],
      });
    },
  );

  it(
    "a GET source of a server function declared in another module, editing the calling module",
    { timeout: 300_000 },
    async () => {
      const run = await scenario(
        { "src/App.tsx": GET_APP, "src/visits.ts": GET_VISITS },
        { "src/App.tsx": GET_APP.replace("Opening", "Opened") },
        false,
      );
      expect({
        warmRows: serverRows(run.warmFacts),
        freshRows: serverRows(run.freshFacts),
      }).toEqual({
        warmRows: [{ path: "src/visits.ts", used: true }],
        freshRows: [{ path: "src/visits.ts", used: true }],
      });
    },
  );

  it("the removal of the last use", { timeout: 300_000 }, async () => {
    const run = await scenario(
      { "src/App.tsx": ACTION_APP, "src/visits.ts": VISITS },
      { "src/App.tsx": OPENING_APP },
      false,
    );
    expect({ warmRows: serverRows(run.warmFacts), freshRows: serverRows(run.freshFacts) }).toEqual({
      warmRows: [{ path: "src/visits.ts", used: false }],
      freshRows: [{ path: "src/visits.ts", used: false }],
    });
  });

  it("an edit to the body of a used server module", { timeout: 300_000 }, async () => {
    const run = await scenario(
      { "src/App.tsx": ACTION_APP, "src/visits.ts": VISITS },
      { "src/visits.ts": VISITS.replace("return label;", 'return label + "!";') },
      false,
    );
    expect({
      warmRows: serverRows(run.warmFacts),
      freshRows: serverRows(run.freshFacts),
      coldOnWarmFacts: await run.coldOnWarmFacts(),
    }).toEqual({
      warmRows: [{ path: "src/visits.ts", used: true }],
      freshRows: [{ path: "src/visits.ts", used: true }],
      coldOnWarmFacts: "prepared",
    });
  });
});

const MIXED_TODOS = `import { GET } from "@solidjs/web/server-functions";
export const listTodos = GET(async (): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return [];
});

export async function addTodo(title: string): Promise<{ id: string }> {
  "use server";
  return { id: title };
}
`;
const MIXED_APP = `import { createSignal, For, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { addTodo, listTodos } from "./todos";

const todos = withLiveRefresh(query(listTodos, "todos"));
export const add = withOptimism(action(addTodo, "add"), { updates: [
  { query: todos, args: (_args) => [], predict: ([title]) => [
    { op: "insert", row: { title }, resultKey: (result) => result.id },
  ] },
] });

export function Todos() {
  const rows = createOptimisticView(todos, () => [], { key: "id" });
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return (
    <div>
      <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
      <button id="add" onClick={async () => {
        setStatus("submitting");
        try {
          await runAdd(title());
          setStatus("committed");
        } catch (error) {
          setStatus(error instanceof Error ? error.message : "failed");
        }
      }}>Add</button>
      <p id="status">{status()}</p>
      <Loading fallback={<p id="loading">Loading</p>}>
        <p id="pending">{String(rows.pending().length)}</p>
        <ul id="todos">
          <For each={rows.rows()} keyed={(row) => row.key}>
            {(row) => <li data-provisional={String((typeof row === "function" ? row() : row).provisional)}>{(typeof row === "function" ? row() : row).data.title}</li>}
          </For>
        </ul>
      </Loading>
    </div>
  );
}

export default function App() {
  return <section><h1 id="label">Todos</h1><Todos /></section>;
}
`;
/**
 * Backlog #976: a client component reading module-level `withLiveRefresh`/`withOptimism`
 * declarations beside a server-placed component in the same file prepares on the complete owner
 * path (it was refused with KST_UI_PLAN_INVALID browser-closure mixed module scope).
 */
describe("complete UI owner preparation of a mixed module", () => {
  it("prepares an optimistic todo page with the UI artifact on", { timeout: 300_000 }, async () => {
    const run = await scenario(
      { "src/App.tsx": MIXED_APP, "src/todos.ts": MIXED_TODOS },
      { "src/App.tsx": MIXED_APP.replace(">Todos<", ">Todo list<") },
      true,
    );
    expect(await run.coldOnWarmFacts()).toBe("prepared");
  });
});

const DEFAULT_ROUTES = `import { defineRoutes } from "@solidjs/router";
import App from "./App";

export const routes = defineRoutes([{ path: "/", component: App }]);
`;
/**
 * The product agent's first attempt. The opening's `src/App.tsx` has
 * `export default function App`; the edit adds a route table that imports it as a default.
 */
describe("a route table importing the entry module's default", () => {
  it("prepares warm and cold with the UI artifact on", { timeout: 300_000 }, async () => {
    const run = await scenario(
      { "src/App.tsx": OPENING_APP },
      { "src/routes.tsx": DEFAULT_ROUTES },
      true,
    );
    expect({
      warm: await run.warm(),
      coldOnWarmFacts: await run.coldOnWarmFacts(),
      coldOnFreshFacts: await run.coldOnFreshFacts(),
    }).toEqual({ warm: "prepared", coldOnWarmFacts: "prepared", coldOnFreshFacts: "prepared" });
  });
});
