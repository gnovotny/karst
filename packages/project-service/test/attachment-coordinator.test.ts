// Placement admission and retention. The coordinator's one
// succession sequence, its two verdicts, durable selection facts, restart, expiry and the hooks
// setting, over a real compiled base, real program revisions and the real facts store on disk.
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring";
import { normalizeProjectModules } from "@karst/nf-transform";
import type { AttachmentCorrespondenceV1 } from "@karst/client-compiler";
import { carryAttachmentContractV1 } from "../src/attachment-qualification.js";
import {
  projectCorrespondenceIndexOfV1,
  acceptedProjectCorrespondence,
  authoredSiteRefKey,
  refuseAttachmentSelectionV1,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type SlotId,
} from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveColdSemanticProject } from "../../authoring/src/project-derive";
import {
  declarationCorrespondenceEvidenceV1,
  prepareDirectAuthoredSiteCorrespondenceV2,
} from "../../authoring/src/project-revision-preparer";
import type { AttachmentSupportTableV1 } from "../../client-compiler/src/compile/attachment-hooks";
import { prepareApplicationClient } from "../../client-compiler/src/compile/application-interpreter";
import { attachmentSupportFromTablesV1 } from "../../client-compiler/src/compile/attachment-support";
import { clientInputForRevision } from "../../client-compiler/src/compile/client-input";
import { emitRevision } from "../../client-compiler/src/compile/emit-revision";
import { interpretedAttachmentSupportV1 } from "../../client-compiler/src/compile/interpreted-attachment-support";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";
import { hex } from "../../atlas/test/attachment-selection-fixtures";

import { nodeAtomicFileSystem, type AtomicFileSystem } from "../src/atomic-store.js";
import {
  createAttachmentCoordinatorV1,
  type AttachmentCoordinatorPortsV1,
  type AttachmentCoordinatorV1,
  type AttachmentStateV1,
  type AttachmentSuccessionResultV1,
} from "../src/attachment-coordinator.js";
import {
  AttachmentSelectionStoreError,
  FsAttachmentSelectionFactsStore,
  attachmentSelectionFactsPath,
  type AttachmentSelectionFactsStore,
} from "../src/attachment-selection-store.js";
import {
  createAttachmentSiteRebaserV1,
  type AttachmentCorrespondenceHistoryV1,
  type AttachmentRebaseResultV1,
} from "../src/attachment-correspondence.js";
import { programMaterialDriftV1 } from "../src/program-activation-record.js";
import { programMaterialCodecV1, type ProgramMaterialV1 } from "../src/program-assembly.js";
import type { FsProgramGenerationStore } from "../src/program-generation-store.js";
import { createProgramIds, type ProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes, type ProgramLifetimes } from "../src/program-lifetimes.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import { programCompatibilityId } from "../src/program-records.js";
import { createProgramSaver } from "../src/program-save.js";
import {
  createProgramService,
  type ProgramService,
  type ProgramServicePorts,
} from "../src/program-service.js";
import { createSourceTargetQueueV1 } from "../src/source-target-authoring.js";
import {
  PROGRAM_SAVE_UNSETTLED,
  ProgramStoreError,
  MemoryProgramBacking,
  MemoryProgramStore,
} from "../src/program-store.js";
import {
  acquireProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseRoot,
} from "../src/mutation-lease.js";
import { parseProjectInstanceId } from "../src/project-lifecycle.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/**
 * Host admission runs unchanged unless a test sets `fault`, which is called with the candidate's
 * running Program IDs before admission and may throw.
 */
const admission = vi.hoisted(() => ({
  fault: null as ((programIds: readonly string[]) => void) | null,
}));
vi.mock("../src/attachment-selection-admission.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/attachment-selection-admission.js")>();
  return {
    ...actual,
    admitAttachmentExecutionSelectionV1: (
      ...args: Parameters<typeof actual.admitAttachmentExecutionSelectionV1>
    ) => {
      admission.fault?.(args[0].composition.entries.map((entry) => entry.programId));
      return actual.admitAttachmentExecutionSelectionV1(...args);
    },
  };
});

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];
const coordinators: AttachmentCoordinatorV1[] = [];

afterEach(async () => {
  admission.fault = null;
  for (const coordinator of coordinators.splice(0)) coordinator.close();
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

const PROJECT = (() => {
  const parsed = parseProjectInstanceId("local-app:orders");
  if (!parsed.ok) throw new Error("fixture project id");
  return parsed.value;
})();

const APP = [
  {
    path: "app/rows.tsx",
    source: `export default function Rows() { return <div><button>Edit</button><i>x</i></div>; }\n`,
  },
];
const ENTRY = "karst-programs/badge/Main.tsx";
const BADGE = `export function Badge() { return <span>new</span>; }\n`;

/** One real hooked compile of the app; every test base runs these exact tables. */
let compiled:
  | Promise<{
      readonly roster: AuthoredSiteRoster;
      readonly tables: ReadonlyMap<SlotId, AttachmentSupportTableV1>;
    }>
  | undefined;
function compile() {
  compiled ??= (async () => {
    const project = await normalizeProjectModules(APP, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "attachment-coordinator",
      walEpoch: "t06",
      seq: 0,
      projectId: `npr2_b3:${hex("7")}`,
    } as never);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "attachment-coordinator",
      authoredSiteRoster: roster,
      attachmentHooks: true,
    });
    const library = await frozenClientLibraryFixture();
    const ecosystem = await frozenEcosystemModuleFixture();
    const output = await emitRevision(
      input,
      Object.assign(async () => ecosystem, { library }),
    );
    return { roster, tables: output.attachmentSupport! };
  })();
  return compiled;
}

function elementRef(roster: AuthoredSiteRoster, tag: string): AuthoredSiteRef {
  return roster.rows.find(
    (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === tag,
  )!.ref;
}

/** A real accepted record; `seq` distinguishes bases. */
function acceptedAt(seq: number, attachmentHooks = true): AcceptedProjectRevisionV3 {
  const digit = ((seq % 9) + 1).toString();
  const occurrence = {
    // Opening records (seq 0) need no correspondence; the session names the base.
    head: { sessionId: `s${seq}`, walEpoch: "epoch", seq: 0, projectId: `npr2_b3:${hex(digit)}` },
    sourceManifestId: `sm1_b3:${hex("8")}`,
    projectAssetManifestId: `pam1_b3:${hex("9")}`,
    normalizedProjectRevisionId: `npr2_b3:${hex(digit)}`,
  } as const;
  const acceptedRevisionId = acceptedProjectRevisionIdV2(occurrence as never);
  return acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
      ...(attachmentHooks ? { attachmentHooks: true } : {}),
    },
    acceptedRevisionId,
    ...occurrence,
    derivedManifestId: `dm2_b3:${hex("a")}`,
    derivationAuthority: { kind: "derivation-context", derivationContextId: `dc1_b3:${hex("b")}` },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: `prep3_b3:${hex("c")}`,
      assessment: { kind: "admission-assessment", admissionAssessmentId: `aa2_b3:${hex("d")}` },
    }),
    authoredSites: { rosterId: `b3:${hex(digit)}`, lineageWitnessIds: [] },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  } as never);
}

const A = acceptedAt(1);
const B = acceptedAt(2);
const C = acceptedAt(3);
const ALL = [A, B, C, acceptedAt(4), acceptedAt(1, false), acceptedAt(2, false)];

const identity = (refs: readonly AuthoredSiteRef[]): AttachmentCorrespondenceV1 => ({
  authoredSites: refs.map((ref) => ({ kind: "preserve" as const, previous: ref, next: ref })),
});
const removing = (refs: readonly AuthoredSiteRef[]): AttachmentCorrespondenceV1 => ({
  authoredSites: refs.map((ref) => ({ kind: "remove" as const, previous: ref })),
});

class ManualClock {
  time = 1_000_000;
  now = (): number => this.time;
  #timers = new Map<number, { readonly at: number; readonly callback: () => void }>();
  #next = 0;
  readonly delays: number[] = [];
  setTimeout = (callback: () => void, delayMs: number): unknown => {
    this.delays.push(delayMs);
    const handle = this.#next++;
    this.#timers.set(handle, { at: this.time + delayMs, callback });
    return handle;
  };
  clearTimeout = (handle: unknown): void => {
    this.#timers.delete(handle as number);
  };
  advance(ms: number): void {
    this.time += ms;
    for (const [handle, timer] of [...this.#timers]) {
      if (timer.at > this.time) continue;
      this.#timers.delete(handle);
      timer.callback();
    }
  }
}

interface Lane {
  readonly project: ProjectMutationLeaseRoot;
  readonly lease: ProjectMutationLease;
  readonly service: ProgramService;
  readonly clock: ManualClock;
  /** Correspondence answered per (from, to) seq pair; identity by default. */
  readonly pairing: Map<
    string,
    (
      refs: readonly AuthoredSiteRef[],
    ) => AttachmentCorrespondenceV1 | AttachmentRebaseResultV1 | null
  >;
  readonly rebases: string[];
  /** Program verdicts per (revision, base) record id; qualified by default. */
  readonly verdicts: Map<string, "suspended" | "throw" | null>;
  facts(fileSystem?: AtomicFileSystem): FsAttachmentSelectionFactsStore;
  coordinator(overrides?: Partial<AttachmentCoordinatorPortsV1>): AttachmentCoordinatorV1;
  durable(): Promise<unknown>;
  /**
   * A program service over this lane's durable programs with the given ID registry (one process);
   * `store` may wrap the durable store the service writes through.
   */
  serviceWith(
    ids: (durable: MemoryProgramStore<ProgramMaterialV1>) => ProgramServicePorts["ids"],
    store?: (durable: MemoryProgramStore<ProgramMaterialV1>) => ProgramServicePorts["store"],
  ): ProgramService;
}

async function lane(): Promise<Lane> {
  const root = await mkdtemp(join(tmpdir(), "karst-attachment-coordinator-"));
  cleanup.push(root);
  const project: ProjectMutationLeaseRoot = Object.freeze({
    root,
    karstDirectory: join(root, ".karst"),
  });
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  const { tables } = await compile();
  const appFiles = APP.map(({ path, source }) => ({
    path,
    kind: "module" as const,
    bytes: new TextEncoder().encode(source),
  }));
  const backing = new MemoryProgramBacking();
  const serviceWith = (
    ids: (durable: MemoryProgramStore<ProgramMaterialV1>) => ProgramServicePorts["ids"],
    store?: (durable: MemoryProgramStore<ProgramMaterialV1>) => ProgramServicePorts["store"],
  ) => {
    const durable = new MemoryProgramStore({
      projectId: PROJECT,
      material: programMaterialCodecV1(),
      backing,
    });
    return createProgramService({
      ids: ids(durable),
      store: store?.(durable) ?? durable,
      history: {
        readCatalogRecords: () => new Map(),
        accepted: () => A,
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            value: A,
            material: { source: { revision: 1, files: appFiles } },
            work: {},
          }) as never,
      },
      dependencies: async () => ({ dependsOn: () => false }),
      attachments: {
        support: () => attachmentSupportFromTablesV1(tables),
        rebase: async ({ from, to, refs }) => rebase(from, to, refs),
      },
    });
  };
  const service = serviceWith(() => permissiveProgramIdsForTest);
  const clock = new ManualClock();
  const pairing = new Map<
    string,
    (
      refs: readonly AuthoredSiteRef[],
    ) => AttachmentCorrespondenceV1 | AttachmentRebaseResultV1 | null
  >();
  const rebases: string[] = [];
  const verdicts = new Map<string, "suspended" | "throw" | null>();
  const rebase = (
    from: AcceptedProjectRevisionV3,
    to: AcceptedProjectRevisionV3,
    refs: readonly AuthoredSiteRef[],
  ) => {
    const key = `${from.head.sessionId.slice(1)}->${to.head.sessionId.slice(1)}`;
    rebases.push(key);
    const answer = (pairing.get(key) ?? identity)(refs);
    return answer === null
      ? { kind: "unavailable" as const }
      : "kind" in answer
        ? answer
        : { kind: "paired" as const, correspondence: answer };
  };
  const facts = (fileSystem?: AtomicFileSystem) =>
    new FsAttachmentSelectionFactsStore(project, lease, {
      projectId: PROJECT,
      ...(fileSystem === undefined ? {} : { fileSystem }),
    });
  return {
    project,
    lease,
    service,
    clock,
    pairing,
    rebases,
    verdicts,
    facts,
    serviceWith,
    coordinator(overrides = {}) {
      const coordinator: AttachmentCoordinatorV1 = createAttachmentCoordinatorV1({
        projectInstanceId: PROJECT,
        facts: facts(),
        programs: service,
        async verdict({ revision, accepted }) {
          const answer = verdicts.get(`${revision.revisionId}@${accepted.acceptedRecordId}`);
          if (answer === "throw") throw new Error("verdict port failed");
          if (answer === null) return null;
          return answer === "suspended"
            ? {
                verdict: "suspended",
                diagnostics: [
                  {
                    code: "KST_PROGRAM_ACTIVATION_NOT_READY",
                    fault: "user",
                    message: "anchor lost",
                    repair: { id: "repair-program" },
                  },
                ],
              }
            : { verdict: "qualified", diagnostics: [] };
        },
        support: () => attachmentSupportFromTablesV1(tables),
        rebase: async ({ from, to, refs }) => rebase(from, to, refs),
        async loadAccepted(selector) {
          return ALL.find((row) => row.acceptedRecordId === selector.acceptedRecordId) ?? null;
        },
        // Requests act at the coordinator's own base unless a test moves the current revision.
        currentAccepted: () => {
          const base = coordinator.current()?.selection.composition.base;
          return base === undefined
            ? null
            : (ALL.find((row) => row.acceptedRecordId === base.acceptedRecordId) ?? null);
        },
        clock,
        ...overrides,
      });
      coordinators.push(coordinator);
      return coordinator;
    },
    async durable() {
      try {
        return JSON.parse(
          await readFile(attachmentSelectionFactsPath(project.karstDirectory, PROJECT), "utf8"),
        );
      } catch {
        return null;
      }
    },
  };
}

async function badge(service: ProgramService, programId = "badge", persistence?: "ephemeral") {
  const { roster } = await compile();
  const result = await service.create({
    programId,
    ...(persistence === undefined ? {} : { persistence }),
    files: [{ path: `karst-programs/${programId}/Main.tsx`, source: BADGE }],
    attachment: {
      rosterId: A.authoredSites.rosterId,
      operations: [
        {
          operationId: "badge",
          priority: 0,
          kind: "insert-after",
          anchor: elementRef(roster, "button"),
          entry: { modulePath: `karst-programs/${programId}/Main.tsx`, exportName: "Badge" },
        },
      ],
    },
  });
  if (result.kind !== "saved") throw new Error(`expected saved, got ${JSON.stringify(result)}`);
  return result.revision;
}

function admitted(result: AttachmentSuccessionResultV1) {
  if (result.kind === "refused")
    throw new Error(`expected admitted, got ${JSON.stringify(result.diagnostics)}`);
  return result.selection.selection;
}

function refusedWith(result: AttachmentSuccessionResultV1) {
  if (result.kind !== "refused") throw new Error(`expected refused, got ${result.kind}`);
  return result.diagnostics;
}

async function opened(coordinator: AttachmentCoordinatorV1, accepted = A) {
  const selection = await coordinator.forAccepted(accepted);
  if (selection === null) throw new Error("expected an opening selection");
  return selection.selection;
}

const durableEntries = async (target: Lane) =>
  ((await target.durable()) as { payload?: { entries?: unknown[] } } | null)?.payload?.entries ??
  null;

