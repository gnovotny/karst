import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { decodeNfUnitV1 } from "@karst/nf-core";
import { nfUnitIdOf } from "@karst/atlas";

import type { ProgramId, ProgramSourceFile } from "@karst/authoring-surface/program-id";
import { programMaterialCodecV1, type ProgramMaterialV1 } from "../src/program-assembly.js";
import {
  createProgramService,
  programMaterialDrift,
  type ProgramService,
  type ProgramServicePorts,
  type ProgramSubmissionResult,
} from "../src/program-service.js";
import {
  FsProgramStore,
  ProgramStoreError,
  MemoryProgramBacking,
  MemoryProgramStore,
  programRevisionId,
  PROGRAM_REVISION_DIRECTORY,
  PROGRAM_UNIT_DIRECTORY,
  programStoreDirectory,
  type ProgramStore,
  type ProjectInstanceId,
} from "../src/program-store.js";
import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import type { FsProgramGenerationStore } from "../src/program-generation-store.js";
import { createProgramSaver } from "../src/program-save.js";
import { createSourceTargetQueueV1 } from "../src/source-target-authoring.js";
import { nodeAtomicFileSystem, type AtomicFileSystem } from "../src/atomic-store.js";
import type { ProgramRevisionId } from "../src/program-records.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

const PROJECT = "local-app:alpha" as ProjectInstanceId;
const MATERIAL = programMaterialCodecV1();

function selector(revision: string, record: string): AcceptedProjectRevisionSelectorV2 {
  return {
    acceptedRevisionId: `apr2_b3:${revision.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${record.repeat(32)}`,
  } as AcceptedProjectRevisionSelectorV2;
}

/** The accepted head. */
const ACCEPTED = selector("a", "b");
/** A later acceptance. */
const LATER = selector("c", "d");

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
});

const MAIN = "karst-programs/demo/Main.tsx";
const V1 = `import { Row } from "../../src/Row";\nexport function List() { return <ul><Row label="a" /></ul>; }\n`;
const V2 = `import { Row } from "../../src/Row";\nexport function List() { return <ul><Row label="b" /></ul>; }\n`;

const encoder = new TextEncoder();

function files(source: string): readonly ProgramSourceFile[] {
  return [{ path: MAIN, source }];
}

interface Harness {
  readonly service: ProgramService;
  /** Selectors the history was asked to load. */
  readonly loads: AcceptedProjectRevisionSelectorV2[];
}

function harness(
  store: ProgramStore<ProgramMaterialV1>,
  options: {
    /** The accepted head, or a sequence answered one read at a time (the last repeats). */
    readonly accepted?:
      | AcceptedProjectRevisionSelectorV2
      | null
      | readonly (AcceptedProjectRevisionSelectorV2 | null)[];
    /** Specifiers the project provides, as `<projection>:<specifier>`. */
    readonly packages?: readonly string[];
    /** The occurrence a load answers with; defaults to the requested one. */
    readonly loadedAs?: AcceptedProjectRevisionSelectorV2;
    readonly dependencies?: ProgramServicePorts["dependencies"];
    /** The ID registry; permissive (nothing marked or live) by default. */
    readonly ids?: ProgramServicePorts["ids"];
  } = {},
): Harness {
  const loads: AcceptedProjectRevisionSelectorV2[] = [];
  const appFiles = Object.entries(APP).map(([path, source]) => ({
    path,
    kind: "module" as const,
    bytes: encoder.encode(source),
  }));
  const reads = Array.isArray(options.accepted)
    ? [...options.accepted]
    : [
        options.accepted === undefined
          ? ACCEPTED
          : (options.accepted as AcceptedProjectRevisionSelectorV2 | null),
      ];
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => {
      const accepted = reads.length > 1 ? reads.shift()! : reads[0]!;
      return accepted === null ? null : ({ ...accepted } as unknown as AcceptedProjectRevisionV3);
    },
    loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) => {
      loads.push({
        acceptedRevisionId: at.acceptedRevisionId,
        acceptedRecordId: at.acceptedRecordId,
      });
      return {
        kind: "loaded",
        value: {
          ...(options.loadedAs ?? at),
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: { source: { revision: 1, files: appFiles } },
        work: {},
      } as never;
    },
  } satisfies ProgramServicePorts["history"];
  const packages = new Set(options.packages ?? []);
  return {
    service: createProgramService({
      ids: options.ids ?? permissiveProgramIdsForTest,
      store,
      history,
      dependencies:
        options.dependencies ??
        (async () => ({
          dependsOn: (specifier, projection) => packages.has(`${projection}:${specifier}`),
        })),
    }),
    loads,
  };
}

