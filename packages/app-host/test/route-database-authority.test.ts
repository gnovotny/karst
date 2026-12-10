import { expect, test } from "vitest";
import { OPEN_AUTHORITY_EDGES, type EffectEdge } from "@karst/nf-effects";
import type { RouteEntry } from "../src/artifact.js";
import {
  routeMayWriteDatabase,
  routeReadsInPreview,
  routeShapeEntities,
  routeUsesDatabase,
  routeWritesNothing,
} from "../src/route-database-authority.js";

const tables = { "public.tasks": "Task" };
function route(effects: readonly EffectEdge[], kind: "module" | "nf" = "module"): RouteEntry {
  return {
    path: "run",
    handler:
      kind === "module"
        ? { kind, module: "app.js", export: "run", id: "run" }
        : { kind, partitionId: "partition", entryId: "entry", id: "run" },
    envelope: { name: "run", effects },
    capabilityImports: [],
  };
}

test("only compiled admitted DB effects select the DB port without lexical bindings", () => {
  for (const subject of ["Task", "Task.title", "db.*"]) {
    for (const kind of ["reads", "writes"] as const) {
      const effects = [{ kind, subject, tier: "exact" as const }];
      expect(routeUsesDatabase(route(effects), tables)).toBe(true);
      expect(routeUsesDatabase(route(effects, "nf"), tables)).toBe(false);
    }
  }
  for (const effect of [
    { kind: "calls", subject: "Task" },
    { kind: "reads", subject: "Missing" },
    { kind: "writes", subject: "storage" },
    { kind: "reads", subject: "ctx.me" },
    { kind: "reads", subject: "env.SECRET" },
  ] as const)
    expect(routeUsesDatabase(route([{ ...effect, tier: "exact" }]), tables)).toBe(false);
  expect(
    routeUsesDatabase(route([{ kind: "reads", subject: "Task", tier: "exact" }]), undefined),
  ).toBe(false);
  expect(
    routeUsesDatabase(
      { ...route([], "nf"), capabilityImports: [{ local: "db", path: ["db"] }] },
      tables,
    ),
  ).toBe(true);
});

test("the open authority (effects analysis off) may write every selected table, prepared eagerly", () => {
  const both = { "public.tasks": "Task", "public.notes": "Note" };
  expect(routeUsesDatabase(route(OPEN_AUTHORITY_EDGES), both)).toBe(true);
  expect(routeMayWriteDatabase(route(OPEN_AUTHORITY_EDGES), both)).toBe(true);
  expect(routeShapeEntities(route(OPEN_AUTHORITY_EDGES), both)).toEqual(["Note", "Task"]);
});

test("a server preview reads through its views only for a route that reads project data and writes none", () => {
  const read = { kind: "reads", subject: "Task", tier: "exact" } as const;
  const on = { serverTableEntities: tables };
  expect(routeReadsInPreview(route([read]), on)).toBe(true);
  expect(
    routeReadsInPreview(route([{ kind: "reads", subject: "storage", tier: "exact" }]), on),
  ).toBe(true);
  // Module state is no project data.
  expect(
    routeReadsInPreview(
      route([read, { kind: "writes", subject: "module:cache", tier: "exact" }]),
      on,
    ),
  ).toBe(true);
  for (const subject of ["Task", "Task.title", "db.*", "storage", "storage.*", "ctx.*"])
    expect(routeReadsInPreview(route([read, { kind: "writes", subject, tier: "exact" }]), on)).toBe(
      false,
    );
  // An upload grant refuses KST_PREVIEW_BLOCKS_UPLOAD_GRANT on the binding's path.
  expect(
    routeReadsInPreview(
      route([read, { kind: "calls", subject: "storage.grantUpload", tier: "exact" }]),
      on,
    ),
  ).toBe(false);
  // No data use: nothing to read in a preview transaction.
  expect(
    routeReadsInPreview(route([{ kind: "reads", subject: "ctx.me", tier: "exact" }]), on),
  ).toBe(false);
  // Effects analysis off gives every route every capability, whatever its edges say.
  expect(routeReadsInPreview(route([read]), { ...on, effectsAnalysis: false })).toBe(false);
  expect(routeReadsInPreview(route(OPEN_AUTHORITY_EDGES), on)).toBe(false);
});

test("a partial component preview runs a route that writes nothing, data read or not", () => {
  const on = {};
  for (const effects of [
    [],
    [{ kind: "reads", subject: "ctx.me", tier: "exact" }],
    [{ kind: "reads", subject: "Task", tier: "exact" }],
    [{ kind: "writes", subject: "module:cache", tier: "exact" }],
  ] as const)
    expect(routeWritesNothing(route(effects), on)).toBe(true);
  for (const effect of [
    { kind: "writes", subject: "Task", tier: "exact" },
    { kind: "writes", subject: "storage", tier: "exact" },
    { kind: "calls", subject: "storage.grantUpload", tier: "exact" },
  ] as const)
    expect(routeWritesNothing(route([effect]), on)).toBe(false);
  expect(routeWritesNothing(route([]), { effectsAnalysis: false })).toBe(false);
});
