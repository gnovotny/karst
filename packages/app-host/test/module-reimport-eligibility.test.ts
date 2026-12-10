import { describe, expect, test } from "vitest";

import type { ServerModuleReloadFactsV1 } from "../src/artifact.js";
import type { ServerExecutionManifestV1 } from "../src/selected-artifact-admission.js";
import { admitServerModuleFactsV1 } from "../src/server-module-facts.js";
import {
  serverExecutionDifferenceV1,
  serverModuleReimportEligibilityV1,
  serverSchemaRevisionEligibilityV1,
} from "../src/server-module-reimport.js";

const manifest = (
  digests: Readonly<Record<string, string>>,
  overrides: Partial<ServerExecutionManifestV1> = {},
): ServerExecutionManifestV1 => ({
  revision: 1,
  emitterAbi: "abi",
  executorEnvironmentAbi: "env",
  serverModuleEntries: Object.entries(digests).map(([path, digest]) => ({
    key: `serverModules/${path}`,
    digest,
  })),
  serverPackages: [],
  collectionGeneration: "g1",
  runtimePackageMaterialIdentity: "r1",
  routes: [],
  queries: [],
  ...overrides,
});

const row = (
  imports: readonly string[] = [],
  flags: Partial<Omit<ServerModuleReloadFactsV1, "imports">> = {},
): ServerModuleReloadFactsV1 => ({
  imports,
  loadEffects: false,
  topLevelState: false,
  foreignWrites: false,
  ...flags,
});

// ops imports store; page and action import ops; schema is generated.
const before = manifest({
  "app/ops.js": "a",
  "app/store.js": "a",
  "app/page.js": "a",
  "app/action.js": "a",
  "__karst/db-schema.js": "a",
});
const opsEdited = manifest({
  "app/ops.js": "b",
  "app/store.js": "a",
  "app/page.js": "a",
  "app/action.js": "a",
  "__karst/db-schema.js": "a",
});
const facts = (
  overrides: Readonly<Record<string, ServerModuleReloadFactsV1>> = {},
): Readonly<Record<string, ServerModuleReloadFactsV1>> => ({
  "app/ops.js": row(["app/store.js"]),
  "app/store.js": row(),
  "app/page.js": row(["app/ops.js"]),
  "app/action.js": row(["app/ops.js"]),
  ...overrides,
});