/** The occurrence `harness` loads at `at`. */
function loadedAt(at: AcceptedProjectRevisionSelectorV2) {
  return {
    kind: "loaded",
    value: {
      ...at,
      admissionConfiguration: {
        defaultExecutor: { client: "esm", server: "esm" },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
    },
    material: {
      source: {
        revision: 1,
        files: Object.entries(APP).map(([path, source]) => ({
          path,
          kind: "module" as const,
          bytes: encoder.encode(source),
        })),
      },
    },
    work: {},
  } as never;
}

function memoryStore(backing = new MemoryProgramBacking(), projectId = PROJECT) {
  return new MemoryProgramStore({ projectId, material: MATERIAL, backing });
}

function saved(result: ProgramSubmissionResult) {
  if (result.kind !== "saved")
    throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
  return result;
}

function refused(result: ProgramSubmissionResult) {
  if (result.kind !== "refused") throw new Error(`expected refused, got ${result.kind}`);
  return result;
}

describe("Program submission service", () => {
  it("creates, then updates on the expected head, returning saved revision and compatibility", async () => {
    const store = memoryStore();
    const { service } = harness(store);

    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(created).toMatchObject({
      isHead: true,
      resumed: false,
      head: created.revision.revisionId,
    });
    expect(created.revision).toMatchObject({
      programId: "demo",
      scope: "project",
      baseRevisionId: null,
    });
    expect(created.compatibility).toMatchObject({
      verdict: "qualified",
      diagnostics: [],
      selector: ACCEPTED,
    });
    expect(created.revision.material.externalLinks).toEqual([
      expect.objectContaining({
        targetModulePath: "src/Row.tsx",
        exportName: "Row",
      }),
    ]);
    // Saving is not activation: the result carries no activation state.
    expect(Object.keys(created).sort()).toEqual([
      "compatibility",
      "fastPath",
      "head",
      "isHead",
      "kind",
      "resumed",
      "revision",
      "selector",
    ]);
    // A text submission never takes the covered template-fill fast path.
    expect(created.fastPath).toBe(false);
    expect(created.selector).toEqual(ACCEPTED);

    const updated = saved(
      await service.update({
        programId: "demo",
        expectedHead: created.revision.revisionId,
        files: files(V2),
      }),
    );
    expect(updated.isHead).toBe(true);
    expect(updated.revision.baseRevisionId).toBe(created.revision.revisionId);
    expect((await service.open("demo"))?.head.revisionId).toBe(updated.revision.revisionId);
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      updated.revision.revisionId,
      created.revision.revisionId,
    ]);
    expect((await service.list()).map((program) => program.programId)).toEqual(["demo"]);
  });

  it("refuses a stale expected head with the current head and writes nothing", async () => {
    const store = memoryStore();
    const { service } = harness(store);
    const first = saved(await service.create({ programId: "demo", files: files(V1) }));
    const second = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revision.revisionId,
        files: files(V2),
      }),
    );
    const revisions = store.backing.paths(PROGRAM_REVISION_DIRECTORY);

    const stale = refused(
      await service.update({
        programId: "demo",
        expectedHead: first.revision.revisionId,
        files: files(V2.replace(`"b"`, `"c"`)),
      }),
    );
    expect(stale.currentHead).toBe(second.revision.revisionId);
    expect(stale.selector).toEqual(ACCEPTED);
    expect(stale.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_HEAD_CONFLICT",
        repair: {
          id: "refresh-program-head",
          params: {
            reason: "stale-head",
            programId: "demo",
            currentHead: second.revision.revisionId,
          },
        },
      }),
    ]);
    // The store refuses before writing the candidate's revision record.
    expect(store.backing.paths(PROGRAM_REVISION_DIRECTORY)).toEqual(revisions);
    expect((await service.open("demo"))?.head.revisionId).toBe(second.revision.revisionId);

    // A create with new content for an existing program refuses; an identical one would resume.
    expect(
      refused(await service.create({ programId: "demo", files: files(V2) })).diagnostics,
    ).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_HEAD_CONFLICT",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "exists" }),
        }),
      }),
    ]);
  });

  it("refuses package and capability imports without exact installed authority even with declared dependency membership", async () => {
    const store = memoryStore();
    const consulted: string[] = [];
    const dependencies: ProgramServicePorts["dependencies"] = async () => ({
      dependsOn: (specifier, projection) => {
        consulted.push(`${projection}:${specifier}`);
        return true;
      },
    });
    const reasons = async (source: string) =>
      refused(
        await harness(store, { dependencies }).service.create({
          programId: "demo",
          files: files(source),
        }),
      ).diagnostics.map((row) => [
        row.code,
        (row.repair.params as { reason?: unknown } | undefined)?.reason,
      ]);

    expect(
      await reasons(
        `import { clsx } from "clsx";\nexport function Tag() { return <b class={clsx("a")} />; }\n`,
      ),
    ).toEqual([["KST_PROGRAM_SUBMISSION_BASIS_FAILED", "dependency-authority-unavailable"]]);
    expect(
      await reasons(
        `import { currentUser } from "karst/auth";\nexport function who() { "use server"; return currentUser(); }\n`,
      ),
    ).toEqual([["KST_PROGRAM_SUBMISSION_BASIS_FAILED", "dependency-authority-unavailable"]]);
    expect(consulted).toEqual(["client:clsx"]);
    expect(store.backing.paths("revisions")).toEqual([]);
  });

  it("refuses when no source is accepted", async () => {
    const store = memoryStore();
    const { service, loads } = harness(store, { accepted: null });
    const result = refused(await service.create({ programId: "demo", files: files(V1) }));
    expect(result.diagnostics).toEqual([
      {
        code: "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE",
        fault: "system",
        message: expect.stringContaining("No accepted source occurrence exists yet"),
        repair: { id: "retry-after", params: { reason: "accepted-source-absent" } },
      },
    ]);
    expect(result.selector).toBeNull();
    expect(loads).toEqual([]);
    expect(store.backing.paths("revisions")).toEqual([]);
  });

  it("keeps the selector it read when accepted() moves before the save", async () => {
    const store = memoryStore();
    const { service, loads } = harness(store, { accepted: [ACCEPTED, LATER] });
    const result = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(loads).toEqual([ACCEPTED]);
    expect(result.selector).toEqual(ACCEPTED);
    expect(result.compatibility.selector).toEqual(ACCEPTED);
    expect(result.revision.admittedAgainst).toEqual(ACCEPTED);
  });

  it("maps a load of another occurrence and a failing dependency port to KST_PROGRAM_SUBMISSION_BASIS_FAILED system faults", async () => {
    const store = memoryStore();
    const basis = (reason: string) => [
      {
        code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED",
        fault: "system",
        message: expect.any(String),
        repair: { id: "report-system-fault", params: { reason } },
      },
    ];

    const mismatch = refused(
      await harness(store, { loadedAs: LATER }).service.create({
        programId: "demo",
        files: files(V1),
      }),
    );
    expect(mismatch).toMatchObject({ selector: ACCEPTED });
    expect(mismatch.diagnostics).toEqual(basis("selector-mismatch"));

    const rejected = refused(
      await harness(store, {
        dependencies: async () => {
          throw new Error("installation unavailable");
        },
      }).service.create({ programId: "demo", files: files(V1) }),
    );
    expect(rejected.diagnostics).toEqual(basis("dependency-authority-unavailable"));

    const throwing = refused(
      await harness(store, {
        dependencies: async () => ({
          dependsOn: () => {
            throw new Error("lock unreadable");
          },
        }),
      }).service.create({
        programId: "demo",
        files: files(
          `import { createSignal } from "solid-js";\nexport function Tag() { const [n] = createSignal(1); return <b>{n()}</b>; }\n`,
        ),
      }),
    );
    expect(throwing.diagnostics).toEqual(basis("dependency-authority-unavailable"));
    expect(store.backing.paths("revisions")).toEqual([]);
    expect(store.backing.paths("programs")).toEqual([]);
  });

  it("refuses a malformed Program ID with the store untouched", async () => {
    const store = memoryStore();
    const result = refused(
      await harness(store).service.create({ programId: "Bad_ID", files: files(V1) }),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_SOURCE_INVALID",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "invalid-path" }),
        }),
      }),
    ]);
    expect(store.backing.paths("revisions")).toEqual([]);
    expect(store.backing.paths("programs")).toEqual([]);
    expect(store.backing.paths("compatibility")).toEqual([]);
  });

  it("settles an identical retry to the same revision without duplicating it", async () => {
    const store = memoryStore();
    const { service } = harness(store);
    const first = saved(await service.create({ programId: "demo", files: files(V1) }));
    const retry = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(retry.revision.revisionId).toBe(first.revision.revisionId);
    expect(retry).toMatchObject({ resumed: true, isHead: true });
    expect(store.backing.paths(PROGRAM_REVISION_DIRECTORY)).toHaveLength(1);

    const update = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revision.revisionId,
        files: files(V2),
      }),
    );
    const again = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revision.revisionId,
        files: files(V2),
      }),
    );
    expect(again).toMatchObject({ resumed: true, isHead: true });
    expect(again.revision.revisionId).toBe(update.revision.revisionId);
    expect(store.backing.paths(PROGRAM_REVISION_DIRECTORY)).toHaveLength(2);
  });

  it("reports an unconfirmed write as unsettled, and open resolves it", async () => {
    const backing = new MemoryProgramBacking();
    const inner = memoryStore(backing);
    // The write commits, then its acknowledgement is lost.
    const lossy: ProgramStore<ProgramMaterialV1> = Object.assign(
      Object.create(inner) as typeof inner,
      {
        create: async (request: Parameters<typeof inner.create>[0]) => {
          await inner.create(request);
          throw new ProgramStoreError({
            code: "KST_PROGRAM_SAVE_UNSETTLED",
            fault: "system",
            message: "Program demo write outcome is not confirmed",
            repair: {
              id: "retry-program-save",
              params: { outcome: "unknown", programId: "demo" },
            },
          });
        },
      },
    );
    const result = await harness(lossy).service.create({ programId: "demo", files: files(V1) });
    expect(result).toEqual({
      kind: "unsettled",
      selector: ACCEPTED,
      diagnostic: expect.objectContaining({
        code: "KST_PROGRAM_SAVE_UNSETTLED",
        repair: {
          id: "retry-program-save",
          params: { outcome: "unknown", programId: "demo" },
        },
      }),
    });

    const { service } = harness(memoryStore(backing));
    const opened = await service.open("demo");
    expect(opened).not.toBeNull();
    const retry = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(retry).toMatchObject({ resumed: true, isHead: true });
    expect(retry.revision.revisionId).toBe(opened!.head.revisionId);
    expect(backing.paths(PROGRAM_REVISION_DIRECTORY)).toHaveLength(1);
  });

  describe("a user program", () => {
    const owning = { ...permissiveProgramIdsForTest, ownerOf: () => "user-ada" };

    it("with auth disabled refuses KST_USER_PROGRAM_REQUIRES_AUTH with the empty current head", async () => {
      const scoped = refused(
        await harness(memoryStore(), { ids: owning }).service.create({
          programId: "demo",
          files: files(V1),
        }),
      );
      expect(scoped).toMatchObject({
        currentHead: null,
        diagnostics: [expect.objectContaining({ code: "KST_USER_PROGRAM_REQUIRES_AUTH" })],
      });
    });

    it("takes its scope and owner from the ID registry at create, and from its pointer on an update", async () => {
      const store = new MemoryProgramStore({
        projectId: PROJECT,
        material: MATERIAL,
        admitUserScope: true,
      });
      const created = saved(
        await harness(store, { ids: owning }).service.create({
          programId: "demo",
          files: files(V1),
        }),
      );
      expect(created.revision.scope).toBe("user");
      expect(await store.open("demo")).toMatchObject({ scope: "user", ownerUserId: "user-ada" });
      // The registry here reads null: only the pointer can name the owner.
      const service = harness(store).service;
      const updated = saved(
        await service.update({
          programId: "demo",
          expectedHead: created.revision.revisionId,
          files: files(V2),
        }),
      );
      expect(updated.revision.scope).toBe("user");
      expect(await store.open("demo")).toMatchObject({ scope: "user", ownerUserId: "user-ada" });
    });
  });
});

/** Durable accepted history whose application source changes one durable revision at a time. */
function evolvingHistory() {
  const sources = new Map<string, Readonly<Record<string, string>>>();
  const configurations = new Map<
    string,
    { interpreterProfile: "relaxed" | "strict"; ssr: boolean }
  >();
  let durable: AcceptedProjectRevisionSelectorV2 | null = null;
  const port: ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () =>
      durable === null ? null : ({ ...durable } as unknown as AcceptedProjectRevisionV3),
    loadAcceptedRevision: async (at) => {
      const app = sources.get(at.acceptedRevisionId);
      if (app === undefined) throw new Error(`no durable revision ${at.acceptedRevisionId}`);
      return {
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
            ...configurations.get(at.acceptedRevisionId),
          },
        },
        material: {
          source: {
            revision: 1,
            files: Object.entries(app).map(([path, source]) => ({
              path,
              kind: "module" as const,
              bytes: encoder.encode(source),
            })),
          },
        },
        work: {},
      } as never;
    },
  };
  return {
    port,
    /** Make `app` durable at `at`, admitted under the default configuration or `configuration`. */
    publish(
      at: AcceptedProjectRevisionSelectorV2,
      app: Readonly<Record<string, string>>,
      configuration?: { interpreterProfile: "relaxed" | "strict"; ssr: boolean },
    ) {
      sources.set(at.acceptedRevisionId, app);
      if (configuration !== undefined) configurations.set(at.acceptedRevisionId, configuration);
      durable = at;
    },
  };
}

/**
 * Requalify the head at the accepted occurrence the way reconciliation does:
 * prepare against the loaded occurrence, then settle through the store. A
 * successor's settlement saves it and moves the head (`overtaken`).
 */
