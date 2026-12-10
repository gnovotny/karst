/**
 * Import targets. An import node stores what it names, not how it
 * was spelled: a canonical project path, a package name, or the importer-relative join of a project
 * specifier that names no module. The printer derives the specifier (`importTargetSpecifier`), so
 * adding `api.tsx` next to `api.ts` does not change an importer that names `api.ts`.
 */
import {
  ImportDecl,
  ImportType,
  Module,
  NamespaceImportDecl,
  SideEffectImport,
} from "./generated/nodes.gen";
import { isProjectSpecifier } from "./project-path";
import type { NodeLike } from "./schema/node-family";
import {
  dirOf,
  isCanonicalProjectCssPath,
  isCanonicalProjectModulePath,
  joinRelative,
  relativeSpecifier,
  resolveCssSpecifier,
  resolveProjectSpecifier,
  type ProjectPathLookup,
} from "./project-path";

export const IMPORT_TARGET_KINDS = ["project", "package", "unresolved"] as const;
export type ImportTargetKind = (typeof IMPORT_TARGET_KINDS)[number];

export interface ImportTargetV1 {
  readonly kind: ImportTargetKind;
  readonly target: string;
}

/** Import statement kinds: every top-level statement that names a module. */
const IMPORT_STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "ImportDecl",
  "NamespaceImportDecl",
  "SideEffectImport",
]);

/** The target of an import node (`ImportDecl`, `NamespaceImportDecl`, `SideEffectImport`, `ImportType`). */
export function importTargetOf(node: NodeLike): ImportTargetV1 | undefined {
  if (ImportDecl.is(node))
    return { kind: ImportDecl.targetKind(node), target: ImportDecl.target(node) };
  if (NamespaceImportDecl.is(node)) {
    return { kind: NamespaceImportDecl.targetKind(node), target: NamespaceImportDecl.target(node) };
  }
  if (SideEffectImport.is(node))
    return { kind: SideEffectImport.targetKind(node), target: SideEffectImport.target(node) };
  if (ImportType.is(node))
    return { kind: ImportType.targetKind(node), target: ImportType.target(node) };
  return undefined;
}

/** The `ImportDecl` flag of an `import type { … }` (or `export type { … } from`) statement. */
export const TYPE_ONLY_IMPORT_ATOM = "type-only";

/**
 * `import "server-only"`, upstream's server-only module marker: a `SideEffectImport` of this
 * package target. It names no installed package; neither host links it, and a marked module never
 * reaches the browser.
 */
export const SERVER_ONLY_MARKER = "server-only";

/** Whether `node` is the `import "server-only"` marker. */
export function isServerOnlyMarker(node: NodeLike): boolean {
  return (
    SideEffectImport.is(node) &&
    SideEffectImport.targetKind(node) === "package" &&
    SideEffectImport.target(node) === SERVER_ONLY_MARKER
  );
}

/** Per module NF, so an unchanged module is never scanned again. */
const SERVER_ONLY_MODULES = new WeakMap<NodeLike, boolean>();

/** Whether a module NF (a `Module` root) carries the `server-only` marker. */
export function moduleIsServerOnlyV1(module: NodeLike): boolean {
  const held = SERVER_ONLY_MODULES.get(module);
  if (held !== undefined) return held;
  const marked = Module.is(module) && Module.statements(module).some(isServerOnlyMarker);
  SERVER_ONLY_MODULES.set(module, marked);
  return marked;
}

/** `ImportDecl`, `NamespaceImportDecl` or `SideEffectImport`. */
export function isImportStatement(node: { readonly kind: string }): boolean {
  return IMPORT_STATEMENT_KINDS.has(node.kind);
}

/** The node atoms of a target. */
export function importTargetAtoms(target: ImportTargetV1): readonly [ImportTargetKind, string] {
  return [target.kind, target.target];
}

export function sameImportTarget(left: ImportTargetV1, right: ImportTargetV1): boolean {
  return left.kind === right.kind && left.target === right.target;
}