describe("server module re-import eligibility", () => {
  test("reloads the edited module and its importers, transitively", () => {
    expect(serverModuleReimportEligibilityV1(before, opsEdited, facts(), facts())).toEqual({
      kind: "eligible",
      reloaded: ["app/action.js", "app/ops.js", "app/page.js"],
    });
  });

  test("a load-time effect anywhere in the reloaded set takes a new generation", () => {
    expect(
      serverModuleReimportEligibilityV1(
        before,
        opsEdited,
        facts(),
        facts({ "app/page.js": row(["app/ops.js"], { loadEffects: true }) }),
      ),
    ).toEqual({ kind: "ineligible", reason: "load-effects" });
  });

  test("state in a reloaded module resets and is allowed", () => {
    expect(
      serverModuleReimportEligibilityV1(
        before,
        opsEdited,
        facts(),
        facts({ "app/ops.js": row(["app/store.js"], { topLevelState: true }) }),
      ).kind,
    ).toBe("eligible");
  });

  test("state in a retained module the reloaded set imports takes a new generation", () => {
    expect(
      serverModuleReimportEligibilityV1(
        before,
        opsEdited,
        facts(),
        facts({ "app/store.js": row([], { topLevelState: true }) }),
      ),
    ).toEqual({ kind: "ineligible", reason: "retained-state" });
  });

  test("state in a module the reloaded set never reaches is allowed", () => {
    const pageEdited = manifest({
      "app/ops.js": "a",
      "app/store.js": "a",
      "app/page.js": "b",
      "app/action.js": "a",
      "__karst/db-schema.js": "a",
    });
    expect(
      serverModuleReimportEligibilityV1(
        before,
        pageEdited,
        facts(),
        facts({ "app/action.js": row(["app/ops.js"], { topLevelState: true }) }),
      ),
    ).toEqual({ kind: "eligible", reloaded: ["app/page.js"] });
  });

  test("a changed generated module takes a new generation", () => {
    const schemaChanged = manifest({
      "app/ops.js": "a",
      "app/store.js": "a",
      "app/page.js": "a",
      "app/action.js": "a",
      "__karst/db-schema.js": "b",
    });
    expect(serverModuleReimportEligibilityV1(before, schemaChanged, facts(), facts())).toEqual({
      kind: "ineligible",
      reason: "runtime-module",
    });
  });

  test.each([
    ["the package set", { serverPackages: ["zod"], serverPackageIdentity: "d1" }],
    ["the collection generation", { collectionGeneration: "g2" }],
    ["the runtime", { runtimePackageMaterialIdentity: "r2" }],
  ])("a change to %s takes a new generation", (_part, overrides) => {
    const changed = manifest(
      Object.fromEntries(before.serverModuleEntries.map((entry) => [entry.key.slice(14), "a"])),
      overrides,
    );
    expect(serverModuleReimportEligibilityV1(before, changed, facts(), facts())).toEqual({
      kind: "ineligible",
      reason: "image-changed",
    });
  });

  test.each([
    [
      "the new copy",
      facts(),
      facts({ "app/page.js": row(["app/ops.js"], { foreignWrites: true }) }),
    ],
    [
      "the old copy",
      facts({ "app/page.js": row(["app/ops.js"], { foreignWrites: true }) }),
      facts(),
    ],
  ])(
    "a reloaded module writing an imported binding in %s takes a new generation",
    (_copy, prior, next) => {
      // page writes `ops.cb = …`: the old copy's function may stay stored in a retained module.
      expect(serverModuleReimportEligibilityV1(before, opsEdited, prior, next)).toEqual({
        kind: "ineligible",
        reason: "foreign-writes",
      });
    },
  );

  test("a removed module that wrote an imported binding takes a new generation", () => {
    const withPlugin = manifest({
      "app/ops.js": "a",
      "app/store.js": "a",
      "app/page.js": "a",
      "app/action.js": "a",
      "app/plugin.js": "a",
      "__karst/db-schema.js": "a",
    });
    expect(
      serverModuleReimportEligibilityV1(
        withPlugin,
        opsEdited,
        facts({ "app/plugin.js": row([], { foreignWrites: true }) }),
        facts(),
      ),
    ).toEqual({ kind: "ineligible", reason: "foreign-writes" });
  });

  test("a foreign write in a retained module is allowed", () => {
    expect(
      serverModuleReimportEligibilityV1(
        before,
        opsEdited,
        facts(),
        facts({ "app/store.js": row([], { foreignWrites: true }) }),
      ).kind,
    ).toBe("eligible");
  });

  test("a load-time effect is reported before a foreign write", () => {
    const both = facts({
      "app/page.js": row(["app/ops.js"], { loadEffects: true, foreignWrites: true }),
    });
    expect(serverModuleReimportEligibilityV1(before, opsEdited, both, both)).toEqual({
      kind: "ineligible",
      reason: "load-effects",
    });
  });

  test("a load-time effect only the old copy ran takes a new generation", () => {
    // The edit deleted ops's top-level timer: the old copy's timer would keep running.
    expect(
      serverModuleReimportEligibilityV1(
        before,
        opsEdited,
        facts({ "app/ops.js": row(["app/store.js"], { loadEffects: true }) }),
        facts(),
      ),
    ).toEqual({ kind: "ineligible", reason: "load-effects" });
  });

  test("a removed module with a load-time effect takes a new generation", () => {
    const withPoller = manifest({
      "app/ops.js": "a",
      "app/store.js": "a",
      "app/page.js": "a",
      "app/action.js": "a",
      "app/poller.js": "a",
      "__karst/db-schema.js": "a",
    });
    expect(
      serverModuleReimportEligibilityV1(
        withPoller,
        opsEdited,
        facts({ "app/poller.js": row([], { loadEffects: true }) }),
        facts(),
      ),
    ).toEqual({ kind: "ineligible", reason: "load-effects" });
  });

  test("an added generated module takes a new generation", () => {
    const withCapability = manifest({
      "app/ops.js": "a",
      "app/store.js": "a",
      "app/page.js": "a",
      "app/action.js": "a",
      "__karst/db-schema.js": "a",
      "__karst/capabilities/auth.js": "a",
    });
    expect(serverModuleReimportEligibilityV1(before, withCapability, facts(), facts())).toEqual({
      kind: "ineligible",
      reason: "runtime-module",
    });
  });

  test("an import cycle reloads each member once", () => {
    const cycle = facts({
      "app/ops.js": row(["app/page.js", "app/store.js"]),
      "app/page.js": row(["app/ops.js"]),
    });
    expect(serverModuleReimportEligibilityV1(before, opsEdited, cycle, cycle)).toEqual({
      kind: "eligible",
      reloaded: ["app/action.js", "app/ops.js", "app/page.js"],
    });
  });

  test("a predecessor without facts takes a new generation", () => {
    expect(serverModuleReimportEligibilityV1(before, opsEdited, undefined, facts())).toEqual({
      kind: "ineligible",
      reason: "facts-missing",
    });
  });

  test("an authored module without facts takes a new generation", () => {
    expect(serverModuleReimportEligibilityV1(before, opsEdited, facts(), undefined)).toEqual({
      kind: "ineligible",
      reason: "facts-missing",
    });
  });
});

