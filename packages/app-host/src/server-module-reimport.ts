import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { serverRoutePathOf } from "@karst/nf-core";
import type { ServerCallableContract } from "@karst/server-operation";
import type {
  ServerModuleReloadFactsV1,
  ServerOperationArtifactRow,
  VersionArtifact,
} from "./artifact.js";
import type { ServerExecutionManifestV1 } from "./selected-artifact-admission.js";

/**
 * Whether a successor's server execution could re-import into its predecessor's Worker
 * (`docs/specs/execution.md#in-place-server-module-re-import`). Stage 1 only counts this decision.
 */
export type ServerModuleReimportEligibilityV1 =
  | { readonly kind: "eligible"; readonly reloaded: readonly string[] }
  | {
      readonly kind: "ineligible";
      readonly reason:
        | "image-changed"
        | "runtime-module"
        | "facts-missing"
        | "load-effects"
        | "foreign-writes"
        | "retained-state";
    };

const SERVER_MODULE_KEY_PREFIX = "serverModules/";

/**
 * The §3.1 decision over two execution manifests and both images' facts. Only the server module
 * set, routes, queries and HTTP entries may differ; a changed, added or removed generated
 * `__karst/` module (the collection schema, capability bridges, the runtime) cannot re-import.
 * The reloaded set is every changed authored module and its importers, transitively. Neither copy
 * of a reloaded module, nor a removed module, may run code at load: the old copy's effects stay in
 * the Worker. Neither copy of a reloaded module, nor a removed module, may write a property of an
 * imported binding: the written storage may live in a module that stays loaded. No authored module
 * the reloaded set imports that stays loaded may hold state. Reasons are checked in the order of
 * the reason union.
 */
export function serverModuleReimportEligibilityV1(
  before: ServerExecutionManifestV1,
  after: ServerExecutionManifestV1,
  priorFacts: Readonly<Record<string, ServerModuleReloadFactsV1>> | undefined,
  facts: Readonly<Record<string, ServerModuleReloadFactsV1>> | undefined,
): ServerModuleReimportEligibilityV1 {
  const ineligible = (
    reason: Extract<ServerModuleReimportEligibilityV1, { kind: "ineligible" }>["reason"],
  ): ServerModuleReimportEligibilityV1 => ({ kind: "ineligible", reason });
  if (
    before.emitterAbi !== after.emitterAbi ||
    before.executorEnvironmentAbi !== after.executorEnvironmentAbi ||
    before.serverPackageIdentity !== after.serverPackageIdentity ||
    before.collectionGeneration !== after.collectionGeneration ||
    before.runtimePackageMaterialIdentity !== after.runtimePackageMaterialIdentity ||
    before.serverPackages.join("\n") !== after.serverPackages.join("\n")
  )
    return ineligible("image-changed");
  const digests = (manifest: ServerExecutionManifestV1): ReadonlyMap<string, string> =>
    new Map(
      manifest.serverModuleEntries.map((entry) => [
        entry.key.slice(SERVER_MODULE_KEY_PREFIX.length),
        entry.digest,
      ]),
    );
  const prior = digests(before);
  const current = digests(after);
  const changed = new Set<string>();
  for (const [path, digest] of current) if (prior.get(path) !== digest) changed.add(path);
  const removed = [...prior.keys()].filter((path) => !current.has(path));
  if ([...changed, ...removed].some((path) => path.startsWith("__karst/")))
    return ineligible("runtime-module");
  const covers = (
    rows: Readonly<Record<string, ServerModuleReloadFactsV1>> | undefined,
    paths: Iterable<string>,
  ): rows is Readonly<Record<string, ServerModuleReloadFactsV1>> =>
    rows !== undefined &&
    [...paths].every((path) => path.startsWith("__karst/") || rows[path] !== undefined);
  if (!covers(facts, current.keys()) || !covers(priorFacts, prior.keys()))
    return ineligible("facts-missing");
  const importers = new Map<string, string[]>();
  for (const [path, row] of Object.entries(facts)) {
    for (const target of row.imports)
      importers.set(target, [...(importers.get(target) ?? []), path]);
  }
  const reloaded = new Set<string>();
  const pending = [...changed];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (reloaded.has(path)) continue;
    reloaded.add(path);
    pending.push(...(importers.get(path) ?? []));
  }
  if (
    [...reloaded].some(
      (path) => facts[path]!.loadEffects || priorFacts[path]?.loadEffects === true,
    ) ||
    removed.some((path) => priorFacts[path]!.loadEffects)
  )
    return ineligible("load-effects");
  if (
    [...reloaded].some(
      (path) => facts[path]!.foreignWrites || priorFacts[path]?.foreignWrites === true,
    ) ||
    removed.some((path) => priorFacts[path]!.foreignWrites)
  )
    return ineligible("foreign-writes");
  const retained = new Set<string>();
  const reached = [...reloaded].flatMap((path) => facts[path]!.imports);
  while (reached.length > 0) {
    const path = reached.pop()!;
    if (reloaded.has(path) || retained.has(path)) continue;
    retained.add(path);
    reached.push(...facts[path]!.imports);
  }
  if ([...retained].some((path) => facts[path]!.topLevelState)) return ineligible("retained-state");
  return { kind: "eligible", reloaded: [...reloaded].sort(canonicalBytewiseCompare) };
}

