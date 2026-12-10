/**
 * The portable JournalPort contract on SQLite, plus what only this engine's write lock and missing
 * constraint names decide. One database file is shared by the file's cases.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { encodeTransportValue } from "@karst/server-operation";
import {
  mintInvocationId,
  type InvocationId,
  type JournalPort,
} from "@karst/server-operation/host";
import { runJournalContractSuite } from "@karst/server-operation/testing";

import {
  DATABASE_STATEMENT_MAX_PARAM_BYTES,
  type DatabasePort,
  type DatabaseSession,
} from "../src/database-port.js";
import {
  InvocationJournalCorruptError,
  createInvocationJournalPg,
} from "../src/invocation-journal-pg.js";
import {
  encodeInvocationCorrelationOwner,
  encodeInvocationCorrelationRequest,
} from "../src/invocation-correlation.js";
import { openSqliteDatabaseSource } from "../src/sqlite-database.js";

import { openTestEngineDatabase, type TestEngineDatabase } from "./fixtures/test-engine.js";

const BINDING = {
  callableId: "op.sqlite-proof",
  version: "1",
  meaning: "SQLite invocation-journal proof",
  effects: { direct: ["store.write"], transitive: [] },
  authorization: { narrowing: ["tenant"] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
  args: { elements: [] },
  result: { kind: "string" },
} as const;

function encoded(value: unknown): string {
  const result = encodeTransportValue(value);
  if (!result.ok) throw new Error("fixture must encode");
  return result.encoded;
}

const ENCODED_BINDING = encoded(BINDING);
const ENCODED_ARGS = "karst.server-operation.v1/tuple\n[]";
const ENCODED_RESULT = encoded("result");

let database: TestEngineDatabase;

const portJournal = (port: DatabasePort): JournalPort =>
  createInvocationJournalPg({ database: port, reportSystemFault: () => {} });
const journal = (): JournalPort => portJournal(database.hostPort);

const proofId = (name: string): InvocationId =>
  mintInvocationId(`inv:sqlite:${globalThis.crypto.randomUUID()}:${name}`);

async function acceptAndOpen(port: JournalPort, invocationId: InvocationId): Promise<number> {
  await port.accept({
    invocationId,
    callableId: BINDING.callableId,
    version: BINDING.version,
    encodedBinding: ENCODED_BINDING,
    encodedArgs: ENCODED_ARGS,
  });
  const opened = await port.openAttempt(invocationId);
  if (!opened.ok) throw new Error("fixture attempt did not open");
  return opened.value.fence;
}

const secondConnection = () =>
  openSqliteDatabaseSource({
    projectInstanceId: "test-project",
    path: database.sqlitePath!,
    busyRetryLimitMs: 5_000,
  });

beforeAll(async () => {
  database = await openTestEngineDatabase("sqlite", { hostTables: true });
});

afterAll(async () => {
  await database.close();
});

runJournalContractSuite(journal, {
  corruptCommittedPayload: async (_journal, id: InvocationId) => {
    const { rows } = await database.query(
      `update karst_invocation_journal set "encodedResult" = null
        where "invocationId" = $1 and "committedFence" is not null
        returning "invocationId"`,
      [String(id)],
    );
    return rows.length === 1;
  },
});

describe("the journal under SQLite's write lock", () => {
  it("two terminal drivers on two connections serialize to one success and one refusal", async () => {
    const invocationId = proofId("terminal-race");
    const setup = journal();
    const fence = await acceptAndOpen(setup, invocationId);
    await setup.transactAttempt(invocationId, fence, async () => ({
      kind: "commit",
      encodedResult: ENCODED_RESULT,
    }));
    const other = await secondConnection();
    try {
      const outcome = { kind: "succeeded", encodedResult: ENCODED_RESULT } as const;
      const results = await Promise.all([
        setup.settle(invocationId, outcome),
        portJournal(other.hostPort).settle(invocationId, outcome),
      ]);
      expect(results).toContainEqual({ ok: true, value: outcome });
      expect(results).toContainEqual({ ok: false, reason: "already-settled" });
    } finally {
      other.close();
    }
  });

  it("writes vanish when the connection closes before their one COMMIT", async () => {
    const invocationId = proofId("crash-cut");
    const setup = journal();
    const fence = await acceptAndOpen(setup, invocationId);
    const other = await secondConnection();
    // The attempt is already marked committed in the frame when its result statement arrives.
    const closing = portClosingAt(other.hostPort, '"committedFence" = $2', () => other.close());
    const transacting = portJournal(closing).transactAttempt(invocationId, fence, async () => ({
      kind: "commit",
      encodedResult: ENCODED_RESULT,
    }));
    expect(await transacting).toEqual({ ok: false, reason: "adapter-failure" });
    expect(await setup.recover(invocationId)).toMatchObject({
      phase: "attempting",
      maxFence: fence,
      attempts: [{ fence, status: "open" }],
    });
  });
});

/** A port that runs `close` just before a transaction's statement containing `text`. */
function portClosingAt(port: DatabasePort, text: string, close: () => void): DatabasePort {
  return {
    provider: "sqlite",
    readSnapshot: port.readSnapshot,
    previewSnapshot: port.previewSnapshot,
    readStatement: port.readStatement,
    transaction: (callback) =>
      port.transaction((session) =>
        callback({
          execute: (statement: Parameters<DatabaseSession["execute"]>[0]) => {
            if (statement.sql.includes(text)) close();
            return session.execute(statement);
          },
        } as DatabaseSession),
      ),
  };
}