describe("attachment coordinator", () => {
  it("attaches with prepared compatibility, records durable persistence and writes only durable facts", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    expect(opening.scope).toMatchObject({
      epoch: 0,
      predecessorId: null,
      hostIncarnation: expect.any(String),
    });
    expect(opening.composition.entries).toEqual([]);

    const selection = admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    expect(selection.scope).toMatchObject({ epoch: 1, predecessorId: opening.selectionId });
    expect(selection.composition.entries).toEqual([
      expect.objectContaining({
        programId: "badge",
        revisionId: revision.revisionId,
        compatibilityId: programCompatibilityId(revision.revisionId, {
          acceptedRevisionId: A.acceptedRevisionId,
          acceptedRecordId: A.acceptedRecordId,
        }),
        operations: [expect.objectContaining({ operationId: "badge", kind: "insert-after" })],
      }),
    ]);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        programId: "badge",
        status: "active",
        persistence: "durable",
        running: true,
      }),
    ]);
    // The revision records the contract derived at its own base; the selection runs exactly it,
    // with the contract's host.
    expect(selection.composition.entries[0]!.operations).toEqual(
      revision.material.attachment!.contract.operations,
    );
    expect(selection.composition.entries[0]!.host).toEqual(
      revision.material.attachment!.contract.host,
    );
    // The durable row holds exactly program, revision, status, expiry and suspension: no operations, no persistence.
    expect(await durableEntries(target)).toEqual([
      {
        programId: "badge",
        revisionId: revision.revisionId,
        status: "active",
        qualified: {
          basis: { acceptedRevisionId: A.acceptedRevisionId, acceptedRecordId: A.acceptedRecordId },
          contract: JSON.parse(JSON.stringify(revision.material.attachment!.contract)),
        },
        expiresAt: null,
        suspension: null,
      },
    ]);

    expect(
      refusedWith(
        await coordinator.attach({
          programId: "badge",
          expectedSelectionId: selection.selectionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUEST_REFUSED",
        repair: { params: { reason: "already-attached" } },
      },
    ]);
    expect(
      refusedWith(
        await coordinator.attach({ programId: "nope", expectedSelectionId: selection.selectionId }),
      ),
    ).toMatchObject([
      { code: "KST_ATTACHMENT_REQUEST_REFUSED", repair: { params: { reason: "program-missing" } } },
    ]);
    const plain = await target.service.create({
      programId: "plain",
      files: [{ path: "karst-programs/plain/Main.tsx", source: BADGE }],
    });
    expect(plain.kind).toBe("saved");
    expect(
      refusedWith(
        await coordinator.attach({
          programId: "plain",
          expectedSelectionId: selection.selectionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUEST_REFUSED",
        repair: { params: { reason: "not-attachment-program" } },
      },
    ]);
    expect(coordinator.current()?.selection.selectionId).toBe(selection.selectionId);
  }, 120_000);

  // An attachment contract is derived after assembly; the retained head basis must still describe
  // the saved revision, or every activation of an attached program reports KST_PROGRAM_CLIENT_ROSTER_STALE roster-changed.
  it("refuses a member's program as a missing one, entering nothing, and any program while owners are unknown", async () => {
    const target = await lane();
    await badge(target.service);
    const owners = new Map([["badge", "user-ada"]]);
    let known = true;
    const coordinator = target.coordinator({
      programOwner: (programId: string) => {
        if (!known) throw new Error("owners are unknown");
        return owners.get(programId) ?? null;
      },
    });
    const opening = await opened(coordinator);
    const absent = refusedWith(
      await coordinator.attach({ programId: "nope", expectedSelectionId: opening.selectionId }),
    );
    expect(absent).toMatchObject([
      { code: "KST_ATTACHMENT_REQUEST_REFUSED", repair: { params: { reason: "program-missing" } } },
    ]);
    const refused = refusedWith(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    expect(JSON.stringify(refused).replaceAll("badge", "nope")).toBe(JSON.stringify(absent));
    expect(coordinator.current()?.selection.composition.entries).toEqual([]);
    expect(await durableEntries(target)).toBeNull();

    known = false;
    expect(
      refusedWith(
        await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "program-unavailable" } } }]);

    known = true;
    owners.clear();
    admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
  });

  it("retains an attached revision's exact material as its program basis", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const appFiles = APP.map(({ path, source }) => ({
      path,
      kind: "module" as const,
      bytes: new TextEncoder().encode(source),
    }));
    const at = await target.service.programBasisAt({
      revision,
      occurrence: {
        kind: "loaded",
        value: A,
        material: { source: { revision: 1, files: appFiles } },
        work: {},
      } as never,
    });
    if (!at.ok) throw new Error(JSON.stringify(at.diagnostics));
    expect(at.reports).toEqual([]);
    expect(at.basis.material.attachment).toEqual(revision.material.attachment);
    expect(programMaterialDriftV1(revision.material, at.basis.material, "client")).toBeUndefined();
    expect(programMaterialDriftV1(revision.material, at.basis.material, "server")).toBeUndefined();
  }, 120_000);

  it("refuses a request formed against a selection that changed the program since", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    const attached = admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    // Detach against the opening (before the attach) names a different state of the program.
    expect(
      refusedWith(
        await coordinator.detach({ programId: "badge", expectedSelectionId: opening.selectionId }),
      ),
    ).toMatchObject([
      { code: "KST_ATTACHMENT_REQUEST_STALE", repair: { params: { reason: "stale-selection" } } },
    ]);
    const detached = admitted(
      await coordinator.detach({ programId: "badge", expectedSelectionId: attached.selectionId }),
    );
    expect(detached.composition.entries).toEqual([]);
    expect(
      await coordinator.detach({ programId: "badge", expectedSelectionId: attached.selectionId }),
    ).toMatchObject({ kind: "unchanged" });
    expect(await durableEntries(target)).toEqual([]);
  }, 120_000);

  it("rebases source onto the current selection, durably suspends a removed anchor and never resumes on restore", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );

    // A source edit removes the anchor: the source still accepts; the entry is suspended in the same succession.
    target.pairing.set("1->2", removing);
    const atB = (await coordinator.forAccepted(B))!.selection;
    expect(atB.composition.base.acceptedRecordId).toBe(B.acceptedRecordId);
    expect(atB.composition.entries).toEqual([]);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        status: "suspended",
        running: false,
        suspension: {
          diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
          basis: { acceptedRevisionId: B.acceptedRevisionId, acceptedRecordId: B.acceptedRecordId },
        },
      }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);

    expect(
      refusedWith(
        await coordinator.update({ programId: "badge", expectedSelectionId: atB.selectionId }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUEST_REFUSED",
        repair: { params: { reason: "suspended-use-repair" } },
      },
    ]);
    // Restoring the source does not resume it; neither does a restart.
    const atC = (await coordinator.forAccepted(C))!.selection;
    expect(atC.composition.entries).toEqual([]);
    coordinator.close();
    const restarted = target.coordinator();
    const reopened = await opened(restarted, C);
    expect(reopened.scope.epoch).toBe(0);
    expect(reopened.scope.hostIncarnation).not.toBe(atC.scope.hostIncarnation);
    expect(reopened.composition.entries).toEqual([]);
    expect(restarted.entries()).toEqual([expect.objectContaining({ status: "suspended" })]);
  }, 120_000);

  it("requalifies nothing at opening or on a request's move to the current base; a check requalifies what it names", async () => {
    // Attached programs are re-checked
    // when a page asks for its selection, and a request requalifies only its own program.
    const target = await lane();
    await badge(target.service, "badge");
    await badge(target.service, "other");
    const first = target.coordinator();
    let at = (await opened(first)).selectionId;
    at = admitted(await first.attach({ programId: "badge", expectedSelectionId: at })).selectionId;
    admitted(await first.attach({ programId: "other", expectedSelectionId: at }));
    first.close();
    const written = await durableEntries(target);
    target.rebases.length = 0;

    const judged: string[] = [];
    let current = B;
    const posted: (AttachmentStateV1 | null)[] = [];
    const second = target.coordinator({
      async verdict({ programId }) {
        judged.push(programId);
        return { verdict: "qualified", diagnostics: [] };
      },
      currentAccepted: () => current,
      post: (state) => posted.push(state),
    });
    // Serving holds a whole state from creation: nothing built, so a page's check is pending.
    expect(posted).toEqual([{ kind: "opening" }]);
    /** The posted selection's base and whether every entry is checked there. */
    const servedAs = () => {
      const state = posted.at(-1);
      if (state?.kind !== "selection") throw new Error(`expected a selection, got ${state?.kind}`);
      return [state.selection.composition.base.acceptedRecordId, state.settled];
    };
    const opening = (await second.open(B))!.selection;
    expect(servedAs()).toEqual([B.acceptedRecordId, false]);
    expect(opening.composition.base.acceptedRecordId).toBe(B.acceptedRecordId);
    expect(opening.composition.entries).toEqual([]);
    expect(second.entries()).toEqual([
      expect.objectContaining({
        programId: "badge",
        status: "active",
        running: false,
        unchecked: true,
      }),
      expect.objectContaining({
        programId: "other",
        status: "active",
        running: false,
        unchecked: true,
      }),
    ]);
    expect(judged).toEqual([]);
    expect(target.rebases).toEqual([]);
    expect(await durableEntries(target)).toEqual(written);

    // An edit moved the current revision; an attach acts there and judges only its own program.
    const detached = admitted(
      await second.detach({ programId: "other", expectedSelectionId: opening.selectionId }),
    );
    current = C;
    const attached = admitted(
      await second.attach({ programId: "other", expectedSelectionId: detached.selectionId }),
    );
    expect(attached.composition.base.acceptedRecordId).toBe(C.acceptedRecordId);
    expect(attached.composition.entries.map((entry) => entry.programId)).toEqual(["other"]);
    expect(judged).toEqual(["other"]);
    expect(second.entries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ programId: "badge", unchecked: true, running: false }),
      ]),
    );

    // Serving holds the selection at C, not settled while an entry there is unchecked.
    expect(servedAs()).toEqual([C.acceptedRecordId, false]);
    // A check naming the program judges only it; a full check then has nothing left to judge.
    const checked = (await second.check("badge"))!.selection;
    expect(checked.composition.base.acceptedRecordId).toBe(C.acceptedRecordId);
    expect(checked.composition.entries.map((entry) => entry.programId).sort()).toEqual([
      "badge",
      "other",
    ]);
    expect(judged).toEqual(["other", "badge"]);
    const posts = posted.length;
    expect((await second.check())!.selection.selectionId).toBe(checked.selectionId);
    expect(judged).toEqual(["other", "badge"]);
    // A check that changes nothing posts nothing.
    expect(posted.length).toBe(posts);
    expect(servedAs()).toEqual([C.acceptedRecordId, true]);
    // A page still running B checks there: the selection moves to B, judging both again. The
    // state is posted before the request answers, so serving reads it when the answer arrives.
    const moved = second.checkAt(B).then((selection) => {
      expect(servedAs()).toEqual([B.acceptedRecordId, true]);
      return selection;
    });
    expect((await moved)!.selection.composition.base.acceptedRecordId).toBe(B.acceptedRecordId);
    expect(judged).toEqual(["other", "badge", "badge", "other"]);
    // Each post is the whole state, in succession order: epochs only grow.
    const epochs = posted.flatMap((state) =>
      state?.kind === "selection" ? [state.selection.scope.epoch] : [],
    );
    expect(epochs).toEqual([...epochs].sort((left, right) => left - right));
    expect(new Set(epochs).size).toBe(epochs.length);
    // Close posts that no coordinator runs, and nothing follows it.
    second.close();
    expect(posted.at(-1)).toBeNull();
    const closed = posted.length;
    second.close();
    expect(posted.length).toBe(closed);
  }, 120_000);

  it("restarts from durable facts only, requalifying forward from the entry's last-qualified base with a new host incarnation", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
      }),
    );
    const atB = (await first.forAccepted(B))!.selection;
    first.close();
    target.rebases.length = 0;

    const second = target.coordinator();
    const reopened = await opened(second, B);
    expect(reopened.scope.hostIncarnation).not.toBe(atB.scope.hostIncarnation);
    expect(reopened.scope).toMatchObject({ epoch: 0, predecessorId: null });
    expect(reopened.composition.entries).toEqual([
      expect.objectContaining({ programId: "badge", revisionId: revision.revisionId }),
    ]);
    // The facts recorded B as the last-qualified base, so the restart walks nothing; with that
    // base gone from history it falls back to the revision's own base.
    expect(target.rebases).toEqual([]);
    expect(second.entries()).toEqual([
      expect.objectContaining({
        qualifiedAt: {
          acceptedRevisionId: B.acceptedRevisionId,
          acceptedRecordId: B.acceptedRecordId,
        },
      }),
    ]);
    second.close();
    const third = target.coordinator({
      loadAccepted: async (selector) =>
        selector.acceptedRecordId === B.acceptedRecordId
          ? null
          : (ALL.find((row) => row.acceptedRecordId === selector.acceptedRecordId) ?? null),
    });
    expect((await opened(third, C)).composition.entries).toHaveLength(1);
    expect(target.rebases).toEqual(["1->3"]);
  }, 120_000);

  it("lets a concurrent attach and source edit both land, requalifying an attach whose base was overtaken", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    target.rebases.length = 0;
    // The source succession is queued first; the attach formed against the opening runs at B.
    const source = coordinator.forAccepted(B);
    const attach = coordinator.attach({
      programId: "badge",
      expectedSelectionId: opening.selectionId,
    });
    const atB = (await source)!.selection;
    const attached = admitted(await attach);
    expect(attached.scope).toMatchObject({
      predecessorId: atB.selectionId,
      epoch: atB.scope.epoch + 1,
    });
    expect(attached.composition.base.acceptedRecordId).toBe(B.acceptedRecordId);
    expect(attached.composition.entries).toHaveLength(1);
    expect(target.rebases).toEqual(["1->2"]);

    // The other order: the attach lands, then the source edit carries it forward.
    const next = coordinator.forAccepted(C);
    expect((await next)!.selection.composition.entries).toHaveLength(1);
    expect(target.rebases).toEqual(["1->2", "2->3"]);
  }, 120_000);

  it("suspends on a suspended program verdict and keeps an uncomputable requalification unwritten and retried", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const coordinator = target.coordinator();
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );

    // Correspondence unavailable: not running, coded KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE, durable facts unchanged.
    target.pairing.set("1->2", () => null);
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        status: "active",
        running: false,
        unavailable: [
          expect.objectContaining({
            code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
            fault: "system",
            repair: {
              id: "report-system-fault",
              params: { reason: "basis-unavailable", programId: "badge" },
            },
          }),
        ],
      }),
    ]);
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ status: "active" })]);
    // The retry derives from the revision's declared operations once correspondence is back.
    target.pairing.delete("1->2");
    target.clock.advance(2_000);
    await coordinator.idle();
    expect(coordinator.current()!.selection.composition.entries).toHaveLength(1);

    // A thrown verdict never rejects delivery.
    target.verdicts.set(`${revision.revisionId}@${C.acceptedRecordId}`, "throw");
    await expect(coordinator.forAccepted(C)).resolves.toMatchObject({
      selection: { composition: { entries: [] } },
    });
    expect(coordinator.entries()[0]).toMatchObject({
      running: false,
      unavailable: [
        expect.objectContaining({ code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE" }),
      ],
    });

    // A suspended program verdict is a durable suspension.
    const D = acceptedAt(4);
    target.verdicts.set(`${revision.revisionId}@${D.acceptedRecordId}`, "suspended");
    await coordinator.forAccepted(D);
    expect(coordinator.entries()[0]).toMatchObject({
      status: "suspended",
      suspension: {
        diagnostics: [
          expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED" }),
          expect.objectContaining({ code: "KST_PROGRAM_ACTIVATION_NOT_READY" }),
        ],
      },
    });
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);
  }, 120_000);

  it("stops every running entry in host memory on a host admission fault and resumes it on the retry", async () => {
    const target = await lane();
    await badge(target.service);
    await badge(target.service, "other");
    let successions = 0;
    const coordinator = target.coordinator({
      post: () => {
        successions += 1;
      },
    });
    const opening = await opened(coordinator);
    const one = admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    admitted(
      await coordinator.attach({ programId: "other", expectedSelectionId: one.selectionId }),
    );

    // An uncoded throw during a source succession: nothing runs, nothing is suspended or written.
    admission.fault = (programIds) => {
      if (programIds.length > 0) throw new TypeError("admission exploded");
    };
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    const fault = (programId: string) =>
      expect.objectContaining({
        status: "active",
        suspension: null,
        running: false,
        unavailable: [
          expect.objectContaining({
            code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
            fault: "system",
            repair: { id: "report-system-fault", params: { reason: "admission-fault", programId } },
          }),
        ],
      });
    expect(coordinator.entries()).toEqual([fault("badge"), fault("other")]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ programId: "badge", status: "active", suspension: null }),
      expect.objectContaining({ programId: "other", status: "active", suspension: null }),
    ]);
    expect((await coordinator.repairOffers()).entries).toEqual([]);

    // Retries while admission still fails keep them in memory and commit nothing: the selection,
    // its epoch and the pages' view stay as they are.
    const stalled = coordinator.current()!.selection.selectionId;
    const before = successions;
    for (const delay of [2_000, 4_000, 8_000]) {
      target.clock.advance(delay);
      await coordinator.idle();
    }
    expect(coordinator.entries()).toEqual([fault("badge"), fault("other")]);
    expect(coordinator.current()!.selection.selectionId).toBe(stalled);
    expect(successions).toBe(before);
    // Once admission succeeds they resume.
    admission.fault = null;
    target.clock.advance(16_000);
    await coordinator.idle();
    expect(
      coordinator.current()!.selection.composition.entries.map((entry) => entry.programId),
    ).toEqual(["badge", "other"]);
    expect(successions).toBe(before + 1);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({ programId: "badge", running: true, unavailable: null }),
      expect.objectContaining({ programId: "other", running: true, unavailable: null }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ programId: "badge", status: "active" }),
      expect.objectContaining({ programId: "other", status: "active" }),
    ]);
  }, 120_000);

  it("stops entries in host memory when admission refuses program evidence the coordinator built (KST_ATTACHED_PROGRAM_UNQUALIFIED)", async () => {
    const target = await lane();
    await badge(target.service);
    await badge(target.service, "other");
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    const one = admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    admitted(
      await coordinator.attach({ programId: "other", expectedSelectionId: one.selectionId }),
    );

    admission.fault = (programIds) => {
      if (programIds.includes("badge")) {
        refuseAttachmentSelectionV1({
          code: "KST_ATTACHED_PROGRAM_UNQUALIFIED",
          fault: "system",
          repairId: "requalify-attached-program",
          params: {
            reason: "selector",
            programId: "badge",
            compatibilityId: `mpc1_b3:${hex("f")}`,
          },
        });
      }
    };
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    const fault = (programId: string) =>
      expect.objectContaining({
        programId,
        status: "active",
        suspension: null,
        running: false,
        unavailable: [
          expect.objectContaining({
            code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
            repair: { id: "report-system-fault", params: { reason: "admission-fault", programId } },
            message: expect.stringContaining("KST_ATTACHED_PROGRAM_UNQUALIFIED"),
          }),
        ],
      });
    expect(coordinator.entries()).toEqual([fault("badge"), fault("other")]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ programId: "badge", status: "active", suspension: null }),
      expect.objectContaining({ programId: "other", status: "active", suspension: null }),
    ]);
    admission.fault = null;
    target.clock.advance(2_000);
    await coordinator.idle();
    expect(
      coordinator.current()!.selection.composition.entries.map((entry) => entry.programId),
    ).toEqual(["badge", "other"]);
  }, 120_000);

  it("durably suspends only the program whose own operation the composition refuses", async () => {
    const target = await lane();
    await badge(target.service);
    await badge(target.service, "other");
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    const one = admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    admitted(
      await coordinator.attach({ programId: "other", expectedSelectionId: one.selectionId }),
    );

    admission.fault = (programIds) => {
      if (programIds.includes("badge")) {
        refuseAttachmentSelectionV1({
          code: "KST_ATTACHMENT_OPERATION_UNSUPPORTED",
          fault: "user",
          repairId: "use-supported-attachment-operation",
          params: {
            reason: "unknown-operation",
            programId: "badge",
            operationId: "badge",
            operation: "insert-after",
          },
        });
      }
    };
    expect(
      (await coordinator.forAccepted(B))!.selection.composition.entries.map(
        (entry) => entry.programId,
      ),
    ).toEqual(["other"]);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        programId: "badge",
        status: "suspended",
        running: false,
        unavailable: null,
        suspension: expect.objectContaining({
          diagnostics: [
            expect.objectContaining({
              code: "KST_ATTACHMENT_OPERATION_UNSUPPORTED",
              fault: "user",
            }),
          ],
        }),
      }),
      expect.objectContaining({ programId: "other", status: "active", running: true }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({
        programId: "badge",
        status: "suspended",
        suspension: expect.objectContaining({
          diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_OPERATION_UNSUPPORTED" })],
        }),
      }),
      expect.objectContaining({ programId: "other", status: "active" }),
    ]);
    // Durable: admission succeeding again resumes nothing on its own.
    admission.fault = null;
    target.clock.advance(60_000);
    await coordinator.idle();
    expect(coordinator.entries()[0]).toMatchObject({
      programId: "badge",
      status: "suspended",
      running: false,
    });
  }, 120_000);

  /** An attached revision that, at B, runs only through its program's successor; `head` overrides the saved head. */
  async function successorLane() {
    const target = await lane();
    const revision = await badge(target.service);
    type Revision = typeof revision;
    const state: { head: Revision | null; settle: () => void } = {
      head: null,
      settle: () => undefined,
    };
    const programs: AttachmentCoordinatorPortsV1["programs"] = {
      open: async (programId) => {
        const program = await target.service.open(programId);
        return program === null || state.head === null ? program : { ...program, head: state.head };
      },
      history: async (programId) => {
        const chain = await target.service.history(programId);
        return chain === null || state.head === null ? chain : [state.head, ...chain];
      },
      persistence: (programId) => target.service.persistence(programId),
      ended: (programId) => target.service.ended(programId),
    };
    const asked: string[] = [];
    const coordinator = target.coordinator({
      programs,
      // Past A, the saved revision re-admits to different material: only its successor runs.
      async verdict({ revision: judged, accepted }) {
        asked.push(`${judged.revisionId}@${accepted.acceptedRecordId}`);
        return judged.revisionId === revision.revisionId &&
          accepted.acceptedRecordId !== A.acceptedRecordId
          ? {
              verdict: "suspended",
              diagnostics: [
                {
                  code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
                  fault: "user",
                  message: "successor required",
                  repair: {
                    id: "resubmit-program",
                    params: {
                      reason: "successor-required",
                      projection: null,
                      importingModulePath: null,
                      localName: null,
                      module: null,
                      export: null,
                    },
                  },
                },
              ],
            }
          : { verdict: "qualified", diagnostics: [] };
      },
      successorSettled: () =>
        new Promise<void>((resolve) => {
          state.settle = resolve;
        }),
    });
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    const settled = async () => {
      state.settle();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await coordinator.idle();
    };
    return { target, revision, state, coordinator, asked, settled };
  }

  it("moves an entry to its program's qualified successor once written", async () => {
    const { target, revision, state, coordinator, asked, settled } = await successorLane();
    // Not suspended: stopped in host memory, pending the successor; the durable fact is unchanged.
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        revisionId: revision.revisionId,
        status: "active",
        running: false,
        unavailable: [
          expect.objectContaining({
            code: "KST_PROGRAM_ACTIVATION_NOT_READY",
            repair: expect.objectContaining({
              params: expect.objectContaining({ reason: "successor-pending" }),
            }),
          }),
        ],
      }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "active", revisionId: revision.revisionId }),
    ]);

    // The requalification successor (identical source; its own module ids and bindings) is followed.
    expect(revision.origin).toBe("author");
    const successor = {
      ...revision,
      revisionId: `mpr1_b3:${hex("e")}` as never,
      baseRevisionId: revision.revisionId,
      origin: "requalification" as const,
      admittedAgainst: {
        acceptedRevisionId: B.acceptedRevisionId,
        acceptedRecordId: B.acceptedRecordId,
      },
      material: {
        ...revision.material,
        styleCandidates: ["successor"],
        modules: revision.material.modules.map((module) => ({
          ...module,
          moduleId: `b3:${hex("f")}` as const,
        })),
      },
    };
    state.head = successor;
    await settled();
    expect(coordinator.current()!.selection.composition.entries).toEqual([
      expect.objectContaining({ revisionId: successor.revisionId }),
    ]);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        revisionId: successor.revisionId,
        status: "active",
        running: true,
        unavailable: null,
      }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "active", revisionId: successor.revisionId }),
    ]);
    expect(asked).toContain(`${String(successor.revisionId)}@${B.acceptedRecordId}`);
  }, 120_000);

  it("follows a successor written ahead of the coordinator's base only at that occurrence's succession", async () => {
    const { target, revision, state, coordinator, settled } = await successorLane();
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    // Requalification wrote the successor at the durable current C while delivery is still at B.
    const successor = {
      ...revision,
      revisionId: `mpr1_b3:${hex("e")}` as never,
      baseRevisionId: revision.revisionId,
      origin: "requalification" as const,
      admittedAgainst: {
        acceptedRevisionId: C.acceptedRevisionId,
        acceptedRecordId: C.acceptedRecordId,
      },
    };
    // Walking C's contract back to B disconnects, as the real rebaser does.
    target.pairing.set("3->2", () => ({ kind: "disconnected", reason: "not-ancestor" }));
    state.head = successor;
    await settled();
    // Not moved, not suspended: pending on its revision, durable fact unchanged.
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        revisionId: revision.revisionId,
        status: "active",
        running: false,
        unavailable: [expect.objectContaining({ code: "KST_PROGRAM_ACTIVATION_NOT_READY" })],
      }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "active", revisionId: revision.revisionId }),
    ]);
    // C's succession runs it.
    expect((await coordinator.forAccepted(C))!.selection.composition.entries).toEqual([]);
    await settled();
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        revisionId: successor.revisionId,
        status: "active",
        running: true,
      }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "active", revisionId: successor.revisionId }),
    ]);
  }, 120_000);

  it("never loops a successor wait that settles at once into verdicts", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    let asked = 0;
    let settledCalls = 0;
    const coordinator = target.coordinator({
      async verdict({ revision: judged, accepted }) {
        asked += 1;
        return judged.revisionId === revision.revisionId &&
          accepted.acceptedRecordId === B.acceptedRecordId
          ? {
              verdict: "suspended",
              diagnostics: [
                {
                  code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
                  fault: "user",
                  message: "successor required",
                  repair: {
                    id: "resubmit-program",
                    params: {
                      reason: "successor-required",
                      projection: null,
                      importingModulePath: null,
                      localName: null,
                      module: null,
                      export: null,
                    },
                  },
                },
              ],
            }
          : { verdict: "qualified", diagnostics: [] };
      },
      // The reconciler answers at its own (other) occurrence at once; no successor heads the program.
      successorSettled: async () => {
        settledCalls += 1;
      },
    });
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    await coordinator.forAccepted(B);
    const before = asked;
    await new Promise((resolve) => setTimeout(resolve, 200));
    await coordinator.idle();
    expect(asked - before).toBe(0);
    expect(settledCalls).toBe(1);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        status: "active",
        running: false,
        unavailable: [expect.objectContaining({ code: "KST_PROGRAM_ACTIVATION_NOT_READY" })],
      }),
    ]);
  }, 120_000);

  it("suspends an entry no successor can reach: behind an author's save that moves only an anchor", async () => {
    const { target, revision, state, coordinator, settled } = await successorLane();
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    // Same modules and operations; the author moved the anchor from the button to the <i>.
    const { roster } = await compile();
    const contract = revision.material.attachment!.contract;
    state.head = {
      ...revision,
      revisionId: `mpr1_b3:${hex("d")}` as never,
      baseRevisionId: revision.revisionId,
      material: {
        ...revision.material,
        attachment: {
          contract: {
            ...contract,
            operations: contract.operations.map((operation) => ({
              ...operation,
              anchor: elementRef(roster, "i"),
            })),
          },
        },
      },
    };
    await settled();
    // No successor came: the entry is judged again on the backoff retry.
    target.clock.advance(2_000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await coordinator.idle();
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        revisionId: revision.revisionId,
        status: "suspended",
        suspension: expect.objectContaining({
          diagnostics: [
            expect.objectContaining({
              code: "KST_ATTACHMENT_SUSPENDED",
              repair: expect.objectContaining({
                params: expect.objectContaining({ reason: "program-suspended" }),
              }),
            }),
            expect.objectContaining({ code: "KST_PROGRAM_SUCCESSOR_REQUIRED" }),
          ],
        }),
      }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended", revisionId: revision.revisionId }),
    ]);
  }, 120_000);

  it("suspends only the entry when its anchor is lost, without asking for the program verdict", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const asked: string[] = [];
    const coordinator = target.coordinator({
      async verdict({ revision: judged, accepted }) {
        asked.push(`${judged.revisionId}@${accepted.acceptedRecordId}`);
        return { verdict: "qualified", diagnostics: [] };
      },
    });
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    target.pairing.set("1->2", removing);
    await coordinator.forAccepted(B);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({
        status: "suspended",
        suspension: expect.objectContaining({
          diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
        }),
      }),
    ]);
    expect(asked).not.toContain(`${revision.revisionId}@${B.acceptedRecordId}`);
    expect(await target.service.suspensionFor("badge")).toBeNull();
  }, 120_000);

  it("falls back to the revision's own base when the last-qualified walk does not connect", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    await coordinator.forAccepted(B);
    target.rebases.length = 0;
    target.pairing.set("2->3", () => ({ kind: "disconnected", reason: "not-ancestor" }));
    expect((await coordinator.forAccepted(C))!.selection.composition.entries).toHaveLength(1);
    expect(target.rebases).toEqual(["2->3", "1->3"]);
    // Neither start connects: a durable user suspension naming the roster to re-declare against.
    const D = acceptedAt(4);
    target.pairing.set("3->4", () => ({ kind: "disconnected", reason: "not-ancestor" }));
    target.pairing.set("1->4", () => ({ kind: "disconnected", reason: "history-absent" }));
    await coordinator.forAccepted(D);
    expect(coordinator.entries()[0]).toMatchObject({
      status: "suspended",
      suspension: {
        diagnostics: [
          {
            code: "KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED",
            fault: "user",
            repair: {
              id: "declare-attachment-operations",
              params: { reason: "basis-disconnected", rosterId: D.authoredSites.rosterId },
            },
          },
        ],
      },
    });
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);
  }, 120_000);

  it("moves an attached entry to the expected program head and refuses a stale expected head", async () => {
    const target = await lane();
    const first = await badge(target.service);
    const coordinator = target.coordinator();
    const attached = admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    const next = await target.service.update({
      programId: "badge",
      expectedHead: first.revisionId,
      files: [{ path: ENTRY, source: BADGE.replace("new", "newer") }],
    });
    if (next.kind !== "saved") throw new Error("expected saved");
    expect(
      refusedWith(
        await coordinator.update({
          programId: "badge",
          expectedSelectionId: attached.selectionId,
          expectedRevisionId: first.revisionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUEST_STALE",
        repair: { id: "refresh-attachment-selection", params: { reason: "stale-revision" } },
      },
    ]);
    const updated = admitted(
      await coordinator.update({
        programId: "badge",
        expectedSelectionId: attached.selectionId,
        expectedRevisionId: next.revision.revisionId,
      }),
    );
    expect(updated.composition.entries).toEqual([
      expect.objectContaining({ revisionId: next.revision.revisionId }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ revisionId: next.revision.revisionId, status: "active" }),
    ]);
  }, 120_000);

  it("reuses a retained base's exact contract when delivery returns to it", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    const atA = admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    await coordinator.forAccepted(B);
    target.rebases.length = 0;
    // A rollback re-delivers A: a new successor in the same sequence, with A's own operations.
    const back = (await coordinator.forAccepted(A))!.selection;
    expect(back.scope.epoch).toBe(atA.scope.epoch + 2);
    expect(back.composition.base).toEqual(atA.composition.base);
    expect(back.composition.entries).toEqual(atA.composition.entries);
    expect(target.rebases).toEqual([]);
  }, 120_000);

  it("expires through a detach successor and never revives an expired entry at restart", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator);
    expect(
      refusedWith(
        await coordinator.attach({
          programId: "badge",
          expectedSelectionId: opening.selectionId,
          expiresAt: target.clock.time,
        }),
      ),
    ).toMatchObject([
      { code: "KST_ATTACHMENT_REQUEST_REFUSED", repair: { params: { reason: "invalid-expiry" } } },
    ]);
    const attached = admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: opening.selectionId,
        expiresAt: target.clock.time + 60_000,
      }),
    );
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ expiresAt: target.clock.time + 60_000 }),
    ]);
    // Expiry is not selection identity.
    expect(JSON.stringify(attached)).not.toContain("expiresAt");

    target.clock.advance(60_000);
    await coordinator.idle();
    const expired = coordinator.current()!.selection;
    expect(expired.scope).toMatchObject({
      epoch: attached.scope.epoch + 1,
      predecessorId: attached.selectionId,
    });
    expect(expired.composition.entries).toEqual([]);
    expect(await durableEntries(target)).toEqual([]);
  }, 120_000);

  it("arms an expiry beyond the timer range in bounded steps and still detaches on time", async () => {
    const target = await lane();
    await badge(target.service);
    const coordinator = target.coordinator();
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    const attached = admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
        expiresAt: target.clock.time + thirtyDays,
      }),
    );
    expect(Math.max(...target.clock.delays)).toBeLessThanOrEqual(2 ** 31 - 1);
    target.clock.advance(2 ** 31 - 1);
    await coordinator.idle();
    expect(coordinator.current()!.selection.selectionId).toBe(attached.selectionId);
    target.clock.advance(thirtyDays - (2 ** 31 - 1));
    await coordinator.idle();
    expect(coordinator.current()!.selection.composition.entries).toEqual([]);
    expect(Math.max(...target.clock.delays)).toBeLessThanOrEqual(2 ** 31 - 1);
  }, 120_000);

  it("retries an opening that could not be built and entries whose inputs were unavailable", async () => {
    const target = await lane();
    await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
      }),
    );
    first.close();

    // Unreadable facts: no opening (nothing attached), a coded fault, and a retry that builds it.
    const facts = target.facts();
    let failRead = true;
    let tablesThrow = true;
    let historyThrow = true;
    const { tables } = await compile();
    const restarted = target.coordinator({
      facts: {
        projectId: facts.projectId,
        replace: (row, entries) => facts.replace(row, entries),
        read: async () => {
          if (failRead) {
            failRead = false;
            throw new Error("facts unreadable");
          }
          return facts.read();
        },
      },
      programs: {
        open: (id) => target.service.open(id),
        persistence: () => "durable",
        ended: async () => null,
        history: async (id) => {
          if (historyThrow) {
            historyThrow = false;
            throw new Error("store busy");
          }
          return target.service.history(id);
        },
      },
      support: () => {
        if (tablesThrow) throw new Error("tables not ready");
        return attachmentSupportFromTablesV1(tables);
      },
    });
    expect(await restarted.forAccepted(B)).toBeNull();
    expect(restarted.diagnostics()).toEqual([
      expect.objectContaining({
        code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
        repair: {
          id: "report-system-fault",
          params: expect.objectContaining({ reason: "facts-unavailable" }),
        },
      }),
    ]);
    target.clock.advance(2_000);
    await restarted.idle();
    // Opened, but the program store read failed: the entry stays active and does not run.
    expect(restarted.current()!.selection.composition.entries).toEqual([]);
    expect(restarted.entries()).toEqual([
      expect.objectContaining({ status: "active", running: false }),
    ]);
    target.clock.advance(4_000);
    await restarted.idle();
    // The revision is read now, but the base's tables still throw: unavailable, not suspended.
    expect(restarted.entries()).toEqual([
      expect.objectContaining({
        status: "active",
        running: false,
        unavailable: [
          expect.objectContaining({ code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE" }),
        ],
      }),
    ]);
    tablesThrow = false;
    target.clock.advance(8_000);
    await restarted.idle();
    expect(restarted.current()!.selection.composition.entries).toHaveLength(1);
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ status: "active" })]);
  }, 120_000);

  it("drops an expired durable fact at opening rather than extending it", async () => {
    const target = await lane();
    await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
        expiresAt: target.clock.time + 1_000,
      }),
    );
    first.close();
    target.clock.time += 5_000;
    const second = target.coordinator();
    expect((await opened(second)).composition.entries).toEqual([]);
    expect(await durableEntries(target)).toEqual([]);
  }, 120_000);

  it("with the setting off adds nothing and durably suspends every active entry", async () => {
    const target = await lane();
    await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
      }),
    );
    first.close();

    const posted: (AttachmentStateV1 | null)[] = [];
    const off = target.coordinator({ post: (state) => posted.push(state) });
    expect(await off.forAccepted(acceptedAt(1, false))).toBeNull();
    expect(await off.forAccepted(acceptedAt(2, false))).toBeNull();
    expect(off.current()).toBeNull();
    // Serving stops waiting on a check once the opening found the setting off.
    expect(posted).toEqual([{ kind: "opening" }, { kind: "hooks-off" }]);
    expect(
      refusedWith(
        await off.attach({ programId: "badge", expectedSelectionId: "aes1_b3:none" as never }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REFUSED_HOOKS_OFF",
        repair: {
          id: "enable-attachment-hooks",
          params: { reason: "hooks-off", setting: "execution.attachmentHooks" },
        },
      },
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({
        status: "suspended",
        suspension: expect.objectContaining({
          diagnostics: [
            expect.objectContaining({
              code: "KST_ATTACHMENT_SUSPENDED_HOOKS_OFF",
              repair: {
                id: "enable-attachment-hooks",
                params: expect.objectContaining({ reason: "setting-off" }),
              },
            }),
          ],
        }),
      }),
    ]);
    off.close();
    // Turning it back on resumes nothing.
    const on = target.coordinator();
    expect((await opened(on)).composition.entries).toEqual([]);
  }, 120_000);

  it("with the setting off suspends an active row whose revision cannot be read", async () => {
    const target = await lane();
    await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
      }),
    );
    first.close();
    const off = target.coordinator({
      programs: {
        open: (id) => target.service.open(id),
        persistence: () => "durable",
        ended: async () => null,
        history: async () => {
          throw new Error("store busy");
        },
      },
    });
    expect(await off.forAccepted(acceptedAt(1, false))).toBeNull();
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({
        status: "suspended",
        suspension: expect.objectContaining({
          diagnostics: [
            expect.objectContaining({
              code: "KST_ATTACHMENT_SUSPENDED_HOOKS_OFF",
              repair: expect.objectContaining({
                params: expect.objectContaining({ reason: "setting-off" }),
              }),
            }),
          ],
        }),
      }),
    ]);
    off.close();
    const on = target.coordinator();
    expect((await opened(on)).composition.entries).toEqual([]);
  }, 120_000);

  it("with the setting off retries the opening until its suspensions are written", async () => {
    const target = await lane();
    await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
      }),
    );
    first.close();
    const faults = faultingFacts(target.facts(), { reason: "not-committed", landed: false });
    const off = target.coordinator({ facts: faults.store });
    expect(await off.forAccepted(acceptedAt(1, false))).toBeNull();
    expect(off.diagnostics()).toEqual([
      expect.objectContaining({
        code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "facts-unavailable" }),
        }),
      }),
    ]);
    // Not written, so requests are not yet refused as hooks-off and the opening is retried.
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ status: "active" })]);
    expect(
      refusedWith(
        await off.attach({ programId: "badge", expectedSelectionId: "aes1_b3:none" as never }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "not-ready" } } }]);
    target.clock.advance(2_000);
    await off.idle();
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);
    expect(
      refusedWith(
        await off.attach({ programId: "badge", expectedSelectionId: "aes1_b3:none" as never }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "hooks-off" } } }]);
    off.close();
    // Back on: nothing resumes without the bulk repair.
    const on = target.coordinator();
    expect((await opened(on)).composition.entries).toEqual([]);
    expect((await on.repairOffers()).bulk).toMatchObject({ programIds: ["badge"] });
  }, 120_000);
});

