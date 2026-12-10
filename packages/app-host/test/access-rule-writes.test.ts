/**
 * Access rules on writes, on a real host with auth enabled, on both engines: guards, row checks, field
 * rules and the owner field (docs/specs/access-rules.md#writes). Scenario numbers name section 4 of
 * the Payload access test scenarios, whose sources are Payload's tests (MIT) and Karst's own decisions. Rows are seeded and read back with raw SQL, so no rule stands in the way
 * of what a test observes.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { projectShape } from "@karst/db/shape";
import { encodeTransportTuple } from "@karst/server-operation";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { PROGRAM_SERVER_HOST_PATHS_V1 } from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { USER_ASSERTION_HEADER } from "../src/user-assertion-protocol.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import {
  openCollectionContract,
  type CollectionContractHarness,
} from "./fixtures/collection-engine-contract.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import {
  openTestEngineDatabase,
  SQL_TEST_ENGINES,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";

const TENANT = "access-rule-writes";
const BEARER = "access-rule-writes-bearer";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T1 = uid(1);
const T2 = uid(2);
const ABSENT = uid(99);
const INVOICE_INSERT = /^\s*insert\s+into\s+"?(public"?\."?)?invoice\b/iu;

const AT = Date.UTC(2026, 0, 2);
const TEAM_MEMBER = `{ path: "team.members.user", contains: "$userId" }`;
const SCHEMA = `
collection("team", { name: { type: "text" }, lead: { type: "text" },
  members: { type: "join", collection: "membership", on: "team" } },
  { title: "name", access: { read: { path: "members.user", contains: "$userId" }, write: "none" } });
collection("membership", { team: { type: "relationship", collection: "team" }, user: { type: "text" } },
  { access: { read: "authenticated", create: { path: "team.lead", contains: "$userId" }, update: "none", remove: "none" } });
collection("invoice", { ownerId: { type: "text" }, seal: { type: "text" }, team: { type: "relationship", collection: "team" },
  status: { type: "enum", values: ["draft", "sent", "paid"], default: "draft" }, amount: { type: "number" },
  points: { type: "number" }, code: { type: "text" }, label: { type: "text" } }, {
  access: { ownerField: "ownerId",
    read: { any: [{ role: "accountant" }, ${TEAM_MEMBER}] },
    create: "authenticated", write: "owner",
    fields: {
      status: { write: { role: "accountant" } },
      points: { write: "none" },
      code: { update: { role: "author" } },
      label: { create: "none", write: { any: [{ role: "accountant" }, { role: "staff" }] } },
      seal: { write: { all: [{ role: "accountant" }, { role: "staff" }] } },
    } } });
collection("task", { ownerId: { type: "text" }, team: { type: "relationship", collection: "team" },
  amount: { type: "number" }, status: { type: "enum", values: ["draft", "sent", "paid"], default: "draft" } }, {
  access: { ownerField: "ownerId", read: ${TEAM_MEMBER}, create: ${TEAM_MEMBER}, update: ${TEAM_MEMBER}, remove: "owner" } });
collection("doc", { ownerId: { type: "text" }, status: { type: "enum", values: ["draft", "sent"], default: "draft" },
  version: { type: "number", default: 0 }, amount: { type: "number" } }, {
  access: { ownerField: "ownerId", read: "authenticated",
    create: { field: "status", equals: "draft" },
    update: { all: [{ field: "status", equals: "draft" }, { field: "version", equals: 0 }] },
    remove: "owner" } });
collection("draftless", { status: { type: "enum", values: ["draft", "sent"], default: "sent" }, amount: { type: "number" } }, {
  access: { read: "authenticated", create: { field: "status", equals: "draft" }, write: "none" } });
collection("contact", { name: { type: "text" }, message: { type: "text" },
  topic: { type: "relationship", collection: "team" } },
  { access: { create: "public", read: { role: "staff" }, write: { role: "staff" } } });
collection("reply", { ownerId: { type: "text" }, body: { type: "text" } }, {
  access: { ownerField: "ownerId", read: "owner", update: "authenticated", remove: "authenticated", create: "public" } });
collection("ticket", { body: { type: "text" } }, {
  access: { read: { role: ["staff", "support"] }, update: { role: "support" }, create: "public", remove: "none" } });
collection("mixed", { open: { type: "boolean" }, team: { type: "relationship", collection: "team" }, amount: { type: "number" } }, {
  access: { read: "public", create: "public", remove: "public",
    update: { any: [{ field: "open", equals: true }, ${TEAM_MEMBER}] } } });
collection("paired", { open: { type: "boolean" }, team: { type: "relationship", collection: "team" }, amount: { type: "number" } }, {
  access: { read: "public", remove: "public",
    create: { all: [{ field: "open", equals: true }, ${TEAM_MEMBER}] },
    update: { all: [{ field: "open", equals: true }, ${TEAM_MEMBER}] } } });
collection("anycreate", { open: { type: "boolean" }, team: { type: "relationship", collection: "team" } }, {
  access: { read: "public", write: "public", create: { any: [{ field: "open", equals: true }, ${TEAM_MEMBER}] } } });
collection("guest", { ownerId: { type: "text" }, body: { type: "text" } }, {
  access: { ownerField: "ownerId", read: "public", write: "public" } });
collection("attachment", { team: { type: "relationship", collection: "team" }, amount: { type: "number" }, file: { type: "blob" } }, {
  access: { read: "public", create: ${TEAM_MEMBER}, update: ${TEAM_MEMBER}, remove: "public" } });
collection("verdictdate", { at: { type: "date" }, note: { type: "text" } }, {
  access: { read: "public", write: { field: "at", equals: ${AT} }, remove: "none" } });
collection("verdictref", { team: { type: "relationship", collection: "team" }, note: { type: "text" } }, {
  access: { read: "public", write: { field: "teamId", equals: "${T1}" }, remove: "none" } });
collection("verdictid", { note: { type: "text" } }, {
  access: { read: "public", create: { field: "id", equals: "${T1}" }, write: "public" } });
collection("verdictjson", { doc: { type: "json" }, note: { type: "text" } }, {
  access: { read: "public", write: { field: "doc", equals: { a: 1 } }, remove: "none" } });
collection("slot", { open: { type: "boolean" }, code: { type: "text", unique: true }, rank: { type: "number", unique: true },
  bookings: { type: "join", collection: "booking", on: "slot" } }, {
  access: { read: { field: "open", equals: true }, create: "public", write: { field: "open", equals: true } } });
collection("booking", { slot: { type: "relationship", collection: "slot", required: true } }, {
  access: { read: "public", write: "public" } });
`;

const ROUTES = `"use server";
import { collection, create, createMany, find, remove, removeMany, transaction, update, updateMany } from "karst/db";
import { asSystem } from "karst/auth";
${SCHEMA}
const coded = async (run) => {
  try { return { ok: await run() }; }
  catch (error) { return { code: error.code ?? error.cause?.code, repair: error.repair, cause: error.cause?.code }; }
};
// What a catch sees, with the rule's guard and with rules off.
const failure = async (run) => {
  try { await run(); return "ok"; }
  catch (error) { return { name: error.name, code: error.code, cause: error.cause?.code, causeFault: error.cause?.fault }; }
};
export async function slotFailures(input) {
  const both = async (run) => ({ guarded: await failure(run), plain: await failure(() => asSystem(run)) });
  return {
    taken: await both(() => update({ collection: "slot", id: input.free, data: { code: "held" } })),
    incremented: await both(() => update({ collection: "slot", id: input.free, data: { rank: { $inc: 1 } } })),
    referenced: await both(() => remove({ collection: "slot", id: input.held })),
    overflowed: await both(() => update({ collection: "slot", id: input.huge, data: { rank: { $inc: 1.7e308 } } })),
  };
}
export async function updateInvoiceSelecting(input) { return update({ collection: "invoice", id: input.id, data: input.data, select: { amount: true } }); }
export async function updateSlot(input) { return update({ collection: "slot", id: input.id, data: input.data }); }
export async function removeSlot(input) { return remove({ collection: "slot", id: input.id }); }
export async function createInvoice(input) { return create({ collection: "invoice", data: input.data }); }
export async function updateInvoice(input) { return update({ collection: "invoice", id: input.id, data: input.data }); }
export async function updateInvoiceWithTeam(input) {
  return update({ collection: "invoice", id: input.id, data: input.data, select: { amount: true, team: { select: { name: true } } } });
}
export async function removeInvoice(input) { return remove({ collection: "invoice", id: input.id }); }
export async function removeInvoiceWithTeam(input) {
  return remove({ collection: "invoice", id: input.id, select: { amount: true, team: { select: { name: true } } } });
}
export async function removeInvoices() { return removeMany({ collection: "invoice", where: {} }); }
export async function updateInvoices(input) { return updateMany({ collection: "invoice", where: {}, data: input.data }); }
export async function createInvoices(input) { return createMany({ collection: "invoice", data: input.data }); }

export async function createTask(input) { return create({ collection: "task", data: input.data }); }
export async function createTasks(input) { return createMany({ collection: "task", data: input.data }); }
export async function updateTask(input) { return update({ collection: "task", id: input.id, data: input.data }); }
export async function updateTaskSelecting(input) { return update({ collection: "task", id: input.id, data: input.data, select: { id: true } }); }
export async function updateTasks(input) {
  return updateMany({ collection: "task", where: { status: { equals: "draft" } }, data: input.data });
}
export async function removeTask(input) { return remove({ collection: "task", id: input.id }); }

export async function createDoc(input) { return create({ collection: "doc", data: input.data }); }
export async function createDocs(input) { return createMany({ collection: "doc", data: input.data }); }
export async function updateDoc(input) { return update({ collection: "doc", id: input.id, data: input.data }); }
export async function updateDocs(input) { return updateMany({ collection: "doc", where: {}, data: input.data }); }
export async function createDraftless(input) { return create({ collection: "draftless", data: input.data }); }

export async function createContact(input) { return create({ collection: "contact", data: input.data }); }
export async function createContactWithTopic(input) {
  return create({ collection: "contact", data: input.data, select: { id: true, topic: { select: { name: true } } } });
}
export async function contacts() { return find({ collection: "contact", select: { name: true } }); }

export async function updateReply(input) { return update({ collection: "reply", id: input.id, data: input.data }); }
export async function removeReply(input) { return remove({ collection: "reply", id: input.id }); }
export async function updateTicket(input) { return update({ collection: "ticket", id: input.id, data: input.data }); }

export async function updateMixed(input) { return update({ collection: "mixed", id: input.id, data: input.data }); }
export async function updatePaired(input) { return update({ collection: "paired", id: input.id, data: input.data }); }
export async function createAny(input) { return create({ collection: "anycreate", data: input.data }); }
export async function createPaired(input) { return create({ collection: "paired", data: input.data }); }
export async function createMembership(input) { return create({ collection: "membership", data: input.data }); }
export async function createGuest(input) { return create({ collection: "guest", data: input.data }); }
export async function updateGuests(input) { return updateMany({ collection: "guest", where: {}, data: input.data }); }

async function foreign(input) { return create({ collection: "task", data: { teamId: input.foreign, amount: 2 } }); }
async function own(input, amount) { return create({ collection: "task", data: { teamId: input.team, amount } }); }
export async function caughtInATransaction(input) {
  await own(input, 1);
  const refused = await coded(() => foreign(input));
  await own(input, 3);
  return refused;
}
export async function caughtImmediately(input) {
  "use autocommit";
  await own(input, 1);
  const refused = await coded(() => foreign(input));
  await own(input, 3);
  return refused;
}
export async function caughtInAGroup(input) {
  return transaction(async () => {
    await own(input, 1);
    const refused = await coded(() => foreign(input));
    await own(input, 3);
    return refused;
  });
}
export async function uncaught(input) {
  await own(input, 1);
  await foreign(input);
}
export async function copyInvoice(input) {
  const source = await find({ collection: "invoice", where: { id: { equals: input.id } }, select: { amount: true, status: true, teamId: true, ownerId: true } });
  if (source.length === 0) return { hidden: true };
  const [row] = source;
  const data = { amount: row.amount, teamId: row.teamId };
  if (input.withStatus) data.status = row.status;
  if (input.withOwner) data.ownerId = input.owner ?? row.ownerId;
  return create({ collection: "invoice", data });
}
export async function copyTask(input) {
  const [row] = await find({ collection: "task", where: { id: { equals: input.id } }, select: { amount: true } });
  return create({ collection: "task", data: { amount: row.amount, teamId: input.team } });
}
export async function copyTasks(input) {
  const rows = await find({ collection: "task", select: { amount: true, teamId: true } });
  return createMany({ collection: "task", data: rows.map((row, index) => ({
    amount: row.amount, teamId: index === input.foreignAt ? input.foreign : row.teamId,
  })) });
}
export async function copyInvoices(input) {
  const rows = await find({ collection: "invoice", select: { amount: true, status: true } });
  return createMany({ collection: "invoice", data: rows.map((row) => input.withStatus ? row : { amount: row.amount }) });
}
async function refusedBlobs(input) {
  const row = { teamId: input.foreign, file: { ref: input.other } };
  const codes = {
    create: await coded(() => create({ collection: "attachment", data: row })),
    update: await coded(() => update({ collection: "attachment", id: input.mine, data: row })),
    createMany: await coded(() => createMany({ collection: "attachment", data: [row] })),
    updateMany: await coded(() => updateMany({ collection: "attachment", where: { id: { equals: input.mine } }, data: row })),
  };
  await create({ collection: "attachment", data: { teamId: input.team, amount: 9 } });
  return Object.values(codes).map((refusal) => refusal.code);
}
export async function refusedBlobsInATransaction(input) { return refusedBlobs(input); }
export async function refusedBlobsImmediately(input) {
  "use autocommit";
  return refusedBlobs(input);
}
export async function seedAttachment(input) {
  return create({ collection: "attachment", data: { teamId: input.team, amount: 1, file: { ref: input.ref } } });
}
export async function clearAttachments() {
  return asSystem(() => removeMany({ collection: "attachment", where: {} }));
}
export async function keptOnly(input) {
  return create({ collection: "attachment", data: { teamId: input.team, amount: 9 } });
}
export async function createVerdictDate(input) { return create({ collection: "verdictdate", data: { at: new Date(input.at), note: "n" } }); }
export async function updateVerdictDate(input) { return update({ collection: "verdictdate", id: input.id, data: { at: new Date(input.at) } }); }
export async function createVerdictRef(input) { return create({ collection: "verdictref", data: input.data }); }
export async function updateVerdictRef(input) { return update({ collection: "verdictref", id: input.id, data: input.data }); }
export async function createVerdictId(input) { return create({ collection: "verdictid", data: input.data }); }
export async function createVerdictJson(input) { return create({ collection: "verdictjson", data: input.data }); }
export async function updateVerdictJson(input) { return update({ collection: "verdictjson", id: input.id, data: input.data }); }
export async function systemUpdateInvoice(input) { return asSystem(() => updateInvoice(input)); }
export async function systemUpdateTask(input) { return asSystem(() => updateTask(input)); }
export async function systemUpdateTasks(input) { return asSystem(() => updateTasks(input)); }
export async function systemUpdateMixed(input) { return asSystem(() => updateMixed(input)); }
export async function systemCreateDoc(input) { return asSystem(() => createDoc(input)); }
export async function systemCreateDocs(input) { return asSystem(() => createDocs(input)); }
export async function systemCreateTask(input) { return asSystem(() => createTask(input)); }
export async function systemCreateTasks(input) { return asSystem(() => createTasks(input)); }
export async function systemWrite(input) {
  return asSystem(() => update({ collection: "task", id: input.id, data: { teamId: input.team } }));
}
`;

const PROGRAM = `import { update } from "karst/db";
export async function moveTask(input) {
  "use server";
  return update({ collection: "task", id: input.id, data: { teamId: input.team } });
}
`;

const FILES = [{ path: "app/main.ts", source: ROUTES }];

const signer = createUserAssertionSigner(TENANT);

interface Caller {
  readonly sub: string;
  readonly platformRole: "author" | "admin" | null;
  readonly roles: readonly string[];
}
const person = (sub: string, ...roles: string[]): Caller => ({ sub, platformRole: null, roles });
const ADA = person("ada");
const BOB = person("bob");
const ACC = person("acc", "accountant");
const SAM = person("sam", "staff");
const BOTH = person("both", "accountant", "staff");
const SUPPORT = person("support", "support");
const ANN: Caller = { sub: "ann", platformRole: "author", roles: [] };
const ADMIN: Caller = { sub: "root", platformRole: "admin", roles: [] };

const assertion = (caller: Caller): string =>
  signer.mint(
    {
      sub: caller.sub,
      sid: `session-${caller.sub}`,
      name: caller.sub,
      email: `${caller.sub}@example.test`,
      platformRole: caller.platformRole,
      roles: [...caller.roles],
    },
    Date.now(),
  );

/** The statements each driver is handed. A session is branded, so the port can't be wrapped. */
function recordStatements(statements: string[]): () => void {
  const prepare = DatabaseSync.prototype.prepare;
  const sqlite = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
    this: DatabaseSync,
    text: string,
  ) {
    statements.push(text);
    return prepare.call(this, text);
  });
  const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const postgres = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
    this: pg.Client,
    ...args: unknown[]
  ) {
    const [config] = args;
    statements.push(typeof config === "string" ? config : (config as { text: string }).text);
    return query.apply(this, args);
  } as never);
  return () => {
    sqlite.mockRestore();
    postgres.mockRestore();
  };
}