/** A port whose first read of the open attempts answers none, as if a writer bypassed the guard. */
function portHidingOpenAttempts(port: DatabasePort): DatabasePort {
  let hidden = false;
  return {
    provider: "sqlite",
    readSnapshot: port.readSnapshot,
    previewSnapshot: port.previewSnapshot,
    readStatement: port.readStatement,
    transaction: (callback) =>
      port.transaction((session) =>
        callback({
          execute: (statement: Parameters<DatabaseSession["execute"]>[0]) => {
            if (!hidden && statement.sql.includes("limit 1")) {
              hidden = true;
              return Promise.resolve({ kind: "rows", rows: [] });
            }
            return session.execute(statement);
          },
        } as DatabaseSession),
      ),
  };
}

describe("the one-open-attempt index, which SQLite does not name", () => {
  it("answers attempt-already-open and rolls back the fence bump", async () => {
    const invocationId = proofId("open-conflict");
    const port = journal();
    const fence = await acceptAndOpen(port, invocationId);
    expect(
      await portJournal(portHidingOpenAttempts(database.hostPort)).openAttempt(invocationId),
    ).toEqual({ ok: false, reason: "attempt-already-open" });
    expect(await port.get(invocationId)).toMatchObject({
      maxFence: fence,
      attempts: [{ fence, status: "open" }],
    });
  });

  it("a fence collision with no open attempt stays a failure", async () => {
    const invocationId = proofId("fence-collision");
    const port = journal();
    const fence = await acceptAndOpen(port, invocationId);
    await port.rollbackAttempt(invocationId, fence);
    await database.query(
      `insert into karst_invocation_attempts ("invocationId", "fence", "status")
       values ($1, $2, 'rolled-back')`,
      [String(invocationId), BigInt(fence + 1)],
    );
    expect(await port.openAttempt(invocationId)).toEqual({ ok: false, reason: "adapter-failure" });
    expect(
      await database.query(
        `select "maxFence" from karst_invocation_journal where "invocationId" = $1`,
        [String(invocationId)],
      ),
    ).toEqual({ rows: [{ maxFence: fence }] });
  });
});

