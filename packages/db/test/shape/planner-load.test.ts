import { describe, expect, it, vi } from "vitest";
import type { EntityStatement } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";

const task: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: { title: { type: { kind: "string" } } },
};

/** Counts `@karst/crypto/work` reports while `run` runs. */
async function counting(run: (loads: (name: string) => number) => Promise<void>): Promise<void> {
  const counts = new Map<string, number>();
  const sink = globalThis as { __karstWorkSinkV1?: unknown };
  sink.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await run((name) => counts.get(name) ?? 0);
  } finally {
    delete sink.__karstWorkSinkV1;
  }
}

/** A first SQLite transition's DDL, in a fresh module instance (a new host process). */
async function firstSqliteDdl(
  warm?: (generation: typeof import("../../src/shape/generation")) => Promise<void>,
) {
  const generation = await import("../../src/shape/generation");
  const { compatibleTransitionDetails } = await import("../../src/shape/compatible-transition");
  await warm?.(generation);
  const target = projectShape([task]);
  const { packet } = await generation.emitShapeTransition([], [], [], target, [], [], "sqlite");
  return compatibleTransitionDetails(packet, target)?.ddl;
}

describe("shape planner load", () => {
  it("loads each engine's planner once: a warm load is the one a later transition uses", async () => {
    // A fresh module instance stands for a new host process: no planner is loaded yet.
    vi.resetModules();
    await counting(async (loads) => {
      const generation = await import("@karst/db/shape/generation");
      await generation.warmShapePlanner("postgres");
      expect(loads("db.shape.planner-loads")).toBe(1);
      const { packet } = await generation.emitShapeTransition([], [], [], projectShape([task]));
      expect(packet).toBeDefined();
      await generation.warmShapePlanner("postgres");
      expect(loads("db.shape.planner-loads")).toBe(1);
    });
  });

  it("warms SQLite's Kit only when asked, and the first SQLite transition uses that load", async () => {
    vi.resetModules();
    await counting(async (loads) => {
      const generation = await import("../../src/shape/generation");
      // The restart's idle warm: the planner module alone.
      await generation.warmShapePlanner("sqlite");
      expect(loads("db.shape.planner-loads")).toBe(1);
      expect(loads("db.shape.sqlite-kit-loads")).toBe(0);
      // The attach's warm.
      await generation.warmShapePlanner("sqlite", { kit: true });
      expect(loads("db.shape.planner-loads")).toBe(1);
      expect(loads("db.shape.sqlite-kit-loads")).toBe(1);
      const ddl = await firstSqliteDdl();
      expect(ddl?.join("\n")).toContain('CREATE TABLE "task"');
      expect(loads("db.shape.planner-loads")).toBe(1);
      expect(loads("db.shape.sqlite-kit-loads")).toBe(1);
    });
  });

  it("a failed warm changes nothing: the first SQLite transition loads Kit again and plans as without it", async () => {
    vi.resetModules();
    const cold = await firstSqliteDdl();
    vi.resetModules();
    let failures = 0;
    vi.doMock("drizzle-kit/payload/sqlite", async (importOriginal) => {
      if (failures++ === 0) throw new Error("Kit failed to load");
      return importOriginal();
    });
    try {
      await counting(async (loads) => {
        const warmed = await firstSqliteDdl(async (generation) => {
          await expect(generation.warmShapePlanner("sqlite", { kit: true })).rejects.toThrow();
        });
        expect(warmed).toEqual(cold);
        expect(loads("db.shape.sqlite-kit-loads")).toBe(2);
      });
    } finally {
      vi.doUnmock("drizzle-kit/payload/sqlite");
      vi.resetModules();
    }
  });
});