/** A facts store whose next write fails as `reason`, after (`landed`) or instead of writing. */
function faultingFacts(
  inner: AttachmentSelectionFactsStore,
  fault: { reason: "unknown" | "not-committed"; landed: boolean } | null,
) {
  const state = { fault };
  const store: AttachmentSelectionFactsStore = {
    projectId: inner.projectId,
    read: () => inner.read(),
    async replace(expected, entries) {
      const armed = state.fault;
      if (armed === null) return inner.replace(expected, entries);
      state.fault = null;
      if (armed.landed) await inner.replace(expected, entries);
      throw new AttachmentSelectionStoreError({
        code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED",
        fault: "system",
        message: `injected ${armed.reason}`,
        repair: { id: "retry-attachment-selection", params: { reason: armed.reason } },
      });
    },
  };
  return { store, state };
}

describe("attachment coordinator under facts write faults", () => {
  it("admits an unknown write that landed and refuses one that did not, keeping the running selection", async () => {
    const target = await lane();
    await badge(target.service);
    await badge(target.service, "second");
    const faults = faultingFacts(target.facts(), null);
    const coordinator = target.coordinator({ facts: faults.store });
    const opening = await opened(coordinator);

    faults.state.fault = { reason: "unknown", landed: true };
    const attached = admitted(
      await coordinator.attach({ programId: "badge", expectedSelectionId: opening.selectionId }),
    );
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ programId: "badge" })]);

    faults.state.fault = { reason: "unknown", landed: false };
    expect(
      refusedWith(
        await coordinator.attach({
          programId: "second",
          expectedSelectionId: attached.selectionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED",
        repair: { id: "retry-attachment-selection", params: { reason: "unknown" } },
      },
    ]);
    expect(coordinator.current()!.selection.selectionId).toBe(attached.selectionId);

    faults.state.fault = { reason: "not-committed", landed: false };
    expect(
      refusedWith(
        await coordinator.attach({
          programId: "second",
          expectedSelectionId: attached.selectionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED",
        repair: { params: { reason: "not-committed" } },
      },
    ]);
    expect(coordinator.current()!.selection.selectionId).toBe(attached.selectionId);
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ programId: "badge" })]);

    // A retry after the faults clears succeeds against the re-read row.
    const retried = admitted(
      await coordinator.attach({ programId: "second", expectedSelectionId: attached.selectionId }),
    );
    expect(retried.composition.entries.map((entry) => entry.programId)).toEqual([
      "badge",
      "second",
    ]);
  }, 120_000);

  it("keeps a suspension that could not be written in host memory and writes it at the next succession", async () => {
    const target = await lane();
    await badge(target.service);
    const faults = faultingFacts(target.facts(), null);
    const coordinator = target.coordinator({ facts: faults.store });
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    target.pairing.set("1->2", removing);
    faults.state.fault = { reason: "not-committed", landed: false };
    expect((await coordinator.forAccepted(B))!.selection.composition.entries).toEqual([]);
    expect(coordinator.diagnostics()).toEqual([
      expect.objectContaining({ code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED" }),
    ]);
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ status: "active" })]);
    await coordinator.forAccepted(C);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);
  }, 120_000);
});

