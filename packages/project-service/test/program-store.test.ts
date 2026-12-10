import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { catalogRecordRowV1, type CatalogRecordRowV1, type CatalogRecordV1 } from "@karst/nf-core";
import type { SourceInvocationKeyV1 } from "@karst/authoring/project-history-metadata";

import {
  FsProgramStore,
  PROGRAM_CATALOG_RECORD_DIRECTORY,
  PROGRAM_COMPATIBILITY_DIRECTORY,
  PROGRAM_POINTER_DIRECTORY,
  PROGRAM_NF_RECORD_DIRECTORY,
  PROGRAM_REVISION_DIRECTORY,
  PROGRAM_STORE_FORMAT,
  PROGRAM_UNIT_DIRECTORY,
  ProgramStoreError,
  MemoryProgramBacking,
  MemoryProgramStore,
  programCodecs,
  programCompatibilityId,
  programRevisionId,
  programStoreDirectory,
  ownProgramPointerRecord,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramDiagnostic,
  type ProgramMaterialCodec,
  type ProgramRevisionId,
  type ProgramSaveResult,
  type ProgramStore,
  type ProjectInstanceId,
} from "@karst/project-service/program-store";
import {
  canonicalDigest,
  canonicalJson,
  encodeAtomicEnvelope,
  exactOwnRecord,
  nodeAtomicFileSystem,
  type AtomicFileSystem,
} from "../src/atomic-store.js";
import {
  acquireProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseRoot,
} from "../src/mutation-lease.js";
import {
  interpretedFixture,
  interpretedRecordFixture,
} from "./helpers/program-interpreted-fixture.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

interface TestMaterial {
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

/** Stand-in for the material owner: a closed, bounded record. */
const MATERIAL: ProgramMaterialCodec<TestMaterial> = {
  own(value) {
    const row = exactOwnRecord(value, ["files"], [], "test material");
    if (!Array.isArray(row.files)) throw new TypeError("test material files must be an array");
    return Object.freeze({
      files: Object.freeze(
        row.files.map((entry, index) => {
          const file = exactOwnRecord(entry, ["path", "text"], [], `test material files[${index}]`);
          if (typeof file.path !== "string" || typeof file.text !== "string") {
            throw new TypeError("test material file fields must be strings");
          }
          return Object.freeze({ path: file.path, text: file.text });
        }),
      ),
    });
  },
  maxCanonicalBytes: 64 * 1024,
  moduleTexts: (value) => value.files.map((file) => file.text),
};

const PROJECT = "local-app:alpha" as ProjectInstanceId;
const FOREIGN_PROJECT = "local-app:beta" as ProjectInstanceId;

function selector(revision: string, record: string): AcceptedProjectRevisionSelectorV2 {
  return {
    acceptedRevisionId: `apr2_b3:${revision.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${record.repeat(32)}`,
  } as AcceptedProjectRevisionSelectorV2;
}

const S1 = selector("a", "b");
const S2 = selector("c", "d");

function material(text: string): TestMaterial {
  return { files: [{ path: "src/Widget.tsx", text }] };
}

const QUALIFIED = { verdict: "qualified" as const, diagnostics: [] };
const MISSING_EXPORT: ProgramDiagnostic = {
  code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
  fault: "user",
  message: "the application export Chart is no longer available",
  repair: { id: "repair-program", params: { export: "Chart" } },
};
const SUSPENDED = { verdict: "suspended" as const, diagnostics: [MISSING_EXPORT] };

function revisionOf(
  text: string,
  base: ProgramRevisionId | null,
  programId = "widget",
  invocation: SourceInvocationKeyV1 | null = null,
): ProgramRevisionId {
  return programRevisionId({
    programId,
    scope: "project",
    projectId: PROJECT,
    baseRevisionId: base,
    material: material(text),
    invocation,
  });
}

function createRequest(text = "v1", programId = "widget", at = S1) {
  return {
    programId,
    scope: "project" as const,
    material: material(text),
    selector: at,
    compatibility: QUALIFIED,
    interpreted: interpretedFixture(text),
  };
}

function updateRequest(expectedHead: ProgramRevisionId, text: string, at = S1) {
  return {
    programId: "widget",
    expectedHead,
    material: material(text),
    selector: at,
    compatibility: QUALIFIED,
    interpreted: interpretedFixture(text),
  };
}

type Store = ProgramStore<TestMaterial>;

interface Lane {
  readonly store: Store;
  /** A second store over the same durable substrate: a process restart. */
  recreate(projectId?: ProjectInstanceId): Store;
  /** Raw record bytes at `<directory>/<file>`. */
  read(path: string): Promise<Uint8Array | undefined>;
  write(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  files(directory: string): Promise<readonly string[]>;
}

function memoryLane(admitUserScope = false): Lane {
  const backing = new MemoryProgramBacking();
  const recreate = (projectId = PROJECT) =>
    new MemoryProgramStore({ projectId, material: MATERIAL, backing, admitUserScope });
  return {
    store: recreate(),
    recreate,
    async read(path) {
      return backing.get(path);
    },
    async write(path, bytes) {
      backing.set(path, bytes);
    },
    async remove(path) {
      backing.delete(path);
    },
    async files(directory) {
      return backing.paths(directory).map((path) => basename(path));
    },
  };
}

interface FilesystemLane extends Lane {
  readonly project: ProjectMutationLeaseRoot;
  readonly lease: ProjectMutationLease;
  readonly root: string;
}

async function filesystemLane(admitUserScope = false): Promise<FilesystemLane> {
  const root = await mkdtemp(join(tmpdir(), "karst-program-"));
  cleanup.push(root);
  const project: ProjectMutationLeaseRoot = Object.freeze({
    root,
    karstDirectory: join(root, ".karst"),
  });
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  const storeRoot = programStoreDirectory(project.karstDirectory);
  const recreate = (projectId = PROJECT) =>
    new FsProgramStore(project, lease, { projectId, material: MATERIAL, admitUserScope });
  return {
    project,
    lease,
    root: storeRoot,
    store: recreate(),
    recreate,
    async read(path) {
      try {
        return new Uint8Array(await readFile(join(storeRoot, path)));
      } catch {
        return undefined;
      }
    },
    async write(path, bytes) {
      await mkdir(dirname(join(storeRoot, path)), { recursive: true });
      await writeFile(join(storeRoot, path), bytes);
    },
    async remove(path) {
      await rm(join(storeRoot, path));
    },
    async files(directory) {
      try {
        return (await readdir(join(storeRoot, directory)))
          .filter((name) => name.endsWith(".json"))
          .sort();
      } catch {
        return [];
      }
    },
  };
}

function revisionFile(revisionId: ProgramRevisionId): string {
  return `${PROGRAM_REVISION_DIRECTORY}/${encodeURIComponent(revisionId)}.json`;
}

function unitFile(unitId: string): string {
  return `${PROGRAM_UNIT_DIRECTORY}/${encodeURIComponent(unitId)}.json`;
}

function nfRecordFile(recordId: string): string {
  return `${PROGRAM_NF_RECORD_DIRECTORY}/${encodeURIComponent(recordId)}.json`;
}

/** The single unit of one projection of `interpretedFixture(text)`. */
function unitOf(text: string, projection: "client" | "server" = "client"): string {
  return interpretedFixture(text)[projection].record.units[0]!.unitId;
}

const CODECS = programCodecs(MATERIAL);

/** Write a well-formed revision record that no program pointer ever committed. */
async function writeRevisionRecord(
  lane: Lane,
  text: string,
  base: ProgramRevisionId | null,
  projectId = PROJECT,
): Promise<ProgramRevisionId> {
  const record = CODECS.revision.own({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-revision",
    revisionId: programRevisionId({
      programId: "widget",
      scope: "project",
      projectId,
      baseRevisionId: base,
      material: material(text),
      invocation: null,
    }),
    programId: "widget",
    scope: "project",
    projectId,
    baseRevisionId: base,
    material: material(text),
    admittedAgainst: S1,
    invocation: null,
    interpreted: {
      client: interpretedFixture(text).client.id,
      server: interpretedFixture(text).server.id,
    },
    origin: "author",
  });
  await lane.write(revisionFile(record.revisionId), encodeAtomicEnvelope(record, CODECS.revision));
  return record.revisionId;
}

async function refusal(promise: Promise<unknown>): Promise<ProgramStoreError["diagnostic"]> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ProgramStoreError);
  return (error as ProgramStoreError).diagnostic;
}

/** Rewrite one envelope's payload and re-checksum it, so only the payload owner can refuse it. */
function reenvelope(
  bytes: Uint8Array,
  mutate: (payload: Record<string, unknown>) => void,
): Uint8Array {
  const envelope = JSON.parse(new TextDecoder().decode(bytes)) as {
    format: number;
    kind: string;
    payload: Record<string, unknown>;
  };
  mutate(envelope.payload);
  const checksum = canonicalDigest({
    format: envelope.format,
    kind: envelope.kind,
    payload: envelope.payload,
  });
  return new TextEncoder().encode(`${canonicalJson({ ...envelope, checksum })}\n`);
}

