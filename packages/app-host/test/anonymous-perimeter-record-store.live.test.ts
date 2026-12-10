import { renderKarstMetadataDdl } from "@karst/db/shape";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyAnonymousPerimeterDdl,
  PgAnonymousPerimeterRecordStore,
} from "../src/anonymous-perimeter-record-store.js";
import type { AnonymousPerimeterRecord } from "../src/local-anonymous-perimeter.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

describe("anonymous perimeter record durability", () => {
  const requestId = `restart-survival-${process.pid}`;
  let database: PostgresTestDatabase;
  let cleanupPool: Pool;

  beforeAll(async () => {
    database = await openPostgresTestDatabase();
    cleanupPool = database.pool;
    await cleanupPool.query(renderKarstMetadataDdl());
    await applyAnonymousPerimeterDdl(cleanupPool);
    await cleanupPool.query(
      `delete from karst.anonymous_perimeter_records where "requestId" = $1`,
      [requestId],
    );
  });

  afterAll(async () => {
    await cleanupPool.query(
      `delete from karst.anonymous_perimeter_records where "requestId" = $1`,
      [requestId],
    );
    await database.close();
  });

  it("refuses boot when an existing record table lacks the named checks", async () => {
    const client = await cleanupPool.connect();
    await client.query("begin");
    try {
      await client.query("drop table karst.anonymous_perimeter_records cascade");
      await client.query(`
        create table karst.anonymous_perimeter_records (
          "sequence" bigserial primary key,
          "requestId" text not null,
          "tenantId" text not null,
          "route" text not null,
          "v" text,
          "cause" jsonb,
          "context" jsonb
        )
      `);

      await expect(applyAnonymousPerimeterDdl(client)).rejects.toMatchObject({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "route-separation",
            reason: "record-sink-failed",
          },
        },
      });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("refuses boot when the named record checks have vacuous expressions", async () => {
    const client = await cleanupPool.connect();
    await client.query("begin");
    try {
      await client.query("drop table karst.anonymous_perimeter_records cascade");
      await client.query(`
        create table karst.anonymous_perimeter_records (
          "sequence" bigserial primary key,
          "requestId" text not null,
          "tenantId" text not null,
          "route" text not null,
          "v" text,
          "cause" jsonb,
          "context" jsonb,
          constraint "anonymous_perimeter_records_one_payload"
            check (true),
          constraint "anonymous_perimeter_context_has_version"
            check (true)
        )
      `);

      await expect(applyAnonymousPerimeterDdl(client)).rejects.toMatchObject({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "route-separation",
            reason: "record-sink-failed",
          },
        },
      });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("enforces payload exclusivity and context versioning in Postgres", async () => {
    const client = await cleanupPool.connect();
    await client.query("begin");
    try {
      await client.query("drop table karst.anonymous_perimeter_records cascade");
      await applyAnonymousPerimeterDdl(client);
      const store = new PgAnonymousPerimeterRecordStore(client);
      const rejected = [
        {
          record: {
            requestId: "constraint-behaviour-dual",
            tenantId: "anonymous-record-constraints",
            route: "",
            v: "b3:served",
            cause: { code: "dual" },
            context: { localAppId: "local-app:constraints" },
          },
          constraint: "anonymous_perimeter_records_one_payload",
        },
        {
          record: {
            requestId: "constraint-behaviour-context-no-v",
            tenantId: "anonymous-record-constraints",
            route: "",
            context: { localAppId: "local-app:constraints" },
          },
          constraint: "anonymous_perimeter_context_has_version",
        },
        {
          record: {
            requestId: "constraint-behaviour-both-null",
            tenantId: "anonymous-record-constraints",
            route: "",
          },
          constraint: "anonymous_perimeter_records_one_payload",
        },
      ] as const;
      for (const { record, constraint } of rejected) {
        await client.query("savepoint rejected_record");
        await expect(
          store.append(record as unknown as AnonymousPerimeterRecord),
        ).rejects.toMatchObject({
          code: "23514",
          constraint,
        });
        await client.query("rollback to savepoint rejected_record");
      }

      const acceptedRequestId = "constraint-behaviour-cause-null-v";
      await store.append({
        requestId: acceptedRequestId,
        tenantId: "anonymous-record-constraints",
        route: "",
        cause: {
          code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: {
              phase: "route-separation",
              reason: "pre-ready",
            },
          },
        },
      });
      const result = await client.query<{ v: string | null }>(
        `select "v" from karst.anonymous_perimeter_records
          where "requestId" = $1`,
        [acceptedRequestId],
      );
      expect(result.rows).toEqual([{ v: null }]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("survives a writer restart and is read back from Postgres", async () => {
    const writer = new Pool(database.config);
    const cause = {
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "pre-ready",
        },
      },
    } as const;
    await new PgAnonymousPerimeterRecordStore(writer).append({
      requestId,
      tenantId: "anonymous-record-restart",
      route: "",
      cause,
    });
    await writer.end();

    const restartedReader = new Pool(database.config);
    try {
      const result = await restartedReader.query<{
        requestId: string;
        tenantId: string;
        route: string;
        v: string | null;
        cause: unknown;
        context: unknown;
      }>(
        `select "requestId", "tenantId", "route", "v", "cause", "context"
           from karst.anonymous_perimeter_records
          where "requestId" = $1`,
        [requestId],
      );
      expect(result.rows).toEqual([
        {
          requestId,
          tenantId: "anonymous-record-restart",
          route: "",
          v: null,
          cause,
          context: null,
        },
      ]);
    } finally {
      await restartedReader.end();
    }
  });
});
