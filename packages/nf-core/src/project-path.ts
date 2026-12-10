/**
 * Canonical project path grammar and specifier resolution.
 *
 * One owner for `.ts` / `.tsx` admission, explicit-extension resolution, and
 * extensionless lookup. Callers must not append `.tsx` themselves.
 */
/**
 * Is `specifier` relative project syntax (`./`, `../`, `.`, `..`, empty), rather than a module
 * outside the project? One owner for the question; `resolveSpecifier` delegates its first test
 * here.
 */
export function isProjectSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier === "" ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

/**
 * A whole path segment in the route-file convention: `[param]`,
 * `[[optional]]`, `[...rest]` or `(group)`. Partial-segment forms such as `post-[id]` are refused.
 */
const ROUTE_SEGMENT = String.raw`\[\[[A-Za-z_][A-Za-z0-9_]*\]\]|\[(?:\.\.\.)?[A-Za-z_][A-Za-z0-9_]*\]|\([A-Za-z0-9][A-Za-z0-9\-_]*\)`;

/**
 * Repo-relative forward-slash `.ts` / `.tsx` paths (ASCII mixed case; no backslash). Every
 * segment is ordinary or a whole route-convention segment; dots appear only in the file
 * extension parts or inside `[...rest]`, so no segment can be `.` or `..`.
 */
const PROJECT_PATH_RE = new RegExp(
  String.raw`^(?:[A-Za-z0-9][A-Za-z0-9\-_]*|${ROUTE_SEGMENT})(?:/(?:[A-Za-z0-9\-_]*|${ROUTE_SEGMENT}))*` +
    String.raw`(\.[A-Za-z0-9][A-Za-z0-9\-_]*)*\.(ts|tsx)$`,
  "u",
);

export function isCanonicalProjectModulePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    !path.endsWith(".d.ts") &&
    !path.includes("\\") &&
    PROJECT_PATH_RE.test(path) &&
    !path.split("/").some((segment) => segment === "." || segment === "..")
  );
}

/** A canonical project-relative directory: ordinary segments, no trailing slash (e.g. `src/routes`). */
const PROJECT_DIRECTORY_RE = /^[A-Za-z0-9][A-Za-z0-9\-_]*(?:\/[A-Za-z0-9][A-Za-z0-9\-_]*)*$/u;

export function isCanonicalProjectDirectoryPath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 256 && PROJECT_DIRECTORY_RE.test(path);
}

/** A project CSS path: the module path grammar with a `.css` extension (what `resolveCssSpecifier` joins). */
const PROJECT_CSS_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9\-_/]*(\.[A-Za-z0-9][A-Za-z0-9\-_]*)*\.css$/;

export function isCanonicalProjectCssPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    !path.includes("..") &&
    !path.includes("\\") &&
    PROJECT_CSS_PATH_RE.test(path)
  );
}

export function isProjectModuleExtension(path: string): boolean {
  return !path.endsWith(".d.ts") && (path.endsWith(".tsx") || path.endsWith(".ts"));
}