describe.each([
  ["memory", async () => memoryLane()],
  ["filesystem", filesystemLane],
] as const)("%s program store", (_name, makeLane) => {
  it("creates, reopens after restart, and lists a program", async () => {
    const lane = await makeLane();
    const saved = await lane.store.create(createRequest());
    expect(saved).toMatchObject({
      kind: "saved",
      resumed: false,
      isHead: true,
      program: { programId: "widget", projectId: PROJECT, scope: "project", rowRevision: 0 },
      revision: { revisionId: revisionOf("v1", null), baseRevisionId: null, admittedAgainst: S1 },
      compatibility: {
        revisionId: revisionOf("v1", null),
        selector: S1,
        verdict: "qualified",
        diagnostics: [],
      },
    });

    const restarted = lane.recreate();
    const program = await restarted.open("widget");
    expect(program?.head.revisionId).toBe(revisionOf("v1", null));
    expect(program?.head.material).toEqual(material("v1"));
    expect((await restarted.list()).map((entry) => entry.programId)).toEqual(["widget"]);
    expect(await restarted.open("absent")).toBeNull();
    expect(await restarted.history("absent")).toBeNull();
  });

  it("records who wrote each revision: an author's save, or requalification's successor", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    expect(await lane.store.create(createRequest("v1"))).toMatchObject({
      revision: { origin: "author" },
    });
    expect(
      await lane.store.update({ ...updateRequest(r1, "v2"), origin: "requalification" }),
    ).toMatchObject({ kind: "saved", revision: { origin: "requalification" } });
    await expect(
      lane.store.update({ ...updateRequest(revisionOf("v2", r1), "v3"), origin: "other" as never }),
    ).rejects.toMatchObject({
      diagnostic: {
        code: "KST_PROGRAM_STORE_RECORD_INVALID",
        repair: { params: { reason: "malformed-request" } },
      },
    });
    expect((await lane.recreate().history("widget"))!.map((row) => row.origin)).toEqual([
      "requalification",
      "author",
    ]);
  });

  it("records each source-target save in its revision; the chain reads them back without material", async () => {
    // Trace: an author create under key A, an update under key B, a requalification successor, an
    // update with no key, each read back after a restart.
    const key = (n: number) => ({
      invocationId: `ati1_b3:${String(n).repeat(32)}`,
      attachment: `b3:${"a".repeat(32)}`,
      fingerprint: `b3:${String(n).repeat(32)}`,
      ...(n === 2 ? { binding: `b3:${"b".repeat(32)}` } : {}),
    });
    const lane = await makeLane();
    const r1 = revisionOf("v1", null, "widget", key(1));
    const r2 = revisionOf("v2", r1, "widget", key(2));
    const r3 = revisionOf("v3", r2);
    const r4 = revisionOf("v4", r3);
    expect(await lane.store.create({ ...createRequest("v1"), invocation: key(1) })).toMatchObject({
      kind: "saved",
      revision: { revisionId: r1, invocation: key(1) },
    });
    // The key is identity: the same content and base under another key is another revision.
    expect(r1).not.toBe(revisionOf("v1", null));
    await lane.store.update({ ...updateRequest(r1, "v2"), invocation: key(2) });
    expect(
      await lane.store.update({ ...updateRequest(r2, "v3"), origin: "requalification" }),
    ).toMatchObject({ kind: "saved", revision: { origin: "requalification", invocation: null } });
    await lane.store.update(updateRequest(r3, "v4"));
    expect(await lane.recreate().chain("widget")).toEqual([
      { revisionId: r4, origin: "author", invocation: null },
      { revisionId: r3, origin: "requalification", invocation: null },
      { revisionId: r2, origin: "author", invocation: key(2) },
      { revisionId: r1, origin: "author", invocation: key(1) },
    ]);
    expect((await lane.recreate().history("widget"))![2]!.invocation).toEqual(key(2));
    expect(await lane.store.chain("missing")).toBeNull();
    await expect(
      lane.store.update({
        ...updateRequest(r4, "v5"),
        invocation: { invocationId: "" } as never,
      }),
    ).rejects.toMatchObject({ diagnostic: { code: "KST_PROGRAM_STORE_RECORD_INVALID" } });
  });

  it("refuses create of an existing program with its current head", async () => {
    const lane = await makeLane();
    await lane.store.create(createRequest("v1"));
    const refused = await lane.store.create(createRequest("other"));
    expect(refused).toMatchObject({
      kind: "refused",
      reason: "exists",
      currentHead: revisionOf("v1", null),
      diagnostic: {
        code: "KST_PROGRAM_HEAD_CONFLICT",
        fault: "user",
        repair: {
          id: "refresh-program-head",
          params: { reason: "exists", programId: "widget" },
        },
      },
    });
  });

  it("advances the head, refuses a stale or missing head, and walks history", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    const r2 = revisionOf("v2", r1);
    const r3 = revisionOf("v3", r2);
    await lane.store.create(createRequest("v1"));
    expect(await lane.store.update(updateRequest(r1, "v2"))).toMatchObject({
      kind: "saved",
      resumed: false,
      program: { rowRevision: 1, head: { revisionId: r2, baseRevisionId: r1 } },
    });

    const stale = await lane.store.update(updateRequest(r1, "competing"));
    expect(stale).toMatchObject({
      kind: "refused",
      reason: "stale-head",
      currentHead: r2,
      diagnostic: {
        code: "KST_PROGRAM_HEAD_CONFLICT",
        repair: { params: { reason: "stale-head", currentHead: r2 } },
      },
    });
    expect(
      await lane.store.update({ ...updateRequest(r1, "v2"), programId: "absent" }),
    ).toMatchObject({ kind: "refused", reason: "missing", currentHead: null });

    await lane.store.update(updateRequest(r2, "v3"));
    const history = await lane.recreate().history("widget");
    expect(history?.map((revision) => [revision.revisionId, revision.baseRevisionId])).toEqual([
      [r3, r2],
      [r2, r1],
      [r1, null],
    ]);
    expect((await lane.store.open("widget"))?.rowRevision).toBe(2);
  });

  it("settles identical retries from durable state without a duplicate revision", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    const r2 = revisionOf("v2", r1);
    await lane.store.create(createRequest("v1"));
    const retriedCreate = await lane.recreate().create(createRequest("v1"));
    expect(retriedCreate).toMatchObject({
      kind: "saved",
      resumed: true,
      revision: { revisionId: r1 },
    });

    await lane.store.update(updateRequest(r1, "v2"));
    // A lost acknowledgement: the caller still holds its pre-advance expectation.
    const retried = await lane.recreate().update(updateRequest(r1, "v2"));
    expect(retried).toMatchObject({
      kind: "saved",
      resumed: true,
      isHead: true,
      revision: { revisionId: r2 },
      program: { rowRevision: 1 },
    });

    // Superseded later, the same retry still resolves to the committed revision.
    await lane.store.update(updateRequest(r2, "v3"));
    const late = await lane.store.update(updateRequest(r1, "v2"));
    expect(late).toMatchObject({
      kind: "saved",
      resumed: true,
      isHead: false,
      revision: { revisionId: r2 },
      program: { head: { revisionId: revisionOf("v3", r2) } },
    });
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toHaveLength(3);
    expect((await lane.store.open("widget"))?.rowRevision).toBe(2);
  });

  it("keeps compatibility per exact selector without a new revision", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    await lane.store.create(createRequest("v1"));

    // The same content re-admitted against another selector is the same revision.
    const again = await lane.store.create(createRequest("v1", "widget", S2));
    expect(again).toMatchObject({
      kind: "saved",
      resumed: true,
      revision: { revisionId: r1, admittedAgainst: S1 },
    });
    expect(
      await lane.store.compatibilityFor({ programId: "widget", revisionId: r1, selector: S2 }),
    ).toMatchObject({ verdict: "qualified" });

    // Idempotent settlement, record conflicts and overtaken heads: "settles a verdict only on the expected head".
    const other = selector("e", "f");
    expect(
      await lane.store.settleCompatibility({
        programId: "widget",
        expectedHead: r1,
        selector: other,
        ...SUSPENDED,
      }),
    ).toMatchObject({
      kind: "settled",
      resumed: false,
      compatibility: { verdict: "suspended", diagnostics: [MISSING_EXPORT] },
    });

    const restarted = lane.recreate();
    expect(
      await restarted.compatibilityFor({ programId: "widget", revisionId: r1, selector: S1 }),
    ).toMatchObject({ verdict: "qualified" });
    expect(
      await restarted.compatibilityFor({ programId: "widget", revisionId: r1, selector: other }),
    ).toMatchObject({ verdict: "suspended" });
    expect(
      await restarted.compatibilityFor({
        programId: "widget",
        revisionId: r1,
        selector: selector("0", "1"),
      }),
    ).toBeNull();
    expect(await restarted.history("widget")).toHaveLength(1);
  });

  it("keeps suspension separate from the head and clears it only explicitly", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    await lane.store.create(createRequest("v1"));
    const suspend = () =>
      lane.store.settleCompatibility({
        programId: "widget",
        expectedHead: r1,
        selector: S2,
        ...SUSPENDED,
      });
    expect(await suspend()).toMatchObject({
      resumed: false,
      suspension: { revisionId: r1, selector: S2 },
    });
    expect(await suspend()).toMatchObject({ resumed: true });
    expect(await lane.store.open("widget")).toMatchObject({
      rowRevision: 0,
      head: { revisionId: r1 },
    });

    // The head still advances while the suspension stands.
    await lane.store.update(updateRequest(r1, "v2", S2));
    const restarted = lane.recreate();
    expect(await restarted.suspensionFor("widget")).toMatchObject({ revisionId: r1, selector: S2 });
    expect(
      await restarted.clearSuspension({ programId: "widget", revisionId: r1, selector: S1 }),
    ).toMatchObject({ kind: "mismatch", suspension: { selector: S2 } });
    expect(
      await restarted.clearSuspension({ programId: "widget", revisionId: r1, selector: S2 }),
    ).toEqual({ kind: "cleared" });
    expect(await restarted.suspensionFor("widget")).toBeNull();
    expect(
      await restarted.clearSuspension({ programId: "widget", revisionId: r1, selector: S2 }),
    ).toEqual({ kind: "not-suspended" });
  });

  it("settles a verdict only on the expected head, suspending or clearing in one section", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    await lane.store.create(createRequest("v1"));
    const settleAt = (
      at: AcceptedProjectRevisionSelectorV2,
      verdict: typeof QUALIFIED | typeof SUSPENDED,
      head = r1,
    ) =>
      lane.store.settleCompatibility({
        programId: "widget",
        expectedHead: head,
        selector: at,
        ...verdict,
      });

    const suspended = await settleAt(S2, SUSPENDED);
    expect(suspended).toMatchObject({
      kind: "settled",
      resumed: false,
      compatibility: { revisionId: r1, selector: S2, verdict: "suspended" },
      suspension: { revisionId: r1, selector: S2, diagnostics: [MISSING_EXPORT] },
    });
    // Identical settlement is idempotent and writes nothing.
    expect(await settleAt(S2, SUSPENDED)).toMatchObject({ kind: "settled", resumed: true });
    // A different verdict at the same (revision, selector) is a record conflict, never an overwrite.
    expect(await refusal(settleAt(S2, QUALIFIED))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "record-conflict", record: "compatibility" } },
    });

    const S3 = selector("e", "f");
    expect(await settleAt(S3, QUALIFIED)).toMatchObject({
      kind: "settled",
      resumed: false,
      suspension: null,
    });
    expect(await lane.recreate().suspensionFor("widget")).toBeNull();

    // A moved head discards the settlement without writing its record.
    const r2 = revisionOf("v2", r1);
    await lane.store.update(updateRequest(r1, "v2", S3));
    const S4 = selector("1", "2");
    expect(await settleAt(S4, SUSPENDED)).toEqual({ kind: "overtaken", currentHead: r2 });
    expect(
      await lane.store.compatibilityFor({ programId: "widget", revisionId: r1, selector: S4 }),
    ).toBeNull();
    expect(await lane.store.suspensionFor("widget")).toBeNull();
    expect(
      await lane.store.settleCompatibility({
        programId: "absent",
        expectedHead: r1,
        selector: S4,
        ...QUALIFIED,
      }),
    ).toEqual({ kind: "overtaken", currentHead: null });
  });

  it("records each revision's programs before it and reopens them as stored", async () => {
    const lane = await makeLane();
    await lane.store.create(createRequest("v1"));
    await lane.store.update(updateRequest(R1, "v2"));
    const expected = interpretedFixture("v2");
    const restarted = lane.recreate();
    expect((await restarted.open("widget"))?.head.interpreted).toEqual({
      client: expected.client.id,
      server: expected.server.id,
    });
    const loaded = await restarted.interpreted({ programId: "widget", revisionId: R2 });
    for (const projection of ["client", "server"] as const) {
      const program = loaded[projection];
      expect(program.id).toBe(expected[projection].id);
      expect(program.recordBytes).toEqual(expected[projection].recordBytes);
      expect(program.record).toEqual(expected[projection].record);
      const unitId = program.record.units[0]!.unitId;
      expect(program.units.get(unitId)).toEqual(expected[projection].units.get(unitId));
    }
    // Content-addressed: two revisions with two units each, and one record per projection each.
    expect(await lane.files(PROGRAM_UNIT_DIRECTORY)).toHaveLength(4);
    expect(await lane.files(PROGRAM_NF_RECORD_DIRECTORY)).toHaveLength(4);
    // A revision of another program, or none, is not served.
    expect(
      await refusal(restarted.interpreted({ programId: "gadget", revisionId: R2 })),
    ).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "identity-mismatch", record: "revision" } },
    });
    expect(
      await refusal(
        restarted.interpreted({ programId: "widget", revisionId: revisionOf("absent", null) }),
      ),
    ).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "missing-record", record: "revision" } },
    });
  });

  it("refuses a recorded program whose unit or record is missing or tampered, without recreating it", async () => {
    const lane = await makeLane();
    await lane.store.create(createRequest("v1"));
    const reopen = () => lane.recreate().interpreted({ programId: "widget", revisionId: R1 });
    const unit = (await lane.read(unitFile(unitOf("v1", "server"))))!;
    await lane.remove(unitFile(unitOf("v1", "server")));
    expect(await refusal(reopen())).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system",
      repair: { params: { reason: "missing-unit", record: "unit" } },
    });
    // Reading writes nothing back: the unit stays missing.
    expect(await lane.read(unitFile(unitOf("v1", "server")))).toBeUndefined();
    await lane.write(
      unitFile(unitOf("v1", "server")),
      reenvelope(unit, (payload) => {
        payload.text = "{}";
      }),
    );
    expect(await refusal(reopen())).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-record", record: "unit" } },
    });
    await lane.write(unitFile(unitOf("v1", "server")), unit);
    expect((await reopen()).server.id).toBe(interpretedFixture("v1").server.id);
    // A well-formed record under another record's id: a save wrote it without hashing,
    // and a later read verifies it.
    const record = (await lane.read(nfRecordFile(interpretedFixture("v1").client.id)))!;
    await lane.write(
      nfRecordFile(interpretedFixture("v1").client.id),
      reenvelope(record, (payload) => {
        payload.text = new TextDecoder().decode(interpretedFixture("v2").client.recordBytes);
      }),
    );
    expect(await refusal(reopen())).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-record", record: "nf-record" } },
    });
    await lane.remove(nfRecordFile(interpretedFixture("v1").client.id));
    expect(await refusal(reopen())).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "missing-unit", record: "nf-record" } },
    });
  });

  it("refuses user scope and writes nothing", async () => {
    const lane = await makeLane();
    const refused = await lane.store.create({ ...createRequest(), scope: "user" });
    expect(refused).toMatchObject({
      kind: "refused",
      reason: "scope",
      diagnostic: {
        code: "KST_USER_PROGRAM_REQUIRES_AUTH",
        repair: { id: "use-project-program-scope", params: { scope: "user" } },
      },
    });
    expect(await lane.store.list()).toEqual([]);
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toEqual([]);

    // A user-scoped pointer decodes, but store-level admission refuses to advance it.
    const pointer = ownProgramPointerRecord({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program",
      programId: "private",
      projectId: PROJECT,
      scope: "user",
      ownerUserId: "user-ada",
      rowRevision: 0,
      headRevisionId: revisionOf("v1", null, "private"),
    });
    await lane.write(
      `${PROGRAM_POINTER_DIRECTORY}/private.json`,
      encodeAtomicEnvelope(pointer, programCodecs(MATERIAL).pointer),
    );
    expect(
      await lane.store.update({
        ...updateRequest(pointer.headRevisionId, "v2"),
        programId: "private",
      }),
    ).toMatchObject({
      kind: "refused",
      reason: "scope",
      diagnostic: { code: "KST_USER_PROGRAM_REQUIRES_AUTH" },
    });
  });

  it("refuses records bound to another project instance", async () => {
    const lane = await makeLane();
    await lane.store.create(createRequest("v1"));
    const clone = lane.recreate(FOREIGN_PROJECT);
    expect(await refusal(clone.open("widget"))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system",
      repair: { params: { reason: "foreign-project", record: "program" } },
    });
    expect(await refusal(clone.list())).toMatchObject({
      repair: { params: { reason: "foreign-project", record: "program" } },
    });
    expect(await refusal(clone.update(updateRequest(revisionOf("v1", null), "v2")))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "foreign-project" } },
    });
    expect(
      await refusal(
        clone.compatibilityFor({
          programId: "widget",
          revisionId: revisionOf("v1", null),
          selector: S1,
        }),
      ),
    ).toMatchObject({ repair: { params: { reason: "foreign-project", record: "revision" } } });
  });

  it("refuses malformed and tampered records on read", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    await lane.store.create(createRequest("v1"));
    const original = (await lane.read(revisionFile(r1)))!;

    const flipped = original.slice();
    flipped[flipped.length - 5] ^= 1;
    await lane.write(revisionFile(r1), flipped);
    expect(await refusal(lane.recreate().open("widget"))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-record", record: "revision" } },
    });

    // A re-checksummed content change fails the self-verifying revision id.
    await lane.write(
      revisionFile(r1),
      reenvelope(original, (payload) => {
        payload.material = material("tampered");
      }),
    );
    expect(await refusal(lane.recreate().history("widget"))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-record", record: "revision" } },
    });

    // A re-checksummed pointer naming another program's file is an identity mismatch.
    await lane.write(revisionFile(r1), original);
    const pointerPath = `${PROGRAM_POINTER_DIRECTORY}/widget.json`;
    const pointer = (await lane.read(pointerPath))!;
    await lane.write(
      pointerPath,
      reenvelope(pointer, (payload) => {
        payload.programId = "gadget";
      }),
    );
    expect(await refusal(lane.recreate().open("widget"))).toMatchObject({
      repair: { params: { reason: "identity-mismatch", record: "program" } },
    });
    await lane.write(
      pointerPath,
      reenvelope(pointer, (payload) => {
        payload.extra = true;
      }),
    );
    expect(await refusal(lane.recreate().list())).toMatchObject({
      repair: { params: { reason: "malformed-record", record: "program" } },
    });
  });

  it("settles nothing for uncommitted or other-program revisions", async () => {
    const lane = await makeLane();
    const r1 = revisionOf("v1", null);
    const g1 = revisionOf("g1", null, "gadget");
    await lane.store.create(createRequest("v1"));
    await lane.store.create(createRequest("g1", "gadget"));
    // A revision written by an interrupted save that never advanced the pointer.
    const orphan = await writeRevisionRecord(lane, "orphan", r1);
    expect(
      await lane.store.settleCompatibility({
        programId: "widget",
        expectedHead: orphan,
        selector: S2,
        ...SUSPENDED,
      }),
    ).toEqual({ kind: "overtaken", currentHead: r1 });
    expect(
      await lane.store.settleCompatibility({
        programId: "gadget",
        expectedHead: r1,
        selector: S2,
        ...SUSPENDED,
      }),
    ).toEqual({ kind: "overtaken", currentHead: g1 });
    expect(
      await lane.store.compatibilityFor({ programId: "widget", revisionId: orphan, selector: S2 }),
    ).toBeNull();
    expect(await lane.store.suspensionFor("widget")).toBeNull();
    expect(await lane.store.suspensionFor("gadget")).toBeNull();

    // A read naming the wrong program refuses instead of serving another program's verdict.
    expect(
      await refusal(
        lane.store.compatibilityFor({ programId: "gadget", revisionId: r1, selector: S1 }),
      ),
    ).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "identity-mismatch", record: "revision" } },
    });
    const compatibilityPath =
      `${PROGRAM_COMPATIBILITY_DIRECTORY}/` +
      `${encodeURIComponent(programCompatibilityId(r1, S1))}.json`;
    const compatibility = (await lane.read(compatibilityPath))!;
    await lane.write(
      compatibilityPath,
      reenvelope(compatibility, (payload) => {
        payload.programId = "gadget";
      }),
    );
    expect(
      await refusal(
        lane.recreate().compatibilityFor({ programId: "widget", revisionId: r1, selector: S1 }),
      ),
    ).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "identity-mismatch", record: "compatibility" } },
    });
  });

  it("refuses a head revision bound to another project on open, list and history", async () => {
    const lane = await makeLane();
    const foreignHead = await writeRevisionRecord(lane, "v1", null, FOREIGN_PROJECT);
    // The pointer is this project's; only the revision it names is foreign.
    const pointer = ownProgramPointerRecord({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program",
      programId: "widget",
      projectId: PROJECT,
      scope: "project",
      rowRevision: 0,
      headRevisionId: foreignHead,
    });
    await lane.write(
      `${PROGRAM_POINTER_DIRECTORY}/widget.json`,
      encodeAtomicEnvelope(pointer, CODECS.pointer),
    );
    const store = lane.recreate();
    for (const read of [
      () => store.open("widget"),
      () => store.list(),
      () => store.history("widget"),
    ]) {
      expect(await refusal(read())).toMatchObject({
        code: "KST_PROGRAM_STORE_RECORD_INVALID",
        repair: { params: { reason: "foreign-project", record: "revision" } },
      });
    }
  });

  it("refuses malformed requests with a coded diagnostic and writes nothing", async () => {
    const lane = await makeLane();
    const malformed = {
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system",
      repair: { params: { reason: "malformed-request", record: "request" } },
    };
    expect(
      await refusal(lane.store.create({ ...createRequest(), programId: "Not A Slug" })),
    ).toMatchObject(malformed);
    expect(
      await refusal(
        lane.store.create({ ...createRequest(), material: material("x".repeat(70 * 1024)) }),
      ),
    ).toMatchObject(malformed);
    expect(
      await refusal(
        lane.store.create({ ...createRequest(), selector: { acceptedRevisionId: "x" } as never }),
      ),
    ).toMatchObject(malformed);
    expect(await refusal(lane.store.open("../escape"))).toMatchObject(malformed);
    expect(await lane.store.list()).toEqual([]);
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toEqual([]);
  });
});