/** Real file-system faults around the facts record's atomic replace. */
function faultyFileSystem(fault: {
  point: "write" | "rename" | "rename-after" | null;
}): AtomicFileSystem {
  const node = nodeAtomicFileSystem;
  return {
    mkdir: (path) => node.mkdir(path),
    lstat: (path) => node.lstat(path),
    readFile: (path) => node.readFile(path),
    async open(path, flags) {
      const handle = await node.open(path, flags);
      return {
        async writeFile(bytes) {
          if (fault.point === "write" && flags === "wx") {
            fault.point = null;
            throw new Error("injected write");
          }
          await handle.writeFile(bytes);
        },
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
    publishNoReplace: (from, to) => node.publishNoReplace(from, to),
    async rename(from, to) {
      if (fault.point === "rename") {
        fault.point = null;
        throw new Error("injected rename");
      }
      await node.rename(from, to);
      if (fault.point === "rename-after") {
        fault.point = null;
        throw new Error("injected after rename");
      }
    },
    unlink: (path) => node.unlink(path),
  };
}

describe("filesystem attachment selection facts store", () => {
  const fact = (programId: string) => ({
    programId,
    revisionId: `mpr1_b3:${hex("1")}` as const,
    status: "suspended" as const,
    qualified: null,
    expiresAt: null,
    suspension: {
      basis: { acceptedRevisionId: A.acceptedRevisionId, acceptedRecordId: A.acceptedRecordId },
      diagnostics: [
        {
          code: "KST_ATTACHMENT_SUSPENDED",
          fault: "user" as const,
          message: "suspended",
          repair: { id: "repair-attached-program" },
        },
      ],
    },
  });

  it("settles each failed replace by re-reading: landed means written, the prior row means not committed", async () => {
    const target = await lane();
    const fault: { point: "write" | "rename" | "rename-after" | null } = { point: null };
    const store = target.facts(faultyFileSystem(fault));
    expect(await store.read()).toBeNull();
    await store.replace(null, [fact("one")]);

    fault.point = "rename-after";
    expect(await store.replace(0, [fact("two")])).toMatchObject({ rowRevision: 1 });
    for (const point of ["write", "rename"] as const) {
      fault.point = point;
      const error = await store.replace(1, [fact("three")]).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(AttachmentSelectionStoreError);
      expect((error as AttachmentSelectionStoreError).diagnostic).toMatchObject({
        code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED",
        repair: { params: { reason: "not-committed" } },
      });
    }
    const restarted = target.facts();
    expect(await restarted.read()).toMatchObject({
      rowRevision: 1,
      entries: [{ programId: "two" }],
    });
    await expect(restarted.replace(0, [])).rejects.toMatchObject({
      diagnostic: {
        code: "KST_ATTACHMENT_FACTS_STORE_FAILED",
        repair: { id: "report-system-fault", params: { reason: "conflict" } },
      },
    });
    expect(dirname(attachmentSelectionFactsPath(target.project.karstDirectory, PROJECT))).toBe(
      join(target.project.karstDirectory, "state", "programs", "selection"),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Site rebasing over retained accepted history: real direct certificates, walked backwards.

type Sources = readonly { readonly path: string; readonly source: string }[];

const historyHead = (seq: number) =>
  Object.freeze({
    sessionId: "attachment-rebase",
    walEpoch: "t06",
    seq,
    projectId: `npr2_b3:${hex((seq + 1).toString())}`,
  });

async function certificate(previousSources: Sources, nextSources: Sources, seq: number) {
  const previous = await deriveColdSemanticProject(previousSources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const next = await deriveColdSemanticProject(nextSources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const heads = {
    previous,
    next,
    previousHead: historyHead(seq - 1),
    nextHead: historyHead(seq),
  };
  const { rows: declarations, candidates } = declarationCorrespondenceEvidenceV1(heads);
  return prepareDirectAuthoredSiteCorrespondenceV2({
    ...heads,
    carriedModulePaths: [],
    declarations,
    declarationCandidates: candidates,
  });
}

function historyRecord(
  seq: number,
  rosterId: string,
  correspondenceId?: string,
  attachmentHooks = true,
): AcceptedProjectRevisionV3 {
  const head = historyHead(seq);
  const occurrence = {
    head,
    sourceManifestId: `sm1_b3:${hex("8")}`,
    projectAssetManifestId: `pam1_b3:${hex("9")}`,
    normalizedProjectRevisionId: head.projectId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(occurrence as never);
  return acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
      ...(attachmentHooks ? { attachmentHooks: true } : {}),
    },
    acceptedRevisionId,
    ...occurrence,
    derivedManifestId: `dm2_b3:${hex("a")}`,
    derivationAuthority: { kind: "derivation-context", derivationContextId: `dc1_b3:${hex("b")}` },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: `prep3_b3:${hex("c")}`,
      assessment: { kind: "admission-assessment", admissionAssessmentId: `aa2_b3:${hex("d")}` },
    }),
    authoredSites: {
      rosterId,
      lineageWitnessIds: [],
      ...(correspondenceId === undefined ? {} : { correspondenceId }),
    },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  } as never);
}

describe("attachment site rebasing over accepted history", () => {
  it("walks retained direct certificates from the target back to the base and pairs only the requested sites", async () => {
    const v0: Sources = [
      {
        path: "app/rows.tsx",
        source: `export default function Rows() { return <div><button>Edit</button></div>; }\n`,
      },
    ];
    const v1: Sources = [
      {
        path: "app/rows.tsx",
        source: `export default function Rows() { return <div><h1>Rows</h1><button>Edit</button></div>; }\n`,
      },
    ];
    const v2: Sources = [
      {
        path: "app/rows.tsx",
        source: `export default function Rows() { return <div><h1>Rows</h1></div>; }\n`,
      },
    ];
    const first = await certificate(v0, v1, 1);
    const second = await certificate(v1, v2, 2);
    expect(second.previousRoster.rosterId).toBe(first.nextRoster.rosterId);
    const r0 = historyRecord(0, first.previousRoster.rosterId);
    const r1 = historyRecord(1, first.nextRoster.rosterId, first.correspondence.correspondenceId);
    const r2 = historyRecord(2, second.nextRoster.rosterId, second.correspondence.correspondenceId);
    const sidecars = new Map([
      [r1.acceptedRecordId, first.correspondence],
      [r2.acceptedRecordId, second.correspondence],
    ]);
    const loads: string[] = [];
    let held = false;
    let absent = false;
    const history = {
      async loadAcceptedRevision(selector: { readonly acceptedRecordId: string }) {
        const value = [r0, r1, r2].find(
          (row) => row.acceptedRecordId === selector.acceptedRecordId,
        )!;
        loads.push(`revision:${value.head.seq}`);
        if (held) return { kind: "held", diagnostics: [], work: {} };
        const cert = sidecars.get(value.acceptedRecordId);
        return {
          kind: "loaded",
          value,
          material: {
            // History hands over the decoded index and parts it loaded.
            correspondence:
              cert === undefined
                ? undefined
                : { index: projectCorrespondenceIndexOfV1(cert), parts: cert.parts },
            sidecars: [],
          },
        };
      },
      async loadAuthoredSiteRoster(rosterId: string) {
        const value = [r0, r1, r2].find((row) => row.authoredSites.rosterId === rosterId);
        loads.push(`roster:${value?.head.seq}`);
        return value === undefined || absent
          ? { kind: "absent", work: {} }
          : { kind: "loaded", value, roster: null };
      },
    } as unknown as AttachmentCorrespondenceHistoryV1;
    const rebase = createAttachmentSiteRebaserV1(history);
    const paired = (result: AttachmentRebaseResultV1) => {
      if (result.kind !== "paired") throw new Error(JSON.stringify(result));
      return result.correspondence.authoredSites;
    };
    const button = elementRef(first.previousRoster, "button");
    const div = elementRef(first.previousRoster, "div");

    expect(paired(await rebase({ from: r0, to: r1, refs: [button] }))).toEqual([
      { kind: "preserve", previous: button, next: elementRef(first.nextRoster, "button") },
    ]);
    expect(loads).toEqual(["revision:1"]);

    loads.length = 0;
    expect(paired(await rebase({ from: r0, to: r2, refs: [button, div] }))).toEqual([
      { kind: "remove", previous: button },
      { kind: "preserve", previous: div, next: elementRef(second.nextRoster, "div") },
    ]);
    // r1's link was cached by the first walk.
    expect(loads).toEqual(["revision:2", "roster:1"]);
    loads.length = 0;
    await rebase({ from: r0, to: r2, refs: [div] });
    expect(loads).toEqual([]);

    // Same base: identity. A base that is not an ancestor, or a bound shorter than the chain:
    // disconnected (a user condition). A held load: unavailable (retried).
    expect(paired(await rebase({ from: r1, to: r1, refs: [button] }))).toEqual([
      { kind: "preserve", previous: button, next: button },
    ]);
    expect(await rebase({ from: r2, to: r0, refs: [button] })).toEqual({
      kind: "disconnected",
      reason: "not-ancestor",
    });
    expect(await rebase({ from: r0, to: r2, refs: [button], maxSteps: 1 })).toEqual({
      kind: "disconnected",
      reason: "step-limit",
    });
    const fresh = createAttachmentSiteRebaserV1(history);
    held = true;
    expect(await fresh({ from: r0, to: r2, refs: [button] })).toEqual({ kind: "unavailable" });
    held = false;
    absent = true;
    expect(await fresh({ from: r0, to: r2, refs: [button] })).toEqual({
      kind: "disconnected",
      reason: "history-absent",
    });
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Forward-only qualification over real compiles and real correspondence.

const ROWS_V0 = `import { createSignal, For } from "solid-js";
export default function Rows(props: { rows: string[] }) {
  const [editing, setEditing] = createSignal(false);
  return <div><ul><For each={props.rows}>{(row, index) => <li><button onClick={() => setEditing(true)}>Edit</button></li>}</For></ul></div>;
}
`;
const ROW_ENTRY = "karst-programs/row-badge/Main.tsx";
const ROW_BADGE = `export function Badge(scope: { row: string; editing: () => boolean }) { return <span>{scope.row}{scope.editing() ? "!" : ""}</span>; }\n`;
const rowsAt = (source: string): Sources => [{ path: "app/rows.tsx", source }];

const compiledAt = new Map<
  string,
  Promise<{
    readonly roster: AuthoredSiteRoster;
    readonly tables: ReadonlyMap<SlotId, AttachmentSupportTableV1>;
  }>
>();
function compileAt(sources: Sources, seq: number) {
  const key = JSON.stringify([sources, seq]);
  let result = compiledAt.get(key);
  if (result === undefined) {
    result = (async () => {
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const roster = deriveAuthenticatedAuthoredSiteRoster(project, historyHead(seq) as never);
      const input = clientInputForRevision({
        routing: undefined,
        project,
        projectId: "attachment-chain",
        authoredSiteRoster: roster,
        attachmentHooks: true,
      });
      const library = await frozenClientLibraryFixture();
      const ecosystem = await frozenEcosystemModuleFixture();
      const output = await emitRevision(
        input,
        Object.assign(async () => ecosystem, { library }),
      );
      return { roster, tables: output.attachmentSupport! };
    })();
    compiledAt.set(key, result);
  }
  return result;
}

/**
 * The interpreted attachment support of `sources` at `seq`: the client NF record prepared with
 * attachment hooks on, over the roster `compileAt` derives.
 */
async function interpretedAt(sources: Sources, seq: number) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, historyHead(seq) as never);
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      attachmentHooks: true,
    },
    ssr: false,
    entry: `${sources[0]!.path}#default`,
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  return { roster, support: interpretedAttachmentSupportV1(prepared.units) };
}

/**
 * An accepted history v0 -> v1 -> ...: real rosters, support tables and direct certificates. A
 * base in `interpreted` runs its client on the interpreter: its support is the interpreted
 * provider's (the host's support routed by executor, `acceptedAttachmentSupport`).
 */
async function chain(
  versions: readonly Sources[],
  hooksOff: readonly number[] = [],
  interpreted: readonly number[] = [],
) {
  const compiled = await Promise.all(versions.map((sources, seq) => compileAt(sources, seq)));
  const interpretedSupport = new Map(
    await Promise.all(
      interpreted.map(async (seq) => {
        const at = await interpretedAt(versions[seq]!, seq);
        expect(at.roster.rosterId).toBe(compiled[seq]!.roster.rosterId);
        return [seq, at.support] as const;
      }),
    ),
  );
  const certificates = await Promise.all(
    versions.slice(1).map((sources, index) => certificate(versions[index]!, sources, index + 1)),
  );
  for (const [index, cert] of certificates.entries()) {
    expect(cert.previousRoster.rosterId).toBe(compiled[index]!.roster.rosterId);
    expect(cert.nextRoster.rosterId).toBe(compiled[index + 1]!.roster.rosterId);
  }
  const records = compiled.map((row, seq) =>
    historyRecord(
      seq,
      row.roster.rosterId,
      certificates[seq - 1]?.correspondence.correspondenceId,
      !hooksOff.includes(seq),
    ),
  );
  const history = {
    async loadAcceptedRevision(selector: { readonly acceptedRecordId: string }) {
      const seq = records.findIndex((row) => row.acceptedRecordId === selector.acceptedRecordId);
      const cert = certificates[seq - 1]?.correspondence;
      return {
        kind: "loaded",
        value: records[seq],
        material: {
          // History hands over the decoded index and parts it loaded.
          correspondence:
            cert === undefined
              ? undefined
              : { index: projectCorrespondenceIndexOfV1(cert), parts: cert.parts },
          sidecars: [],
        },
      };
    },
    async loadAuthoredSiteRoster(rosterId: string) {
      const value = records.find((row) => row.authoredSites.rosterId === rosterId);
      return value === undefined ? { kind: "missing" } : { kind: "loaded", value, roster: null };
    },
  } as unknown as AttachmentCorrespondenceHistoryV1;
  const tablesOf = (accepted: AcceptedProjectRevisionV3) =>
    accepted.admissionConfiguration.attachmentHooks !== true
      ? undefined
      : compiled[records.findIndex((row) => row.acceptedRecordId === accepted.acceptedRecordId)]
          ?.tables;
  const supportOf = (accepted: AcceptedProjectRevisionV3) => {
    const tables = tablesOf(accepted);
    if (tables === undefined) return undefined;
    const seq = records.findIndex((row) => row.acceptedRecordId === accepted.acceptedRecordId);
    return interpretedSupport.get(seq) ?? attachmentSupportFromTablesV1(tables);
  };
  const qualification = { support: supportOf, rebase: createAttachmentSiteRebaserV1(history) };
  return { versions, compiled, records, qualification };
}

async function chainLane(
  versions: readonly Sources[],
  hooksOff: readonly number[] = [],
  interpreted: readonly number[] = [],
) {
  const target = await lane();
  const history = await chain(versions, hooksOff, interpreted);
  let durable = 0;
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store: new MemoryProgramStore({
      projectId: PROJECT,
      material: programMaterialCodecV1(),
      backing: new MemoryProgramBacking(),
    }),
    history: {
      readCatalogRecords: () => new Map(),
      accepted: () => history.records[durable]!,
      loadAcceptedRevision: async (selector) => {
        const seq = history.records.findIndex(
          (row) => row.acceptedRecordId === selector.acceptedRecordId,
        );
        const files = history.versions[seq]!.map(({ path, source }) => ({
          path,
          kind: "module" as const,
          bytes: new TextEncoder().encode(source),
        }));
        return {
          kind: "loaded",
          value: history.records[seq],
          material: { source: { revision: 1, files } },
          work: {},
        } as never;
      },
    },
    dependencies: async () => ({ dependsOn: () => false }),
    attachments: history.qualification,
  });
  const coordinator = (overrides: Partial<AttachmentCoordinatorPortsV1> = {}) =>
    target.coordinator({
      programs: service,
      support: history.qualification.support,
      rebase: history.qualification.rebase,
      loadAccepted: async (selector) =>
        history.records.find((row) => row.acceptedRecordId === selector.acceptedRecordId) ?? null,
      ...overrides,
    });
  return {
    ...target,
    ...history,
    service,
    coordinator,
    setDurable(seq: number) {
      durable = seq;
    },
  };
}

const rowBadgeDeclaration = (roster: AuthoredSiteRoster, rosterId = roster.rosterId) => ({
  rosterId,
  operations: [
    {
      operationId: "badge",
      priority: 0,
      kind: "insert-after" as const,
      anchor: elementRef(roster, "button"),
      entry: { modulePath: ROW_ENTRY, exportName: "Badge" },
    },
  ],
});

async function createRowBadge(target: Awaited<ReturnType<typeof chainLane>>) {
  const result = await target.service.create({
    programId: "row-badge",
    files: [{ path: ROW_ENTRY, source: ROW_BADGE }],
    attachment: rowBadgeDeclaration(target.compiled[0]!.roster),
  });
  if (result.kind !== "saved") throw new Error(`expected saved, got ${JSON.stringify(result)}`);
  return result.revision;
}

function suspensionReasons(
  entry: ReturnType<AttachmentCoordinatorV1["entries"]>[number] | undefined,
) {
  const diagnostic = entry?.suspension?.diagnostics[0];
  expect(diagnostic).toMatchObject({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" });
  return (
    diagnostic!.repair!.params as { reasons: { reason: string; binding?: { name: string } }[] }
  ).reasons.map((row) => [row.binding?.name ?? null, row.reason]);
}

describe("forward-only attachment qualification over accepted history", () => {
  it("records the contract derived at the save base and refuses a declaration authored against another roster", async () => {
    const target = await chainLane([rowsAt(ROWS_V0)]);
    const revision = await createRowBadge(target);
    const contract = revision.material.attachment!.contract;
    expect(contract.operations).toEqual([
      expect.objectContaining({
        operationId: "badge",
        placement: expect.any(String),
        dependencies: [
          expect.objectContaining({
            binding: expect.objectContaining({ name: "editing" }),
            kind: "signal-getter",
          }),
          expect.objectContaining({
            binding: expect.objectContaining({ name: "row" }),
            kind: "parameter",
          }),
        ],
      }),
    ]);
    expect(contract.bindings.map((row) => [row.name, row.position])).toEqual([
      ["editing", ["d0", "[0]"]],
      ["row", ["p0"]],
    ]);

    const stale = await target.service.create({
      programId: "other-badge",
      files: [{ path: "karst-programs/other-badge/Main.tsx", source: ROW_BADGE }],
      attachment: {
        ...rowBadgeDeclaration(target.compiled[0]!.roster, `b3:${"0".repeat(32)}`),
        operations: [
          {
            ...rowBadgeDeclaration(target.compiled[0]!.roster).operations[0]!,
            entry: { modulePath: "karst-programs/other-badge/Main.tsx", exportName: "Badge" },
          },
        ],
      },
    });
    expect(stale).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_OPERATIONS_INVALID",
          repair: {
            id: "declare-attachment-operations",
            params: { reason: "stale-roster", expected: target.records[0]!.authoredSites.rosterId },
          },
        },
      ],
    });
    const malformed = await target.service.create({
      programId: "other-badge",
      files: [{ path: "karst-programs/other-badge/Main.tsx", source: ROW_BADGE }],
      attachment: { rosterId: target.compiled[0]!.roster.rosterId, operations: [] },
    });
    expect(malformed).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_OPERATIONS_INVALID",
          repair: { params: { reason: "malformed-operations" } },
        },
      ],
    });
  }, 240_000);

  it("rebases inherited operations across a structural edit and refuses them once their anchor is gone", async () => {
    const moved = ROWS_V0.replace("<div><ul>", "<div><h1>Rows</h1><p>intro</p><ul>");
    const removed = moved.replace(
      "<li><button onClick={() => setEditing(true)}>Edit</button></li>",
      "<li>{row}</li>",
    );
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(moved), rowsAt(removed)]);
    const first = await createRowBadge(target);

    target.setDurable(1);
    const inherited = await target.service.update({
      programId: "row-badge",
      expectedHead: first.revisionId,
      files: [{ path: ROW_ENTRY, source: ROW_BADGE.replace("!", "?") }],
    });
    if (inherited.kind !== "saved") throw new Error(JSON.stringify(inherited));
    const anchor = inherited.revision.material.attachment!.contract.operations[0]!.anchor;
    // The anchor is the same button at the new base, through correspondence, not the old site id relabelled.
    expect(anchor).toEqual(elementRef(target.compiled[1]!.roster, "button"));
    expect(anchor).not.toEqual(first.material.attachment!.contract.operations[0]!.anchor);

    target.setDurable(2);
    const refused = await target.service.update({
      programId: "row-badge",
      expectedHead: inherited.revision.revisionId,
      files: [{ path: ROW_ENTRY, source: ROW_BADGE }],
    });
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_OPERATIONS_INVALID",
          repair: {
            id: "declare-attachment-operations",
            params: {
              reason: "inherited-operations-stale",
              reasons: [expect.objectContaining({ subject: "anchor", reason: "removed" })],
            },
          },
        },
      ],
    });
  }, 240_000);

  it("pairs an anchor through a head change (break) and requalifies inherited operations at the new element", async () => {
    const retagged = ROWS_V0.replace(
      "<button onClick={() => setEditing(true)}>Edit</button>",
      "<a onClick={() => setEditing(true)}>Edit</a>",
    );
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(retagged)]);
    const first = await createRowBadge(target);
    const button = first.material.attachment!.contract.operations[0]!.anchor;
    const a = elementRef(target.compiled[1]!.roster, "a");
    expect(
      await target.qualification.rebase({
        from: target.records[0]!,
        to: target.records[1]!,
        refs: [button],
      }),
    ).toEqual({
      kind: "paired",
      correspondence: { authoredSites: [{ kind: "break", previous: button, next: a }] },
    });

    // The running entry requalifies at the next base, anchored at the retagged element.
    const coordinator = target.coordinator();
    admitted(
      await coordinator.attach({
        programId: "row-badge",
        expectedSelectionId: (await opened(coordinator, target.records[0])).selectionId,
      }),
    );
    await coordinator.forAccepted(target.records[1]!);
    expect(
      coordinator
        .current()!
        .selection.composition.entries.map((entry) => entry.operations[0]!.anchor),
    ).toEqual([a]);

    target.setDurable(1);
    const inherited = await target.service.update({
      programId: "row-badge",
      expectedHead: first.revisionId,
      files: [{ path: ROW_ENTRY, source: ROW_BADGE.replace("!", "?") }],
    });
    if (inherited.kind !== "saved") throw new Error(JSON.stringify(inherited));
    expect(inherited.revision.material.attachment!.contract.operations[0]!.anchor).toEqual(a);
  }, 240_000);

  it("derives an ordinary save's dependencies from the new entry, at the same base and across a rebase", async () => {
    const moved = ROWS_V0.replace("<div><ul>", "<div><h1>Rows</h1><ul>");
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(moved)]);
    const first = await createRowBadge(target);
    const coordinator = target.coordinator();
    const attached = admitted(
      await coordinator.attach({
        programId: "row-badge",
        expectedSelectionId: (await opened(coordinator, target.records[0])).selectionId,
      }),
    );
    const uses = (revision: { material: typeof first.material }) =>
      revision.material.attachment!.contract.operations[0]!.dependencies.map(
        (row) => `${row.binding.name}:${row.kind}:${row.uses.join(",")}`,
      );
    expect(uses(first)).toEqual(["editing:signal-getter:call", "row:parameter:read"]);

    // A new use: the saved contract, and so the running entry's narrowed scope, gains `setEditing`.
    const added = await target.service.update({
      programId: "row-badge",
      expectedHead: first.revisionId,
      files: [
        {
          path: ROW_ENTRY,
          source: `export function Badge(scope: { row: string; editing: () => boolean; setEditing: (value: boolean) => void }) { return <span onClick={() => scope.setEditing(false)}>{scope.row}{scope.editing() ? "!" : ""}</span>; }\n`,
        },
      ],
    });
    if (added.kind !== "saved") throw new Error(JSON.stringify(added));
    expect(uses(added.revision)).toEqual([
      "editing:signal-getter:call",
      "setEditing:signal-setter:call",
      "row:parameter:read",
    ]);
    const updated = admitted(
      await coordinator.update({
        programId: "row-badge",
        expectedSelectionId: attached.selectionId,
        expectedRevisionId: added.revision.revisionId,
      }),
    );
    expect(
      updated.composition.entries[0]!.operations[0]!.dependencies.map((row) => row.binding.name),
    ).toEqual(["editing", "setEditing", "row"]);

    // A removed use drops its dependency, across a base move that rebases the anchor too.
    target.setDurable(1);
    const removed = await target.service.update({
      programId: "row-badge",
      expectedHead: added.revision.revisionId,
      files: [
        {
          path: ROW_ENTRY,
          source:
            "export function Badge(scope: { row: string }) { return <span>{scope.row}</span>; }\n",
        },
      ],
    });
    if (removed.kind !== "saved") throw new Error(JSON.stringify(removed));
    expect(uses(removed.revision)).toEqual(["row:parameter:read"]);
    expect(removed.revision.material.attachment!.contract.operations[0]!.anchor).toEqual(
      elementRef(target.compiled[1]!.roster, "button"),
    );

    // An entry the derivation refuses (the whole scope escapes) refuses the save with its coded refusal.
    const escaped = await target.service.update({
      programId: "row-badge",
      expectedHead: removed.revision.revisionId,
      files: [
        {
          path: ROW_ENTRY,
          source:
            "export function Badge(scope: { row: string }) { const all = scope; return <span>{all.row}</span>; }\n",
        },
      ],
    });
    expect(escaped).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: expect.stringMatching(
            /^(?:KST_ATTACHMENT_ENTRY_NOT_EXPORTED|KST_ATTACHMENT_SCOPE_ESCAPES|KST_ATTACHMENT_SCOPE_BINDING_INVALID|KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING|KST_ATTACHED_PROGRAM_SPANS_HOSTS)$/,
          ),
        },
      ],
    });
    expect((await target.service.open("row-badge" as never))!.head.revisionId).toBe(
      removed.revision.revisionId,
    );
  }, 240_000);

  it("saves an entry edited for a renamed binding at the new base, and the repair resumes it", async () => {
    const renamed = ROWS_V0.replaceAll("setEditing", "setIsEditing").replaceAll(
      "editing",
      "isEditing",
    );
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(renamed)]);
    const first = await createRowBadge(target);
    const coordinator = target.coordinator();
    admitted(
      await coordinator.attach({
        programId: "row-badge",
        expectedSelectionId: (await opened(coordinator, target.records[0])).selectionId,
      }),
    );
    await coordinator.forAccepted(target.records[1]!);
    expect(suspensionReasons(coordinator.entries()[0])).toEqual([["editing", "removed"]]);

    // The old binding no longer corresponds, but only the anchor is carried: the edited entry derives at the new base.
    target.setDurable(1);
    const edited = await target.service.update({
      programId: "row-badge",
      expectedHead: first.revisionId,
      files: [
        {
          path: ROW_ENTRY,
          source: ROW_BADGE.replace("editing: () => boolean", "isEditing: () => boolean").replace(
            "scope.editing()",
            "scope.isEditing()",
          ),
        },
      ],
    });
    if (edited.kind !== "saved") throw new Error(JSON.stringify(edited));
    expect(
      edited.revision.material.attachment!.contract.operations[0]!.dependencies.map(
        (row) => row.binding.name,
      ),
    ).toEqual(["isEditing", "row"]);
    const offer = (await coordinator.repairOffers()).entries[0]!;
    expect(offer).toMatchObject({ remedy: "revise", headRevisionId: edited.revision.revisionId });
    const repaired = admitted(
      await coordinator.repair({
        programId: "row-badge",
        expectedSelectionId: offer.expectedSelectionId,
        expectedRevisionId: offer.expectedRevisionId,
        revisionId: edited.revision.revisionId,
      }),
    );
    expect(repaired.composition.entries).toEqual([
      expect.objectContaining({ programId: "row-badge", revisionId: edited.revision.revisionId }),
    ]);
    // An entry still naming the old binding is refused with the derivation's code, not as stale inheritance.
    const stale = await target.service.update({
      programId: "row-badge",
      expectedHead: edited.revision.revisionId,
      files: [{ path: ROW_ENTRY, source: ROW_BADGE }],
    });
    expect(stale).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID" }],
    });
  }, 240_000);

  it("with hooks off, refuses an author's save as a user condition and carries the contract through the setting's successor", async () => {
    const moved = ROWS_V0.replace("<div><ul>", "<div><h1>Rows</h1><ul>");
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(moved)], [1]);
    const first = await createRowBadge(target);
    target.setDurable(1);
    const hooksOff = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_REFUSED_HOOKS_OFF",
          fault: "user",
          repair: {
            id: "enable-attachment-hooks",
            params: {
              reason: "hooks-off",
              setting: "execution.attachmentHooks",
              alternative: "attachment-null",
            },
          },
        },
      ],
    };
    expect(
      await target.service.update({
        programId: "row-badge",
        expectedHead: first.revisionId,
        files: [{ path: ROW_ENTRY, source: ROW_BADGE.replace("!", "?") }],
      }),
    ).toMatchObject(hooksOff);
    expect(
      await target.service.create({
        programId: "other-badge",
        files: [{ path: "karst-programs/other-badge/Main.tsx", source: ROW_BADGE }],
        attachment: {
          ...rowBadgeDeclaration(target.compiled[1]!.roster),
          operations: [
            {
              ...rowBadgeDeclaration(target.compiled[1]!.roster).operations[0]!,
              entry: { modulePath: "karst-programs/other-badge/Main.tsx", exportName: "Badge" },
            },
          ],
        },
      }),
    ).toMatchObject(hooksOff);

    // The setting's configuration successor stays saved: the contract moves through correspondence alone.
    const occurrence = {
      kind: "loaded",
      value: target.records[1]!,
      work: {},
      material: {
        source: {
          revision: 1,
          files: target.versions[1]!.map(({ path, source }) => ({
            path,
            kind: "module",
            bytes: new TextEncoder().encode(source),
          })),
        },
      },
    };
    const prepared = await target.service.prepareRequalification({
      programId: "row-badge" as never,
      occurrence: occurrence as never,
    });
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    expect(prepared.prepared).toMatchObject({
      verdict: "qualified",
      diagnostics: [],
      successor: expect.any(String),
    });
    expect((await target.service.settleRequalification(prepared.prepared)).kind).not.toBe(
      "refused",
    );
    const head = (await target.service.open("row-badge" as never))!.head;
    expect(head.revisionId).not.toBe(first.revisionId);
    expect(head.admittedAgainst).toEqual(selectorOfRecord(target.records[1]!));
    const carried = head.material.attachment!.contract;
    expect(carried.operations[0]!.anchor).toEqual(elementRef(target.compiled[1]!.roster, "button"));
    // The host (the `For` element's row, shifted by the inserted heading) moves with its anchors.
    const forRow = (roster: AuthoredSiteRoster) =>
      roster.rows.find((row) => row.kind === "element" && row.head.kind === "control-flow")!.ref;
    expect(first.material.attachment!.contract.host).toEqual(forRow(target.compiled[0]!.roster));
    expect(carried.host).not.toEqual(first.material.attachment!.contract.host);
    expect(carried.host).toEqual(forRow(target.compiled[1]!.roster));
    const shape = (rows: (typeof carried.operations)[0]["dependencies"]) =>
      rows.map((row) => [row.binding.name, row.kind, row.uses]);
    expect(shape(carried.operations[0]!.dependencies)).toEqual(
      shape(first.material.attachment!.contract.operations[0]!.dependencies),
    );
    expect(carried.bindings.map((row) => row.position)).toEqual(
      first.material.attachment!.contract.bindings.map((row) => row.position),
    );

    // Clearing the declaration is the author's alternative while the setting is off.
    const cleared = await target.service.update({
      programId: "row-badge",
      expectedHead: head.revisionId,
      files: [{ path: ROW_ENTRY, source: ROW_BADGE.replace("!", "?") }],
      attachment: null,
    });
    if (cleared.kind !== "saved") throw new Error(JSON.stringify(cleared));
    expect(cleared.revision.material.attachment).toBeUndefined();
  }, 240_000);

  it("suspends at restart after a kind change made while the host was down", async () => {
    const kind = ROWS_V0.replace("createSignal(false)", "createStore({})").replace(
      "import { createSignal, For }",
      "import { createSignal, createStore, For }",
    );
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(kind)]);
    await createRowBadge(target);
    const first = target.coordinator();
    const opening = await opened(first, target.records[0]);
    admitted(
      await first.attach({ programId: "row-badge", expectedSelectionId: opening.selectionId }),
    );
    first.close();

    const restarted = target.coordinator();
    expect((await opened(restarted, target.records[1])).composition.entries).toEqual([]);
    expect(suspensionReasons(restarted.entries()[0])).toEqual([["editing", "kind-changed"]]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);
  }, 240_000);

  it("suspends at restart after a binder position swap made while the host was down", async () => {
    const swapped = ROWS_V0.replace("(row, index) =>", "(index, row) =>");
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(swapped)]);
    await createRowBadge(target);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "row-badge",
        expectedSelectionId: (await opened(first, target.records[0])).selectionId,
      }),
    );
    first.close();
    const restarted = target.coordinator();
    expect((await opened(restarted, target.records[1])).composition.entries).toEqual([]);
    expect(suspensionReasons(restarted.entries()[0])).toEqual([["row", "position-changed"]]);
  }, 240_000);

  it("lands an overtaken attach suspended when the edit that overtook it changed a binding's kind", async () => {
    const kind = ROWS_V0.replace("createSignal(false)", "createStore({})").replace(
      "import { createSignal, For }",
      "import { createSignal, createStore, For }",
    );
    const target = await chainLane([rowsAt(ROWS_V0), rowsAt(kind)]);
    await createRowBadge(target);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator, target.records[0]);
    const source = coordinator.forAccepted(target.records[1]!);
    const attach = coordinator.attach({
      programId: "row-badge",
      expectedSelectionId: opening.selectionId,
      expiresAt: target.clock.time + 60_000,
    });
    const atNext = (await source)!.selection;
    const result = await attach;
    expect(result).toMatchObject({
      kind: "suspended",
      diagnostics: [{ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" }],
    });
    // Committed as a succession: same running entries, next epoch.
    expect(coordinator.current()!.selection.scope).toMatchObject({
      predecessorId: atNext.selectionId,
      epoch: atNext.scope.epoch + 1,
    });
    expect(coordinator.current()!.selection.composition.entries).toEqual(
      atNext.composition.entries,
    );
    expect(suspensionReasons(coordinator.entries()[0])).toEqual([["editing", "kind-changed"]]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ programId: "row-badge", status: "suspended" }),
    ]);
    // Its expiry is armed like any entry's.
    target.clock.advance(60_000);
    await coordinator.idle();
    expect(await durableEntries(target)).toEqual([]);
  }, 240_000);
});

