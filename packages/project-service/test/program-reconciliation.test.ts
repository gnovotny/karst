import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { afterEach, describe, expect, it } from "vitest";

import type {
  AcceptedProjectProgressEventV1,
  AcceptedProjectRevisionV3,
} from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { asReleaseImageId, type ReleaseImageId } from "@karst/atlas";

import { createAcceptedProgressFanout } from "../src/accepted-progress-fanout.js";
import { issueProgramClientSuccessor } from "../src/program-client-successor-issuer.js";
import { programSuccessorFacts } from "./helpers/program-successor.js";
import { programMaterialCodecV1, type ProgramMaterialV1 } from "../src/program-assembly.js";
import {
  createProgramReconciler,
  type ProgramEligibility,
  type ProgramReconciler,
  type ProgramReconcilerPorts,
} from "../src/program-reconciler.js";
import {
  createProgramService,
  type ProgramService,
  type ProgramServicePorts,
} from "../src/program-service.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import {
  FsProgramStore,
  PROGRAM_COMPATIBILITY_DIRECTORY,
  PROGRAM_REVISION_DIRECTORY,
  ProgramStoreError,
  MemoryProgramBacking,
  MemoryProgramStore,
  programStoreDirectory,
  type ProgramRevisionId,
  type ProgramStore,
  type ProjectInstanceId,
} from "../src/program-store.js";
import type { FsProgramGenerationStore } from "../src/program-generation-store.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes, type ProgramLifetimes } from "../src/program-lifetimes.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { executeProjectNfOperationsOnV1 } from "../src/project-nf-authoring.js";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { moduleStatements, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { ProjectBootstrapClock } from "../src/project-bootstrap-lifetime.js";

// Accepted-history progress
// assembles nothing; a program is requalified against accepted source at its first activation.

const PROJECT = "local-app:alpha" as ProjectInstanceId;
const MATERIAL = programMaterialCodecV1();
const encoder = new TextEncoder();

type Selector = AcceptedProjectRevisionSelectorV2;

function selector(digit: string): Selector {
  return Object.freeze({
    acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
  }) as Selector;
}

const D = selector("a");
const S2 = selector("b");
const S3 = selector("c");
const S4 = selector("d");

const imageOf = (digit: string): ReleaseImageId => asReleaseImageId(`b3:${digit.repeat(32)}`);

const MAIN = "karst-programs/demo/Main.tsx";
const PANEL = `import { AppBadge } from "../../src/Badge";\nexport function Panel() { return <div><AppBadge /></div>; }\n`;
const PANEL_V2 = `import { AppBadge } from "../../src/Badge";\nexport function Panel() { return <p><AppBadge /></p>; }\n`;
const WITH_BADGE = { "src/Badge.tsx": "export function AppBadge() { return <b>badge</b>; }\n" };
const WITH_BADGE_EDITED = {
  "src/Badge.tsx": "export function AppBadge() { return <b>edited</b>; }\n",
};
const WITHOUT_BADGE = { "src/Badge.tsx": "export function Other() { return <i>other</i>; }\n" };

const files = (source: string) => [{ path: MAIN, source }];

// The app changes what a binding is: a live constant becomes a function, so the call ABI changes.
const LIMITED = `import { LIMIT } from "../../src/limits";\nexport function Limit() { return <b>{String(LIMIT)}</b>; }\n`;
const LIMIT_CONSTANT = { ...WITH_BADGE, "src/limits.ts": "export const LIMIT = 3;\n" };
const LIMIT_FUNCTION = {
  ...WITH_BADGE,
  "src/limits.ts": "export function LIMIT() { return 3; }\n",
};
const abisOf = (material: ProgramMaterialV1) => material.externalLinks.map((row) => row.abi);

interface Occurrence {
  readonly app: Readonly<Record<string, string>>;
  readonly image: ReleaseImageId;
}

/**
 * Accepted history with one head. `accept` commits an occurrence and makes it
 * current, emitting the `acceptance` event the real history emits after its
 * COMMIT, unless `silent` (a lost notification).
 */
function acceptedHistory() {
  const occurrences = new Map<string, Occurrence>();
  let head: Selector | null = null;
  const listeners = createAcceptedProgressFanout();
  const loads: string[] = [];
  const revision = (at: Selector) => ({ ...at }) as unknown as AcceptedProjectRevisionV3;
  const held = {
    kind: "held",
    diagnostics: [
      {
        code: "KST_HISTORY_INTEGRITY_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "accepted-history-integrity", reason: "history-gap" },
        },
      },
    ],
    work: {},
  } as never;
  const loaded = (at: Selector) => {
    const occurrence = occurrences.get(at.acceptedRecordId)!;
    return {
      kind: "loaded",
      value: { ...at, admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 },
      material: {
        source: {
          revision: 1,
          files: Object.entries(occurrence.app).map(([path, source]) => ({
            path,
            kind: "module" as const,
            bytes: encoder.encode(source),
          })),
        },
        deliveryIntent: { clientArtifactId: occurrence.image },
      },
      work: {},
    } as never;
  };
  const port: ProgramReconcilerPorts["history"] & ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () => (head === null ? null : revision(head)),
    loadAcceptedRevision: async (at) => {
      loads.push(at.acceptedRecordId);
      return occurrences.has(at.acceptedRecordId) ? loaded(at) : held;
    },
  };
  return {
    port,
    loads,
    subscribe: listeners.subscribe,
    accept(
      at: Selector,
      app: Readonly<Record<string, string>>,
      image = imageOf("9"),
      silent = false,
    ) {
      occurrences.set(at.acceptedRecordId, { app, image });
      head = at;
      if (!silent) listeners.emit({ kind: "acceptance", accepted: revision(at) });
    },
    /** Forget the loads made so far (a create loads its accepted basis). */
    clearLoads() {
      loads.length = 0;
    },
  };
}

type History = ReturnType<typeof acceptedHistory>;

interface Lane {
  readonly history: History;
  readonly backing: MemoryProgramBacking;
  readonly store: MemoryProgramStore<ProgramMaterialV1>;
  readonly service: ProgramService;
  readonly reconciler: ProgramReconciler;
  /** A process restart: fresh store, service and reconciler over the same durable state. */
  restart(store?: ProgramStore<ProgramMaterialV1>): Lane;
}

/** A clock that moves only on `advance`; `pending` counts its armed timers. */
function manualClock() {
  let now = 0;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  return {
    now: () => now,
    schedule(delayMs: number, run: () => void) {
      const timer = { at: now + delayMs, run };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    pending: () => timers.size,
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at > now || !timers.has(timer)) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

function lane(
  history = acceptedHistory(),
  backing = new MemoryProgramBacking(),
  wrap: (store: MemoryProgramStore<ProgramMaterialV1>) => ProgramStore<ProgramMaterialV1> = (
    store,
  ) => store,
  faultBackoffMs?: number,
  clock?: ProjectBootstrapClock,
): Lane {
  const store = new MemoryProgramStore({ projectId: PROJECT, material: MATERIAL, backing });
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store: wrap(store),
    history: history.port,
    dependencies: async () => ({ dependsOn: () => false }),
  });
  const reconciler = createProgramReconciler({
    service,
    history: history.port,
    ...(faultBackoffMs === undefined ? {} : { faultBackoffMs }),
    ...(clock === undefined ? {} : { clock }),
  });
  history.subscribe(reconciler.observe);
  return {
    history,
    backing,
    store,
    service,
    reconciler,
    restart: () => lane(history, backing, wrap, faultBackoffMs, clock),
  };
}

/** The activation's bounded wait (the page's open waits 2 s, then retries). */
const ACTIVATE = { waitMs: 5_000, activate: true } as const;

async function created(service: ProgramService, source = PANEL): Promise<ProgramRevisionId> {
  const result = await service.create({ programId: "demo", files: files(source) });
  if (result.kind !== "saved") throw new Error(`create refused: ${JSON.stringify(result)}`);
  return result.revision.revisionId;
}

/** A lane whose program exists at `D`, recovered. */
async function started(app: Readonly<Record<string, string>> = WITH_BADGE) {
  const history = acceptedHistory();
  history.accept(D, app, imageOf("1"), true);
  const opened = lane(history);
  const head = await created(opened.service);
  expect(await opened.reconciler.recover()).toEqual([]);
  history.clearLoads();
  return { ...opened, head };
}

function refusal(answer: ProgramEligibility) {
  if (answer.kind === "eligible") throw new Error("expected an ineligible answer");
  return answer;
}

const recordsIn = (backing: MemoryProgramBacking) =>
  backing.paths(PROGRAM_COMPATIBILITY_DIRECTORY).length;
const revisionsIn = (backing: MemoryProgramBacking) =>
  backing.paths(PROGRAM_REVISION_DIRECTORY).length;