// ---- filesystem fault injection ----

type FaultPoint =
  | "mkdir"
  | "write"
  | "file-fsync"
  | "rename"
  | "rename-after"
  | "link"
  | "link-after"
  | "directory-fsync";

interface Fault {
  readonly point: FaultPoint;
  /** Record directory basename: programs, revisions or compatibility. */
  readonly directory: string;
  /** Fire on every matching call, not just the first. */
  readonly persistent?: boolean;
}

class FaultInjector {
  armed: Fault | null = null;
  fired = 0;
  /** Ordered `sync:<dir>` and `write:<dir>` events, to prove directory durability precedes records. */
  readonly events: string[] = [];

  hit(point: FaultPoint, directory: string): boolean {
    const armed = this.armed;
    if (armed === null || armed.point !== point || basename(directory) !== armed.directory)
      return false;
    if (armed.persistent !== true) this.armed = null;
    this.fired += 1;
    return true;
  }

  fail(point: FaultPoint, directory: string): void {
    if (this.hit(point, directory)) {
      throw Object.assign(new Error(`injected ${point} fault in ${basename(directory)}`), {
        code: "ENOSPC",
      });
    }
  }
}

function faultyFileSystem(faults: FaultInjector): AtomicFileSystem {
  const node = nodeAtomicFileSystem;
  return {
    async mkdir(path) {
      faults.fail("mkdir", path);
      await node.mkdir(path);
    },
    lstat: (path) => node.lstat(path),
    readFile: (path) => node.readFile(path),
    async open(path, flags) {
      const handle = await node.open(path, flags);
      const directory = flags === "r" ? path : dirname(path);
      return {
        async writeFile(bytes) {
          if (flags === "wx") faults.fail("write", directory);
          faults.events.push(`write:${directory}`);
          await handle.writeFile(bytes);
        },
        async sync() {
          faults.fail(flags === "wx" ? "file-fsync" : "directory-fsync", directory);
          await handle.sync();
          if (flags === "r") faults.events.push(`sync:${directory}`);
        },
        close: () => handle.close(),
      };
    },
    async publishNoReplace(from, to) {
      faults.fail("link", dirname(to));
      const published = await node.publishNoReplace(from, to);
      faults.fail("link-after", dirname(to));
      return published;
    },
    async rename(from, to) {
      faults.fail("rename", dirname(to));
      await node.rename(from, to);
      faults.fail("rename-after", dirname(to));
    },
    unlink: (path) => node.unlink(path),
  };
}