async function requalify(service: ProgramService, port: ProgramServicePorts["history"]) {
  const accepted = port.accepted()!;
  const selector = {
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  };
  const occurrence = await port.loadAcceptedRevision(selector);
  if (occurrence.kind !== "loaded") throw new Error("accepted occurrence held");
  const prepared = await service.prepareRequalification({ programId: "demo", occurrence });
  if (prepared.kind === "refused") return prepared;
  const settled = await service.settleRequalification(prepared.prepared);
  if (settled.kind !== (prepared.prepared.successor === null ? "settled" : "overtaken"))
    throw new Error(`settlement ${settled.kind}`);
  return {
    kind:
      prepared.prepared.successor !== null
        ? ("successor" as const)
        : prepared.prepared.verdict === "qualified"
          ? ("compatible" as const)
          : ("suspended" as const),
    selector,
    revisionId: prepared.prepared.expectedHead,
    diagnostics: prepared.prepared.diagnostics,
  };
}

describe("Program requalification", () => {
  const S2 = selector("e", "f");
  const S3 = selector("1", "2");

  function lane() {
    const store = memoryStore();
    const history = evolvingHistory();
    const service = createProgramService({
      ids: permissiveProgramIdsForTest,
      store,
      history: history.port,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    return { store, history, service };
  }

  // A non-callable import binding the live export (roster abi `live-value/1`) is covered by
  // program-assembly.test.ts "binds a non-callable export live".

  it("records a compatibility record for a new selector without a new revision on an unchanged app", async () => {
    const { store, history, service } = lane();
    history.publish(ACCEPTED, APP);
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    history.publish(S2, APP);
    expect(await requalify(service, history.port)).toEqual({
      kind: "compatible",
      selector: S2,
      revisionId: created.revision.revisionId,
      diagnostics: [],
    });
    expect(
      await store.compatibilityFor({
        programId: "demo",
        revisionId: created.revision.revisionId,
        selector: S2,
      }),
    ).toMatchObject({ verdict: "qualified", diagnostics: [] });
    expect(store.backing.paths(PROGRAM_REVISION_DIRECTORY)).toHaveLength(1);
    expect((await service.open("demo"))?.rowRevision).toBe(0);
    expect(await store.suspensionFor("demo")).toBeNull();
  });

  it("saves a successor for a changed admission configuration and suspends a refused profile without losing saved source", async () => {
    const { store, history, service } = lane();
    const CARD = 'export function Card() { return <p title="old">Hello</p>; }\n';
    history.publish(ACCEPTED, APP);
    const before = saved(await service.create({ programId: "demo", files: files(CARD) })).revision;
    history.publish(S2, APP, { interpreterProfile: "relaxed", ssr: true });
    expect(await requalify(service, history.port)).toMatchObject({
      kind: "successor",
      revisionId: before.revisionId,
    });
    const successor = (await service.open("demo"))!.head;
    expect(successor.baseRevisionId).toBe(before.revisionId);
    expect(successor.revisionId).not.toBe(before.revisionId);
    expect(successor.material.modules).toEqual(before.material.modules);
    expect(successor.material.admissionConfiguration.ssr).toBe(true);
    // A repeated requalification at the same occurrence qualifies the successor as it is.
    expect(await requalify(service, history.port)).toMatchObject({
      kind: "compatible",
      revisionId: successor.revisionId,
    });
    expect(await service.history("demo")).toHaveLength(2);

    history.publish(S3, APP, { interpreterProfile: "strict", ssr: true });
    expect(await requalify(service, history.port)).toMatchObject({
      kind: "suspended",
      revisionId: successor.revisionId,
    });
    expect(await store.suspensionFor("demo")).toMatchObject({ revisionId: successor.revisionId });
    const head = (await service.open("demo"))!.head;
    expect(head.revisionId).toBe(successor.revisionId);
    expect(head.material.modules).toEqual(before.material.modules);
  });

  it("keeps stored source when auto-reprint is enabled before requalification", async () => {
    const { store, history, service } = lane();
    history.publish(ACCEPTED, APP);
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(created.revision.material.modules[0]!.source).toBe(V1);
    await service.close();

    // The setting is startup-bound: restart over the same saved records with it enabled.
    const restarted = createProgramService({
      ids: permissiveProgramIdsForTest,
      store,
      history: history.port,
      autoReprint: true,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    try {
      history.publish(S2, APP);
      expect(await requalify(restarted, history.port)).toEqual({
        kind: "compatible",
        selector: S2,
        revisionId: created.revision.revisionId,
        diagnostics: [],
      });
      const basis = await restarted.programBasisAt({
        revision: created.revision,
        occurrence: loadedAt(S2),
      });
      if (!basis.ok) throw new Error(JSON.stringify(basis.diagnostics));
      expect(basis.basis.material).toEqual(created.revision.material);
      expect((await restarted.open("demo"))?.head).toEqual(created.revision);
      expect(await restarted.history("demo")).toHaveLength(1);

      const updated = saved(
        await restarted.update({
          programId: "demo",
          expectedHead: created.revision.revisionId,
          files: files(V2),
        }),
      );
      expect(updated.revision.material.modules[0]!.source).not.toBe(V2);
      expect(updated.revision.material.modules[0]!.source).toContain('label="b"');
    } finally {
      await restarted.close();
    }
  });

  it("moves the program basis to a new selector: an unrelated app edit prepares no unit", async () => {
    const { history, service } = lane();
    history.publish(ACCEPTED, APP);
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    history.publish(S2, { ...APP, "src/unrelated.ts": "export const UNRELATED = 1;\n" });
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let result;
    try {
      result = await requalify(service, history.port);
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
    expect(result).toEqual({
      kind: "compatible",
      selector: S2,
      revisionId: created.revision.revisionId,
      diagnostics: [],
    });
    // Only the new application module normalizes; no program unit is prepared.
    expect(counts.get("nf.normalize-project.modules")).toBe(1);
    expect(counts.get("service.interpreted.units-prepared.client") ?? 0).toBe(0);
    expect(counts.get("service.interpreted.units-prepared.server") ?? 0).toBe(0);
    // The moved basis answers `retainedNf` at the new selector without normalizing, and replaces
    // the program's retained basis (one program basis, one app basis).
    counts.clear();
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let retained;
    try {
      retained = await service.retainedNf({
        programId: "demo",
        revisionId: created.revision.revisionId,
        selector: S2,
      });
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
    expect(retained).toMatchObject({
      kind: "retained",
      retained: { selector: S2, revisionId: created.revision.revisionId },
    });
    expect(counts.get("nf.normalize-project.modules") ?? 0).toBe(0);
    expect(service.retention()).toEqual({ programs: 1, apps: 1, activations: 0 });
    // The moved basis is the next save's predecessor: the update still saves.
    saved(
      await service.update({
        programId: "demo",
        expectedHead: created.revision.revisionId,
        files: files(V2),
      }),
    );
  });

  it("treats a moved source-fixed material field as KST_ADMISSION_ARTIFACT_MISMATCH drift, never as a successor", async () => {
    const { service } = harness(memoryStore());
    const material = saved(await service.create({ programId: "demo", files: files(V1) })).revision
      .material;
    expect(programMaterialDrift(material, material)).toBeNull();
    // Fields that follow the occurrence (bindings, libraries, profiles, a module's NF id, which
    // names where its imports resolve) are not drift.
    expect(
      programMaterialDrift(material, {
        ...material,
        externalLinks: [],
        styleCandidates: ["x"],
        modules: material.modules.map((module) => ({
          ...module,
          moduleId: `b3:${"f".repeat(64)}` as const,
        })),
      }),
    ).toBeNull();
    for (const [field, moved] of [
      [
        "modules",
        {
          modules: material.modules.map((module) => ({ ...module, source: `${module.source}\n` })),
        },
      ],
      ["programProfile", { programProfile: "strict" as const }],
    ] as const) {
      expect(programMaterialDrift(material, { ...material, ...moved })).toEqual({
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        fault: "system",
        message: `KST_ADMISSION_ARTIFACT_MISMATCH program-material-drift: unchanged program source re-derived a different ${field}`,
        repair: {
          id: "report-system-fault",
          params: { reason: "program-material-drift", check: field },
        },
      });
    }
  });

  it("rejects material from an old ABI instead of admitting a compatibility reader", async () => {
    const { history, service } = lane();
    history.publish(ACCEPTED, APP);
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(() => MATERIAL.own({ ...created.revision.material, abi: "program-material/1" })).toThrow(
      TypeError,
    );
    expect(() =>
      MATERIAL.own({
        ...created.revision.material,
        profiles: {
          ...created.revision.material.profiles,
          client: { ...created.revision.material.profiles.client, id: "relaxed/v7" },
        },
      }),
    ).toThrow(TypeError);
  });

  it("refuses a missing program without recording anything", async () => {
    const { store, history, service } = lane();
    history.publish(ACCEPTED, APP);
    expect(await requalify(service, history.port)).toMatchObject({
      kind: "refused",
      selector: ACCEPTED,
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "missing", programId: "demo", currentHead: null } },
        },
      ],
    });
    expect(store.backing.paths("compatibility")).toEqual([]);
  });
});

/** The work counter and span names `run` reports (`@karst/crypto/work`). */
async function observedWork<T>(
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly names: readonly string[] }> {
  const names = new Set<string>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string) => names.add(name),
    span: (name: string) => names.add(name),
    mark: () => undefined,
  };
  try {
    return { value: await run(), names: [...names].sort() };
  } finally {
    delete global.__karstWorkSinkV1;
  }
}