describe("Program reconciliation from accepted-history progress", () => {
  it("assembles nothing at acceptance; the first activation requalifies and gates on it", async () => {
    const { history, service, reconciler, head, backing } = await started();
    expect(await reconciler.eligibility("demo")).toMatchObject({
      kind: "eligible",
      head,
      selector: D,
    });

    history.accept(S2, WITH_BADGE_EDITED);
    await reconciler.idle();
    // Neither occurrence load nor verdict nor record at acceptance.
    expect(history.loads).toEqual([]);
    expect(await reconciler.preparedVerdict("demo", S2)).toBeNull();
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toBeNull();
    expect(await reconciler.eligibility("demo")).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
      selector: S2,
    });
    // The first activation finds no record, requalifies at the accepted occurrence and waits for it.
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
    expect(history.loads).toEqual([S2.acceptedRecordId]);
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toMatchObject({ verdict: "qualified", diagnostics: [] });
    expect(await reconciler.preparedVerdict("demo", S2)).toMatchObject({
      verdict: "qualified",
      settled: true,
    });
    // An unchanged program gets a compatibility record, not a duplicate revision.
    expect(revisionsIn(backing)).toBe(1);
    expect(recordsIn(backing)).toBe(2);
  });

  it("a project rename of an export a program imports edits only the project; the program's next activation suspends it", async () => {
    const project = {
      ...WITH_BADGE,
      "src/app.tsx":
        'import { AppBadge } from "./Badge";\nexport default function App() { return <AppBadge />; }\n',
    };
    const { history, reconciler, head } = await started(project);
    // The rename as application_write's executor applies it to the accepted project source, which holds no program module.
    const modules = Object.entries(project).map(([path, source]) => ({ path, source }));
    const normalized = await normalizeProjectSourcesForDerive(modules, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    });
    const statement = moduleStatements(
      normalized.files.find((file) => file.path === "src/Badge.tsx")!.nf,
    )[0]!;
    const renamed = executeProjectNfOperationsOnV1(
      { selector: D, sourceOwner: "project", modules, normalized },
      [
        {
          kind: "rename",
          target: { kind: "node", path: "src/Badge.tsx", id: statement.id, occurrence: [0] },
          name: "Badge",
        },
      ],
      NO_CATALOG_RECORDS_V1,
    );
    if (renamed.kind !== "executed") throw new Error(JSON.stringify(renamed));
    expect(renamed.outcome.changed.map((change) => change.path).sort()).toEqual([
      "src/Badge.tsx",
      "src/app.tsx",
    ]);
    history.accept(S2, Object.fromEntries(renamed.files.map((file) => [file.path, file.source])));
    await reconciler.idle();

    const suspended = refusal(await reconciler.eligibility("demo", ACTIVATE));
    expect(suspended).toMatchObject({ kind: "suspended", head, selector: S2 });
    expect(suspended.diagnostics.map((row) => row.code)).toEqual([
      "KST_PROGRAM_SUSPENDED",
      "KST_UNRESOLVED_IMPORT",
    ]);
    expect(suspended.diagnostics[0]).toMatchObject({
      repair: {
        id: "resubmit-program",
        params: { reason: "program-suspended", programId: "demo", revisionId: head },
      },
    });
  });

  it("suspends an incompatible head, keeps it and its history, and qualifies it again when source returns", async () => {
    const { history, service, reconciler, head, store } = await started();
    history.accept(S2, WITHOUT_BADGE);
    await reconciler.idle();

    const suspended = refusal(await reconciler.eligibility("demo", ACTIVATE));
    expect(suspended).toMatchObject({ kind: "suspended", head, selector: S2 });
    expect(suspended.diagnostics.map((row) => row.code)).toEqual([
      "KST_PROGRAM_SUSPENDED",
      "KST_UNRESOLVED_IMPORT",
    ]);
    expect(suspended.diagnostics[0]).toMatchObject({
      fault: "user",
      repair: {
        id: "resubmit-program",
        params: { reason: "program-suspended", programId: "demo", revisionId: head },
      },
    });
    expect(await reconciler.status("demo")).toMatchObject({
      programId: "demo",
      head,
      selector: S2,
      eligibility: "suspended",
      compatibility: { verdict: "suspended", diagnostics: [{ code: "KST_UNRESOLVED_IMPORT" }] },
      suspension: {
        revisionId: head,
        selector: S2,
        diagnostics: [{ code: "KST_UNRESOLVED_IMPORT" }],
      },
    });
    // The head and its history are preserved; source was never refused.
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([head]);
    // Status is re-read from durable state after a restart, with no notification.
    const reopened = createProgramReconciler({
      service: createProgramService({
        ids: permissiveProgramIdsForTest,
        store: new MemoryProgramStore({
          projectId: PROJECT,
          material: MATERIAL,
          backing: store.backing,
        }),
        history: history.port,
        dependencies: async () => ({ dependsOn: () => false }),
      }),
      history: history.port,
    });
    expect(await reopened.recover()).toEqual([]);
    expect(await reopened.status("demo")).toEqual(
      expect.objectContaining({
        eligibility: "suspended",
        suspension: expect.objectContaining({ revisionId: head }),
        diagnostics: [
          expect.objectContaining({ code: "KST_PROGRAM_SUSPENDED" }),
          expect.objectContaining({ code: "KST_UNRESOLVED_IMPORT" }),
        ],
      }),
    );

    history.accept(S3, WITH_BADGE);
    await reconciler.idle();
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S3,
    });
    expect(await store.suspensionFor("demo")).toBeNull();
    expect(await reconciler.status("demo")).toMatchObject({
      eligibility: "eligible",
      suspension: null,
      diagnostics: [],
    });
  });

  it("requalifies the head current at activation, never one an update replaced", async () => {
    const { history, service, reconciler, head, backing } = await started();
    history.accept(S2, WITH_BADGE_EDITED);
    await reconciler.idle();
    const update = await service.update({
      programId: "demo",
      expectedHead: head,
      files: files(PANEL_V2),
    });
    if (update.kind !== "saved") throw new Error("update refused");
    const next = update.revision.revisionId;
    // The update saved against the accepted occurrence S2.
    expect(update.selector).toEqual(S2);

    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head: next,
      selector: S2,
    });
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toBeNull();
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: next, selector: S2 }),
    ).toMatchObject({ verdict: "qualified" });
    expect(revisionsIn(backing)).toBe(2);
  });

  it("never lets a record for an overtaken occurrence grant the newer one", async () => {
    const { history, service, reconciler, head } = await started();
    history.accept(S2, WITH_BADGE_EDITED);
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });

    // S3 breaks the import: S2's qualified record does not answer for it.
    history.accept(S3, WITHOUT_BADGE);
    expect(await reconciler.eligibility("demo")).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
      selector: S3,
    });
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "suspended",
      head,
      selector: S3,
    });
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toMatchObject({ verdict: "qualified" });
    expect(await service.suspensionFor("demo")).toMatchObject({ revisionId: head, selector: S3 });
  });

  it("writes a qualified successor at the first activation when the app changes what a binding is", async () => {
    const history = acceptedHistory();
    history.accept(D, LIMIT_CONSTANT, imageOf("1"), true);
    const { service, reconciler, backing } = lane(history);
    const saved = await service.create({ programId: "demo", files: files(LIMITED) });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    const head = saved.revision.revisionId;
    expect(abisOf(saved.revision.material)).toEqual(["live-value/1"]);
    expect(await reconciler.recover()).toEqual([]);
    history.clearLoads();

    history.accept(S2, LIMIT_FUNCTION, imageOf("2"));
    await reconciler.idle();
    expect(history.loads).toEqual([]);
    expect(revisionsIn(backing)).toBe(1);

    const eligible = await reconciler.eligibility("demo", ACTIVATE);
    if (eligible.kind !== "eligible") throw new Error(JSON.stringify(eligible));
    // The successor re-admits the unchanged source against S2, based on the old head.
    expect(eligible.head).not.toBe(head);
    expect(eligible).toMatchObject({
      selector: S2,
      revision: {
        baseRevisionId: head,
        admittedAgainst: S2,
        material: { modules: saved.revision.material.modules },
      },
    });
    expect(abisOf(eligible.revision.material)).toEqual(["linked-call/1"]);
    expect(
      await service.compatibilityFor({
        programId: "demo",
        revisionId: eligible.head,
        selector: S2,
      }),
    ).toMatchObject({ verdict: "qualified", diagnostics: [] });
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toBeNull();
    expect(await service.suspensionFor("demo")).toBeNull();
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      eligible.head,
      head,
    ]);
    // A mount still running the old revision is not qualified to rebind across S2 in place.
    expect(await reconciler.occurrenceVerdict("demo", S2, saved.revision)).toMatchObject({
      revisionId: head,
      verdict: "suspended",
      diagnostics: [
        {
          code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
          repair: { params: { reason: "successor-required" } },
        },
      ],
    });
  });

  /** The program at D under LIMIT_CONSTANT, recovered; S2 then makes LIMIT a function. */
  async function limited() {
    const history = acceptedHistory();
    history.accept(D, LIMIT_CONSTANT, imageOf("1"), true);
    const opened = lane(history);
    const saved = await opened.service.create({ programId: "demo", files: files(LIMITED) });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    expect(await opened.reconciler.recover()).toEqual([]);
    history.clearLoads();
    history.accept(S2, LIMIT_FUNCTION, imageOf("2"));
    return { ...opened, head: saved.revision.revisionId, saved: saved.revision };
  }

  it("requalifies nothing for a read: status and eligibility answer pending, and an update naming the read head saves", async () => {
    const { history, service, reconciler, backing, head } = await limited();
    expect(await reconciler.status("demo")).toMatchObject({
      head,
      selector: S2,
      eligibility: "pending",
      compatibility: null,
    });
    expect(await reconciler.eligibility("demo", { waitMs: 50 })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
    await reconciler.idle();
    expect(history.loads).toEqual([]);
    expect(revisionsIn(backing)).toBe(1);
    expect(recordsIn(backing)).toBe(1);
    // The agent read H0 and updates it: no successor written by its own read overtakes it.
    const update = await service.update({
      programId: "demo",
      expectedHead: head,
      files: files(`${LIMITED}export const edited = 1;\n`),
    });
    expect(update).toMatchObject({
      kind: "saved",
      selector: S2,
      revision: { baseRevisionId: head },
    });
  });

  it("writes one successor for concurrent activations", async () => {
    const { reconciler, backing, head, service } = await limited();
    const [first, second] = await Promise.all([
      reconciler.eligibility("demo", ACTIVATE),
      reconciler.activationBasis({ programId: "demo", selector: S2, waitMs: 5_000 }),
    ]);
    if (first.kind !== "eligible" || !second.ok) throw new Error(JSON.stringify([first, second]));
    expect(first.head).not.toBe(head);
    // Provenance: the successor was written by requalification, the created head by its author.
    expect(second.revision.origin).toBe("requalification");
    expect((await service.history("demo"))!.map((row) => row.origin)).toEqual([
      "requalification",
      "author",
    ]);
    expect(second.revision.revisionId).toBe(first.head);
    expect(revisionsIn(backing)).toBe(2);
  });

  it("converges when an author's save lands while the successor is prepared", async () => {
    const { history, service, backing, head } = await limited();
    // The author saves after the successor was prepared and before it settles.
    let authored: Awaited<ReturnType<ProgramService["update"]>> | undefined;
    const racing = createProgramReconciler({
      history: history.port,
      service: {
        ...service,
        async prepareRequalification(request) {
          const prepared = await service.prepareRequalification(request);
          authored ??= await service.update({
            programId: "demo",
            expectedHead: head,
            files: files(`${LIMITED}export const edited = 1;\n`),
          });
          return prepared;
        },
      },
    });
    await racing.recover();
    const eligible = await racing.eligibility("demo", ACTIVATE);
    if (authored?.kind !== "saved") throw new Error(JSON.stringify(authored));
    // The successor's expected-head check failed; the author's head is what runs.
    expect(eligible).toMatchObject({
      kind: "eligible",
      head: authored.revision.revisionId,
      selector: S2,
    });
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      authored.revision.revisionId,
      head,
    ]);
    expect(revisionsIn(backing)).toBe(2);
  });

  it("keeps a successor at later unrelated occurrences, warm and after a restart", async () => {
    const opened = await limited();
    const { history, reconciler, backing } = opened;
    const first = await reconciler.eligibility("demo", ACTIVATE);
    if (first.kind !== "eligible") throw new Error(JSON.stringify(first));
    history.accept(
      S3,
      { ...LIMIT_FUNCTION, "src/Other.tsx": "export const other = 1;\n" },
      imageOf("3"),
    );
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head: first.head,
      selector: S3,
    });
    // Cold: no retained basis survives the restart; the same source re-admits identically.
    const restarted = opened.restart();
    expect(await restarted.reconciler.recover()).toEqual([]);
    history.accept(
      S4,
      { ...LIMIT_FUNCTION, "src/Other.tsx": "export const other = 2;\n" },
      imageOf("4"),
    );
    expect(await restarted.reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head: first.head,
      selector: S4,
    });
    expect(revisionsIn(backing)).toBe(2);
    expect(
      await restarted.service.compatibilityFor({
        programId: "demo",
        revisionId: first.head,
        selector: S4,
      }),
    ).toMatchObject({ verdict: "qualified", diagnostics: [] });
  });

  it("neither suspends nor qualifies the head on a suspension naming another revision", async () => {
    const { history, reconciler, head, store } = await started();
    // A `requalify` racing an update could leave a suspension naming the
    // old head. Reproduce that durable state: suspend the head, then advance it
    // at the store without the service's suspension clear.
    await store.settleCompatibility({
      programId: "demo",
      expectedHead: head,
      selector: S4,
      verdict: "suspended",
      diagnostics: [
        {
          code: "KST_UNRESOLVED_IMPORT",
          fault: "user",
          message: "stale",
          repair: { id: "resubmit-program" },
        },
      ],
    });
    const assembler = lane(history).service;
    const successor = await assembler.create({ programId: "demo", files: files(PANEL_V2) });
    if (successor.kind !== "saved") throw new Error("successor assembly refused");
    const update = await store.update({
      programId: "demo",
      expectedHead: head,
      material: successor.revision.material,
      selector: D,
      compatibility: { verdict: "qualified", diagnostics: [] },
      interpreted: await assembler.interpreted({
        programId: "demo",
        revisionId: successor.revision.revisionId,
      }),
    });
    if (update.kind !== "saved") throw new Error("update refused");
    const next = update.revision.revisionId;
    expect(await store.suspensionFor("demo")).toMatchObject({ revisionId: head, selector: S4 });
    expect(await reconciler.eligibility("demo")).toMatchObject({
      kind: "eligible",
      head: next,
      selector: D,
    });
    expect(await reconciler.status("demo")).toMatchObject({
      suspension: null,
      eligibility: "eligible",
    });

    // At an occurrence the new head has no record for, the stale suspension does not qualify it.
    history.accept(S2, WITH_BADGE_EDITED, undefined, true);
    expect(await reconciler.eligibility("demo", { activate: true })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
    // That activation scheduled reconciliation: it settles the head and clears
    // the stale suspension by its identity, with no event or restart.
    await reconciler.idle();
    expect(await reconciler.eligibility("demo")).toMatchObject({
      kind: "eligible",
      head: next,
      selector: S2,
    });
    expect(await store.suspensionFor("demo")).toBeNull();
  });
});