async function faultLane() {
  const lane = await filesystemLane();
  const faults = new FaultInjector();
  const store = new FsProgramStore(lane.project, lane.lease, {
    projectId: PROJECT,
    material: MATERIAL,
    fileSystem: faultyFileSystem(faults),
  });
  return { lane, faults, store };
}

const R1 = revisionOf("v1", null);
const R2 = revisionOf("v2", R1);

/** Faults whose failed write never reached durable state: the preceding head stands. */
const NOT_COMMITTED: readonly Fault[] = [
  { point: "write", directory: "programs" },
  { point: "file-fsync", directory: "programs" },
  { point: "rename", directory: "programs" },
  { point: "write", directory: "revisions" },
  { point: "file-fsync", directory: "revisions" },
  { point: "link", directory: "revisions" },
  { point: "write", directory: "compatibility" },
  { point: "file-fsync", directory: "compatibility" },
  { point: "link", directory: "compatibility" },
];

/** Faults after the bytes landed: the store re-reads and re-syncs before acknowledging. */
const LANDED: readonly Fault[] = [
  { point: "rename-after", directory: "programs" },
  { point: "directory-fsync", directory: "programs" },
  { point: "link-after", directory: "revisions" },
  { point: "directory-fsync", directory: "revisions" },
  { point: "link-after", directory: "compatibility" },
  { point: "directory-fsync", directory: "compatibility" },
];

describe.each([
  ["memory", async () => memoryLane(true)],
  ["filesystem", () => filesystemLane(true)],
] as const)("%s program store with auth enabled", (_name, makeLane) => {
  const owned = (text = "v1") => ({
    ...createRequest(text),
    scope: "user" as const,
    ownerUserId: "user-ada",
  });
  const head = (result: ProgramSaveResult<TestMaterial>) => {
    if (result.kind !== "saved") throw new Error(JSON.stringify(result));
    return result.revision.revisionId;
  };

  it("saves a user program with its owner; an update, a name detach and a restart keep it", async () => {
    const lane = await makeLane();
    expect(lane.store.admitsUserScope).toBe(true);
    const created = await lane.store.create({ ...owned(), name: "report" });
    expect(created).toMatchObject({
      kind: "saved",
      program: { scope: "user", ownerUserId: "user-ada", name: "report" },
      revision: { scope: "user" },
    });
    const updated = await lane.store.update(updateRequest(head(created), "v2"));
    expect(updated).toMatchObject({
      kind: "saved",
      program: { scope: "user", ownerUserId: "user-ada", name: "report" },
    });
    await lane.store.detachName("widget");
    const reopened = await lane.recreate().open("widget");
    expect(reopened).toMatchObject({ scope: "user", ownerUserId: "user-ada" });
    expect(reopened).not.toHaveProperty("name");
    expect(reopened!.head.revisionId).toBe(head(updated));
  });

  it("refuses a user program with no user id, and a project program that names one", async () => {
    const lane = await makeLane();
    const malformed = {
      diagnostic: {
        code: "KST_PROGRAM_STORE_RECORD_INVALID",
        repair: { params: { reason: "malformed-request" } },
      },
    };
    await expect(lane.store.create({ ...createRequest(), scope: "user" })).rejects.toMatchObject(
      malformed,
    );
    await expect(lane.store.create({ ...owned(), ownerUserId: "" })).rejects.toMatchObject(
      malformed,
    );
    await expect(
      lane.store.create({ ...createRequest(), ownerUserId: "user-ada" }),
    ).rejects.toMatchObject(malformed);
    expect(await lane.store.list()).toEqual([]);
  });

  it("keeps a project program ownerless beside a user one, each with its own revision identity", async () => {
    const lane = await makeLane();
    const project = await lane.store.create(createRequest());
    expect(project).toMatchObject({ kind: "saved", program: { scope: "project" } });
    if (project.kind !== "saved") throw new Error("unsaved");
    expect(project.program).not.toHaveProperty("ownerUserId");
    expect(head(project)).toBe(R1);
    const other = await lane.store.create({ ...owned(), programId: "other" });
    expect(head(other)).toBe(
      programRevisionId({
        programId: "other",
        scope: "user",
        projectId: PROJECT,
        baseRevisionId: null,
        material: material("v1"),
        invocation: null,
      }),
    );
  });

  it("adopts an unsaved user chain under its owner, and a user program's pointer must name one", async () => {
    const lane = await makeLane();
    const memory = new MemoryProgramStore({
      projectId: PROJECT,
      material: MATERIAL,
      admitUserScope: true,
    });
    head(await memory.create(owned()));
    const chain = (await memory.history("widget"))!;
    const adopt = {
      programId: "widget",
      chain,
      compatibility: [{ selector: S1, ...QUALIFIED }],
      interpreted: (revision: { readonly revisionId: ProgramRevisionId }) =>
        memory.interpreted({ programId: "widget", revisionId: revision.revisionId }),
      catalogRecords: (digests: readonly string[]) => memory.readCatalogRecords(digests),
    };
    await expect(lane.store.adopt(adopt)).rejects.toMatchObject({
      diagnostic: { code: "KST_PROGRAM_STORE_RECORD_INVALID" },
    });
    expect(await lane.store.adopt({ ...adopt, ownerUserId: "user-ada" })).toMatchObject({
      kind: "saved",
      program: { scope: "user", ownerUserId: "user-ada" },
    });
    expect(await lane.recreate().open("widget")).toMatchObject({ ownerUserId: "user-ada" });
  });
});