/** Linking, cold preparation, qualification, normalization or (re)assembly: none may run on a reopen. */
const RECOMPILE_WORK = /^(nf\.|project-service\.program-(relink|assemble)|nf\.)/u;

describe("recorded programs of a saved revision", () => {
  it("records the assembly's client and server NF records and reopens them as stored, with no link or preparation work", async () => {
    const backing = new MemoryProgramBacking();
    const { service } = harness(memoryStore(backing));
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(Object.keys(created.revision.interpreted).sort()).toEqual(["client", "server"]);

    // A restart: a new store and service over the same durable substrate.
    const restarted = harness(memoryStore(backing)).service;
    const { value: programs, names } = await observedWork(() =>
      restarted.interpreted({ programId: "demo", revisionId: created.revision.revisionId }),
    );
    expect(names.filter((name) => RECOMPILE_WORK.test(name))).toEqual([]);
    for (const projection of ["client", "server"] as const) {
      const program = programs[projection];
      expect(program.id).toBe(created.revision.interpreted[projection]);
      expect(program.record.projection).toBe(projection);
      for (const { path, unitId } of program.record.units) {
        const bytes = program.units.get(unitId)!;
        expect(nfUnitIdOf(bytes)).toBe(unitId);
        expect(decodeNfUnitV1(bytes, { verify: "stored" }).unit.path).toBe(path);
      }
    }
    expect(programs.client.record.units.map((unit) => unit.path)).toEqual([MAIN]);
  });

  // A save stores the issuer's units and records without hashing
  // them again, and its closure check reads the rosters it holds; the changed unit and each new
  // record are hashed exactly once, by their preparation.
  it("hashes only the changed unit and the new records when an update is saved", async () => {
    const HELPER = "karst-programs/demo/label.ts";
    const main = (label: string) =>
      `import { Row } from "../../src/Row";\nimport { SUFFIX } from "./label";\n` +
      `export function List() { return <ul><Row label={"${label}" + SUFFIX} /></ul>; }\n`;
    const sources = (label: string) => [
      { path: MAIN, source: main(label) },
      { path: HELPER, source: `export const SUFFIX = "!";\n` },
    ];
    const { service } = harness(memoryStore());
    const created = saved(await service.create({ programId: "demo", files: sources("a") }));
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      saved(
        await service.update({
          programId: "demo",
          expectedHead: created.revision.revisionId,
          files: sources("b"),
        }),
      );
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
    expect(counts.get("service.interpreted.units-prepared.client")).toBe(1);
    // The update's issuer qualification goes by change: coverage exempts no carried unit.
    expect(counts.get("nf.issuer-qualification.by-change-declined") ?? 0).toBe(0);
    expect(counts.get("nf.issuer-compose.units-carried") ?? 0).toBeGreaterThan(0);
    expect(counts.get("program.nf-unit-id.bytes")).toBe(counts.get("nf.unit-encode.bytes"));
    expect(counts.get("program.nf-record-id.bytes")).toBe(counts.get("nf.record-root.bytes"));
  });

  it("refuses a reopen whose unit is missing without recompiling it", async () => {
    const backing = new MemoryProgramBacking();
    const { service } = harness(memoryStore(backing));
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    const [unit] = backing.paths(PROGRAM_UNIT_DIRECTORY);
    backing.delete(unit!);
    const restarted = harness(memoryStore(backing)).service;
    const { value: error, names } = await observedWork(() =>
      restarted.interpreted({ programId: "demo", revisionId: created.revision.revisionId }).then(
        () => null,
        (caught: unknown) => caught,
      ),
    );
    expect(error).toBeInstanceOf(ProgramStoreError);
    expect((error as ProgramStoreError).diagnostic).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system",
      repair: { params: { reason: "missing-unit", record: "unit" } },
    });
    expect(names.filter((name) => RECOMPILE_WORK.test(name))).toEqual([]);
    expect(backing.has(unit!)).toBe(false);
  });
});

describe("Program retained NF", () => {
  const OTHER = selector("e", "f");
  const ids = (
    retained: Extract<
      Awaited<ReturnType<ProgramService["retainedNf"]>>,
      { kind: "retained" }
    >["retained"],
  ) => retained.normalized.files.map((file) => [file.path, file.nf.id]);
  async function retainedOf(
    service: ProgramService,
    request: Parameters<ProgramService["retainedNf"]>[0],
  ) {
    const result = await service.retainedNf(request);
    if (result.kind !== "retained")
      throw new Error(`expected retained, got ${JSON.stringify(result, null, 2)}`);
    return result.retained;
  }

  it("serves each admitted head's NF without normalizing, and a text edit's successor from its own admission", async () => {
    const { service, loads } = harness(memoryStore());
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    const admissionLoads = loads.length;
    const first = await retainedOf(service, {
      programId: "demo",
      revisionId: created.revision.revisionId,
    });
    expect(loads).toHaveLength(admissionLoads);
    expect(first).toMatchObject({
      programId: "demo",
      revisionId: created.revision.revisionId,
      selector: ACCEPTED,
      modules: created.revision.material.modules,
    });
    expect(Object.fromEntries(ids(first))).toEqual({
      "src/Row.tsx": expect.any(String),
      [MAIN]: created.revision.material.modules[0]!.moduleId,
    });

    const updated = saved(
      await service.update({
        programId: "demo",
        expectedHead: created.revision.revisionId,
        files: files(V2),
      }),
    );
    const afterUpdate = loads.length;
    const second = await retainedOf(service, {
      programId: "demo",
      revisionId: updated.revision.revisionId,
    });
    expect(loads).toHaveLength(afterUpdate);
    expect(second.revisionId).toBe(updated.revision.revisionId);
    expect(second.modules[0]!.source).toContain(`label="b"`);
    expect(ids(second)).toContainEqual([MAIN, updated.revision.material.modules[0]!.moduleId]);
    expect(updated.revision.material.modules[0]!.moduleId).not.toBe(
      created.revision.material.modules[0]!.moduleId,
    );
  });

  it("serves a saved head's NF from its program basis, and releases the basis when the program ends", async () => {
    const { service } = harness(memoryStore());
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    expect(service.retention()).toEqual({ programs: 1, apps: 1, activations: 0 });
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let retained;
    try {
      retained = await retainedOf(service, {
        programId: "demo",
        revisionId: created.revision.revisionId,
      });
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
    expect(counts.get("nf.normalize-project.modules") ?? 0).toBe(0);
    expect(ids(retained)).toContainEqual([MAIN, created.revision.material.modules[0]!.moduleId]);
    // An update replaces the program's basis; the app basis is shared, not duplicated.
    saved(
      await service.update({
        programId: "demo",
        expectedHead: created.revision.revisionId,
        files: files(V2),
      }),
    );
    expect(service.retention()).toEqual({ programs: 1, apps: 1, activations: 0 });
    service.programEnded("demo" as ProgramId);
    expect(service.retention()).toEqual({ programs: 0, apps: 1, activations: 0 });
    await service.close();
    expect(service.retention()).toEqual({ programs: 0, apps: 0, activations: 0 });
  });

  // The program basis an activation record is derived from.
  it("answers an activation's program basis from the head, a kept basis, or one assembly, and releases it", async () => {
    const backing = new MemoryProgramBacking();
    const { service } = harness(memoryStore(backing));
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    const updated = saved(
      await service.update({
        programId: "demo",
        expectedHead: created.revision.revisionId,
        files: files(V2),
      }),
    );
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    const at = (service: ProgramService, revision: typeof created.revision) =>
      service.programBasisAt({ revision, occurrence: loadedAt(ACCEPTED) });
    try {
      // The head at its selector is the retained basis: nothing is assembled.
      const head = await at(service, updated.revision);
      expect(head).toMatchObject({ ok: true, reports: [] });
      expect(counts.get("project-service.program-basis-at.retained")).toBe(1);
      // An older revision (a straggling mount) is assembled once, warm, even for concurrent requests, and kept.
      const [older, again] = await Promise.all([
        at(service, created.revision),
        at(service, created.revision),
      ]);
      if (!older.ok || !again.ok) throw new Error("program basis refused");
      expect(again.basis).toBe(older.basis);
      expect(older.basis.material).toEqual(created.revision.material);
      expect(counts.get("project-service.program-basis-at.assembled")).toBe(1);
      expect(older.reports.map((report) => report.mode.kind)).not.toContain("cold");
      expect(service.retention()).toEqual({ programs: 1, apps: 1, activations: 1 });
      expect(
        (await at(service, created.revision)).ok &&
          counts.get("project-service.program-basis-at.retained"),
      ).toBe(2);
      // Program end and service close release every basis.
      service.programEnded("demo" as ProgramId);
      expect(service.retention()).toEqual({ programs: 0, apps: 1, activations: 0 });
      await service.close();
      expect(service.retention()).toEqual({ programs: 0, apps: 0, activations: 0 });

      // After a restart nothing is retained: the head's basis is assembled cold.
      const restarted = harness(memoryStore(backing)).service;
      const cold = await at(restarted, updated.revision);
      if (!cold.ok) throw new Error(JSON.stringify(cold.diagnostics));
      expect(cold.reports.map((report) => report.mode)).toContainEqual({
        kind: "cold",
        reason: "retained-basis-missing",
      });
      expect(
        counts.get("project-service.program-assembly.cold.retained-basis-missing"),
      ).toBeGreaterThan(0);
      await restarted.close();
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
  });

  it("normalizes the saved source once after a restart and reproduces the admission's NF", async () => {
    const backing = new MemoryProgramBacking();
    const admitted = harness(memoryStore(backing));
    const created = saved(await admitted.service.create({ programId: "demo", files: files(V1) }));
    const original = await retainedOf(admitted.service, {
      programId: "demo",
      revisionId: created.revision.revisionId,
    });

    const restarted = harness(memoryStore(backing));
    const renormalized = await retainedOf(restarted.service, {
      programId: "demo",
      revisionId: created.revision.revisionId,
    });
    expect(restarted.loads).toEqual([ACCEPTED]);
    expect(renormalized).not.toBe(original);
    expect(ids(renormalized)).toEqual(ids(original));
    expect(renormalized.normalized).toEqual(original.normalized);
    expect(Object.isFrozen(original.normalized)).toBe(true);
    // Retained: the next request does not load again.
    expect(
      await retainedOf(restarted.service, {
        programId: "demo",
        revisionId: created.revision.revisionId,
      }),
    ).toBe(renormalized);
    expect(restarted.loads).toHaveLength(1);
  });

  it("misses on another basis and normalizes against the requested occurrence", async () => {
    const { service, loads } = harness(memoryStore());
    const created = saved(await service.create({ programId: "demo", files: files(V1) }));
    const revisionId = created.revision.revisionId;
    const admitted = await retainedOf(service, { programId: "demo", revisionId });
    loads.length = 0;

    const other = await retainedOf(service, { programId: "demo", revisionId, selector: OTHER });
    expect(loads).toEqual([OTHER]);
    expect(other.selector).toEqual(OTHER);
    expect(await retainedOf(service, { programId: "demo", revisionId, selector: OTHER })).toBe(
      other,
    );
    // The admission basis is a different key: it misses again, once.
    const back = await retainedOf(service, { programId: "demo", revisionId });
    expect(loads).toEqual([OTHER, ACCEPTED]);
    expect(back.selector).toEqual(ACCEPTED);
    expect(ids(back)).toEqual(ids(admitted));
  });

  it("does not retain refused submissions and refuses unknown programs and revisions", async () => {
    const store = memoryStore();
    const { service, loads } = harness(store);
    const unsupported = refused(
      await service.create({
        programId: "demo",
        files: files(`"use esm";\nexport function Tag() { return <b />; }\n`),
      }),
    );
    expect(unsupported.diagnostics).toEqual([
      expect.objectContaining({ code: "KST_EXECUTION_PROFILE_UNSUPPORTED" }),
    ]);
    expect(unsupported.currentHead).toBeUndefined();
    expect(unsupported.selector).toEqual(ACCEPTED);
    expect(store.backing.paths("revisions")).toEqual([]);
    expect(store.backing.paths("programs")).toEqual([]);
    expect(
      await service.retainedNf({ programId: "demo", revisionId: "mpr1_b3:x" as never }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "missing", programId: "demo", currentHead: null } },
        },
      ],
    });

    const first = saved(await service.create({ programId: "demo", files: files(V1) }));
    const second = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revision.revisionId,
        files: files(V2),
      }),
    );
    // Assembly qualifies the stale candidate; the store refuses it on the head.
    const stale = await service.prepareSubmission({
      programId: "demo",
      expectedHead: first.revision.revisionId,
      files: files(V2.replace(`"b"`, `"c"`)),
    });
    if (stale.kind !== "prepared") throw new Error("expected prepared");
    expect(refused(await service.savePrepared(stale.prepared)).currentHead).toBe(
      second.revision.revisionId,
    );

    const before = loads.length;
    expect(
      (await retainedOf(service, { programId: "demo", revisionId: second.revision.revisionId }))
        .revisionId,
    ).toBe(second.revision.revisionId);
    expect(loads).toHaveLength(before);
    expect(
      await service.retainedNf({ programId: "demo", revisionId: `mpr1_b3:${"c".repeat(32)}` }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: {
            params: {
              reason: "stale-head",
              programId: "demo",
              currentHead: second.revision.revisionId,
            },
          },
        },
      ],
    });
    // A superseded revision in history is still served, by normalizing once.
    expect(
      (await retainedOf(service, { programId: "demo", revisionId: first.revision.revisionId }))
        .revisionId,
    ).toBe(first.revision.revisionId);
    expect(loads).toHaveLength(before + 1);
  });
});

