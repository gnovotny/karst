/**
 * Scoped library revisions: a library swap that keeps the derivation context is a relink
 * successor. It must record what the cold upgrade of the same source under the same authorities
 * records, while facts, the checker, style and server parts stay warm.
 */
import { SolidCatalogSurface } from "../src/solid-catalog-surface.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId, type FinalProjectHeadRefV2 } from "@karst/atlas";
import { sourceContentHash } from "@karst/nf-transform";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { createFileAcceptedProjectHistory } from "../src/accepted-project-history/file-composition.js";
import { createAcceptedHistoryPreparationAdaptersV1 } from "../src/accepted-project-history/history.js";
import {
  materializeClientRevisionPublicationOwnerV1,
  type CompileRevisionPorts,
} from "../src/client-revision-core.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import {
  createProjectRevisionPreparer,
  type PreparedRevisionHandoffV1,
} from "../src/project-revision-preparer-join.js";
import { createProjectAuthoringSessionFifo } from "../src/project-authoring-session.js";
import {
  abandonProjectAuthoringAttemptV1,
  createProjectAuthoring,
  type FinalProjectAuthoringRequestV1,
  type FinalProjectDeliveryBuilderV1,
  type ProjectAuthoringCandidateV2,
} from "../src/project-authoring.js";
import type { FinalAuthoringPolicyAuthorityV1 } from "../src/authoring-policy.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type {
  DerivationAuthorityKindV1,
  ResolvedDerivationContextV1,
} from "../src/project-revision-values.js";
import { resetChunkScanCachesForTests } from "../../client-compiler/src/compile/import-merge.js";
import {
  claimEcosystemBuilder,
  checkerSelectionOwner,
  E,
  PROFILE,
  t3jStyleProvider,
  t5cEcosystemCandidateArtifactBytes,
  useInstalledCheckerFixture,
} from "./project-preparation-fixture.js";

useInstalledCheckerFixture();

type Executor = "esm" | "interpreter";
/** Every ecosystem specifier the sources import: the roots a catalog-scale partition change moves. */
const CORE_GROUP = ["@kobalte/core/button", "@solidjs/router", "seroval"];
type PartitionNames = Record<"a" | "b" | "catalogBefore" | "catalogAfter", unknown>;
const BROWSER = E.encode("relink-browser-shell");
const SERVING = E.encode("relink-serving-contract");

function baseContext(client: Executor, ssr: boolean, version = "v1"): ResolvedDerivationContextV1 {
  const authority = <K extends DerivationAuthorityKindV1>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: `${kind}-relink`, version, bytes: E.encode(`${kind}:${version}`) },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      candidateDiscoveryMode: "nf" as const,
      ssr,
      defaultExecutor: Object.freeze({ client, server: "esm" as const }),
    }),
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

const label = (text: string) =>
  `export function label(): string { return ${JSON.stringify(text)}; }\n`;

function source(labelText = "count") {
  const module = (path: string, text: string) =>
    Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      module("app/label.ts", label(labelText)),
      // Only the island imports the library whose root a swap moves.
      module(
        "app/data.ts",
        'import { query } from "@solidjs/router";\n' +
          'export const q = query(async (): Promise<number> => { "use server"; return 1; }, "q");\n',
      ),
      module(
        "app/island.tsx",
        'import { createSignal } from "solid-js";\n' +
          'import { Button } from "@kobalte/core/button";\n' +
          "export function Island(){ Button; const [n, setN] = createSignal(1); " +
          "return <button onClick={() => setN(n() + 1)}>{n()}</button>; }\n",
      ),
      // Server-rendered under SSR: its library is outside the island's roster.
      module(
        "app/main.tsx",
        'import { serialize } from "seroval";\n' +
          'import { Island } from "./island";\n' +
          'import { label } from "./label";\n' +
          'import "./styles.css";\n' +
          'export default function App(){ serialize; return <main class="p-4">{label()}<Island /></main>; }\n',
      ),
      Object.freeze({
        path: "app/styles.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".p-4 { padding: 1rem; }\n"),
      }),
    ]),
  });
}

