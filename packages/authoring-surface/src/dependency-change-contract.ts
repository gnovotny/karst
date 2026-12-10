/**
 * Dependency operations: the request and result shapes shared by the
 * product-agent tools, the Helm route, the control method and project inspection.
 */
import { isTarballUrl, unsupportedSource } from "@karst/dependencies/specifier";

export type DependencyOperationV1 =
  | { readonly kind: "add"; readonly name: string; readonly range?: string; readonly dev?: boolean }
  | { readonly kind: "remove"; readonly name: string }
  | { readonly kind: "update"; readonly name?: string; readonly range?: string };

/** What changed the dependency files: an operation, a change observed on disk, a restore, or vendoring URL imports. */
export type DependencyChangeOriginV1 =
  | DependencyOperationV1["kind"]
  | "observed"
  | "restore"
  | "vendor";

export type DependencyChangeOutcomeV1 =
  /** A dependency revision was accepted and the service runs the new dependency identity. */
  | "accepted"
  /** The dependency files already held the requested state; nothing changed. */
  | "unchanged"
  /** Under `packages.approval: "explicit"`: new package names wait for a human. */
  | "confirmation-required"
  /** The change was refused; the kept dependency files were written back and installed. */
  | "refused"
  /** A human declined the held change; nothing was installed. */
  | "declined"
  /** A newer change replaced the held one before it was confirmed; nothing was installed. */
  | "superseded"
  /**
   * No dependency change can be admitted now (a historical view is selected); nothing changed,
   * and a change waiting for confirmation stays waiting.
   */
  | "held";

export interface DependencyChangeDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: {
    readonly id: string;
    readonly params: Readonly<Record<string, string | number | boolean | null | readonly string[]>>;
  };
}

/** A package name the candidate lockfile adds, with what the registry lists for it. */
export interface DependencyNewPackageV1 {
  readonly name: string;
  readonly versions: readonly string[];
  /** Registry maintainer names; empty when the registry lists none or could not be read. */
  readonly maintainers: readonly string[];
}

/**
 * A direct dependency whose locked version an accepted change moved: `from` null for a package
 * the change declared, `to` null for one it removed; a version is null where the lockfile locks none.
 */
export interface DependencyVersionChangeV2 {
  readonly name: string;
  readonly from: string | null;
  readonly to: string | null;
}

export interface DependencyChangeResultV2 {
  readonly revision: 2;
  readonly outcome: DependencyChangeOutcomeV1;
  /** Stable for one candidate; the id `karst confirm` and Helm resolve a held change by. */
  readonly changeId: string;
  readonly origin: DependencyChangeOriginV1;
  /** The dependency identity serving after the change (the prior one unless accepted). */
  readonly dependencyIdentity: string | null;
  readonly acceptedRevisionId: string | null;
  /** Present with `confirmation-required`: every package name new to the lockfile. */
  readonly newPackages: readonly DependencyNewPackageV1[];
  /**
   * Of an accepted change, the direct dependencies (declared in `package.json`) it added, removed
   * or moved to another locked version, sorted by name; empty otherwise. Packages they depend on
   * are not listed.
   */
  readonly changed: readonly DependencyVersionChangeV2[];
  /** Coded warnings of an accepted change (KST_INSTALL_SCRIPT_SKIPPED skipped install script, KST_PEER_EXCLUDES_RELEASE_VERSION peer range, KST_RELEASE_PIN_OUTSIDE_RANGE closure pin outside a range). */
  readonly warnings: readonly DependencyChangeDiagnosticV1[];
  /** Why a change was refused, declined, superseded or held; empty otherwise. */
  readonly diagnostics: readonly DependencyChangeDiagnosticV1[];
}

/** A package the accepted `package.json` declares directly. */
export interface DirectDependencyV1 {
  readonly name: string;
  /** The specifier `package.json` declares. */
  readonly range: string;
  /** The version the accepted lockfile locks; null when it locks none. */
  readonly version: string | null;
  /** Declared under `devDependencies` and not under `dependencies` or `optionalDependencies`. */
  readonly dev: boolean;
  /** A release package: it changes only with `karst upgrade`, so remove and update refuse it. */
  readonly release: boolean;
}

/**
 * Inspection of the dependency transaction: the held change, if any, the last settled one, how
 * changes that waited for confirmation ended, and the accepted revision's direct dependencies by
 * name.
 */