describe("ephemeral programs in memory", () => {
  const LIVE = "churn-report-a1";
  const V3 = V2.replace(`"b"`, `"c"`);
  const of = (programId: string, source: string) => [
    { path: `karst-programs/${programId}/Main.tsx`, source },
  ];

  /** A durable filesystem store, and a registry in which `LIVE` is a live, host-minted ephemeral program. */
  async function lane() {
    const root = await mkdtemp(join(tmpdir(), "karst-program-ephemeral-"));
    cleanup.push(root);
    const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    const lease = await acquireProjectMutationLease(project);
    leases.push(lease);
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
    ids.marked(LIVE as never, { persistence: "ephemeral", invocation: null });
    const { service } = harness(durable, { ids });
    // The runtime's end path: the service drops the ended program.
    lifetimes.teardown("service", (change) => {
      service.programEnded(change.programId);
    });
    const programRoot = programStoreDirectory(project.karstDirectory);
    /** The durable store's record directories; none exist while only unsaved programs settled. */
    const records = async () => (await readdir(programRoot).catch(() => [] as string[])).sort();
    const create = async (source = V1) => {
      const prepared = await service.prepareSubmission({
        programId: LIVE,
        files: of(LIVE, source),
        persistence: "ephemeral",
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      expect(prepared.prepared.persistence).toBe("ephemeral");
      const result = saved(await service.savePrepared(prepared.prepared));
      // One revision ID domain: the memory store derives the durable store's ID.
      expect(result.revision.revisionId).toBe(
        programRevisionId({
          programId: LIVE,
          scope: "project",
          projectId: PROJECT,
          baseRevisionId: null,
          material: prepared.prepared.material,
          invocation: null,
        }),
      );
      return result;
    };
    return { service, durable, ids, lifetimes, records, create };
  }

  it("settles successive edits in memory, keeps the whole chain and writes no durable record", async () => {
    const { service, durable, records, create } = await lane();
    const r0 = await create();
    const r1 = saved(
      await service.update({ programId: LIVE, expectedHead: r0.head, files: of(LIVE, V2) }),
    );
    const r2 = saved(
      await service.update({ programId: LIVE, expectedHead: r1.head, files: of(LIVE, V3) }),
    );
    expect(service.persistence(LIVE as never)).toBe("ephemeral");
    expect((await service.open(LIVE as never))?.head.revisionId).toBe(r2.head);
    expect(
      (await service.history(LIVE as never))?.map((row) => [row.revisionId, row.baseRevisionId]),
    ).toEqual([
      [r2.head, r1.head],
      [r1.head, r0.head],
      [r0.head, null],
    ]);
    expect(
      await service.compatibilityFor({
        programId: LIVE as never,
        revisionId: r2.head,
        selector: ACCEPTED,
      }),
    ).toMatchObject({ verdict: "qualified", revisionId: r2.head });
    expect(await durable.open(LIVE as never)).toBeNull();
    // Listed from its memory store; an ended program is not (below).
    expect(
      (await service.list()).map((program) => [program.programId, program.head.revisionId]),
    ).toEqual([[LIVE, r2.head]]);
    expect(await records()).toEqual([]);
  });

  it("lists durable programs, then live ones in ID order, and an ID with a durable head once", async () => {
    const { service, durable, ids, create } = await lane();
    const ALPHA = "alpha-live";
    ids.marked(ALPHA as never, { persistence: "ephemeral", invocation: null });
    const live = await create();
    const alpha = await service.prepareSubmission({
      programId: ALPHA,
      files: of(ALPHA, V1),
      persistence: "ephemeral",
    });
    if (alpha.kind !== "prepared") throw new Error(JSON.stringify(alpha));
    saved(await service.savePrepared(alpha.prepared));
    saved(await service.create({ programId: "plain" as never, files: of("plain", V1) }));
    // Settled LIVE before ALPHA; listed after it, by ID.
    expect((await service.list()).map((program) => program.programId)).toEqual([
      "plain",
      ALPHA,
      LIVE,
    ]);
    // A durable head for a still-live ID (an uncertain save that committed) lists it once, from
    // its memory store, as `open` reads it.
    expect(
      await durable.create({
        programId: LIVE as never,
        scope: live.revision.scope,
        material: live.revision.material,
        selector: ACCEPTED,
        compatibility: { verdict: "qualified", diagnostics: [] },
        interpreted: await service.interpreted({
          programId: LIVE as never,
          revisionId: live.revision.revisionId,
        }),
      }),
    ).toMatchObject({ kind: "saved" });
    const listed = await service.list();
    expect(listed.map((program) => program.programId)).toEqual(["plain", ALPHA, LIVE]);
    expect(listed[2]).toEqual(await service.open(LIVE as never));
  });

  it("refuses a stale head with the actual settled head; of two competing edits exactly one settles", async () => {
    const { service, records, create } = await lane();
    const r0 = await create();
    // Two conversations prepare edits from the same settled head, then save at once.
    const prepared = await Promise.all(
      [V2, V3].map(async (source) => {
        const result = await service.prepareSubmission({
          programId: LIVE,
          expectedHead: r0.head,
          files: of(LIVE, source),
        });
        if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
        return result.prepared;
      }),
    );
    const results = await Promise.all(prepared.map((one) => service.savePrepared(one)));
    const winners = results.filter((result) => result.kind === "saved");
    const losers = results.filter((result) => result.kind === "refused");
    expect([winners.length, losers.length]).toEqual([1, 1]);
    const head = winners[0]!.head;
    expect(losers[0]).toMatchObject({
      currentHead: head,
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "stale-head", programId: LIVE, currentHead: head } },
        },
      ],
    });
    expect((await service.history(LIVE as never))?.map((row) => row.revisionId)).toEqual([
      head,
      r0.head,
    ]);
    expect(await records()).toEqual([]);
  });

  it("settles a program profile set and clear as in-memory successors", async () => {
    const { service, records, create } = await lane();
    const r0 = await create();
    const profile = async (expectedHead: typeof r0.head, programProfile: "relaxed" | null) => {
      const prepared = await service.prepareProgramProfile({
        programId: LIVE as never,
        expectedHead,
        programProfile,
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      return saved(await service.savePrepared(prepared.prepared));
    };
    // The relaxed override is set explicitly, then cleared back to the project default.
    const set = await profile(r0.head, "relaxed");
    expect(set.revision).toMatchObject({
      baseRevisionId: r0.head,
      material: { programProfile: "relaxed" },
    });
    const cleared = await profile(set.head, null);
    expect(cleared.revision).toMatchObject({
      baseRevisionId: set.head,
      material: { programProfile: null },
    });
    expect((await service.open(LIVE as never))?.head.revisionId).toBe(cleared.head);
    expect(await service.history(LIVE as never)).toHaveLength(3);
    expect(await records()).toEqual([]);
  });

  it("keeps every create in its persistence and reports an ended program as KST_PROGRAM_ENDED", async () => {
    const { service, lifetimes, records, create } = await lane();
    const exists = (programId: string, currentHead: string | null) => ({
      kind: "refused",
      currentHead,
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "exists", programId, currentHead } },
        },
      ],
    });
    // A durable create naming the live ID refuses, before and after its first settlement.
    expect(await service.create({ programId: LIVE as never, files: of(LIVE, V1) })).toMatchObject(
      exists(LIVE, null),
    );
    const r0 = await create();
    expect(await service.create({ programId: LIVE as never, files: of(LIVE, V2) })).toMatchObject(
      exists(LIVE, r0.head),
    );
    expect(await records()).toEqual([]);
    // An ephemeral create needs a live host-minted program; a durable one never lands in memory.
    const plain = await service.prepareSubmission({
      programId: "plain" as never,
      files: of("plain", V1),
      persistence: "ephemeral",
    });
    if (plain.kind !== "prepared") throw new Error(JSON.stringify(plain));
    await expect(service.savePrepared(plain.prepared)).rejects.toThrow(TypeError);
    const durableHead = saved(
      await service.create({ programId: "plain" as never, files: of("plain", V1) }),
    ).head;
    expect(service.persistence("plain" as never)).toBe("durable");
    expect(await records()).toEqual(["compatibility", "programs", "records", "revisions", "units"]);
    expect(await service.savePrepared(plain.prepared)).toMatchObject(exists("plain", durableHead));

    // After release the chain is unreachable and every reference reports KST_PROGRAM_ENDED.
    await lifetimes.end(LIVE as never, "released");
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "released", programId: LIVE } },
    };
    expect(service.persistence(LIVE as never)).toBe("durable");
    expect(await service.open(LIVE as never)).toBeNull();
    expect(
      await service.update({
        programId: LIVE as never,
        expectedHead: r0.head,
        files: of(LIVE, V2),
      }),
    ).toMatchObject({ kind: "refused", diagnostics: [ended] });
    expect(
      await service.retainedNf({ programId: LIVE as never, revisionId: r0.head }),
    ).toMatchObject({ kind: "refused", diagnostics: [ended] });
    const again = await service.prepareSubmission({
      programId: LIVE,
      files: of(LIVE, V1),
      persistence: "ephemeral",
    });
    if (again.kind !== "prepared") throw new Error(JSON.stringify(again));
    expect(await service.savePrepared(again.prepared)).toMatchObject({
      kind: "refused",
      diagnostics: [ended],
    });
    expect(await service.create({ programId: LIVE as never, files: of(LIVE, V1) })).toMatchObject({
      kind: "refused",
      diagnostics: [ended],
    });
    expect((await service.list()).map((program) => program.programId)).toEqual(["plain"]);
  });

  it("drops the ended program and its retained NF and reports the change that stops its mounts", async () => {
    const { service, lifetimes, records, create } = await lane();
    const r0 = await create();
    expect(
      await service.retainedNf({ programId: LIVE as never, revisionId: r0.head }),
    ).toMatchObject({ kind: "retained" });
    const changes: string[] = [];
    service.observeChanges((programId) => changes.push(programId));

    const result = await lifetimes.end(LIVE as never, "discarded");
    if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
    expect(await result.teardown).toEqual([]);
    expect(changes).toEqual([LIVE]);
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "discarded", programId: LIVE } },
    };
    // The retained NF is gone with the program: nothing is served from it.
    expect(
      await service.retainedNf({ programId: LIVE as never, revisionId: r0.head }),
    ).toMatchObject({ kind: "refused", diagnostics: [ended] });
    expect(await service.open(LIVE as never)).toBeNull();
    expect(await service.history(LIVE as never)).toBeNull();
    expect(await service.list()).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it("keeps an update that settled before the end; one routed before it and written after reports KST_PROGRAM_ENDED", async () => {
    const { service, lifetimes, create } = await lane();
    const r0 = await create();
    const prepare = async (expectedHead: typeof r0.head, source: string) => {
      const prepared = await service.prepareSubmission({
        programId: LIVE,
        expectedHead,
        files: of(LIVE, source),
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      return prepared.prepared;
    };
    // Settled before disposal: an ordinary in-memory settlement.
    const r1 = saved(await service.savePrepared(await prepare(r0.head, V2)));
    expect((await service.history(LIVE as never))?.map((row) => row.revisionId)).toEqual([
      r1.head,
      r0.head,
    ]);
    // Routed to the memory store, then the program ends before the write settles.
    const late = await prepare(r1.head, V3);
    const changes: string[] = [];
    service.observeChanges((programId) => changes.push(programId));
    const routed = service.savePrepared(late);
    const ending = lifetimes.end(LIVE as never, "released");
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "released", programId: LIVE } },
    };
    expect(await routed).toMatchObject({ kind: "refused", diagnostics: [ended] });
    expect(await ending).toMatchObject({ ok: true, persistence: "ephemeral" });
    // The late write's change report arrives after the end; nothing of the program came back.
    expect(changes).toEqual([LIVE, LIVE]);
    expect(await service.open(LIVE as never)).toBeNull();
    expect(await service.list()).toEqual([]);
    expect(
      await service.retainedNf({ programId: LIVE as never, revisionId: r1.head }),
    ).toMatchObject({ kind: "refused", diagnostics: [ended] });
  });
});