describe("server module re-import facts admission", () => {
  const modules = { "app/a.js": "", "app/b.js": "", "__karst/runtime.js": "" };
  test.each([
    ["a path that is not a server module", { "app/c.js": row() }],
    ["a generated module", { "__karst/runtime.js": row() }],
    ["unsorted imports", { "app/a.js": row(["app/b.js", "app/a.js"]), "app/b.js": row() }],
    ["an import naming no row", { "app/a.js": row(["app/b.js"]) }],
    ["an extra field", { "app/a.js": { ...row(), extra: true } }],
    [
      "a missing foreign-write fact",
      { "app/a.js": { imports: [], loadEffects: false, topLevelState: false } },
    ],
  ])("refuses %s", (_case, value) => {
    expect(() => admitServerModuleFactsV1(value, modules, "facts")).toThrow(TypeError);
  });

  test("refuses facts without server modules", () => {
    expect(() => admitServerModuleFactsV1({}, undefined, "facts")).toThrow(TypeError);
  });
});

describe("schema revision eligibility", () => {
  const generated = (schema: string, extra: Readonly<Record<string, string>> = {}) => ({
    "__karst/capabilities/db.js": "a",
    "__karst/db-schema.js": schema,
    ...extra,
  });
  const g1 = manifest(generated("s1"), { collectionGeneration: "g1" });
  const g2 = manifest(generated("s2"), { collectionGeneration: "g2" });
  const worker = {
    schemaImports: false,
    recordChanged: true,
    programLive: false,
    revisionRoom: true,
  };
  test("a changed schema module and collection generation alone is eligible", () => {
    expect(serverSchemaRevisionEligibilityV1({ before: g1, after: g2, ...worker })).toEqual({
      kind: "eligible",
    });
  });
  test.each([
    [
      "bridge",
      "another generated module changes",
      g1,
      manifest(generated("s2", { "__karst/capabilities/auth.js": "a" }), {
        collectionGeneration: "g2",
      }),
      {},
    ],
    [
      "bridge",
      "the first collection schema",
      manifest({ "__karst/capabilities/db.js": "a" }, { collectionGeneration: "" }),
      g2,
      {},
    ],
    [
      "http-entry",
      "an interpreted HTTP entry is added",
      g1,
      manifest(generated("s2"), {
        collectionGeneration: "g2",
        httpEntries: [{ entryId: "h", executor: "interpreter", module: "app/a.ts", export: "GET" }],
      }),
      {},
    ],
    [
      "package",
      "the server packages change",
      g1,
      manifest(generated("s2"), { collectionGeneration: "g2", serverPackages: ["zod"] }),
      {},
    ],
    [
      "esm-module",
      "an authored ESM server module",
      manifest(generated("s1", { "app/tools.js": "a" }), { collectionGeneration: "g1" }),
      manifest(generated("s2", { "app/tools.js": "a" }), { collectionGeneration: "g2" }),
      {},
    ],
    ["schema-import", "a record imports karst/db/schema", g1, g2, { schemaImports: true }],
    [
      "record-unchanged",
      "the interpreted record is the running one",
      g1,
      g2,
      { recordChanged: false },
    ],
    ["program-live", "a live program activation", g1, g2, { programLive: true }],
    ["generation-full", "no re-import revision left", g1, g2, { revisionRoom: false }],
  ] as const)("%s: %s", (reason, _case, before, after, overrides) => {
    expect(serverSchemaRevisionEligibilityV1({ before, after, ...worker, ...overrides })).toEqual({
      kind: "ineligible",
      reason,
    });
  });
});