export interface DependencyChangeStatusV2 {
  readonly pending: DependencyChangeResultV2 | null;
  readonly last: DependencyChangeResultV2 | null;
  /**
   * The last result of each change that waited for confirmation and then settled (confirmed,
   * declined or superseded), oldest first, at most {@link MAX_ENDED}; kept for the service's
   * lifetime only.
   */
  readonly ended: readonly DependencyChangeResultV2[];
  /**
   * The ids of changes that asked for confirmation and have not settled: the held one, and one a
   * confirm is installing. A held change's id in neither this nor `ended` is one the service no
   * longer knows (it restarted, or the ending fell out of `ended`).
   */
  readonly waiting: readonly string[];
  readonly direct: readonly DirectDependencyV1[];
}

/** How many held changes' endings a status lists. */
export const MAX_ENDED = 64;

const OUTCOMES: readonly DependencyChangeOutcomeV1[] = [
  "accepted",
  "unchanged",
  "confirmation-required",
  "refused",
  "declined",
  "superseded",
  "held",
];
const ORIGINS: readonly DependencyChangeOriginV1[] = [
  "add",
  "remove",
  "update",
  "observed",
  "restore",
  "vendor",
];
/** npm's package name rule: optional `@scope/`, lowercase URL-safe characters, at most 214. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u;
const MAX_RANGE = 256;
/** Bounds of a status's direct list: entries, and the length of a declared specifier and of a locked version. */
const MAX_DIRECT = 1000;
const MAX_SPECIFIER = 2048;
/** The longest locked version a status entry or a `changed` entry carries. */
export const MAX_VERSION = 256;

function record(
  value: unknown,
  at: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const keys = Object.keys(value);
  for (const key of keys) {
    if (!required.includes(key) && !optional.includes(key))
      throw new TypeError(`${at} has unknown field ${key}`);
  }
  for (const key of required)
    if (!Object.hasOwn(value, key)) throw new TypeError(`${at}.${key} is required`);
  return value as Record<string, unknown>;
}

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0"))
    throw new TypeError(`${at} must be non-empty text`);
  return value;
}

/** A package name as npm accepts it; refuses anything else before a manager sees it. */
export function dependencyPackageNameV1(value: unknown, at: string): string {
  const name = text(value, at);
  if (name.length > 214 || !PACKAGE_NAME.test(name))
    throw new TypeError(`${at} is not an npm package name`);
  return name;
}

/**
 * A semver range, a dist-tag or an `https:` tarball URL the lockfile model accepts (KST_DEPENDENCY_SOURCE_UNSUPPORTED's
 * rule: no `http:`, git or local source). Whitespace inside a range is allowed, shell syntax is not.
 */
export function dependencyRangeV1(value: unknown, at: string): string {
  const range = text(value, at);
  const accepted = isTarballUrl(range)
    ? !/\s/u.test(range) && unsupportedSource("", range) === null
    : /^[0-9A-Za-z.*^~<>=|\- +x]+$/u.test(range) && range.trim() === range;
  if (range.length > MAX_RANGE || !accepted)
    throw new TypeError(`${at} is not a version range, dist-tag or https: tarball URL`);
  return range;
}

/** The exact operation of one `dependency_*` request. */
export function ownDependencyOperationV1(
  kind: DependencyOperationV1["kind"],
  value: unknown,
): DependencyOperationV1 {
  const at = `dependency_${kind} request`;
  if (kind === "add") {
    const row = record(value, at, ["name"], ["range", "dev"]);
    if (row.dev !== undefined && typeof row.dev !== "boolean")
      throw new TypeError(`${at}.dev must be a boolean`);
    return Object.freeze({
      kind,
      name: dependencyPackageNameV1(row.name, `${at}.name`),
      ...(row.range === undefined ? {} : { range: dependencyRangeV1(row.range, `${at}.range`) }),
      ...(row.dev === true ? { dev: true } : {}),
    });
  }
  if (kind === "remove") {
    const row = record(value, at, ["name"]);
    return Object.freeze({ kind, name: dependencyPackageNameV1(row.name, `${at}.name`) });
  }
  const row = record(value, at, [], ["name", "range"]);
  if (row.range !== undefined && row.name === undefined)
    throw new TypeError(`${at}.range requires name`);
  return Object.freeze({
    kind,
    ...(row.name === undefined ? {} : { name: dependencyPackageNameV1(row.name, `${at}.name`) }),
    ...(row.range === undefined ? {} : { range: dependencyRangeV1(row.range, `${at}.range`) }),
  });
}

function stringList(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return Object.freeze(value.map((item, index) => text(item, `${at}[${String(index)}]`)));
}

