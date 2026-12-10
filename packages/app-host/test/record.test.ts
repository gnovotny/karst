import type { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { renderKarstMetadataDdl } from "@karst/db/shape";
import {
  APPEND_RECORD_SQL,
  REQUEST_RECORD_COLUMNS,
  recordValues,
  serializeOutcome,
  type RequestRecord,
} from "../src/record.js";
import {
  openPostgresTestDatabaseLease,
  type PostgresTestDatabaseLease,
} from "./fixtures/postgres-test-database.js";

function quotedTableName(table: string): string {
  return table
    .split(".")
    .map((part) => `"${part}"`)
    .join(".");
}

/** Quoted column names in declaration order from a `create table … name (...)` block. */
function quotedColumnsInCreateTable(ddl: string, table: string): string[] {
  const names = [table, quotedTableName(table)];
  for (const name of names) {
    const re = new RegExp(
      `create table if not exists ${name.replaceAll(".", "\\.")}\\s*\\(([\\s\\S]*?)\\);`,
    );
    const m = ddl.match(re);
    if (m === null) continue;
    const cols: string[] = [];
    for (const line of m[1]!.split("\n")) {
      if (line.trim().startsWith("constraint")) continue;
      const cm = line.match(/^\s*"([^"]+)" /);
      if (cm !== null) cols.push(cm[1]!);
    }
    return cols;
  }
  throw new Error(`no create table ${table} in DDL`);
}

const rec = (over: Partial<RequestRecord> = {}): RequestRecord => ({
  requestId: "req-1",
  tenantId: "t-1",
  route: "/wtask.insert",
  v: "v1",
  meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
  outcome: "ok",
  argsHash: "deadbeef",
  ...over,
});

// ─────────────────────────────────────────────────────────────────────────────
// Offline — record serialization matches the request_records columns.
// ─────────────────────────────────────────────────────────────────────────────

describe("record serialization ↔ karst.request_records columns (offline)", () => {
  it("recordValues projects in column order, jsonb columns JSON-encoded", () => {
    const substrateTxn = { kind: "pg-lsn", value: "00000000abcd1234" } as const;
    const record = rec({
      pins: { now: 42, prngSeed: "seed", grants: ["grant-a", "grant-b"] },
      substrateTxn,
      outcome: "ok",
      pin: { source: "policy", policyRef: "pp-abc" },
    });
    const values = recordValues(record);

    expect(REQUEST_RECORD_COLUMNS).toEqual([
      "requestId",
      "tenantId",
      "route",
      "v",
      "pins",
      "meters",
      "substrateTxn",
      "outcome",
      "argsHash",
      "pin",
      "capture",
      "tape",
      "args",
    ]);
    expect(values).toEqual([
      "req-1",
      "t-1",
      "/wtask.insert",
      "v1",
      JSON.stringify({ now: 42, prngSeed: "seed", grants: ["grant-a", "grant-b"] }),
      JSON.stringify({ fuelUsed: 0, allocUnits: 0, wallMs: 0 }),
      JSON.stringify(substrateTxn),
      "ok",
      "deadbeef",
      JSON.stringify({ source: "policy", policyRef: "pp-abc" }),
      null, // capture
      null, // tape
      null, // args
    ]);
  });

  it("absent pins / substrateTxn / pin / capture / tape / args serialize to SQL NULL, not the string 'undefined'", () => {
    const values = recordValues(rec());
    expect(values[4]).toBeNull(); // pins
    expect(values[6]).toBeNull(); // substrateTxn
    expect(values[9]).toBeNull(); // pin (provenance — reserved shape)
    expect(values[10]).toBeNull(); // capture (A10 §10.2)
    expect(values[11]).toBeNull(); // tape
    expect(values[12]).toBeNull(); // args
  });

  it("canonical karst metadata DDL declares request_records in REQUEST_RECORD_COLUMNS order", () => {
    const ddl = renderKarstMetadataDdl();
    expect(quotedColumnsInCreateTable(ddl, "karst.request_records")).toEqual([
      ...REQUEST_RECORD_COLUMNS,
    ]);
    expect(ddl).not.toMatch(/alter table/i);
    expect(ddl).not.toMatch(/(?:create|alter)\s+publication/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Offline — outcome is ALWAYS a code, never free prose.
// ─────────────────────────────────────────────────────────────────────────────

describe("outcome codes never carry free prose (offline)", () => {
  const CODE_TOKEN = /^(ok|(rejected|aborted):KST_[A-Z0-9_]+)$/;

  it("every outcome variant serializes to a bare code token", () => {
    expect(serializeOutcome("ok")).toBe("ok");
    expect(serializeOutcome({ rejected: "KST_SERVER_ARGUMENTS_INVALID" })).toBe(
      "rejected:KST_SERVER_ARGUMENTS_INVALID",
    );
    expect(serializeOutcome({ aborted: "KST_REQUEST_RECORD_WRITE_FAILED" })).toBe(
      "aborted:KST_REQUEST_RECORD_WRITE_FAILED",
    );
    for (const o of [
      "ok",
      { rejected: "KST_UNIQUE_FIELD_CONFLICT" },
      { aborted: "KST_WRITE_TARGET_STALE" },
    ] as const) {
      const s = serializeOutcome(o);
      expect(s).toMatch(CODE_TOKEN);
      expect(s).not.toMatch(/\s/); // no whitespace ⇒ no human message could hide here
    }
    expect(recordValues(rec({ outcome: { rejected: "KST_UNIQUE_FIELD_CONFLICT" } }))[7]).toBe(
      "rejected:KST_UNIQUE_FIELD_CONFLICT",
    );
  });
});

describe("karst.request_records — PostgreSQL", () => {
  const run = globalThis.crypto.randomUUID().slice(0, 8);
  let database: PostgresTestDatabaseLease;

  beforeAll(async () => {
    database = await openPostgresTestDatabaseLease();
  });

  afterAll(async () => {
    await database?.close();
  });

  async function connect(): Promise<{ pg: PgClient; end: () => Promise<void> }> {
    const { Client } = await import("pg");
    const client = new Client(database.config);
    await client.connect();
    return { pg: client, end: () => client.end() };
  }

  it("canonical request_records round-trips pin provenance", async () => {
    const { pg, end } = await connect();
    try {
      await pg.query(`drop table if exists karst.request_records`);
      await pg.query(renderKarstMetadataDdl());
      await pg.query(renderKarstMetadataDdl());

      const reqId = `pin-${run}`;
      const request = rec({ requestId: reqId, pin: { source: "default" } });
      await pg.query(APPEND_RECORD_SQL, [...recordValues(request)]);
      const { rows } = await pg.query(
        `select "pin" from karst.request_records where "requestId" = $1`,
        [reqId],
      );
      expect(rows[0]!.pin).toEqual({ source: "default" });
    } finally {
      await end();
    }
  });
});