/** The session's builder, delegating to the link the current library partition produces. */
function delegatingBuilder(current: () => EcosystemBundleBuilder): EcosystemBundleBuilder {
  const builder = (options: Parameters<EcosystemBundleBuilder>[0]) => current()(options);
  Object.defineProperties(builder, {
    library: { get: () => current().library, enumerable: true },
    installedGraphIdentity: { get: () => current().installedGraphIdentity, enumerable: true },
    candidateFor: {
      value: (...args: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>) =>
        current().candidateFor?.(...args),
      enumerable: true,
    },
    libraryModulesOf: {
      value: (...args: Parameters<NonNullable<EcosystemBundleBuilder["libraryModulesOf"]>>) =>
        current().libraryModulesOf!(...args),
      enumerable: true,
    },
  });
  return Object.freeze(builder) as EcosystemBundleBuilder;
}

async function observeWork<T>(
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly counts: ReadonlyMap<string, number> }> {
  const counts = new Map<string, number>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = global.__karstWorkSinkV1;
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  try {
    return { value: await run(), counts };
  } finally {
    if (previous === undefined) delete global.__karstWorkSinkV1;
    else global.__karstWorkSinkV1 = previous;
  }
}

async function harness(
  root: string,
  client: Executor,
  ssr: boolean,
  opening: keyof PartitionNames,
) {
  const { history } = createFileAcceptedProjectHistory(root, {
    sessionId: "relink",
    walEpoch: "relink-epoch",
    mode: "serving",
  });
  const recovered = await history.recover();
  if (recovered.kind !== "recovered") throw new Error(JSON.stringify(recovered));
  const installedChecker = checkerSelectionOwner();
  const adapters = createAcceptedHistoryPreparationAdaptersV1(history);
  const style = t3jStyleProvider({
    async loadAccepted(occurrence, signal) {
      const accepted = history.accepted();
      const loaded =
        accepted !== null && accepted.acceptedRevisionId === occurrence.acceptedRevisionId
          ? await adapters.recovery.loadStyle(accepted, signal)
          : undefined;
      if (loaded?.kind === "loaded") return loaded;
      return {
        kind: "held" as const,
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system" as const,
            message: "accepted style material is unavailable",
            repair: { id: "report-system-fault", params: { component: "relink-test" } },
          },
        ] as const,
      };
    },
  });
  const nextRosterHead = async (
    projectId: FinalProjectHeadRefV2["projectId"],
  ): Promise<FinalProjectHeadRefV2> => {
    const accepted = history.accepted();
    if (accepted !== null)
      return Object.freeze({ ...accepted.head, seq: accepted.head.seq + 1, projectId });
    const attempt = await history.checkpoint();
    if (attempt.kind !== "checkpoint") throw new Error("opening history checkpoint required");
    return Object.freeze({
      sessionId: attempt.checkpoint.sessionId,
      walEpoch: attempt.checkpoint.walEpoch,
      seq: 0,
      projectId,
    });
  };
  const partitions = {
    a: await claimEcosystemBuilder(undefined, installedChecker, { name: "a", specifiers: [] }),
    // A Helm-like edit: one library's id changes, and with it the link.
    b: await claimEcosystemBuilder(undefined, installedChecker, {
      name: "b",
      specifiers: ["@kobalte/core/button"],
    }),
    // A catalog-like edit: the catalog is the partition's core group, so every library root the
    // sources import moves, and so does the shared core module they import.
    catalogBefore: await claimEcosystemBuilder(undefined, installedChecker, {
      name: "catalog-before",
      specifiers: [],
      sharedModule: true,
    }),
    catalogAfter: await claimEcosystemBuilder(undefined, installedChecker, {
      name: "catalog-after",
      specifiers: CORE_GROUP,
      sharedModule: true,
    }),
  };
  let link = partitions[opening];
  const owners = createProjectOwnerProviderV1({
    projectId: "relink",
    tenantId: "relink",
    activationId: hashCanonicalId("b3:", E.encode("relink-activation")),
    linkedProfile: PROFILE,
    clientPorts: Object.freeze({
      publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
        Object.freeze({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", Uint8Array.from(Buffer.concat(modules.map((m) => m.bytes)))),
          ),
        }),
    }),
    preferredModule: "app/main.tsx",
    sourceRosterHead: nextRosterHead,
    clientEcosystemBuilder: delegatingBuilder(() => link),
  });
  const preparation = createProjectRevisionPreparer({
    installedChecker: installedChecker.backendSelector,
    facts: adapters.facts,
    owners,
    solidCatalog: SolidCatalogSurface.open(),
    style: style.provider,
    recovery: adapters.recovery,
  });
  const artifacts = new Map<
    string,
    readonly { readonly id: string; readonly bytes: Uint8Array }[]
  >();
  const delivery: FinalProjectDeliveryBuilderV1 = Object.freeze({
    async build({
      prepared,
      occurrence,
      sourceTarget,
    }: Parameters<FinalProjectDeliveryBuilderV1["build"]>[0]) {
      const handoff = preparation.preparedHandoff(prepared)!;
      const owned = handoff.facts.ownerOutputs;
      const client = await materializeClientRevisionPublicationOwnerV1(owned.client);
      const ecosystem = owned.client.ecosystem;
      artifacts.set(prepared.preparedId, [
        ...(client.cold === undefined ? [] : [{ id: client.cold.hash, bytes: client.cold.bytes }]),
        { id: owned.server.artifactAuthorityId, bytes: owned.server.artifactBytes },
        ...(ecosystem === undefined
          ? []
          : [
              {
                id: ecosystem.identity.ecosystemCandidateDigest,
                bytes: t5cEcosystemCandidateArtifactBytes({
                  ...ecosystem.identity,
                  module: ecosystem.module,
                }),
              },
              { id: ecosystem.module.hash, bytes: ecosystem.module.bytes },
              { id: ecosystem.library.hash, bytes: ecosystem.library.bytes },
            ]),
        { id: hashCanonicalId("b3:", BROWSER), bytes: BROWSER },
        { id: hashCanonicalId("b3:", SERVING), bytes: SERVING },
      ]);
      return Object.freeze({
        revision: 4 as const,
        head: occurrence.head,
        sourceManifestId: occurrence.sourceManifestId,
        projectAssetManifestId: occurrence.projectAssetManifestId,
        content: Object.freeze({
          kind: "install-required" as const,
          expectedWorkspaceRevision: null,
        }),
        normalizedProjectRevisionId: occurrence.normalizedProjectRevisionId,
        sourceTarget,
        clientArtifactId: client.compilerExecutionId,
        libraryModuleIds: client.cold === undefined ? [] : [client.cold.hash as `b3:${string}`],
        serverArtifactId: owned.server.artifactAuthorityId,
        ...(prepared.ecosystem === undefined ? {} : { ecosystem: prepared.ecosystem }),
        ...(prepared.style === undefined
          ? {}
          : {
              style: Object.freeze({
                acceptedStyleStateId: prepared.style.acceptedStyleStateId,
                styleArtifactId: prepared.style.artifactId,
              }),
            }),
        browserShellRuntimeId: hashCanonicalId("b3:", BROWSER),
        servingContractId: hashCanonicalId("b3:", SERVING),
      });
    },
    artifacts: ({ prepared }: Parameters<FinalProjectDeliveryBuilderV1["artifacts"]>[0]) =>
      artifacts.get(prepared.preparedId)!,
  });
  const policy: FinalAuthoringPolicyAuthorityV1 = Object.freeze({
    revision: 1,
    gateRuleEpoch: "gate-rules/relink/1",
    policyContextId: hashCanonicalId("b3:", E.encode("relink-policy")),
    evaluate: () => Object.freeze({ outcome: "allow" as const }),
  });
  const coordinator = createProjectAuthoring({
    history: history as never,
    preparation,
    policy,
    delivery,
  });
  const authoring = createProjectAuthoringSessionFifo().bindProjectAuthoring(coordinator);
  const signal = new AbortController().signal;
  const snapshot = () => {
    const accepted = history.accepted()!;
    return Object.freeze({
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      },
      head: accepted.head,
      derivationContextId: accepted.derivationAuthority.derivationContextId,
    });
  };
  /** The accepted roster under the serving authorities: the context a relink keeps. */
  const servingContext = (base = baseContext(client, ssr)) => installedChecker.select(base).context;
  const ready = async (request: FinalProjectAuthoringRequestV1) => {
    const assessed = await observeWork(() => authoring.assess(request, signal));
    if (assessed.value.kind !== "ready") throw new Error(JSON.stringify(assessed.value));
    return { candidate: assessed.value.candidate, counts: assessed.counts };
  };
  const commit = async (candidate: ProjectAuthoringCandidateV2) => {
    const committed = await authoring.commit(candidate, undefined, signal, "agent");
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const intent = committed.accepted.deliveryIntentId;
    if (intent !== undefined) {
      await history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: intent,
      });
    }
    return committed.accepted;
  };
  const relink = (
    libraryChange?: readonly ("helm" | "catalog")[],
  ): FinalProjectAuthoringRequestV1 =>
    Object.freeze({
      kind: "project-relink" as const,
      snapshot: snapshot(),
      derivationContext: servingContext(),
      ...(libraryChange === undefined ? {} : { libraryChange }),
    });
  return {
    history,
    installedChecker,
    preparation,
    authoring,
    signal,
    /** An upgrade prepares on its own cold core; the host recovers the accepted basis after it. */
    async recover() {
      const recovered = await coordinator.recoverAccepted(
        {
          snapshot: snapshot(),
          derivationContext: servingContext(),
          reason: "accepted-facts-missing",
        },
        signal,
      );
      expect(recovered.outcome).toMatchObject({ kind: "recovered" });
    },
    snapshot,
    servingContext,
    ready,
    commit,
    relink,
    use(name: keyof PartitionNames) {
      link = partitions[name];
    },
    abandon: (candidate: ProjectAuthoringCandidateV2) =>
      abandonProjectAuthoringAttemptV1(authoring, candidate),
    openingContext: installedChecker.select(baseContext(client, ssr)).context,
  };
}

