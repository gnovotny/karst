const _oracle = vi.hoisted(() => {
  process.env.KARST_NATIVE_FACT_ORACLE = "0";
});
import { vi } from "vitest";
/**
 * UI-bearing affected-owner preparation driven by the real revision preparer:
 * the successor's affected closure comes from the preparer's invalidation
 * schedule, not from a hand-written path list. Every successor is compared
 * with cold preparation of the same prospective facts.
 */
import { hashCanonicalId } from "@karst/crypto";
import { uniformHostExecutorsV1 } from "@karst/nf-core";
import { sourceContentHash } from "@karst/nf-transform";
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
import { it } from "vitest";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { join } from "node:path";
import { perfSources } from "./warm-native-edit-source";
// @ts-expect-error The harness sink is untyped tool JavaScript shared with browser harnesses.
import { installWorkSink, workDelta } from "../../../tools/work-counters/sink.mjs";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import { type CompileRevisionPorts } from "../src/client-revision-core.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import {
  createProjectOwnerProviderV1,
  type ProjectOwnerWorkEventV1,
} from "../src/project-owner-provider.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
} from "../src/project-revision-preparer.js";
import {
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
import { clientEcosystemBuilderFixture } from "../test/fixtures.js";

const E = new TextEncoder();
const SESSION = "ui-affected-owner-preparer";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];
type PreparedOwners = Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"];

const sourceOf = (files: Readonly<Record<string, string>>): ProjectSource => ({
  revision: 1,
  files: Object.entries(files).map(([path, text]) => ({
    path,
    kind: "module" as const,
    bytes: E.encode(text),
  })),
});

async function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const base = await clientEcosystemBuilderFixture();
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
      installedGraphIdentity,
      candidateFor: (
        _options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(module),
    },
  );
}

function contextFor(ssr: boolean, defaultExecutor: "esm" | "interpreter" = "esm") {
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr,
      defaultExecutor: uniformHostExecutorsV1(defaultExecutor),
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
}

/**
 * `BENCH_EXECUTOR=interpreter` prepares the same project with the relaxed
 * interpreter as the project default and CSR delivery; the default is ESM with SSR.
 */
const INTERPRETED = process.env.BENCH_EXECUTOR === "interpreter";
const context = INTERPRETED ? contextFor(false, "interpreter") : contextFor(true);

/** Cold facts accepted at seq 0 of this test's session. */
async function material(files: ProjectSource, derivationContext = context) {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: files,
      assets,
      derivationContext,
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
    admissionConfiguration: derivationContext.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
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
  return {
    accepted: {
      accepted,
      source: result.facts.source.source,
      assets: result.facts.assets.complete,
      normalized: result.facts.normalized,
    } as ColdAcceptedMaterial,
    facts: result.facts,
  };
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
  observe?: (event: ProjectOwnerWorkEventV1) => void,
): Promise<PreparedOwners> {
  const prepared = await pending;
  if (prepared.kind !== "prepared") throw new Error(`owner preparation ${prepared.kind}`);
  const attempt = await owners.emit(
    prepared.prepared.facts,
    prepared.prepared,
    new AbortController().signal,
    observe,
  );
  if (attempt.kind !== "prepared") throw new Error(`owner emission ${attempt.kind}`);
  return attempt.owners;
}

type Change =
  | { readonly operation: "create"; readonly path: string; readonly text: string }
  | { readonly operation: "replace"; readonly path: string; readonly text: string }
  | { readonly operation: "remove"; readonly path: string };

async function prepareChanges(
  initial: Awaited<ReturnType<typeof material>>,
  preparer: ReturnType<typeof createColdProjectRevisionPreparer>,
  changes: readonly Change[],
) {
  const acceptedHead = initial.accepted.accepted.head;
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
          head: acceptedHead,
          derivationContextId: context.id,
        },
        changes: await Promise.all(
          changes.map(async (change) => {
            if (change.operation === "create") {
              return {
                operation: "create-source-unit",
                path: change.path,
                source: E.encode(change.text),
              };
            }
            const file = initial.accepted.source.files.find((row) => row.path === change.path)!;
            if (change.operation === "remove") {
              return {
                operation: "remove-source-unit",
                path: change.path,
                expectedContentHash: await sourceContentHash(file.bytes),
              };
            }
            return {
              operation: "replace-source-unit",
              path: change.path,
              expectedContentHash: await sourceContentHash(file.bytes),
              source: E.encode(change.text),
            };
          }),
        ),
      },
      derivationContext: context,
    } as unknown as PreparationRequest,
    new AbortController().signal,
  );
  if (attempt.kind !== "prepared") {
    throw new Error(
      `source change preparation ${attempt.kind}: ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : [])}`,
    );
  }
  if (attempt.prepared.authoredSites === undefined)
    throw new Error("source change lacks its roster transition");
  return attempt;
}

const log = (s: string) => appendFileSync(process.env.PROBE_OUT!, s + "\n");
const N = Number(process.env.PERF_N ?? "10");
const RUNS = Number(process.env.BENCH_RUNS ?? "9");
/** Optional directory for one CPU profile of each edit's first measured owner phase. */
const CPU_PROFILE = process.env.BENCH_CPU_PROFILE;
const med = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
};
const round = (a: number[]) => a.map((value) => +value.toFixed(1));
const asRecord = (rows: { path: string; source: string }[]) =>
  Object.fromEntries(rows.map((f) => [f.path, f.source]));

