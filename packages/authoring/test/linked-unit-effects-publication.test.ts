/**
 * The partitioned publisher's per-unit linked effects: unit summaries carry exported signatures,
 * a republish re-analyzes nothing, and a signature-preserving callee edit keeps the caller unit.
 */
import { describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { admittedNfClaimOwnerV1 } from "@karst/nf-interpreter";
import { recordEffectsClaimOwnerV1, sameLinkedUnitEffectsV1 } from "@karst/nf-effects";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  buildPartitionedVersionArtifact,
  partitionedArtifactLinkedOwnerSelectionV1,
  BOUNDED_SERVER_NF_PROFILE as PROFILE,
} from "../src/publish.js";
import { serverOperationProgramIdV1 } from "../src/server-operation-artifact.js";
import { deriveColdSemanticProject, deriveProject } from "../src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";

const E = new TextEncoder();
/** Every derivation and publication here runs effects analysis. */
const ANALYSIS_ON = DEFAULT_ADMISSION_CONFIGURATION_V1;

describe("per-unit linked effects from the publisher", () => {
  const sources = (bump: string) => [
    { path: "app/main.tsx", source: "export function App() { return null; }" },
    {
      path: "app/a.ts",
      source:
        '"use server"; "use interpreter"; import { bump } from "./b"; export async function a(): Promise<number> { return bump(); }',
    },
    {
      path: "app/b.ts",
      source: `"use interpreter"; let hits = 0; export function bump(): number { ${bump} return hits; }`,
    },
  ];
  const build = async (project: Awaited<ReturnType<typeof deriveProject>>) => {
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "per-unit-effects",
      profile: PROFILE,
      admissionConfiguration: ANALYSIS_ON,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        serverOperations: project.serverOperations,
      },
    });
    const selection = partitionedArtifactLinkedOwnerSelectionV1(artifact)!;
    if (selection.nf === null) throw new Error("interpreted fixture has no linked selection");
    return { selection, units: recordEffectsClaimOwnerV1(selection.effects)!.units };
  };
  const derive = async (bump: string) => {
    const rows = sources(bump);
    const semantic = await deriveColdSemanticProject(rows, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    return deriveProject(rows, {
      routing: undefined,
      artifactPins: {
        programId: serverOperationProgramIdV1(semantic),
        activationId: hashCanonicalId("b3:", E.encode("per-unit-effects")),
      },
      effectsAnalysis: true,
    });
  };
  const WRITE = { kind: "writes", subject: "module:hits", tier: "exact" };

  test("server unit summaries carry exported signatures, including callee units' effects", async () => {
    const { selection, units } = await build(await derive("hits += 1;"));
    const unitOf = (path: string) => selection.nf!.prepared!.units.get(path)!.unit;
    expect(units.get("app/a.ts")!.reads).toEqual(["app/b.ts"]);
    expect(units.get("app/a.ts")!.entries[0]!.effective.effects).toContainEqual(WRITE);
    for (const path of ["app/a.ts", "app/b.ts"]) {
      expect(unitOf(path).summary.effects).toEqual(units.get(path)!.exported);
      expect(unitOf(path).summary.effects.length).toBeGreaterThan(0);
    }
    expect(unitOf("app/a.ts").summary.effects[0]!.signature).toMatchObject({
      effects: expect.arrayContaining([WRITE]),
    });
  }, 60_000);

  test("a republish of the same project re-analyzes no unit and keeps every unit's rows object", async () => {
    const project = await derive("hits += 1;");
    const first = await build(project);
    const counts = new Map<string, number>();
    const globals = globalThis as { __karstWorkSinkV1?: unknown };
    globals.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let second: Awaited<ReturnType<typeof build>>;
    try {
      second = await build(project);
    } finally {
      delete globals.__karstWorkSinkV1;
    }
    expect(counts.get("service.linked-effects.unit-analyses") ?? 0).toBe(0);
    expect(counts.get("service.linked-effects.unit-projections")).toBe(2);
    for (const [path, unit] of first.units) expect(second.units.get(path)).toBe(unit);
  }, 60_000);

  test("a callee body edit that keeps its signature keeps the caller unit and its effect rows", async () => {
    const before = await build(await derive("hits += 1;"));
    const after = await build(await derive("hits += 2;"));
    const unitIds = (selection: typeof before.selection) =>
      admittedNfClaimOwnerV1(selection.nf!.admitted)!.unitIds;
    expect(unitIds(after.selection).get("app/b.ts")).not.toBe(
      unitIds(before.selection).get("app/b.ts"),
    );
    expect(unitIds(after.selection).get("app/a.ts")).toBe(
      unitIds(before.selection).get("app/a.ts"),
    );
    expect(sameLinkedUnitEffectsV1(before.units.get("app/a.ts"), after.units.get("app/a.ts"))).toBe(
      true,
    );
    // A callee effect change reaches the caller's summary, so the caller unit changes.
    const read = await build(await derive("void hits;"));
    expect(sameLinkedUnitEffectsV1(before.units.get("app/a.ts"), read.units.get("app/a.ts"))).toBe(
      false,
    );
    expect(unitIds(read.selection).get("app/a.ts")).not.toBe(
      unitIds(before.selection).get("app/a.ts"),
    );
  }, 60_000);
});