/**
 * The first difference between two server executions, in the order of the union: `package` (the
 * server packages, their identity, the runtime material, emitter or executor ABI), `http-entry`,
 * `route` (a module route), `esm-module` (an authored server module or an ESM-emitted query),
 * `bridge` (a generated `__karst/` module other than the collection schema, or the schema module
 * added or removed), then `schema` (the schema module or the collection generation) or `none`.
 */
export type ServerExecutionDifferenceV1 =
  | "package"
  | "http-entry"
  | "route"
  | "esm-module"
  | "bridge"
  | "schema"
  | "none";

const SERVER_SCHEMA_MODULE_KEY = "serverModules/__karst/db-schema.js";
const GENERATED_MODULE_KEY_PREFIX = `${SERVER_MODULE_KEY_PREFIX}__karst/`;
const hasSchema = (manifest: ServerExecutionManifestV1): boolean =>
  manifest.serverModuleEntries.some((entry) => entry.key === SERVER_SCHEMA_MODULE_KEY);

/**
 * The reason each manifest field's difference reports; `serverModuleEntries` splits by module
 * (authored `esm-module`, generated `bridge`, the schema module `schema`). A field added to the
 * manifest must be classified here.
 */
const MANIFEST_FIELD_DIFFERENCE = {
  revision: "package",
  emitterAbi: "package",
  executorEnvironmentAbi: "package",
  serverPackages: "package",
  serverPackageIdentity: "package",
  runtimePackageMaterialIdentity: "package",
  httpEntries: "http-entry",
  routes: "route",
  queries: "esm-module",
  serverModuleEntries: "modules",
  collectionGeneration: "schema",
} as const satisfies Record<
  keyof ServerExecutionManifestV1,
  Exclude<ServerExecutionDifferenceV1, "bridge" | "none"> | "modules"
>;