describe("the program pointer's owner", () => {
  const row = {
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program",
    programId: "widget",
    projectId: PROJECT,
    rowRevision: 0,
    headRevisionId: R1,
  };

  it("is present exactly when the scope is user", () => {
    expect(
      ownProgramPointerRecord({ ...row, scope: "user", ownerUserId: "user-ada" }),
    ).toMatchObject({ ownerUserId: "user-ada" });
    expect(ownProgramPointerRecord({ ...row, scope: "project" })).not.toHaveProperty("ownerUserId");
    expect(() => ownProgramPointerRecord({ ...row, scope: "user" })).toThrow(/ownerUserId/u);
    expect(() =>
      ownProgramPointerRecord({ ...row, scope: "project", ownerUserId: "user-ada" }),
    ).toThrow(/no owner/u);
  });
});

describe("one revision ID domain", () => {
  it("settles the same revision chain in a memory store bound to the filesystem store's project", async () => {
    const durable = await filesystemLane();
    const memory = new MemoryProgramStore({
      projectId: durable.store.projectId,
      material: MATERIAL,
    });
    for (const store of [durable.store, memory]) {
      const created = await store.create(createRequest());
      if (created.kind !== "saved") throw new Error(JSON.stringify(created));
      const updated = await store.update(updateRequest(created.revision.revisionId, "v2"));
      expect(updated).toMatchObject({
        kind: "saved",
        revision: { revisionId: revisionOf("v2", revisionOf("v1", null)) },
      });
    }
    // Saving an unsaved program can therefore write its chain with the IDs it already has.
    expect(await memory.history("widget")).toEqual(await durable.store.history("widget"));
    const foreign = await new MemoryProgramStore({
      projectId: FOREIGN_PROJECT,
      material: MATERIAL,
    }).create(createRequest());
    expect(foreign).toMatchObject({ kind: "saved" });
    expect(foreign.kind === "saved" && foreign.revision.revisionId).not.toBe(
      revisionOf("v1", null),
    );
  });
});