/** A joined project-relative path: no empty, `.` or `..` segment, no backslash, not absolute. */
export function isJoinedRelativePath(path: string): boolean {
  if (path.length === 0 || path.includes("\\")) return false;
  return path
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/** A package target: a specifier that is neither relative, absolute nor backslashed. */
export function isPackageImportTarget(target: string): boolean {
  return (
    target.length > 0 &&
    !isProjectSpecifier(target) &&
    !target.startsWith("/") &&
    !target.includes("\\")
  );
}

/** Whether `target` is well formed for its kind. A project CSS path is admitted only with `css`. */
export function isWellFormedImportTarget(target: ImportTargetV1, css = false): boolean {
  switch (target.kind) {
    case "project":
      return (
        isCanonicalProjectModulePath(target.target) ||
        (css && isCanonicalProjectCssPath(target.target))
      );
    case "package":
      return isPackageImportTarget(target.target);
    case "unresolved":
      return isJoinedRelativePath(target.target);
    default:
      return false;
  }
}

/** The plain relative specifier from `modulePath`'s directory to `path`, extension unchanged. */
export function plainRelativeSpecifier(modulePath: string, path: string): string {
  const dir = dirOf(modulePath);
  // A path below the importer's directory, neither with an empty segment, is the rest of the path.
  if (
    path.length > dir.length + 1 &&
    path.charCodeAt(dir.length) === 0x2f &&
    path.startsWith(dir) &&
    !hasEmptySegment(dir) &&
    !hasEmptySegment(path)
  ) {
    const relative = path.slice(dir.length + 1);
    return relative.startsWith(".") ? relative : `./${relative}`;
  }
  const fromDir = dirOf(modulePath)
    .split("/")
    .filter((part) => part.length > 0);
  const toParts = path.split("/").filter((part) => part.length > 0);
  let common = 0;
  while (
    common < fromDir.length &&
    common < toParts.length - 1 &&
    fromDir[common] === toParts[common]
  )
    common += 1;
  const segments = [
    ...Array.from({ length: fromDir.length - common }, () => ".."),
    ...toParts.slice(common),
  ];
  const relative = segments.join("/");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

function hasEmptySegment(path: string): boolean {
  return path.length === 0 || path.startsWith("/") || path.endsWith("/") || path.includes("//");
}

/**
 * The one spelling of a target in `modulePath`: a project module prints `relativeSpecifier`'s
 * spelling (extension only when `.ts` and `.tsx` twins exist; `.css` as is), a package its name,
 * and an unresolved target its plain relative path, extension as written.
 */
export function importTargetSpecifier(
  target: ImportTargetV1,
  modulePath: string,
  knownPaths: ProjectPathLookup,
): string {
  switch (target.kind) {
    case "package":
      return target.target;
    case "project":
      return target.target.endsWith(".css")
        ? plainRelativeSpecifier(modulePath, target.target)
        : relativeSpecifier(modulePath, target.target, knownPaths);
    case "unresolved":
      return plainRelativeSpecifier(modulePath, target.target);
  }
}

/**
 * The twin-independent spelling of a target in `modulePath`: a project path (module or CSS) or an
 * unresolved join as its plain relative path, extension as stored, and a package as its name. It
 * resolves to the same target whatever `.ts`/`.tsx` twins exist, so derived facts (the import
 * manifest, resolution query keys) spell with it; only print uses `importTargetSpecifier`.
 */
export function exactImportSpecifier(target: ImportTargetV1, modulePath: string): string {
  return target.kind === "package"
    ? target.target
    : plainRelativeSpecifier(modulePath, target.target);
}

/** Why a specifier has no target. */
export type ImportTargetRefusal =
  | { readonly refusal: "escape" }
  | { readonly refusal: "invalid-package" }
  /** A project specifier that joins to no canonical project path (`.` from the root, `./my file.css`). */
  | { readonly refusal: "invalid-path" };

export function isImportTargetRefusal(
  value: ImportTargetV1 | ImportTargetRefusal,
): value is ImportTargetRefusal {
  return "refusal" in value;
}

/**
 * The target `specifier` names from `modulePath` against the known project paths: a resolved
 * project module or CSS path, a package, or the unresolved join of a project specifier that names
 * no module. An escaping specifier and a malformed package name have none.
 */
export function resolveImportTarget(
  modulePath: string,
  specifier: string,
  knownPaths: ProjectPathLookup,
): ImportTargetV1 | ImportTargetRefusal {
  if (!isProjectSpecifier(specifier)) {
    return isPackageImportTarget(specifier)
      ? { kind: "package", target: specifier }
      : { refusal: "invalid-package" };
  }
  if (specifier.endsWith(".css")) {
    const css = resolveCssSpecifier(modulePath, specifier);
    if (css === null) return { refusal: "escape" };
    return isCanonicalProjectCssPath(css)
      ? { kind: "project", target: css }
      : { refusal: "invalid-path" };
  }
  const joined = joinRelative(modulePath, specifier);
  if (joined === null) return { refusal: "escape" };
  if (!isJoinedRelativePath(joined)) return { refusal: "invalid-path" };
  const resolution = resolveProjectSpecifier(modulePath, specifier, knownPaths);
  switch (resolution.kind) {
    case "resolved":
      return { kind: "project", target: resolution.path };
    default:
      return { kind: "unresolved", target: joined };
  }
}