export function serverExecutionDifferenceV1(
  before: ServerExecutionManifestV1,
  after: ServerExecutionManifestV1,
): ServerExecutionDifferenceV1 {
  const differ = (pick: (manifest: ServerExecutionManifestV1) => unknown): boolean =>
    sortedJson(pick(before) ?? null) !== sortedJson(pick(after) ?? null);
  const fields = (reason: ServerExecutionDifferenceV1) => (manifest: ServerExecutionManifestV1) =>
    Object.entries(MANIFEST_FIELD_DIFFERENCE).map(([field, of]) =>
      of === reason ? (manifest[field as keyof ServerExecutionManifestV1] ?? null) : null,
    );
  const modules = (keep: (key: string) => boolean) => (manifest: ServerExecutionManifestV1) =>
    manifest.serverModuleEntries.filter((entry) => keep(entry.key));
  if (differ(fields("package"))) return "package";
  if (differ((manifest) => manifest.httpEntries ?? [])) return "http-entry";
  if (differ(fields("route"))) return "route";
  if (
    differ(modules((key) => !key.startsWith(GENERATED_MODULE_KEY_PREFIX))) ||
    differ(fields("esm-module"))
  )
    return "esm-module";
  if (
    hasSchema(before) !== hasSchema(after) ||
    differ(
      modules(
        (key) => key.startsWith(GENERATED_MODULE_KEY_PREFIX) && key !== SERVER_SCHEMA_MODULE_KEY,
      ),
    )
  )
    return "bridge";
  // Exhaustive: whatever else differs, outside the schema module and the collection generation,
  // is no schema change (a field the table does not classify reports `package`).
  const masked = (manifest: ServerExecutionManifestV1) => ({
    ...manifest,
    httpEntries: manifest.httpEntries ?? [],
    collectionGeneration: "",
    serverModuleEntries: modules((key) => key !== SERVER_SCHEMA_MODULE_KEY)(manifest),
  });
  if (differ(masked)) return "package";
  if (differ(modules((key) => key === SERVER_SCHEMA_MODULE_KEY)) || differ(fields("schema")))
    return "schema";
  return "none";
}

/**
 * The authored server code a provisional generation does not boot, in difference order: a module
 * route (`route`), or an authored server module or ESM-emitted query (`esm-module`); undefined
 * when the execution's server code is all interpreted.
 */
export function authoredServerExecutionV1(
  manifest: ServerExecutionManifestV1,
): "route" | "esm-module" | undefined {
  if (manifest.routes.length > 0) return "route";
  if (
    manifest.queries.length > 0 ||
    manifest.serverModuleEntries.some((entry) => !entry.key.startsWith(GENERATED_MODULE_KEY_PREFIX))
  )
    return "esm-module";
  return undefined;
}

/**
 * Whether a successor whose server execution differs from the Worker's current one takes a schema
 * revision: the in-place interpreted update and a swap of the Worker's collection schema in one
 * Worker turn (`docs/specs/execution.md`, In-place server module re-import).
 */
export type ServerSchemaRevisionEligibilityV1 =
  | { readonly kind: "eligible" }
  | {
      readonly kind: "ineligible";
      readonly reason:
        | Exclude<ServerExecutionDifferenceV1, "schema" | "none">
        | "schema-import"
        | "record-unchanged"
        | "program-live"
        | "generation-full";
    };

/**
 * The schema-only decision over the Worker's current execution manifest and the successor's.
 * Their difference ({@link serverExecutionDifferenceV1}) other than `schema` or `none` refuses
 * with its own reason, and so does an image without a schema module (`bridge`). `esm-module`: either image has an authored ESM server module, whose module
 * scope may hold tables. `schema-import`: an interpreted record of either image imports
 * `karst/db/schema`, whose bindings are tables. `record-unchanged`: the interpreted record is the
 * running one. `program-live`: the Worker holds a live program activation. `generation-full`: the
 * generation has no re-import revision left. Reasons are checked in the order of the reason union.
 */
export function serverSchemaRevisionEligibilityV1(input: {
  readonly before: ServerExecutionManifestV1;
  readonly after: ServerExecutionManifestV1;
  readonly schemaImports: boolean;
  readonly recordChanged: boolean;
  readonly programLive: boolean;
  readonly revisionRoom: boolean;
}): ServerSchemaRevisionEligibilityV1 {
  const ineligible = (
    reason: Extract<ServerSchemaRevisionEligibilityV1, { kind: "ineligible" }>["reason"],
  ): ServerSchemaRevisionEligibilityV1 => ({ kind: "ineligible", reason });
  const { before, after } = input;
  const difference = serverExecutionDifferenceV1(before, after);
  if (difference !== "schema" && difference !== "none") return ineligible(difference);
  // A collection generation alone, with no schema module to swap.
  if (!hasSchema(before) || !hasSchema(after)) return ineligible("bridge");
  if (
    [...before.serverModuleEntries, ...after.serverModuleEntries].some(
      (entry) => !entry.key.startsWith(GENERATED_MODULE_KEY_PREFIX),
    )
  )
    return ineligible("esm-module");
  if (input.schemaImports) return ineligible("schema-import");
  if (!input.recordChanged) return ineligible("record-unchanged");
  if (input.programLive) return ineligible("program-live");
  if (!input.revisionRoom) return ineligible("generation-full");
  return { kind: "eligible" };
}