describe("Program saves racing reconciliation", () => {
  /** The store with `create`/`update` held at the gate until `release` runs. */
  function gatedSaves(gate: { hold?: () => Promise<void> }) {
    return (inner: MemoryProgramStore<ProgramMaterialV1>) =>
      new Proxy(inner, {
        get(target, key) {
          if (key === "create" || key === "update") {
            return async (request: never) => {
              const hold = gate.hold;
              gate.hold = undefined;
              await hold?.();
              return (target[key] as (request: never) => Promise<unknown>).call(target, request);
            };
          }
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
  }

  it.each(["create", "update"] as const)(
    "reconciles a %s that saves after a newer occurrence already settled",
    async (operation) => {
      const history = acceptedHistory();
      history.accept(D, WITH_BADGE, imageOf("1"), true);
      const gate: { hold?: () => Promise<void> } = {};
      const opened = lane(history, new MemoryProgramBacking(), gatedSaves(gate));
      await opened.reconciler.recover();
      const base = operation === "update" ? await created(opened.service) : null;
      // The save read D and assembled; before it writes, S2 commits.
      gate.hold = async () => {
        history.accept(S2, WITH_BADGE_EDITED, imageOf("2"));
        await opened.reconciler.idle();
      };
      const saved =
        operation === "update"
          ? await opened.service.update({
              programId: "demo",
              expectedHead: base!,
              files: files(PANEL_V2),
            })
          : await opened.service.create({ programId: "demo", files: files(PANEL) });
      if (saved.kind !== "saved") throw new Error(`${operation} refused`);
      const head = saved.revision.revisionId;
      expect(saved.selector).toEqual(D);
      expect(
        await opened.service.compatibilityFor({
          programId: "demo",
          revisionId: head,
          selector: S2,
        }),
      ).toBeNull();

      // No event is left to settle (head, S2); the activation that finds the gap schedules it.
      expect(await opened.reconciler.eligibility("demo", { activate: true })).toMatchObject({
        kind: "pending",
        reason: "compatibility-pending",
        selector: S2,
      });
      await opened.reconciler.idle();
      expect(
        await opened.service.compatibilityFor({
          programId: "demo",
          revisionId: head,
          selector: S2,
        }),
      ).toMatchObject({ verdict: "qualified" });
      expect(await opened.reconciler.eligibility("demo")).toMatchObject({
        kind: "eligible",
        head,
        selector: S2,
      });
    },
  );

  it("converges when an update and a settlement race through the store's write queue", async () => {
    const { history, service, reconciler, head, backing } = await started();
    history.accept(S2, WITH_BADGE_EDITED);
    // An activation schedules requalification of (head, S2) while the update is in flight.
    const activating = reconciler.eligibility("demo", ACTIVATE);
    const update = await service.update({
      programId: "demo",
      expectedHead: head,
      files: files(PANEL_V2),
    });
    if (update.kind !== "saved") throw new Error("update refused");
    const next = update.revision.revisionId;
    await activating;
    // Whichever write the queue ran first, the new head reaches eligibility at S2.
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head: next,
      selector: S2,
    });
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: next, selector: S2 }),
    ).toMatchObject({ verdict: "qualified" });
    expect(revisionsIn(backing)).toBe(2);
    expect((await service.open("demo"))?.head.revisionId).toBe(next);
  });

  it("loads no occurrence of an edit burst until an activation, then only the current one", async () => {
    const { history, reconciler, head } = await started();
    history.accept(S2, WITH_BADGE_EDITED);
    history.accept(S3, WITHOUT_BADGE);
    await reconciler.idle();
    expect(history.loads).toEqual([]);
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "suspended",
      head,
      selector: S3,
    });
    expect(history.loads).toEqual([S3.acceptedRecordId]);
    expect(await reconciler.preparedVerdict("demo", S2)).toBeNull();
  });

  it("gates activation until recovery, then requalifies on demand", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const opened = lane(history);
    const head = await created(opened.service);
    // Subscribed first (as the runtime does), then an edit lands before recover() runs.
    history.accept(S2, WITH_BADGE_EDITED);
    expect(await opened.reconciler.eligibility("demo")).toMatchObject({
      kind: "pending",
      reason: "recovery-pending",
    });
    expect(await opened.reconciler.recover()).toEqual([]);
    expect(await opened.reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
  });
});