export function stripProjectExtension(path: string): string {
  if (path.endsWith(".tsx")) return path.slice(0, -4);
  if (path.endsWith(".ts")) return path.slice(0, -3);
  return path;
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

/** The project-relative join of a relative specifier against its importer, or null when it escapes. */
export function joinRelative(fromPath: string, specifier: string): string | null {
  if (!isProjectSpecifier(specifier)) return null;
  const parts = dirOf(fromPath)
    .split("/")
    .filter((p) => p.length > 0);
  for (const seg of specifier.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join("/");
}

export type ProjectSpecifierResolution =
  | { readonly kind: "resolved"; readonly path: string }
  | { readonly kind: "not-project" }
  | { readonly kind: "escape" }
  | { readonly kind: "missing" };

export type ProjectSpecifierClass = "project" | "escape" | "external";

/** Classify relative project syntax without inventing or resolving a module identity. */
export function classifyProjectSpecifier(
  fromPath: string,
  specifier: string,
): ProjectSpecifierClass {
  if (!isProjectSpecifier(specifier)) return "external";
  return joinRelative(fromPath, specifier) === null ? "escape" : "project";
}

function explicitModulePath(joined: string): string | null {
  if (joined.endsWith(".d.ts")) return null;
  if (joined.endsWith(".tsx") || joined.endsWith(".ts")) return joined;
  return null;
}

/** Membership in the complete project module path set; resolution needs nothing else. */
export type ProjectPathLookup = Pick<ReadonlySet<string>, "has">;

/**
 * Resolve a relative `./` / `../` specifier against known project paths.
 * Explicit `.ts` / `.tsx` match exactly. Extensionless specifiers match the
 * `.ts` or the `.tsx` module. A project never holds both: the save gate refuses
 * the pair (KST_MODULE_PATH_INVALID `module-twin`) and semantic batches never create one, so a
 * path set holding both is a caller fault, never a silent choice.
 */
export function resolveProjectSpecifier(
  fromPath: string,
  specifier: string,
  knownPaths: ProjectPathLookup,
): ProjectSpecifierResolution {
  const joined = joinRelative(fromPath, specifier);
  if (joined === null) {
    return isProjectSpecifier(specifier) ? { kind: "escape" } : { kind: "not-project" };
  }
  const explicit = explicitModulePath(joined);
  if (explicit !== null) {
    return knownPaths.has(explicit) ? { kind: "resolved", path: explicit } : { kind: "missing" };
  }
  const tsPath = `${joined}.ts`;
  const tsxPath = `${joined}.tsx`;
  const hasTs = knownPaths.has(tsPath);
  const hasTsx = knownPaths.has(tsxPath);
  if (hasTs && hasTsx)
    throw new TypeError(
      `project path set holds both ${tsPath} and ${tsxPath}; the save gate refuses .ts / .tsx twins (KST_MODULE_PATH_INVALID)`,
    );
  if (hasTs) return { kind: "resolved", path: tsPath };
  if (hasTsx) return { kind: "resolved", path: tsxPath };
  return { kind: "missing" };
}

/**
 * Resolve a relative `./` / `../` specifier against the complete admitted
 * project path set. Extensionless lookup is unique-or-null and never invents
 * a module identity.
 */
export function resolveSpecifier(
  fromPath: string,
  specifier: string,
  knownPaths: ProjectPathLookup,
): string | null {
  const resolved = resolveProjectSpecifier(fromPath, specifier, knownPaths);
  return resolved.kind === "resolved" ? resolved.path : null;
}

/** Resolve a relative `.css` specifier to a project-relative CSS path, or null. */
export function resolveCssSpecifier(fromPath: string, specifier: string): string | null {
  if (!isProjectSpecifier(specifier) || !specifier.endsWith(".css")) return null;
  return joinRelative(fromPath, specifier);
}

function twinsExist(toPath: string, knownPaths: ProjectPathLookup): boolean {
  const stem = stripProjectExtension(toPath);
  return knownPaths.has(`${stem}.ts`) && knownPaths.has(`${stem}.tsx`);
}

/** Shortest relative specifier from `fromPath` to `toPath`. */
export function relativeSpecifier(
  fromPath: string,
  toPath: string,
  knownPaths: ProjectPathLookup,
): string {
  const keepExtension = twinsExist(toPath, knownPaths);
  const printedTo = keepExtension ? toPath : stripProjectExtension(toPath);
  const fromDir = dirOf(fromPath)
    .split("/")
    .filter((p) => p.length > 0);
  const toParts = printedTo.split("/").filter((p) => p.length > 0);
  const toDir = toParts.slice(0, -1);
  const toFile = toParts[toParts.length - 1]!;
  let common = 0;
  while (common < fromDir.length && common < toDir.length && fromDir[common] === toDir[common]) {
    common++;
  }
  const ups = fromDir.length - common;
  const down = [...toDir.slice(common), toFile];
  const segs = [...Array.from({ length: ups }, () => ".."), ...down];
  const rel = segs.join("/") || toFile;
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export function projectPathSet(
  files: ReadonlyArray<{ readonly path: string }>,
): ReadonlySet<string> {
  return new Set(files.map((file) => file.path));
}
