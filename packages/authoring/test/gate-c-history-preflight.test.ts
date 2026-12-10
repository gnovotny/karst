// Unselected path: real authoring preparation/gate/SQLite acceptance and reopen across
// openings and successors. Client preflight of the same successors lives in gate-c-unselected.
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "@karst/style-engine/catalog-style-contract";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import ts from "@typescript/typescript6";
import { hashCanonicalId } from "@karst/crypto";
import { emitProjectDialectDts, sourceContentHash } from "@karst/nf-transform";
import {
  asReleaseImageId,
  encodeProjectCorrespondencePartV1,
  readProjectCorrespondenceRowsV1,
  decodeSourceAuthoredSiteRosterV1,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type ProjectCorrespondenceIndexV1,
  type ProjectCorrespondencePartV1,
} from "@karst/atlas";
import {
  ecosystemCandidateIdentityOf,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import {
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  openFileAcceptedProjectHistory,
  projectInstalledCheckerAuthorityComponentV1,
  SolidCatalogSurface,
  type NativeAcceptedProjectHistory,
  type ProjectInstalledCheckerBackendFactoryV1,
} from "@karst/authoring/project-session";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
} from "@karst/ts-checker";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "@karst/style-engine/cold-style-runtime";
import { productionStyleEngineAuthority } from "@karst/style-engine/project-authority";

import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";

// Attribute matcher calls to preparation and prove history installation never runs it again.
const correspondenceCalls = vi.hoisted(() => {
  Error.stackTraceLimit = 200;
  return [] as { readonly kind: "matcher"; readonly stack: string }[];
});
vi.mock("../../atlas/src/authored-site-correspondence.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../atlas/src/authored-site-correspondence.ts")>();
  return {
    ...actual,
    deriveAuthoredSiteCorrespondence: (
      ...args: Parameters<typeof actual.deriveAuthoredSiteCorrespondence>
    ) => {
      correspondenceCalls.push({ kind: "matcher", stack: new Error().stack ?? "" });
      return actual.deriveAuthoredSiteCorrespondence(...args);
    },
  };
});
import {
  canonicalProjectContentAcknowledgement,
  canonicalSavedWorkspaceRevisionV2,
  savedWorkspaceContentIdV2,
} from "../../authoring/src/project-preparation-foundation.js";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { createProjectAuthoringHostV2 } from "../../project-service/src/project-authoring-host.js";
import { createFinalProjectPublicationBuilderV2 } from "../../project-service/src/project-delivery-materializer.js";
import { createFsEcosystemMaterialStore } from "../../project-service/src/ecosystem-material.js";
import { installedTypeCheckerAuthority } from "../../project-service/src/installed-checker-authority.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_INSTALLED_RUNTIME_AUTHORITY,
  testCheckerInputs,
} from "../../project-service/test/project-dependencies-fixture.js";

/** The correspondence a loaded successor retained, with its rows read through its index. */
function retainedCorrespondence(material: {
  readonly correspondence?: {
    readonly index: ProjectCorrespondenceIndexV1;
    readonly parts: readonly ProjectCorrespondencePartV1[];
  };
}) {
  if (material.correspondence === undefined) throw new Error("missing retained correspondence");
  const { index, parts } = material.correspondence;
  const bytes = new Map(
    parts.map((part) => [part.partId, encodeProjectCorrespondencePartV1(part)]),
  );
  return { ...index, authoredSites: readProjectCorrespondenceRowsV1(index, (id) => bytes.get(id)) };
}

Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: NodeTextEncoder });
Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: NodeTextDecoder });
Object.defineProperty(globalThis, "Uint8Array", {
  configurable: true,
  value: new NodeTextEncoder().encode("").constructor,
});

const E = new NodeTextEncoder();
const roots: string[] = [];
const backends = new Set<InstalledCheckerVerdictBackendV1>();
let checkerFactory: ProjectInstalledCheckerBackendFactoryV1;

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-gate-c-checker-"));
  roots.push(root);
  await installTestReleasePackages(root);
  const acquired = installedTypeCheckerAuthority(
    ...testCheckerInputs(await installTestDependencies(root)),
    installedCheckerProjectDialectV1(emitProjectDialectDts({ topicNames: [] })),
    "tsrs",
  );
  checkerFactory = Object.freeze({
    authorityId: acquired.authorityId,
    servingProjection: { topicNames: [] },
    acquisitionWork: acquired.work,
    async create() {
      const attempt = await createInstalledCheckerVerdictBackendV1(acquired.authority);
      if (attempt.kind === "ready") backends.add(attempt.backend);
      return attempt;
    },
  });
}, 60_000);