describe("saving an ephemeral program", () => {
  const LIVE = "churn-report-a1" as ProgramId;
  const of = (source: string) => [{ path: `karst-programs/${LIVE}/Main.tsx`, source }];
  const V3 = V2.replace(`"b"`, `"c"`);
  const NEXT = selector("e", "f");

  /** Writes into one record directory fail while `fault` names it (`link`: a create; `sync`: its directory fsync). */
  function faultyFileSystem(fault: {
    current: { readonly point: "link" | "sync"; readonly directory: string } | null;
  }): AtomicFileSystem {
    const hit = (point: "link" | "sync", path: string) =>
      fault.current?.point === point && path.endsWith(`/${fault.current.directory}`);
    return {
      ...nodeAtomicFileSystem,
      async open(path, flags) {
        const handle = await nodeAtomicFileSystem.open(path, flags);
        return {
          ...handle,
          async sync() {
            if (flags === "r" && hit("sync", path))
              throw Object.assign(new Error("injected directory fsync fault"), { code: "EIO" });
            await handle.sync();
          },
        };
      },
      async publishNoReplace(from, to) {
        if (hit("link", to.slice(0, to.lastIndexOf("/"))))
          throw Object.assign(new Error("injected link fault"), { code: "ENOSPC" });
        return nodeAtomicFileSystem.publishNoReplace(from, to);
      },
    };
  }

  /**
   * One service process over a filesystem durable store: the registry with `LIVE` marked ephemeral,
   * its lifetime record (live only in the first process), the saver over one target queue, and a
   * history whose durable selector and application source the test moves.
   */
  async function saveLane() {
    const root = await mkdtemp(join(tmpdir(), "karst-program-save-"));
    cleanup.push(root);
    const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    const lease = await acquireProjectMutationLease(project);
    leases.push(lease);
    const fault: {
      current: { readonly point: "link" | "sync"; readonly directory: string } | null;
    } = { current: null };
    const basis = { durable: ACCEPTED, app: { ...APP } as Record<string, string> };
    const history = {
      readCatalogRecords: () => new Map(),
      accepted: () => ({ ...basis.durable }) as unknown as AcceptedProjectRevisionV3,
      loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
        ({
          kind: "loaded",
          value: {
            ...at,
            admissionConfiguration: {
              defaultExecutor: { client: "esm", server: "esm" },
              interpreterProfile: "relaxed",
              ssr: false,
              candidateDiscoveryMode: "nf",
            },
          },
          material: {
            source: {
              revision: 1,
              files: Object.entries(basis.app).map(([path, source]) => ({
                path,
                kind: "module" as const,
                bytes: encoder.encode(source),
              })),
            },
          },
          work: {},
        }) as never,
    };
    const process = (live: boolean) => {
      const durable = new FsProgramStore(project, lease, {
        projectId: PROJECT,
        material: MATERIAL,
        fileSystem: faultyFileSystem(fault),
      });
      let saver: ReturnType<typeof createProgramSaver> | undefined;
      const lifetimes = createProgramLifetimes({
        durable,
        marked: (id) => ids.ephemeral(id),
        resolveSave: async (id) => saver?.settle(id),
      });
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
      // Every generation record is recovered: the marker survives a restart, the lifetime record does not.
      ids.recover([
        {
          kind: "record",
          record: { programId: LIVE, marker: { persistence: "ephemeral", invocation: null } },
        },
      ] as never);
      if (live) lifetimes.start(LIVE);
      const service = createProgramService({
        store: durable,
        ids,
        history,
        dependencies: async () => ({ dependsOn: () => false }),
      });
      const ended: string[] = [];
      lifetimes.teardown("service", (change) => {
        ended.push(change.programId);
        service.programEnded(change.programId);
      });
      const queue = createSourceTargetQueueV1();
      /** Each authoring move; a test may hold it (`held`) to act while the save is past its pointer write. */
      const moves: ProgramId[] = [];
      const hold: { current: Promise<void> | null } = { current: null };
      saver = createProgramSaver({
        queue,
        lifetimes,
        service,
        moveAuthoring: async (id) => {
          moves.push(id);
          await hold.current;
        },
        saved: async () => undefined,
      });
      const changes: (string | undefined)[][] = [];
      service.observeChanges((id, kind) => changes.push([id, kind]));
      return { durable, lifetimes, ids, service, saver, queue, moves, hold, changes, ended };
    };
    const first = process(true);
    const settle = async (source: string, expectedHead?: ProgramRevisionId) => {
      if (expectedHead !== undefined)
        return saved(
          await first.service.update({ programId: LIVE, expectedHead, files: of(source) }),
        );
      const prepared = await first.service.prepareSubmission({
        programId: LIVE,
        files: of(source),
        persistence: "ephemeral",
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      return saved(await first.service.savePrepared(prepared.prepared));
    };
    const occurrence = async (at: AcceptedProjectRevisionSelectorV2) =>
      history.loadAcceptedRevision(at) as never;
    const records = async (directory: string) =>
      (
        await readdir(join(programStoreDirectory(project.karstDirectory), directory)).catch(
          () => [] as string[],
        )
      ).sort();
    return { ...first, basis, fault, settle, occurrence, records, restart: () => process(false) };
  }

  it("saves the whole chain under unchanged IDs; the program runs on as a durable one", async () => {
    const lane = await saveLane();
    const r0 = await lane.settle(V1);
    const r1 = await lane.settle(V2, r0.head);
    const retained = await lane.service.retainedNf({ programId: LIVE, revisionId: r1.head });
    if (retained.kind !== "retained") throw new Error(JSON.stringify(retained));
    const chain = await lane.service.history(LIVE);
    lane.changes.length = 0;
    // The unsaved chain's units are in memory only; saving writes them before the pointer.
    const unsaved = await lane.service.interpreted({ programId: LIVE, revisionId: r1.head });
    expect(await lane.records("units")).toEqual([]);

    const result = saved(await lane.saver.save({ programId: LIVE, expectedHead: r1.head }));
    expect(result).toMatchObject({
      head: r1.head,
      isHead: true,
      resumed: false,
      revision: { revisionId: r1.head },
      compatibility: { revisionId: r1.head, selector: ACCEPTED, verdict: "qualified" },
    });
    // The durable store holds the same chain, record for record; the head did not move.
    expect(await lane.durable.history(LIVE)).toEqual(chain);
    expect(await lane.service.history(LIVE)).toEqual(chain);
    expect(lane.service.persistence(LIVE)).toBe("durable");
    expect(await lane.records("revisions")).toHaveLength(2);
    for (const revision of chain!) {
      const durable = await lane.durable.interpreted({
        programId: LIVE,
        revisionId: revision.revisionId,
      });
      expect([durable.client.id, durable.server.id]).toEqual([
        revision.interpreted.client,
        revision.interpreted.server,
      ]);
    }
    const durableHead = await lane.durable.interpreted({ programId: LIVE, revisionId: r1.head });
    for (const projection of ["client", "server"] as const) {
      expect(durableHead[projection].recordBytes).toEqual(unsaved[projection].recordBytes);
      for (const { unitId } of durableHead[projection].record.units) {
        expect(durableHead[projection].units.get(unitId)).toEqual(
          unsaved[projection].units.get(unitId),
        );
      }
    }
    // The lifetime record was dropped without ending: no teardown, never KST_PROGRAM_ENDED.
    expect([
      lane.lifetimes.has(LIVE),
      lane.lifetimes.ended(LIVE),
      lane.ids.ended(LIVE),
      await lane.service.ended(LIVE),
      lane.ended,
    ]).toEqual([false, null, null, null, []]);
    expect(lane.moves).toEqual([LIVE]);
    expect(lane.changes).toEqual([[LIVE, "persistence"]]);
    expect((await lane.service.list()).map((program) => program.programId)).toEqual([LIVE]);
    // Its retained NF survives the save (same revision, same selector).
    expect(await lane.service.retainedNf({ programId: LIVE, revisionId: r1.head })).toEqual(
      retained,
    );

    // A retry returns the original result; release and Discard no longer apply.
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r1.head })).toEqual(result);
    expect(await lane.lifetimes.end(LIVE, "discarded")).toEqual({
      ok: true,
      programId: LIVE,
      persistence: "durable",
    });
    expect(await lane.lifetimes.end(LIVE, "released")).toEqual({
      ok: true,
      programId: LIVE,
      persistence: "durable",
    });
    // A later edit lands durably; a save after it is not a retry and refuses already-durable.
    const r2 = await lane.settle(V3, r1.head);
    expect((await lane.durable.history(LIVE))?.map((row) => row.revisionId)).toEqual([
      r2.head,
      r1.head,
      r0.head,
    ]);
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r2.head })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_SAVE_REFUSED",
          repair: { params: { reason: "already-durable", programId: LIVE, settledHead: r2.head } },
        },
      ],
    });
    // The earlier save's own retry still answers with its original result.
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r1.head })).toEqual(result);

    // After a restart: a retry naming the durable head reports saved; the marker no longer matters.
    const restarted = lane.restart();
    expect(await restarted.saver.save({ programId: LIVE, expectedHead: r2.head })).toMatchObject({
      kind: "saved",
      head: r2.head,
      isHead: true,
      resumed: true,
      revision: { revisionId: r2.head },
      compatibility: { verdict: "qualified" },
    });
    expect(await restarted.saver.save({ programId: LIVE, expectedHead: r1.head })).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_SAVE_REFUSED", repair: { params: { reason: "already-durable" } } },
      ],
    });
    expect([await restarted.service.ended(LIVE), restarted.service.persistence(LIVE)]).toEqual([
      null,
      "durable",
    ]);
    expect(
      saved(
        await restarted.service.update({ programId: LIVE, expectedHead: r2.head, files: of(V1) }),
      ).revision.baseRevisionId,
    ).toBe(r2.head);
  });

  it("refuses stale, unsettled, ended and durable saves; concurrent saves of one head both answer saved", async () => {
    const lane = await saveLane();
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r(1) })).toMatchObject({
      kind: "refused",
      currentHead: null,
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "missing", programId: LIVE, currentHead: null } },
        },
      ],
    });
    const r0 = await lane.settle(V1);
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r(1) })).toMatchObject({
      kind: "refused",
      currentHead: r0.head,
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "stale-head", currentHead: r0.head } },
        },
      ],
    });
    expect(lane.service.persistence(LIVE)).toBe("ephemeral");
    expect(await lane.records("programs")).toEqual([]);

    const [first, second] = await Promise.all(
      [0, 1].map(() => lane.saver.save({ programId: LIVE, expectedHead: r0.head })),
    );
    expect(saved(first!)).toEqual(second);
    expect(lane.moves).toEqual([LIVE]);

    const plain = saved(
      await lane.service.create({
        programId: "plain" as never,
        files: [{ path: "karst-programs/plain/Main.tsx", source: V1 }],
      }),
    );
    expect(
      await lane.saver.save({ programId: "plain" as never, expectedHead: plain.head }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_SAVE_REFUSED",
          repair: {
            params: { reason: "already-durable", programId: "plain", settledHead: plain.head },
          },
        },
      ],
    });

    const OTHER = "other-ephemeral" as ProgramId;
    lane.ids.marked(OTHER, { persistence: "ephemeral", invocation: null });
    await lane.lifetimes.end(OTHER, "discarded");
    expect(await lane.saver.save({ programId: OTHER, expectedHead: r0.head })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "discarded", programId: OTHER } },
        },
      ],
    });
  });

  it("refuses an incompatible head with its diagnostics and keeps it unsaved", async () => {
    const lane = await saveLane();
    const r0 = await lane.settle(V1);
    // The application drops the export the program uses; the durable selector moves with it.
    lane.basis.durable = NEXT;
    lane.basis.app = {};
    const refusedSave = await lane.saver.save({ programId: LIVE, expectedHead: r0.head });
    expect(refusedSave).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_SAVE_REFUSED",
          repair: { params: { reason: "incompatible", programId: LIVE, settledHead: r0.head } },
        },
        { fault: "user" },
      ],
    });
    // The reconciler's settled suspension refuses the same way.
    const prepared = await lane.service.prepareRequalification({
      programId: LIVE,
      occurrence: await lane.occurrence(NEXT),
    });
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    expect(await lane.service.settleRequalification(prepared.prepared)).toMatchObject({
      kind: "settled",
      suspension: { revisionId: r0.head },
    });
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_SAVE_REFUSED", repair: { params: { reason: "incompatible" } } },
        ...prepared.prepared.diagnostics.map(() => ({})),
      ],
    });
    expect([
      lane.service.persistence(LIVE),
      (await lane.service.open(LIVE))?.head.revisionId,
      await lane.records("programs"),
    ]).toEqual(["ephemeral", r0.head, []]);
  });

  it("serializes writes routed during the save: they land durably afterwards, never in the dropped memory store", async () => {
    const lane = await saveLane();
    const r0 = await lane.settle(V1);
    // An edit and a reconciler settlement, both prepared against the unsaved head before the save.
    const edit = await lane.service.prepareSubmission({
      programId: LIVE,
      expectedHead: r0.head,
      files: of(V2),
    });
    if (edit.kind !== "prepared") throw new Error(JSON.stringify(edit));
    const requalified = await lane.service.prepareRequalification({
      programId: LIVE,
      occurrence: await lane.occurrence(NEXT),
    });
    if (requalified.kind !== "prepared") throw new Error(JSON.stringify(requalified));
    let release!: () => void;
    lane.hold.current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const saving = lane.saver.save({ programId: LIVE, expectedHead: r0.head });
    await expect.poll(() => lane.moves.length).toBe(1);
    // The pointer committed and the save holds the program's lock: both writes wait for it.
    const routed = [
      lane.service.savePrepared(edit.prepared),
      lane.service.settleRequalification(requalified.prepared),
    ] as const;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await lane.durable.history(LIVE))?.map((row) => row.revisionId)).toEqual([r0.head]);
    release();
    expect(saved(await saving).head).toBe(r0.head);
    const [updated, settlement] = await Promise.all(routed);
    expect(saved(updated)).toMatchObject({ isHead: true, revision: { baseRevisionId: r0.head } });
    expect(settlement).toMatchObject({ kind: "overtaken" });
    expect((await lane.durable.history(LIVE))?.map((row) => row.revisionId)).toEqual([
      saved(updated).head,
      r0.head,
    ]);
    expect((await lane.service.open(LIVE))?.head.revisionId).toBe(saved(updated).head);
  });

  it("loses a save that crashed before its pointer write; the ID stays ended and unusable", async () => {
    const lane = await saveLane();
    // Another program's save materializes the record directories, so only the pointer write fails.
    saved(
      await lane.service.create({
        programId: "plain" as never,
        files: [{ path: "karst-programs/plain/Main.tsx", source: V1 }],
      }),
    );
    const r0 = await lane.settle(V1);
    const unitsBefore = (await lane.records("units")).length;
    lane.fault.current = { point: "link", directory: "programs" };
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_SAVE_UNSETTLED",
          fault: "system",
          repair: {
            id: "retry-program-save",
            params: { outcome: "not-committed", programId: LIVE },
          },
        },
      ],
    });
    // The unsaved program stays as it was; its orphan revision and its units (written first) are on disk.
    expect([
      lane.service.persistence(LIVE),
      (await lane.service.open(LIVE))?.head.revisionId,
    ]).toEqual(["ephemeral", r0.head]);
    expect(await lane.records("revisions")).toHaveLength(2);
    expect((await lane.records("units")).length).toBeGreaterThan(unitsBefore);
    lane.fault.current = null;

    const restarted = lane.restart();
    expect(await restarted.service.ended(LIVE)).toMatchObject({
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "restart" } },
    });
    expect((await restarted.service.list()).map((program) => program.programId)).toEqual(["plain"]);
    expect(await restarted.service.create({ programId: LIVE, files: of(V1) })).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_PROGRAM_ENDED" }],
    });
    expect(await restarted.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_PROGRAM_ENDED" }],
    });
  });

  it("keeps a program whose save crashed after its pointer write", async () => {
    const lane = await saveLane();
    const r0 = await lane.settle(V1);
    const r1 = await lane.settle(V2, r0.head);
    // The authoring-state move never finishes: the process dies there.
    lane.hold.current = new Promise<void>(() => undefined);
    void lane.saver.save({ programId: LIVE, expectedHead: r1.head });
    await expect.poll(() => lane.moves.length).toBe(1);
    const restarted = lane.restart();
    expect((await restarted.service.history(LIVE))?.map((row) => row.revisionId)).toEqual([
      r1.head,
      r0.head,
    ]);
    expect([await restarted.service.ended(LIVE), restarted.service.persistence(LIVE)]).toEqual([
      null,
      "durable",
    ]);
    expect(await restarted.saver.save({ programId: LIVE, expectedHead: r1.head })).toMatchObject({
      kind: "saved",
      resumed: true,
    });
  });

  it("resolves an uncertain pointer write from the durable store before an end or a retry", async () => {
    const lane = await saveLane();
    saved(
      await lane.service.create({
        programId: "plain" as never,
        files: [{ path: "karst-programs/plain/Main.tsx", source: V1 }],
      }),
    );
    const r0 = await lane.settle(V1);
    lane.fault.current = { point: "sync", directory: "programs" };
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "unsettled",
      diagnostic: {
        code: "KST_PROGRAM_SAVE_UNSETTLED",
        repair: { params: { outcome: "unknown", programId: LIVE } },
      },
    });
    expect(lane.service.persistence(LIVE)).toBe("ephemeral");
    // While the durable store cannot confirm it, a Discard refuses instead of ending a program that may be saved.
    expect(await lane.lifetimes.end(LIVE, "discarded")).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_SAVE_UNSETTLED" },
    });
    expect(lane.lifetimes.has(LIVE)).toBe(true);
    lane.fault.current = null;
    // Resolved as committed: the end finds a durable program, and the save's retry gets its result.
    expect(await lane.lifetimes.end(LIVE, "discarded")).toEqual({
      ok: true,
      programId: LIVE,
      persistence: "durable",
    });
    expect([lane.ended, lane.moves, lane.service.persistence(LIVE)]).toEqual([
      [],
      [LIVE],
      "durable",
    ]);
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "saved",
      head: r0.head,
      resumed: true,
      revision: { revisionId: r0.head },
    });
  });

  it("requalifies a head settled after an uncertain save that committed, then saves it; list shows the live head", async () => {
    const lane = await saveLane();
    saved(
      await lane.service.create({
        programId: "plain" as never,
        files: [{ path: "karst-programs/plain/Main.tsx", source: V1 }],
      }),
    );
    const r0 = await lane.settle(V1);
    lane.fault.current = { point: "sync", directory: "programs" };
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "unsettled",
    });
    lane.fault.current = null;
    // The pointer committed at r0, but the program is still live and advances in memory.
    const r1 = await lane.settle(V2, r0.head);
    expect((await lane.durable.open(LIVE))?.head.revisionId).toBe(r0.head);
    expect(
      (await lane.service.list()).find((program) => program.programId === LIVE)?.head.revisionId,
    ).toBe(r1.head);
    expect((await lane.service.open(LIVE))?.head.revisionId).toBe(r1.head);

    // The advanced head is requalified like any save: an incompatible one refuses and stays live.
    const durable = lane.basis.durable;
    lane.basis.durable = NEXT;
    lane.basis.app = {};
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r1.head })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_SAVE_REFUSED",
          repair: { params: { reason: "incompatible", settledHead: r1.head } },
        },
        { fault: "user" },
      ],
    });
    expect([
      lane.service.persistence(LIVE),
      (await lane.durable.open(LIVE))?.head.revisionId,
    ]).toEqual(["ephemeral", r0.head]);
    // The earlier save's retry names a head the program moved past.
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r0.head })).toMatchObject({
      kind: "refused",
      currentHead: r1.head,
      diagnostics: [
        { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "stale-head" } } },
      ],
    });

    // Compatible again: the save advances the committed pointer and answers saved for the head it named.
    lane.basis.durable = durable;
    lane.basis.app = { ...APP };
    const result = saved(await lane.saver.save({ programId: LIVE, expectedHead: r1.head }));
    expect(result).toMatchObject({
      head: r1.head,
      isHead: true,
      revision: { revisionId: r1.head },
      compatibility: { revisionId: r1.head, selector: ACCEPTED, verdict: "qualified" },
    });
    expect((await lane.durable.history(LIVE))?.map((row) => row.revisionId)).toEqual([
      r1.head,
      r0.head,
    ]);
    expect([lane.service.persistence(LIVE), lane.service.saveUncertain(LIVE), lane.moves]).toEqual([
      "durable",
      false,
      [LIVE],
    ]);
    expect(await lane.saver.save({ programId: LIVE, expectedHead: r1.head })).toEqual(result);
    expect(
      (await lane.service.list()).find((program) => program.programId === LIVE)?.head.revisionId,
    ).toBe(r1.head);
  });

  /** A revision ID no program has. */
  function r(n: number): ProgramRevisionId {
    return `mpr1_b3:${String(n).repeat(32)}` as ProgramRevisionId;
  }
});