describe("filesystem program store under write faults", () => {
  it.each(NOT_COMMITTED)(
    "keeps the preceding head after a $point fault in $directory",
    async (fault) => {
      const { lane, faults, store } = await faultLane();
      await store.create(createRequest("v1"));
      faults.armed = fault;
      expect(await refusal(store.update(updateRequest(R1, "v2")))).toMatchObject({
        code: "KST_PROGRAM_SAVE_UNSETTLED",
        repair: {
          id: "retry-program-save",
          params: { outcome: "not-committed", programId: "widget" },
        },
      });
      expect(faults.fired).toBe(1);

      const restarted = lane.recreate();
      expect(await restarted.open("widget")).toMatchObject({
        rowRevision: 0,
        head: { revisionId: R1 },
      });
      expect((await restarted.history("widget"))?.map((revision) => revision.revisionId)).toEqual([
        R1,
      ]);

      expect(await restarted.update(updateRequest(R1, "v2"))).toMatchObject({
        kind: "saved",
        resumed: false,
      });
      expect(
        (await lane.recreate().history("widget"))?.map((revision) => revision.revisionId),
      ).toEqual([R2, R1]);
      expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toHaveLength(2);
    },
  );

  it.each(LANDED)(
    "settles a write that landed despite a $point fault in $directory",
    async (fault) => {
      const { lane, faults, store } = await faultLane();
      await store.create(createRequest("v1"));
      faults.armed = fault;
      expect(await store.update(updateRequest(R1, "v2"))).toMatchObject({
        kind: "saved",
        resumed: false,
        program: { rowRevision: 1, head: { revisionId: R2 } },
      });
      expect(faults.fired).toBe(1);

      const restarted = lane.recreate();
      expect(await restarted.update(updateRequest(R1, "v2"))).toMatchObject({
        kind: "saved",
        resumed: true,
      });
      expect((await restarted.history("widget"))?.map((revision) => revision.revisionId)).toEqual([
        R2,
        R1,
      ]);
      expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toHaveLength(2);
      expect(await lane.files(PROGRAM_COMPATIBILITY_DIRECTORY)).toHaveLength(2);
    },
  );

  it("reports an unconfirmable head write as unknown and resolves it exactly once on reopen", async () => {
    const { lane, faults, store } = await faultLane();
    await store.create(createRequest("v1"));
    faults.armed = { point: "directory-fsync", directory: "programs", persistent: true };
    expect(await refusal(store.update(updateRequest(R1, "v2")))).toMatchObject({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      repair: { params: { outcome: "unknown" } },
    });
    // The resume path re-syncs before acknowledging, so it stays unsettled while the fault lasts.
    expect(await refusal(store.update(updateRequest(R1, "v2")))).toMatchObject({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      repair: { params: { outcome: "unknown" } },
    });
    faults.armed = null;

    const restarted = lane.recreate();
    expect(await restarted.update(updateRequest(R1, "v2"))).toMatchObject({
      kind: "saved",
      resumed: true,
      revision: { revisionId: R2 },
    });
    expect((await restarted.history("widget"))?.map((revision) => revision.revisionId)).toEqual([
      R2,
      R1,
    ]);
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toHaveLength(2);
  });

  it.each([
    { point: "write", directory: "programs", saved: false },
    { point: "link", directory: "programs", saved: false },
    { point: "link-after", directory: "programs", saved: true },
  ] as const)(
    "settles a create under a $point fault in $directory",
    async ({ saved, ...fault }) => {
      const { lane, faults, store } = await faultLane();
      // Materialize the record directories first so only the armed write can fail.
      await store.create(createRequest("v1", "other"));
      faults.armed = fault;
      const outcome = store.create(createRequest("v1"));
      if (saved) {
        expect(await outcome).toMatchObject({
          kind: "saved",
          resumed: false,
          program: { rowRevision: 0 },
        });
      } else {
        expect(await refusal(outcome)).toMatchObject({
          code: "KST_PROGRAM_SAVE_UNSETTLED",
          repair: { params: { outcome: "not-committed" } },
        });
        expect(await lane.recreate().open("widget")).toBeNull();
      }
      expect(await lane.recreate().create(createRequest("v1"))).toMatchObject({
        kind: "saved",
        resumed: saved,
      });
      expect(
        (await lane.recreate().history("widget"))?.map((revision) => revision.revisionId),
      ).toEqual([R1]);
    },
  );

  // A `write` fault in programs is the NOT_COMMITTED row above; every injected fault is ENOSPC.
  it.each([{ point: "mkdir", directory: "revisions" }] as const)(
    "codes an ENOSPC $point failure in $directory and keeps the prior head",
    async (fault) => {
      const { lane, faults, store } = await faultLane();
      await store.create(createRequest("v1"));
      faults.armed = fault;
      expect(await refusal(store.update(updateRequest(R1, "v2")))).toMatchObject({
        code: "KST_PROGRAM_SAVE_UNSETTLED",
        repair: { params: { outcome: "not-committed", programId: "widget" } },
      });
      expect(faults.fired).toBe(1);
      expect(await lane.recreate().open("widget")).toMatchObject({
        rowRevision: 0,
        head: { revisionId: R1 },
      });
    },
  );

  it.each([
    { point: "write", settled: false },
    { point: "file-fsync", settled: false },
    { point: "rename", settled: false },
    { point: "rename-after", settled: true },
    { point: "directory-fsync", settled: true },
  ] as const)(
    "keeps or settles the suspension under a $point fault",
    async ({ point, settled }) => {
      const { lane, faults, store } = await faultLane();
      await store.create(createRequest("v1"));
      const suspension = { programId: "widget", revisionId: R1, selector: S2 };
      await store.settleCompatibility({
        programId: "widget",
        expectedHead: R1,
        selector: S2,
        ...SUSPENDED,
      });
      faults.armed = { point, directory: "suspensions" };
      if (settled) {
        expect(await store.clearSuspension(suspension)).toEqual({ kind: "cleared" });
        expect(await lane.recreate().suspensionFor("widget")).toBeNull();
      } else {
        expect(await refusal(store.clearSuspension(suspension))).toMatchObject({
          code: "KST_PROGRAM_SAVE_UNSETTLED",
          repair: { params: { outcome: "not-committed" } },
        });
        expect(await lane.recreate().suspensionFor("widget")).toMatchObject({
          revisionId: R1,
          selector: S2,
        });
        expect(await lane.recreate().clearSuspension(suspension)).toEqual({ kind: "cleared" });
      }
      expect(faults.fired).toBe(1);
      expect(await lane.recreate().open("widget")).toMatchObject({
        rowRevision: 0,
        head: { revisionId: R1 },
      });
    },
  );

  it.each([
    { point: "write", directory: "compatibility", landed: false },
    { point: "link", directory: "compatibility", landed: false },
    { point: "directory-fsync", directory: "compatibility", landed: true },
    { point: "rename", directory: "suspensions", landed: false },
  ] as const)(
    "keeps or settles a compatibility settlement under a $point fault in $directory",
    async ({ landed, ...fault }) => {
      const { lane, faults, store } = await faultLane();
      await store.create(createRequest("v1"));
      // An earlier occurrence the head was suspended against.
      const S1b = selector("7", "8");
      await store.settleCompatibility({
        programId: "widget",
        expectedHead: R1,
        selector: S1b,
        ...SUSPENDED,
      });
      const request = { programId: "widget", expectedHead: R1, selector: S2, ...QUALIFIED };
      faults.armed = fault;
      if (landed) {
        expect(await store.settleCompatibility(request)).toMatchObject({
          kind: "settled",
          suspension: null,
        });
      } else {
        expect(await refusal(store.settleCompatibility(request))).toMatchObject({
          code: "KST_PROGRAM_SAVE_UNSETTLED",
          repair: { params: { outcome: "not-committed", programId: "widget" } },
        });
        // The preceding durable suspension stands until a retry settles from durable state.
        expect(await lane.recreate().suspensionFor("widget")).toMatchObject({
          revisionId: R1,
          selector: S1b,
        });
        expect(await lane.recreate().settleCompatibility(request)).toMatchObject({
          kind: "settled",
          suspension: null,
        });
      }
      expect(faults.fired).toBe(1);
      const restarted = lane.recreate();
      expect(
        await restarted.compatibilityFor({ programId: "widget", revisionId: R1, selector: S2 }),
      ).toMatchObject({ verdict: "qualified" });
      expect(await restarted.suspensionFor("widget")).toBeNull();
      expect(await restarted.open("widget")).toMatchObject({
        rowRevision: 0,
        head: { revisionId: R1 },
      });
      expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toHaveLength(1);
    },
  );

  it("keeps no suspension after a failed first suspension write", async () => {
    const { lane, faults, store } = await faultLane();
    await store.create(createRequest("v1"));
    faults.armed = { point: "link", directory: "suspensions" };
    expect(
      await refusal(
        store.settleCompatibility({
          programId: "widget",
          expectedHead: R1,
          selector: S2,
          ...SUSPENDED,
        }),
      ),
    ).toMatchObject({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      repair: { params: { outcome: "not-committed" } },
    });
    expect(await lane.recreate().suspensionFor("widget")).toBeNull();
  });

  it("makes each new record directory durable before its first record", async () => {
    const { lane, faults, store } = await faultLane();
    await store.create(createRequest("v1"));
    await store.settleCompatibility({
      programId: "widget",
      expectedHead: R1,
      selector: S2,
      ...SUSPENDED,
    });
    const state = join(lane.project.karstDirectory, "state");
    for (const name of [
      "units",
      "records",
      "revisions",
      "compatibility",
      "programs",
      "suspensions",
    ]) {
      const directory = join(lane.root, name);
      const firstWrite = faults.events.indexOf(`write:${directory}`);
      expect(firstWrite).toBeGreaterThanOrEqual(0);
      // Only syncs after the previous record write count for this directory.
      let windowStart = 0;
      for (let index = firstWrite - 1; index >= 0; index -= 1) {
        if (faults.events[index]!.startsWith("write:")) {
          windowStart = index + 1;
          break;
        }
      }
      const window = faults.events.slice(windowStart, firstWrite);
      for (const synced of [directory, lane.root, state]) {
        expect(window, `${synced} synced before the first record in ${name}`).toContain(
          `sync:${synced}`,
        );
      }
    }
  });

  it("saves touch no source or app data outside the store", async () => {
    const lane = await filesystemLane();
    const projectRoot = lane.project.root;
    await mkdir(join(projectRoot, "src"), { recursive: true });
    await writeFile(join(projectRoot, "src", "App.tsx"), "export const App = () => null;\n");
    await mkdir(join(lane.project.karstDirectory, "state", "source"), { recursive: true });
    await writeFile(join(lane.project.karstDirectory, "state", "source", "head.json"), "{}\n");
    await mkdir(join(lane.project.karstDirectory, "data"), { recursive: true });
    await writeFile(join(lane.project.karstDirectory, "data", "app.db"), new Uint8Array([1, 2, 3]));
    const program = relative(projectRoot, lane.root);
    const snapshot = async () => {
      const files: Record<string, string> = {};
      for (const entry of await readdir(projectRoot, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = relative(projectRoot, join(entry.parentPath, entry.name));
        if (path.startsWith(program)) continue;
        files[path] = (await readFile(join(projectRoot, path))).toString("base64");
      }
      return files;
    };
    const before = await snapshot();
    expect(Object.keys(before).sort()).toEqual([
      ".karst/data/app.db",
      ".karst/state/source/head.json",
      "src/App.tsx",
    ]);
    await lane.store.create(createRequest("v1"));
    await lane.store.update(updateRequest(R1, "v2"));
    await lane.store.settleCompatibility({
      programId: "widget",
      expectedHead: R2,
      selector: S2,
      ...SUSPENDED,
    });
    expect(await snapshot()).toEqual(before);
  });

  it("refuses a store root that is not a real directory", async () => {
    const lane = await filesystemLane();
    const elsewhere = await mkdtemp(join(tmpdir(), "karst-program-elsewhere-"));
    cleanup.push(elsewhere);
    await symlink(elsewhere, lane.root);
    expect(await refusal(lane.store.open("widget"))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "state-directory", record: "store" } },
    });
    expect(await refusal(lane.store.create(createRequest()))).toMatchObject({
      repair: { params: { reason: "state-directory" } },
    });
  });
});

/** A store whose unit or NF record writes report success but never land (a lost write). */
function losingStores(drop: "unit" | "nf-record") {
  class LosingMemory extends MemoryProgramStore<TestMaterial> {
    protected override async createUnit(
      record: Parameters<MemoryProgramStore<TestMaterial>["createUnit"]>[0],
    ) {
      return drop === "unit" ? ("created" as const) : super.createUnit(record);
    }
    protected override async createNfRecord(
      record: Parameters<MemoryProgramStore<TestMaterial>["createNfRecord"]>[0],
    ) {
      return drop === "nf-record" ? ("created" as const) : super.createNfRecord(record);
    }
  }
  class LosingFs extends FsProgramStore<TestMaterial> {
    protected override async createUnit(
      record: Parameters<FsProgramStore<TestMaterial>["createUnit"]>[0],
    ) {
      return drop === "unit" ? ("created" as const) : super.createUnit(record);
    }
    protected override async createNfRecord(
      record: Parameters<FsProgramStore<TestMaterial>["createNfRecord"]>[0],
    ) {
      return drop === "nf-record" ? ("created" as const) : super.createNfRecord(record);
    }
  }
  return { LosingMemory, LosingFs };
}

describe("the head pointer write checks the unit closure", () => {
  it.each([
    ["memory", "unit"],
    ["memory", "nf-record"],
    ["filesystem", "unit"],
    ["filesystem", "nf-record"],
  ] as const)(
    "refuses a %s save whose %s did not land and keeps the predecessor head",
    async (kind, drop) => {
      const lane = kind === "memory" ? memoryLane() : await filesystemLane();
      await lane.store.create(createRequest("v1"));
      const { LosingMemory, LosingFs } = losingStores(drop);
      const losing =
        kind === "memory"
          ? new LosingMemory({
              projectId: PROJECT,
              material: MATERIAL,
              backing: (lane.store as MemoryProgramStore<TestMaterial>).backing,
            })
          : new LosingFs((lane as FilesystemLane).project, (lane as FilesystemLane).lease, {
              projectId: PROJECT,
              material: MATERIAL,
            });
      expect(await refusal(losing.update(updateRequest(R1, "v2")))).toMatchObject({
        code: "KST_PROGRAM_STORE_RECORD_INVALID",
        fault: "system",
        repair: { params: { reason: "missing-unit", record: drop } },
      });
      const restarted = lane.recreate();
      expect(await restarted.open("widget")).toMatchObject({
        rowRevision: 0,
        head: { revisionId: R1 },
      });
      expect((await restarted.history("widget"))?.map((revision) => revision.revisionId)).toEqual([
        R1,
      ]);
      // The retry through a store whose writes land commits the same revision.
      expect(await restarted.update(updateRequest(R1, "v2"))).toMatchObject({
        kind: "saved",
        resumed: false,
        revision: { revisionId: R2 },
      });
      expect(
        (await lane.recreate().interpreted({ programId: "widget", revisionId: R2 })).client.id,
      ).toBe(interpretedFixture("v2").client.id);
    },
  );

  it("refuses a request whose NF record names a unit it does not carry, writing no revision", async () => {
    const lane = memoryLane();
    const full = interpretedFixture("v1");
    const partial = { ...full, server: { ...full.server, units: new Map() } };
    expect(
      await refusal(lane.store.create({ ...createRequest("v1"), interpreted: partial })),
    ).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-request", record: "request" } },
    });
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toEqual([]);
    expect(await lane.store.open("widget")).toBeNull();
  });

  it("keeps the predecessor current after an interrupted save: units landed, the pointer did not", async () => {
    const { lane, faults, store } = await faultLane();
    await store.create(createRequest("v1"));
    faults.armed = { point: "write", directory: "programs" };
    expect(await refusal(store.update(updateRequest(R1, "v2")))).toMatchObject({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      repair: { params: { outcome: "not-committed" } },
    });
    // The successor's units and records are durable, unreferenced.
    expect((await lane.files(PROGRAM_UNIT_DIRECTORY)).map(decodeURIComponent)).toContain(
      `${unitOf("v2")}.json`,
    );
    const restarted = lane.recreate();
    expect(await restarted.open("widget")).toMatchObject({
      rowRevision: 0,
      head: { revisionId: R1 },
    });
    expect((await restarted.history("widget"))?.map((revision) => revision.revisionId)).toEqual([
      R1,
    ]);
    expect((await restarted.list()).map((program) => program.head.revisionId)).toEqual([R1]);
    expect((await restarted.interpreted({ programId: "widget", revisionId: R1 })).client.id).toBe(
      interpretedFixture("v1").client.id,
    );
  });
});