// ---------------------------------------------------------------------------------------------
// Long and disconnected histories: real certificate payloads chained over many
// accepted revisions.

const longHead = (seq: number, session = "attachment-long") =>
  Object.freeze({
    sessionId: session,
    walEpoch: "t06",
    seq,
    projectId: `npr2_b3:${(seq + 1).toString(16).padStart(32, "0")}`,
  });
const longRoster = (seq: number, salt = "0") => `b3:${salt}${seq.toString(16).padStart(31, "0")}`;

function longRecord(
  seq: number,
  rosterId: string,
  correspondenceId?: string,
  session?: string,
): AcceptedProjectRevisionV3 {
  const head = longHead(seq, session);
  const occurrence = {
    head,
    sourceManifestId: `sm1_b3:${hex("8")}`,
    projectAssetManifestId: `pam1_b3:${hex("9")}`,
    normalizedProjectRevisionId: head.projectId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(occurrence as never);
  return acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
      attachmentHooks: true,
    },
    acceptedRevisionId,
    ...occurrence,
    derivedManifestId: `dm2_b3:${hex("a")}`,
    derivationAuthority: { kind: "derivation-context", derivationContextId: `dc1_b3:${hex("b")}` },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: `prep3_b3:${hex("c")}`,
      assessment: { kind: "admission-assessment", admissionAssessmentId: `aa2_b3:${hex("d")}` },
    }),
    authoredSites: {
      rosterId,
      lineageWitnessIds: [],
      ...(correspondenceId === undefined ? {} : { correspondenceId }),
    },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  } as never);
}

/** `length` + 1 accepted revisions of unchanged source, each linked by an identity certificate. */
async function longHistory(length: number) {
  const sources = rowsAt(ROWS_V0);
  const { roster, tables } = await compileAt(sources, 0);
  const template = (await certificate(sources, sources, 1)).correspondence;
  const certificates = Array.from({ length }, (_, index) =>
    acceptedProjectCorrespondence({
      declarations: template.declarations,
      authoredSites: template.authoredSites,
      previousRosterId: longRoster(index),
      nextRosterId: longRoster(index + 1),
      fromHead: longHead(index),
      toHead: longHead(index + 1),
    } as never),
  );
  const records = [
    longRecord(0, longRoster(0)),
    ...certificates.map((cert, index) =>
      longRecord(index + 1, longRoster(index + 1), cert.correspondenceId),
    ),
  ];
  const fork = longRecord(0, longRoster(0, "f"), undefined, "attachment-fork");
  const all = [...records, fork];
  const loads = { revisions: 0 };
  const history = {
    async loadAcceptedRevision(selector: { readonly acceptedRecordId: string }) {
      loads.revisions += 1;
      const seq = records.findIndex((row) => row.acceptedRecordId === selector.acceptedRecordId);
      const cert = certificates[seq - 1];
      return {
        kind: "loaded",
        value: all.find((row) => row.acceptedRecordId === selector.acceptedRecordId),
        material: {
          // History hands over the decoded index and parts it loaded.
          correspondence:
            cert === undefined
              ? undefined
              : { index: projectCorrespondenceIndexOfV1(cert), parts: cert.parts },
          sidecars: [],
        },
      };
    },
    async loadAuthoredSiteRoster(rosterId: string) {
      const value = all.find((row) => row.authoredSites.rosterId === rosterId);
      return value === undefined
        ? { kind: "absent", work: {} }
        : { kind: "loaded", value, roster: null };
    },
  } as unknown as AttachmentCorrespondenceHistoryV1;
  return {
    sources,
    roster,
    tables,
    records,
    fork,
    all,
    loads,
    rebase: createAttachmentSiteRebaserV1(history),
  };
}

async function longLane(length: number) {
  const target = await lane();
  const chain = await longHistory(length);
  let durable: AcceptedProjectRevisionV3 = chain.records[0]!;
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store: new MemoryProgramStore({
      projectId: PROJECT,
      material: programMaterialCodecV1(),
      backing: new MemoryProgramBacking(),
    }),
    history: {
      readCatalogRecords: () => new Map(),
      accepted: () => durable,
      loadAcceptedRevision: async (selector) =>
        ({
          kind: "loaded",
          value: chain.all.find((row) => row.acceptedRecordId === selector.acceptedRecordId),
          material: {
            source: {
              revision: 1,
              files: chain.sources.map(({ path, source }) => ({
                path,
                kind: "module" as const,
                bytes: new TextEncoder().encode(source),
              })),
            },
          },
          work: {},
        }) as never,
    },
    dependencies: async () => ({ dependsOn: () => false }),
    attachments: {
      support: () => attachmentSupportFromTablesV1(chain.tables),
      rebase: chain.rebase,
    },
  });
  const coordinator = () =>
    target.coordinator({
      programs: service,
      support: () => attachmentSupportFromTablesV1(chain.tables),
      rebase: chain.rebase,
      loadAccepted: async (selector) =>
        chain.all.find((row) => row.acceptedRecordId === selector.acceptedRecordId) ?? null,
    });
  async function save(at: AcceptedProjectRevisionV3) {
    durable = at;
    const result = await service.create({
      programId: "row-badge",
      files: [{ path: ROW_ENTRY, source: ROW_BADGE }],
      attachment: rowBadgeDeclaration(chain.roster, at.authoredSites.rosterId),
    });
    if (result.kind !== "saved") throw new Error(JSON.stringify(result));
    return result.revision;
  }
  return { ...target, ...chain, service, coordinator, save };
}