function ownDiagnostic(value: unknown, at: string): DependencyChangeDiagnosticV1 {
  const row = record(value, at, ["code", "fault", "message"], ["repair"]);
  if (typeof row.code !== "string" || !/^KST_[A-Z0-9_]+$/u.test(row.code))
    throw new TypeError(`${at}.code is invalid`);
  if (row.fault !== "user" && row.fault !== "system") throw new TypeError(`${at}.fault is invalid`);
  let repair: DependencyChangeDiagnosticV1["repair"];
  if (row.repair !== undefined) {
    const owned = record(row.repair, `${at}.repair`, ["id", "params"]);
    const params = record(
      owned.params,
      `${at}.repair.params`,
      [],
      Object.keys(owned.params as object),
    );
    repair = Object.freeze({
      id: text(owned.id, `${at}.repair.id`),
      params: Object.freeze(
        Object.fromEntries(
          Object.entries(params).map(([key, item]) => {
            if (Array.isArray(item)) return [key, stringList(item, `${at}.repair.params.${key}`)];
            if (
              item !== null &&
              typeof item !== "string" &&
              typeof item !== "number" &&
              typeof item !== "boolean"
            ) {
              throw new TypeError(`${at}.repair.params.${key} is invalid`);
            }
            return [key, item];
          }),
        ),
      ),
    });
  }
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: text(row.message, `${at}.message`),
    ...(repair === undefined ? {} : { repair }),
  });
}

/** Own a result on both public transports; refuses a result whose outcome lacks its evidence. */
export function ownDependencyChangeResultV2(value: unknown): DependencyChangeResultV2 {
  const at = "dependency change result";
  const row = record(value, at, [
    "revision",
    "outcome",
    "changeId",
    "origin",
    "dependencyIdentity",
    "acceptedRevisionId",
    "newPackages",
    "changed",
    "warnings",
    "diagnostics",
  ]);
  if (row.revision !== 2) throw new TypeError(`${at}.revision must be 2`);
  if (!OUTCOMES.includes(row.outcome as DependencyChangeOutcomeV1))
    throw new TypeError(`${at}.outcome is invalid`);
  if (!ORIGINS.includes(row.origin as DependencyChangeOriginV1))
    throw new TypeError(`${at}.origin is invalid`);
  if (
    !Array.isArray(row.newPackages) ||
    !Array.isArray(row.changed) ||
    !Array.isArray(row.warnings) ||
    !Array.isArray(row.diagnostics)
  ) {
    throw new TypeError(`${at} lists must be arrays`);
  }
  const outcome = row.outcome as DependencyChangeOutcomeV1;
  const newPackages = Object.freeze(
    row.newPackages.map((item, index) => {
      const pkg = record(item, `${at}.newPackages[${String(index)}]`, [
        "name",
        "versions",
        "maintainers",
      ]);
      return Object.freeze({
        name: text(pkg.name, `${at}.newPackages[${String(index)}].name`),
        versions: stringList(pkg.versions, `${at}.newPackages[${String(index)}].versions`),
        maintainers: stringList(pkg.maintainers, `${at}.newPackages[${String(index)}].maintainers`),
      });
    }),
  );
  const diagnostics = Object.freeze(
    row.diagnostics.map((item, index) =>
      ownDiagnostic(item, `${at}.diagnostics[${String(index)}]`),
    ),
  );
  const failed =
    outcome === "refused" ||
    outcome === "declined" ||
    outcome === "superseded" ||
    outcome === "held";
  if (failed !== diagnostics.length > 0)
    throw new TypeError(`${at}.diagnostics do not match its outcome`);
  if ((outcome === "confirmation-required") !== newPackages.length > 0) {
    throw new TypeError(`${at}.newPackages do not match its outcome`);
  }
  const acceptedRevisionId =
    row.acceptedRevisionId === null
      ? null
      : text(row.acceptedRevisionId, `${at}.acceptedRevisionId`);
  if ((outcome === "accepted") !== (acceptedRevisionId !== null)) {
    throw new TypeError(`${at}.acceptedRevisionId does not match its outcome`);
  }
  let prior = "";
  const changed = Object.freeze(
    row.changed.map((item, index) => {
      const here = `${at}.changed[${String(index)}]`;
      const change = record(item, here, ["name", "from", "to"]);
      const name = bounded(change.name, `${here}.name`, 214);
      if (name <= prior) throw new TypeError(`${here}.name is not after the previous name`);
      prior = name;
      const version = (value: unknown, field: string) =>
        value === null ? null : bounded(value, `${here}.${field}`, MAX_VERSION);
      const from = version(change.from, "from");
      const to = version(change.to, "to");
      if (from === to) throw new TypeError(`${here} does not change its version`);
      return Object.freeze({ name, from, to });
    }),
  );
  if (outcome !== "accepted" && changed.length > 0)
    throw new TypeError(`${at}.changed does not match its outcome`);
  return Object.freeze({
    revision: 2,
    outcome,
    changeId: text(row.changeId, `${at}.changeId`),
    origin: row.origin as DependencyChangeOriginV1,
    dependencyIdentity:
      row.dependencyIdentity === null
        ? null
        : text(row.dependencyIdentity, `${at}.dependencyIdentity`),
    acceptedRevisionId,
    newPackages,
    changed,
    warnings: Object.freeze(
      row.warnings.map((item, index) => ownDiagnostic(item, `${at}.warnings[${String(index)}]`)),
    ),
    diagnostics,
  });
}