describe("adopting an ephemeral program's chain", () => {
  /** An unsaved chain R1 -> R2 in a memory store bound to the durable store's project. */
  async function unsaved(durable: Store) {
    const memory = new MemoryProgramStore({
      projectId: durable.projectId,
      material: MATERIAL,
    });
    const created = await memory.create(createRequest("v1"));
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    expect(await memory.update(updateRequest(R1, "v2", S2))).toMatchObject({ kind: "saved" });
    const interpreted = (revision: { readonly revisionId: ProgramRevisionId }) =>
      memory.interpreted({ programId: "widget", revisionId: revision.revisionId });
    const catalogRecords = (digests: readonly string[]) => memory.readCatalogRecords(digests);
    return { memory, chain: (await memory.history("widget"))!, interpreted, catalogRecords };
  }
  const verdicts = [{ selector: S2, ...QUALIFIED }];

  it("writes revisions oldest first, then compatibility, then the pointer, keeping every ID", async () => {
    const { lane, faults, store } = await faultLane();
    const { memory, chain, interpreted, catalogRecords } = await unsaved(store);
    expect(chain.map((row) => row.revisionId)).toEqual([R2, R1]);
    expect(
      await store.adopt({
        programId: "widget",
        chain,
        compatibility: verdicts,
        interpreted,
        catalogRecords,
      }),
    ).toMatchObject({
      kind: "saved",
      resumed: false,
      isHead: true,
      revision: { revisionId: R2 },
      program: { rowRevision: 0, head: { revisionId: R2 } },
      compatibility: { revisionId: R2, selector: S2, verdict: "qualified" },
    });
    // Byte-identical records: the saved history is the unsaved one, with each revision's admission selector.
    expect(await lane.recreate().history("widget")).toEqual(await memory.history("widget"));
    const writes = faults.events
      .filter((event) => event.startsWith("write:"))
      .map((event) => basename(event));
    // Each revision after its units and NF records.
    const closure = ["units", "records", "units", "records"];
    expect(writes).toEqual([
      ...closure,
      "revisions",
      ...closure,
      "revisions",
      "compatibility",
      "programs",
    ]);
    // An identical retry resumes; a pointer naming an ancestor advances; any other refuses `exists`.
    expect(
      await lane.recreate().adopt({
        programId: "widget",
        chain,
        compatibility: verdicts,
        interpreted,
        catalogRecords,
      }),
    ).toMatchObject({ kind: "saved", resumed: true, revision: { revisionId: R2 } });
    const other = await unsaved(store);
    expect(
      await store.adopt({
        programId: "widget",
        chain: other.chain.slice(1),
        compatibility: verdicts,
        interpreted: other.interpreted,
        catalogRecords: other.catalogRecords,
      }),
    ).toMatchObject({ kind: "refused", reason: "exists", currentHead: R2 });
  });

  it("advances a pointer an earlier save left at an ancestor of the chain's head", async () => {
    const { lane, store } = await faultLane();
    const { chain, interpreted, catalogRecords } = await unsaved(store);
    expect(
      await store.adopt({
        programId: "widget",
        chain: chain.slice(1),
        compatibility: [{ selector: S1, ...QUALIFIED }],
        interpreted,
        catalogRecords,
      }),
    ).toMatchObject({ kind: "saved", program: { rowRevision: 0, head: { revisionId: R1 } } });
    expect(
      await store.adopt({
        programId: "widget",
        chain,
        compatibility: verdicts,
        interpreted,
        catalogRecords,
      }),
    ).toMatchObject({
      kind: "saved",
      resumed: false,
      program: { rowRevision: 1, head: { revisionId: R2 } },
    });
    expect((await lane.recreate().history("widget"))?.map((row) => row.revisionId)).toEqual([
      R2,
      R1,
    ]);
  });

  it("leaves only unreferenced revisions when the pointer write fails, and a retry commits them", async () => {
    const { lane, faults, store } = await faultLane();
    // Materialize the record directories so only the armed pointer write can fail.
    await store.create(createRequest("v1", "other"));
    const { chain, interpreted, catalogRecords } = await unsaved(store);
    faults.armed = { point: "link", directory: "programs" };
    expect(
      await refusal(
        store.adopt({
          programId: "widget",
          chain,
          compatibility: verdicts,
          interpreted,
          catalogRecords,
        }),
      ),
    ).toMatchObject({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      repair: { params: { outcome: "not-committed", programId: "widget" } },
    });
    const restarted = lane.recreate();
    expect(await restarted.open("widget")).toBeNull();
    expect((await restarted.list()).map((program) => program.programId)).toEqual(["other"]);
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toHaveLength(3);
    expect(
      await restarted.adopt({
        programId: "widget",
        chain,
        compatibility: verdicts,
        interpreted,
        catalogRecords,
      }),
    ).toMatchObject({ kind: "saved", resumed: false });
  });

  it("refuses a chain that is not one program's history before writing anything", async () => {
    const { lane, store } = await faultLane();
    const { chain, interpreted, catalogRecords } = await unsaved(store);
    for (const broken of [[chain[1]!, chain[0]!], [chain[0]!], []]) {
      expect(
        await refusal(
          store.adopt({
            programId: "widget",
            chain: broken,
            compatibility: verdicts,
            interpreted,
            catalogRecords,
          }),
        ),
      ).toMatchObject({
        code: "KST_PROGRAM_STORE_RECORD_INVALID",
        repair: { params: { reason: "malformed-request" } },
      });
    }
    expect(
      await refusal(
        store.adopt({
          programId: "elsewhere",
          chain,
          compatibility: verdicts,
          interpreted,
          catalogRecords,
        }),
      ),
    ).toMatchObject({ code: "KST_PROGRAM_STORE_RECORD_INVALID" });
    expect(await lane.files(PROGRAM_REVISION_DIRECTORY)).toEqual([]);
  });
});

/** A memory store that counts revision record reads and unit probes and writes. */
class CountingMemoryStore extends MemoryProgramStore<TestMaterial> {
  readonly counts = { revisionReads: 0, unitProbes: 0, unitWrites: 0 };
  protected override async readRevision(revisionId: ProgramRevisionId) {
    this.counts.revisionReads += 1;
    return super.readRevision(revisionId);
  }
  protected override async hasUnit(
    unitId: Parameters<MemoryProgramStore<TestMaterial>["hasUnit"]>[0],
  ) {
    this.counts.unitProbes += 1;
    return super.hasUnit(unitId);
  }
  protected override async createUnit(
    record: Parameters<MemoryProgramStore<TestMaterial>["createUnit"]>[0],
  ) {
    this.counts.unitWrites += 1;
    return super.createUnit(record);
  }
}