describe("carrying a contract with hooks off", () => {
  const site = (siteId: string): AuthoredSiteRef => ({
    container: {
      kind: "declaration",
      declaration: { scope: "module", modulePath: "app/rows.tsx", localName: "Rows" },
    },
    siteId,
  });
  const base = (id: string) =>
    ({ acceptedRevisionId: id, acceptedRecordId: id }) as unknown as AcceptedProjectRevisionV3;
  const contract = {
    host: site("s1"),
    operations: [
      {
        kind: "insert-after" as const,
        operationId: "badge",
        priority: 0,
        anchor: site("s2"),
        placement: "parent-tail" as const,
        entry: { modulePath: "karst-programs/badge/Main.tsx", exportName: "Badge" },
        dependencies: [],
      },
      {
        kind: "insert-before" as const,
        operationId: "badge-before",
        priority: 0,
        anchor: site("s3"),
        placement: "static-sibling" as const,
        entry: { modulePath: "karst-programs/badge/Main.tsx", exportName: "Badge" },
        dependencies: [],
      },
    ],
    bindings: [],
  };
  const carry = (authoredSites: AttachmentCorrespondenceV1["authoredSites"]) =>
    carryAttachmentContractV1(
      { rebase: async () => ({ kind: "paired", correspondence: { authoredSites } }) },
      { contract, from: base("a"), to: base("b") },
    );
  const preserve = (previous: string, next: string) =>
    ({ kind: "preserve", previous: site(previous), next: site(next) }) as const;

  it("moves the host with its anchors, and suspends once when the host does not pair", async () => {
    expect(
      await carry([preserve("s1", "s4"), preserve("s2", "s5"), preserve("s3", "s6")]),
    ).toMatchObject({ kind: "requalified", contract: { host: site("s4") } });
    expect(
      await carry([
        { kind: "remove", previous: site("s1") },
        preserve("s2", "s5"),
        preserve("s3", "s6"),
      ]),
    ).toEqual({
      kind: "suspended",
      reasons: [{ subject: "anchor", operationId: "badge", anchor: site("s1"), reason: "removed" }],
    });
  });
});

describe("attachment qualification over long and disconnected histories", () => {
  it("attaches a program saved 70 accepted revisions ago, reading each link once", async () => {
    const target = await longLane(70);
    await target.save(target.records[0]!);
    const coordinator = target.coordinator();
    const opening = await opened(coordinator, target.records[70]);
    const attached = admitted(
      await coordinator.attach({
        programId: "row-badge",
        expectedSelectionId: opening.selectionId,
      }),
    );
    expect(attached.composition.entries).toHaveLength(1);
    const reads = target.loads.revisions;
    expect(reads).toBe(70);
    // A later walk over the same history reuses the cached links.
    await coordinator.forAccepted(target.records[69]!);
    expect(target.loads.revisions).toBe(reads);
  }, 240_000);

  it("refuses an attach whose base is not an ancestor and suspends an entry that loses its history", async () => {
    const target = await longLane(5);
    await target.save(target.fork);
    const elsewhere = target.coordinator();
    const refused = refusedWith(
      await elsewhere.attach({
        programId: "row-badge",
        expectedSelectionId: (await opened(elsewhere, target.records[5])).selectionId,
      }),
    );
    expect(refused).toMatchObject([
      {
        code: "KST_ATTACHMENT_OPERATIONS_INVALID",
        fault: "user",
        repair: {
          id: "declare-attachment-operations",
          params: {
            reason: "basis-disconnected",
            cause: "not-ancestor",
            rosterId: target.records[5]!.authoredSites.rosterId,
          },
        },
      },
    ]);
    elsewhere.close();

    const coordinator = target.coordinator();
    admitted(
      await coordinator.attach({
        programId: "row-badge",
        expectedSelectionId: (await opened(coordinator, target.fork)).selectionId,
      }),
    );
    expect(
      (await coordinator.forAccepted(target.records[5]!))!.selection.composition.entries,
    ).toEqual([]);
    expect(coordinator.entries()[0]).toMatchObject({
      status: "suspended",
      unavailable: null,
      suspension: {
        diagnostics: [
          {
            code: "KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED",
            repair: {
              id: "declare-attachment-operations",
              params: { reason: "basis-disconnected", cause: "not-ancestor" },
            },
          },
        ],
      },
    });
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);
  }, 240_000);
});

// ---------------------------------------------------------------------------------------------
// Reconciliation and explicit repair over real compiles, real correspondence, the real
// program service and the real facts store. Host side only: the page's exact restoration of
// native dispatch when an entry leaves the selection is `client-executor` attachment-activation.

const T9_ROWS = `import { createSignal, For } from "solid-js";
export default function Rows(props: { rows: string[] }) {
  const [editing, setEditing] = createSignal(false);
  const edit = () => setEditing(true);
  return <div><h1>Rows</h1><ul><For each={props.rows}>{(row) => <li><button onClick={edit}>Edit</button><i>x</i></li>}</For></ul></div>;
}
`;
const T9_KIND = T9_ROWS.replace("createSignal(false)", "createStore({})").replace(
  "import { createSignal, For }",
  "import { createSignal, createStore, For }",
);
const T9_NO_TITLE = T9_ROWS.replace("<h1>Rows</h1>", "");
const T9_SPREAD = T9_ROWS.replace("<li>", "<li {...props}>");
const T9_SPREAD_NO_HANDLER = T9_SPREAD.replace("<button onClick={edit}>", "<button>");
const T9_RETITLED = T9_ROWS.replace("<h1>Rows</h1>", "<h1>All rows</h1>");

type T9Lane = Awaited<ReturnType<typeof chainLane>>;
type T9Program = "row-badge" | "edit-dispatch" | "edit-other" | "title-badge";
const T9_EDIT = `export function edit(scope: { setEditing: (value: boolean) => void }, event: MouseEvent) { scope.setEditing(true); }\n`;

const T9_PROGRAMS: Record<
  T9Program,
  {
    readonly source: string;
    readonly declare: (roster: AuthoredSiteRoster) => Record<string, unknown>;
  }
> = {
  "row-badge": {
    source: ROW_BADGE,
    declare: (roster) => ({
      kind: "insert-after",
      anchor: elementRef(roster, "button"),
      exportName: "Badge",
    }),
  },
  "edit-dispatch": {
    source: T9_EDIT,
    declare: (roster) => ({
      kind: "replace-handler",
      event: "onClick",
      anchor: elementRef(roster, "button"),
      exportName: "edit",
    }),
  },
  "edit-other": {
    source: T9_EDIT,
    declare: (roster) => ({
      kind: "replace-handler",
      event: "onClick",
      anchor: elementRef(roster, "button"),
      exportName: "edit",
    }),
  },
  "title-badge": {
    source: `export function Title() { return <em>new</em>; }\n`,
    declare: (roster) => ({
      kind: "insert-after",
      anchor: elementRef(roster, "h1"),
      exportName: "Title",
    }),
  },
};

function t9Declaration(programId: T9Program, roster: AuthoredSiteRoster) {
  const { exportName, ...op } = T9_PROGRAMS[programId].declare(roster) as { exportName: string };
  return {
    rosterId: roster.rosterId,
    operations: [
      {
        operationId: programId,
        priority: 0,
        ...op,
        entry: { modulePath: `karst-programs/${programId}/Main.tsx`, exportName },
      },
    ],
  } as never;
}

/** Save `programId` declared against the lane's durable base `seq`. */
async function t9Save(target: T9Lane, programId: T9Program, seq = 0) {
  target.setDurable(seq);
  const files = [
    { path: `karst-programs/${programId}/Main.tsx`, source: T9_PROGRAMS[programId].source },
  ];
  const previous = await target.service.open(programId);
  const result =
    previous === null
      ? await target.service.create({
          programId,
          files,
          attachment: t9Declaration(programId, target.compiled[seq]!.roster),
        })
      : await target.service.update({
          programId,
          expectedHead: previous.head.revisionId,
          files,
          attachment: t9Declaration(programId, target.compiled[seq]!.roster),
        });
  if (result.kind !== "saved") throw new Error(`expected saved, got ${JSON.stringify(result)}`);
  return result.revision;
}

/** Open at base 0 and attach `programs` in order; returns the last selection. */
async function t9Attached(
  target: T9Lane,
  coordinator: AttachmentCoordinatorV1,
  programs: readonly T9Program[],
  expiresAt?: number,
) {
  let selection = await opened(coordinator, target.records[0]);
  for (const programId of programs) {
    selection = admitted(
      await coordinator.attach({
        programId,
        expectedSelectionId: selection.selectionId,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      }),
    );
  }
  return selection;
}

const running = (selection: {
  readonly composition: { readonly entries: readonly { readonly programId: string }[] };
}) => selection.composition.entries.map((entry) => entry.programId);
const selectorOfRecord = (record: AcceptedProjectRevisionV3) => ({
  acceptedRevisionId: record.acceptedRevisionId,
  acceptedRecordId: record.acceptedRecordId,
});
const offerOf = async (coordinator: AttachmentCoordinatorV1, programId: string) =>
  (await coordinator.repairOffers()).entries.find((offer) => offer.programId === programId)!;
const durableOf = async (target: T9Lane, programId: string) =>
  ((await durableEntries(target)) as { programId: string }[] | null)?.find(
    (row) => row.programId === programId,
  ) as
    | (Record<string, unknown> & { status: string; revisionId: string; expiresAt: number | null })
    | undefined;
const t9Reasons = (
  changes: readonly {
    readonly reason: string;
    readonly operationId?: string;
    readonly binding?: { readonly name: string };
  }[],
) => changes.map((row) => [row.binding?.name ?? row.operationId ?? null, row.reason]);

