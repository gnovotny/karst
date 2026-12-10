import type { PgClient } from "../../src/write-stage.js";
import { renderKarstMetadataDdl } from "@karst/db/shape";

import {
  createPgDatabasePort,
  splitDatabaseSqlStatements,
  type DatabasePort,
  type PgPoolSource,
} from "../../src/database-port.js";
import {
  PROJECT_CHANGE_JOURNAL_INCARNATION,
} from "../../src/physical-database.js";

export function testApplicationDatabasePortForClient(
  client: PgClient,
): DatabasePort {
  return applicationDatabasePortForClient(client);
}

/**
 * Test-only storage port over a scripted client. The client sees the port's lowercase control
 * statements, and a byte parameter as its `\\x` hex text.
 */
export function storageDatabaseForClient(
  client: {
    query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
  },
  contextMode: "node-async-local" | "explicit-browser" = "node-async-local",
): DatabasePort {
  return createPgDatabasePort(
    {
      connect: async () => ({
        query: async (statement, params) => {
          const sql = typeof statement === "string" ? statement : statement.text;
          const values = typeof statement === "string" ? (params ?? []) : statement.values;
          const { rows } = await client.query(sql, values);
          return { rows, rowCount: rows.length };
        },
        release() {},
      }),
    },
    { contextMode, hostWritten: true },
  );
}

/** Create the `karst` metadata tables, such as the request record's, through a port. */
export async function applyKarstMetadataTables(database: DatabasePort): Promise<void> {
  await database.transaction(async (session) => {
    for (const sql of splitDatabaseSqlStatements(renderKarstMetadataDdl())) {
      await session.execute({ sql, params: [], result: "rows" });
    }
  });
}

function synthesizedReturningRow(sql: string, values: readonly unknown[]): Record<string, unknown> | undefined {
  if (!/\breturning\b/i.test(sql)) return undefined;
  if (/"karst"\."request_records"/i.test(sql)) return { requestId: values[0] };
  if (/"karst"\./i.test(sql)) return undefined;
  if (/^\s*insert\b/i.test(sql)) return { id: values[0] };
  if (/^\s*(update|delete)\b/i.test(sql)) return { id: values.at(-1) };
  return undefined;
}

/** Test-only callback transaction vehicle over an existing scripted PgClient. */
export function applicationDatabasePortForClient(client: PgClient): DatabasePort {
  let journalInitialized = false;
  let journalHead = 0;
  const pool: PgPoolSource = {
    async connect() {
      return {
        async query(statement, params) {
          const sql = typeof statement === "string" ? statement : statement.text;
          const values = typeof statement === "string" ? params ?? [] : statement.values;
          const result = await client.query(sql, values);
          let rows: readonly unknown[] = result.rows;
          if (/insert into "karst"\."change_stream_heads"/i.test(sql)) {
            journalInitialized = true;
          } else if (/update "karst"\."change_stream_heads"/i.test(sql)) {
            journalHead += 1;
            rows = [[PROJECT_CHANGE_JOURNAL_INCARNATION, journalHead]];
          } else if (
            /from "karst"\."change_stream_heads"/i.test(sql) &&
            journalInitialized
          ) {
            rows = [[PROJECT_CHANGE_JOURNAL_INCARNATION, journalHead, 0]];
          }
          if (/pg_current_wal_insert_lsn/i.test(sql) && rows.length === 0) {
            rows = [{ lsn: "0/16B62C8" }];
          }
          const returning = rows.length === 0 ? synthesizedReturningRow(sql, values) : undefined;
          if (returning !== undefined) {
            rows = [
              typeof statement !== "string" && statement.rowMode === "array"
                ? /^\s*insert\b/i.test(sql) && !/"karst"\./i.test(sql)
                  ? [...values]
                  : Object.values(returning)
                : returning,
            ];
          }
          if (typeof statement !== "string" && statement.rowMode === "array") {
            rows = rows.map((row) => Array.isArray(row)
              ? row
              : Object.values(row as Record<string, unknown>));
          }
          const write = /^\s*(insert|update|delete)\b/i.test(sql);
          return {
            rows,
            rowCount: write ? (returning === undefined && /\breturning\b/i.test(sql) ? 0 : 1) : rows.length,
          };
        },
        release() {},
      };
    },
  };
  return createPgDatabasePort(pool);
}