/**
 * Every recorded value of a prepared candidate except the transition: its change id, the change
 * seeds and impact (and the fact snapshot id that hashes them), and the style accumulator's
 * predecessor. Admitted state and publication must be equal.
 */
async function record(handoff: PreparedRevisionHandoffV1, candidate: ProjectAuthoringCandidateV2) {
  const owned = handoff.facts.ownerOutputs;
  const client = await materializeClientRevisionPublicationOwnerV1(owned.client);
  const hex = (bytes: Uint8Array) => hashCanonicalId("b3:", bytes);
  const {
    input: _input,
    preparedId: _preparedId,
    correspondence: _correspondence,
    ...rest
  } = candidate.prepared;
  const {
    changedSeedRoot: _seed,
    affectedClosureRoot: _closure,
    impactReportId: _impact,
    projectFactSnapshotId: _snapshot,
    ...semanticFacts
  } = rest.semanticFacts;
  const {
    acceptedAccumulatorId: _accumulator,
    accumulatorReset: _reset,
    candidateAdditions: _additions,
    ...style
  } = rest.style!;
  const prepared = { ...rest, semanticFacts, style };
  return {
    prepared,
    acceptedRevisionId: candidate.occurrence.acceptedRevisionId,
    publication: {
      cold: client.cold?.hash,
      dynamic: client.dynamicModules.map((module) => module.hash),
      ui: client.uiBrowserModules?.map((module) => module.hash),
      library: client.library.hash,
      ecosystem: client.ecosystem?.hash,
      interpretedRecord:
        client.interpreted === undefined ? undefined : hex(client.interpreted.prepared.recordBytes),
      interpretedUnits:
        client.interpreted === undefined
          ? undefined
          : [...client.interpreted.prepared.units.entries()].map(([path, unit]) => [
              path,
              hex(unit.bytes),
            ]),
      server: owned.server.artifactAuthorityId,
      serverBytes: hex(owned.server.artifactBytes),
      clientArtifact: owned.client.artifactAuthorityId,
    },
  };
}