describe("attachment reconciliation and repair", () => {
  it("suspends only the program whose anchor was removed, keeps it suspended across a restored source and a restart, and resumes it on an explicit repair", async () => {
    const target = await chainLane([rowsAt(T9_ROWS), rowsAt(T9_NO_TITLE), rowsAt(T9_ROWS)]);
    const [, v1, v2] = target.records as [
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
    ];
    const title = await t9Save(target, "title-badge");
    await t9Save(target, "row-badge");
    const coordinator = target.coordinator();
    const expiresAt = target.clock.time + 3_600_000;
    const attached = await t9Attached(target, coordinator, ["row-badge", "title-badge"], expiresAt);
    expect(running(attached)).toEqual(["row-badge", "title-badge"]);
    expect((await coordinator.repairOffers()).entries).toEqual([]);

    // The source edit accepts; its successor keeps row-badge and carries no branch for title-badge.
    const atV1 = (await coordinator.forAccepted(v1))!.selection;
    expect(atV1.scope).toMatchObject({
      predecessorId: attached.selectionId,
      epoch: attached.scope.epoch + 1,
    });
    expect(running(atV1)).toEqual(["row-badge"]);
    expect(JSON.stringify(atV1.composition)).not.toContain("title-badge");
    // Coded reset: title-badge stops with KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST `removed`. Preserved: its revision, expiry, program history.
    expect(await durableOf(target, "title-badge")).toMatchObject({
      status: "suspended",
      revisionId: title.revisionId,
      expiresAt,
      qualified: null,
      suspension: {
        basis: selectorOfRecord(v1),
        diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
      },
    });
    expect(await durableOf(target, "row-badge")).toMatchObject({
      status: "active",
      expiresAt,
      qualified: expect.objectContaining({ basis: selectorOfRecord(v1) }),
    });
    expect((await target.service.history("title-badge"))!.map((row) => row.revisionId)).toEqual([
      title.revisionId,
    ]);
    const atV1Offer = await offerOf(coordinator, "title-badge");
    expect(atV1Offer).toMatchObject({
      expectedSelectionId: atV1.selectionId,
      expectedRevisionId: title.revisionId,
      base: { ...selectorOfRecord(v1), rosterId: v1.authoredSites.rosterId },
      suspendedAt: selectorOfRecord(v1),
      remedy: "revise",
      headRevisionId: null,
    });
    expect(t9Reasons(atV1Offer.changes)).toEqual([["title-badge", "removed"]]);

    // Restoring the source alone resumes nothing; neither does a restart.
    const atV2 = (await coordinator.forAccepted(v2))!.selection;
    expect(running(atV2)).toEqual(["row-badge"]);
    coordinator.close();
    const restarted = target.coordinator();
    const reopened = await opened(restarted, v2);
    expect(running(reopened)).toEqual(["row-badge"]);
    const offer = await offerOf(restarted, "title-badge");
    expect(offer).toMatchObject({
      expectedSelectionId: reopened.selectionId,
      base: { ...selectorOfRecord(v2), rosterId: v2.authoredSites.rosterId },
      suspendedAt: selectorOfRecord(v1),
      remedy: "revise",
    });
    // An offer of the previous host incarnation is stale.
    expect(
      refusedWith(
        await restarted.repair({
          programId: "title-badge",
          expectedSelectionId: atV1Offer.expectedSelectionId,
          expectedRevisionId: title.revisionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUEST_STALE",
        repair: { id: "refresh-attachment-selection", params: { reason: "stale-selection" } },
      },
    ]);
    // The same revision still fails: correspondence never pairs the old h1 with the restored one.
    const still = refusedWith(
      await restarted.repair({
        programId: "title-badge",
        expectedSelectionId: offer.expectedSelectionId,
        expectedRevisionId: title.revisionId,
      }),
    );
    expect(still).toMatchObject([
      { code: "KST_ATTACHMENT_REQUEST_REFUSED", repair: { params: { reason: "still-suspended" } } },
      { code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" },
    ]);
    expect(restarted.current()!.selection.selectionId).toBe(reopened.selectionId);

    // The author re-declares against the current roster; the offer names that head; repair moves to it.
    const redeclared = await t9Save(target, "title-badge", 2);
    expect(redeclared.admittedAgainst).toEqual(selectorOfRecord(v2));
    expect(await offerOf(restarted, "title-badge")).toMatchObject({
      headRevisionId: redeclared.revisionId,
    });
    expect(
      refusedWith(
        await restarted.repair({
          programId: "title-badge",
          expectedSelectionId: offer.expectedSelectionId,
          expectedRevisionId: redeclared.revisionId,
          revisionId: redeclared.revisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "stale-revision" } } }]);
    const repaired = admitted(
      await restarted.repair({
        programId: "title-badge",
        expectedSelectionId: offer.expectedSelectionId,
        expectedRevisionId: title.revisionId,
        revisionId: redeclared.revisionId,
      }),
    );
    expect(repaired.scope).toMatchObject({
      predecessorId: reopened.selectionId,
      epoch: reopened.scope.epoch + 1,
    });
    expect(repaired.composition.entries).toEqual([
      expect.objectContaining({ programId: "row-badge" }),
      expect.objectContaining({
        programId: "title-badge",
        revisionId: redeclared.revisionId,
        operations: [
          expect.objectContaining({ anchor: elementRef(target.compiled[2]!.roster, "h1") }),
        ],
      }),
    ]);
    // Preserved across the repair: the expiry and the program history (both revisions).
    expect(await durableOf(target, "title-badge")).toMatchObject({
      status: "active",
      revisionId: redeclared.revisionId,
      expiresAt,
      suspension: null,
      qualified: expect.objectContaining({ basis: selectorOfRecord(v2) }),
    });
    expect((await target.service.history("title-badge"))!.map((row) => row.revisionId)).toEqual([
      redeclared.revisionId,
      title.revisionId,
    ]);
    expect((await restarted.repairOffers()).entries).toEqual([]);
    // Repairing it again is refused: it is active.
    expect(
      refusedWith(
        await restarted.repair({
          programId: "title-badge",
          expectedSelectionId: repaired.selectionId,
          expectedRevisionId: redeclared.revisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "not-suspended" } } }]);
  }, 240_000);

  it("suspends kind-changed bindings, refuses stale offers and resumes the same revision on an explicit repair once the source is restored", async () => {
    const target = await chainLane([rowsAt(T9_ROWS), rowsAt(T9_KIND), rowsAt(T9_ROWS)]);
    const [, v1, v2] = target.records as [
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
    ];
    const badgeRevision = await t9Save(target, "row-badge");
    await t9Save(target, "edit-dispatch");
    await t9Save(target, "title-badge");
    const coordinator = target.coordinator();
    await t9Attached(target, coordinator, ["row-badge", "edit-dispatch", "title-badge"]);

    const atV1 = (await coordinator.forAccepted(v1))!.selection;
    expect(running(atV1)).toEqual(["title-badge"]);
    const kindOffer = await offerOf(coordinator, "row-badge");
    expect(kindOffer.remedy).toBe("revise");
    expect(kindOffer.changes).toEqual([
      expect.objectContaining({
        reason: "kind-changed",
        binding: expect.objectContaining({ name: "editing" }),
        previousKind: "signal-getter",
        nextKind: "store",
      }),
    ]);
    expect((await offerOf(coordinator, "edit-dispatch")).changes).toEqual([
      expect.objectContaining({
        reason: "kind-changed",
        binding: expect.objectContaining({ name: "setEditing" }),
        previousKind: "signal-setter",
        nextKind: "store-setter",
      }),
    ]);
    // A repair at v1 fails with the current failures and changes nothing.
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "row-badge",
          expectedSelectionId: kindOffer.expectedSelectionId,
          expectedRevisionId: badgeRevision.revisionId,
        }),
      ),
    ).toMatchObject([
      { repair: { params: { reason: "still-suspended" } } },
      {
        code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST",
        repair: { params: { reasons: [expect.objectContaining({ reason: "kind-changed" })] } },
      },
    ]);
    expect(coordinator.current()!.selection.selectionId).toBe(atV1.selectionId);

    // The source is restored: nothing resumes on its own.
    const atV2 = (await coordinator.forAccepted(v2))!.selection;
    expect(running(atV2)).toEqual(["title-badge"]);
    // The v1 offer named another base: stale. A wrong expected revision: stale. An active entry: not suspended.
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "row-badge",
          expectedSelectionId: kindOffer.expectedSelectionId,
          expectedRevisionId: badgeRevision.revisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "stale-selection" } } }]);
    const offer = await offerOf(coordinator, "row-badge");
    expect(offer.expectedSelectionId).toBe(atV2.selectionId);
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "row-badge",
          expectedSelectionId: offer.expectedSelectionId,
          expectedRevisionId: (await target.service.open("edit-dispatch"))!.head.revisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "stale-revision" } } }]);
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "title-badge",
          expectedSelectionId: offer.expectedSelectionId,
          expectedRevisionId: (await target.service.open("title-badge"))!.head.revisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "not-suspended" } } }]);

    const repaired = admitted(
      await coordinator.repair({
        programId: "row-badge",
        expectedSelectionId: offer.expectedSelectionId,
        expectedRevisionId: badgeRevision.revisionId,
      }),
    );
    expect(repaired.scope).toMatchObject({
      predecessorId: atV2.selectionId,
      epoch: atV2.scope.epoch + 1,
    });
    expect(running(repaired)).toEqual(["row-badge", "title-badge"]);
    expect(await durableOf(target, "row-badge")).toMatchObject({
      status: "active",
      revisionId: badgeRevision.revisionId,
      qualified: expect.objectContaining({ basis: selectorOfRecord(v2) }),
    });
    // The other program's offer still holds: the repair did not change its state at this base.
    const dispatchOffer = await offerOf(coordinator, "edit-dispatch");
    expect(
      admitted(
        await coordinator.repair({
          programId: "edit-dispatch",
          expectedSelectionId: offer.expectedSelectionId,
          expectedRevisionId: dispatchOffer.expectedRevisionId,
        }),
      ),
    ).toMatchObject({
      composition: {
        entries: [
          expect.objectContaining({ programId: "edit-dispatch" }),
          expect.objectContaining({ programId: "row-badge" }),
          expect.objectContaining({ programId: "title-badge" }),
        ],
      },
    });
    // A spent offer is stale: the program's state changed.
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "row-badge",
          expectedSelectionId: offer.expectedSelectionId,
          expectedRevisionId: badgeRevision.revisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "stale-selection" } } }]);
  }, 240_000);

  it("suspends a placement that loses support to a parent spread and a handler that loses its replacement slot, one program at a time", async () => {
    const target = await chainLane([
      rowsAt(T9_ROWS),
      rowsAt(T9_SPREAD),
      rowsAt(T9_SPREAD_NO_HANDLER),
    ]);
    const [, v1, v2] = target.records as [
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
    ];
    await t9Save(target, "row-badge");
    await t9Save(target, "edit-dispatch");
    const coordinator = target.coordinator();
    await t9Attached(target, coordinator, ["row-badge", "edit-dispatch"]);

    const atV1 = (await coordinator.forAccepted(v1))!.selection;
    expect(running(atV1)).toEqual(["edit-dispatch"]);
    const spread = await offerOf(coordinator, "row-badge");
    // The anchor still pairs; its new site is exact, but the position is no longer supported.
    expect(spread.changes).toEqual([
      {
        subject: "anchor",
        operationId: "row-badge",
        anchor: elementRef(target.compiled[0]!.roster, "button"),
        reason: "unsupported",
        refusal: "spread",
        next: elementRef(target.compiled[1]!.roster, "button"),
      },
    ]);
    expect(atV1.composition.entries[0]!.operations[0]).toMatchObject({
      kind: "replace-handler",
      anchor: elementRef(target.compiled[1]!.roster, "button"),
    });

    const atV2 = (await coordinator.forAccepted(v2))!.selection;
    expect(atV2.composition.entries).toEqual([]);
    expect(t9Reasons((await offerOf(coordinator, "edit-dispatch")).changes)).toEqual([
      ["edit-dispatch", "unsupported"],
    ]);
    expect((await offerOf(coordinator, "edit-dispatch")).changes[0]).toMatchObject({
      refusal: "unsupported-handler",
    });
    expect(
      ((await durableEntries(target)) as { status: string }[]).map((row) => row.status),
    ).toEqual(["suspended", "suspended"]);
  }, 240_000);

  it("requalifies across an executor switch through the ordinary walk and suspends what the new executor lacks", async () => {
    // v0 runs `Rows` as ESM through its directive, v1 drops the directive (interpreted, the
    // default executor), v2 restores it. The `h1` sits beside a folded expression, which only
    // ESM places beside.
    const labelled = T9_ROWS.replace(
      "const edit =",
      `const LABEL = "rows";\n  const edit =`,
    ).replace("<h1>Rows</h1>", "<h1>Rows</h1>{LABEL}");
    const esm = `"use esm";\n${labelled}`;
    const target = await chainLane([rowsAt(esm), rowsAt(labelled), rowsAt(esm)], [], [1]);
    const [, v1, v2] = target.records as [
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
      AcceptedProjectRevisionV3,
    ];
    await t9Save(target, "row-badge");
    await t9Save(target, "edit-dispatch");
    await t9Save(target, "title-badge");
    const coordinator = target.coordinator();
    await t9Attached(target, coordinator, ["row-badge", "edit-dispatch", "title-badge"]);

    // ESM -> interpreted: the row insert and the handler requalify at the new base's executor;
    // the insert beside the folded expression suspends.
    const atV1 = (await coordinator.forAccepted(v1))!.selection;
    expect(running(atV1)).toEqual(["edit-dispatch", "row-badge"]);
    const button1 = elementRef(target.compiled[1]!.roster, "button");
    expect(atV1.composition.entries.map((entry) => entry.operations[0]!.anchor)).toEqual([
      button1,
      button1,
    ]);
    expect((await offerOf(coordinator, "title-badge")).changes).toEqual([
      {
        subject: "anchor",
        operationId: "title-badge",
        anchor: elementRef(target.compiled[0]!.roster, "h1"),
        reason: "unsupported",
        refusal: "confident-sibling",
        next: elementRef(target.compiled[1]!.roster, "h1"),
      },
    ]);

    // Interpreted -> ESM: both requalify again, kinds and binder positions unchanged.
    const atV2 = (await coordinator.forAccepted(v2))!.selection;
    expect(running(atV2)).toEqual(["edit-dispatch", "row-badge"]);
    const button2 = elementRef(target.compiled[2]!.roster, "button");
    expect(atV2.composition.entries.map((entry) => entry.operations[0]!.anchor)).toEqual([
      button2,
      button2,
    ]);
    expect(
      atV2.composition.entries.map((entry) =>
        entry.operations[0]!.dependencies.map((row) => [row.binding.name, row.kind]),
      ),
    ).toEqual([
      [["setEditing", "signal-setter"]],
      [
        ["editing", "signal-getter"],
        ["row", "parameter"],
      ],
    ]);
  }, 240_000);

  it("suspends an anchor that loses its pairing while the other programs keep running", async () => {
    const target = await chainLane([rowsAt(T9_ROWS), rowsAt(T9_RETITLED)]);
    const [, v1] = target.records as [AcceptedProjectRevisionV3, AcceptedProjectRevisionV3];
    const button0 = elementRef(target.compiled[0]!.roster, "button");
    const real = target.qualification.rebase;
    // The correspondence leaves the button unpaired (no row at all).
    const coordinator = target.coordinator({
      rebase: async (request) => {
        const result = await real(request);
        if (result.kind !== "paired") return result;
        return {
          kind: "paired",
          correspondence: {
            authoredSites: result.correspondence.authoredSites.filter(
              (row) =>
                row.kind === "add" ||
                authoredSiteRefKey(row.previous) !== authoredSiteRefKey(button0),
            ),
          },
        };
      },
    });
    await t9Save(target, "row-badge");
    await t9Save(target, "title-badge");
    const revision = await t9Save(target, "edit-dispatch");
    const attached = await t9Attached(target, coordinator, [
      "edit-dispatch",
      "row-badge",
      "title-badge",
    ]);
    const atV1 = (await coordinator.forAccepted(v1))!.selection;
    expect(atV1.scope).toMatchObject({ predecessorId: attached.selectionId });
    expect(running(atV1)).toEqual(["title-badge"]);
    expect(t9Reasons((await offerOf(coordinator, "edit-dispatch")).changes)).toEqual([
      ["edit-dispatch", "no-correspondence"],
    ]);
    expect(t9Reasons((await offerOf(coordinator, "row-badge")).changes)[0]).toEqual([
      "row-badge",
      "no-correspondence",
    ]);
    // A repair does not guess a pairing.
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "edit-dispatch",
          expectedSelectionId: atV1.selectionId,
          expectedRevisionId: revision.revisionId,
        }),
      ),
    ).toMatchObject([
      { repair: { params: { reason: "still-suspended" } } },
      { code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" },
    ]);
  }, 240_000);

  it("turns the setting off then on: one explicit bulk repair resumes the entries that pass and leaves individual offers for the rest", async () => {
    const target = await chainLane([rowsAt(T9_ROWS), rowsAt(T9_KIND)]);
    const [, v1] = target.records as [AcceptedProjectRevisionV3, AcceptedProjectRevisionV3];
    const badgeRevision = await t9Save(target, "row-badge");
    await t9Save(target, "title-badge");
    const first = target.coordinator();
    await t9Attached(target, first, ["row-badge", "title-badge"]);
    first.close();

    // Restart with the setting off: both suspend durably with KST_ATTACHMENT_SUSPENDED_HOOKS_OFF `setting-off`; requests refuse.
    const off = target.coordinator();
    expect(await off.forAccepted(acceptedAt(1, false))).toBeNull();
    expect(await off.repairOffers()).toEqual({ selectionId: null, entries: [], bulk: null });
    expect(
      refusedWith(
        await off.repair({
          programId: "row-badge",
          expectedSelectionId: "aes1_b3:none" as never,
          expectedRevisionId: badgeRevision.revisionId,
        }),
      ),
    ).toMatchObject([
      { repair: { id: "enable-attachment-hooks", params: { reason: "hooks-off" } } },
    ]);
    expect(
      await off.repairSettingSuspensions({ expectedSelectionId: "aes1_b3:none" as never }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ repair: { params: { reason: "hooks-off", programId: null } } }],
    });
    off.close();

    // On again (the source changed meanwhile): nothing resumes until the bulk offer is applied.
    const on = target.coordinator();
    const reopened = await opened(on, v1);
    expect(reopened.composition.entries).toEqual([]);
    const offers = await on.repairOffers();
    expect(offers.bulk).toEqual({
      expectedSelectionId: reopened.selectionId,
      base: { ...selectorOfRecord(v1), rosterId: v1.authoredSites.rosterId },
      programIds: ["row-badge", "title-badge"],
    });
    expect(
      offers.entries.map((offer) => [
        offer.programId,
        offer.remedy,
        offer.cause[0]!.repair.params!.reason,
      ]),
    ).toEqual([
      ["row-badge", "requalify", "setting-off"],
      ["title-badge", "requalify", "setting-off"],
    ]);
    on.close();

    // A restart between suspension and repair keeps the offers and still requires the request.
    const again = target.coordinator();
    const third = await opened(again, v1);
    expect(third.composition.entries).toEqual([]);
    expect((await again.repairOffers()).bulk).toMatchObject({
      expectedSelectionId: third.selectionId,
      programIds: ["row-badge", "title-badge"],
    });
    expect(
      await again.repairSettingSuspensions({ expectedSelectionId: reopened.selectionId }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ repair: { params: { reason: "stale-selection" } } }],
    });

    const bulk = await again.repairSettingSuspensions({ expectedSelectionId: third.selectionId });
    if (bulk.kind !== "admitted") throw new Error(JSON.stringify(bulk));
    expect(bulk.resumed).toEqual(["title-badge"]);
    expect(bulk.suspended).toEqual([
      {
        programId: "row-badge",
        diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
      },
    ]);
    expect(bulk.unavailable).toEqual([]);
    expect(bulk.selection.selection.scope).toMatchObject({
      predecessorId: third.selectionId,
      epoch: third.scope.epoch + 1,
    });
    expect(running(bulk.selection.selection)).toEqual(["title-badge"]);
    expect(await durableOf(target, "row-badge")).toMatchObject({
      status: "suspended",
      revisionId: badgeRevision.revisionId,
      suspension: {
        basis: selectorOfRecord(v1),
        diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
      },
    });
    expect(await durableOf(target, "title-badge")).toMatchObject({
      status: "active",
      qualified: expect.objectContaining({ basis: selectorOfRecord(v1) }),
    });
    // The rest keep an individual offer with their new cause; the bulk offer is spent.
    const after = await again.repairOffers();
    expect(after.bulk).toBeNull();
    expect(after.entries).toEqual([
      expect.objectContaining({
        programId: "row-badge",
        remedy: "revise",
        expectedSelectionId: bulk.selection.selection.selectionId,
      }),
    ]);
    expect(t9Reasons(after.entries[0]!.changes)).toEqual([["editing", "kind-changed"]]);
    expect(
      await again.repairSettingSuspensions({
        expectedSelectionId: bulk.selection.selection.selectionId,
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_REQUEST_REFUSED",
          repair: { params: { reason: "repair-not-available" } },
        },
      ],
    });
  }, 240_000);
});

/** Save `programId` with `count` insert operations after the row button, to approach the selection bound. */
async function t9SaveWide(target: T9Lane, programId: string, count: number) {
  const roster = target.compiled[0]!.roster;
  const modulePath = `karst-programs/${programId}/Main.tsx`;
  const result = await target.service.create({
    programId,
    files: [{ path: modulePath, source: ROW_BADGE }],
    attachment: {
      rosterId: roster.rosterId,
      operations: Array.from({ length: count }, (_, index) => ({
        operationId: `w-${index.toString().padStart(2, "0")}`,
        priority: index,
        kind: "insert-after" as const,
        anchor: elementRef(roster, "button"),
        entry: { modulePath, exportName: "Badge" },
      })),
    },
  });
  if (result.kind !== "saved") throw new Error(`expected saved, got ${JSON.stringify(result)}`);
  return result.revision;
}

/** Attach `programs` at base 0, restart with the setting off, then start again with it on at base 0. */
async function t9SettingCycle(target: T9Lane, programs: readonly string[]) {
  const first = target.coordinator();
  let selection = await opened(first, target.records[0]);
  for (const programId of programs)
    selection = admitted(
      await first.attach({ programId, expectedSelectionId: selection.selectionId }),
    );
  first.close();
  const off = target.coordinator();
  expect(await off.forAccepted(acceptedAt(1, false))).toBeNull();
  off.close();
  const on = target.coordinator();
  return { on, opening: await opened(on, target.records[0]) };
}

describe("attachment repair under faults and expiry", () => {
  it("bulk repair re-suspends only the candidate an admission conflict refuses, never the running entry", async () => {
    const target = await chainLane([rowsAt(T9_ROWS)]);
    await t9Save(target, "edit-other");
    await t9Save(target, "title-badge");
    await t9Save(target, "edit-dispatch");
    const { on, opening } = await t9SettingCycle(target, ["edit-other", "title-badge"]);
    // edit-dispatch is attached while edit-other waits for the bulk repair; both replace onClick.
    const running0 = admitted(
      await on.attach({ programId: "edit-dispatch", expectedSelectionId: opening.selectionId }),
    );
    const bulk = await on.repairSettingSuspensions({ expectedSelectionId: running0.selectionId });
    if (bulk.kind !== "admitted") throw new Error(JSON.stringify(bulk));
    expect(bulk.resumed).toEqual(["title-badge"]);
    expect(bulk.suspended).toEqual([
      {
        programId: "edit-other",
        diagnostics: [
          expect.objectContaining({
            fault: "user",
            message: expect.stringContaining("edit-dispatch"),
          }),
        ],
      },
    ]);
    expect(running(bulk.selection.selection)).toEqual(["edit-dispatch", "title-badge"]);
    expect(await durableOf(target, "edit-other")).toMatchObject({ status: "suspended" });
    expect(await durableOf(target, "edit-dispatch")).toMatchObject({ status: "active" });
    expect((await on.repairOffers()).bulk).toBeNull();
  }, 240_000);

  it("bulk repair leaves a candidate a host admission fault refuses suspended under its setting-off offer", async () => {
    const target = await chainLane([rowsAt(T9_ROWS)]);
    await t9Save(target, "edit-other");
    await t9Save(target, "title-badge");
    const { on, opening } = await t9SettingCycle(target, ["edit-other", "title-badge"]);
    admission.fault = (programIds) => {
      if (programIds.includes("edit-other")) throw new TypeError("admission exploded");
    };
    const bulk = await on.repairSettingSuspensions({ expectedSelectionId: opening.selectionId });
    if (bulk.kind !== "admitted") throw new Error(JSON.stringify(bulk));
    expect(bulk.resumed).toEqual(["title-badge"]);
    expect(bulk.suspended).toEqual([]);
    expect(bulk.unavailable).toEqual([
      {
        programId: "edit-other",
        diagnostics: [
          expect.objectContaining({
            code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
            repair: {
              id: "report-system-fault",
              params: { reason: "admission-fault", programId: "edit-other" },
            },
          }),
        ],
      },
    ]);
    expect(running(bulk.selection.selection)).toEqual(["title-badge"]);
    expect(await durableOf(target, "edit-other")).toMatchObject({
      status: "suspended",
      suspension: {
        diagnostics: [
          expect.objectContaining({
            code: "KST_ATTACHMENT_SUSPENDED_HOOKS_OFF",
            repair: expect.objectContaining({
              params: expect.objectContaining({ reason: "setting-off" }),
            }),
          }),
        ],
      },
    });
    expect((await on.repairOffers()).bulk).toMatchObject({ programIds: ["edit-other"] });
  }, 240_000);

  it("bulk repair re-suspends only the candidate that would exceed the selection bound", async () => {
    const target = await chainLane([rowsAt(T9_ROWS)]);
    await t9SaveWide(target, "wide-a", 40);
    await t9SaveWide(target, "wide-b", 40);
    const { on, opening } = await t9SettingCycle(target, ["wide-a"]);
    const withB = admitted(
      await on.attach({ programId: "wide-b", expectedSelectionId: opening.selectionId }),
    );
    const bulk = await on.repairSettingSuspensions({ expectedSelectionId: withB.selectionId });
    if (bulk.kind !== "admitted") throw new Error(JSON.stringify(bulk));
    expect(bulk.resumed).toEqual([]);
    expect(bulk.suspended).toEqual([
      {
        programId: "wide-a",
        diagnostics: [
          expect.objectContaining({
            code: "KST_ATTACHMENT_SUSPENDED",
            repair: expect.objectContaining({
              params: expect.objectContaining({ reason: "selection-too-large" }),
            }),
          }),
        ],
      },
    ]);
    expect(running(bulk.selection.selection)).toEqual(["wide-b"]);
    expect((await on.repairOffers()).entries).toEqual([
      expect.objectContaining({ programId: "wide-a", remedy: "requalify" }),
    ]);
  }, 240_000);

  it("bulk repair leaves an entry whose verdict cannot be computed suspended under its offer, and refuses when nothing is computed", async () => {
    const target = await chainLane([rowsAt(T9_ROWS)]);
    await t9Save(target, "row-badge");
    const title = await t9Save(target, "title-badge");
    const { on, opening } = await t9SettingCycle(target, ["row-badge", "title-badge"]);
    target.verdicts.set(`${title.revisionId}@${target.records[0]!.acceptedRecordId}`, null);
    const bulk = await on.repairSettingSuspensions({ expectedSelectionId: opening.selectionId });
    if (bulk.kind !== "admitted") throw new Error(JSON.stringify(bulk));
    expect(bulk.resumed).toEqual(["row-badge"]);
    expect(bulk.unavailable).toEqual([
      {
        programId: "title-badge",
        diagnostics: [
          expect.objectContaining({ code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE" }),
        ],
      },
    ]);
    expect(await durableOf(target, "title-badge")).toMatchObject({
      status: "suspended",
      suspension: expect.objectContaining({
        diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_HOOKS_OFF" })],
      }),
    });
    const offers = await on.repairOffers();
    expect(offers.bulk).toMatchObject({ programIds: ["title-badge"] });
    // Nothing computable: refused with the cause and no new epoch.
    const current = on.current()!.selection;
    expect(
      await on.repairSettingSuspensions({ expectedSelectionId: current.selectionId }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
          repair: { params: { reason: "program-unavailable" } },
        },
      ],
    });
    expect(on.current()!.selection.selectionId).toBe(current.selectionId);
  }, 240_000);

  it("refuses a repair whose facts write did not land and admits one whose uncertain write landed", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const faults = faultingFacts(target.facts(), null);
    const coordinator = target.coordinator({ facts: faults.store });
    admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: (await opened(coordinator)).selectionId,
      }),
    );
    target.pairing.set("1->2", removing);
    const atB = (await coordinator.forAccepted(B))!.selection;
    target.pairing.delete("1->2");
    const request = {
      programId: "badge",
      expectedSelectionId: atB.selectionId,
      expectedRevisionId: revision.revisionId,
    };

    faults.state.fault = { reason: "unknown", landed: false };
    expect(refusedWith(await coordinator.repair(request))).toMatchObject([
      { code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED", repair: { params: { reason: "unknown" } } },
    ]);
    expect(coordinator.current()!.selection.selectionId).toBe(atB.selectionId);
    expect(coordinator.entries()).toEqual([
      expect.objectContaining({ status: "suspended", running: false }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ status: "suspended" }),
    ]);

    faults.state.fault = { reason: "unknown", landed: true };
    const repaired = admitted(await coordinator.repair(request));
    expect(running(repaired)).toEqual(["badge"]);
    expect(await durableEntries(target)).toEqual([expect.objectContaining({ status: "active" })]);
  }, 120_000);

  it("refuses a repair whose program read fails, as a system fault", async () => {
    const target = await lane();
    const revision = await badge(target.service);
    const first = target.coordinator();
    admitted(
      await first.attach({
        programId: "badge",
        expectedSelectionId: (await opened(first)).selectionId,
      }),
    );
    target.pairing.set("1->2", removing);
    await first.forAccepted(B);
    first.close();
    await badge(target.service, "second");
    let failOpen = false;
    const restarted = target.coordinator({
      programs: {
        history: (id) => target.service.history(id),
        persistence: () => "durable",
        ended: async () => null,
        open: async (id) => {
          if (failOpen) throw new Error("store busy");
          return target.service.open(id);
        },
      },
    });
    const reopened = await opened(restarted, B);
    failOpen = true;
    expect(
      refusedWith(
        await restarted.repair({
          programId: "badge",
          expectedSelectionId: reopened.selectionId,
          expectedRevisionId: revision.revisionId,
          revisionId: "mpr1_b3:other" as never,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
        fault: "system",
        repair: { params: { reason: "program-unavailable" } },
      },
    ]);
    expect(
      refusedWith(
        await restarted.attach({ programId: "second", expectedSelectionId: reopened.selectionId }),
      ),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
        repair: { params: { reason: "program-unavailable" } },
      },
    ]);
  }, 120_000);

  it("refuses to repair an expired entry and drops it, whether or not its expiry timer ran", async () => {
    const target = await lane();
    await badge(target.service);
    await badge(target.service, "second");
    const coordinator = target.coordinator();
    let selection = await opened(coordinator);
    selection = admitted(
      await coordinator.attach({
        programId: "badge",
        expectedSelectionId: selection.selectionId,
        expiresAt: target.clock.time + 10_000,
      }),
    );
    selection = admitted(
      await coordinator.attach({
        programId: "second",
        expectedSelectionId: selection.selectionId,
        expiresAt: target.clock.time + 20_000,
      }),
    );
    target.pairing.set("1->2", removing);
    const atB = (await coordinator.forAccepted(B))!.selection;
    expect(atB.composition.entries).toEqual([]);
    const offers = await coordinator.repairOffers();
    expect(offers.entries.map((offer) => offer.programId)).toEqual(["badge", "second"]);

    // The timer ran: the entry is gone and a repair names nothing.
    target.clock.advance(10_000);
    await coordinator.idle();
    expect(coordinator.entries().map((entry) => entry.programId)).toEqual(["second"]);
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "badge",
          expectedSelectionId: offers.entries[0]!.expectedSelectionId,
          expectedRevisionId: offers.entries[0]!.expectedRevisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "not-attached" } } }]);

    // The expiry passed before its timer ran: refused as expired and dropped in that same request.
    target.clock.time += 10_000;
    expect((await coordinator.repairOffers()).entries).toEqual([]);
    expect(
      refusedWith(
        await coordinator.repair({
          programId: "second",
          expectedSelectionId: coordinator.current()!.selection.selectionId,
          expectedRevisionId: offers.entries[1]!.expectedRevisionId,
        }),
      ),
    ).toMatchObject([{ repair: { params: { reason: "expired" } } }]);
    expect(coordinator.entries()).toEqual([]);
    expect(await durableEntries(target)).toEqual([]);
  }, 120_000);
});