describe("per-save work proportional to the change", () => {
  /** A program whose client has `size` unchanged modules and one module carrying `text`. */
  function sized(text: string, size: number) {
    const modules: Record<string, string> = {
      "karst-programs/widget/Main.tsx": `client:${text}`,
    };
    for (let index = 0; index < size; index += 1)
      modules[`karst-programs/widget/Part${index}.tsx`] = `part:${index}`;
    return Object.freeze({
      client: interpretedRecordFixture("client", modules),
      server: interpretedRecordFixture("server", {
        "karst-programs/widget/Main.tsx": `server:${text}`,
      }),
    });
  }

  it.each([1, 12])(
    "writes only changed units and probes each stored unit once (%i unchanged)",
    async (size) => {
      const store = new CountingMemoryStore({ projectId: PROJECT, material: MATERIAL });
      await store.create({ ...createRequest("v1"), interpreted: sized("v1", size) });
      store.counts.unitProbes = 0;
      store.counts.unitWrites = 0;
      expect(
        await store.update({ ...updateRequest(R1, "v2"), interpreted: sized("v2", size) }),
      ).toMatchObject({ kind: "saved", resumed: false });
      // The changed client and server units are written and probed again by the closure check; an
      // unchanged unit is probed once and never encoded.
      expect(store.counts.unitWrites).toBe(2);
      expect(store.counts.unitProbes).toBe(size + 4);
      expect(
        (await store.interpreted({ programId: "widget", revisionId: R2 })).client.record.units,
      ).toHaveLength(size + 1);
    },
  );

  it.each([2, 8])(
    "reads at most one revision record to find a committed revision in a chain of %i",
    async (length) => {
      const store = new CountingMemoryStore({ projectId: PROJECT, material: MATERIAL });
      await store.create(createRequest("v0"));
      let head = revisionOf("v0", null);
      const oldest = head;
      for (let index = 1; index < length; index += 1) {
        await store.update(updateRequest(head, `v${index}`));
        head = revisionOf(`v${index}`, head);
      }
      store.counts.revisionReads = 0;
      // The head this store wrote is held: opening the program and finding the head read no record.
      expect((await store.open("widget"))?.head.revisionId).toBe(head);
      expect((await store.revision({ programId: "widget", revisionId: head }))?.revisionId).toBe(
        head,
      );
      expect(store.counts.revisionReads).toBe(0);
      // The chain walk reads links, not records: only the oldest record itself may be read.
      expect((await store.revision({ programId: "widget", revisionId: oldest }))?.revisionId).toBe(
        oldest,
      );
      expect(store.counts.revisionReads).toBeLessThanOrEqual(1);
      expect(await store.revision({ programId: "absent", revisionId: head })).toBeNull();
      expect(
        await store.revision({ programId: "widget", revisionId: revisionOf("never", null) }),
      ).toBeNull();
    },
  );

  it("finds a revision only when the committed chain reaches it, also after a restart", async () => {
    const lane = memoryLane();
    await lane.store.create(createRequest("v1"));
    const orphan = await writeRevisionRecord(lane, "orphan", R1);
    expect(await lane.store.revision({ programId: "widget", revisionId: orphan })).toBeNull();
    expect(
      (await lane.recreate().revision({ programId: "widget", revisionId: R1 }))?.revisionId,
    ).toBe(R1);
  });

  it("re-owning an owned revision record returns it without validating it again", () => {
    const record = CODECS.revision.own({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program-revision",
      revisionId: R1,
      programId: "widget",
      scope: "project",
      projectId: PROJECT,
      baseRevisionId: null,
      material: material("v1"),
      admittedAgainst: S1,
      interpreted: {
        client: interpretedFixture("v1").client.id,
        server: interpretedFixture("v1").server.id,
      },
      origin: "author",
      invocation: null,
    });
    expect(Object.isFrozen(record.material)).toBe(true);
    expect(CODECS.revision.own(record)).toBe(record);
    // A structurally equal copy is a new value and is validated.
    expect(() => CODECS.revision.own({ ...record, revisionId: R2 })).toThrow(TypeError);
  });
});

/** A catalog record row: canonical JSON text and its digest. */
function recordRow(key: string): CatalogRecordRowV1 {
  return catalogRecordRowV1({
    id: `i:${key}`,
    item: "library:Widget",
    version: `v:${"a".repeat(32)}`,
    seal: `b3:${"b".repeat(32)}`,
    fills: {},
  } as CatalogRecordV1);
}

/** Module text whose root marker names `row`. */
function marked(row: CatalogRecordRowV1): string {
  return `/** @template-instance ${JSON.parse(row.text).id} ${row.digest} */\nexport function W() {}`;
}

function catalogRecordFile(digest: string): string {
  return `${PROGRAM_CATALOG_RECORD_DIRECTORY}/${encodeURIComponent(digest)}.json`;
}

/** A memory store that counts catalog record reads, probes and writes. */
class CountingCatalogStore extends MemoryProgramStore<TestMaterial> {
  readonly counts = { reads: 0, probes: 0, writes: 0 };
  protected override async readCatalogRecord(digest: string) {
    this.counts.reads += 1;
    return super.readCatalogRecord(digest);
  }
  protected override async hasCatalogRecord(digest: string) {
    this.counts.probes += 1;
    return super.hasCatalogRecord(digest);
  }
  protected override async createCatalogRecord(
    record: Parameters<MemoryProgramStore<TestMaterial>["createCatalogRecord"]>[0],
  ) {
    this.counts.writes += 1;
    return super.createCatalogRecord(record);
  }
}

describe.each([
  ["memory", async () => memoryLane()],
  ["filesystem", filesystemLane],
] as const)("%s program store catalog records", (_name, makeLane) => {
  it("writes a record that reads back after a restart; an unstored digest is absent", async () => {
    const lane = await makeLane();
    const row = recordRow("k1");
    const absent = recordRow("k2").digest;
    await lane.store.writeCatalogRecords([row, row]);
    expect(await lane.files(PROGRAM_CATALOG_RECORD_DIRECTORY)).toEqual([
      `${encodeURIComponent(row.digest)}.json`,
    ]);
    const read = await lane.recreate().readCatalogRecords([row.digest, absent]);
    expect([...read.keys()]).toEqual([row.digest]);
    expect(read.get(row.digest)).toEqual(JSON.parse(row.text));
    expect(Object.isFrozen(read.get(row.digest))).toBe(true);
  });

  it("refuses a row whose text does not hash to its digest, writing nothing", async () => {
    const lane = await makeLane();
    const good = recordRow("k1");
    const mismatched = { digest: recordRow("k2").digest, text: good.text };
    expect(await refusal(lane.store.writeCatalogRecords([good, mismatched]))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-request", record: "request" } },
    });
    expect(await lane.files(PROGRAM_CATALOG_RECORD_DIRECTORY)).toEqual([]);
  });

  it("refuses a stored record whose text does not hash to its digest", async () => {
    const lane = await makeLane();
    const row = recordRow("k1");
    await lane.store.writeCatalogRecords([row]);
    const path = catalogRecordFile(row.digest);
    await lane.write(
      path,
      reenvelope((await lane.read(path))!, (payload) => {
        payload.text = recordRow("k2").text;
      }),
    );
    expect(await refusal(lane.recreate().readCatalogRecords([row.digest]))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system",
      repair: { params: { reason: "malformed-record", record: "catalog-record" } },
    });
  });

  it("refuses a pointer naming an unstored record and keeps the head; the stored record commits", async () => {
    const lane = await makeLane();
    const row = recordRow("k1");
    expect(await refusal(lane.store.create(createRequest(marked(row))))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system",
      repair: { params: { reason: "missing-unit", record: "catalog-record" } },
    });
    expect(await lane.recreate().open("widget")).toBeNull();
    await lane.store.writeCatalogRecords([row]);
    expect(await lane.store.create(createRequest(marked(row)))).toMatchObject({
      kind: "saved",
      resumed: false,
    });
  });

  it("refuses a program store of the previous format at open", async () => {
    const lane = await makeLane();
    await lane.store.create(createRequest("v1"));
    const path = `${PROGRAM_POINTER_DIRECTORY}/widget.json`;
    const envelope = JSON.parse(new TextDecoder().decode((await lane.read(path))!)) as {
      payload: Record<string, unknown>;
    };
    const payload = { ...envelope.payload, format: PROGRAM_STORE_FORMAT - 1 };
    const projection = { format: PROGRAM_STORE_FORMAT - 1, kind: "program-v2", payload };
    await lane.write(
      path,
      new TextEncoder().encode(
        `${canonicalJson({ ...projection, checksum: canonicalDigest(projection) })}\n`,
      ),
    );
    expect(await refusal(lane.recreate().open("widget"))).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "malformed-record", record: "program" } },
    });
  });

  it("adopts an ephemeral chain with the catalog records its source names", async () => {
    const lane = await makeLane();
    const memory = new MemoryProgramStore({ projectId: PROJECT, material: MATERIAL });
    const first = recordRow("k1");
    const second = recordRow("k2");
    await memory.writeCatalogRecords([first, second]);
    expect(await memory.create(createRequest(marked(first)))).toMatchObject({ kind: "saved" });
    const r1 = revisionOf(marked(first), null);
    expect(await memory.update(updateRequest(r1, marked(second)))).toMatchObject({
      kind: "saved",
    });
    const adopt = {
      programId: "widget",
      chain: (await memory.history("widget"))!,
      compatibility: [{ selector: S1, ...QUALIFIED }],
      interpreted: (revision: { readonly revisionId: ProgramRevisionId }) =>
        memory.interpreted({ programId: "widget", revisionId: revision.revisionId }),
      catalogRecords: (digests: readonly string[]) => memory.readCatalogRecords(digests),
    };
    // A source store that lacks a named record refuses before the pointer moves.
    expect(
      await refusal(lane.store.adopt({ ...adopt, catalogRecords: async () => new Map() })),
    ).toMatchObject({
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      repair: { params: { reason: "missing-unit", record: "catalog-record" } },
    });
    expect(await lane.recreate().open("widget")).toBeNull();
    expect(await lane.store.adopt(adopt)).toMatchObject({ kind: "saved", resumed: false });
    // Every adopted revision's records, not only the head's.
    const read = await lane.recreate().readCatalogRecords([first.digest, second.digest]);
    expect(read.get(first.digest)).toEqual(JSON.parse(first.text));
    expect(read.get(second.digest)).toEqual(JSON.parse(second.text));
  });
});

describe("catalog record work", () => {
  it("reads, probes and writes each record once per store", async () => {
    const store = new CountingCatalogStore({ projectId: PROJECT, material: MATERIAL });
    const row = recordRow("k1");
    await store.writeCatalogRecords([row]);
    await store.writeCatalogRecords([row]);
    expect(store.counts).toEqual({ reads: 0, probes: 1, writes: 1 });
    // The pointer write probes the written record once, which catches a lost write.
    await store.create(createRequest(marked(row)));
    await store.update(updateRequest(revisionOf(marked(row), null), `${marked(row)}\n// v2`));
    expect(store.counts).toEqual({ reads: 0, probes: 2, writes: 1 });
    const first = await store.readCatalogRecords([row.digest]);
    const again = await store.readCatalogRecords([row.digest]);
    expect(again.get(row.digest)).toBe(first.get(row.digest));
    expect(store.counts.reads).toBe(1);
  });
});