/** JSON with object keys sorted and absent fields dropped: one text per value whatever the order. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field !== null && typeof field === "object" && !Array.isArray(field)
      ? Object.fromEntries(
          Object.keys(field)
            .sort(canonicalBytewiseCompare)
            .map((key) => [key, (field as Record<string, unknown>)[key]]),
        )
      : field,
  );
}

const textEncoder = new TextEncoder();

/**
 * One contract digest per stable entry id of an execution: each compiled module route (its Solid
 * reference id) and each HTTP entry. A contract is everything the host admits a call against
 * except module bytes: the route's execution manifest row, artifact route row (capability, table
 * and Drizzle operator imports, argument schema), its operation catalog rows (argument, result,
 * effects and authorization contracts) and the Router queries whose source it is; an HTTP entry's
 * manifest row and table row (method, pattern, file, export and binding authority). Version
 * witnesses that change with any body edit (`operationVersion`, the contract's `version`, a
 * declaration id, an HTTP binding's `version`) are left out.
 */
export function serverEntryContractDigestsV1(
  manifest: ServerExecutionManifestV1,
  artifact: Pick<VersionArtifact, "routes" | "httpEntries">,
  operationCatalog: ReadonlyMap<string, ServerOperationArtifactRow<ServerCallableContract>>,
): ReadonlyMap<string, string> {
  const digest = (value: unknown): string =>
    hashCanonicalId("b3:", textEncoder.encode(sortedJson(value)));
  const operationsByPath = new Map<string, unknown[]>();
  for (const row of operationCatalog.values()) {
    const { version: _version, ...contract } = row.contract;
    const path = serverRoutePathOf(row.callableId);
    operationsByPath.set(path, [
      ...(operationsByPath.get(path) ?? []),
      {
        callableId: row.callableId,
        capabilityImports: row.capabilityImports,
        contract,
        projection: row.projection,
      },
    ]);
  }
  const queriesByPath = new Map<string, unknown[]>();
  for (const query of manifest.queries) {
    const { declarationId: _declarationId, ...source } = query.source;
    const path = serverRoutePathOf(source.callableId);
    queriesByPath.set(path, [...(queriesByPath.get(path) ?? []), { ...query, source }]);
  }
  const manifestRoutes = new Map(manifest.routes.map((route) => [route.handler.id, route]));
  const digests = new Map<string, string>();
  for (const route of artifact.routes) {
    if (route.handler.kind !== "module") continue;
    digests.set(
      route.handler.id,
      digest({
        route,
        manifest: manifestRoutes.get(route.handler.id) ?? null,
        operations: operationsByPath.get(route.path) ?? [],
        queries: queriesByPath.get(route.path) ?? [],
      }),
    );
  }
  const entries = new Map(
    (artifact.httpEntries?.entries ?? []).map((entry) => [entry.entryId, entry]),
  );
  for (const row of manifest.httpEntries ?? []) {
    const entry = entries.get(row.entryId);
    const { version: _version, ...binding } = entry?.binding ?? { version: "" };
    digests.set(
      row.entryId,
      digest({ manifest: row, entry: entry === undefined ? null : { ...entry, binding } }),
    );
  }
  return digests;
}

/**
 * The entry ids whose contract a successor changes or that it removes, sorted. An added entry is
 * absent: no caller of an older revision can name it.
 */
export function serverEntryContractChangesV1(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): readonly string[] {
  return [...before]
    .filter(([entryId, digest]) => after.get(entryId) !== digest)
    .map(([entryId]) => entryId)
    .sort(canonicalBytewiseCompare);
}
