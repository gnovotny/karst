import {
  CANONICAL_DIGEST_HEX_LENGTH,
  isCanonicalId,
  bytesToHex,
  canonicalBytewiseCompare,
  sha256,
} from "@karst/crypto";
import { workCount, workObserved, workTimed } from "@karst/crypto/work";

import {
  RevisionManifestError,
  exactKeys,
  manifestError,
  ownArray,
  ownRecord,
  stringValue,
} from "./own-walk";
import { clientModuleUrl, isClientModuleUrlOf, RELEASE_MODULE_PREFIX } from "./client-module-url";
import { libraryBindingV1, type LibraryBindingV1 } from "./ecosystem-library-identities";
import { asReleaseImageId, type ReleaseImageId } from "./release-image";
import {
  currentClientApplicationPlanV1,
  type CurrentClientApplicationPlanV1,
} from "./current-client-application-plan";
import {
  certifiedSourceTargetV1,
  type CertifiedSourceTargetV1,
} from "./final-project-transition-codecs";
import { runtimeSignalPlanV1, type RuntimeSignalPlanV1 } from "./runtime-signal-plan";
import {
  admitNativeServerIdentitiesV1,
  type NativeServerIdentitiesV1,
} from "./native-solid-data-operations";
import type { SlotId } from "./site-table";

export { RevisionManifestError } from "./own-walk";
export {
  clientModuleUrl,
  isClientModuleUrlOf,
  RELEASE_MODULE_PREFIX,
  releaseModuleUrl,
} from "./client-module-url";

export interface ClientModuleRef {
  readonly url: string;
  readonly hash: string;
}

/** Content-authenticated identity consumed by the pre-bootstrap module broker. */
export type AuthoredImportTableId = string & {
  readonly __authoredImportTableId: unique symbol;
};

export type AdmittedDynamicImportTable = Readonly<{
  tableId: AuthoredImportTableId;
  /** Stable compiler scope, distinct from the revision-specific NF project identity. */
  compilerProjectId: string;
  importer: string;
  /** Canonical normalized identity of the importing module. */
  importerIdentity: string;
  entries: readonly Readonly<{
    authoredSpecifier: string;
    target:
      | Readonly<{ kind: "project-namespace"; namespaceId: string }>
      | Readonly<{
          kind: "module";
          ref: Readonly<{ url: string; hash: string; kind: "authored-dynamic" }>;
        }>;
  }>[];
}>;

export type AuthoredProjectNamespace = Readonly<{
  namespaceId: string;
  path: string;
  exports: readonly Readonly<{ authored: string; emitted: string }>[];
}>;

/** Content URL of a data file (a unit or NF record): the same digest form with `.json`. */
export function clientDataUrl(hash: string): string {
  return "/m/" + hash.replace(/:/g, "-") + ".json";
}

/**
 * Which content form a served `/m/b3-<hex>` or `/m/r/b3-<hex>.js` path has: `"module"` (`.js`, an
 * executable ES module) or `"data"` (`.json`, installed by the runtime, never imported). `null` for
 * any other path.
 */
export function clientContentPathForm(path: string): "module" | "data" | null {
  const match = CLIENT_CONTENT_PATH.exec(path);
  return match === null ? null : match[1] === "json" ? "data" : "module";
}

/**
 * There is no `executor` field.
 *
 * It named the client backend this revision runs on (`"interpreter" | "solid"`),
 * chosen per project by a partition the project service injected. With one client
 * backend there is nothing to choose, so the field is REMOVED rather than
 * pinned to a constant `"solid"` — a dead discriminator that every producer
 * writes and every consumer must still branch on is the state this removal
 * deletes.
 *
 * A frame that still carries the field is refused, never decoded into a
 * fallback. Object admission excludes `executor` from {@link REVISION_KEYS};
 * `exactKeys` refuses any key outside that roster.
 */