let artifact: VersionArtifact;
beforeAll(async () => {
  const project = await deriveProject(FILES);
  const file = project.files[0]!;
  artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
}, 120_000);

describe.each(["pg", "sqlite"] as const)("access rules on writes, on %s", (engine) => {
  let root: string;
  let database: TestEngineDatabase;
  let host: ServerHost;
  let image: string;
  const statements: string[] = [];
  let stopRecording: () => void;

  beforeAll(async () => {
    stopRecording = recordStatements(statements);
    root = await mkdtemp(join(tmpdir(), "karst-access-rule-writes-"));
    database = await openTestEngineDatabase(engine, { hostTables: true });
    await createShapeDatabaseTransactionBinding(
      database.port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();
    image = await new FsArtifactStore(root).publish(artifact);
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      pg: {} as HostConfig["pg"],
      authToken: BEARER,
      applicationDatabasePort: database.port,
      ...(engine === "sqlite" ? { databaseEngine: "sqlite" as const } : {}),
      budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      userAssertion: createUserAssertionVerifier(signer.verification),
    });
    await host.listen();
    await host.activate(artifact.v);
  }, 120_000);

  afterAll(async () => {
    await host?.close();
    await database?.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
    stopRecording();
  });

  const TABLES = [
    "attachment",
    "verdictdate",
    "verdictref",
    "verdictid",
    "verdictjson",
    "booking",
    "slot",
    "task",
    "invoice",
    "doc",
    "draftless",
    "contact",
    "reply",
    "ticket",
    "mixed",
    "paired",
    "anycreate",
    "guest",
    "membership",
    "team",
  ];

  beforeEach(async () => {
    for (const table of TABLES) await database.query(`delete from "${table}"`);
    await seed("team", { id: T1, name: "one", lead: "ada" });
    await seed("team", { id: T2, name: "two", lead: "bob" });
    await seed("membership", { id: uid(11), teamId: T1, user: "ada" });
    await seed("membership", { id: uid(12), teamId: T2, user: "bob" });
    statements.length = 0;
  });

  const seed = async (table: string, row: Readonly<Record<string, unknown>>) => {
    const names = Object.keys(row);
    await database.query(
      `insert into "${table}" (${names.map((name) => `"${name}"`).join(", ")}) values (${names
        .map((_, index) => `$${index + 1}`)
        .join(", ")})`,
      Object.values(row),
    );
  };
  const rowOf = async (table: string, id: string) =>
    (await database.query(`select * from "${table}" where id = $1`, [id])).rows[0];
  const rowsIn = async (table: string) => (await database.query(`select * from "${table}"`)).rows;

  const post = async (
    name: string,
    payload: Readonly<Record<string, unknown>>,
    caller?: Caller,
  ) => {
    const response = await fetch(`http://127.0.0.1:${host.port()}/app/main.ts/${name}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${BEARER}`,
        "content-type": "application/json",
        ...(caller === undefined ? {} : { [USER_ASSERTION_HEADER]: assertion(caller) }),
      },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const ok = async (name: string, payload: Readonly<Record<string, unknown>>, caller?: Caller) => {
    const { status, body } = await post(name, payload, caller);
    expect({ status, body }, `${name}: ${JSON.stringify(body)}`).toMatchObject({
      status: 200,
      body: { ok: true },
    });
    return body.value;
  };
  const refused = async (
    code: string,
    name: string,
    payload: Readonly<Record<string, unknown>>,
    caller?: Caller,
  ) => {
    const { body } = await post(name, payload, caller);
    expect(body, `${name}: ${JSON.stringify(body)}`).toMatchObject({ ok: false, code });
    return body;
  };
  /** Every statement a run sends that names an application table, whatever its form. */
  const appStatements = () =>
    statements.filter((text) => TABLES.some((table) => text.includes(`"${table}"`))).length;
  const statementsOf = async (run: () => Promise<unknown>): Promise<number> => {
    statements.length = 0;
    await run();
    return appStatements();
  };
  /** Each `select count` a run sends. What a rule adds in total is `what a rule adds`, below. */
  const counts = () => statements.filter((text) => /^\s*select\s+count\(/iu.test(text)).length;
  const counting = async <T>(run: () => Promise<T>): Promise<{ value: T; counts: number }> => {
    statements.length = 0;
    const value = await run();
    return { value, counts: counts() };
  };

  describe("the update and remove guard", () => {
    const INVOICE_OF_BOB = uid(21);
    const INVOICE_OF_ADA = uid(22);
    beforeEach(async () => {
      await seed("invoice", { id: INVOICE_OF_BOB, ownerId: "bob", teamId: T2, amount: 1 });
      await seed("invoice", { id: INVOICE_OF_ADA, ownerId: "ada", teamId: T1, amount: 1 });
    });

    it("T11-01: a hidden or unwritable target answers as an absent row does", async () => {
      const hidden = await refused(
        "KST_WRITE_TARGET_STALE",
        "updateInvoice",
        { id: INVOICE_OF_BOB, data: { amount: 2 } },
        ADA,
      );
      const absent = await refused(
        "KST_WRITE_TARGET_STALE",
        "updateInvoice",
        { id: ABSENT, data: { amount: 2 } },
        ADA,
      );
      const named = (body: unknown, id: string) => JSON.stringify(body).replaceAll(id, "<id>");
      expect(named(hidden, INVOICE_OF_BOB)).toBe(named(absent, ABSENT));
      const hiddenRemove = await refused(
        "KST_WRITE_TARGET_STALE",
        "removeInvoice",
        { id: INVOICE_OF_BOB },
        ADA,
      );
      const absentRemove = await refused(
        "KST_WRITE_TARGET_STALE",
        "removeInvoice",
        { id: ABSENT },
        ADA,
      );
      expect(named(hiddenRemove, INVOICE_OF_BOB)).toBe(named(absentRemove, ABSENT));
      expect(await rowOf("invoice", INVOICE_OF_BOB)).toMatchObject({ amount: 1 });
      expect(
        await ok("updateInvoice", { id: INVOICE_OF_ADA, data: { amount: 2 } }, ADA),
      ).toMatchObject({ amount: 2, ownerId: "ada" });
    }, 60_000);

    it("T11-02: an update with no changes reads under the same rules, and returns nothing hidden", async () => {
      const { body } = await post("updateInvoice", { id: INVOICE_OF_BOB, data: {} }, ADA);
      expect(body).toMatchObject({ ok: false, code: "KST_WRITE_TARGET_STALE" });
      expect(JSON.stringify(body)).not.toContain("bob");
      expect(await ok("updateInvoice", { id: INVOICE_OF_ADA, data: {} }, ADA)).toMatchObject({
        id: INVOICE_OF_ADA,
      });
    }, 60_000);

    it("T11-03: a target must pass the read rule too", async () => {
      const row = uid(23);
      await seed("reply", { id: row, ownerId: "bob", body: "old" });
      // Without the read rule this call would have returned all of Bob's row.
      await refused("KST_WRITE_TARGET_STALE", "updateReply", { id: row, data: {} }, ADA);
      await refused(
        "KST_WRITE_TARGET_STALE",
        "updateReply",
        { id: row, data: { body: "new" } },
        ADA,
      );
      await refused("KST_WRITE_TARGET_STALE", "removeReply", { id: row }, ADA);
      expect(await rowOf("reply", row)).toMatchObject({ body: "old" });
      expect(await ok("updateReply", { id: row, data: { body: "new" } }, BOB)).toMatchObject({
        body: "new",
      });
      const ticket = uid(24);
      await seed("ticket", { id: ticket, body: "old" });
      await refused(
        "KST_WRITE_TARGET_STALE",
        "updateTicket",
        { id: ticket, data: { body: "x" } },
        SAM,
      );
      expect(await ok("updateTicket", { id: ticket, data: { body: "x" } }, SUPPORT)).toMatchObject({
        body: "x",
      });
    }, 60_000);

    it("T11-05: remove takes its rule and the read rule, in one statement and in a relation's pre-read", async () => {
      await refused("KST_WRITE_TARGET_STALE", "removeInvoice", { id: INVOICE_OF_BOB }, ADA);
      await refused("KST_WRITE_TARGET_STALE", "removeInvoiceWithTeam", { id: INVOICE_OF_BOB }, ADA);
      expect(await rowOf("invoice", INVOICE_OF_BOB)).toBeDefined();
      expect(await ok("removeInvoiceWithTeam", { id: INVOICE_OF_ADA }, ADA)).toEqual({
        amount: 1,
        team: { name: "one" },
      });
      expect(await rowOf("invoice", INVOICE_OF_ADA)).toBeUndefined();
      await seed("invoice", { id: INVOICE_OF_ADA, ownerId: "ada", teamId: T1, amount: 1 });
      expect(await ok("removeInvoice", { id: INVOICE_OF_ADA }, ADA)).toMatchObject({
        id: INVOICE_OF_ADA,
      });
      expect(await rowOf("invoice", INVOICE_OF_ADA)).toBeUndefined();
      // Owning a row she can't read is no help: the read rule binds an owner too.
      await seed("invoice", { id: uid(25), ownerId: "ada", teamId: T2, amount: 1 });
      await refused("KST_WRITE_TARGET_STALE", "removeInvoice", { id: uid(25) }, ADA);
    }, 60_000);

    it("T11-06: updateMany and removeMany narrow to the rows the rules allow", async () => {
      await seed("invoice", { id: uid(26), ownerId: "ada", teamId: T1, amount: 7 });
      expect(await ok("updateInvoices", { data: { amount: 9 } }, ADA)).toEqual({ count: 2 });
      expect(await rowOf("invoice", INVOICE_OF_BOB)).toMatchObject({ amount: 1 });
      expect(await rowOf("invoice", uid(26))).toMatchObject({ amount: 9 });
      // Signed out, the rule is a constant false: nothing matches, and nothing refuses.
      expect(await ok("updateInvoices", { data: { amount: 3 } })).toEqual({ count: 0 });
      expect(await ok("removeInvoices", {}, ADA)).toEqual({ count: 2 });
      expect((await rowsIn("invoice")).map((row) => row.id)).toEqual([INVOICE_OF_BOB]);
    }, 60_000);

    it("T11-07: a guard reads what is committed when its statement runs", async () => {
      const task = uid(27);
      await seed("task", { id: task, ownerId: "ada", teamId: T1, amount: 1 });
      await database.query(`delete from "membership" where id = $1`, [uid(11)]);
      await refused("KST_WRITE_TARGET_STALE", "updateTask", { id: task, data: { amount: 2 } }, ADA);
      expect(await rowOf("task", task)).toMatchObject({ amount: 1 });
    }, 60_000);

    (engine === "pg" ? it : it.skip)(
      "T11-07: a removal still open only means she was allowed an instant earlier",
      async () => {
        const task = uid(28);
        await seed("task", { id: task, ownerId: "ada", teamId: T1, amount: 1 });
        await database.port.transaction(async (session) => {
          await session.execute({
            sql: `delete from "membership" where id = $1`,
            params: [uid(11)],
            result: "affected-rows",
          });
          // The removal holds no lock the guard's read waits on.
          expect(await ok("updateTask", { id: task, data: { amount: 2 } }, ADA)).toMatchObject({
            amount: 2,
          });
        });
        await refused(
          "KST_WRITE_TARGET_STALE",
          "updateTask",
          { id: task, data: { amount: 3 } },
          ADA,
        );
      },
      60_000,
    );
  });

  describe("a guard's failure looks like an unguarded write's", () => {
    it("a unique collision and a held reference, with the rule and with rules off", async () => {
      const [FREE, HELD] = [uid(81), uid(82)];
      await seed("slot", { id: FREE, open: true, code: "free", rank: 1 });
      await seed("slot", { id: HELD, open: true, code: "held", rank: 2 });
      const HUGE = uid(86);
      await seed("slot", { id: HUGE, open: true, code: "huge", rank: 1.7e308 });
      await seed("booking", { id: uid(83), slotId: HELD });
      const same = (code: string, fault: "user" | "system" = "user") => {
        const failed = { name: "DrizzleQueryError", cause: code, causeFault: fault };
        return { guarded: failed, plain: failed };
      };
      const failures = await ok("slotFailures", { free: FREE, held: HELD, huge: HUGE }, ADA);
      expect(failures).toEqual({
        taken: same("KST_UNIQUE_FIELD_CONFLICT"),
        incremented: same("KST_UNIQUE_FIELD_CONFLICT"),
        referenced: same("KST_REFERENCE_CONSTRAINT_VIOLATED"),
        overflowed: same("KST_DATABASE_EXECUTION_FAILED", "system"),
      });
      expect(await rowOf("slot", FREE)).toMatchObject({ code: "free", rank: 1 });
      expect(await rowOf("slot", HELD)).toMatchObject({ code: "held", rank: 2 });
    }, 60_000);

    it("uncaught, each answers with the same code", async () => {
      const [FREE, HELD] = [uid(84), uid(85)];
      await seed("slot", { id: FREE, open: true, code: "free", rank: 1 });
      await seed("slot", { id: HELD, open: true, code: "held", rank: 2 });
      await refused(
        "KST_UNIQUE_FIELD_CONFLICT",
        "updateSlot",
        { id: FREE, data: { code: "held" } },
        ADA,
      );
      await refused(
        "KST_UNIQUE_FIELD_CONFLICT",
        "updateSlot",
        { id: FREE, data: { rank: { $inc: 1 } } },
        ADA,
      );
      await seed("booking", { id: uid(87), slotId: HELD });
      await refused("KST_REFERENCE_CONSTRAINT_VIOLATED", "removeSlot", { id: HELD }, ADA);
      await ok("removeSlot", { id: FREE }, ADA);
      expect(await rowsIn("slot")).toHaveLength(1);
    }, 60_000);
  });

  describe("the row a write leaves (the two advisories)", () => {
    const TASK = uid(31);
    beforeEach(async () => {
      await seed("task", { id: TASK, ownerId: "ada", teamId: T1, amount: 1, status: "draft" });
    });

    it("T11-08: reassigning into a foreign team refuses and leaves the row, on one count", async () => {
      const { value, counts: sent } = await counting(() =>
        refused("KST_ACCESS_RULE_DENIED", "updateTask", { id: TASK, data: { teamId: T2 } }, ADA),
      );
      expect(sent).toBe(1);
      expect(value.repair).toMatchObject({
        id: "satisfy-access-rule",
        params: { collection: "task", operation: "update" },
      });
      expect(JSON.stringify(value)).not.toContain("members");
      expect(await rowOf("task", TASK)).toMatchObject({ teamId: T1 });
    }, 60_000);

    it("T11-19: under write owner the same move succeeds, since the rule does not read the team", async () => {
      const invoice = uid(32);
      await seed("invoice", { id: invoice, ownerId: "ada", teamId: T1, amount: 1 });
      const { counts: sent } = await counting(() =>
        ok("updateInvoice", { id: invoice, data: { teamId: T2 } }, ADA),
      );
      expect(sent).toBe(0);
      expect(await rowOf("invoice", invoice)).toMatchObject({ teamId: T2 });
      // The row now fails her read rule, so it is gone to her.
      await refused("KST_WRITE_TARGET_STALE", "updateInvoice", { id: invoice, data: {} }, ADA);
    }, 60_000);

    it("T11-09: create into a foreign team, or into none, persists nothing", async () => {
      await refused(
        "KST_ACCESS_RULE_DENIED",
        "createTask",
        { data: { teamId: T2, amount: 1 } },
        ADA,
      );
      await refused("KST_ACCESS_RULE_DENIED", "createTask", { data: { amount: 1 } }, ADA);
      expect(await rowsIn("task")).toHaveLength(1);
      expect(await ok("createTask", { data: { teamId: T1, amount: 5 } }, ADA)).toMatchObject({
        amount: 5,
        teamId: T1,
        ownerId: "ada",
      });
    }, 60_000);

    it("T11-10: a field rule on create reads the written row, column defaults included", async () => {
      await refused("KST_ACCESS_RULE_DENIED", "createDoc", { data: { status: "sent" } }, ADA);
      expect(await rowsIn("doc")).toHaveLength(0);
      const { value, counts: sent } = await counting(() =>
        ok("createDoc", { data: { amount: 1 } }, ADA),
      );
      expect(sent).toBe(0);
      expect(value).toMatchObject({ status: "draft", amount: 1 });
      await refused("KST_ACCESS_RULE_DENIED", "createDraftless", { data: { amount: 1 } }, ADA);
      expect(await rowsIn("draftless")).toHaveLength(0);
    }, 60_000);

    it("T11-11: clearing the assignment fails a path rule", async () => {
      await refused(
        "KST_ACCESS_RULE_DENIED",
        "updateTask",
        { id: TASK, data: { teamId: null } },
        ADA,
      );
      expect(await rowOf("task", TASK)).toMatchObject({ teamId: T1 });
    }, 60_000);

    it("T11-12: a field rule reads the written row, $inc included", async () => {
      const doc = uid(33);
      await seed("doc", { id: doc, ownerId: "ada", status: "draft", version: 0, amount: 1 });
      await refused(
        "KST_ACCESS_RULE_DENIED",
        "updateDoc",
        { id: doc, data: { status: "sent" } },
        ADA,
      );
      await refused(
        "KST_ACCESS_RULE_DENIED",
        "updateDoc",
        { id: doc, data: { version: { $inc: 1 } } },
        ADA,
      );
      expect(await rowOf("doc", doc)).toMatchObject({ status: "draft", version: 0, amount: 1 });
      expect(await ok("updateDoc", { id: doc, data: { version: { $inc: 0 } } }, ADA)).toMatchObject(
        { version: 0 },
      );
    }, 60_000);

    it("T11-14: a caught refusal keeps earlier writes and not this one", async () => {
      for (const name of ["caughtInATransaction", "caughtImmediately", "caughtInAGroup"]) {
        await database.query(`delete from "task"`);
        expect(await ok(name, { team: T1, foreign: T2 }, ADA), name).toMatchObject({
          code: "KST_ACCESS_RULE_DENIED",
        });
        expect((await rowsIn("task")).map((row) => row.amount).sort(), name).toEqual([1, 3]);
      }
      // Uncaught, the whole-handler transaction takes the earlier write with it.
      await database.query(`delete from "task"`);
      await refused("KST_ACCESS_RULE_DENIED", "uncaught", { team: T1, foreign: T2 }, ADA);
      expect(await rowsIn("task")).toEqual([]);
    }, 60_000);

    describe.each(["refusedBlobsInATransaction", "refusedBlobsImmediately"])(
      "T11-14: a refused write leaves no trace, through %s",
      (route) => {
        afterEach(() => ok("clearAttachments", {}, ADA));

        const HASH = `sha256-${"e".repeat(64)}`;
        const OTHER = `sha256-${"d".repeat(64)}`;
        const control = (table: string) =>
          engine === "sqlite" ? `karst_${table}` : `karst.${table}`;
        const facts = async () =>
          Number(
            (await database.query(`select count(*) as n from ${control("change_facts")}`)).rows[0]!
              .n,
          );
        const refs = async () =>
          (
            await database.query(`select hash from ${control("storage_ref")} order by hash`)
          ).rows.map((row) => row.hash);

        it("no row, change fact or storage reference, and the later write is kept", async () => {
          for (const hash of [HASH, OTHER]) {
            await database.query(
              `insert into ${control("storage_object")}
                 (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt")
               values ($1, 1, 'application/octet-stream', 'uploader', 'attached', '2026-01-01T00:00:00.000Z')
               on conflict do nothing`,
              [hash],
            );
          }
          const { id: MINE } = await ok("seedAttachment", { team: T1, ref: HASH }, ADA);
          const refsBefore = await refs();

          const before = await facts();
          await ok("keptOnly", { team: T1 }, ADA);
          const keptAlone = (await facts()) - before;
          expect(keptAlone).toBeGreaterThan(0);

          const rowsBefore = (await rowsIn("attachment")).length;
          const start = await facts();
          const input = { mine: MINE, team: T1, foreign: T2, other: OTHER };
          expect(await ok(route, input, ADA)).toEqual([
            "KST_ACCESS_RULE_DENIED",
            "KST_ACCESS_RULE_DENIED",
            "KST_ACCESS_RULE_DENIED",
            "KST_ACCESS_RULE_DENIED",
          ]);
          expect((await facts()) - start).toBe(keptAlone);
          expect(await refs()).toEqual(refsBefore);
          expect(await rowsIn("attachment")).toHaveLength(rowsBefore + 1);
          expect(await rowOf("attachment", MINE)).toMatchObject({ teamId: T1, amount: 1 });
        }, 60_000);
      },
    );

    it("T11-15: updateMany checks what it wrote, and writes nothing it refuses", async () => {
      await seed("task", { id: uid(34), ownerId: "ada", teamId: T1, amount: 1, status: "draft" });
      await seed("task", { id: uid(35), ownerId: "ada", teamId: T1, amount: 1, status: "draft" });
      const refusal = await counting(() =>
        refused("KST_ACCESS_RULE_DENIED", "updateTasks", { data: { teamId: T2 } }, ADA),
      );
      expect(refusal.counts).toBe(1);
      expect((await rowsIn("task")).map((row) => row.teamId)).toEqual([T1, T1, T1]);
      const written = await counting(() => ok("updateTasks", { data: { amount: 2 } }, ADA));
      expect(written).toEqual({ value: { count: 3 }, counts: 0 });
    }, 60_000);

    it("T11-16: createMany writes all or none, with one count", async () => {
      const row = (teamId: string, amount: number) => ({ teamId, amount });
      const foreign = await counting(() =>
        refused(
          "KST_ACCESS_RULE_DENIED",
          "createTasks",
          { data: [row(T1, 1), row(T1, 2), row(T1, 3), row(T2, 4)] },
          ADA,
        ),
      );
      expect(foreign.counts).toBe(1);
      expect(await rowsIn("task")).toHaveLength(1);
      const valid = await counting(() =>
        ok("createTasks", { data: [row(T1, 1), row(T1, 2), row(T1, 3)] }, ADA),
      );
      expect(valid).toEqual({ value: { count: 3 }, counts: 1 });
      expect((await rowsIn("task")).filter((one) => one.ownerId === "ada")).toHaveLength(4);
      // A field form on the written rows, defaults included, queries nothing.
      await refused(
        "KST_ACCESS_RULE_DENIED",
        "createDocs",
        { data: [{ amount: 1 }, { status: "sent" }] },
        ADA,
      );
      expect(await rowsIn("doc")).toEqual([]);
      const docs = await counting(() => ok("createDocs", { data: [{ amount: 1 }] }, ADA));
      expect(docs).toEqual({ value: { count: 1 }, counts: 0 });
    }, 60_000);

    it("T11-17: a program entry and asSystem go through the same runtime", async () => {
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: image as never,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      });
      const fixture = await programServerSuccessor({
        selected,
        appFiles: FILES,
        programPath: "program/writes.ts",
        programSource: PROGRAM,
        live: [],
      });
      const origin = `http://127.0.0.1:${host.port()}`;
      const headers = { authorization: `Bearer ${BEARER}` };
      const activated = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.activate}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/octet-stream" },
        body: Buffer.from(fixture.bytes),
      });
      expect(await activated.json()).toMatchObject({ ok: true });
      const tuple = encodeTransportTuple([{ id: TASK, team: T2 }]);
      if (!tuple.ok) throw new Error(tuple.failure.reason);
      const invoked = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.invoke}`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          [USER_ASSERTION_HEADER]: assertion(ADA),
        },
        body: JSON.stringify({
          activationId: fixture.binding.activationId,
          entryId: fixture.entries.get("moveTask")!,
          encodedArgs: tuple.encoded,
          userScope: true,
          userToken: assertion(ADA),
        }),
      });
      expect(await invoked.json()).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("KST_ACCESS_RULE_DENIED") },
      });
      expect(await rowOf("task", TASK)).toMatchObject({ teamId: T1 });
      expect(await ok("systemWrite", { id: TASK, team: T2 }, ADA)).toMatchObject({ teamId: T2 });
      expect(await rowOf("task", TASK)).toMatchObject({ teamId: T2 });
    }, 120_000);

    it("T11-18: a membership is checked through its team's lead", async () => {
      await refused(
        "KST_ACCESS_RULE_DENIED",
        "createMembership",
        { data: { teamId: T2, user: "ada" } },
        ADA,
      );
      expect(await rowsIn("membership")).toHaveLength(2);
      expect(
        await ok("createMembership", { data: { teamId: T1, user: "bob" } }, ADA),
      ).toMatchObject({ user: "bob", teamId: T1 });
    }, 60_000);
  });

  describe("decision 12: a write returns its own row", () => {
    it("T11-04: the contact form", async () => {
      const created = await ok("createContact", { data: { name: "n", message: "m" } });
      expect(created).toMatchObject({ name: "n", message: "m" });
      expect(await ok("contacts", {})).toEqual([]);
      expect(await ok("contacts", {}, SAM)).toEqual([{ name: "n" }]);
      // The row is the caller's, and a nested level keeps its target's rule: team T2 is hidden.
      const nested = await ok("createContactWithTopic", { data: { name: "x", topicId: T2 } }, ADA);
      expect(nested).toMatchObject({ topic: null });
      expect(
        await ok("createContactWithTopic", { data: { name: "y", topicId: T1 } }, ADA),
      ).toMatchObject({ topic: { name: "one" } });
    }, 60_000);
  });

  describe("decision 16: a check queries only when it must", () => {
    const DOC = uid(41);
    const TASK = uid(42);
    const INVOICE = uid(43);
    beforeEach(async () => {
      await seed("doc", { id: DOC, ownerId: "ada", status: "draft", version: 0, amount: 1 });
      await seed("task", { id: TASK, ownerId: "ada", teamId: T1, amount: 1, status: "draft" });
      await seed("invoice", { id: INVOICE, ownerId: "ann", teamId: T1, amount: 1 });
      await seed("membership", { id: uid(44), teamId: T1, user: "ann" });
    });

    describe("what a rule adds, over the same write under asSystem", () => {
      const line = async (
        added: number,
        route: string,
        system: string,
        input: Readonly<Record<string, unknown>>,
        caller: Caller,
      ) => {
        const ruled = await statementsOf(() => ok(route, input, caller));
        const plain = await statementsOf(() => ok(system, input, caller));
        expect(plain, system).toBeGreaterThan(0);
        expect(ruled - plain, route).toBe(added);
      };
      const updateInvoice = (data: object, caller: Caller, id = INVOICE) =>
        line(0, "updateInvoice", "systemUpdateInvoice", { id, data }, caller);

      it("write owner: 0 with no key the rule reads, and 0 when the field changed", async () => {
        await seed("invoice", { id: uid(45), ownerId: "ada", teamId: T1, amount: 1 });
        await updateInvoice({ amount: 5 }, ADA, uid(45));
        await updateInvoice({ ownerId: "ann" }, ANN);
      }, 60_000);

      it("a path rule: 0 with the team unnamed, and 1 when it is named", async () => {
        const update = (added: number, data: object) =>
          line(added, "updateTask", "systemUpdateTask", { id: TASK, data }, ADA);
        await update(0, { amount: 5 });
        await update(1, { teamId: T1 });
      }, 60_000);

      it("updateMany follows the same lines", async () => {
        const many = (added: number, data: object) =>
          line(added, "updateTasks", "systemUpdateTasks", { data }, ADA);
        await many(0, { amount: 5 });
        await many(1, { teamId: T1 });
      }, 60_000);

      it("create: a field form 0, a path form 1", async () => {
        await line(0, "createDoc", "systemCreateDoc", { data: {} }, ADA);
        await line(1, "createTask", "systemCreateTask", { data: { teamId: T1 } }, ADA);
      }, 60_000);

      it("createMany of 3: a field form 0, a path form 1", async () => {
        const rows = [{ amount: 1 }, { amount: 2 }, { amount: 3 }];
        await line(0, "createDocs", "systemCreateDocs", { data: rows }, ADA);
        await line(
          1,
          "createTasks",
          "systemCreateTasks",
          { data: rows.map((row) => ({ ...row, teamId: T1 })) },
          ADA,
        );
      }, 60_000);

      it("a mixed rule: 0 when the row settles it, 1 when only the path can", async () => {
        await seed("mixed", { id: uid(46), open: true, teamId: T1, amount: 1 });
        const mixed = (added: number, data: object) =>
          line(added, "updateMixed", "systemUpdateMixed", { id: uid(46), data }, ADA);
        await mixed(0, { amount: 2 });
        await mixed(0, { teamId: T1 });
        await database.query(`update "mixed" set open = false where id = $1`, [uid(46)]);
        await mixed(1, { teamId: T1 });
      }, 60_000);
    });

    describe("a rule read from the Worker's decoded row sends no query", () => {
      // Nothing follows the write on the rule's own table. SQLite's host reads a row and a
      // reference's target before it writes a reference, with or without a rule.
      const wrote = async (table: string, run: () => Promise<unknown>) => {
        statements.length = 0;
        await run();
        const named = statements.filter((text) => text.includes(`"${table}"`));
        const write = named.findIndex((text) => /^\s*(insert|update)\b/iu.test(text));
        expect(write, JSON.stringify(named)).toBeGreaterThanOrEqual(0);
        expect(named.slice(write + 1)).toEqual([]);
      };
      const VID = uid(91);

      it("a date compares by its instant, and a null fails", async () => {
        await wrote("verdictdate", () => ok("createVerdictDate", { at: AT }, ADA));
        await wrote("verdictdate", () =>
          refused("KST_ACCESS_RULE_DENIED", "createVerdictDate", { at: AT + 1 }, ADA),
        );
        await seed("verdictdate", { id: VID, at: engine === "sqlite" ? AT : new Date(AT) });
        await wrote("verdictdate", () => ok("updateVerdictDate", { id: VID, at: AT }, ADA));
        await wrote("verdictdate", () =>
          refused("KST_ACCESS_RULE_DENIED", "updateVerdictDate", { id: VID, at: AT + 1 }, ADA),
        );
        expect(await rowsIn("verdictdate")).toHaveLength(2);
      }, 60_000);

      it("a reference reads in any case, and null or another team fails", async () => {
        await wrote("verdictref", () => ok("createVerdictRef", { data: { teamId: T1 } }, ADA));
        await wrote("verdictref", () =>
          refused("KST_ACCESS_RULE_DENIED", "createVerdictRef", { data: { teamId: T2 } }, ADA),
        );
        await wrote("verdictref", () =>
          refused("KST_ACCESS_RULE_DENIED", "createVerdictRef", { data: {} }, ADA),
        );
        await seed("verdictref", { id: VID, teamId: T1 });
        const update = (data: object) => ({ id: VID, data });
        await wrote("verdictref", () =>
          ok("updateVerdictRef", update({ teamId: T1.toUpperCase() }), ADA),
        );
        await wrote("verdictref", () =>
          refused("KST_ACCESS_RULE_DENIED", "updateVerdictRef", update({ teamId: T2 }), ADA),
        );
        await wrote("verdictref", () =>
          refused("KST_ACCESS_RULE_DENIED", "updateVerdictRef", update({ teamId: null }), ADA),
        );
      }, 60_000);

      it("an id the database assigns fails a rule naming another", async () => {
        await wrote("verdictid", () =>
          refused("KST_ACCESS_RULE_DENIED", "createVerdictId", { data: { note: "n" } }, ADA),
        );
      }, 60_000);

      it("a json field is the one form left to the database: one query", async () => {
        const write = 1;
        const check = 1;
        expect(
          await statementsOf(() => ok("createVerdictJson", { data: { doc: { a: 1 } } }, ADA)),
        ).toBe(write + check);
        expect(
          await statementsOf(() =>
            refused(
              "KST_ACCESS_RULE_DENIED",
              "createVerdictJson",
              { data: { doc: { a: 2 } } },
              ADA,
            ),
          ),
        ).toBe(write + check);
      }, 60_000);
    });

    it("write owner, no key the rule reads: no check, no query", async () => {
      await seed("invoice", { id: uid(45), ownerId: "ada", teamId: T1, amount: 1 });
      const run = await counting(() =>
        ok("updateInvoice", { id: uid(45), data: { amount: 5 } }, ADA),
      );
      expect(run).toMatchObject({ value: { amount: 5 }, counts: 0 });
    }, 60_000);

    it("write owner, the field changed: checked on the returned row, no query", async () => {
      const kept = await counting(() =>
        ok("updateInvoice", { id: INVOICE, data: { ownerId: "ann" } }, ANN),
      );
      expect(kept).toMatchObject({ value: { ownerId: "ann" }, counts: 0 });
      expect(
        await ok(
          "updateInvoiceSelecting",
          { id: INVOICE, data: { ownerId: "ann", amount: 4 } },
          ANN,
        ),
      ).toEqual({ amount: 4 });
      const given = await counting(() =>
        refused(
          "KST_ACCESS_RULE_DENIED",
          "updateInvoice",
          { id: INVOICE, data: { ownerId: "bob" } },
          ANN,
        ),
      );
      expect(given.counts).toBe(0);
      expect(await rowOf("invoice", INVOICE)).toMatchObject({ ownerId: "ann" });
    }, 60_000);

    it("a path rule, team unchanged: no check, no query", async () => {
      const run = await counting(() => ok("updateTask", { id: TASK, data: { amount: 5 } }, ADA));
      expect(run).toMatchObject({ value: { amount: 5 }, counts: 0 });
    }, 60_000);

    it("a path rule, team named: one query under the rule, even for the stored value", async () => {
      const same = await counting(() => ok("updateTask", { id: TASK, data: { teamId: T1 } }, ADA));
      expect(same.counts).toBe(1);
      const moved = await counting(() =>
        refused("KST_ACCESS_RULE_DENIED", "updateTask", { id: TASK, data: { teamId: T2 } }, ADA),
      );
      expect(moved.counts).toBe(1);
    }, 60_000);

    it("a relation select doesn't change what the check costs", async () => {
      const run = await counting(() =>
        ok("updateTaskSelecting", { id: TASK, data: { teamId: T1 } }, ADA),
      );
      expect(run).toEqual({ value: { id: TASK }, counts: 1 });
    }, 60_000);

    it("create: a field form 0, a path form 1", async () => {
      expect((await counting(() => ok("createDoc", { data: {} }, ADA))).counts).toBe(0);
      expect((await counting(() => ok("createTask", { data: { teamId: T1 } }, ADA))).counts).toBe(
        1,
      );
    }, 60_000);

    it("a rule mixing the two queries when its path part must", async () => {
      await seed("mixed", { id: uid(46), open: true, teamId: T1, amount: 1 });
      await seed("mixed", { id: uid(47), open: true, teamId: T2, amount: 1 });
      // `or`: nothing the rule reads changed.
      expect(
        (await counting(() => ok("updateMixed", { id: uid(46), data: { amount: 2 } }, ADA))).counts,
      ).toBe(0);
      // `or`: the field part still holds on the row, so the path is never asked.
      expect(
        (await counting(() => ok("updateMixed", { id: uid(47), data: { teamId: T1 } }, ADA)))
          .counts,
      ).toBe(0);
      // `or`: the field part fails, so the path decides. A member's team passes.
      expect(
        (await counting(() => ok("updateMixed", { id: uid(46), data: { open: false } }, ADA)))
          .counts,
      ).toBe(1);
      // ...and with neither left, it refuses and stays as it was.
      await seed("mixed", { id: uid(48), open: true, teamId: T2, amount: 1 });
      const out = await counting(() =>
        refused(
          "KST_ACCESS_RULE_DENIED",
          "updateMixed",
          { id: uid(48), data: { open: false } },
          ADA,
        ),
      );
      expect(out.counts).toBe(1);
      expect(await rowOf("mixed", uid(48))).toMatchObject({ teamId: T2 });

      await seed("paired", { id: uid(49), open: true, teamId: T1, amount: 1 });
      // `all`: the guard proved the path part and no team is named, so only the field is left.
      const opened = await counting(() =>
        refused(
          "KST_ACCESS_RULE_DENIED",
          "updatePaired",
          { id: uid(49), data: { open: false } },
          ADA,
        ),
      );
      expect(opened.counts).toBe(0);
      expect(
        (await counting(() => ok("updatePaired", { id: uid(49), data: { open: true } }, ADA)))
          .counts,
      ).toBe(0);
      expect(
        (await counting(() => ok("updatePaired", { id: uid(49), data: { amount: 2 } }, ADA)))
          .counts,
      ).toBe(0);
      // `all`: naming the team needs the path part.
      expect(
        (await counting(() => ok("updatePaired", { id: uid(49), data: { teamId: T1 } }, ADA)))
          .counts,
      ).toBe(1);
      // `all`: a field part that fails settles it with no query.
      const failing = await counting(() =>
        refused(
          "KST_ACCESS_RULE_DENIED",
          "updatePaired",
          { id: uid(49), data: { teamId: T1, open: false } },
          ADA,
        ),
      );
      expect(failing.counts).toBe(0);

      // On create the same rule: `any` with the field true needs no path, and false asks it.
      expect(
        (await counting(() => ok("createAny", { data: { open: true, teamId: T2 } }, ADA))).counts,
      ).toBe(0);
      expect(
        (await counting(() => ok("createAny", { data: { open: false, teamId: T1 } }, ADA))).counts,
      ).toBe(1);
      const paired = await counting(() =>
        refused(
          "KST_ACCESS_RULE_DENIED",
          "createPaired",
          { data: { open: false, teamId: T1 } },
          ADA,
        ),
      );
      expect(paired.counts).toBe(0);
    }, 120_000);

    it("a constant rule needs no check", async () => {
      const contact = await counting(() => ok("createContact", { data: { name: "n" } }));
      expect(contact.counts).toBe(0);
      const invoice = await counting(() =>
        refused("KST_ACCESS_RULE_DENIED", "createInvoice", { data: {} }),
      );
      expect(invoice.counts).toBe(0);
      expect(statements.filter((text) => INVOICE_INSERT.test(text))).toEqual([]);
    }, 60_000);

    it("updateMany follows the same lines", async () => {
      await seed("doc", { id: uid(50), ownerId: "ada", status: "draft", version: 0, amount: 1 });
      expect(await counting(() => ok("updateDocs", { data: { amount: 2 } }, ADA))).toEqual({
        value: { count: 2 },
        counts: 0,
      });
      const refusal = await counting(() =>
        refused("KST_ACCESS_RULE_DENIED", "updateDocs", { data: { status: "sent" } }, ADA),
      );
      expect(refusal.counts).toBe(0);
      expect((await rowsIn("doc")).map((row) => row.status)).toEqual(["draft", "draft"]);
    }, 60_000);
  });

  describe("the owner field (decision 8)", () => {
    it("T11-20: create stamps the caller, an equal value passes, and any other refuses", async () => {
      expect(await ok("createInvoice", { data: { amount: 1 } }, ADA)).toMatchObject({
        ownerId: "ada",
      });
      expect(await ok("createInvoice", { data: { ownerId: "ada" } }, ADA)).toMatchObject({
        ownerId: "ada",
      });
      const refusal = await refused(
        "KST_OWNER_FIELD_DENIED",
        "createInvoice",
        { data: { ownerId: "bob" } },
        ADA,
      );
      expect(refusal.repair).toMatchObject({
        id: "omit-owner-field",
        params: { collection: "invoice", field: "ownerId" },
      });
      await refused("KST_OWNER_FIELD_DENIED", "createInvoice", { data: { ownerId: null } }, ADA);
      expect(await rowsIn("invoice")).toHaveLength(2);
      expect(await ok("createInvoices", { data: [{ amount: 1 }, { amount: 2 }] }, BOB)).toEqual({
        count: 2,
      });
      expect((await rowsIn("invoice")).filter((row) => row.ownerId === "bob")).toHaveLength(2);
    }, 60_000);

    it("an author or admin may set it, and is stamped when they don't", async () => {
      for (const caller of [ANN, ADMIN]) {
        expect(await ok("createInvoice", { data: { ownerId: "bob" } }, caller)).toMatchObject({
          ownerId: "bob",
        });
        expect(await ok("createInvoice", { data: { ownerId: null } }, caller)).toMatchObject({
          ownerId: null,
        });
        expect(await ok("createInvoice", { data: {} }, caller)).toMatchObject({
          ownerId: caller.sub,
        });
      }
    }, 60_000);

    it("T11-21: update refuses the key below author, even at the current value", async () => {
      const row = uid(51);
      await seed("invoice", { id: row, ownerId: "ada", teamId: T1 });
      await refused(
        "KST_OWNER_FIELD_DENIED",
        "updateInvoice",
        { id: row, data: { ownerId: "ada" } },
        ADA,
      );
      await refused("KST_OWNER_FIELD_DENIED", "updateInvoices", { data: { ownerId: "ada" } }, ADA);
      expect(await rowOf("invoice", row)).toMatchObject({ ownerId: "ada" });
    }, 60_000);

    it("T11-22: a signed-out create leaves it empty, and a value refuses", async () => {
      expect(await ok("createGuest", { data: { body: "hi" } })).toMatchObject({ ownerId: null });
      expect(await ok("createGuest", { data: { ownerId: null } })).toMatchObject({ ownerId: null });
      await refused("KST_OWNER_FIELD_DENIED", "createGuest", { data: { ownerId: "ada" } });
      await refused("KST_OWNER_FIELD_DENIED", "updateGuests", { data: { ownerId: "ada" } });
    }, 60_000);
  });

  describe("field rules (decision 13)", () => {
    const MINE = uid(61);
    beforeEach(async () => {
      await seed("invoice", { id: MINE, ownerId: "ada", teamId: T1, amount: 1, status: "draft" });
      await seed("membership", { id: uid(62), teamId: T1, user: "acc" });
      await seed("membership", { id: uid(63), teamId: T1, user: "ann" });
    });
    const owned = async (id: string, owner: string) =>
      seed("invoice", { id, ownerId: owner, teamId: T1, amount: 1, status: "draft" });

    it("T11-23: a denied key refuses and nothing is written, never dropped", async () => {
      const refusal = await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: MINE, data: { amount: 2, status: "paid" } },
        ADA,
      );
      expect(refusal.repair).toMatchObject({
        id: "omit-denied-field",
        params: { collection: "invoice", field: "status" },
      });
      expect(await rowOf("invoice", MINE)).toMatchObject({ amount: 1, status: "draft" });
    }, 60_000);

    it("T11-24: a holder passes, and an omitted key never checks", async () => {
      await owned(uid(64), "acc");
      expect(
        await ok("updateInvoice", { id: uid(64), data: { status: "paid" } }, ACC),
      ).toMatchObject({ status: "paid" });
      expect(await ok("updateInvoice", { id: MINE, data: { amount: 2 } }, ADA)).toMatchObject({
        amount: 2,
      });
    }, 60_000);

    it("T11-25: write covers create", async () => {
      await refused("KST_FIELD_ACCESS_DENIED", "createInvoice", { data: { status: "sent" } }, ADA);
      expect(await ok("createInvoice", { data: {} }, ADA)).toMatchObject({ status: "draft" });
    }, 60_000);

    it("T11-26: $inc counts as a key", async () => {
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: MINE, data: { points: { $inc: 1 } } },
        ADA,
      );
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoices",
        { data: { points: { $inc: 1 } } },
        ADA,
      );
    }, 60_000);

    it("T11-27: a key immutable to non-authors, and a missing key is unrestricted", async () => {
      expect(await ok("createInvoice", { data: { code: "c" } }, ADA)).toMatchObject({ code: "c" });
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: MINE, data: { code: "d" } },
        ADA,
      );
      await owned(uid(65), "ann");
      expect(await ok("updateInvoice", { id: uid(65), data: { code: "d" } }, ANN)).toMatchObject({
        code: "d",
      });
      await seed("membership", { id: uid(66), teamId: T1, user: "root" });
      await owned(uid(67), "root");
      expect(await ok("updateInvoice", { id: uid(67), data: { code: "e" } }, ADMIN)).toMatchObject({
        code: "e",
      });
    }, 60_000);

    it("T11-28: none refuses an author too, any takes either role, and a named key beats write", async () => {
      await owned(uid(68), "ann");
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: uid(68), data: { points: 1 } },
        ANN,
      );
      await seed("membership", { id: uid(69), teamId: T1, user: "sam" });
      await owned(uid(70), "sam");
      expect(await ok("updateInvoice", { id: uid(70), data: { label: "l" } }, SAM)).toMatchObject({
        label: "l",
      });
      await owned(uid(71), "acc");
      expect(await ok("updateInvoice", { id: uid(71), data: { label: "m" } }, ACC)).toMatchObject({
        label: "m",
      });
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: MINE, data: { label: "n" } },
        ADA,
      );
      // `all` needs both roles.
      await seed("membership", { id: uid(72), teamId: T1, user: "both" });
      await owned(uid(73), "both");
      await owned(uid(74), "sam");
      await owned(uid(75), "acc");
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: uid(74), data: { seal: "s" } },
        SAM,
      );
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "updateInvoice",
        { id: uid(75), data: { seal: "s" } },
        ACC,
      );
      expect(await ok("updateInvoice", { id: uid(73), data: { seal: "s" } }, BOTH)).toMatchObject({
        seal: "s",
      });
      // `create: "none"` is named, so `write`'s roles don't reach it.
      await refused("KST_FIELD_ACCESS_DENIED", "createInvoice", { data: { label: "o" } }, ACC);
    }, 60_000);

    it("T11-30: bulk writes check keys per row at capture, before any dispatch", async () => {
      const refusal = await counting(() =>
        refused(
          "KST_BULK_CREATE_ROWS_INVALID",
          "createInvoices",
          { data: [{ amount: 1 }, { status: "sent" }, { ownerId: "bob" }] },
          ADA,
        ),
      );
      expect(refusal.value.repair.params.errors).toMatchObject([
        { index: 1, diagnostic: { code: "KST_FIELD_ACCESS_DENIED" } },
        { index: 2, diagnostic: { code: "KST_OWNER_FIELD_DENIED" } },
      ]);
      expect(statements.filter((text) => INVOICE_INSERT.test(text))).toEqual([]);
      await refused("KST_FIELD_ACCESS_DENIED", "updateInvoices", { data: { status: "sent" } }, ADA);
      expect(await rowOf("invoice", MINE)).toMatchObject({ status: "draft" });
    }, 60_000);
  });

  describe("copying (a design check)", () => {
    const SOURCE = uid(81);
    beforeEach(async () => {
      await seed("invoice", { id: SOURCE, ownerId: "bob", teamId: T1, amount: 4, status: "sent" });
    });

    it("T11-31: a spread copy meets the same field and owner checks", async () => {
      await refused(
        "KST_FIELD_ACCESS_DENIED",
        "copyInvoice",
        { id: SOURCE, withStatus: true },
        ADA,
      );
      await refused("KST_OWNER_FIELD_DENIED", "copyInvoice", { id: SOURCE, withOwner: true }, ADA);
      expect(await ok("copyInvoice", { id: SOURCE }, ADA)).toMatchObject({
        amount: 4,
        ownerId: "ada",
        status: "draft",
      });
    }, 60_000);

    it("T11-32: a copy into a team the caller is not in refuses", async () => {
      await seed("task", { id: uid(83), ownerId: "ada", teamId: T1, amount: 4 });
      await refused("KST_ACCESS_RULE_DENIED", "copyTask", { id: uid(83), team: T2 }, ADA);
      expect(await rowsIn("task")).toHaveLength(1);
      expect(await ok("copyTask", { id: uid(83), team: T1 }, ADA)).toMatchObject({
        amount: 4,
        ownerId: "ada",
      });
    }, 60_000);

    it("T11-33: createMany from the caller's own find checks each row, and one refusal writes none", async () => {
      await seed("task", { id: uid(84), ownerId: "ada", teamId: T1, amount: 4 });
      await seed("task", { id: uid(85), ownerId: "ada", teamId: T1, amount: 5 });
      await refused("KST_ACCESS_RULE_DENIED", "copyTasks", { foreignAt: 1, foreign: T2 }, ADA);
      expect(await rowsIn("task")).toHaveLength(2);
      expect(await ok("copyTasks", {}, ADA)).toEqual({ count: 2 });
      expect(await rowsIn("task")).toHaveLength(4);
      const body = await refused(
        "KST_BULK_CREATE_ROWS_INVALID",
        "copyInvoices",
        { withStatus: true },
        ADA,
      );
      expect(body.repair.params.errors[0]).toMatchObject({
        index: 0,
        diagnostic: { code: "KST_FIELD_ACCESS_DENIED" },
      });
      expect(await ok("copyInvoices", {}, ADA)).toEqual({ count: 1 });
    }, 60_000);

    it("T11-34: a hidden row has nothing to copy", async () => {
      await seed("invoice", { id: uid(82), ownerId: "bob", teamId: T2, amount: 4 });
      expect(await ok("copyInvoice", { id: uid(82) }, ADA)).toEqual({ hidden: true });
    }, 60_000);
  });
});

describe.each(SQL_TEST_ENGINES)("T11-22: auth disabled, on %s", (engine) => {
  let harness: CollectionContractHarness;
  beforeAll(async () => {
    harness = await openCollectionContract(engine, {
      source: `"use server";
import { collection, create, update } from "karst/db";
collection("guest", { ownerId: { type: "text" }, body: { type: "text" } }, {
  access: { ownerField: "ownerId", read: "owner", write: "none" } });
export async function unnamed() { return create({ collection: "guest", data: { body: "hi" } }); }
export async function named() { return create({ collection: "guest", data: { ownerId: "ada" } }); }
export async function renamed(input) { return update({ collection: "guest", id: input.data.id, data: { ownerId: "bob" } }); }
`,
    });
  }, 120_000);
  afterAll(() => harness?.close());

  it("no stamp, no refusal, under rules that would refuse each write", async () => {
    expect(await harness.call("unnamed")).toMatchObject({ ownerId: null });
    const row = await harness.call("named");
    expect(row).toMatchObject({ ownerId: "ada" });
    expect(await harness.call("renamed", true, [{ id: row.id }])).toMatchObject({ ownerId: "bob" });
  }, 60_000);
});