afterAll(async () => {
  await Promise.all([...backends].map((backend) => backend.close()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    n: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(`${kind}:${n}`) }],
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
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

async function ecosystemBuilder(root: string): Promise<EcosystemBundleBuilder> {
  const store = createFsEcosystemMaterialStore(join(root, "ecosystem"));
  const base = await clientEcosystemBuilderFixture();
  const installedGraphIdentity = `b3:${"1".repeat(32)}` as const;
  const candidates = new Map<string, EcosystemCandidateIdentityV1>();
  const key = (options: Parameters<EcosystemBundleBuilder>[0], moduleHash: string) =>
    JSON.stringify([options.libraryHash, moduleHash, [...options.specifiers].sort()]);
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const material = await store.putCandidate({
        installedGraphIdentity,
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        module,
      });
      candidates.set(key(options, module.hash), ecosystemCandidateIdentityOf(material));
      return module;
    },
    {
      library: base.library,
      installedGraphIdentity,
      candidateFor: (
        options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(key(options, module.hash)),
    },
  );
}

function host(
  history: NativeAcceptedProjectHistory,
  builder: EcosystemBundleBuilder,
  options: { readonly autoRepair?: boolean } = {},
) {
  const catalog = SolidCatalogSurface.open();
  return createProjectAuthoringHostV2({
    ...options,
    session: createProjectAuthoringSessionFifo(),
    history,
    authorities: {
      tenantId: "gate-c-history",
      clientEcosystemBuilder: builder,
      solidCatalog: catalog,
      createCheckerBackend: checkerFactory,
    },
    producers: {
      projectId: "gate-c-history",
      activationId: hashCanonicalId("b3:", E.encode("gate-c-history-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "app/main.tsx",
      clientPorts: {
        publish: async (modules: readonly { readonly hash: string }[]) => ({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", E.encode(modules.map((m) => m.hash).join("\0"))),
          ),
        }),
      },
    },
    style: {
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    },
    policy: {
      revision: 1,
      gateRuleEpoch: "gate-c-history/1",
      policyContextId: hashCanonicalId("b3:", E.encode("gate-c-history-policy")),
      evaluate: () => ({ outcome: "allow" }),
    },
    delivery: {
      workspacePrecondition: () => ({ kind: "absent" }),
      publication: createFinalProjectPublicationBuilderV2({
        authorities: async () =>
          ({
            styleAuthority: productionStyleEngineAuthority(
              styleCompileNativeAuthority(),
              CATALOG_CANDIDATE_STYLE_CONTRACT,
            ),
            finalStyle: {
              native: styleCompileNativeAuthority(),
              admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
              catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
            },
          }) as never,
        installedRuntimeAuthority: TEST_INSTALLED_RUNTIME_AUTHORITY,
      }),
    },
  });
}

function retainedSqliteBytes(root: string) {
  const database = new DatabaseSync(join(root, "history.sqlite"));
  try {
    return database
      .prepare(`SELECT namespace, object_id, bytes FROM canonical_objects
      WHERE namespace IN ('authored-site-roster', 'authored-site-roster-part', 'part-tree-node', 'project-correspondence', 'accepted-history-object')
      ORDER BY namespace, object_id`)
      .all()
      .map((row) => ({
        namespace: String(row.namespace),
        id: String(row.object_id),
        bytes: Buffer.from(row.bytes as Uint8Array),
      }));
  } finally {
    database.close();
  }
}

function retainedAuthoredSiteRosters(
  rows: ReturnType<typeof retainedSqliteBytes>,
): AuthoredSiteRoster[] {
  const parts = new Map(
    rows
      .filter(
        (row) =>
          row.namespace === "authored-site-roster-part" || row.namespace === "part-tree-node",
      )
      .map((row) => [row.id, row.bytes]),
  );
  return rows
    .filter((row) => row.namespace === "authored-site-roster")
    .map((row) => {
      const roster = decodeSourceAuthoredSiteRosterV1(row.bytes, (id) => parts.get(id));
      if (!("head" in roster)) throw new Error("accepted history retained a program roster");
      return roster;
    });
}

// Exact row equality as strings: toEqual walks large Buffers element by element.
function exactRows(rows: ReturnType<typeof retainedSqliteBytes>) {
  return rows.map((row) => `${row.namespace}\0${row.id}\0${row.bytes.toString("hex")}`);
}

// Equal attributes keep the sites competing: `literal-attributes` pairs only a set held once per side.
const competingEditor = '<Editor marker="same" />';

const ambiguousSource = (editors: number, label: string) => {
  const editorSites = competingEditor.repeat(editors);
  const app = `export default function App(){ return <main>${editorSites}<Stable label="${label}" /></main>; }`;
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      {
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          [
            'import { createSignal } from "solid-js";',
            'export function Editor(props: { marker: string }) { const [draft, setDraft] = createSignal(""); return <input data-marker={props.marker} value={draft()} onInput={(e) => setDraft(e.target.value)} />; }',
            'export function Stable(props: { label: string }) { const [draft, setDraft] = createSignal(""); return <input aria-label={props.label} value={draft()} onInput={(e) => setDraft(e.target.value)} />; }',
            app,
            "",
          ].join("\n"),
        ),
      },
    ]),
  });
};

