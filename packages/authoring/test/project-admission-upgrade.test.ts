import { SolidCatalogSurface } from "../src/solid-catalog-surface.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import ts from "@typescript/typescript6";
import { hashCanonicalId } from "@karst/crypto";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { sourceContentHash } from "@karst/nf-transform";
import type { FinalProjectHeadRefV2 } from "@karst/atlas";
import { SqliteAcceptedHistoryStore } from "../src/accepted-project-history/sqlite-store.js";
import {
  createAcceptedProjectHistory,
  createAcceptedHistoryPreparationAdaptersV1,
} from "../src/accepted-project-history/history.js";
import {
  artifactAuthorityIdsOfFactsV1,
  createProjectRevisionPreparer,
} from "../src/project-revision-preparer-join.js";
import {
  createProjectAdmissionGate,
  type GateAssessmentBasisV1,
} from "../src/project-admission-gate.js";
import { bindProjectChange } from "../src/project-authoring-contracts.js";
import { createProjectAuthoring } from "../src/project-authoring.js";
import { createProjectAnalysisCacheOwnerV1 } from "../src/project-analysis-cache.js";
import type { ColdFactProvider } from "../src/project-revision-preparer.js";
import type { AcceptedProjectRevisionV3 } from "../src/project-revision-values.js";
import { acceptedAdmissionProofV3 } from "../src/project-revision-codecs.js";
import { projectStylePublicationV1 } from "../src/project-style-publication.js";
import type { NativeReconciliationRequest } from "../src/project-authoring-input.js";
import { savedWorkspaceContentIdV2 } from "../src/project-preparation-foundation.js";
import {
  affectedExecutionOwnersFor,
  context,
  checkerSelectionOwner,
  executionOwnersFor,
  t3jNativeRecoveryRequest,
  t3jProjectSource,
  t3jStyleProvider,
  t5cEcosystemCandidateArtifactBytes,
  twoPhaseOwnersV1,
  useInstalledCheckerFixture,
} from "./project-preparation-fixture.js";

useInstalledCheckerFixture();

const dependency = (path: string, text: string) =>
  Object.freeze({ path, kind: "dependency" as const, bytes: new TextEncoder().encode(text) });
const packageJson = dependency("package.json", '{\r\n  "dependencies": { "karst": "1.0.0" }\r\n}');

