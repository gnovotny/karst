import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

import { encodeTransportValue } from "@karst/server-operation";
import {
  createMemoryJournal,
  mintInvocationId,
  systemFault4723,
  type JournalCorrelationClaim,
  type JournalPort,
} from "@karst/server-operation/host";

import {
  encodeInvocationCorrelationOwner,
  encodeInvocationCorrelationRequest,
  invocationCorrelationDigest,
} from "../src/invocation-correlation.js";
import { createPGliteDatabasePort, createPgDatabasePort } from "../src/database-port.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const CONTRACT = {
  callableId: "op.correlated",
  version: "1",
  meaning: "correlated action",
  effects: { direct: ["store.write"], transitive: [] },
  authorization: { narrowing: ["tenant"] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
  args: { elements: [] },
  result: { kind: "boolean" },
} as const;
const binding = encodeTransportValue(CONTRACT);
if (!binding.ok) throw new Error("correlation fixture binding");
const encodedBinding = binding.encoded;
const encodedArgs = "karst.server-operation.v1/tuple\n[]";
const result = encodeTransportValue(true);
if (!result.ok) throw new Error("correlation fixture result");

function claim(token: string, id: string): JournalCorrelationClaim {
  return {
    token,
    invocationId: mintInvocationId(id),
    owner: encodeInvocationCorrelationOwner("session:1", 2),
    user: null,
    request: encodeInvocationCorrelationRequest({
      programId: "program:1",
      version: "release:1",
      imageId: "image:1",
      activationId: "activation:1",
      serverReferenceId: "ref:1",
    }),
    callableId: CONTRACT.callableId,
    version: CONTRACT.version,
    encodedBinding,
    encodedArgs,
  };
}