function bounded(value: unknown, at: string, max: number): string {
  const owned = text(value, at);
  if (owned.length > max) throw new TypeError(`${at} is longer than ${String(max)}`);
  return owned;
}

/** A declared specifier; empty is legal (`"foo": ""`, which npm reads as `*`). */
function specifier(value: unknown, at: string): string {
  if (typeof value !== "string" || value.includes("\0"))
    throw new TypeError(`${at} must be text without NUL`);
  if (value.length > MAX_SPECIFIER)
    throw new TypeError(`${at} is longer than ${String(MAX_SPECIFIER)}`);
  return value;
}

function ownDirectList(value: unknown, at: string): readonly DirectDependencyV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  if (value.length > MAX_DIRECT)
    throw new TypeError(`${at} has more than ${String(MAX_DIRECT)} entries`);
  let prior = "";
  return Object.freeze(
    value.map((item, index) => {
      const here = `${at}[${String(index)}]`;
      const row = record(item, here, ["name", "range", "version", "dev", "release"]);
      // The manifest's own names: older registry names are not all lowercase, so only the length is npm's.
      const name = bounded(row.name, `${here}.name`, 214);
      if (name <= prior) throw new TypeError(`${here}.name is not after the previous name`);
      prior = name;
      if (typeof row.dev !== "boolean") throw new TypeError(`${here}.dev must be a boolean`);
      if (typeof row.release !== "boolean")
        throw new TypeError(`${here}.release must be a boolean`);
      return Object.freeze({
        name,
        range: specifier(row.range, `${here}.range`),
        version: row.version === null ? null : bounded(row.version, `${here}.version`, MAX_VERSION),
        dev: row.dev,
        release: row.release,
      });
    }),
  );
}

export function ownDependencyChangeStatusV2(value: unknown): DependencyChangeStatusV2 {
  const at = "dependency change status";
  const row = record(value, at, ["pending", "last", "ended", "waiting", "direct"]);
  if (!Array.isArray(row.ended)) throw new TypeError(`${at}.ended must be an array`);
  if (row.ended.length > MAX_ENDED)
    throw new TypeError(`${at}.ended has more than ${String(MAX_ENDED)} entries`);
  if (!Array.isArray(row.waiting) || row.waiting.length > MAX_ENDED)
    throw new TypeError(`${at}.waiting must be an array of at most ${String(MAX_ENDED)} ids`);
  return Object.freeze({
    pending: row.pending === null ? null : ownDependencyChangeResultV2(row.pending),
    last: row.last === null ? null : ownDependencyChangeResultV2(row.last),
    ended: Object.freeze(row.ended.map((item) => ownDependencyChangeResultV2(item))),
    waiting: stringList(row.waiting, `${at}.waiting`),
    direct: ownDirectList(row.direct, `${at}.direct`),
  });
}

/** JSON schema of {@link DependencyChangeResultV2} for the MCP output schema. */
export const DEPENDENCY_CHANGE_RESULT_SCHEMA_V2 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    revision: Object.freeze({ const: 2 }),
    outcome: Object.freeze({ enum: OUTCOMES }),
    changeId: Object.freeze({ type: "string" }),
    origin: Object.freeze({ enum: ORIGINS }),
    dependencyIdentity: Object.freeze({ type: ["string", "null"] }),
    acceptedRevisionId: Object.freeze({ type: ["string", "null"] }),
    newPackages: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
    changed: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
    warnings: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
    diagnostics: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
  }),
  required: Object.freeze([
    "revision",
    "outcome",
    "changeId",
    "origin",
    "dependencyIdentity",
    "acceptedRevisionId",
    "newPackages",
    "changed",
    "warnings",
    "diagnostics",
  ]),
  additionalProperties: false,
});