describe("server execution difference", () => {
  const generated = {
    "__karst/capabilities/db.js": "a",
    "__karst/db-schema.js": "s1",
  };
  const base = manifest({ ...generated, "app/tools.js": "a" });
  const route = {
    path: "/_server/r",
    handler: { kind: "module" as const, module: "app/tools.js", export: "ping", id: "r" },
    envelope: {} as never,
  };
  const entry = {
    entryId: "h",
    executor: "interpreter" as const,
    module: "app/a.ts",
    export: "GET",
  };
  test("equal executions differ in nothing", () => {
    expect(serverExecutionDifferenceV1(base, manifest({ ...generated, "app/tools.js": "a" }))).toBe(
      "none",
    );
  });
  test.each([
    [
      "package",
      "a server package",
      manifest({ ...generated, "app/tools.js": "a" }, { serverPackages: ["zod"] }),
    ],
    [
      "package",
      "the package identity",
      manifest({ ...generated, "app/tools.js": "a" }, { serverPackageIdentity: "d2" }),
    ],
    [
      "package",
      "the runtime material",
      manifest({ ...generated, "app/tools.js": "a" }, { runtimePackageMaterialIdentity: "r2" }),
    ],
    [
      "package",
      "the emitter ABI",
      manifest({ ...generated, "app/tools.js": "a" }, { emitterAbi: "abi2" }),
    ],
    [
      "package",
      "the executor ABI",
      manifest({ ...generated, "app/tools.js": "a" }, { executorEnvironmentAbi: "env2" }),
    ],
    [
      "http-entry",
      "an interpreted HTTP entry",
      manifest({ ...generated, "app/tools.js": "a" }, { httpEntries: [entry] }),
    ],
    [
      "route",
      "a module route",
      manifest({ ...generated, "app/tools.js": "b" }, { routes: [route] }),
    ],
    ["esm-module", "an authored module changed", manifest({ ...generated, "app/tools.js": "b" })],
    ["esm-module", "an authored module removed", manifest(generated)],
    [
      "bridge",
      "a capability bridge added",
      manifest({ ...generated, "app/tools.js": "a", "__karst/capabilities/auth.js": "a" }),
    ],
    [
      "bridge",
      "the schema module removed",
      manifest({ "__karst/capabilities/db.js": "a", "app/tools.js": "a" }),
    ],
    [
      "schema",
      "the schema module",
      manifest({ ...generated, "__karst/db-schema.js": "s2", "app/tools.js": "a" }),
    ],
    [
      "schema",
      "the collection generation",
      manifest({ ...generated, "app/tools.js": "a" }, { collectionGeneration: "g2" }),
    ],
  ] as const)("%s: %s", (reason, _case, after) => {
    expect(serverExecutionDifferenceV1(base, after)).toBe(reason);
  });
  test("a manifest field no reason classifies is no schema change", () => {
    const after = { ...manifest({ ...generated, "app/tools.js": "a" }), unclassified: 1 };
    expect(serverExecutionDifferenceV1(base, after as ServerExecutionManifestV1)).toBe("package");
    expect(
      serverSchemaRevisionEligibilityV1({
        before: manifest(generated),
        after: {
          ...manifest({ ...generated, "__karst/db-schema.js": "s2" }),
          unclassified: 1,
        } as ServerExecutionManifestV1,
        schemaImports: false,
        recordChanged: true,
        programLive: false,
        revisionRoom: true,
      }),
    ).toEqual({ kind: "ineligible", reason: "package" });
  });
  test("the first difference in the union's order wins", () => {
    const everything = manifest(
      { "__karst/db-schema.js": "s2", "app/tools.js": "b" },
      {
        serverPackages: ["zod"],
        httpEntries: [entry],
        routes: [route],
        collectionGeneration: "g2",
      },
    );
    expect(serverExecutionDifferenceV1(base, everything)).toBe("package");
    expect(serverExecutionDifferenceV1(base, { ...everything, serverPackages: [] })).toBe(
      "http-entry",
    );
    expect(
      serverExecutionDifferenceV1(base, { ...everything, serverPackages: [], httpEntries: [] }),
    ).toBe("route");
  });
});