/** The SSR island projection's link: its own subset of the client link's roster. */
const islandLink = (published: Awaited<ReturnType<typeof record>>["publication"]) =>
  published.ui?.find(
    (hash, index) =>
      index > 0 &&
      hash !== published.cold &&
      hash !== published.library &&
      !published.dynamic.includes(hash),
  );

/**
 * A Helm edit moves one root (the island's `@kobalte/core/button`). A catalog edit changes the
 * partition's core group: every root the sources import, the installed library ids behind them and
 * a shared core module. The style authority stays, so both keep the context.
 */
const SWAPS = [
  {
    name: "helm edit",
    opening: "a",
    moved: "b",
    change: "helm",
    title: "Helm library updated",
    issued: { interpreter: 0, esm: 1 },
  },
  {
    name: "catalog edit",
    opening: "catalogBefore",
    moved: "catalogAfter",
    change: "catalog",
    title: "Catalog library updated",
    issued: { interpreter: 1, esm: 4 },
  },
] as const;

describe.each([
  ["interpreter", false],
  ["esm", false],
  ["esm", true],
] as const)("relink successor (%s client, ssr %s)", (client, ssr) => {
  test.each(SWAPS)(
    "$name: records what the cold upgrade records, keeps facts, checker, style and server warm, and titles a library revision",
    async (swap) => {
      const root = mkdtempSync(join(tmpdir(), `karst-relink-${client}-`));
      try {
        const h = await harness(root, client, ssr, swap.opening);
        // The compile job cache is process-wide: an earlier case would otherwise decide what reuses.
        resetChunkScanCachesForTests();
        const opening = await h.ready({
          kind: "project-opening",
          source: source(),
          assets: { revision: 1, assets: [] },
          derivationContext: h.openingContext,
        });
        const openingRecord = await record(
          h.preparation.preparedHandoff(opening.candidate.prepared)!,
          opening.candidate,
        );
        const opened = await h.commit(opening.candidate);
        expect(opened.ecosystem).toBeDefined();

        // The swap: same context, another partition.
        h.use(swap.moved);
        expect(h.servingContext().id).toBe(opened.derivationAuthority.derivationContextId);
        const relinked = await h.ready(h.relink([swap.change]));
        const relinkWork = relinked.candidate.work.preparation[0]!;
        const relinkRecord = await record(
          h.preparation.preparedHandoff(relinked.candidate.prepared)!,
          relinked.candidate,
        );
        expect(relinked.candidate.libraryChange).toEqual([swap.change]);
        // Warm: no cold facts, no checker restart, warm style, server parts reused.
        expect(relinkWork.mode).toBe("warm");
        expect(relinkWork.incrementalOwners?.complete).toBe("relink");
        expect(relinkWork.incrementalStyle).toBeDefined();
        expect(relinkWork.installedChecker?.startups).toEqual([]);
        expect(relinked.counts.get("gate.complete-owners.relink")).toBe(1);
        for (const retention of ["server-analysis", "server-emission"]) {
          expect(relinked.counts.get(`service.${retention}.modules.reused`) ?? 0).toBeGreaterThan(
            0,
          );
          expect(relinked.counts.get(`service.${retention}.modules.cold`) ?? 0).toBe(0);
          expect(relinked.counts.get(`service.${retention}.modules.rederived`) ?? 0).toBe(0);
        }
        expect(relinked.candidate.prepared.ecosystem?.ecosystemModuleHash).not.toBe(
          opened.ecosystem?.ecosystemModuleHash,
        );
        expect(relinked.candidate.prepared.derivationContextId).toBe(
          opened.derivationAuthority.derivationContextId,
        );
        // Only the compile jobs that read a moved root URL compile again, counted from an emptied
        // job cache at the opening. A Helm edit moves the island's root: the island's job (ESM; its
        // client projection under SSR). A catalog edit moves every root the sources import: under
        // ESM the island, `main`, the server-function stub in `data.ts` and the native router query
        // stub read one; interpreted units name no root URL, so only the native query stub, which
        // is compiled under both executors and reads the router root, compiles again.
        const jobs = (counts: ReadonlyMap<string, number>) => ({
          declarations: counts.get("client-executor.compile-jobs.declarations") ?? 0,
          issued: counts.get("client-executor.compile-jobs.issued") ?? 0,
          reused: counts.get("client-executor.compile-jobs.reused") ?? 0,
        });
        const relinkJobs = jobs(relinked.counts);
        expect(relinkJobs.issued).toBe(swap.issued[client]);
        expect(relinkJobs.reused).toBe(relinkJobs.declarations - relinkJobs.issued);
        expect(relinkRecord.publication.ecosystem).not.toBe(openingRecord.publication.ecosystem);
        if (ssr) {
          // The island projection links its own roster; the relink replaces it with the client link.
          expect(islandLink(relinkRecord.publication)).toBeDefined();
          expect(islandLink(relinkRecord.publication)).not.toBe(relinkRecord.publication.ecosystem);
          expect(islandLink(relinkRecord.publication)).not.toBe(
            islandLink(openingRecord.publication),
          );
        }
        expect((await h.abandon(relinked.candidate)).kind).toBe("released");

        // The cold reference: the same source under the same authorities, compiled from scratch.
        resetChunkScanCachesForTests();
        const loaded = await h.history.loadAcceptedRevision(opened);
        if (loaded.kind !== "loaded") throw new Error(loaded.kind);
        const upgraded = await h.ready({
          kind: "project-upgrade",
          snapshot: h.snapshot(),
          source: loaded.material.source,
          assets: loaded.material.assets,
          derivationContext: h.servingContext(),
        });
        const upgradeWork = upgraded.candidate.work.preparation[0]!;
        expect(upgradeWork.mode).toBe("cold");
        expect(upgradeWork.installedChecker?.startups.length).toBe(1);
        expect(jobs(upgraded.counts)).toEqual({
          declarations: relinkJobs.declarations,
          issued: relinkJobs.declarations,
          reused: 0,
        });
        expect(relinkRecord).toEqual(
          await record(
            h.preparation.preparedHandoff(upgraded.candidate.prepared)!,
            upgraded.candidate,
          ),
        );
        const atB = await h.commit(upgraded.candidate);
        await h.recover();

        // A relink back to partition `a` commits as a library revision and links what the opening linked.
        h.use(swap.opening);
        const back = await h.ready(h.relink([swap.change]));
        const accepted = await h.commit(back.candidate);
        expect(accepted.head.seq).toBe(atB.head.seq + 1);
        expect(accepted.ecosystem).toEqual(opened.ecosystem);
        expect(accepted.derivationAuthority).toEqual(opened.derivationAuthority);
        expect(accepted.sourceManifestId).toBe(opened.sourceManifestId);
        const page = await h.history.readHistoryPage({ limit: 1 });
        expect(page.entries[0]?.annotation.title).toBe(swap.title);

        // The relinked revision is a warm basis for an ordinary edit.
        const prior = source().files.find((file) => file.path === "app/label.ts")!;
        const edit = await h.ready({
          kind: "project-source",
          derivationContext: h.servingContext(),
          change: {
            kind: "source-change",
            version: 1,
            basis: h.snapshot(),
            changes: [
              {
                operation: "replace-source-unit",
                path: prior.path,
                expectedContentHash: await sourceContentHash(prior.bytes),
                source: E.encode(label("total")),
              },
            ],
          },
        });
        expect(edit.candidate.work.preparation[0]?.mode).toBe("warm");
        await h.commit(edit.candidate);

        // A relink under another context is refused; the swap admits it as an upgrade.
        const refused = await h.authoring.assess(
          {
            kind: "project-relink",
            snapshot: h.snapshot(),
            derivationContext: h.servingContext(baseContext(client, ssr, "v2")),
          },
          h.signal,
        );
        expect(refused).toMatchObject({
          kind: "refused",
          stage: "preparation",
          diagnostics: [{ message: expect.stringContaining("relink derivation context differs") }],
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