describe("Program settlement under store write faults", () => {
  function unsettled(outcome: "not-committed" | "unknown") {
    return new ProgramStoreError({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      fault: "system",
      message: `Program demo write ${outcome}`,
      repair: { id: "retry-program-save", params: { outcome, programId: "demo" } },
    });
  }

  /** The store with `settleCompatibility` faulted per `mode`, counting calls. */
  function faulty(
    mode: { current: "lost-ack" | "not-committed" | "persistent" | "healthy" },
    calls: string[],
  ) {
    return (inner: MemoryProgramStore<ProgramMaterialV1>) => {
      const settleCompatibility = async (
        request: Parameters<typeof inner.settleCompatibility>[0],
      ) => {
        calls.push(mode.current);
        if (mode.current === "lost-ack") {
          mode.current = "healthy";
          await inner.settleCompatibility(request);
          throw unsettled("unknown");
        }
        if (mode.current === "not-committed") {
          mode.current = "healthy";
          throw unsettled("not-committed");
        }
        if (mode.current === "persistent") throw unsettled("not-committed");
        return inner.settleCompatibility(request);
      };
      return new Proxy(inner, {
        get(target, key) {
          if (key === "settleCompatibility") return settleCompatibility;
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
  }

  async function faultedLane(
    mode: { current: "lost-ack" | "not-committed" | "persistent" | "healthy" },
    calls: string[],
  ) {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const opened = lane(history, new MemoryProgramBacking(), faulty(mode, calls), 0);
    const head = await created(opened.service);
    await opened.reconciler.recover();
    calls.length = 0;
    return { ...opened, head };
  }

  it("resolves a lost acknowledgement from durable state without a second write", async () => {
    const calls: string[] = [];
    const mode = { current: "healthy" as "lost-ack" | "not-committed" | "persistent" | "healthy" };
    const { history, reconciler, head, service } = await faultedLane(mode, calls);
    mode.current = "lost-ack";
    history.accept(S2, WITHOUT_BADGE);
    await reconciler.idle();
    expect(calls).toEqual([]);
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({ kind: "suspended" });
    expect(calls).toEqual(["lost-ack"]);
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toMatchObject({ verdict: "suspended" });
  });

  it("retries a write that did not commit once durable state shows it absent", async () => {
    const calls: string[] = [];
    const mode = { current: "healthy" as "lost-ack" | "not-committed" | "persistent" | "healthy" };
    const { history, reconciler, head } = await faultedLane(mode, calls);
    mode.current = "not-committed";
    history.accept(S2, WITH_BADGE_EDITED);
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
    expect(calls).toEqual(["not-committed", "healthy"]);
  });

  it("keeps the previous durable state and reports a coded fault until a retry settles", async () => {
    const calls: string[] = [];
    const mode = { current: "healthy" as "lost-ack" | "not-committed" | "persistent" | "healthy" };
    const { history, reconciler, head, service, backing } = await faultedLane(mode, calls);
    mode.current = "persistent";
    history.accept(S2, WITH_BADGE_EDITED);
    expect(await reconciler.eligibility("demo", { activate: true })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
    await reconciler.idle();
    expect(calls).toEqual(["persistent", "persistent"]);
    const pending = refusal(await reconciler.eligibility("demo"));
    expect(pending).toMatchObject({ kind: "pending", reason: "compatibility-pending" });
    expect(pending.diagnostics.map((row) => row.code)).toEqual([
      "KST_PROGRAM_ACTIVATION_NOT_READY",
      "KST_PROGRAM_RECONCILIATION_FAILED",
    ]);
    expect(pending.diagnostics[1]).toMatchObject({
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          reason: "settlement-unsettled",
          programId: "demo",
          causeCode: "KST_PROGRAM_SAVE_UNSETTLED",
        },
      },
    });
    expect(await reconciler.status("demo")).toMatchObject({
      eligibility: "pending",
      compatibility: null,
    });
    // Source was accepted; the program head and its D record are intact.
    expect((await service.open("demo"))?.head.revisionId).toBe(head);
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: D }),
    ).toMatchObject({ verdict: "qualified" });
    expect(recordsIn(backing)).toBe(1);

    // The next activation retries once its backoff (0 here) passed.
    await reconciler.idle();
    mode.current = "healthy";
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
    expect(await reconciler.recover()).toEqual([]);
  });
});