export interface RevisionManifest {
  readonly imageId: ReleaseImageId;
  readonly projectId: string;
  /** Exact source-independent compiler recipe; absent only on pre-accept compile artifacts. */
  readonly compilerExecutionId?: string;
  readonly library: readonly ClientModuleRef[];
  readonly cold: ClientModuleRef;
  readonly entry: SlotId;
  readonly ecosystemTouched: readonly string[];
  /** Exact-image dynamic-import authority admitted before the cold module executes. */
  readonly authoredImportTables?: readonly AdmittedDynamicImportTable[];
  readonly projectNamespaces?: readonly AuthoredProjectNamespace[];
  /** Present on final, certified delivery manifests; absent only on pre-accept compile artifacts. */
  readonly sourceTarget?: CertifiedSourceTargetV1;
  readonly applicationPlan?: CurrentClientApplicationPlanV1;
  readonly signalPlan?: RuntimeSignalPlanV1;
  /**
   * NF record authority. `record` names the client NF record by its data
   * content URL (`clientDataUrl(hash)`); the record lists the interpreted units. Absent when the
   * revision has no interpreted client code.
   */
  readonly interpreted?: Readonly<{ record: ClientModuleRef }>;
  /**
   * What the library link (`library[1]`) was linked against, read from its second line. The
   * browser decides whether the revision installs in place from it before importing the link.
   * Absent without a link, or for a link that names none.
   */
  readonly libraryBinding?: LibraryBindingV1;
  /**
   * `execution.runtimeTracking` of the project this image was compiled for.
   * Present only as `false`; absent means on. Interpreted and program hosts read it from the
   * installed image, where the compiled declarations carry the same decision.
   */
  readonly runtimeTracking?: false;
  /**
   * `execution.reactiveJournal` of the project. Present only as `true`. The
   * document's first boot installs the reactive journal when its manifest carries it; a later
   * manifest never installs or removes it.
   */
  readonly reactiveJournal?: true;
  /**
   * The image's generated single-flight publication; absent when the image has none. The
   * whole-root cold module does not export it, so a patch installs it without importing the
   * successor's cold module. Boot installs it with the root and at each successor commit whose
   * publication differs.
   */
  readonly singleFlightPublication?: NativeSingleFlightPublicationPlan;
}

export interface PatchDelta {
  readonly slot: SlotId;
  readonly url: string;
  readonly hash: string;
  readonly retryOf?: string;
}

export interface PatchManifest extends RevisionManifest {
  readonly compilerExecutionId: string;
  readonly predecessorImageId: ReleaseImageId | null;
  readonly retryOfImageId?: ReleaseImageId;
  readonly deltas: readonly PatchDelta[];
  readonly removed: readonly SlotId[];
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly applicationPlan: CurrentClientApplicationPlanV1;
  readonly signalPlan: RuntimeSignalPlanV1;
  /**
   * The image's record routes, one row per collection and full path pattern in route
   * order (a collection may have several), built by `nativeRecordRoutesV1` from its native route
   * rows; absent when it has none. Delivery owns them
   * for a client-owned root: its compiled module carries no native data. Boot publishes them before
   * the root renders or hydrates and at each successor commit.
   */
  readonly recordRoutes?: readonly RecordRouteV1[];
  /**
   * The image's list routes, one row per collection and full path without parameters in route
   * order, built by `nativeListRoutesV1`; absent when it has none. Delivered and published with `recordRoutes`.
   */
  readonly listRoutes?: readonly ListRouteV1[];
  /**
   * The module-scope slots of this image whose scope declares a class, each a delta slot, in
   * code-unit order; absent when none. Each run of such a scope mints a new class while signals
   * may hold instances of the old one, so a patch that selects or removes a class scope of the
   * installed image or of this one reloads the document instead of landing (Reload continuity).
   */
  readonly classScopes?: readonly SlotId[];
  /**
   * The image's server identity table (`nativeServerIdentitiesV1` of its native data); absent
   * when the image has no native data. Delivery owns it for a client-owned root, whose compiled
   * module embeds no server reference or query version of the single-flight roster. Boot installs
   * it before the root renders and at each successor commit.
   */
  readonly serverIdentities?: NativeServerIdentitiesV1;
}

/**
 * The generated single-flight publication of one compiled image: source-derived facts only. The
 * roster it is installed with (actions, active-view reads, optimistic mappings, with their server
 * references and query versions) is per-release data, `NativeServerIdentitiesV1`, read from the
 * release's carrier, so a server body edit changes no compiled byte.
 */
export interface NativeSingleFlightPublicationPlan {
  readonly revision: 2;
  /** Exact generated client-store slot containing the admitted Router instance. */
  readonly routerSlot: SlotId;
  /**
   * Present only for a file-routes Router: the authored entry slot that renders it. The server
   * render routes through `routerSlot` only when its entry is exactly this slot.
   */
  readonly renderedBy?: SlotId;
}

/** Validate a generated publication before either native Solid setup is installed. */
export function isNativeSingleFlightPublication(
  value: unknown,
): value is NativeSingleFlightPublicationPlan {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  const expected = Object.hasOwn(value, "renderedBy")
    ? ["revision", "routerSlot", "renderedBy"]
    : ["revision", "routerSlot"];
  if (
    keys.length !== expected.length ||
    !keys.every((key) => typeof key === "string" && expected.includes(key))
  )
    return false;
  const publication = value as Record<string, unknown>;
  const nonEmpty = (field: unknown): field is string =>
    typeof field === "string" && field.length > 0;
  return (
    publication.revision === 2 &&
    nonEmpty(publication.routerSlot) &&
    (!Object.hasOwn(publication, "renderedBy") ||
      (nonEmpty(publication.renderedBy) && publication.renderedBy !== publication.routerSlot))
  );
}