const READERS = Number(process.env.READERS ?? "0");
type WorkSnapshot = {
  counts: Record<string, number>;
  spans: Record<string, { calls: number; ms: number }>;
};
const sink = installWorkSink() as { snapshot(): WorkSnapshot };

it("a0 bench", async () => {
  const opening = asRecord(perfSources(N, 0, READERS));
  const initial = await material(sourceOf(opening));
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
  const acceptedHead = initial.accepted.accepted.head;
  const heads = new Map([[acceptedHead.projectId, acceptedHead]]);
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
  const beforeFacts = recovered.recovered[0].facts;
  const before = await emitted(
    owners,
    owners.prepareAccepted(beforeFacts, acceptedHead, new AbortController().signal),
  );
  const edits: Record<string, (r: number) => Change[]> = {
    sourceBody: (r) => [
      {
        operation: "replace",
        path: "src/ops0.ts",
        text: opening["src/ops0.ts"]!.replace('key + "0"', `key + "0x${r}"`),
      },
    ],
    routerKey: (r) => [
      {
        operation: "replace",
        path: "src/data0.ts",
        text: opening["src/data0.ts"]!.replace('"q0")', `"q0k${r}")`),
      },
    ],
    clientOnly: (r) => [
      {
        operation: "replace",
        path: "src/page0.tsx",
        text: opening["src/page0.tsx"]!.replace('"p0:"', `"p0r${r}:"`),
      },
    ],
  };
  const row: Record<string, unknown> = {
    label: process.env.BENCH_LABEL ?? "?",
    modules: 4 * N + 1,
    readers: READERS,
    executor: INTERPRETED ? "interpreter" : "esm",
  };
  for (const [name, edit] of Object.entries(edits)) {
    const prep: number[] = [],
      own: number[] = [],
      total: number[] = [];
    const work: unknown[] = [];
    const spanSamples = new Map<string, number[]>();
    let compiled: string[] = [];
    let complete = false;
    for (let r = 0; r <= RUNS; r++) {
      const events: { kind: string; path?: string }[] = [];
      const prepBefore = sink.snapshot();
      const a = performance.now();
      const attempt = await prepareChanges(initial, preparer, edit(r + 1));
      const b = performance.now();
      const prepDelta = workDelta(prepBefore, sink.snapshot()) as WorkSnapshot;
      const profiled = CPU_PROFILE !== undefined && r === 1;
      const session = profiled ? new Session() : undefined;
      if (session !== undefined) {
        session.connect();
        await session.post("Profiler.enable");
        await session.post("Profiler.setSamplingInterval", { interval: 100 });
        await session.post("Profiler.start");
      }
      const workBefore = sink.snapshot();
      const prospective = attempt.prepared.facts;
      heads.set(
        prospective.normalized.revision.normalizedProjectRevisionId,
        attempt.prepared.authoredSites!.nextRoster.head,
      );
      const entry = currentClientEntrySelectionV1(
        beforeFacts,
        prospective,
        prospective.impact.affectedPaths,
        before.client,
        () => {},
      );
      await emitted(
        owners,
        owners.prepareAffected!(
          {
            beforeFacts,
            before,
            prospective,
            authoredSiteTransition: attempt.prepared.authoredSites,
            affectedPaths: entry.affectedPaths,
            currentEntryChanged: entry.changed,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              entry.affectedPaths,
              entry.entry,
              () => {},
            ),
            observe: (event: { kind: string; path?: string }) => events.push(event),
          } as never,
          new AbortController().signal,
        ),
        (event) => events.push(event),
      );
      const c = performance.now();
      const delta = workDelta(workBefore, sink.snapshot()) as WorkSnapshot;
      if (session !== undefined) {
        const { profile } = await session.post("Profiler.stop");
        session.disconnect();
        mkdirSync(CPU_PROFILE!, { recursive: true });
        writeFileSync(
          join(
            CPU_PROFILE!,
            `${process.env.BENCH_LABEL ?? "bench"}-${4 * N + 1}-r${READERS}-${name}.cpuprofile`,
          ),
          JSON.stringify(profile),
        );
      }
      preparer.releasePrepared(attempt.prepared);
      if (r === 0) continue;
      complete = events.some((event) => event.kind === "complete-roster");
      compiled = events
        .filter((event) => event.kind === "producer-compile")
        .map((event) => event.path!)
        .sort();
      // A profiled run carries profiler overhead: keep its work counts, not its timings.
      if (!profiled) {
        prep.push(b - a);
        own.push(c - b);
        total.push(c - a);
        for (const [key, value] of Object.entries(delta.spans)) {
          spanSamples.set(key, [...(spanSamples.get(key) ?? []), value.ms]);
        }
      }
      work.push({
        counts: delta.counts,
        calls: Object.fromEntries(
          Object.entries(delta.spans).map(([key, value]) => [key, value.calls]),
        ),
        preparation: {
          counts: prepDelta.counts,
          calls: Object.fromEntries(
            Object.entries(prepDelta.spans).map(([key, value]) => [key, value.calls]),
          ),
        },
      });
    }
    row[name] = {
      total: med(total),
      prep: med(prep),
      owners: med(own),
      complete,
      compiled,
      spans: Object.fromEntries(
        [...spanSamples].sort().map(([key, values]) => [key, +med(values).toFixed(1)]),
      ),
      samples: {
        total: round(total),
        prep: round(prep),
        owners: round(own),
        spans: Object.fromEntries(
          [...spanSamples].sort().map(([key, values]) => [key, round(values)]),
        ),
      },
      work,
    };
  }
  log(JSON.stringify(row));
}, 1_800_000);