describe("Program recovery", () => {
  it("reconciles nothing at restart; the first activation requalifies at the recovered occurrence", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const first = lane(history);
    const head = await created(first.service);
    // Source was accepted, then the process stopped before any program write.
    history.accept(S2, WITH_BADGE_EDITED, imageOf("2"), true);
    history.clearLoads();

    const restarted = first.restart();
    expect(await restarted.reconciler.eligibility("demo")).toMatchObject({
      kind: "pending",
      reason: "recovery-pending",
      diagnostics: [{ code: "KST_PROGRAM_ACTIVATION_NOT_READY" }],
    });
    expect(await restarted.reconciler.recover()).toEqual([]);
    await restarted.reconciler.idle();
    expect(history.loads).toEqual([]);
    expect(recordsIn(first.backing)).toBe(1);
    expect(await restarted.reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
    expect(history.loads).toEqual([S2.acceptedRecordId]);
    expect(revisionsIn(first.backing)).toBe(1);
    expect(recordsIn(first.backing)).toBe(2);

    // A later restart reuses the durable record (a crash after the program write is idempotent).
    const again = restarted.restart();
    expect(await again.reconciler.recover()).toEqual([]);
    expect(await again.reconciler.eligibility("demo")).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
    expect(history.loads).toEqual([S2.acceptedRecordId]);
    expect(revisionsIn(first.backing)).toBe(1);
    expect(recordsIn(first.backing)).toBe(2);
  });

  it("reports a held occurrence load as a coded fault and leaves the program ineligible", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const opened = lane(history);
    await created(opened.service);
    const reconciler = createProgramReconciler({
      service: opened.service,
      history: {
        ...history.port,
        accepted: () => ({ ...S4 }) as unknown as AcceptedProjectRevisionV3,
      },
    });
    expect(await reconciler.recover()).toEqual([]);
    expect(await reconciler.eligibility("demo", { activate: true })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
    await reconciler.idle();
    const fault = expect.objectContaining({
      code: "KST_PROGRAM_RECONCILIATION_FAILED",
      repair: {
        id: "report-system-fault",
        params: expect.objectContaining({
          reason: "occurrence-unavailable",
          programId: "demo",
          causeCode: "KST_HISTORY_INTEGRITY_FAILED",
        }),
      },
    });
    expect(await reconciler.eligibility("demo")).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
      diagnostics: [{ code: "KST_PROGRAM_ACTIVATION_NOT_READY" }, fault],
    });
    expect(await reconciler.recover()).toEqual([fault]);
  });

  const cyclicValue = (): Record<string, unknown> => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    return cyclic;
  };
  it.each<[string, () => unknown, string]>([
    ["a BigInt", () => 10n, "[object BigInt]"],
    ["a cyclic object", cyclicValue, "[object Object]"],
  ])(
    "codes %s thrown by requalification as KST_PROGRAM_RECONCILIATION_FAILED",
    async (_label, thrown, text) => {
      const history = acceptedHistory();
      history.accept(D, WITH_BADGE, imageOf("1"), true);
      const opened = lane(history);
      await created(opened.service);
      const reconciler = createProgramReconciler({
        service: {
          ...opened.service,
          prepareRequalification: async () => {
            throw thrown();
          },
        },
        history: history.port,
      });
      history.subscribe(reconciler.observe);
      expect(await reconciler.recover()).toEqual([]);
      history.accept(S2, WITH_BADGE_EDITED);
      await reconciler.eligibility("demo", { activate: true });
      await reconciler.idle();
      expect(await reconciler.recover()).toEqual([
        expect.objectContaining({
          code: "KST_PROGRAM_RECONCILIATION_FAILED",
          message: expect.stringContaining(`(unexpected): ${text}`),
        }),
      ]);
    },
  );

  it("backs off on-demand reconciliation after a fault, per (program, occurrence, head)", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const opened = lane(history);
    await created(opened.service);
    let now = 0;
    let loads = 0;
    const at = () => ({ ...S4 }) as unknown as AcceptedProjectRevisionV3;
    const reconciler = createProgramReconciler({
      service: opened.service,
      history: {
        ...history.port,
        accepted: at,
        loadAcceptedRevision: async (selector) => {
          loads += 1;
          return history.port.loadAcceptedRevision(selector);
        },
      },
      faultBackoffMs: 1_000,
      // Only `now` moves: the demand's retry timers never fire, so each load is an evaluation's.
      clock: { now: () => now, schedule: () => () => undefined },
    });
    await reconciler.recover();
    expect(loads).toBe(0);
    const evaluate = async () => {
      expect(await reconciler.eligibility("demo", { activate: true })).toMatchObject({
        kind: "pending",
        diagnostics: [
          { code: "KST_PROGRAM_ACTIVATION_NOT_READY" },
          { code: "KST_PROGRAM_RECONCILIATION_FAILED" },
        ],
      });
      await reconciler.idle();
    };
    // The first evaluation schedules one reconciliation; it faults and backs the key off.
    expect(await reconciler.eligibility("demo", { activate: true })).toMatchObject({
      kind: "pending",
      diagnostics: [{ code: "KST_PROGRAM_ACTIVATION_NOT_READY" }],
    });
    await reconciler.idle();
    expect(loads).toBe(1);
    await evaluate();
    await evaluate();
    expect(loads).toBe(1);
    now = 1_000;
    await evaluate();
    expect(loads).toBe(2);
    // Doubled: the next one waits 2 s from the last fault.
    now = 2_999;
    await evaluate();
    expect(loads).toBe(2);
    now = 3_000;
    await evaluate();
    expect(loads).toBe(3);
  });
});