/** One record route of a client revision: the collection and its record page's full path pattern. */
export interface RecordRouteV1 {
  readonly collection: string;
  readonly path: string;
}

/** One list route of a client revision: the collection and its list page's full path. */
export interface ListRouteV1 {
  readonly collection: string;
  readonly path: string;
}

const B3_HASH = (value: unknown): value is string => isCanonicalId("b3:", value);
const AUTHORED_IMPORT_TABLE_ID = /^ait:sha256:[0-9a-f]{64}$/;
const CLIENT_CONTENT_PATH = new RegExp(
  `^\\/m\\/(?:r\\/b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js|b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.(js|json))$`,
);

/**
 * Sole identity mint for an authenticated import table. Property order and
 * object insertion order never enter the preimage; the mapping roster is
 * sorted bytewise by authored specifier and every resolved target field is
 * represented explicitly.
 */
export function mintAuthoredImportTableId(
  table: Omit<AdmittedDynamicImportTable, "tableId"> | AdmittedDynamicImportTable,
): AuthoredImportTableId {
  const id = workTimed("program.mint-authored-import-table-id", () =>
    mintOwnAuthoredImportTableId(table),
  );
  workCount("program.mint-authored-import-table-id.entries", table.entries.length);
  return id;
}

function mintOwnAuthoredImportTableId(
  table: Omit<AdmittedDynamicImportTable, "tableId"> | AdmittedDynamicImportTable,
): AuthoredImportTableId {
  const entries = [...table.entries]
    .sort((left, right) =>
      canonicalBytewiseCompare(left.authoredSpecifier, right.authoredSpecifier),
    )
    .map((entry) =>
      entry.target.kind === "project-namespace"
        ? [entry.authoredSpecifier, "project-namespace", entry.target.namespaceId]
        : [
            entry.authoredSpecifier,
            "module",
            entry.target.ref.url,
            entry.target.ref.hash,
            entry.target.ref.kind,
          ],
    );
  const payload = new TextEncoder().encode(
    JSON.stringify([
      "authored-import-table-v3",
      table.compilerProjectId,
      table.importer,
      table.importerIdentity,
      entries,
    ]),
  );
  return `ait:sha256:${bytesToHex(sha256(payload))}` as AuthoredImportTableId;
}

function isStructurallyEmptyRef(ref: ClientModuleRef): boolean {
  return ref.url === "" && ref.hash === "";
}

/**
 * What a ref may name: a module the project builds (`/m/`), a library module of either origin
 * (a release module at `/m/r/` or a project-built link), or interpreted data (`/m/*.json`).
 */
type ClientRefKind = "project" | "library" | "data";

const CLIENT_REF_PATH: Readonly<Record<ClientRefKind, string>> = {
  project: "/m/b3-<hex>.js",
  library: "/m/b3-<hex>.js or /m/r/b3-<hex>.js",
  data: "/m/b3-<hex>.json",
};

function checkClientModuleRef(
  ref: ClientModuleRef,
  label: string,
  issues: string[],
  kind: ClientRefKind,
  mismatchIssue = `${label}.url does not match ${label}.hash`,
): void {
  if (!B3_HASH(ref.hash)) {
    issues.push(`${label}.hash is not b3:<64 hex>`);
  }
  const form = clientContentPathForm(ref.url);
  const release = typeof ref.url === "string" && ref.url.startsWith(RELEASE_MODULE_PREFIX);
  if (kind === "data" ? form !== "data" : form !== "module" || (kind === "project" && release)) {
    issues.push(`${label}.url is not a same-origin ${CLIENT_REF_PATH[kind]} path`);
  } else if (
    B3_HASH(ref.hash) &&
    !(kind === "data"
      ? ref.url === clientDataUrl(ref.hash)
      : kind === "project"
        ? ref.url === clientModuleUrl(ref.hash)
        : isClientModuleUrlOf(ref.url, ref.hash))
  ) {
    issues.push(mismatchIssue);
  }
}

/** Counted per call with its library and import-table roster. */
export function validateRevisionManifest(m: RevisionManifest): readonly string[] {
  const issues = workTimed("program.validate-revision-manifest", () =>
    validateOwnRevisionManifest(m, false),
  );
  if (workObserved()) {
    workCount("program.validate-revision-manifest.library", m.library.length);
    workCount(
      "program.validate-revision-manifest.import-tables",
      m.authoredImportTables?.length ?? 0,
    );
  }
  return issues;
}

/**
 * `validateRevisionManifest` for a manifest whose source target, application plan and signal plan
 * the caller's own admission just normalized: the plans are read as they are, not normalized again.
 */