// Count variation is proven by atlas authored-site-correspondence "keeps symmetric
// %i-to-%i degree competition unresolved"; each admission lane runs once here.
it.each([
  ["source-change", 2, 2],
  ["native", 2, 2],
] as const)(
  "%s admits %i-to-%i competing Editor sites with a separate Stable sibling",
  async (lane, beforeCount, afterCount) => {
    const root = mkdtempSync(join(tmpdir(), "karst-gate-c-ambiguity-"));
    roots.push(root);
    const history = createFileAcceptedProjectHistory(root, {
      sessionId: "gate-c-history",
      walEpoch: "gate-c-history-epoch",
      mode: "serving",
    }).history;
    const current = host(history, await ecosystemBuilder(root));
    const before = ambiguousSource(beforeCount, "before");
    const after = ambiguousSource(afterCount, "after");
    const open = await current.authoring.assess(
      {
        kind: "project-opening",
        source: before,
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (open.kind !== "ready") throw new Error(JSON.stringify(open));
    const opening = await current.authoring.commit(
      open.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (opening.kind !== "accepted") throw new Error(JSON.stringify(opening));
    const change = {
      kind: "source-change" as const,
      version: 1 as const,
      basis: current.acceptedSnapshot()!,
      changes: [
        {
          operation: "replace-source-unit" as const,
          path: "app/main.tsx",
          expectedContentHash: await sourceContentHash(before.files[0]!.bytes),
          source: after.files[0]!.bytes,
        },
      ] as const,
    };
    const saved = async (project: typeof before, generation: number) => {
      const sources = await Promise.all(
        project.files.map(async (file) => ({
          canonicalPath: file.path,
          contentHash: await sourceContentHash(file.bytes),
          bytes: file.bytes,
          scriptSnapshot: ts.ScriptSnapshot.fromString(new NodeTextDecoder().decode(file.bytes)),
        })),
      );
      const ref = {
        attachmentId: "gate-c-native",
        bindingIncarnation: 1,
        generation,
        contentId: savedWorkspaceContentIdV2(
          sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
          [],
        ),
      };
      return canonicalSavedWorkspaceRevisionV2({
        revision: 2,
        ref,
        watchCursors: [],
        sources,
        assets: [],
      });
    };
    const acknowledged = lane === "native" ? await saved(before, 0) : null;
    const observed = lane === "native" ? await saved(after, 1) : null;
    const nativeRequest =
      acknowledged !== null && observed !== null
        ? {
            kind: "native-reconciliation" as const,
            workspaceRevision: observed,
            candidateKey: {
              head: opening.accepted.head,
              workspace: observed.ref,
              derivationFingerprint: "gate-c-native",
            },
            contentAcknowledgement: canonicalProjectContentAcknowledgement({
              revision: 2,
              attachmentId: acknowledged.ref.attachmentId,
              workspace: acknowledged.ref,
              head: opening.accepted.head,
              sources: acknowledged.sources.map(({ canonicalPath, contentHash }) => ({
                canonicalPath,
                contentHash,
                blobRef: `source:${canonicalPath}`,
              })),
              assets: [],
              observationProof: { adapter: "gate-c-test", cursor: "opening" },
            }),
            acknowledgedSources: acknowledged.sources,
            acknowledgedAssets: acknowledged.assets,
            sourceObservation: {
              kind: "newer-saved-revision" as const,
              workspace: observed.ref,
              acknowledgementRevision: acknowledged.ref,
              proof: { adapter: "gate-c-test", cursor: "successor" },
            },
            derivationContext: context(),
          }
        : null;
    const assessed = await current.authoring.assess(
      nativeRequest ?? {
        kind: "project-source",
        change,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const committed = await current.authoring.commit(
      assessed.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const loaded = await history.loadAcceptedRevision(committed.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    const certificate = retainedCorrespondence(loaded.material);
    if (certificate.kind !== "direct") throw new Error("expected direct correspondence");
    const rosters = retainedAuthoredSiteRosters(retainedSqliteBytes(root));
    const previous = rosters.find((row) => row.rosterId === certificate.previousRosterId);
    const next = rosters.find((row) => row.rosterId === certificate.nextRosterId);
    if (previous === undefined || next === undefined) throw new Error("retained roster missing");
    const editor = (roster: typeof next) =>
      roster.rows.filter(
        (row) =>
          row.kind === "element" &&
          row.head.kind === "component" &&
          row.head.binding.localName === "Editor",
      );
    // The unchanged Stable declaration has its own proved site even when App's
    // edited declaration makes every invocation below App a remove/add.
    const stable = (roster: typeof next) =>
      roster.rows.find(
        (row) =>
          row.kind === "element" &&
          row.head.kind === "intrinsic" &&
          row.head.tag === "input" &&
          row.ref.container.kind === "declaration" &&
          row.ref.container.declaration.localName === "Stable",
      );
    const prevEditors = editor(previous);
    const nextEditors = editor(next);
    expect(prevEditors).toHaveLength(beforeCount);
    expect(nextEditors).toHaveLength(afterCount);
    const affected = certificate.authoredSites.filter((row) =>
      row.kind === "add"
        ? nextEditors.some((site) => site.ref.siteId === row.next.siteId)
        : prevEditors.some((site) => site.ref.siteId === row.previous.siteId),
    );
    expect(affected.filter((row) => row.kind === "remove")).toHaveLength(beforeCount);
    expect(affected.filter((row) => row.kind === "add")).toHaveLength(afterCount);
    const stableBefore = stable(previous);
    const stableAfter = stable(next);
    expect(stableBefore).toBeDefined();
    expect(stableAfter).toBeDefined();
    expect(certificate.authoredSites).toContainEqual(
      expect.objectContaining({
        kind: "preserve",
        previous: stableBefore!.ref,
        next: stableAfter!.ref,
      }),
    );
    await history.close();
  },
  180_000,
);

function catalogOccurrenceSource(children: string) {
  return {
    revision: 1 as const,
    files: [
      {
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(`export function App(){ return <main>${children}</main>; }`),
      },
      {
        path: "app/stable.tsx",
        kind: "module" as const,
        bytes: E.encode("export function Stable(){ return <aside>Unchanged</aside>; }"),
      },
    ],
  };
}

it("equal catalog occurrences survive real admission, successors and accepted-history reopen", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-catalog-history-"));
  roots.push(root);
  let history = createFileAcceptedProjectHistory(root, {
    sessionId: "gate-c-history",
    walEpoch: "catalog-history",
    mode: "serving",
  }).history;
  const builder = await ecosystemBuilder(root);
  let current = host(history, builder);
  const sources = [
    catalogOccurrenceSource("<button>Save</button><button>Save</button>"),
    catalogOccurrenceSource("<span>Before</span><button>Save</button><button>Save</button>"),
    catalogOccurrenceSource("<button>Save</button><span>Before</span><button>Save</button>"),
  ];
  const accepted = [] as Array<NonNullable<ReturnType<typeof history.accepted>>>;
  try {
    for (let index = 0; index < sources.length; index++) {
      const request =
        index === 0
          ? {
              kind: "project-opening" as const,
              source: sources[index]!,
              assets: { revision: 1 as const, assets: [] },
              derivationContext: context(),
            }
          : {
              kind: "project-source" as const,
              derivationContext: context(),
              change: {
                kind: "source-change" as const,
                version: 1 as const,
                basis: current.acceptedSnapshot()!,
                changes: [
                  {
                    operation: "replace-source-unit" as const,
                    path: "app/main.tsx",
                    expectedContentHash: await sourceContentHash(
                      sources[index - 1]!.files[0]!.bytes,
                    ),
                    source: sources[index]!.files[0]!.bytes,
                  },
                ] as const,
              },
            };
      correspondenceCalls.length = 0;
      const assessment = await current.authoring.assess(request, new AbortController().signal);
      if (assessment.kind !== "ready") throw new Error(JSON.stringify(assessment));
      const committed = await current.authoring.commit(
        assessment.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
      accepted.push(committed.accepted);
      if (index > 0) {
        const calls = (kind: "matcher", ...frames: string[]) =>
          correspondenceCalls.filter(
            (call) => call.kind === kind && frames.every((frame) => call.stack.includes(frame)),
          ).length;
        // The preparer runs the matcher once, selecting witnesses; the accepted correspondence
        // rebinds their ids into that result, and installation consumes its frozen output.
        expect(calls("matcher")).toBe(1);
        expect(calls("matcher", "prepareStructuredAuthoredSiteCorrespondenceV2")).toBe(1);
        expect(calls("matcher", "canonicalAcceptedAuthoredSitesV1")).toBe(0);
      }
      const retained = retainedSqliteBytes(root);
      const rosters = retainedAuthoredSiteRosters(retained);
      const next = rosters.find(
        (row) => row.rosterId === committed.accepted.authoredSites.rosterId,
      )!;
      const buttons = next.rows.filter(
        (row) =>
          row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "button",
      );
      expect(buttons).toHaveLength(2);
      expect(buttons[0]!.contentId).toBe(buttons[1]!.contentId);
      expect(buttons[0]!.ref).not.toEqual(buttons[1]!.ref);
      const loaded = await history.loadAcceptedRevision(committed.accepted);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      expect(loaded.material.deliveryIntent?.sourceTarget.rosterId).toBe(
        committed.accepted.authoredSites.rosterId,
      );
      if (index > 0) {
        const certificate = retainedCorrespondence(loaded.material);
        if (certificate.kind !== "direct") throw new Error("expected direct correspondence");
        const previous = rosters.find((row) => row.rosterId === certificate.previousRosterId)!;
        const oldButtons = previous.rows.filter(
          (row) =>
            row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "button",
        );
        const isOld = (ref: AuthoredSiteRef) =>
          oldButtons.some((site) => JSON.stringify(site.ref) === JSON.stringify(ref));
        const isNext = (ref: AuthoredSiteRef) =>
          buttons.some((site) => JSON.stringify(site.ref) === JSON.stringify(ref));
        expect(
          certificate.authoredSites.filter((row) => row.kind === "remove" && isOld(row.previous)),
        ).toHaveLength(2);
        expect(
          certificate.authoredSites.filter((row) => row.kind === "add" && isNext(row.next)),
        ).toHaveLength(2);
        expect(
          certificate.authoredSites.some((row) => row.kind === "preserve" && isOld(row.previous)),
        ).toBe(false);
        const stable = previous.rows.find(
          (row) =>
            row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "aside",
        )!;
        expect(certificate.authoredSites).toContainEqual(
          expect.objectContaining({ kind: "preserve", previous: stable.ref }),
        );
      }
      // Reopen after the first successor, then cold-reconstruct preparation
      // before the next edit. Earlier records and exact bytes remain available.
      if (index !== 1) continue;
      await history.close();
      history = openFileAcceptedProjectHistory(root).history;
      expect(await history.recover()).toMatchObject({
        kind: "recovered",
        accepted: committed.accepted,
      });
      expect(exactRows(retainedSqliteBytes(root))).toEqual(exactRows(retained));
      for (const revision of accepted) {
        expect((await history.loadAcceptedRevision(revision)).kind).toBe("loaded");
      }
      current = host(history, builder);
      const recovery = await current.recovery.recoverAccepted(
        {
          snapshot: current.acceptedSnapshot()!,
          derivationContext: context(),
          reason: "accepted-facts-missing",
        },
        new AbortController().signal,
      );
      expect(recovery.outcome.kind).toBe("recovered");
    }
  } finally {
    await history.close();
  }
}, 120_000);
