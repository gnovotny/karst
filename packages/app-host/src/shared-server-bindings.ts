import { hashCanonicalId } from "@karst/crypto";
import { InterpError } from "@karst/nf-interpreter/evaluator";
import {
  createSharedHostBindingRegistry,
  type SharedHostBindingRegistry,
} from "@karst/nf-interpreter/host-admission";
import type {
  PartitionManifest,
  SharedHostBinding,
  SharedNfExecutionProfile,
  SharedModuleProfile,
} from "@karst/nf-core";

const INTERPRETER_LIBRARY_PREFIX = "__karst/interpreter-libraries/";

/**
 * The `karst` entries server code loads from the package itself (the catalog's pure helpers). A
 * program binds the application image's bridge, so every server image publishes each one's bridge,
 * whole; a route-free image holds it beside the capability bridges.
 */
export const SERVER_LOADED_KARST_ENTRIES: readonly string[] = Object.freeze([
  "karst/catalog/logic",
]);

/** Platform-owned bridge keys. Source imports cannot choose a loader path. */
export function serverInterpreterEnvironmentModulePath(specifier: string): string {
  const capability = (
    { "karst/auth": "auth", "karst/db": "db", "karst/storage": "storage" } as Record<string, string>
  )[specifier];
  if (capability !== undefined) return `__karst/capabilities/${capability}.js`;
  if (specifier === "karst/db/schema") return "__karst/db-schema.js";
  if (specifier === "karst/reactive-data") return "__karst/reactive-data.js";
  return `${INTERPRETER_LIBRARY_PREFIX}${hashCanonicalId("b3:", new TextEncoder().encode(specifier)).slice(3)}.js`;
}

/** Exact executable bridge bytes, whose installed import closure is pinned by the worker loader ABI. */
export function serverInterpreterLibraryId(source: string): string {
  return hashCanonicalId("b3:", new TextEncoder().encode(source));
}

export function serverInterpreterHostBindings(
  partition: PartitionManifest,
  modules: readonly SharedModuleProfile[],
  sources: Readonly<Record<string, string>>,
  /** Memoized library id by bridge path; absent, the bridge source is hashed per row. */
  libraryIdOf?: (path: string) => string,
): readonly SharedHostBinding[] {
  const profiles = new Map(modules.map((row) => [row.modulePath, row.profile]));
  return partition.environment
    .map((row): SharedHostBinding => {
      const profile = profiles.get(row.importingModulePath);
      const path = serverInterpreterEnvironmentModulePath(row.specifier);
      const source = sources[path];
      if (profile === undefined || source === undefined)
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "server host binding has no fixed profile or installed bridge",
        );
      // A namespace binds a live module namespace object, which no strict adapter can cross.
      if (profile === "strict" && row.importedName === "*") {
        throw Object.assign(
          new Error(
            `KST_EXECUTION_PROFILE_UNSUPPORTED: namespace import of ${JSON.stringify(row.specifier)} in ${JSON.stringify(row.importingModulePath)} is unavailable under strict interpretation; use named imports`,
          ),
          {
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            fault: "user",
            reason: "unsupported-external-binding",
            modulePath: row.importingModulePath,
            localName: row.localName,
            repair: {
              id: "choose-supported-execution-profile",
              params: {
                reason: "unsupported-external-binding",
                binding: row.localSlot,
                kind: "host-registry",
              },
            },
          },
        );
      }
      // A strict module crosses only data, so `transaction`'s callback cannot reach the host.
      if (
        profile === "strict" &&
        row.specifier === "karst/db" &&
        row.importedName === "transaction"
      ) {
        throw Object.assign(
          new Error(
            `KST_STRICT_MODULE_IMPORTS_TRANSACTION: \`transaction\` from "karst/db" in ${JSON.stringify(row.importingModulePath)} is unavailable under strict interpretation`,
          ),
          {
            code: "KST_STRICT_MODULE_IMPORTS_TRANSACTION",
            fault: "user",
            repair: {
              id: "remove-strict-transaction",
              params: { module: row.importingModulePath },
            },
          },
        );
      }
      // Rules bind what a strict module can reach. An author's relaxed export can still lend asSystem to a strict callback; that is the author's own bypass.
      if (
        profile === "strict" &&
        row.specifier === "karst/auth" &&
        row.importedName === "asSystem"
      ) {
        throw Object.assign(
          new Error(
            `KST_AS_SYSTEM_REFUSED: \`asSystem\` from "karst/auth" in ${JSON.stringify(row.importingModulePath)} is unavailable under strict interpretation`,
          ),
          {
            code: "KST_AS_SYSTEM_REFUSED",
            fault: "user",
            repair: {
              id: "remove-as-system",
              params: { reason: "strict-module", module: row.importingModulePath },
            },
          },
        );
      }
      // A namespace import binds the bridge's module namespace object, which is not callable.
      const operation =
        row.importedName === "*"
          ? "live"
          : (row.specifier === "karst/db" && row.importedName !== "drizzle") ||
              row.specifier === "karst/auth" ||
              row.specifier === "karst/storage" ||
              row.specifier === "drizzle-orm" ||
              row.specifier === "@solidjs/router"
            ? "call"
            : "live";
      return {
        slot: row.localSlot,
        specifier: row.specifier,
        exportName: row.importedName,
        installedLibraryId:
          libraryIdOf === undefined ? serverInterpreterLibraryId(source) : libraryIdOf(path),
        profile,
        operation,
        adapter: profile === "strict" ? "strict-data/v1" : "relaxed-live/v1",
      };
    })
    .sort((a, b) =>
      a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : a.profile.localeCompare(b.profile),
    );
}