export function validateAdmittedRevisionManifest(m: RevisionManifest): readonly string[] {
  return workTimed("program.validate-revision-manifest", () =>
    validateOwnRevisionManifest(m, true),
  );
}

/** `normalized`: this process's own admission just normalized the three plans. */
function validateOwnRevisionManifest(m: RevisionManifest, normalized: boolean): readonly string[] {
  const issues: string[] = [];
  if (m.compilerExecutionId !== undefined && !B3_HASH(m.compilerExecutionId)) {
    issues.push("compilerExecutionId is not a canonical b3 digest");
  }
  const present = [m.sourceTarget, m.applicationPlan, m.signalPlan].filter(
    (v) => v !== undefined,
  ).length;
  if (present !== 0 && present !== 3) {
    issues.push("revision sourceTarget, applicationPlan, and signalPlan must be present together");
  }
  if (present === 3) {
    if (m.compilerExecutionId === undefined)
      issues.push("certified revision requires compilerExecutionId");
    try {
      const target = normalized ? m.sourceTarget! : certifiedSourceTargetV1(m.sourceTarget!);
      const plan = normalized
        ? m.applicationPlan!
        : currentClientApplicationPlanV1(m.applicationPlan!);
      const signalPlan = normalized ? m.signalPlan! : runtimeSignalPlanV1(m.signalPlan!);
      if (JSON.stringify(target) !== JSON.stringify(plan.sourceTarget)) {
        issues.push("applicationPlan.sourceTarget does not match revision sourceTarget");
      }
      if (plan.imageId !== m.imageId)
        issues.push("applicationPlan.imageId does not match revision imageId");
      if (target.head.projectId !== m.projectId)
        issues.push("sourceTarget project does not match revision projectId");
      if (JSON.stringify(target) !== JSON.stringify(signalPlan.sourceTarget)) {
        issues.push("signalPlan.sourceTarget does not match revision sourceTarget");
      }
      if (signalPlan.imageId !== m.imageId)
        issues.push("signalPlan.imageId does not match revision imageId");
    } catch {
      issues.push("revision source target, application plan, or signal plan is malformed");
    }
  }
  // The empty-cold rule was BICONDITIONAL on the discriminator —
  // an empty cold was required of an interpreter revision and forbidden of a
  // solid one, and both halves were issues. With one client backend every
  // revision is compiled, so a structurally empty cold is unconditionally
  // wrong and the "interpreter revision has a non-empty cold" half has no
  // subject left. The hash/URL grammar is still skipped on an empty ref so the
  // report names the missing cold once instead of two grammar failures about a
  // ref that was never there.
  if (isStructurallyEmptyRef(m.cold)) {
    issues.push("revision has an empty cold");
  } else {
    checkClientModuleRef(m.cold, "cold", issues, "project");
  }
  if (m.library.length === 0) {
    issues.push("library is empty");
  }
  m.library.forEach((ref, i) => checkClientModuleRef(ref, `library[${i}]`, issues, "library"));
  if (m.interpreted !== undefined) {
    checkClientModuleRef(m.interpreted.record, "interpreted.record", issues, "data");
  }
  const namespaces = new Set<string>();
  for (const [index, namespace] of (m.projectNamespaces ?? []).entries()) {
    if (namespaces.has(namespace.namespaceId)) {
      issues.push(`duplicate project namespace id: ${namespace.namespaceId}`);
    }
    namespaces.add(namespace.namespaceId);
    const authored = new Set<string>();
    for (const entry of namespace.exports) {
      if (authored.has(entry.authored)) {
        issues.push(`projectNamespaces[${index}] has duplicate export: ${entry.authored}`);
      }
      authored.add(entry.authored);
    }
  }
  const tableIds = new Set<string>();
  const importers = new Set<string>();
  for (const [index, table] of (m.authoredImportTables ?? []).entries()) {
    if (typeof table.compilerProjectId !== "string" || table.compilerProjectId.length === 0) {
      issues.push(`authoredImportTables[${index}].compilerProjectId must be nonempty`);
    }
    if (!AUTHORED_IMPORT_TABLE_ID.test(table.tableId)) {
      issues.push(`authoredImportTables[${index}].tableId is not ait:sha256:<64 hex>`);
    }
    if (
      AUTHORED_IMPORT_TABLE_ID.test(table.tableId) &&
      mintAuthoredImportTableId(table) !== table.tableId
    ) {
      issues.push(`authoredImportTables[${index}].tableId does not match authenticated contents`);
    }
    if (tableIds.has(table.tableId))
      issues.push(`duplicate authored import table id: ${table.tableId}`);
    if (importers.has(table.importer))
      issues.push(`duplicate authored import table importer: ${table.importer}`);
    tableIds.add(table.tableId);
    importers.add(table.importer);
    const specifiers = new Set<string>();
    for (const [entryIndex, entry] of table.entries.entries()) {
      if (specifiers.has(entry.authoredSpecifier)) {
        issues.push(
          `authoredImportTables[${index}] has duplicate specifier: ${entry.authoredSpecifier}`,
        );
      }
      specifiers.add(entry.authoredSpecifier);
      if (entry.target.kind === "project-namespace") {
        if (!namespaces.has(entry.target.namespaceId)) {
          issues.push(
            `authoredImportTables[${index}].entries[${entryIndex}] names an absent project namespace`,
          );
        }
      } else {
        checkClientModuleRef(
          entry.target.ref,
          `authoredImportTables[${index}].entries[${entryIndex}].target.ref`,
          issues,
          "library",
        );
      }
    }
  }
  return issues;
}

