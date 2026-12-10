import { projectShape } from "@karst/db/shape";
import { describe, expect, it } from "vitest";

import type { DatabasePort } from "../../src/database-port.js";
import {
  createShapePhysicalDatabaseBinder,
  type ShapePhysicalDatabaseBinder,
} from "../../src/physical-database.js";

export interface ShapePhysicalDatabaseContractFixture {
  readonly port: DatabasePort;
  readonly binder: ShapePhysicalDatabaseBinder;
  readonly entity: string;
  /** The kind of the transaction identity this engine reports. Postgres when absent. */
  readonly transactionKind?: string;
  readonly readRegistry: (
    entity: string,
  ) => Promise<readonly Record<string, unknown>[]>;
}

export function runShapePhysicalDatabaseContract(
  name: string,
  make: () => Promise<ShapePhysicalDatabaseContractFixture>,
): void {
  describe(name, () => {
    it("returns one frozen shape-only activation facet", async () => {
      const fixture = await make();
      await fixture.port.transaction(async (session) => {
        const shape = await fixture.binder.bind(session);
        expect(Object.isFrozen(shape)).toBe(true);
        expect(Object.isFrozen(shape.activation)).toBe(true);
        expect(Object.isFrozen(shape.maintenance)).toBe(true);
        expect(Object.isFrozen(shape.catalog)).toBe(true);
        expect(Object.isFrozen(shape.cleanup)).toBe(true);
        expect(Object.isFrozen(shape.changeJournal)).toBe(true);
        expect(Object.keys(shape).sort()).toEqual([
          "activation",
          "catalog",
          "changeJournal",
          "cleanup",
          "maintenance",
        ]);
        expect(Object.keys(shape.activation).sort()).toEqual([
          "applyCompatibleTransition",
          "currentTransactionIdentity",
          "exactAcceptedActivation",
          "latestAcceptedActivation",
          "lockTransition",
          "recordShapeRegistry",
          "recordUnchangedSuccessorActivation",
          "recordVersionActivation",
          "validateShapeOrdinals",
        ]);
        expect(Object.keys(shape.maintenance).sort()).toEqual([
          "canonicalDatabaseKind",
          "convergeBlobGuards",
          "establishKarstSchema",
          "reconcileCanonicalProjection",
        ]);
        expect(Object.keys(shape.catalog).sort()).toEqual([
          "assessMisfits",
          "countUnstamped",
          "readCurrentShapeRoster",
          "readEntityRegistries",
          "readEntityRegistry",
          "readRetainedEntities",
          "readRetainedFields",
        ]);
        expect(Object.keys(shape.cleanup).sort()).toEqual([
          "complete",
          "completed",
          "dropRemoved",
          "inspect",
          "list",
          "pendingRemoved",
        ]);
        expect(Object.keys(shape.changeJournal)).toEqual(["appendRecordedChangeFacts"]);
        expect("insertEntity" in shape).toBe(false);
        expect("execute" in shape).toBe(false);
        expect("query" in shape).toBe(false);
        expect("begin" in shape).toBe(false);
      });
    });

    it("commits registry work and exclusively claims the callback session", async () => {
      const fixture = await make();
      await fixture.port.transaction(async (session) => {
        const shape = await fixture.binder.bind(session);
        await shape.activation.recordShapeRegistry({
          entity: fixture.entity,
          ordinal: 1,
          contentId: "shape-contract",
        });
        await expect(shape.activation.currentTransactionIdentity()).resolves.toMatchObject({
          kind: fixture.transactionKind ?? "pg-lsn",
        });
        await expect(fixture.binder.bind(session)).rejects.toMatchObject({
          code: "KST_DATABASE_EXECUTION_FAILED",
          repair: { params: { phase: "session-scope", reason: "session-refusal" } },
        });
      });
      await expect(fixture.readRegistry(fixture.entity)).resolves.toEqual([
        { entity: fixture.entity, contentId: "shape-contract" },
      ]);
    });

    it("rolls registry work back and refuses use after settlement", async () => {
      const fixture = await make();
      let escaped!: Awaited<ReturnType<typeof fixture.binder.bind>>;
      await expect(fixture.port.transaction(async (session) => {
        escaped = await fixture.binder.bind(session);
        await escaped.activation.recordShapeRegistry({
          entity: fixture.entity,
          ordinal: 1,
          contentId: "rolled-back-shape",
        });
        throw new Error("shape refusal");
      })).rejects.toThrow("shape refusal");
      await expect(fixture.readRegistry(fixture.entity)).resolves.toEqual([]);
      await expect(escaped.activation.currentTransactionIdentity()).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { phase: "session-scope", reason: "session-refusal" } },
      });
    });

    it("refuses a structural clone of a canonical projection", () => {
      const projection = projectShape([]);
      expect(() => createShapePhysicalDatabaseBinder({ ...projection }, async () => {}))
        .toThrowError(expect.objectContaining({
          code: "KST_DATABASE_EXECUTION_FAILED",
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "bind", reason: "vehicle-failure" }),
          }),
        }));
    });
  });
}