describe("unsaved attachments", () => {
  /**
   * One service process composed as the runtime composes it: a real ID registry and lifetimes over
   * the lane's durable programs, the save path, the coordinator's end and save hooks, and program
   * verdicts read through the service's per-program `compatibilityFor` (the reconciler's prepared
   * verdict). A restart is a new process: memory programs and lifetime records are gone; the
   * durable programs and the facts file stay. `afterVerdict` runs once a request's program verdict
   * was read, before the coordinator derives the entry from it (a race window).
   */
  function serviceProcess(
    target: Lane,
    options: {
      readonly store?: Parameters<Lane["serviceWith"]>[1];
      readonly facts?: AttachmentSelectionFactsStore;
    } = {},
  ) {
    let lifetimes!: ProgramLifetimes;
    let ids!: ProgramIds;
    const hooks: { afterVerdict: ((programId: string) => Promise<void>) | null } = {
      afterVerdict: null,
    };
    const service = target.serviceWith((durable) => {
      lifetimes = createProgramLifetimes({ durable, marked: (id) => ids.ephemeral(id) });
      ids = createProgramIds({
        lifetimes,
        durable,
        generation: {
          open: async () => undefined,
          mark: async () => {
            throw new Error("no conversation create here");
          },
        } as unknown as Pick<FsProgramGenerationStore, "open" | "mark">,
      });
      ids.recover([]);
      return ids;
    }, options.store);
    lifetimes.teardown("service", (change) => {
      service.programEnded(change.programId);
    });
    /** The selection ids serving received, in post order. */
    const successions: string[] = [];
    const coordinator = target.coordinator({
      programs: service,
      ...(options.facts === undefined ? {} : { facts: options.facts }),
      async verdict({ programId, revision, accepted }) {
        const record = await service.compatibilityFor({
          programId,
          revisionId: revision.revisionId,
          selector: {
            acceptedRevisionId: accepted.acceptedRevisionId,
            acceptedRecordId: accepted.acceptedRecordId,
          },
        });
        const after = hooks.afterVerdict;
        hooks.afterVerdict = null;
        await after?.(programId);
        return record === null
          ? null
          : { verdict: record.verdict, diagnostics: record.diagnostics };
      },
      post: (state) => {
        if (state?.kind === "selection") successions.push(state.selection.selectionId);
      },
    });
    lifetimes.teardown("attachments", (change) => coordinator.programEnded(change.programId));
    const saver = createProgramSaver({
      queue: createSourceTargetQueueV1(),
      lifetimes,
      service,
      moveAuthoring: async () => undefined,
      saved: (programId) => coordinator.programSaved(programId),
    });
    /** A live, host-minted ephemeral attachment program settled in memory at A. */
    const unsaved = async (programId: string) => {
      ids.marked(programId as ProgramId, { persistence: "ephemeral", invocation: null });
      return badge(service, programId, "ephemeral");
    };
    return { service, lifetimes, coordinator, saver, successions, unsaved, hooks };
  }

  const durableIds = async (target: Lane) =>
    ((await durableEntries(target)) ?? []).map(
      (entry) => (entry as { programId: string }).programId,
    );
  const programIds = (selection: {
    readonly composition: { readonly entries: readonly { readonly programId: string }[] };
  }) => selection.composition.entries.map((entry) => entry.programId).sort();

  it("runs an unsaved entry project-wide from its in-memory compatibility, never writes it and restarts without it", async () => {
    const target = await lane();
    const first = serviceProcess(target);
    const saved = await badge(first.service, "saved-badge");
    const revision = await first.unsaved("unsaved-badge");
    expect(await target.service.open("unsaved-badge" as never)).toBeNull();
    const opening = await opened(first.coordinator);
    const one = admitted(
      await first.coordinator.attach({
        programId: "saved-badge",
        expectedSelectionId: opening.selectionId,
      }),
    );
    const two = admitted(
      await first.coordinator.attach({
        programId: "unsaved-badge",
        expectedSelectionId: one.selectionId,
      }),
    );
    // One project-scoped selection for every viewer, broadcast like any request succession.
    expect(two.scope).toMatchObject({ scope: "project", epoch: 2 });
    expect(first.successions.at(-1)).toBe(two.selectionId);
    expect(
      two.composition.entries.find((entry) => entry.programId === "unsaved-badge"),
    ).toMatchObject({
      revisionId: revision.revisionId,
      compatibilityId: programCompatibilityId(revision.revisionId, {
        acceptedRevisionId: A.acceptedRevisionId,
        acceptedRecordId: A.acceptedRecordId,
      }),
    });
    expect(
      first.coordinator
        .entries()
        .map((entry) => [entry.programId, entry.persistence, entry.running])
        .sort(),
    ).toEqual([
      ["saved-badge", "durable", true],
      ["unsaved-badge", "ephemeral", true],
    ]);
    expect(await durableIds(target)).toEqual(["saved-badge"]);
    expect(JSON.stringify(await target.durable())).not.toContain(revision.revisionId);

    first.coordinator.close();
    const second = serviceProcess(target);
    const reopened = await opened(second.coordinator);
    expect(programIds(reopened)).toEqual(["saved-badge"]);
    expect(reopened.composition.entries[0]!.revisionId).toBe(saved.revisionId);
    expect(second.coordinator.entries().map((entry) => entry.programId)).toEqual(["saved-badge"]);
  }, 120_000);

  it("detaches an ended program's entry by the expiry succession and leaves every other entry", async () => {
    const target = await lane();
    const live = serviceProcess(target);
    await live.unsaved("ended-badge");
    await live.unsaved("kept-badge");
    const opening = await opened(live.coordinator);
    const one = admitted(
      await live.coordinator.attach({
        programId: "ended-badge",
        expectedSelectionId: opening.selectionId,
      }),
    );
    const attached = admitted(
      await live.coordinator.attach({
        programId: "kept-badge",
        expectedSelectionId: one.selectionId,
      }),
    );

    const ended = await live.lifetimes.end("ended-badge" as never, "discarded");
    if (!ended.ok || ended.persistence !== "ephemeral") throw new Error(JSON.stringify(ended));
    expect(await ended.teardown).toEqual([]);
    const after = live.coordinator.current()!.selection;
    expect(after.scope).toMatchObject({
      epoch: attached.scope.epoch + 1,
      predecessorId: attached.selectionId,
    });
    expect(programIds(after)).toEqual(["kept-badge"]);
    expect(live.successions.at(-1)).toBe(after.selectionId);
    expect(live.coordinator.entries().map((entry) => entry.programId)).toEqual(["kept-badge"]);
    expect(await target.durable()).toBeNull();
    // The ended program cannot be attached again (KST_PROGRAM_ENDED); a detach naming it changes nothing.
    expect(
      refusedWith(
        await live.coordinator.attach({
          programId: "ended-badge",
          expectedSelectionId: after.selectionId,
        }),
      ),
    ).toMatchObject([
      {
        code: "KST_PROGRAM_ENDED",
        repair: {
          id: "generate-fresh-program",
          params: { reason: "discarded", programId: "ended-badge" },
        },
      },
    ]);
    expect(
      await live.coordinator.detach({
        programId: "ended-badge",
        expectedSelectionId: after.selectionId,
      }),
    ).toMatchObject({ kind: "unchanged" });
    expect(live.coordinator.current()!.selection.selectionId).toBe(after.selectionId);
  }, 120_000);

  it("save makes the entry durable with unchanged revision and selection, and a restart keeps it", async () => {
    const target = await lane();
    const live = serviceProcess(target);
    const revision = await live.unsaved("kept-badge");
    const attached = admitted(
      await live.coordinator.attach({
        programId: "kept-badge",
        expectedSelectionId: (await opened(live.coordinator)).selectionId,
      }),
    );
    expect(await target.durable()).toBeNull();

    const saved = await live.saver.save({
      programId: "kept-badge" as never,
      expectedHead: revision.revisionId,
    });
    expect(saved).toMatchObject({ kind: "saved", head: revision.revisionId });
    expect(live.service.persistence("kept-badge" as never)).toBe("durable");
    // Persistence is not selection identity: no successor, nothing broadcast.
    expect(live.coordinator.current()!.selection.selectionId).toBe(attached.selectionId);
    expect(live.successions.at(-1)).toBe(attached.selectionId);
    expect(live.coordinator.entries()).toEqual([
      expect.objectContaining({ programId: "kept-badge", persistence: "durable", running: true }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({
        programId: "kept-badge",
        revisionId: revision.revisionId,
        status: "active",
      }),
    ]);
    // Ending a saved program changes nothing.
    expect(await live.lifetimes.end("kept-badge" as never, "released")).toMatchObject({
      ok: true,
      persistence: "durable",
    });
    expect(live.coordinator.current()!.selection.selectionId).toBe(attached.selectionId);

    live.coordinator.close();
    const restarted = serviceProcess(target);
    const reopened = await opened(restarted.coordinator);
    expect(reopened.composition.entries).toEqual([
      expect.objectContaining({ programId: "kept-badge", revisionId: revision.revisionId }),
    ]);
    expect(restarted.coordinator.entries()).toEqual([
      expect.objectContaining({ persistence: "durable", running: true }),
    ]);
  }, 120_000);

  it("an attach racing its program's end never writes the ended program; one racing its save ends durable", async () => {
    const target = await lane();
    const facts = target.facts();
    const written: string[][] = [];
    const live = serviceProcess(target, {
      facts: {
        projectId: facts.projectId,
        read: () => facts.read(),
        replace: (row, entries) => {
          written.push(entries.map((entry) => entry.programId));
          return facts.replace(row, entries);
        },
      },
    });
    await live.unsaved("ending-badge");
    const saving = await live.unsaved("saving-badge");
    const opening = await opened(live.coordinator);

    // The program ends after the attach read it and before the attach derives its entry: the entry
    // keeps the persistence read before the read (ephemeral), so no facts write names it, and the
    // end's queued detach removes it.
    live.hooks.afterVerdict = async (programId) => {
      expect(await live.lifetimes.end(programId as never, "discarded")).toMatchObject({
        ok: true,
        persistence: "ephemeral",
      });
    };
    const raced = admitted(
      await live.coordinator.attach({
        programId: "ending-badge",
        expectedSelectionId: opening.selectionId,
      }),
    );
    await live.coordinator.idle();
    expect(written.flat()).not.toContain("ending-badge");
    expect(live.coordinator.entries()).toEqual([]);
    const afterEnd = live.coordinator.current()!.selection;
    expect(afterEnd.scope).toMatchObject({ predecessorId: raced.selectionId });

    // The program is saved in the same window: the attach commits an ephemeral entry, the save's
    // queued `programSaved` makes it durable.
    let save: Promise<unknown> | undefined;
    live.hooks.afterVerdict = async (programId) => {
      save = live.saver.save({ programId: programId as never, expectedHead: saving.revisionId });
      while (live.service.persistence(programId as never) !== "durable")
        await new Promise((resolve) => setImmediate(resolve));
    };
    admitted(
      await live.coordinator.attach({
        programId: "saving-badge",
        expectedSelectionId: afterEnd.selectionId,
      }),
    );
    expect(await save).toMatchObject({ kind: "saved" });
    expect(live.coordinator.entries()).toEqual([
      expect.objectContaining({ programId: "saving-badge", persistence: "durable", running: true }),
    ]);
    expect(await durableIds(target)).toEqual(["saving-badge"]);
  }, 120_000);

  it("an uncertain save that a mismatched retry completes makes the entry durable", async () => {
    const target = await lane();
    // Each armed adopt commits, then reports an unconfirmed outcome (the service re-adopts once to confirm).
    const fault = { unsettle: 0 };
    const live = serviceProcess(target, {
      store: (durable) =>
        new Proxy(durable, {
          get(store, key) {
            const value = Reflect.get(store, key, store) as unknown;
            if (key !== "adopt") return typeof value === "function" ? value.bind(store) : value;
            return async (request: Parameters<typeof store.adopt>[0]) => {
              const result = await store.adopt(request);
              if (fault.unsettle === 0) return result;
              fault.unsettle -= 1;
              throw new ProgramStoreError({
                code: PROGRAM_SAVE_UNSETTLED,
                fault: "system",
                message: "injected unknown",
                repair: {
                  id: "retry-program-save",
                  params: { outcome: "unknown", programId: request.programId },
                },
              });
            };
          },
        }),
    });
    const revision = await live.unsaved("kept-badge");
    admitted(
      await live.coordinator.attach({
        programId: "kept-badge",
        expectedSelectionId: (await opened(live.coordinator)).selectionId,
      }),
    );

    fault.unsettle = 2;
    expect(
      await live.saver.save({
        programId: "kept-badge" as never,
        expectedHead: revision.revisionId,
      }),
    ).toMatchObject({ kind: "unsettled", diagnostic: { code: "KST_PROGRAM_SAVE_UNSETTLED" } });
    expect(live.coordinator.entries()).toEqual([
      expect.objectContaining({ persistence: "ephemeral" }),
    ]);
    expect(await target.durable()).toBeNull();

    // A retry naming another head completes the committed save and answers already-durable.
    expect(
      await live.saver.save({
        programId: "kept-badge" as never,
        expectedHead: `mpr1_b3:${hex("f")}` as never,
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_SAVE_REFUSED", repair: { params: { reason: "already-durable" } } },
      ],
    });
    expect(live.service.persistence("kept-badge" as never)).toBe("durable");
    expect(live.coordinator.entries()).toEqual([
      expect.objectContaining({ programId: "kept-badge", persistence: "durable" }),
    ]);
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ programId: "kept-badge", revisionId: revision.revisionId }),
    ]);
  }, 120_000);

  it("retries a facts write that failed while marking an entry saved", async () => {
    const target = await lane();
    const faults = faultingFacts(target.facts(), null);
    const live = serviceProcess(target, { facts: faults.store });
    const revision = await live.unsaved("kept-badge");
    const attached = admitted(
      await live.coordinator.attach({
        programId: "kept-badge",
        expectedSelectionId: (await opened(live.coordinator)).selectionId,
      }),
    );

    faults.state.fault = { reason: "not-committed", landed: false };
    expect(
      await live.saver.save({
        programId: "kept-badge" as never,
        expectedHead: revision.revisionId,
      }),
    ).toMatchObject({ kind: "saved" });
    expect(live.coordinator.entries()).toEqual([
      expect.objectContaining({ persistence: "durable" }),
    ]);
    expect(live.coordinator.diagnostics()).toEqual([
      expect.objectContaining({ code: "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED" }),
    ]);
    expect(await target.durable()).toBeNull();

    // No succession follows; the retry backoff writes the facts.
    target.clock.advance(2_000);
    await live.coordinator.idle();
    expect(await durableEntries(target)).toEqual([
      expect.objectContaining({ programId: "kept-badge", revisionId: revision.revisionId }),
    ]);
    expect(live.coordinator.current()!.selection.selectionId).toBe(attached.selectionId);
  }, 120_000);

  it("suspends an unsaved entry on a source edit in host memory only; a restart drops it", async () => {
    const target = await lane();
    const live = serviceProcess(target);
    await live.unsaved("edited-badge");
    admitted(
      await live.coordinator.attach({
        programId: "edited-badge",
        expectedSelectionId: (await opened(live.coordinator)).selectionId,
      }),
    );

    target.pairing.set("1->2", removing);
    const atB = (await live.coordinator.forAccepted(B))!.selection;
    expect(atB.composition.entries).toEqual([]);
    expect(live.coordinator.entries()).toEqual([
      expect.objectContaining({
        programId: "edited-badge",
        status: "suspended",
        persistence: "ephemeral",
        suspension: expect.objectContaining({
          diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
        }),
      }),
    ]);
    expect((await live.coordinator.repairOffers()).entries).toEqual([
      expect.objectContaining({ programId: "edited-badge", remedy: "revise" }),
    ]);
    expect(await target.durable()).toBeNull();

    live.coordinator.close();
    const restarted = serviceProcess(target);
    expect((await opened(restarted.coordinator, B)).composition.entries).toEqual([]);
    expect(restarted.coordinator.entries()).toEqual([]);
  }, 120_000);
});