// `"executor"` left this roster. That is the object wire's whole
// refusal mechanism — `exactKeys` reports any key outside the roster as an
// extra key, so a pre-cutover frame carrying the discriminator is refused with
// a `RevisionManifestError` instead of being admitted with the field ignored.
const REVISION_KEYS = [
  "imageId",
  "projectId",
  "library",
  "cold",
  "entry",
  "ecosystemTouched",
] as const;
const PATCH_REQUIRED_KEYS = [
  "compilerExecutionId",
  "predecessorImageId",
  "deltas",
  "removed",
  "sourceTarget",
  "applicationPlan",
  "signalPlan",
] as const;
const PATCH_OPTIONAL_KEYS = [
  "retryOfImageId",
  "authoredImportTables",
  "projectNamespaces",
  "interpreted",
  "libraryBinding",
  "runtimeTracking",
  "reactiveJournal",
  "recordRoutes",
  "listRoutes",
  "classScopes",
  "serverIdentities",
  "singleFlightPublication",
] as const;

function imageId(value: unknown, at: string): ReleaseImageId {
  if (typeof value !== "string") return manifestError(`${at} must be a ReleaseImageId`);
  try {
    return asReleaseImageId(value);
  } catch {
    return manifestError(`${at} must be a ReleaseImageId`);
  }
}

function compilerExecutionId(value: unknown): string {
  if (!B3_HASH(value)) return manifestError("compilerExecutionId must be a canonical b3 digest");
  return value;
}

function ownRef(value: unknown, at: string): ClientModuleRef {
  const record = ownRecord(value, at);
  exactKeys(record, ["url", "hash"], [], at);
  return Object.freeze({
    url: stringValue(record.url, `${at}.url`),
    hash: stringValue(record.hash, `${at}.hash`),
  });
}

function ownListRoutes(value: unknown): readonly ListRouteV1[] {
  const seen = new Set<string>();
  const routes = ownArray(value, "patch manifest.listRoutes", (raw, index) => {
    const at = `patch manifest.listRoutes[${index}]`;
    const route = ownRecord(raw, at);
    exactKeys(route, ["collection", "path"], [], at);
    const collection = stringValue(route.collection, `${at}.collection`, false);
    const path = stringValue(route.path, `${at}.path`, false);
    if (collection.length === 0)
      return manifestError(`${at}.collection must be a non-empty collection`);
    if (!path.startsWith("/") || path.split("/").some((part) => /^[:*]|\?$/u.test(part))) {
      return manifestError(`${at}.path must be a full path without parameters`);
    }
    if (seen.has(JSON.stringify([collection, path])))
      return manifestError(`${at} repeats a collection and path`);
    seen.add(JSON.stringify([collection, path]));
    return Object.freeze({ collection, path });
  });
  if (routes.length === 0)
    return manifestError("patch manifest.listRoutes must be absent when empty");
  return Object.freeze(routes);
}

function ownRecordRoutes(value: unknown): readonly RecordRouteV1[] {
  const seen = new Set<string>();
  const routes = ownArray(value, "patch manifest.recordRoutes", (raw, index) => {
    const at = `patch manifest.recordRoutes[${index}]`;
    const route = ownRecord(raw, at);
    exactKeys(route, ["collection", "path"], [], at);
    const collection = stringValue(route.collection, `${at}.collection`, false);
    const path = stringValue(route.path, `${at}.path`, false);
    if (collection.length === 0)
      return manifestError(`${at}.collection must be a non-empty collection`);
    const params = path.split("/").filter((part) => /^[:*]/u.test(part));
    if (!path.startsWith("/") || params.length !== 1 || !/^:[^?*]+$/u.test(params[0]!)) {
      return manifestError(`${at}.path must be a full path with one required parameter`);
    }
    if (seen.has(JSON.stringify([collection, path])))
      return manifestError(`${at} repeats a collection and path`);
    seen.add(JSON.stringify([collection, path]));
    return Object.freeze({ collection, path });
  });
  if (routes.length === 0)
    return manifestError("patch manifest.recordRoutes must be absent when empty");
  return Object.freeze(routes);
}