// Review regressions: every activation that stops a mount ends in a successor, a suspension or a
// coded fault, whatever acceptances overtake it.
describe("Program standing demands", () => {
  async function limitedAtD() {
    const history = acceptedHistory();
    history.accept(D, LIMIT_CONSTANT, imageOf("1"), true);
    const opened = lane(history);
    const created = await opened.service.create({ programId: "demo", files: files(LIMITED) });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    expect(await opened.reconciler.recover()).toEqual([]);
    return { ...opened, h1: created.revision };
  }
  const OTHER_EDIT = { ...LIMIT_FUNCTION, "src/Other.tsx": "export const other = 1;\n" };

  it("requalifies the head for a reveal of a mount behind it", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const { service, reconciler } = lane(history);
    const h1 = await service.create({ programId: "demo", files: files(PANEL) });
    if (h1.kind !== "saved") throw new Error(JSON.stringify(h1));
    expect(await reconciler.recover()).toEqual([]);
    // H2 is saved against D; S2 is accepted after it.
    const h2 = await service.update({
      programId: "demo",
      expectedHead: h1.revision.revisionId,
      files: files(PANEL_V2),
    });
    if (h2.kind !== "saved") throw new Error(JSON.stringify(h2));
    history.accept(S2, WITH_BADGE_EDITED, imageOf("2"));
    await reconciler.idle();
    // The page reveals S2 for its mount still running H1.
    expect(await reconciler.occurrenceVerdict("demo", S2, h1.revision)).toMatchObject({
      revisionId: h1.revision.revisionId,
      verdict: "qualified",
    });
    await reconciler.idle();
    // Its status read then shows the eligible head the mount follows.
    expect(await reconciler.status("demo")).toMatchObject({
      eligibility: "eligible",
      head: h2.revision.revisionId,
      selector: S2,
    });
  });

  it("writes the successor at the current occurrence for a reveal of an overtaken one", async () => {
    const { history, service, reconciler, h1 } = await limitedAtD();
    history.accept(S2, LIMIT_FUNCTION, imageOf("2"));
    history.accept(S3, OTHER_EDIT, imageOf("3"));
    expect(await reconciler.occurrenceVerdict("demo", S2, h1)).toMatchObject({
      verdict: "suspended",
      diagnostics: [
        {
          code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
          repair: { params: { reason: "successor-required" } },
        },
      ],
    });
    await reconciler.idle();
    expect((await service.open("demo"))!.head).toMatchObject({
      baseRevisionId: h1.revisionId,
      admittedAgainst: S3,
    });
    expect(await reconciler.status("demo")).toMatchObject({
      eligibility: "eligible",
      selector: S3,
    });
  });

  it("retries a faulted successor write after its backoff with no further activation", async () => {
    const history = acceptedHistory();
    history.accept(D, LIMIT_CONSTANT, imageOf("1"), true);
    let failing = 1;
    const opened = lane(
      history,
      new MemoryProgramBacking(),
      (inner) =>
        new Proxy(inner, {
          get(target, key) {
            if (key === "update") {
              return async (request: Parameters<typeof inner.update>[0]) => {
                if (failing > 0) {
                  failing -= 1;
                  throw new ProgramStoreError({
                    code: "KST_PROGRAM_STORE_RECORD_INVALID",
                    fault: "system",
                    message: "store down",
                    repair: { id: "report-system-fault", params: { reason: "io" } },
                  } as never);
                }
                return inner.update(request);
              };
            }
            const value = Reflect.get(target, key, target) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      20,
    );
    const created = await opened.service.create({ programId: "demo", files: files(LIMITED) });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    expect(await opened.reconciler.recover()).toEqual([]);
    history.accept(S2, LIMIT_FUNCTION, imageOf("2"));
    expect(await opened.reconciler.occurrenceVerdict("demo", S2, created.revision)).toMatchObject({
      verdict: "suspended",
    });
    await opened.reconciler.idle();
    expect(failing).toBe(0);
    expect((await opened.reconciler.status("demo"))!.diagnostics.map((row) => row.code)).toEqual([
      "KST_PROGRAM_ACTIVATION_NOT_READY",
      "KST_PROGRAM_RECONCILIATION_FAILED",
    ]);
    // Only reads from here: the retry writes the successor.
    await expect
      .poll(async () => (await opened.reconciler.status("demo"))?.eligibility, { timeout: 5_000 })
      .toBe("eligible");
    expect((await opened.service.open("demo"))!.head).toMatchObject({
      baseRevisionId: created.revision.revisionId,
      admittedAgainst: S2,
    });
  });
});

describe("Program standing demands after retries and at stop", () => {
  function failingUpdates(failing: { count: number }) {
    return (inner: MemoryProgramStore<ProgramMaterialV1>) =>
      new Proxy(inner, {
        get(target, key) {
          if (key === "update") {
            return async (request: Parameters<typeof inner.update>[0]) => {
              if (failing.count > 0) {
                failing.count -= 1;
                throw new ProgramStoreError({
                  code: "KST_PROGRAM_STORE_RECORD_INVALID",
                  fault: "system",
                  message: "store down",
                  repair: { id: "report-system-fault", params: { reason: "io" } },
                } as never);
              }
              return inner.update(request);
            };
          }
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
  }

  it("runs an activation made during the backoff once it passes, after the retries are spent", async () => {
    const history = acceptedHistory();
    history.accept(D, LIMIT_CONSTANT, imageOf("1"), true);
    // The first activation and its four retries fault; the store is healthy from then on.
    const failing = { count: 5 };
    const clock = manualClock();
    const opened = lane(history, new MemoryProgramBacking(), failingUpdates(failing), 50, clock);
    const created = await opened.service.create({ programId: "demo", files: files(LIMITED) });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    expect(await opened.reconciler.recover()).toEqual([]);
    history.accept(S2, LIMIT_FUNCTION, imageOf("2"));
    expect(await opened.reconciler.eligibility("demo", { activate: true })).toMatchObject({
      kind: "pending",
    });
    // Each retry waits its doubled backoff: 50, 100, 200 and 400 ms.
    for (const delayMs of [50, 100, 200, 400]) {
      await expect.poll(() => clock.pending(), { interval: 5 }).toBe(1);
      clock.advance(delayMs - 1);
      expect(clock.pending()).toBe(1);
      clock.advance(1);
    }
    await expect.poll(() => failing.count, { interval: 5 }).toBe(0);
    await opened.reconciler.idle();
    expect(clock.pending()).toBe(0);
    // Inside the last fault's backoff (0.8 s): nothing runs now, the demand waits it out.
    expect(await opened.reconciler.eligibility("demo", { activate: true })).toMatchObject({
      kind: "pending",
    });
    await expect.poll(() => clock.pending(), { interval: 5 }).toBe(1);
    clock.advance(800);
    await expect
      .poll(async () => (await opened.reconciler.status("demo"))?.eligibility, { timeout: 5_000 })
      .toBe("eligible");
  });

  it("runs a standing demand only at the newer of two occurrences accepted in one tick", async () => {
    const history = acceptedHistory();
    history.accept(D, LIMIT_CONSTANT, imageOf("1"), true);
    // The first requalification faults; its retry waits on the manual clock, so the demand stands.
    const failing = { count: 1 };
    const clock = manualClock();
    const opened = lane(history, new MemoryProgramBacking(), failingUpdates(failing), 50, clock);
    const created = await opened.service.create({ programId: "demo", files: files(LIMITED) });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    expect(await opened.reconciler.recover()).toEqual([]);
    history.accept(S2, LIMIT_FUNCTION, imageOf("2"));
    expect(await opened.reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "pending",
    });
    await expect.poll(() => clock.pending(), { interval: 5 }).toBe(1);
    await opened.reconciler.idle();
    expect(failing.count).toBe(0);
    history.clearLoads();
    // S3 is overtaken before its demand run starts: only S4 is loaded and admits the successor.
    history.accept(S3, { ...LIMIT_FUNCTION, "src/Other.tsx": "export const other = 1;\n" });
    history.accept(S4, { ...LIMIT_FUNCTION, "src/Other.tsx": "export const other = 2;\n" });
    await opened.reconciler.idle();
    expect(history.loads).not.toContain(S3.acceptedRecordId);
    expect((await opened.service.open("demo"))!.head).toMatchObject({
      baseRevisionId: created.revision.revisionId,
      admittedAgainst: S4,
    });
    expect(await opened.reconciler.status("demo")).toMatchObject({
      eligibility: "eligible",
      selector: S4,
    });
    expect(clock.pending()).toBe(0);
    // The pending eligibility waits out ACTIVATE.waitMs by design, past the 5 s default.
  }, 15_000);

  it("answers a waiting activation at once when the reconciler closes", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const { service, reconciler } = lane(history);
    await created(service);
    expect(await reconciler.recover()).toEqual([]);
    history.accept(S2, WITH_BADGE_EDITED, imageOf("2"));
    const started = Date.now();
    // A read that requalifies nothing waits for a settlement nothing will run.
    const waiting = reconciler.eligibility("demo", { waitMs: 30_000 });
    // The waiter has evaluated and is waiting for a change.
    await new Promise((resolve) => setTimeout(resolve, 50));
    reconciler.close();
    expect(await waiting).toMatchObject({ kind: "pending", reason: "compatibility-pending" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("Program module ids follow application resolution", () => {
  for (const [name, app, moved] of [
    [
      "an import that resolves to a renamed file",
      { "src/Badge.ts": "export function AppBadge() { return 1 as any; }\n" },
      true,
    ],
    [
      "an imported component redeclared as a const",
      { "src/Badge.tsx": "export const AppBadge = () => <b>badge</b>;\n" },
      false,
    ],
  ] as const) {
    it(`activates, never KST_ADMISSION_ARTIFACT_MISMATCH, for ${name}`, async () => {
      const history = acceptedHistory();
      history.accept(D, WITH_BADGE, imageOf("1"), true);
      const { service, reconciler } = lane(history);
      const h1 = await service.create({ programId: "demo", files: files(PANEL) });
      if (h1.kind !== "saved") throw new Error(JSON.stringify(h1));
      expect(await reconciler.recover()).toEqual([]);
      history.accept(S2, app, imageOf("2"));
      const answer = await reconciler.eligibility("demo", ACTIVATE);
      if (answer.kind !== "eligible") throw new Error(JSON.stringify(answer));
      const head = (await service.open("demo"))!.head;
      expect(head.material.modules.map(({ path, source }) => ({ path, source }))).toEqual(
        h1.revision.material.modules.map(({ path, source }) => ({ path, source })),
      );
      // The module's NF id names where its import resolves: a move writes a successor.
      if (moved) {
        expect(head).toMatchObject({
          revisionId: answer.head,
          baseRevisionId: h1.revision.revisionId,
        });
        expect(head.material.modules.map((module) => module.moduleId)).not.toEqual(
          h1.revision.material.modules.map((module) => module.moduleId),
        );
      }
    }, 20_000);
  }
});

// Verdicts prepared on demand for an occurrence nothing prepared (a rebind's successor).
describe("Program on-demand verdicts", () => {
  async function unprepared() {
    const lane = await started();
    // Accepted without its progress event and overtaken by S3 (a rebind's successor behind the
    // current occurrence): nothing prepares S2, and the head's saves and records land at S3.
    lane.history.accept(S2, WITH_BADGE_EDITED, imageOf("2"), true);
    lane.history.accept(S3, WITH_BADGE_EDITED, imageOf("3"), true);
    expect(await lane.reconciler.preparedVerdict("demo", S2)).toBeNull();
    return lane;
  }
  const loadsOf = (lane: Awaited<ReturnType<typeof unprepared>>, at: Selector) =>
    lane.history.loads.filter((id) => id === at.acceptedRecordId).length;

  it("judges the head read at each call: a head saved after a cached verdict is judged anew", async () => {
    const lane = await unprepared();
    const { service, reconciler, head } = lane;
    expect(await reconciler.occurrenceVerdict("demo", S2)).toMatchObject({
      revisionId: head,
      verdict: "qualified",
      settled: false,
    });
    const next = await service.update({
      programId: "demo",
      expectedHead: head,
      files: files(PANEL_V2),
    });
    if (next.kind !== "saved") throw new Error(JSON.stringify(next));
    expect(await reconciler.occurrenceVerdict("demo", S2)).toMatchObject({
      revisionId: next.revision.revisionId,
      verdict: "qualified",
      settled: false,
    });
    // The earlier head is still judged for a mount that runs it, from the same cache.
    const loads = loadsOf(lane, S2);
    const old = (await service.history("demo"))!.find((row) => row.revisionId === head)!;
    expect(await reconciler.occurrenceVerdict("demo", S2, old)).toMatchObject({
      revisionId: head,
      verdict: "qualified",
    });
    expect(loadsOf(lane, S2)).toBe(loads);
  });

  it("judges a revision once per occurrence, keeps at most 32 and writes nothing", async () => {
    const lane = await unprepared();
    const { service, reconciler, head } = lane;
    const next = await service.update({
      programId: "demo",
      expectedHead: head,
      files: files(PANEL_V2),
    });
    if (next.kind !== "saved") throw new Error(JSON.stringify(next));
    const old = (await service.history("demo"))!.find((row) => row.revisionId === head)!;

    // Single-flight: concurrent asks share one load and one judgement.
    const before = loadsOf(lane, S2);
    const both = await Promise.all([
      reconciler.occurrenceVerdict("demo", S2, old),
      reconciler.occurrenceVerdict("demo", S2, old),
    ]);
    expect(both).toEqual([
      expect.objectContaining({ revisionId: head, verdict: "qualified" }),
      both[0],
    ]);
    expect(loadsOf(lane, S2)).toBe(before + 1);
    expect(await reconciler.occurrenceVerdict("demo", S2, old)).toBe(both[0]);
    expect(loadsOf(lane, S2)).toBe(before + 1);
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: head, selector: S2 }),
    ).toBeNull();

    // Bounded: 32 more revisions evict the oldest; the newest stays cached.
    const unsaved = (index: number) => ({
      revisionId: `mpr1_b3:${index.toString(16).padStart(32, "0")}`,
      material: old.material,
    });
    for (let index = 0; index < 32; index += 1)
      await reconciler.occurrenceVerdict("demo", S2, unsaved(index));
    const filled = loadsOf(lane, S2);
    await reconciler.occurrenceVerdict("demo", S2, unsaved(31));
    expect(loadsOf(lane, S2)).toBe(filled);
    await reconciler.occurrenceVerdict("demo", S2, old);
    expect(loadsOf(lane, S2)).toBe(filled + 1);
  });
});

describe("Program activation gate", () => {
  it("grants a basis only for the eligible head at the current occurrence", async () => {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const opened = lane(history);
    const head = await created(opened.service);
    const { reconciler } = opened;
    const gate = (at: Selector, programId = "demo", waitMs?: number) =>
      reconciler.activationBasis({
        programId,
        selector: at,
        ...(waitMs === undefined ? {} : { waitMs }),
      });

    expect(await gate(D)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: { params: { reason: "recovery-pending", programId: "demo" } },
        },
      ],
    });
    await reconciler.recover();
    const basis = await gate(D);
    if (!basis.ok) throw new Error(JSON.stringify(basis.diagnostics));
    expect(basis.revision.revisionId).toBe(head);
    expect(basis.selector).toEqual(D);
    // The basis issues exactly the client message for the delivered image.
    const issued = await issueProgramClientSuccessor(
      {
        revision: basis.revision,
        occurrence: await history.port.loadAcceptedRevision(basis.selector),
      },
      {
        bases: opened.service,
        newActivationId: () => "0f8fad5b-d9cb-469f-a165-70867728950e",
      },
    );
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
    expect(programSuccessorFacts(issued.successor({ basis: null })).binding).toMatchObject({
      programRevisionId: head,
      acceptedSelector: D,
      clientReleaseImageId: imageOf("1"),
      activationId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    });
    expect(await gate(D, "missing")).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "missing" } } },
      ],
    });

    // A newer occurrence: the old image is no longer current once it settles.
    history.accept(S2, WITH_BADGE_EDITED, imageOf("2"));
    expect(await gate(D)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: { params: { reason: "compatibility-pending" } },
        },
      ],
    });
    // A bounded wait sees the settlement.
    expect(await gate(S2, "demo", 5_000)).toMatchObject({
      ok: true,
      selector: S2,
      revision: { revisionId: head },
    });
    expect(await gate(D)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
          repair: {
            id: "reload-current-release",
            params: {
              reason: "image-not-current",
              acceptedRevisionId: S2.acceptedRevisionId,
            },
          },
        },
      ],
    });

    // A suspended head refuses with its coded repair, at the activation that requalified it.
    history.accept(S3, WITHOUT_BADGE, imageOf("3"));
    const refused = await gate(S3, "demo", 5_000);
    expect(refused.ok).toBe(false);
    if (!refused.ok)
      expect(refused.diagnostics.map((row) => row.code)).toEqual([
        "KST_PROGRAM_SUSPENDED",
        "KST_UNRESOLVED_IMPORT",
      ]);
    // A pending answer returns once its bound expires.
    history.accept(S4, WITH_BADGE, imageOf("4"));
    expect(await reconciler.eligibility("demo", { waitMs: 20 })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
  });
});