describe("durable invocation correlation", () => {
  let postgres: PostgresTestDatabase | undefined;
  let pglite: PGlite | undefined;
  let directory: string | undefined;
  afterEach(async () => {
    await postgres?.close();
    await pglite?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
    postgres = undefined;
    pglite = undefined;
    directory = undefined;
  });

  it("atomically joins concurrent claims across PostgreSQL connections and preserves one commit", async () => {
    postgres = await openPostgresTestDatabase({ max: 4 });
    await postgres.exec("create schema if not exists karst");
    await postgres.exec(INVOCATION_JOURNAL_DDL);
    await postgres.exec(INVOCATION_JOURNAL_DDL);
    const database = postgres;
    const journal = () =>
      createInvocationJournalPg({
        database: createPgDatabasePort(database.pool),
        reportSystemFault() {},
      });
    const token = "0123456789abcdef0123456789abcdef";
    const first = claim(token, "inv:first");
    const second = claim(token, "inv:second");
    const { invocationId: _ignored, ...originalRequest } = second;
    const [a, b] = await Promise.all([
      journal().claimCorrelation!(first),
      journal().claimCorrelation!(second),
    ]);
    expect([a.state, b.state].sort()).toEqual(["accepted", "joined"]);
    const winner = a.state === "accepted" ? first : second;
    expect(a).toMatchObject({ invocationId: winner.invocationId });
    expect(b).toMatchObject({ invocationId: winner.invocationId });
    expect(
      await database.query("select count(*)::int as n from karst.invocation_journal"),
    ).toMatchObject({ rows: [{ n: 1 }] });

    const port = journal();
    expect(
      await port.claimCorrelation!({
        ...second,
        owner: encodeInvocationCorrelationOwner("session:1", 3),
      }),
    ).toEqual({ state: "refused" });
    expect(
      await port.resolveCorrelation!({
        ...originalRequest,
        request: encodeInvocationCorrelationRequest({
          programId: "program:1",
          version: "release:2",
          imageId: "image:1",
          activationId: "activation:1",
          serverReferenceId: "ref:1",
        }),
      }),
    ).toEqual({ state: "refused" });
    const fence = await port.openAttempt(winner.invocationId);
    expect(fence).toEqual({ ok: true, value: { fence: 1 } });
    expect(
      await port.transactAttempt(winner.invocationId, 1, async () => ({
        kind: "commit",
        encodedResult: result.encoded,
      })),
    ).toMatchObject({ ok: true, value: { kind: "committed" } });
    expect(await port.openAttempt(winner.invocationId)).toEqual({
      ok: false,
      reason: "already-committed",
    });
    expect(await journal().resolveCorrelation!(originalRequest)).toEqual({
      state: "committed",
      invocationId: winner.invocationId,
    });
    expect(
      await port.settle(winner.invocationId, { kind: "succeeded", encodedResult: result.encoded }),
    ).toMatchObject({ ok: true });
    expect(await journal().resolveCorrelation!(originalRequest)).toEqual({
      state: "terminal",
      invocationId: winner.invocationId,
    });
  });

  it("binds a token to its user: anyone else finds nothing, and the claim stays its user's", async () => {
    postgres = await openPostgresTestDatabase({ max: 2 });
    await postgres.exec("create schema if not exists karst");
    await postgres.exec(INVOCATION_JOURNAL_DDL);
    const journals: readonly (readonly [string, JournalPort])[] = [
      ["memory", createMemoryJournal()],
      [
        "postgres",
        createInvocationJournalPg({
          database: createPgDatabasePort(postgres.pool),
          reportSystemFault() {},
        }),
      ],
    ];
    for (const [name, port] of journals) {
      const token = name === "memory" ? "a".repeat(32) : "b".repeat(32);
      const ada = { ...claim(token, `inv:${name}:ada`), user: "user:ada" };
      const { invocationId, ...adaRequest } = ada;
      expect(await port.claimCorrelation!(ada), name).toEqual({ state: "accepted", invocationId });
      for (const user of ["user:bob", null]) {
        expect(
          await port.claimCorrelation!({ ...claim(token, `inv:${name}:other`), user }),
          name,
        ).toEqual({ state: "unknown" });
        expect(await port.resolveCorrelation!({ ...adaRequest, user }), name).toEqual({
          state: "unknown",
        });
      }
      expect(await port.claimCorrelation!(ada), name).toEqual({ state: "joined", invocationId });
      // A signed-out claim is one user too: a user cannot take it over, and it stays claimable.
      const anonymousToken = name === "memory" ? "c".repeat(32) : "d".repeat(32);
      const signedOut = claim(anonymousToken, `inv:${name}:signed-out`);
      expect((await port.claimCorrelation!(signedOut)).state, name).toBe("accepted");
      expect(await port.claimCorrelation!({ ...signedOut, user: "user:ada" }), name).toEqual({
        state: "unknown",
      });
      expect((await port.claimCorrelation!(signedOut)).state, name).toBe("joined");
    }
    expect(
      await postgres.query(
        `select "invocationId", correlation_user from karst.invocation_journal order by 1`,
      ),
    ).toMatchObject({
      rows: [
        { invocationId: "inv:postgres:ada", correlation_user: "user:ada" },
        { invocationId: "inv:postgres:signed-out", correlation_user: null },
      ],
    });
  });

  it("reopens PGlite with the original claim and leaves uncorrelated rows unchanged", async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-correlation-"));
    pglite = new PGlite(directory);
    await pglite.exec("create schema if not exists karst");
    await pglite.exec("create table public.correlation_domain (id text primary key)");
    await pglite.query("insert into public.correlation_domain (id) values ('retained')");
    await pglite.exec(INVOCATION_JOURNAL_DDL);
    await pglite.query(
      `insert into karst.invocation_journal
      ("invocationId", "callableId", "version", "encodedBinding", "encodedArgs", "phase", "maxFence",
       "requester")
      values ($1, $2, $3, $4, $5, 'accepted', 0, 'person')`,
      ["inv:legacy", CONTRACT.callableId, CONTRACT.version, encodedBinding, encodedArgs],
    );
    const first = claim("fedcba9876543210fedcba9876543210", "inv:pglite");
    const { invocationId: _ignored, ...originalRequest } = first;
    const makePort = () =>
      createInvocationJournalPg({
        database: createPGliteDatabasePort(pglite!),
        reportSystemFault() {},
      });
    const port = makePort();
    expect(await port.claimCorrelation!({ ...first, token: "bad" })).toEqual({
      state: "invalid-value",
    });
    expect(await port.get(mintInvocationId("inv:legacy"))).toMatchObject({ phase: "accepted" });
    expect(await port.claimCorrelation!(first)).toEqual({
      state: "accepted",
      invocationId: first.invocationId,
    });
    await pglite.close();
    pglite = new PGlite(directory);
    await pglite.exec(INVOCATION_JOURNAL_DDL);
    expect(await makePort().resolveCorrelation!(originalRequest)).toEqual({
      state: "joined",
      invocationId: first.invocationId,
    });
    expect(
      await makePort().resolveCorrelation!({
        ...originalRequest,
        owner: encodeInvocationCorrelationOwner("session:1", 3),
      }),
    ).toEqual({ state: "refused" });
    expect(
      await makePort().resolveCorrelation!({
        ...originalRequest,
        token: "00000000000000000000000000000000",
      }),
    ).toEqual({ state: "unknown" });
    const reopened = makePort();
    expect(await reopened.openAttempt(first.invocationId)).toEqual({
      ok: true,
      value: { fence: 1 },
    });
    expect(await reopened.rollbackAttempt(first.invocationId, 1)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(
      await reopened.settle(first.invocationId, {
        kind: "failed",
        fence: 1,
        fault: systemFault4723({ phase: "attempt", invocationId: first.invocationId, fence: 1 }),
      }),
    ).toMatchObject({ ok: true });
    expect(await makePort().resolveCorrelation!(originalRequest)).toEqual({
      state: "terminal",
      invocationId: first.invocationId,
    });
    const old = await pglite.query<{ correlation_digest: string | null }>(
      `select correlation_digest from karst.invocation_journal where "invocationId" = 'inv:legacy'`,
    );
    expect(old.rows).toEqual([{ correlation_digest: null }]);
    expect((await pglite.query("select id from public.correlation_domain")).rows).toEqual([
      { id: "retained" },
    ]);
    expect(invocationCorrelationDigest(first.token)).toMatch(/^[0-9a-f]{64}$/);
  });
});