/** Independent Worker installation. A serialized row alone never supplies a host export. */
export async function installServerInterpreterHostRegistry(input: {
  readonly profile: Pick<SharedNfExecutionProfile, "modules" | "hostBindings" | "callGrants">;
  readonly partition: PartitionManifest;
  readonly sources: Readonly<Record<string, string>>;
  /** Memoized library id by bridge path (`VerifiedServedDescriptor.libraryIdOf`). */
  readonly libraryIdOf?: (path: string) => string;
  readonly namespaces: Map<string, Record<string, unknown>>;
  readonly importModule: (path: string) => Promise<Record<string, unknown>>;
  /** The registry this Worker installed for its running instance: returned when the rows and values are equal. */
  readonly previous?: SharedHostBindingRegistry;
}): Promise<SharedHostBindingRegistry> {
  const expected = serverInterpreterHostBindings(
    input.partition,
    input.profile.modules,
    input.sources,
    input.libraryIdOf,
  );
  const used = new Set(input.profile.hostBindings.map((row) => row.slot));
  const exact = expected.filter((row) => used.has(row.slot));
  const identity = (row: SharedHostBinding) =>
    JSON.stringify([
      row.slot,
      row.installedLibraryId,
      row.specifier,
      row.exportName,
      row.profile,
      row.operation,
      row.adapter,
    ]);
  if (
    exact.length !== input.profile.hostBindings.length ||
    exact.some((row, index) => identity(row) !== identity(input.profile.hostBindings[index]!))
  )
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "server host bridge identity/export/profile differs from admitted material",
    );
  const rows = [];
  for (const binding of exact) {
    const path = serverInterpreterEnvironmentModulePath(binding.specifier);
    let namespace = input.namespaces.get(path);
    if (namespace === undefined) {
      namespace = await input.importModule(path);
      input.namespaces.set(path, namespace);
    }
    // A platform module (capability, schema, reactive data) is itself the namespace a `*` row
    // binds; a package bridge exports its package's namespace as `"*"`.
    if (binding.exportName === "*" && !path.startsWith(INTERPRETER_LIBRARY_PREFIX)) {
      rows.push({ binding, value: namespace });
      continue;
    }
    if (!Object.hasOwn(namespace, binding.exportName))
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "server host bridge omitted its admitted export",
      );
    rows.push({ binding, value: namespace[binding.exportName] });
  }
  return createSharedHostBindingRegistry(rows, input.profile.callGrants, input.previous);
}
