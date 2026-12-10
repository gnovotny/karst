import type { ShapeProjection } from "@karst/db/shape";

import type { ApplicationTransaction } from "./application-transaction.js";
import type { ApplicationWriteStage } from "./application-write-stage.js";
import {
  readAuthorizedModulePacket,
  type AuthorizedModulePacket,
  type ModuleDatabaseAuthority,
  type ModuleDatabaseQueryCall,
} from "./module-database.js";
import type { WriteOpSpec } from "./write-set.js";

function stageFault(detail: string): Error {
  return Object.assign(new Error(`module database staging failed: ${detail}`), {
    code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
    fault: "system" as const,
  });
}

function insertSpec(
  entity: string,
  row: {
    readonly values: Readonly<Record<string, unknown>>;
    readonly rawValues?: Readonly<Record<string, unknown>>;
  },
  returning: readonly string[],
): WriteOpSpec {
  const rowId = row.values.id;
  const rawValues = row.rawValues;
  if (typeof rowId !== "string" || rawValues === undefined) {
    throw stageFault("prepared insert identity is absent");
  }
  const { id: _authoredId, ...values } = rawValues;
  return { entity, op: "insert", targetId: rowId, values, returning };
}

/** One request-local adapter. Selects retain the accounted packet path; exact writes use the application row stage. */
export function stagedModuleDatabaseQuery(input: {
  readonly transaction: ApplicationTransaction;
  readonly authority: ModuleDatabaseAuthority;
  readonly projection: ShapeProjection;
  readonly writeStage: Pick<ApplicationWriteStage, "writeRowsIn">;
}): ModuleDatabaseQueryCall {
  const { operationSavepoint, transactionAborted } = input.transaction.project;
  const query = async (packet: AuthorizedModulePacket) => {
    const state = readAuthorizedModulePacket(packet, input.authority);
    if (state === undefined) throw stageFault("packet authority is absent");
    const operation = state.operation;
    if (operation.kind === "select" || operation.kind === "raw") {
      const execute = input.transaction.project.executeAuthorized;
      if (execute === undefined) throw stageFault("accounted query adapter is absent");
      return execute(packet);
    }
    const returning = Object.entries(operation.returning ?? {});
    const view = input.projection.entities.find((entity) => entity.entity === operation.entity);
    if (view === undefined) throw stageFault("entity projection is absent");
    const columns = new Set(view.columns.map((column) => column.name));
    if (returning.some(([, column]) => !columns.has(column))) {
      throw stageFault("returning column has no staged projection");
    }
    const returned = returning.map(([, column]) => column);
    let specs: readonly WriteOpSpec[];
    if (operation.kind === "insert") {
      specs = [insertSpec(operation.entity, operation, returned)];
    } else if (operation.kind === "insert-rows") {
      // One row op per authored row, in order, inside the caller's transaction.
      specs = operation.rows.map((row) => insertSpec(operation.entity, row, returned));
    } else if (operation.kind === "update") {
      if (operation.targetId === undefined) throw stageFault("update target is not exact");
      specs = [
        {
          entity: operation.entity,
          op: "update",
          targetId: operation.targetId,
          values: operation.values,
          ...(operation.guard === undefined ? {} : { guard: operation.guard }),
          ...(operation.increments === undefined ? {} : { increments: operation.increments }),
          returning: returned,
        },
      ];
    } else {
      specs = [
        {
          entity: operation.entity,
          op: "delete",
          targetId: operation.targetId,
          values: {},
          ...(operation.guard === undefined ? {} : { guard: operation.guard }),
          returning: returned,
        },
      ];
    }
    const results = await input.writeStage.writeRowsIn(input.transaction, specs);
    if (operation.returning === undefined) return [];
    let stagedRows: readonly (Readonly<Record<string, unknown>> | undefined)[];
    if (operation.kind === "insert-rows") {
      if (results.length !== specs.length || results.some((result) => result.affectedRows !== 1)) {
        throw stageFault("staged insert rows are incomplete");
      }
      stagedRows = results.map((result) => result.rows[0]);
    } else {
      const result = results[0];
      if (result === undefined || result.affectedRows === 0) return [];
      stagedRows = [result.rows[0]];
    }
    return stagedRows.map((row) => {
      if (row === undefined) throw stageFault("staged write returned no row");
      const values = returning.map(([alias, column]) => {
        if (!Object.hasOwn(row, column)) {
          throw stageFault("returning column has no staged projection");
        }
        return [alias, row[column]] as const;
      });
      return state.method === "all" ? values.map(([, value]) => value) : Object.fromEntries(values);
    });
  };
  return Object.assign(
    query,
    operationSavepoint === undefined ? {} : { operationSavepoint },
    transactionAborted === undefined ? {} : { transactionAborted },
  );
}