function ownClassScopes(value: unknown): readonly SlotId[] {
  const slots = ownArray(value, "patch manifest.classScopes", (raw, index) =>
    stringValue(raw, `patch manifest.classScopes[${index}]`, false),
  );
  if (slots.length === 0)
    return manifestError("patch manifest.classScopes must be absent when empty");
  return Object.freeze(slots);
}

function ownRuntimeTracking(value: unknown): false {
  if (value !== false)
    return manifestError("patch manifest.runtimeTracking must be false when present");
  return false;
}

function ownReactiveJournal(value: unknown): true {
  if (value !== true)
    return manifestError("patch manifest.reactiveJournal must be true when present");
  return true;
}

function ownBinding(value: unknown): LibraryBindingV1 {
  try {
    return libraryBindingV1(value);
  } catch (error) {
    return manifestError(`patch manifest.libraryBinding: ${(error as Error).message}`);
  }
}

function ownSingleFlightPublication(value: unknown): NativeSingleFlightPublicationPlan {
  if (!isNativeSingleFlightPublication(value))
    return manifestError("patch manifest.singleFlightPublication is malformed");
  return Object.freeze({
    revision: value.revision,
    routerSlot: value.routerSlot,
    ...(value.renderedBy === undefined ? {} : { renderedBy: value.renderedBy }),
  });
}

function ownInterpreted(value: unknown): Readonly<{ record: ClientModuleRef }> {
  const at = "patch manifest.interpreted";
  const record = ownRecord(value, at);
  exactKeys(record, ["record"], [], at);
  return Object.freeze({ record: ownRef(record.record, `${at}.record`) });
}

function ownDynamicImportTables(value: unknown): readonly AdmittedDynamicImportTable[] {
  return Object.freeze(
    ownArray(value, "patch manifest.authoredImportTables", (raw, index) => {
      const at = `patch manifest.authoredImportTables[${index}]`;
      const table = ownRecord(raw, at);
      exactKeys(
        table,
        ["tableId", "compilerProjectId", "importer", "importerIdentity", "entries"],
        [],
        at,
      );
      const entries = ownArray(table.entries, `${at}.entries`, (entryRaw, entryIndex) => {
        const entryAt = `${at}.entries[${entryIndex}]`;
        const entry = ownRecord(entryRaw, entryAt);
        exactKeys(entry, ["authoredSpecifier", "target"], [], entryAt);
        const target = ownRecord(entry.target, `${entryAt}.target`);
        if (target.kind === "project-namespace") {
          exactKeys(target, ["kind", "namespaceId"], [], `${entryAt}.target`);
          return Object.freeze({
            authoredSpecifier: stringValue(
              entry.authoredSpecifier,
              `${entryAt}.authoredSpecifier`,
              false,
            ),
            target: Object.freeze({
              kind: "project-namespace" as const,
              namespaceId: stringValue(target.namespaceId, `${entryAt}.target.namespaceId`, false),
            }),
          });
        }
        if (target.kind !== "module") {
          return manifestError(`${entryAt}.target.kind must be project-namespace or module`);
        }
        exactKeys(target, ["kind", "ref"], [], `${entryAt}.target`);
        const refAt = `${entryAt}.target.ref`;
        const ref = ownRecord(target.ref, refAt);
        exactKeys(ref, ["url", "hash", "kind"], [], refAt);
        if (ref.kind !== "authored-dynamic") {
          return manifestError(`${refAt}.kind must be authored-dynamic`);
        }
        return Object.freeze({
          authoredSpecifier: stringValue(
            entry.authoredSpecifier,
            `${entryAt}.authoredSpecifier`,
            false,
          ),
          target: Object.freeze({
            kind: "module" as const,
            ref: Object.freeze({
              url: stringValue(ref.url, `${refAt}.url`, false),
              hash: stringValue(ref.hash, `${refAt}.hash`, false),
              kind: "authored-dynamic" as const,
            }),
          }),
        });
      });
      return Object.freeze({
        tableId: stringValue(table.tableId, `${at}.tableId`, false) as AuthoredImportTableId,
        compilerProjectId: stringValue(table.compilerProjectId, `${at}.compilerProjectId`, false),
        importer: stringValue(table.importer, `${at}.importer`, false),
        importerIdentity: stringValue(table.importerIdentity, `${at}.importerIdentity`, false),
        entries: Object.freeze(entries),
      });
    }),
  );
}

