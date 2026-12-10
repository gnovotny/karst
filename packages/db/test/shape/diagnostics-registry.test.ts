import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { REGISTRY } from "../../../authoring-surface/src/registry/diagnostics";

const collectTypeScript = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectTypeScript(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });

describe("shape diagnostic registry coverage", () => {
  it("registers every repair.id that shape production code can throw", () => {
    const packageRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
    const repairIds = new Set<string>();
    for (const file of collectTypeScript(join(packageRoot, "src", "shape"))) {
      const source = readFileSync(file, "utf8");
      for (const repair of source.matchAll(/repair:\s*\{\s*id:\s*([^{}]*?),\s*params:/g)) {
        for (const literal of repair[1]!.matchAll(/"([a-z][a-z0-9-]+)"(?:\s+as const)?/g)) {
          repairIds.add(literal[1]!);
        }
      }
    }

    const registered = new Set(
      Object.values(REGISTRY).flatMap((entry) => (entry.repairId === null ? [] : [entry.repairId])),
    );
    expect([...repairIds].filter((id) => !registered.has(id)).sort()).toEqual([]);

    const codeRepairs = new Map(
      Object.values(REGISTRY).map((entry) => [entry.code, entry.repairId] as const),
    );
    expect(
      [
        "KST_UNIQUE_FIELD_CONFLICT",
        "KST_REFERENCE_CONSTRAINT_VIOLATED",
        "KST_DATABASE_EXECUTION_FAILED",
        "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        "KST_FIELD_TYPE_CHANGE_UNSUPPORTED",
        "KST_DATABASE_IDENTIFIER_INVALID",
        "KST_WRITE_TARGET_STALE",
        "KST_RETAINED_FIELD_COLLISION",
      ].map((code) => [code, codeRepairs.get(code)]),
    ).toEqual([
      ["KST_UNIQUE_FIELD_CONFLICT", "deduplicate-values-and-retry"],
      ["KST_REFERENCE_CONSTRAINT_VIOLATED", "resolve-reference-constraint"],
      ["KST_DATABASE_EXECUTION_FAILED", "report-system-fault"],
      ["KST_EXISTING_ROWS_VIOLATE_SHAPE", "resolve-shape-row-violations"],
      ["KST_FIELD_TYPE_CHANGE_UNSUPPORTED", "replace-value-mapping-with-parallel-field"],
      ["KST_DATABASE_IDENTIFIER_INVALID", "fix-entity-decl"],
      ["KST_WRITE_TARGET_STALE", "refresh-row-and-retry"],
      ["KST_RETAINED_FIELD_COLLISION", "resolve-retained-field-collision"],
    ]);

    const meaning = (code: string): string => REGISTRY[code]!.meaning;
    expect(meaning("KST_UNIQUE_FIELD_CONFLICT")).toContain(
      "exact constraint-roster row of kind `unique`",
    );
    expect(meaning("KST_UNIQUE_FIELD_CONFLICT")).toContain("primary-key row");
    expect(meaning("KST_REFERENCE_CONSTRAINT_VIOLATED")).toContain("SQLSTATE `23001` or `23503`");
    expect(meaning("KST_REFERENCE_CONSTRAINT_VIOLATED")).toContain("trusted operation context");
    expect(meaning("KST_DATABASE_EXECUTION_FAILED")).toContain(
      "Shape execution/composition system fault",
    );

    // KST_DATABASE_EXECUTION_FAILED's closed `physical-database`, `shape-activation` and `shape-database` param sets.
    // Every emitted phase and reason must be one of them.
    const closedPhysicalDatabasePhases = new Set([
      "bind",
      "execute",
      "translate",
      "decode-result",
      "session-scope",
    ]);
    const closedPhysicalDatabaseReasons = new Set([
      "primary-key-collision",
      "unresolved-constraint",
      "malformed-wrapper",
      "unbranded-cause",
      "vehicle-failure",
      "malformed-write-values",
      "malformed-result",
      "malformed-affected-count",
      "session-refusal",
      "change-journal-uninitialized",
      "change-journal-incarnation-mismatch",
      "change-journal-corrupt",
      "change-journal-compaction-refused",
      "change-journal-already-appended",
      "canonical-database-realized",
      "collection-dialect-mismatch",
    ]);
    const physicalDatabaseSource = readFileSync(
      join(packageRoot, "..", "app-host", "src", "physical-database.ts"),
      "utf8",
    );
    const requiredExecuteReasons = [
      "change-journal-uninitialized",
      "change-journal-incarnation-mismatch",
      "change-journal-compaction-refused",
      "change-journal-already-appended",
      "canonical-database-realized",
    ];
    const emittedPhysicalDatabasePairings = [
      ...physicalDatabaseSource.matchAll(/physicalFault\("([a-z-]+)", "([a-z-]+)"\)/g),
    ].map((match) => [match[1]!, match[2]!] as const);
    expect(emittedPhysicalDatabasePairings.length).toBeGreaterThan(0);
    expect(
      [...new Set(emittedPhysicalDatabasePairings.map(([, reason]) => reason))]
        .filter((reason) => !closedPhysicalDatabaseReasons.has(reason))
        .sort(),
    ).toEqual([]);
    expect(
      [...new Set(emittedPhysicalDatabasePairings.map(([phase]) => phase))]
        .filter((phase) => !closedPhysicalDatabasePhases.has(phase))
        .sort(),
    ).toEqual([]);
    expect(
      emittedPhysicalDatabasePairings
        .filter(([, reason]) => reason === "change-journal-corrupt")
        .map(([phase]) => phase),
    ).toEqual(
      emittedPhysicalDatabasePairings
        .filter(([, reason]) => reason === "change-journal-corrupt")
        .map(() => "decode-result"),
    );
    expect(
      requiredExecuteReasons.filter((reason) =>
        emittedPhysicalDatabasePairings.some(
          ([phase, emitted]) => emitted === reason && phase === "execute",
        ),
      ),
    ).toEqual(requiredExecuteReasons);
    expect(
      emittedPhysicalDatabasePairings
        .filter(([, reason]) => requiredExecuteReasons.includes(reason))
        .filter(([phase]) => phase !== "execute"),
    ).toEqual([]);
    const closedShapeDatabaseReasons = new Set([
      "unadmitted-transition",
      "colliding-entity-table-name",
      "missing-successor-activation-input",
      "activation-tenant-mismatch",
      "parallel-activation-selector",
      "activation-module-mismatch",
      "conflicting-version-activation-selector",
      "conflicting-version-activation-projection",
      "authoritative-prior-version-unreadable",
      "shape-ordinal-unresolvable",
      "retained-storage-inconsistent",
      "retained-storage-changed",
      "row-check-target-mismatch",
      "conflicting-version-activation-row-rules",
      "row-rules-transition-mismatch",
      "conflicting-version-activation-renames",
      "renames-transition-mismatch",
      "historical-schema-unavailable",
      "historical-schema-incompatible",
    ]);
    const shapeActivationSource = readFileSync(
      join(packageRoot, "..", "app-host", "src", "shape-activation.ts"),
      "utf8",
    );
    const shapeDatabaseSource = readFileSync(
      join(packageRoot, "..", "app-host", "src", "shape-database.ts"),
      "utf8",
    );
    const emittedShapeDatabaseReasons = [
      ...shapeActivationSource.matchAll(/composeFault\(\s*"([a-z-]+)"/g),
      ...shapeActivationSource.matchAll(/reason:\s*"([a-z-]+)"(?:\s+as const)?/g),
      ...shapeDatabaseSource.matchAll(/reason:\s*"([a-z-]+)"(?:\s+as const)?/g),
      ...shapeDatabaseSource.matchAll(/shapeDatabaseFault\(\s*"([a-z-]+)"/g),
    ].map((match) => match[1]!);
    expect(emittedShapeDatabaseReasons.length).toBeGreaterThan(0);
    expect(
      [...new Set(emittedShapeDatabaseReasons)]
        .filter((reason) => !closedShapeDatabaseReasons.has(reason))
        .sort(),
    ).toEqual([]);
  });

  it("keeps KST_REFERENCE_CONSTRAINT_VIOLATED exclusive to the exact physical reference roster", () => {
    const packageRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
    const hostSourceRoot = join(packageRoot, "..", "app-host", "src");
    const sources = collectTypeScript(hostSourceRoot).map((file) => ({
      file,
      source: readFileSync(file, "utf8"),
    }));
    expect(
      sources.flatMap(({ file, source }) =>
        /new WriteReject\(\s*"KST_REFERENCE_CONSTRAINT_VIOLATED"|writeReject\(\s*"KST_REFERENCE_CONSTRAINT_VIOLATED"/.test(
          source,
        )
          ? [file]
          : [],
      ),
    ).toEqual([]);

    const physical = sources.find(({ file }) => file.endsWith("physical-database.ts"))!.source;
    expect([...physical.matchAll(/referenceRejection\(/g)]).toHaveLength(4);
    const repair = physical.match(
      /code: "KST_REFERENCE_CONSTRAINT_VIOLATED"[\s\S]*?repair: \{[\s\S]*?params: Object\.freeze\(\{([\s\S]*?)\}\),/,
    )?.[1];
    expect(
      [...(repair ?? "").matchAll(/^\s*([a-zA-Z]+)(?:,|:)/gm)].map((match) => match[1]),
    ).toEqual(["reason", "sourceEntity", "field", "targetEntity", "targetId"]);
  });
});
