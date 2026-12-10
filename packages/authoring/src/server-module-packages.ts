/**
 * Server package admission. A leaf shared by publication and by narrow admission paths that must
 * not load the publisher.
 */
import {
  AUTHORED_DRIZZLE_ORM_SPECIFIERS,
  SERVER_LOADED_KARST_ENTRIES,
} from "@karst/app-host/publication";

/**
 * The package roster of strict interpreted server code and of the program server dependency port
 * (strict interpretation keeps its binding rule). Server ESM and relaxed
 * interpreted modules use the project's {@link BareImportRule} instead.
 */
export const SERVER_MODULE_PACKAGE_ROSTER: ReadonlySet<string> = new Set([
  "@kobalte/core",
  "@solidjs/meta",
  "@solidjs/router",
  "@solidjs/web",
  "drizzle-orm",
  "solid-js",
  "zod",
]);

function packageRootOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/**
 * Whether the strict roster admits this bare package specifier: its package is on
 * {@link SERVER_MODULE_PACKAGE_ROSTER} and, for drizzle-orm, the entry is an authored one. Node
 * builtins and reserved Karst modules are separate.
 */
export function isServerModulePackageSpecifier(specifier: string): boolean {
  const packageRoot = packageRootOf(specifier);
  return (
    SERVER_MODULE_PACKAGE_ROSTER.has(packageRoot) &&
    (packageRoot !== "drizzle-orm" || AUTHORED_DRIZZLE_ORM_SPECIFIERS.has(specifier))
  );
}

/**
 * KST_IMPORT_NOT_DIRECT_DEPENDENCY: an authored bare import names a package that is neither a direct
 * dependency of the root `package.json` nor a release package. The repair adds the dependency.
 */
export interface BareImportRefusalV1 {
  readonly code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY";
  readonly fault: "user";
  readonly params: Readonly<{
    specifier: string;
    package: string;
    reason: "transitive-only" | "not-installed";
  }>;
  readonly repair: Readonly<{
    id: "add-direct-dependency";
    params: Readonly<{ package: string; specifier: string }>;
  }>;
}

/**
 * The project's rule for an authored bare package import in server ESM and relaxed interpreted
 * modules: null admits it, otherwise the refusal. The project service builds it from its
 * dependency state (`checkBareImport`).
 */
export interface BareImportRule {
  (specifier: string): BareImportRefusalV1 | null;
  /**
   * The dependency state the rule and the server's package links derive from: the project's
   * dependency identity. It keys every retained emission that ran the rule
   * and enters the identity of each server image that links packages.
   */
  readonly identity: string;
}

/** A {@link BareImportRule} over `check`, named by the dependency `identity` it reads. */
export function bareImportRuleV1(
  identity: string,
  check: (specifier: string) => BareImportRefusalV1 | null,
): BareImportRule {
  if (identity.length === 0) throw new TypeError("a bare import rule needs a dependency identity");
  return Object.freeze(Object.assign((specifier: string) => check(specifier), { identity }));
}

/**
 * Release packages with no server copy: the server Solid kernel exposes no `@solidjs/signals`
 * entry (a second copy would be a second reactive graph), and the `karst` package's
 * non-reserved entries are client modules (normalization already refuses them, KST_UNRESOLVED_IMPORT), except
 * `SERVER_LOADED_KARST_ENTRIES` (`@karst/app-host`).
 */
const SERVER_UNAVAILABLE_RELEASE_PACKAGES: ReadonlySet<string> = new Set([
  "@solidjs/signals",
  "karst",
]);

/** Whether server code cannot load bare `specifier`: a release package with no server copy. */
export function hasNoServerCopy(specifier: string): boolean {
  return (
    SERVER_UNAVAILABLE_RELEASE_PACKAGES.has(packageRootOf(specifier)) &&
    !SERVER_LOADED_KARST_ENTRIES.includes(specifier)
  );
}

/** The release packages every project has, without its dependency state. */
const RELEASE_PACKAGES: ReadonlySet<string> = new Set([
  "@solidjs/meta",
  "@solidjs/router",
  "@solidjs/signals",
  "@solidjs/web",
  "drizzle-orm",
  "solid-js",
  "karst",
]);

/**
 * The rule of a publication given no dependency state: only release packages are admitted, from
 * the runtime, as for a project whose `package.json` declares nothing else.
 */
export const RELEASE_PACKAGES_ONLY: BareImportRule = bareImportRuleV1(
  "release-packages-only",
  (specifier) => {
    const name = packageRootOf(specifier);
    if (RELEASE_PACKAGES.has(name)) return null;
    return Object.freeze({
      code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      fault: "user",
      params: Object.freeze({ specifier, package: name, reason: "not-installed" }),
      repair: Object.freeze({
        id: "add-direct-dependency",
        params: Object.freeze({ package: name, specifier }),
      }),
    });
  },
);