// A live ephemeral program is enumerated, requalified and gated like a durable
// one, with its compatibility records, successors and suspension held in its memory store.
describe("ephemeral programs in reconciliation", () => {
  const LIVE = "churn-report-a1" as ProgramId;
  const LIVE_MAIN = `karst-programs/${LIVE}/Main.tsx`;
  const PLAIN = "export function Panel() { return <div>plain</div>; }\n";
  const OUTSIDE_ROSTER = { ...WITH_BADGE, "src/Other.tsx": "export const other = 1;\n" };
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  /**
   * A durable filesystem store holding "demo", and LIVE as a live ephemeral program, both at D.
   * `wrap` replaces the service the reconciler sees.
   */
  async function ephemeralLane(
    wrap?: (service: ProgramService, lifetimes: ProgramLifetimes) => ProgramService,
  ) {
    const history = acceptedHistory();
    history.accept(D, WITH_BADGE, imageOf("1"), true);
    const root = await mkdtemp(join(tmpdir(), "karst-program-reconcile-ephemeral-"));
    const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    const lease = await acquireProjectMutationLease(project);
    cleanups.push(async () => {
      await lease.close().catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    });
    const durable = new FsProgramStore(project, lease, {
      projectId: PROJECT,
      material: MATERIAL,
    });
    const lifetimes = createProgramLifetimes({ durable, marked: (id) => ids.ephemeral(id) });
    const generation = {
      open: async () => undefined,
      mark: async () => {
        throw new Error("no conversation create here");
      },
    };
    const ids = createProgramIds({
      lifetimes,
      durable,
      generation: generation as unknown as Pick<FsProgramGenerationStore, "open" | "mark">,
    });
    ids.recover([]);
    ids.marked(LIVE, { persistence: "ephemeral", invocation: null });
    const service = createProgramService({
      ids,
      store: durable,
      history: history.port,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    const reconciler = createProgramReconciler({
      service: wrap?.(service, lifetimes) ?? service,
      history: history.port,
    });
    history.subscribe(reconciler.observe);
    const durableHead = await created(service);
    const live = await service.create({
      programId: LIVE,
      files: [{ path: LIVE_MAIN, source: PANEL }],
      persistence: "ephemeral",
    });
    if (live.kind !== "saved") throw new Error(JSON.stringify(live));
    expect(await reconciler.recover()).toEqual([]);
    const programRoot = programStoreDirectory(project.karstDirectory);
    /** Durable program record files (relative paths) whose bytes name `programId`. */
    async function onDisk(programId: string): Promise<string[]> {
      const found: string[] = [];
      for (const directory of await readdir(programRoot).catch(() => [] as string[])) {
        for (const name of await readdir(join(programRoot, directory))) {
          if ((await readFile(join(programRoot, directory, name), "utf8")).includes(programId))
            found.push(`${directory}/${name}`);
        }
      }
      return found.sort();
    }
    return {
      history,
      service,
      reconciler,
      lifetimes,
      ids,
      durableHead,
      head: live.revision.revisionId,
      onDisk,
    };
  }

  it("requalifies a live program beside a durable one at its own activation, keeping it across an edit outside its roster", async () => {
    const { history, service, reconciler, durableHead, head, onDisk } = await ephemeralLane();
    expect((await service.list()).map((program) => program.programId)).toEqual(["demo", LIVE]);
    expect(await reconciler.eligibility(LIVE)).toMatchObject({
      kind: "eligible",
      head,
      selector: D,
    });

    history.accept(S2, OUTSIDE_ROSTER, imageOf("2"));
    await reconciler.idle();
    expect(await reconciler.preparedVerdict(LIVE, S2)).toBeNull();
    // Settled in the program's memory store at its activation: the same head, no successor revision.
    expect(await reconciler.eligibility(LIVE, ACTIVATE)).toMatchObject({
      kind: "eligible",
      head,
      selector: S2,
    });
    expect(
      await service.compatibilityFor({ programId: LIVE, revisionId: head, selector: S2 }),
    ).toMatchObject({ verdict: "qualified", diagnostics: [] });
    expect((await service.history(LIVE))?.map((row) => row.revisionId)).toEqual([head]);
    // The durable program nobody activated has no record at S2 yet.
    expect(
      await service.compatibilityFor({ programId: "demo", revisionId: durableHead, selector: S2 }),
    ).toBeNull();
    expect(await reconciler.eligibility("demo", ACTIVATE)).toMatchObject({
      kind: "eligible",
      head: durableHead,
      selector: S2,
    });
    expect(await onDisk(LIVE)).toEqual([]);
    expect(
      (await onDisk("demo")).filter((path) => path.startsWith(PROGRAM_COMPATIBILITY_DIRECTORY)),
    ).toHaveLength(2);
  });

  it("writes a live program's successor into its memory store at its activation", async () => {
    const { history, service, reconciler, ids, onDisk } = await ephemeralLane();
    const LIMITS = "limits-live-b2" as ProgramId;
    ids.marked(LIMITS, { persistence: "ephemeral", invocation: null });
    history.accept(S2, LIMIT_CONSTANT, imageOf("2"));
    const created = await service.create({
      programId: LIMITS,
      persistence: "ephemeral",
      files: [{ path: `karst-programs/${LIMITS}/Main.tsx`, source: LIMITED }],
    });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    history.accept(S3, LIMIT_FUNCTION, imageOf("3"));
    const eligible = await reconciler.eligibility(LIMITS, ACTIVATE);
    if (eligible.kind !== "eligible") throw new Error(JSON.stringify(eligible));
    expect(eligible).toMatchObject({ selector: S3, revision: { baseRevisionId: created.head } });
    expect(abisOf(eligible.revision.material)).toEqual(["linked-call/1"]);
    expect((await service.history(LIMITS))?.map((row) => row.revisionId)).toEqual([
      eligible.head,
      created.head,
    ]);
    expect(service.persistence(LIMITS)).toBe("ephemeral");
    expect(await onDisk(LIMITS)).toEqual([]);
  });

  it("refuses to save a live head that needs a successor, then saves the successor its activation wrote", async () => {
    const { history, service, reconciler, ids, onDisk } = await ephemeralLane();
    const LIMITS = "limits-live-b3" as ProgramId;
    ids.marked(LIMITS, { persistence: "ephemeral", invocation: null });
    history.accept(S2, LIMIT_CONSTANT, imageOf("2"));
    const created = await service.create({
      programId: LIMITS,
      persistence: "ephemeral",
      files: [{ path: `karst-programs/${LIMITS}/Main.tsx`, source: LIMITED }],
    });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    history.accept(S3, LIMIT_FUNCTION, imageOf("3"));
    const refused = await service.saveEphemeral(
      { programId: LIMITS, expectedHead: created.head },
      async () => undefined,
    );
    expect(refused).toMatchObject({
      kind: "refused",
      selector: S3,
      diagnostics: [
        {
          code: "KST_PROGRAM_SAVE_REFUSED",
          repair: { params: { reason: "incompatible", settledHead: created.head } },
        },
        {
          code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
          repair: { params: { reason: "successor-required" } },
        },
      ],
    });
    expect(await onDisk(LIMITS)).toEqual([]);
    const eligible = await reconciler.eligibility(LIMITS, ACTIVATE);
    if (eligible.kind !== "eligible") throw new Error(JSON.stringify(eligible));
    expect(
      await service.saveEphemeral(
        { programId: LIMITS, expectedHead: eligible.head },
        async () => undefined,
      ),
    ).toMatchObject({ kind: "saved", head: eligible.head });
    expect(service.persistence(LIMITS)).toBe("durable");
  });

  it("suspends a live program on a removed import with repair, retaining its source in memory, until an update repairs it", async () => {
    const { history, service, reconciler, head, onDisk } = await ephemeralLane();
    history.accept(S2, WITHOUT_BADGE, imageOf("2"));
    await reconciler.idle();

    const suspended = refusal(await reconciler.eligibility(LIVE, ACTIVATE));
    expect(suspended).toMatchObject({ kind: "suspended", head, selector: S2 });
    expect(suspended.diagnostics.map((row) => row.code)).toEqual([
      "KST_PROGRAM_SUSPENDED",
      "KST_UNRESOLVED_IMPORT",
    ]);
    expect(suspended.diagnostics[0]).toMatchObject({
      fault: "user",
      repair: {
        id: "resubmit-program",
        params: { reason: "program-suspended", programId: LIVE, revisionId: head },
      },
    });
    expect(await reconciler.status(LIVE)).toMatchObject({
      eligibility: "suspended",
      suspension: {
        revisionId: head,
        selector: S2,
        diagnostics: [{ code: "KST_UNRESOLVED_IMPORT" }],
      },
    });
    // The head and its source stay in memory; nothing about the program reached the disk.
    const retained = (await service.open(LIVE))?.head;
    expect(retained?.revisionId).toBe(head);
    expect(retained?.material.modules.map((module) => module.path)).toEqual([LIVE_MAIN]);
    expect(retained?.material.modules[0]?.source).toContain(
      `import { AppBadge } from "../../src/Badge";`,
    );
    expect(service.persistence(LIVE)).toBe("ephemeral");
    expect(await onDisk(LIVE)).toEqual([]);

    // The offered repair: an admitted update clears the suspension through ordinary qualification.
    const repaired = await service.update({
      programId: LIVE,
      expectedHead: head,
      files: [{ path: LIVE_MAIN, source: PLAIN }],
    });
    if (repaired.kind !== "saved") throw new Error(JSON.stringify(repaired));
    expect(await reconciler.eligibility(LIVE)).toMatchObject({
      kind: "eligible",
      head: repaired.head,
      selector: S2,
    });
    expect(await service.suspensionFor(LIVE)).toBeNull();
    expect((await service.history(LIVE))?.map((row) => row.revisionId)).toEqual([
      repaired.head,
      head,
    ]);
    expect(await onDisk(LIVE)).toEqual([]);
  });

  it("stops enumerating a program once it ended", async () => {
    const { history, service, reconciler, lifetimes } = await ephemeralLane();
    await lifetimes.end(LIVE, "discarded");
    expect((await service.list()).map((program) => program.programId)).toEqual(["demo"]);
    history.accept(S2, WITHOUT_BADGE, imageOf("2"));
    expect(await reconciler.recover()).toEqual([]);
    // An ended program is terminal, never KST_PROGRAM_HEAD_CONFLICT `missing`.
    const ended = [
      { code: "KST_PROGRAM_ENDED", repair: { params: { reason: "discarded", programId: LIVE } } },
    ];
    expect(await reconciler.eligibility(LIVE)).toMatchObject({ kind: "ended", diagnostics: ended });
    expect(await reconciler.activationBasis({ programId: LIVE, selector: S2 })).toMatchObject({
      ok: false,
      diagnostics: ended,
    });
    expect(await reconciler.status(LIVE)).toBeNull();
    expect(await reconciler.eligibility("never-created")).toMatchObject({
      kind: "missing",
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
  });

  it("forgets an ended program's recorded fault on program end", async () => {
    // LIVE's requalification faults: its first activation at S2 records a KST_PROGRAM_RECONCILIATION_FAILED fault for it.
    let failing = false;
    const { history, reconciler, lifetimes } = await ephemeralLane((service) => ({
      ...service,
      async prepareRequalification(request) {
        if (failing && request.programId === LIVE) throw new Error("requalification unreadable");
        return service.prepareRequalification(request);
      },
    }));
    failing = true;
    history.accept(S2, OUTSIDE_ROSTER, imageOf("2"));
    expect(await reconciler.eligibility(LIVE, { activate: true })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
    await reconciler.idle();
    expect(
      (await reconciler.recover()).map((row) => [row.code, row.repair.params?.programId]),
    ).toEqual([["KST_PROGRAM_RECONCILIATION_FAILED", LIVE]]);
    // The runtime's end path drops it; nothing reconciles the ended program again.
    lifetimes.teardown("reconciler", (change) => {
      reconciler.programEnded(change.programId);
    });
    await lifetimes.end(LIVE, "released");
    expect(await reconciler.recover()).toEqual([]);
  });

  it("records no fault when a program ends while it is being reconciled", async () => {
    // LIVE ends just before its requalification: preparation reports KST_PROGRAM_ENDED, which means the
    // program is gone, like KST_PROGRAM_HEAD_CONFLICT `missing`, not a KST_PROGRAM_RECONCILIATION_FAILED fault.
    let ending = false;
    const { history, reconciler } = await ephemeralLane((service, lifetimes) => ({
      ...service,
      async prepareRequalification(request) {
        if (ending && request.programId === LIVE) {
          ending = false;
          await lifetimes.end(LIVE, "discarded");
        }
        return service.prepareRequalification(request);
      },
    }));
    ending = true;
    history.accept(S2, OUTSIDE_ROSTER, imageOf("2"));
    expect(await reconciler.eligibility(LIVE, { activate: true })).toMatchObject({
      kind: "pending",
      reason: "compatibility-pending",
    });
    await reconciler.idle();
    expect(ending).toBe(false);
    expect(await reconciler.recover()).toEqual([]);
    expect(await reconciler.eligibility(LIVE)).toMatchObject({
      kind: "ended",
      diagnostics: [{ code: "KST_PROGRAM_ENDED" }],
    });
  });
});

describe("accepted progress fan-out", () => {
  it("reaches late subscribers, contains a throwing listener and unsubscribes", () => {
    const fanout = createAcceptedProgressFanout();
    const event = {
      kind: "acceptance",
      accepted: { ...D },
    } as unknown as AcceptedProjectProgressEventV1;
    const seen: string[] = [];
    fanout.emit(event);
    const stopThrowing = fanout.subscribe(() => {
      throw new Error("listener fault");
    });
    const stop = fanout.subscribe((row) => seen.push(row.kind));
    expect(() => fanout.emit(event)).not.toThrow();
    expect(seen).toEqual(["acceptance"]);
    stop();
    stopThrowing();
    fanout.emit(event);
    expect(seen).toEqual(["acceptance"]);
  });
});