describe("the journal's stored values", () => {
  it("admits a result above 8 MiB on the host port, and the application port refuses it", async () => {
    const invocationId = proofId("large-result");
    const port = journal();
    const fence = await acceptAndOpen(port, invocationId);
    const large = encoded("x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1024));
    expect(
      await port.transactAttempt(invocationId, fence, async () => ({
        kind: "commit",
        encodedResult: large,
      })),
    ).toEqual({ ok: true, value: { kind: "committed", encodedResult: large } });
    expect((await port.get(invocationId))?.encodedResult).toBe(large);
    await expect(
      database.port.transaction((session) =>
        session.execute({ sql: "select $1 as value", params: [large], result: "rows" }),
      ),
    ).rejects.toMatchObject({ kind: "statement-limit" });
  });

  it("records who asked for each row: the agent when accepted or claimed so, else the person", async () => {
    const port = journal();
    const agent = proofId("requester-agent");
    const person = proofId("requester-person");
    const claimed = proofId("requester-claimed");
    const identity = {
      callableId: BINDING.callableId,
      version: BINDING.version,
      encodedBinding: ENCODED_BINDING,
      encodedArgs: ENCODED_ARGS,
    };
    await port.accept({ invocationId: agent, ...identity, requester: "agent" });
    await port.accept({ invocationId: person, ...identity });
    expect(
      await port.claimCorrelation!({
        invocationId: claimed,
        token: "0123456789abcdef0123456789abcdef",
        owner: encodeInvocationCorrelationOwner("session:1", 2),
        user: null,
        request: encodeInvocationCorrelationRequest({
          programId: "program:1",
          version: "release:1",
          imageId: "image:1",
          activationId: "activation:1",
          serverReferenceId: "ref:1",
        }),
        ...identity,
        requester: "agent",
      }),
    ).toMatchObject({ state: "accepted" });
    const { rows } = await database.query(
      `select "invocationId", "requester" from karst_invocation_journal
        where "invocationId" in ($1, $2, $3) order by "invocationId"`,
      [String(agent), String(person), String(claimed)],
    );
    expect(Object.fromEntries(rows.map((row) => [row.invocationId, row.requester]))).toEqual({
      [String(agent)]: "agent",
      [String(person)]: "person",
      [String(claimed)]: "agent",
    });
    await expect(
      database.query(
        `update karst_invocation_journal set "requester" = 'robot' where "invocationId" = $1`,
        [String(person)],
      ),
    ).rejects.toMatchObject({ errcode: 275 });
  });

  it("a stored fault that is not JSON reads as a corrupt row", async () => {
    const invocationId = proofId("corrupt-fault");
    const port = journal();
    const fence = await acceptAndOpen(port, invocationId);
    await port.rollbackAttempt(invocationId, fence);
    await database.query(
      `update karst_invocation_journal
          set "phase" = 'settled', "terminalKind" = 'failed', "terminalFence" = $2,
              "terminalFault" = 'not json'
        where "invocationId" = $1`,
      [String(invocationId), BigInt(fence)],
    );
    await expect(port.get(invocationId)).rejects.toBeInstanceOf(InvocationJournalCorruptError);
  });

  it("the tables refuse a row outside the closed phases and terminal shapes", async () => {
    const invocationId = proofId("checks");
    await acceptAndOpen(journal(), invocationId);
    for (const assignment of [
      `"phase" = 'bogus'`,
      `"phase" = 'settled'`,
      `"terminalKind" = 'succeeded'`,
      `"committedFence" = 99`,
    ]) {
      await expect(
        database.query(
          `update karst_invocation_journal set ${assignment} where "invocationId" = $1`,
          [String(invocationId)],
        ),
      ).rejects.toMatchObject({ errcode: 275 });
    }
  });

  it.each(["kept-writes", "outcome-unknown"])(
    "the tables keep %s to an uncommitted row that names its fence and fault",
    async (kind) => {
      const invocationId = proofId(`terminal-${kind}`);
      const port = journal();
      const fence = await acceptAndOpen(port, invocationId);
      const settle = (assignment: string) =>
        database.query(
          `update karst_invocation_journal set "phase" = 'settled', "terminalKind" = '${kind}',
             ${assignment} where "invocationId" = $1`,
          [String(invocationId)],
        );
      await expect(settle(`"terminalFault" = '{}'`)).rejects.toMatchObject({ errcode: 275 });
      await expect(settle(`"terminalFence" = ${fence}`)).rejects.toMatchObject({ errcode: 275 });

      await port.transactAttempt(invocationId, fence, async () => ({
        kind: "commit",
        encodedResult: ENCODED_RESULT,
      }));
      await expect(
        settle(`"terminalFence" = ${fence}, "terminalFault" = '{}'`),
      ).rejects.toMatchObject({ errcode: 275 });
    },
  );
});