/** A committed opening under context A, with the gate, commit and settlement around it. */
async function openedProject(root: string) {
  const store = SqliteAcceptedHistoryStore.create(join(root, "history"), {
    sessionId: "gate-upgrade",
    walEpoch: "epoch",
    mode: "offline",
  });
  const history = createAcceptedProjectHistory({ store });
  const signal = new AbortController().signal;
  expect((await history.recover()).kind).toBe("recovered");
  const adapters = createAcceptedHistoryPreparationAdaptersV1(history);
  /** While set, the preparer reads the accepted revision through it. */
  let acceptedView:
    | ((accepted: AcceptedProjectRevisionV3) => AcceptedProjectRevisionV3)
    | undefined;
  const facts: ColdFactProvider = Object.freeze({
    ...adapters.facts,
    accepted: () => {
      const accepted = adapters.facts.accepted();
      return accepted === null || acceptedView === undefined ? accepted : acceptedView(accepted);
    },
  });
  const cache = createProjectAnalysisCacheOwnerV1();
  /** While set, pinning a decoded fact entry throws: a retention failure after its guards. */
  let failFactPins = false;
  const analysisCache: typeof cache = Object.freeze({
    ...cache,
    pin(key: string) {
      if (failFactPins && key.startsWith("decoded-fact\0")) throw new Error("pin failed");
      cache.pin(key);
    },
  });
  const installedChecker = checkerSelectionOwner();
  const style = t3jStyleProvider();
  const nextHead = (projectId: FinalProjectHeadRefV2["projectId"]): FinalProjectHeadRefV2 => ({
    sessionId: "gate-upgrade",
    walEpoch: "epoch",
    seq: (history.accepted()?.head.seq ?? -1) + 1,
    projectId,
  });
  const preparation = createProjectRevisionPreparer({
    facts,
    analysisCache,
    installedChecker: installedChecker.backendSelector,
    solidCatalog: SolidCatalogSurface.open(),
    style: style.provider,
    recovery: adapters.recovery,
    owners: twoPhaseOwnersV1({
      async prepare(facts) {
        return {
          kind: "prepared",
          owners: await executionOwnersFor(facts, {
            installedChecker,
            authoredSiteHead: nextHead(facts.normalized.revision.normalizedProjectRevisionId),
          }),
        };
      },
      async prepareAccepted(facts, authoredSiteHead) {
        return {
          kind: "prepared",
          owners: await executionOwnersFor(facts, { installedChecker, authoredSiteHead }),
        };
      },
      async prepareAffected(request) {
        return affectedExecutionOwnersFor(request, {
          authoredSiteHead: nextHead(
            request.prospective.normalized.revision.normalizedProjectRevisionId,
          ),
        });
      },
    }),
  });
  const policy = {
    revision: 1 as const,
    gateRuleEpoch: "gate/upgrade/1",
    policyContextId: hashCanonicalId("b3:", new TextEncoder().encode("upgrade-policy")),
    evaluate: () => ({ outcome: "allow" as const }),
  };
  const gate = createProjectAdmissionGate({ preparation, policy });
  async function assess(
    request: Parameters<typeof preparation.preparer.prepare>[0],
    basis: GateAssessmentBasisV1,
  ) {
    const attempt = await preparation.preparer.prepare(request, signal);
    if (attempt.outcome.kind !== "prepared") throw new Error(JSON.stringify(attempt.outcome));
    const revision = attempt.outcome.revision;
    const handoff = preparation.preparedHandoff(revision)!;
    const projected = await history.projectOccurrence(revision.occurrenceRequest, signal);
    if (projected.kind !== "projected") throw new Error(JSON.stringify(projected));
    const assessed = await gate.assess(
      revision,
      projected.occurrence,
      basis,
      {
        revision: 1,
        gateRuleEpoch: policy.gateRuleEpoch,
        policyContextId: policy.policyContextId,
      },
      signal,
    );
    if (assessed.kind !== "allow") throw new Error(JSON.stringify(assessed));
    return { revision, handoff, occurrence: projected.occurrence, assessed };
  }
  async function commit(value: Awaited<ReturnType<typeof assess>>) {
    const { revision, handoff, occurrence, assessed } = value;
    const authoredSiteAttempt = preparation.authoredSiteAttempt(revision, occurrence)!;
    const ecosystem = handoff.facts.ownerOutputs.client.ecosystem!;
    const committed = await history.commit(
      {
        occurrenceRequest: revision.occurrenceRequest,
        occurrence,
        prepared: revision,
        normalized: handoff.facts.normalized,
        assessment: assessed.assessment,
        admission: acceptedAdmissionProofV3({
          revision: 3,
          preparedRevisionId: revision.preparedId,
          assessment: {
            kind: "admission-assessment",
            admissionAssessmentId: assessed.assessment.assessmentId,
          },
        }),
        artifactAuthority: artifactAuthorityIdsOfFactsV1(handoff.facts),
        authoredSiteAttempt,
        sidecars: [
          {
            kind: "artifact",
            id: ecosystem.identity.ecosystemCandidateDigest,
            bytes: t5cEcosystemCandidateArtifactBytes({
              ...ecosystem.identity,
              module: ecosystem.module,
            }),
          },
          { kind: "artifact", id: ecosystem.module.hash, bytes: ecosystem.module.bytes },
          { kind: "artifact", id: ecosystem.library.hash, bytes: ecosystem.library.bytes },
        ],
        ...(handoff.style === null
          ? {}
          : { stylePublication: projectStylePublicationV1(handoff.style).publication }),
        origin: "agent",
      },
      signal,
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const loadedStyle = await adapters.recovery.loadStyle(committed.accepted, signal);
    if (loadedStyle.kind === "loaded") style.setAccepted(loadedStyle.material);
    expect(
      await preparation.settlement.settle(revision, {
        kind: "committed",
        preparedRevisionId: revision.preparedId,
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
      }),
    ).toMatchObject({ kind: "settled" });
    return committed.accepted;
  }
  const authored = t3jProjectSource();
  const source = {
    ...authored,
    dependencies: [packageJson, dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\n")],
  };
  const assets = { revision: 1 as const, assets: [] };
  const opening = await assess(
    {
      kind: "project-opening",
      source,
      assets,
      derivationContext: installedChecker.select(context()).context,
    },
    { kind: "opening" },
  );
  const previous = await commit(opening);
  return {
    history,
    adapters,
    analysisCache,
    preparation,
    installedChecker,
    assess,
    commit,
    signal,
    source,
    authored,
    assets,
    previous,
    setAcceptedView(view: typeof acceptedView) {
      acceptedView = view;
    },
    setFailFactPins(fail: boolean) {
      failFactPins = fail;
    },
  };
}

/**
 * An opening under context A, then a committed dependency upgrade under context B: a release
 * upgrade, or with `startupConfiguration` the upgrade a start admits for a changed configuration.
 * With `refuseRetention` the preparer's retention guards see a foreign correspondence at its commit.
 */
async function upgradedProject(
  root: string,
  options: { readonly startupConfiguration?: true; readonly refuseRetention?: true } = {},
) {
  const opened = await openedProject(root);
  const { history, adapters, preparation, installedChecker, assess, commit, signal } = opened;
  const { source, authored, assets, previous } = opened;
  const upgradedLock = dependency(
    "pnpm-lock.yaml",
    "lockfileVersion: '9.0'\npackages: { karst: {} }\n",
  );
  const upgradedSource = { ...authored, dependencies: [packageJson, upgradedLock] };
  const derivationContext = installedChecker.select(context(2)).context;
  const upgrade = await assess(
    {
      kind: "project-upgrade",
      snapshot: {
        revision: 3,
        accepted: previous,
        head: previous.head,
        derivationContextId: previous.derivationAuthority.derivationContextId,
      },
      source: upgradedSource,
      assets,
      derivationContext,
      ...(options.startupConfiguration === undefined ? {} : { startupConfiguration: true }),
    },
    { kind: "accepted", acceptedRevisionId: previous.acceptedRevisionId },
  );
  expect(upgrade.revision.input).toMatchObject({
    kind: "project-change",
    changeKind: "dependency",
  });
  expect(upgrade.handoff.fullSuccessorCensus).toBe(true);
  if (options.refuseRetention === true) opened.setAcceptedView(foreignCorrespondence(previous));
  let committed: AcceptedProjectRevisionV3 | undefined;
  const counts = await retainedFactCounts(async () => {
    committed = await commit(upgrade);
  });
  opened.setAcceptedView(undefined);
  const upgraded = committed!;
  expect(history.accepted()?.acceptedRevisionId).toBe(upgraded.acceptedRevisionId);
  expect(upgraded.head.seq).toBe(previous.head.seq + 1);
  expect(upgraded.derivationAuthority.derivationContextId).toBe(derivationContext.id);
  expect(upgraded.sourceManifestId).not.toBe(previous.sourceManifestId);
  const readDependencies = async (reader: typeof history) => {
    const read = await reader.readSourcePaths(upgraded, ["package.json", "pnpm-lock.yaml"]);
    if (read.kind !== "loaded") throw new Error(JSON.stringify(read));
    return read.files.map((file) => [file.path, [...file.bytes]]);
  };
  const expectedDependencies = [packageJson, upgradedLock].map((file) => [
    file.path,
    [...file.bytes],
  ]);
  expect(await readDependencies(history)).toEqual(expectedDependencies);
  return {
    opened,
    counts,
    history,
    adapters,
    preparation,
    assess,
    signal,
    source,
    authored,
    assets,
    previous,
    upgraded,
    derivationContext,
    expectedDependencies,
    readDependencies,
  };
}

test("default upgrade commits its dependency change through history closure and admits the following successor", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-gate-upgrade-"));
  let open: Awaited<ReturnType<typeof upgradedProject>>["history"] | undefined;
  try {
    const {
      opened,
      counts,
      history,
      preparation,
      assess,
      signal,
      source,
      authored,
      upgraded,
      derivationContext,
      expectedDependencies,
      readDependencies,
    } = await upgradedProject(root);
    open = history;
    // A release upgrade keeps no facts in the ordinary core, so the explicit recovery that proves
    // its head (`project-upgrade.ts`) derives them: a save before it needs recovery.
    expect(counts).toEqual({ dropped: 0, failed: 0 });
    const early = await preparation.preparer.prepare(
      await requestsUnder(opened, 2).save(upgraded, 1, 2),
      signal,
    );
    expect(early.outcome).toEqual({ kind: "cold-required", reason: "accepted-facts-missing" });
    const recovered = await preparation.preparer.recover(
      {
        kind: "accepted-revision",
        acceptedRevision: upgraded,
        derivationContext,
      },
      "accepted-facts-missing",
      signal,
    );
    expect(recovered.outcome, JSON.stringify(recovered.outcome)).toMatchObject({
      kind: "recovered",
    });
    const main = source.files.find((file) => file.path === "app/main.tsx")!;
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: upgraded.acceptedRevisionId,
        acceptedRecordId: upgraded.acceptedRecordId,
      },
      head: upgraded.head,
      derivationContextId: derivationContext.id,
    };
    const successor = await assess(
      {
        kind: "project-source",
        derivationContext,
        change: bindProjectChange(
          {
            kind: "source-change",
            version: 1,
            basis: snapshot,
            changes: [
              {
                operation: "replace-source-unit",
                path: main.path,
                expectedContentHash: await sourceContentHash(main.bytes),
                source: t3jProjectSource(2).files.find((file) => file.path === main.path)!.bytes,
              },
            ],
          },
          snapshot,
        ),
      },
      { kind: "accepted", acceptedRevisionId: upgraded.acceptedRevisionId },
    );
    expect(successor.handoff.fullSuccessorCensus).not.toBe(true);
    expect(
      await preparation.settlement.settle(successor.revision, {
        kind: "not-committed",
        preparedRevisionId: successor.revision.preparedId,
      }),
    ).toMatchObject({ kind: "settled" });

    // The committed dependency revision reads back with exact bytes after recovery.
    await history.close();
    open = createAcceptedProjectHistory({
      store: SqliteAcceptedHistoryStore.open(join(root, "history")),
    });
    expect((await open.recover()).kind).toBe("recovered");
    expect(open.accepted()?.acceptedRevisionId).toBe(upgraded.acceptedRevisionId);
    const reloaded = await open.loadAcceptedRevision(upgraded);
    if (reloaded.kind !== "loaded") throw new Error(JSON.stringify(reloaded));
    expect(reloaded.material.source.files.map((file) => file.path)).toEqual(
      authored.files.map((file) => file.path).sort(),
    );
    expect(
      reloaded.material.source.dependencies!.map((file) => [file.path, [...file.bytes]]),
    ).toEqual(expectedDependencies);
    expect(await readDependencies(open)).toEqual(expectedDependencies);
  } finally {
    await open?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test("restart recovery of a native save spans an upgrade without restaging the earlier-context floor", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-gate-upgrade-native-"));
  let open: Awaited<ReturnType<typeof upgradedProject>>["history"] | undefined;
  try {
    const { history, adapters, preparation, signal, previous, upgraded, derivationContext } =
      await upgradedProject(root);
    open = history;
    expect(previous.derivationAuthority.derivationContextId).not.toBe(derivationContext.id);
    const material = async (accepted: typeof previous) => {
      const loaded = await adapters.facts.loadAccepted({ kind: "accepted-revision", accepted });
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      return loaded.material;
    };
    // The folder was acknowledged at the opening; the upgrade landed while it stayed unchanged.
    const basis = await t3jNativeRecoveryRequest(
      { accepted: previous, material: await material(previous) },
      { accepted: upgraded, material: await material(upgraded) },
      derivationContext,
    );
    const edited = t3jProjectSource(2).files;
    const sources = await Promise.all(
      edited.map(async (file) => ({
        canonicalPath: file.path,
        contentHash: await sourceContentHash(file.bytes),
        bytes: file.bytes,
        scriptSnapshot: ts.ScriptSnapshot.fromString(new TextDecoder().decode(file.bytes)),
      })),
    );
    const workspace = {
      ...basis.workspaceRevision.ref,
      generation: 2,
      contentId: savedWorkspaceContentIdV2(
        sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
        [],
      ),
    };
    const request = {
      ...basis,
      workspaceRevision: { ...basis.workspaceRevision, ref: workspace, sources },
      candidateKey: { ...basis.candidateKey, workspace },
      sourceObservation: {
        kind: "newer-saved-revision",
        workspace,
        acknowledgementRevision: basis.contentAcknowledgement.workspace,
        proof: { adapter: "test", cursor: "2" },
      },
    } as unknown as NativeReconciliationRequest;

    const recovered = await preparation.preparer.recover(
      { kind: "native-reconciliation", request },
      "acknowledged-content-facts-missing",
      signal,
    );
    expect(recovered.outcome, JSON.stringify(recovered.outcome)).toMatchObject({
      kind: "recovered",
      facts: {
        kind: "native-reconciliation",
        acceptedFacts: { derivationContextId: derivationContext.id },
        acknowledgedContentFacts: { derivationContextId: derivationContext.id },
      },
    });
    const prepared = await preparation.preparer.prepare(request, signal);
    expect(prepared.outcome, JSON.stringify(prepared.outcome)).toMatchObject({ kind: "prepared" });
    if (prepared.outcome.kind !== "prepared") return;
    expect(prepared.outcome.revision.derivationContextId).toBe(derivationContext.id);
    const main = preparation
      .preparedHandoff(prepared.outcome.revision)!
      .facts.source.source.files.find((file) => file.path === "app/main.tsx")!;
    expect(new TextDecoder().decode(main.bytes)).toBe(
      new TextDecoder().decode(edited.find((file) => file.path === "app/main.tsx")!.bytes),
    );
    expect(
      await preparation.settlement.settle(prepared.outcome.revision, {
        kind: "not-committed",
        preparedRevisionId: prepared.outcome.revision.preparedId,
      }),
    ).toMatchObject({ kind: "settled" });
  } finally {
    await open?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

/**
 * The `gate.restore-facts.*` counters, for a restore or a startup configuration upgrade, while
 * `run` runs.
 */
async function retainedFactCounts(run: () => Promise<void>) {
  const global = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
  const prior = global.__karstWorkSinkV1;
  const counts = { dropped: 0, failed: 0 };
  global.__karstWorkSinkV1 = {
    count(counter, amount) {
      if (counter === "gate.restore-facts.dropped") counts.dropped += amount;
      if (counter === "gate.restore-facts.failed") counts.failed += amount;
    },
    span() {},
    mark() {},
  };
  try {
    await run();
  } finally {
    if (prior === undefined) delete global.__karstWorkSinkV1;
    else global.__karstWorkSinkV1 = prior;
  }
  return counts;
}

/**
 * A view of every head after `previous` whose correspondence differs from the prepared one, so the
 * core's roots guard refuses its facts; every check before it (settlement, the upgrade owner) still
 * agrees.
 */
function foreignCorrespondence(previous: AcceptedProjectRevisionV3) {
  return (accepted: AcceptedProjectRevisionV3): AcceptedProjectRevisionV3 =>
    accepted.acceptedRevisionId === previous.acceptedRevisionId
      ? accepted
      : {
          ...accepted,
          authoredSites: {
            ...accepted.authoredSites,
            correspondenceId:
              `${accepted.authoredSites.correspondenceId}-other` as typeof accepted.authoredSites.correspondenceId,
          },
        };
}

type OpenedProject = Awaited<ReturnType<typeof openedProject>>;

/** Runs `body` over a fresh opened project and removes it afterwards. */
async function withOpenedProject(
  prefix: string,
  body: (opened: OpenedProject) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  let history: OpenedProject["history"] | undefined;
  try {
    const opened = await openedProject(root);
    history = opened.history;
    await body(opened);
  } finally {
    await history?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** Restores of `t3jProjectSource(n)` and saves of `app/main.tsx`, under `context(contextSeed)`. */
function requestsUnder(opened: OpenedProject, contextSeed = 1) {
  const { installedChecker, source, assets } = opened;
  const derivationContext = installedChecker.select(context(contextSeed)).context;
  const main = (value: number) =>
    t3jProjectSource(value).files.find((file) => file.path === "app/main.tsx")!.bytes;
  const basisOf = (accepted: AcceptedProjectRevisionV3) =>
    ({ kind: "accepted", acceptedRevisionId: accepted.acceptedRevisionId }) as const;
  const restore = (basis: AcceptedProjectRevisionV3, value: number) => ({
    kind: "project-restore" as const,
    snapshot: {
      revision: 3 as const,
      accepted: basis,
      head: basis.head,
      derivationContextId: basis.derivationAuthority.derivationContextId,
    },
    source: { ...t3jProjectSource(value), dependencies: source.dependencies },
    assets,
    derivationContext,
  });
  const save = async (accepted: AcceptedProjectRevisionV3, from: number, to: number) => {
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      },
      head: accepted.head,
      derivationContextId: derivationContext.id,
    };
    return {
      kind: "project-source" as const,
      derivationContext,
      change: bindProjectChange(
        {
          kind: "source-change",
          version: 1,
          basis: snapshot,
          changes: [
            {
              operation: "replace-source-unit",
              path: "app/main.tsx",
              expectedContentHash: await sourceContentHash(main(from)),
              source: main(to),
            },
          ],
        },
        snapshot,
      ),
    };
  };
  return {
    derivationContext,
    restore,
    save,
    /** Assesses and commits a restore of `t3jProjectSource(value)` over `basis`. */
    async commitRestore(basis: AcceptedProjectRevisionV3, value: number) {
      return opened.commit(await opened.assess(restore(basis, value), basisOf(basis)));
    },
    /** Assesses and commits a save of `app/main.tsx` over `basis`. */
    async commitSave(basis: AcceptedProjectRevisionV3, from: number, to: number) {
      return opened.commit(await opened.assess(await save(basis, from, to), basisOf(basis)));
    },
    /** Prepares a save over `basis`, which must be warm, and releases it. */
    async expectWarmSave(basis: AcceptedProjectRevisionV3, from: number, to: number) {
      const next = await opened.preparation.preparer.prepare(
        await save(basis, from, to),
        opened.signal,
      );
      expect(next.outcome, JSON.stringify(next.outcome)).toMatchObject({ kind: "prepared" });
      expect(next.work.mode).toBe("warm");
      if (next.outcome.kind !== "prepared") return;
      expect(
        await opened.preparation.settlement.settle(next.outcome.revision, {
          kind: "not-committed",
          preparedRevisionId: next.outcome.revision.preparedId,
        }),
      ).toMatchObject({ kind: "settled" });
    },
    /** A save over `basis` first needs recovery; after it, it prepares. */
    async expectRecoveringSave(basis: AcceptedProjectRevisionV3, from: number, to: number) {
      const { preparation, signal } = opened;
      const request = await save(basis, from, to);
      const cold = await preparation.preparer.prepare(request, signal);
      expect(cold.outcome).toEqual({ kind: "cold-required", reason: "accepted-facts-missing" });
      const recovered = await preparation.preparer.recover(
        { kind: "accepted-revision", acceptedRevision: basis, derivationContext },
        "accepted-facts-missing",
        signal,
      );
      expect(recovered.outcome, JSON.stringify(recovered.outcome)).toMatchObject({
        kind: "recovered",
      });
      const next = await preparation.preparer.prepare(request, signal);
      expect(next.outcome, JSON.stringify(next.outcome)).toMatchObject({ kind: "prepared" });
      if (next.outcome.kind !== "prepared") return;
      expect(
        await preparation.settlement.settle(next.outcome.revision, {
          kind: "not-committed",
          preparedRevisionId: next.outcome.revision.preparedId,
        }),
      ).toMatchObject({ kind: "settled" });
    },
  };
}

describe("restore facts", () => {
  test("a committed restore keeps its facts, so the next save prepares warm without recovery", async () => {
    await withOpenedProject("karst-gate-restore-kept-", async (opened) => {
      const { analysisCache, previous } = opened;
      const { commitRestore, expectWarmSave } = requestsUnder(opened);
      // One pinned entry: the opening's facts as the core's head.
      const pinned = analysisCache.status().pinnedEntries;
      let restored: AcceptedProjectRevisionV3 | undefined;
      expect(
        await retainedFactCounts(async () => {
          restored = await commitRestore(previous, 2);
        }),
      ).toEqual({ dropped: 0, failed: 0 });
      expect(restored!.head.seq).toBe(previous.head.seq + 1);
      // The restore's facts are pinned at commit; the opening's stay pinned until the retention
      // settles (after serving, in a runtime).
      expect(analysisCache.status().pinnedEntries).toBe(pinned + 1);
      opened.preparation.settleAcceptedRetention();
      // The lease was consumed: the restore's facts replace the opening's as the one pinned head.
      expect(analysisCache.status().pinnedEntries).toBe(pinned);
      await expectWarmSave(restored!, 2, 3);
      expect(analysisCache.status().pinnedEntries).toBe(pinned);
    });
  }, 60_000);

  test("two restores in a row keep the second's facts", async () => {
    await withOpenedProject("karst-gate-restore-twice-", async (opened) => {
      const { analysisCache, previous } = opened;
      const { commitRestore, expectWarmSave } = requestsUnder(opened);
      const pinned = analysisCache.status().pinnedEntries;
      let second: AcceptedProjectRevisionV3 | undefined;
      expect(
        await retainedFactCounts(async () => {
          second = await commitRestore(await commitRestore(previous, 2), 4);
        }),
      ).toEqual({ dropped: 0, failed: 0 });
      opened.preparation.settleAcceptedRetention();
      expect(analysisCache.status().pinnedEntries).toBe(pinned);
      await expectWarmSave(second!, 4, 5);
    });
  }, 60_000);

  test("a restore back to content an earlier head holds, after an ordinary save, keeps its facts", async () => {
    await withOpenedProject("karst-gate-restore-back-", async (opened) => {
      const { analysisCache, previous } = opened;
      const { commitRestore, commitSave, expectWarmSave } = requestsUnder(opened);
      const pinned = analysisCache.status().pinnedEntries;
      let back: AcceptedProjectRevisionV3 | undefined;
      expect(
        await retainedFactCounts(async () => {
          const restored = await commitRestore(previous, 2);
          back = await commitRestore(await commitSave(restored, 2, 3), 2);
        }),
      ).toEqual({ dropped: 0, failed: 0 });
      opened.preparation.settleAcceptedRetention();
      expect(analysisCache.status().pinnedEntries).toBe(pinned);
      await expectWarmSave(back!, 2, 3);
    });
  }, 60_000);

  test("facts the core's guards refuse are dropped and counted; the restore settles and the next save recovers", async () => {
    await withOpenedProject("karst-gate-restore-dropped-", async (opened) => {
      const { analysisCache, assess, commit, previous } = opened;
      const { restore, expectRecoveringSave } = requestsUnder(opened);
      const candidate = await assess(restore(previous, 2), {
        kind: "accepted",
        acceptedRevisionId: previous.acceptedRevisionId,
      });
      const pinned = analysisCache.status().pinnedEntries;
      opened.setAcceptedView(foreignCorrespondence(previous));
      let restored: AcceptedProjectRevisionV3 | undefined;
      const counts = await retainedFactCounts(async () => {
        restored = await commit(candidate);
      });
      opened.setAcceptedView(undefined);
      expect(counts).toEqual({ dropped: 1, failed: 0 });
      // The dropped facts hold no lease: the pinned entries are the opening's, as before.
      expect(analysisCache.status().pinnedEntries).toBe(pinned);
      await expectRecoveringSave(restored!, 2, 3);
    });
  }, 60_000);

  test("a retention that fails after its guards discards the core; the restore settles and the next save recovers", async () => {
    await withOpenedProject("karst-gate-restore-failed-", async (opened) => {
      const { assess, commit, previous } = opened;
      const { restore, expectRecoveringSave } = requestsUnder(opened);
      const candidate = await assess(restore(previous, 2), {
        kind: "accepted",
        acceptedRevisionId: previous.acceptedRevisionId,
      });
      // The guards pass and the core has already recorded the new head when the pin throws. Left
      // in place, that half-applied head would serve the next save warm.
      opened.setFailFactPins(true);
      let restored: AcceptedProjectRevisionV3 | undefined;
      const counts = await retainedFactCounts(async () => {
        restored = await commit(candidate);
      });
      opened.setFailFactPins(false);
      expect(counts).toEqual({ dropped: 0, failed: 1 });
      await expectRecoveringSave(restored!, 2, 3);
    });
  }, 60_000);

  test("a restore that is not committed leaves no lease and keeps the head's facts", async () => {
    await withOpenedProject("karst-gate-restore-released-", async (opened) => {
      const { preparation, analysisCache, signal, previous } = opened;
      const { restore, expectWarmSave } = requestsUnder(opened);
      const pinned = analysisCache.status().pinnedEntries;
      const attempt = await preparation.preparer.prepare(restore(previous, 2), signal);
      expect(attempt.outcome, JSON.stringify(attempt.outcome)).toMatchObject({ kind: "prepared" });
      if (attempt.outcome.kind !== "prepared") return;
      const { revision } = attempt.outcome;
      expect(
        await retainedFactCounts(async () => {
          expect(
            await preparation.settlement.settle(revision, {
              kind: "not-committed",
              preparedRevisionId: revision.preparedId,
            }),
          ).toMatchObject({ kind: "settled" });
        }),
      ).toEqual({ dropped: 0, failed: 0 });
      expect(analysisCache.status().pinnedEntries).toBe(pinned);
      // The opening stays the core's head: a save over it prepares warm.
      await expectWarmSave(previous, 1, 3);
    });
  }, 60_000);
});

describe("startup configuration facts", () => {
  test("a start's configuration upgrade keeps its facts, so the first save prepares warm without recovery", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-gate-startup-configuration-"));
    let history: OpenedProject["history"] | undefined;
    try {
      const upgraded = await upgradedProject(root, { startupConfiguration: true });
      history = upgraded.history;
      expect(upgraded.counts).toEqual({ dropped: 0, failed: 0 });
      await requestsUnder(upgraded.opened, 2).expectWarmSave(upgraded.upgraded, 1, 2);
    } finally {
      await history?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("a start's configuration upgrade whose facts the guards refuse is counted; the first save recovers", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-gate-startup-configuration-dropped-"));
    let history: OpenedProject["history"] | undefined;
    try {
      const upgraded = await upgradedProject(root, {
        startupConfiguration: true,
        refuseRetention: true,
      });
      history = upgraded.history;
      expect(upgraded.counts).toEqual({ dropped: 1, failed: 0 });
      await requestsUnder(upgraded.opened, 2).expectRecoveringSave(upgraded.upgraded, 1, 2);
    } finally {
      await history?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("the coordinator passes the startup configuration mark to the preparer on an upgrade only", async () => {
    await withOpenedProject("karst-gate-startup-configuration-mark-", async (opened) => {
      const { history, preparation, previous, source, assets, signal } = opened;
      const prepared: unknown[] = [];
      const authoring = createProjectAuthoring({
        history,
        preparation: {
          ...preparation,
          preparer: {
            ...preparation.preparer,
            async prepare(request) {
              prepared.push(request);
              throw new Error("stop after the request reached the preparer");
            },
          },
        },
        policy: {
          revision: 1,
          gateRuleEpoch: "gate/upgrade/1",
          policyContextId: hashCanonicalId("b3:", new TextEncoder().encode("upgrade-policy")),
          evaluate: () => ({ outcome: "allow" as const }),
        },
      });
      const { derivationContext } = requestsUnder(opened);
      const snapshot = {
        revision: 3 as const,
        accepted: {
          acceptedRevisionId: previous.acceptedRevisionId,
          acceptedRecordId: previous.acceptedRecordId,
        },
        head: previous.head,
        derivationContextId: previous.derivationAuthority.derivationContextId,
      };
      for (const kind of ["project-upgrade", "project-restore"] as const) {
        const assessed = await authoring.assess(
          { kind, snapshot, source, assets, derivationContext, startupConfiguration: true },
          signal,
        );
        expect(assessed.kind).toBe("held");
      }
      await authoring.assess(
        { kind: "project-upgrade", snapshot, source, assets, derivationContext },
        signal,
      );
      expect(
        prepared.map((request) => [
          (request as { kind: string }).kind,
          (request as { startupConfiguration?: true }).startupConfiguration,
        ]),
      ).toEqual([
        ["project-upgrade", true],
        ["project-restore", undefined],
        ["project-upgrade", undefined],
      ]);
    });
  }, 60_000);
});