function ownProjectNamespaces(value: unknown): readonly AuthoredProjectNamespace[] {
  return Object.freeze(
    ownArray(value, "patch manifest.projectNamespaces", (raw, index) => {
      const at = `patch manifest.projectNamespaces[${index}]`;
      const namespace = ownRecord(raw, at);
      exactKeys(namespace, ["namespaceId", "path", "exports"], [], at);
      const exports = ownArray(namespace.exports, `${at}.exports`, (rawExport, exportIndex) => {
        const exportAt = `${at}.exports[${exportIndex}]`;
        const entry = ownRecord(rawExport, exportAt);
        exactKeys(entry, ["authored", "emitted"], [], exportAt);
        return Object.freeze({
          authored: stringValue(entry.authored, `${exportAt}.authored`, false),
          emitted: stringValue(entry.emitted, `${exportAt}.emitted`, false),
        });
      });
      return Object.freeze({
        namespaceId: stringValue(namespace.namespaceId, `${at}.namespaceId`, false),
        path: stringValue(namespace.path, `${at}.path`, false),
        exports: Object.freeze(exports),
      });
    }),
  );
}

function ownDelta(value: unknown, index: number): PatchDelta {
  const at = `patch manifest.deltas[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(record, ["slot", "url", "hash"], ["retryOf"], at);
  return Object.freeze({
    slot: stringValue(record.slot, `${at}.slot`, false),
    url: stringValue(record.url, `${at}.url`, false),
    hash: stringValue(record.hash, `${at}.hash`, false),
    ...(Object.hasOwn(record, "retryOf")
      ? { retryOf: stringValue(record.retryOf, `${at}.retryOf`, false) }
      : {}),
  });
}

/** Owns the patch manifest's object wire form. */
/** Counted per call with its delta roster. */
export function admitPatchManifest(value: unknown): PatchManifest {
  const manifest = workTimed("program.admit-patch-manifest", () => admitOwnPatchManifest(value));
  workCount("program.admit-patch-manifest.deltas", manifest.deltas.length);
  return manifest;
}

function admitOwnPatchManifest(value: unknown): PatchManifest {
  try {
    const record = ownRecord(value, "patch manifest");
    exactKeys(
      record,
      [...REVISION_KEYS, ...PATCH_REQUIRED_KEYS],
      PATCH_OPTIONAL_KEYS,
      "patch manifest",
    );
    const library = ownArray(record.library, "patch manifest.library", (ref, index) =>
      ownRef(ref, `patch manifest.library[${index}]`),
    );
    const ecosystemTouched = ownArray(
      record.ecosystemTouched,
      "patch manifest.ecosystemTouched",
      (entry) => {
        if (typeof entry !== "string") {
          return manifestError("patch manifest.ecosystemTouched must contain strings");
        }
        return entry;
      },
    );
    const deltas = ownArray(record.deltas, "patch manifest.deltas", ownDelta);
    const removed = ownArray(record.removed, "patch manifest.removed", (slot, index) =>
      stringValue(slot, `patch manifest.removed[${index}]`, false),
    );

    const predecessorImageId =
      record.predecessorImageId === null
        ? null
        : imageId(record.predecessorImageId, "patch manifest.predecessorImageId");
    const manifest: PatchManifest = {
      imageId: imageId(record.imageId, "patch manifest.imageId"),
      projectId: stringValue(record.projectId, "patch manifest.projectId", false),
      compilerExecutionId: compilerExecutionId(record.compilerExecutionId),
      library: Object.freeze(library),
      cold: ownRef(record.cold, "patch manifest.cold"),
      entry: stringValue(record.entry, "patch manifest.entry", false),
      ecosystemTouched: Object.freeze(ecosystemTouched),
      ...(Object.hasOwn(record, "authoredImportTables")
        ? { authoredImportTables: ownDynamicImportTables(record.authoredImportTables) }
        : {}),
      ...(Object.hasOwn(record, "projectNamespaces")
        ? { projectNamespaces: ownProjectNamespaces(record.projectNamespaces) }
        : {}),
      ...(Object.hasOwn(record, "interpreted")
        ? { interpreted: ownInterpreted(record.interpreted) }
        : {}),
      ...(Object.hasOwn(record, "libraryBinding")
        ? { libraryBinding: ownBinding(record.libraryBinding) }
        : {}),
      ...(Object.hasOwn(record, "runtimeTracking")
        ? { runtimeTracking: ownRuntimeTracking(record.runtimeTracking) }
        : {}),
      ...(Object.hasOwn(record, "reactiveJournal")
        ? { reactiveJournal: ownReactiveJournal(record.reactiveJournal) }
        : {}),
      ...(Object.hasOwn(record, "recordRoutes")
        ? { recordRoutes: ownRecordRoutes(record.recordRoutes) }
        : {}),
      ...(Object.hasOwn(record, "listRoutes")
        ? { listRoutes: ownListRoutes(record.listRoutes) }
        : {}),
      ...(Object.hasOwn(record, "classScopes")
        ? { classScopes: ownClassScopes(record.classScopes) }
        : {}),
      ...(Object.hasOwn(record, "serverIdentities")
        ? { serverIdentities: admitNativeServerIdentitiesV1(record.serverIdentities) }
        : {}),
      ...(Object.hasOwn(record, "singleFlightPublication")
        ? { singleFlightPublication: ownSingleFlightPublication(record.singleFlightPublication) }
        : {}),
      predecessorImageId,
      ...(Object.hasOwn(record, "retryOfImageId")
        ? { retryOfImageId: imageId(record.retryOfImageId, "patch manifest.retryOfImageId") }
        : {}),
      deltas: Object.freeze(deltas),
      removed: Object.freeze(removed),
      sourceTarget: certifiedSourceTargetV1(record.sourceTarget as CertifiedSourceTargetV1),
      applicationPlan: currentClientApplicationPlanV1(
        record.applicationPlan as CurrentClientApplicationPlanV1,
      ),
      signalPlan: runtimeSignalPlanV1(record.signalPlan as RuntimeSignalPlanV1),
    };
    // The plans above are normalized once; validation reads them as admitted.
    const issues = workTimed("program.validate-patch-manifest", () =>
      validateOwnPatchManifest(manifest, true),
    );
    if (issues.length > 0) manifestError(`patch manifest is invalid: ${issues.join("; ")}`);
    return Object.freeze(manifest);
  } catch (error) {
    // The walk above touches an untrusted object, so the thrown value is untrusted
    // too: `instanceof` walks its prototype chain and `.message` invokes a getter,
    // either of which can throw again and escape this catch uncoded. Inspect it
    // inside its own try so the only thing that leaves here is a RevisionManifestError.
    let ours = false;
    let detail = "";
    try {
      ours = error instanceof RevisionManifestError;
      if (!ours && error instanceof Error) detail = `: ${error.message}`;
    } catch {
      ours = false;
      detail = "";
    }
    if (ours) throw error;
    throw new RevisionManifestError(`malformed patch manifest${detail}`);
  }
}

export function tryAdmitPatchManifest(m: RevisionManifest): PatchManifest | undefined {
  try {
    return admitPatchManifest(m);
  } catch {
    // Total by construction: this is the non-throwing admission door, so it never
    // inspects the thrown value. Inspecting it is what let a hostile input escape.
    return undefined;
  }
}

/** Counted per call with its delta roster. */
export function validatePatchManifest(m: PatchManifest): readonly string[] {
  const issues = workTimed("program.validate-patch-manifest", () =>
    validateOwnPatchManifest(m, false),
  );
  workCount("program.validate-patch-manifest.deltas", m.deltas.length);
  return issues;
}

function validateOwnPatchManifest(m: PatchManifest, normalized: boolean): readonly string[] {
  const issues = [...validateOwnRevisionManifest(m, normalized)];
  const deltaSlots = new Set<SlotId>();
  const deltaHashes = new Set(m.deltas.map((delta) => delta.hash));
  for (const [index, delta] of m.deltas.entries()) {
    if (deltaSlots.has(delta.slot)) issues.push(`duplicate delta slot: ${delta.slot}`);
    deltaSlots.add(delta.slot);
    checkClientModuleRef(
      delta,
      `deltas[${index}]`,
      issues,
      "project",
      `delta url does not match hash: ${delta.slot}`,
    );
    if (Object.hasOwn(delta, "retryOf") && delta.retryOf !== undefined && !B3_HASH(delta.retryOf)) {
      issues.push(`deltas[${index}].retryOf is not b3:<64 hex>`);
    }
  }
  for (const slot of m.removed) {
    if (deltaSlots.has(slot)) issues.push(`removed slot also appears in deltas: ${slot}`);
  }
  for (const [index, slot] of (m.classScopes ?? []).entries()) {
    if (!deltaSlots.has(slot)) issues.push(`class scope is not a delta slot: ${slot}`);
    if (index > 0 && m.classScopes![index - 1]! >= slot)
      issues.push(`class scopes are not in canonical order: ${slot}`);
  }
  for (const delta of m.deltas) {
    if (
      Object.hasOwn(delta, "retryOf") &&
      delta.retryOf !== undefined &&
      deltaHashes.has(delta.retryOf)
    ) {
      issues.push(`delta retryOf names a delta hash: ${delta.retryOf}`);
    }
  }
  if (m.applicationPlan.predecessorImageId !== m.predecessorImageId) {
    issues.push("applicationPlan.predecessorImageId does not match patch predecessorImageId");
  }
  if (m.signalPlan.predecessorImageId !== m.predecessorImageId) {
    issues.push("signalPlan.predecessorImageId does not match patch predecessorImageId");
  }
  if (m.predecessorImageId === null && m.deltas.length > 0) {
    issues.push("patch with null predecessorImageId has deltas");
  }
  return issues;
}
