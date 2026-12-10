import {
  acceptedPreloadingRouterV1,
  acceptedHttpRouteModulesV1,
  acceptedRecordRoutesV1,
  type AcceptedExportedRouterV1,
  type AcceptedHttpRouteModuleV1,
  decodeAcceptedProjectRevisionV3,
  encodeAcceptedProjectRevisionV3,
  decodeProjectDeliveryIntentBundleV4,
  encodeProjectDeliveryIntentBundleV4,
} from "@karst/authoring";
import {
  admittedHostExecutorsV1,
  CATALOG_RECORDS_FILE_NAME_V1,
  catalogRecordDigestsInTextsV1,
  isCanonicalProjectModulePath,
  joinCatalogRecordsFileV1,
  resolveModuleExecutionSelection,
  type CatalogRecordV1,
  type ModuleExecutionSelection,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { posix } from "node:path";
import { acceptedCollectionDeclarationsV1 } from "@karst/authoring/project-collection-typings";
import {
  collectionSchemaBindingExportName,
  type RequiredColumns,
  type ShapeProjection,
} from "@karst/db/shape";
import {
  standaloneSchemaFiles,
  standaloneSqliteSchemaFiles,
  standaloneSchemaProjection,
} from "@karst/db/shape/standalone-files";
import {
  generateStandaloneCollectionMigration,
  generateStandaloneSqliteCollectionMigration,
} from "@karst/db/shape/generation";
import { hashCanonicalId } from "@karst/crypto";
import {
  acceptedModuleNfV1,
  type AcceptedProjectHistoryReadOnlyLoadedRevision,
} from "@karst/authoring/accepted-project-history";
import { executionDirectivesOfModuleV1 } from "@karst/authoring/program-admission";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import {
  acceptedProjectRevisionIdV2,
  isProjectDependencyPath,
  type CompleteCanonicalProjectSourceV1,
  type ProjectDependencyFileV1,
  type ProjectSourceKind,
} from "@karst/atlas";
import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import { LOCAL_KARST_RUNTIME_SPECIFIER } from "@karst/dependencies/specifier";
import { RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { npmClosurePinOverrides } from "@karst/dependencies/release";
import {
  checkAcceptedLockfile,
  type ReleasePackages,
} from "@karst/project-service/project-dependencies";
import type { RetainedAcceptedStylesheetV2 } from "@karst/project-service/publication";

import {
  EXPORTED_TYPESCRIPT_NPM_OVERRIDES,
  EXPORTED_TYPESCRIPT_VERSION,
  FILESYSTEM_ROUTING_VERSION,
  packageManagerPolicy,
  STARTER_TSCONFIG_JSON,
} from "./create-templates.js";
import { FULL_RELEASE_VERSION } from "./create.js";
import {
  diag3857,
  diag3858,
  ejectIntegrityFault,
  ejectNotExportable,
  type EjectV5Diagnostic,
} from "./diagnostics.js";

const DIGEST = /^b3:[0-9a-f]{32}$/u;
const SOURCE_KINDS = new Set<ProjectSourceKind>(["module", "stylesheet"]);
const MANIFEST_PATH = "eject.json";
const STYLESHEET_PATH = ".karst-export/accepted.css";
/** The running release's archive, which a `file:` `karst` dependency names. */
const RELEASE_ARCHIVE_PATH = ".karst-release/karst.tgz";
const RELEASE_ARCHIVE_SPECIFIER = `file:${RELEASE_ARCHIVE_PATH}`;
/**
 * The release's runtime-only `karst` archive in a native export. Its name differs from the
 * accepted `karst.tgz`, so every lockfile writer resolves the `karst` row again rather than keeping
 * the full archive's.
 */
const RUNTIME_ARCHIVE_SPECIFIER = LOCAL_KARST_RUNTIME_SPECIFIER;
const RUNTIME_ARCHIVE_PATH = RUNTIME_ARCHIVE_SPECIFIER.slice("file:".length);
/** The project's configuration file; it opens a tree as a Karst project. */
const KARST_CONFIG_PATH = "karst.config.json";

export type EjectFileBodyV5 = Uint8Array | string;

/**
 * `karst eject --native`: the projection plus scaffolding for a standalone Solid 2 app, with the
 * accepted lockfile, which the caller records the export's packages in. `karst: "runtime"` (Helm's
 * and karstbox's Export, `--native`): `package.json` depends on the release's runtime-only
 * archive, which the tree holds at `.karst-release/karst-runtime.tgz`. `karst: "url"` (the
 * karstbox's page config `runtimeUrl`): it depends on that archive at an `https:` URL, which the
 * tree does not hold; npm needs `allow-remote=root` to install it. `--karst-compatible`
 * keeps the accepted `package.json`'s own specifier, so the full package with the CLI; a
 * `file:.karst-release/karst.tgz` specifier then puts the project's archive in the tree
 * (`releaseArchive`). It also writes the project's `karst.config.json`, passed as
 * `ejectAcceptedProjectV2`'s `karstConfig`, so that `karst start` reopens the tree.
 */
export type NativeEjectOptionsV1 = (
  | { readonly karst: "runtime"; readonly karstConfig?: never }
  | { readonly karst: "url"; readonly runtimeUrl: string; readonly karstConfig?: never }
  | { readonly karst: "accepted"; readonly karstConfig: true }
) & {
  /** The database the exported app binds. Absent: the project's (`nativeExportDatabasesV1`). */
  readonly database?: NativeExportDatabaseV1;
};

/** An exported app's database: a `node:sqlite` file (`karst/db/sqlite`) or PostgreSQL (`karst/db/postgres`). */
export type NativeExportDatabaseV1 = "sqlite" | "postgres";

/**
 * The databases a native export of this revision can bind. The default follows the project's engine.
 * A SQLite export of a Postgres project is refused when a module imports raw Drizzle SQL
 * (`drizzle-orm`, `karst/db/schema`, or `drizzle` from `karst/db`): that SQL is written against the
 * Postgres schema. A SQLite project admits no raw Drizzle, so both of its exports are open.
 */
export function nativeExportDatabasesV1(loaded: AcceptedProjectHistoryReadOnlyLoadedRevision): {
  readonly default: NativeExportDatabaseV1;
  readonly refused: { readonly sqlite?: EjectV5Diagnostic };
} {
  if (loaded.accepted.admissionConfiguration.databaseEngine === "sqlite")
    return { default: "sqlite", refused: {} };
  for (const node of loaded.material.normalized.nodes) {
    if (node.kind !== "leaf" || node.value.kind !== "module") continue;
    for (const row of node.value.imports) {
      if (
        row.specifier === "drizzle-orm" ||
        row.specifier.startsWith("drizzle-orm/") ||
        row.specifier === "karst/db/schema" ||
        (row.specifier === "karst/db" && row.imported === "drizzle")
      ) {
        const named = row.specifier === "karst/db" ? `${JSON.stringify(row.imported)} from ` : "";
        return {
          default: "postgres",
          refused: {
            sqlite: {
              ...ejectNotExportable("native-export-raw-sql-on-sqlite"),
              message:
                `eject refused — ${node.value.path} imports ${named}${JSON.stringify(row.specifier)}, ` +
                "SQL written against the Postgres schema, so this project exports only with a Postgres " +
                "database (--database postgres)",
            },
          },
        };
      }
    }
  }
  return { default: "postgres", refused: {} };
}

/**
 * The running release's generated-project policy (`release-metadata.json`), from which eject
 * regenerates the package-manager policy files.
 */
export interface ReleaseEjectPolicyV1 {
  /** Packages whose install scripts the manager may run. */
  readonly allowBuilds: readonly string[];
  /**
   * The release's packages (`release-metadata.json`): the accepted lockfile of a portable tree
   * must pass their check, and npm overrides hold their closure pins.
   */
  readonly packages: ReleasePackages;
  /**
   * DM Sans, the face the catalog theme's `--font-sans` names, as a native export takes it: each
   * file of the release's `frozen/project-browser/sans-font/` (`SANS_FONT_EXPORT` in
   * `packages/browser-shell/build.mjs`) by name, the `@font-face` stylesheet
   * (`NATIVE_SANS_FONT_STYLESHEET`), its two faces and their OFL text. Read only by a native
   * eject, so a portable eject runs without it; the command reads it before history opens.
   */
  readonly sansFont: () => ReadonlyMap<string, Uint8Array>;
  /**
   * The release's runtime-only `karst` archive (`release-metadata.json` `runtimePackage`), its
   * bytes checked against the metadata's integrity. Read only by a `karst: "runtime"` export.
   */
  readonly runtimeArchive: () => Promise<Uint8Array>;
}

export type EjectPackageManagerV1 = "npm" | "pnpm";

interface PortableEjectFileRowV2 {
  readonly path: string;
  readonly digest: `b3:${string}`;
  readonly byteLength: number;
}

export interface PortableEjectManifestV2 {
  readonly kind: "portable-eject";
  readonly revision: 3;
  readonly name: string;
  readonly accepted: Readonly<{
    readonly acceptedRevisionId: AcceptedProjectHistoryReadOnlyLoadedRevision["accepted"]["acceptedRevisionId"];
    readonly acceptedRecordId: AcceptedProjectHistoryReadOnlyLoadedRevision["accepted"]["acceptedRecordId"];
    readonly head: AcceptedProjectHistoryReadOnlyLoadedRevision["accepted"]["head"];
  }>;
  readonly sourceManifestId: `sm1_b3:${string}`;
  readonly projectAssetManifestId: `pam1_b3:${string}`;
  /** Exact historical record proves admitted configuration and authority/artifact identities. */
  readonly executionContract: {
    readonly acceptedRecordBase64: string;
    readonly deliveryIntentBase64: string | null;
    readonly modules: readonly ({ readonly modulePath: string } & ModuleExecutionSelection)[];
  };
  readonly authored: readonly {
    readonly path: string;
    readonly kind: ProjectSourceKind;
    readonly digest: `b3:${string}`;
    readonly byteLength: number;
  }[];
  readonly assets: readonly {
    readonly path: string;
    readonly digest: `b3:${string}`;
    readonly byteLength: number;
  }[];
  readonly stylesheet?: {
    readonly path: typeof STYLESHEET_PATH;
    readonly contentId: `b3:${string}`;
    readonly digest: `b3:${string}`;
    readonly byteLength: number;
  };
  /** Portable only: the accepted dependency files (package.json, the lockfile, `.karst/vendor/`), exact bytes. */
  readonly dependencies?: readonly PortableEjectFileRowV2[];
  /** Portable only: the package-manager policy files regenerated from the running release. */
  readonly policy?: readonly PortableEjectFileRowV2[];
  /**
   * `karst.records.json`, the records the exported source names, in a tree Karst reopens
   * (portable and `--karst-compatible`) whose source names any.
   */
  readonly records?: PortableEjectFileRowV2;
  /**
   * Present only for `--native`: generated files that are not accepted material, including the
   * package manifest, lockfile and policy files the export derives from the accepted ones.
   */
  readonly native?: {
    readonly scaffolding: readonly PortableEjectFileRowV2[];
  };
}

export type EjectAcceptedProjectResultV2 =
  | {
      readonly ok: true;
      readonly manifest: PortableEjectManifestV2;
      readonly files: ReadonlyMap<string, EjectFileBodyV5>;
      /**
       * The tree's `package.json` depends on `file:.karst-release/karst.tgz`: the writer adds
       * the release archive there, outside the manifest, once its digest matches `integrity`, the
       * lockfile's entry for it (null when the lockfile records none).
       */
      readonly releaseArchive: { readonly integrity: string | null } | null;
    }
  | { readonly ok: false; readonly diagnostics: readonly EjectV5Diagnostic[] };

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`)
    .join(",")}}`;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...required, ...optional.filter((key) => Object.hasOwn(value, key))].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function id(value: unknown, prefix: string): string | undefined {
  return typeof value === "string" && new RegExp(`^${prefix}[0-9a-f]{32}$`, "u").test(value)
    ? value
    : undefined;
}

function safeLength(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function comparePath(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.byteLength, b.byteLength);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.byteLength - b.byteLength;
}

function canonicalRows<T extends { readonly path: string }>(rows: readonly T[]): boolean {
  return rows.every(
    (row, index) =>
      isPortableLogicalPath(row.path) &&
      (index === 0 || comparePath(rows[index - 1]!.path, row.path) < 0),
  );
}

function decodeHead(value: unknown): PortableEjectManifestV2["accepted"]["head"] | undefined {
  if (
    !record(value) ||
    !exactKeys(value, ["sessionId", "walEpoch", "seq", "projectId"]) ||
    typeof value.sessionId !== "string" ||
    value.sessionId.length === 0 ||
    typeof value.walEpoch !== "string" ||
    value.walEpoch.length === 0 ||
    !safeLength(value.seq) ||
    id(value.projectId, "npr2_b3:") === undefined
  )
    return undefined;
  return Object.freeze({
    sessionId: value.sessionId,
    walEpoch: value.walEpoch,
    seq: value.seq,
    projectId: value.projectId as `npr2_b3:${string}`,
  });
}

/** Strict final portable-eject manifest decoder. */
export function decodePortableEjectManifestV2(source: string): PortableEjectManifestV2 {
  const value = JSON.parse(source) as unknown;
  if (
    !record(value) ||
    !exactKeys(
      value,
      [
        "kind",
        "revision",
        "name",
        "accepted",
        "sourceManifestId",
        "projectAssetManifestId",
        "authored",
        "assets",
        "executionContract",
      ],
      ["stylesheet", "native", "dependencies", "policy", "records"],
    ) ||
    value.kind !== "portable-eject" ||
    value.revision !== 3 ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    !record(value.accepted) ||
    id(value.sourceManifestId, "sm1_b3:") === undefined ||
    id(value.projectAssetManifestId, "pam1_b3:") === undefined ||
    !Array.isArray(value.authored) ||
    !Array.isArray(value.assets)
  ) {
    throw new TypeError("portable eject manifest is malformed");
  }
  const accepted = value.accepted;
  if (!exactKeys(accepted, ["acceptedRevisionId", "acceptedRecordId", "head"])) {
    throw new TypeError("portable eject accepted selector is malformed");
  }
  const head = decodeHead(accepted.head);
  const sourceManifestId = id(value.sourceManifestId, "sm1_b3:");
  const projectAssetManifestId = id(value.projectAssetManifestId, "pam1_b3:");
  if (
    head === undefined ||
    sourceManifestId === undefined ||
    projectAssetManifestId === undefined ||
    id(accepted.acceptedRevisionId, "apr2_b3:") === undefined ||
    id(accepted.acceptedRecordId, "aprr3_b3:") === undefined ||
    acceptedProjectRevisionIdV2({
      head,
      sourceManifestId: sourceManifestId as `sm1_b3:${string}`,
      projectAssetManifestId: projectAssetManifestId as `pam1_b3:${string}`,
      normalizedProjectRevisionId: head.projectId,
    }) !== accepted.acceptedRevisionId
  ) {
    throw new TypeError("portable eject accepted selector is malformed");
  }
  const contract = value.executionContract;
  if (
    !record(contract) ||
    !exactKeys(contract, ["acceptedRecordBase64", "deliveryIntentBase64", "modules"]) ||
    typeof contract.acceptedRecordBase64 !== "string" ||
    !Array.isArray(contract.modules) ||
    (contract.deliveryIntentBase64 !== null && typeof contract.deliveryIntentBase64 !== "string")
  ) {
    throw new TypeError("portable eject execution contract is malformed");
  }
  const decodeBase64 = (text: string): Uint8Array => {
    const bytes = Buffer.from(text, "base64");
    if (bytes.toString("base64") !== text)
      throw new TypeError("noncanonical execution proof encoding");
    return bytes;
  };
  const acceptedRecord = decodeAcceptedProjectRevisionV3(
    decodeBase64(contract.acceptedRecordBase64),
  );
  if (
    acceptedRecord.acceptedRecordId !== accepted.acceptedRecordId ||
    acceptedRecord.acceptedRevisionId !== accepted.acceptedRevisionId ||
    canonicalJson(acceptedRecord.head) !== canonicalJson(head) ||
    acceptedRecord.sourceManifestId !== sourceManifestId ||
    acceptedRecord.projectAssetManifestId !== projectAssetManifestId
  ) {
    throw new TypeError("portable eject execution contract names another checkpoint");
  }
  if (contract.deliveryIntentBase64 === null) {
    if (acceptedRecord.deliveryIntentId !== undefined)
      throw new TypeError("portable eject delivery proof is missing");
  } else {
    const intent = decodeProjectDeliveryIntentBundleV4(decodeBase64(contract.deliveryIntentBase64));
    if (
      intent.intentId !== acceptedRecord.deliveryIntentId ||
      canonicalJson(intent.head) !== canonicalJson(head) ||
      intent.sourceManifestId !== sourceManifestId ||
      intent.projectAssetManifestId !== projectAssetManifestId ||
      canonicalJson(intent.ecosystem ?? null) !== canonicalJson(acceptedRecord.ecosystem ?? null)
    ) {
      throw new TypeError("portable eject delivery proof names another checkpoint");
    }
  }
  const modules = contract.modules.map((entry, index) => {
    if (
      !record(entry) ||
      !exactKeys(entry, ["modulePath", "client", "server", "interpreterProfile"]) ||
      typeof entry.modulePath !== "string" ||
      !isPortableLogicalPath(entry.modulePath) ||
      (entry.client !== "esm" && entry.client !== "interpreter") ||
      (entry.server !== "esm" && entry.server !== "interpreter") ||
      admittedHostExecutorsV1(entry.client, entry.server) === undefined ||
      (entry.interpreterProfile !== "relaxed" && entry.interpreterProfile !== "strict") ||
      (index > 0 &&
        comparePath(
          (contract.modules as { modulePath: string }[])[index - 1]!.modulePath,
          entry.modulePath,
        ) >= 0)
    ) {
      throw new TypeError("portable eject execution module is malformed");
    }
    return Object.freeze({
      modulePath: entry.modulePath,
      client: entry.client,
      server: entry.server,
      interpreterProfile: entry.interpreterProfile,
    }) as { readonly modulePath: string } & ModuleExecutionSelection;
  });
  const executionContract = Object.freeze({
    acceptedRecordBase64: contract.acceptedRecordBase64,
    deliveryIntentBase64: contract.deliveryIntentBase64,
    modules: Object.freeze(modules),
  });
  const authored = value.authored.map((entry, index) => {
    if (
      !record(entry) ||
      !exactKeys(entry, ["path", "kind", "digest", "byteLength"]) ||
      typeof entry.path !== "string" ||
      !SOURCE_KINDS.has(entry.kind as ProjectSourceKind) ||
      typeof entry.digest !== "string" ||
      !DIGEST.test(entry.digest) ||
      !safeLength(entry.byteLength)
    ) {
      throw new TypeError(`portable eject authored row ${index} is malformed`);
    }
    return Object.freeze({
      path: entry.path,
      kind: entry.kind as ProjectSourceKind,
      digest: entry.digest as `b3:${string}`,
      byteLength: entry.byteLength,
    });
  });
  if (
    canonicalJson(modules.map((row) => row.modulePath)) !==
    canonicalJson(authored.filter((row) => row.kind === "module").map((row) => row.path))
  ) {
    throw new TypeError("portable eject execution rows do not cover the authored module roster");
  }
  const fileRow = (entry: unknown, label: string): PortableEjectFileRowV2 => {
    if (
      !record(entry) ||
      !exactKeys(entry, ["path", "digest", "byteLength"]) ||
      typeof entry.path !== "string" ||
      typeof entry.digest !== "string" ||
      !DIGEST.test(entry.digest) ||
      !safeLength(entry.byteLength)
    ) {
      throw new TypeError(`portable eject ${label} is malformed`);
    }
    return Object.freeze({
      path: entry.path,
      digest: entry.digest as `b3:${string}`,
      byteLength: entry.byteLength,
    });
  };
  const assets = value.assets.map((entry, index) => fileRow(entry, `asset row ${index}`));
  if (
    !canonicalRows(authored) ||
    !canonicalRows(assets) ||
    authored.some((row) => assets.some((asset) => asset.path === row.path))
  ) {
    throw new TypeError("portable eject paths are not canonical and disjoint");
  }
  let stylesheet: PortableEjectManifestV2["stylesheet"];
  if (value.stylesheet !== undefined) {
    if (
      !record(value.stylesheet) ||
      !exactKeys(value.stylesheet, ["path", "contentId", "digest", "byteLength"]) ||
      value.stylesheet.path !== STYLESHEET_PATH ||
      typeof value.stylesheet.contentId !== "string" ||
      !DIGEST.test(value.stylesheet.contentId) ||
      typeof value.stylesheet.digest !== "string" ||
      !DIGEST.test(value.stylesheet.digest) ||
      !safeLength(value.stylesheet.byteLength)
    )
      throw new TypeError("portable eject stylesheet is malformed");
    stylesheet = Object.freeze({
      path: STYLESHEET_PATH,
      contentId: value.stylesheet.contentId as `b3:${string}`,
      digest: value.stylesheet.digest as `b3:${string}`,
      byteLength: value.stylesheet.byteLength,
    });
  }
  const rows = (field: unknown, label: string): readonly PortableEjectFileRowV2[] | undefined => {
    if (field === undefined) return undefined;
    if (!Array.isArray(field) || field.length === 0)
      throw new TypeError(`portable eject ${label} is malformed`);
    const parsed = field.map((entry, index) => fileRow(entry, `${label} row ${index}`));
    if (!canonicalRows(parsed))
      throw new TypeError(`portable eject ${label} paths are not canonical`);
    return Object.freeze(parsed);
  };
  const dependencies = rows(value.dependencies, "dependency");
  const policy = rows(value.policy, "policy");
  if (
    dependencies?.some((row) => !isProjectDependencyPath(row.path)) ||
    policy?.some((row) => isProjectDependencyPath(row.path))
  ) {
    throw new TypeError("portable eject dependency rows name other files");
  }
  const records = value.records === undefined ? undefined : fileRow(value.records, "records row");
  if (records !== undefined && records.path !== CATALOG_RECORDS_FILE_NAME_V1)
    throw new TypeError("portable eject records row names another file");
  let native: PortableEjectManifestV2["native"];
  if (value.native !== undefined) {
    if (!record(value.native) || !exactKeys(value.native, ["scaffolding"])) {
      throw new TypeError("portable eject native scaffolding is malformed");
    }
    // The native tree derives its dependency and policy files; they are scaffolding there.
    if (dependencies !== undefined || policy !== undefined) {
      throw new TypeError("portable eject native tree lists dependency rows");
    }
    native = Object.freeze({ scaffolding: rows(value.native.scaffolding, "scaffolding")! });
  }
  const owned = [
    MANIFEST_PATH,
    ...authored.map((row) => row.path),
    ...assets.map((row) => row.path),
    ...(stylesheet === undefined ? [] : [stylesheet.path]),
    ...(dependencies ?? []).map((row) => row.path),
    ...(policy ?? []).map((row) => row.path),
    ...(records === undefined ? [] : [records.path]),
    ...(native?.scaffolding ?? []).map((row) => row.path),
  ];
  if (new Set(owned).size !== owned.length) {
    throw new TypeError("portable eject paths are not disjoint");
  }
  const manifest = Object.freeze({
    kind: "portable-eject" as const,
    revision: 3 as const,
    name: value.name,
    accepted: Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId as `apr2_b3:${string}`,
      acceptedRecordId: accepted.acceptedRecordId as `aprr3_b3:${string}`,
      head,
    }),
    sourceManifestId: sourceManifestId as `sm1_b3:${string}`,
    projectAssetManifestId: projectAssetManifestId as `pam1_b3:${string}`,
    executionContract,
    authored: Object.freeze(authored),
    assets: Object.freeze(assets),
    ...(stylesheet === undefined ? {} : { stylesheet }),
    ...(dependencies === undefined ? {} : { dependencies }),
    ...(policy === undefined ? {} : { policy }),
    ...(records === undefined ? {} : { records }),
    ...(native === undefined ? {} : { native }),
  });
  if (canonicalJson(manifest) !== source)
    throw new TypeError("portable eject manifest is noncanonical");
  return manifest;
}

export function portableEjectOwnedPathsV2(manifest: PortableEjectManifestV2): readonly string[] {
  return Object.freeze(
    [
      MANIFEST_PATH,
      ...manifest.authored.map((row) => row.path),
      ...manifest.assets.map((row) => row.path),
      ...(manifest.stylesheet === undefined ? [] : [manifest.stylesheet.path]),
      ...(manifest.dependencies?.map((row) => row.path) ?? []),
      ...(manifest.policy?.map((row) => row.path) ?? []),
      ...(manifest.records === undefined ? [] : [manifest.records.path]),
      ...(manifest.native?.scaffolding.map((row) => row.path) ?? []),
    ].sort(),
  );
}

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml"] as const;

/** The manager a tree's lockfile selects: pnpm for `pnpm-lock.yaml`, otherwise npm. */
export function ejectPackageManagerV1(paths: Iterable<string>): EjectPackageManagerV1 {
  for (const path of paths) if (path === "pnpm-lock.yaml") return "pnpm";
  return "npm";
}

/**
 * After the manager recorded the native server packages, the scaffolding rows name the new
 * `package.json` and lockfile bytes; a lockfile the manager created gains a row.
 */
export async function refreshNativeScaffoldingV2(
  manifestText: string,
  read: (path: string) => Promise<Uint8Array | undefined>,
): Promise<string> {
  const manifest = decodePortableEjectManifestV2(manifestText);
  if (manifest.native === undefined)
    throw new TypeError("only a native tree records server packages");
  const paths = new Set(manifest.native.scaffolding.map((row) => row.path));
  for (const lockfile of LOCKFILES) if ((await read(lockfile)) !== undefined) paths.add(lockfile);
  const scaffolding = await Promise.all(
    [...paths].sort(comparePath).map(async (path) => {
      const bytes = await read(path);
      if (bytes === undefined) throw new TypeError(`native scaffolding ${path} is missing`);
      return assetRow(path, bytes);
    }),
  );
  const refreshed = canonicalJson({ ...manifest, native: { scaffolding } });
  decodePortableEjectManifestV2(refreshed);
  return refreshed;
}

/** The accepted `package.json`'s `dependencies.karst`, when it is a string. */
function acceptedKarstSpecifier(manifest: Readonly<Record<string, unknown>>): string | undefined {
  const karst = record(manifest.dependencies) ? manifest.dependencies.karst : undefined;
  return typeof karst === "string" ? karst : undefined;
}

interface DependencyProjection {
  readonly manager: EjectPackageManagerV1;
  /** The accepted `package.json`, parsed. */
  readonly manifest: Record<string, unknown>;
  /** Policy files regenerated from the running release. */
  readonly policy: ReadonlyMap<string, string>;
  /** The lockfile's integrity for the local `karst` release archive (a tree that keeps it only). */
  readonly karstArchiveIntegrity: string | null;
}

function dependencyRefusal(identity: string, message: string): EjectV5Diagnostic {
  return { ...ejectNotExportable(identity), message };
}

/**
 * The accepted dependency files under the running release's policy.
 * The lockfile selects the manager; npm keeps its overrides in `package.json`, which must already
 * hold the release's closure pins (the revision was recorded under this release).
 */
function projectDependencyFiles(
  files: readonly ProjectDependencyFileV1[],
  release: ReleaseEjectPolicyV1,
  native: NativeEjectOptionsV1 | undefined,
): DependencyProjection | EjectV5Diagnostic {
  let manifest: unknown;
  try {
    manifest = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        files.find((file) => file.path === "package.json")!.bytes,
      ),
    );
  } catch {
    manifest = undefined;
  }
  if (!record(manifest))
    return dependencyRefusal("dependency-files", "the accepted package.json is not a JSON object");
  const present = new Set(files.map((file) => file.path));
  if (LOCKFILES.every((lockfile) => present.has(lockfile))) {
    return dependencyRefusal(
      "dependency-lockfiles",
      "the accepted revision holds both package-lock.json and pnpm-lock.yaml; remove one",
    );
  }
  const manager = ejectPackageManagerV1(present);
  if (manager === "npm") {
    const overrides = record(manifest.overrides) ? manifest.overrides : {};
    // The pin rules lead, as `karst create` and `karst upgrade` write them: npm takes the first
    // rule a key matches. Pins at two versions throw KST_RELEASE_PIN_CONFLICT, which the eject rethrows.
    const pins = Object.entries(npmClosurePinOverrides(release.packages.pins));
    if (canonicalJson(Object.entries(overrides).slice(0, pins.length)) !== canonicalJson(pins)) {
      return dependencyRefusal(
        "release-policy",
        "the accepted package.json overrides do not begin with the running " +
          "release's closure pins; run karst upgrade, then eject the upgraded revision",
      );
    }
  }
  // The portable tree installs this lockfile frozen; the native export's manager rewrites it. A
  // native tree that keeps the accepted `file:` karst takes the archive this lockfile names.
  let karstArchiveIntegrity: string | null = null;
  if (
    native === undefined ||
    (native.karst === "accepted" && acceptedKarstSpecifier(manifest) === RELEASE_ARCHIVE_SPECIFIER)
  ) {
    const lockfiles = Object.fromEntries(
      files
        .filter((file) => (LOCKFILES as readonly string[]).includes(file.path))
        .map((file) => [file.path, file.bytes] as const),
    );
    const checked = checkAcceptedLockfile(lockfiles, release.packages);
    if (!checked.ok) {
      return dependencyRefusal(
        "release-policy",
        `the accepted lockfile does not hold the running release's ` +
          `packages (${checked.diagnostic.code} ${JSON.stringify(checked.diagnostic.params)}); run karst upgrade, ` +
          "then eject the upgraded revision",
      );
    }
    karstArchiveIntegrity = checked.karstArchiveIntegrity;
  }
  const policy = new Map(
    packageManagerPolicy(
      manager,
      undefined,
      release.allowBuilds,
      release.packages.pins,
      native === undefined || native.karst === "accepted"
        ? RELEASE_PATCHES
        : RUNTIME_RELEASE_PATCHES,
    ).map((file) => [file.path, file.content] as const),
  );
  return { manager, manifest, policy, karstArchiveIntegrity };
}

/**
 * Packages an export on the runtime archive runs stock, without their release patch. The Solid
 * patches only expose hooks Karst's own host calls (error-hook types, `renderServerComponent`, the
 * router's action registry and hydration-adopt hook), which the runtime archive never calls; Pi's
 * agent loop is Karst's authoring agent, which the runtime archive does not install. Kobalte's
 * patch changes component behaviour the catalog relies on and stays.
 */
const RUNTIME_STOCK_PACKAGES = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/router",
  "@earendil-works/pi-agent-core",
]);
const RUNTIME_RELEASE_PATCHES = RELEASE_PATCHES.filter(
  (patch) => !RUNTIME_STOCK_PACKAGES.has(patch.name),
);

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const README_PATH = "README.md";
const EXPORT_NOTE_PATH = "KARST-EXPORT.md";
const GITIGNORE_PATH = ".gitignore";

/**
 * A native export's `.gitignore`. Tailwind's source scan skips what it lists: without it, the
 * build of a reopened export reads `.karst/` (the accepted history's SQLite WAL holds catalog
 * classes split by frame headers) and fails to minify the classes it found there. A SQLite
 * export also lists its local database (`data/`) and Wrangler's state (`.wrangler/`). The export's
 * own files (`karst-env.d.ts`, `.karst-release/`) stay tracked: a clone installs and checks
 * from them. The folders are anchored at the root: `data/` alone would also hide `src/data/`.
 */
function nativeGitignore(sqlite: boolean): string {
  return `/node_modules\n/dist\n/.karst/\n.env\n${sqlite ? "/data/\n/.wrangler/\n" : ""}`;
}

/** A private package name derived from the eject name; the manifest keeps the name as given. */
function nativePackageName(name: string): string {
  const folded = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[._-]+/u, "")
    .replace(/-+$/u, "")
    .slice(0, 214);
  return folded.length === 0 ? "karst-export" : folded;
}

export const NATIVE_SCHEMA_MODULE_PATH = "db/schema.ts";

/**
 * `karst` is the specifier the tree's `package.json` depends on `karst` through. `reopens`: the
 * tree holds the project's `karst.config.json`.
 */
function nativeExportNote(
  name: string,
  manager: EjectPackageManagerV1,
  karst: string | undefined,
  reopens: boolean,
  appRoot: boolean,
  database: NativeExportDatabaseV1,
): string {
  const run = manager === "pnpm" ? "pnpm" : "npm run";
  const sqlite = database === "sqlite";
  const install = manager === "pnpm" ? "pnpm install --frozen-lockfile" : "npm ci";
  const source =
    karst === RUNTIME_ARCHIVE_SPECIFIER
      ? `takes \`karst\` from the runtime archive \`${RUNTIME_ARCHIVE_PATH}\` in this tree`
      : karst === RELEASE_ARCHIVE_SPECIFIER
        ? `takes \`karst\` from the release archive \`${RELEASE_ARCHIVE_PATH}\` in this tree`
        : karst?.startsWith("https://")
          ? `fetches the \`karst\` runtime archive from ${karst}`
          : `fetches \`karst\` ${karst} from the package registry`;
  const reopen = reopens
    ? `After installing, \`${manager === "pnpm" ? "pnpm exec" : "npx"} karst start\` reopens this tree in Karst as a new project ` +
      "from `src/` and `public/`; accepted history and application data are not exported. A history-sourced " +
      "project's `karst.config.json` first needs `authoring.nativeFilesystem` set to `true`, and only its `src/` and `public/` " +
      "are captured. `.env` is not exported, so credentials an `auth` block needs must be set again.\n\n"
    : "";
  return (
    `# ${name}\n\n` +
    "This is a standalone Solid 2 app exported from Karst.\n\n" +
    `Install with \`${install}\`; installing ${source}. ` +
    (sqlite
      ? `Then run \`${run} dev\`. `
      : `Set \`DATABASE_URL\` to a Postgres connection URL, then run \`${run} db:migrate\` before \`${run} dev\`. `) +
    `\`${run} build\` builds production and \`${run} preview\` runs the built ` +
    "Node server (`dist/server/node.js`, `PORT`/`HOST`).\n\n" +
    reopen +
    (sqlite ? nativeSqliteNote(run) : nativePostgresNote(run)) +
    `\`karst/db/schema\` resolves to \`${NATIVE_SCHEMA_MODULE_PATH}\` (Vite alias and TypeScript paths). ` +
    (sqlite
      ? "Collection operations use this database.\n\n"
      : "Collection operations and `drizzle` use this database.\n\n") +
    "The `collection()` declarations in your source are the schema. To change it, edit them and run " +
    `\`${run} db:generate\` followed by \`${run} db:migrate\`. \`${NATIVE_SCHEMA_MODULE_PATH}\` and \`karst-env.d.ts\` are ` +
    `generated from the declarations (\`${run} db:schema\`, which \`db:generate\` runs first); do not edit them. ` +
    `\`db:schema\` evaluates the modules \`${NATIVE_COLLECTIONS_PATH}\` imports and needs no database. When a new module ` +
    "declares a collection, add a line for it there; until then it is not in the schema. A declaration must run when " +
    "its module loads: one already in the schema that stops running, because its module is no longer reached or it moved " +
    "into a function, leaves the schema, `db:schema` reports it and the next migration drops its table.\n\n" +
    "Each server function and HTTP handler runs in one database transaction, as in Karst: it begins at " +
    "the first database operation, commits when the function or handler returns, and rolls back when it " +
    `throws (a thrown redirect included); \`${NATIVE_SERVER_CONFIG_PATH}\` and \`${NATIVE_MIDDLEWARE_PATH}\` install it. ` +
    (sqlite
      ? "SQLite has one writer, so an open transaction holds the database and other requests wait until it settles. "
      : "") +
    'A `"use autocommit"` directive at the start of its body makes each collection operation commit alone, so a ' +
    'later throw leaves earlier writes, and `"use transaction"` keeps the one transaction. A function added later ' +
    `follows the same directives: \`${NATIVE_COMMIT_MODES_PATH}\`, a Vite transform, reads them at build time. ` +
    `The project default, when it is immediate, is \`commit\` in \`${NATIVE_DATABASE_PATH}\`. There is no invocation ` +
    "journal or retry here, so a failed immediate function's earlier writes stay and a client that retries runs it " +
    "again. `transaction` from `karst/db` groups writes in either mode.\n\n" +
    "An import of named icons from `@lucide/solid` loads only those icons, as in Karst: " +
    `\`${NATIVE_LUCIDE_IMPORTS_PATH}\`, a Vite transform, imports each from its own module ` +
    "(`@lucide/solid/icons/plus`). The package's barrel would load every icon, about 2,400 modules in dev. " +
    "An import that also names something other than an icon (`Icon`, `LucideProvider`) stays on the barrel. " +
    'A query declared inside a component (`query(...)` or `GET(...)` over a `"use server"` function) answers ' +
    `GET requests before the server renders that component: \`${NATIVE_READ_GRANTS_PATH}\`, a Vite transform, ` +
    "grants each one at import, as Karst does; Solid grants it only when the declaration runs.\n\n" +
    "A server function that throws an `Error`, or an instance of an `Error` class the app declares, with no `code` " +
    'of its own, shows the page its message, as in Karst; Solid sends any other failure as "Internal Server Error". ' +
    `\`${NATIVE_AUTHORED_THROWS_PATH}\`, a Vite transform, marks each \`throw\` and class of the server build.\n\n` +
    `In dev, Vite pre-bundles \`karst\`; \`${NATIVE_KARST_DEPENDENCIES_PATH}\` resolves the packages the bundle leaves ` +
    "out, such as Kobalte, from where `karst` is installed, since they need not be installed at the project root.\n\n" +
    "`src/` and `public/` hold the project's authored files unchanged. The modules this export generates " +
    `(\`${NATIVE_DATABASE_PATH}\`, \`${NATIVE_SERVER_CONFIG_PATH}\`, \`${NATIVE_COMMIT_MODES_PATH}\`, \`${NATIVE_READ_GRANTS_PATH}\`, \`${NATIVE_AUTHORED_THROWS_PATH}\`, \`${NATIVE_LUCIDE_IMPORTS_PATH}\`, \`${NATIVE_KARST_DEPENDENCIES_PATH}\`, \`${NATIVE_COLLECTIONS_PATH}\`, \`${NATIVE_DB_SCHEMA_PATH}\`, and the ` +
    "middleware, HTTP route, record route and app root modules where the project needs them) are in `karst/`, " +
    "which is not Karst's `.karst/` state directory.\n\n" +
    `The catalog font, DM Sans (SIL Open Font License 1.1), is in \`${NATIVE_SANS_FONT_DIRECTORY}/\` with its licence; ` +
    (appRoot
      ? `the app root \`${NATIVE_APP_ROOT_PATH}\` imports \`${NATIVE_SANS_FONT_STYLESHEET}\`.\n\n`
      : `import \`${NATIVE_SANS_FONT_STYLESHEET}\` from your app entry to load it; until then text falls back to the system sans-serif.\n\n`) +
    "The project `.env` is not exported. Server code reads names such as `process.env.NAME` from the server " +
    "process environment. Names starting with `PUBLIC_` (`envPrefix` in `vite.config.ts`) are read by Vite when " +
    "`vite build` or the dev server runs, from the environment or a `.env` file you add, and are compiled into " +
    "the client as `import.meta.env.PUBLIC_NAME`.\n\n" +
    "Auth and storage (`karst/auth`, `karst/storage`) retain coded refusals. Blob fields stay null; " +
    "blob writes refuse KST_STANDALONE_BLOB_WRITE, including raw database writes. Programs are not exported.\n"
  );
}

/** The note's Postgres paragraphs: a local database, and when migrations run. */
function nativePostgresNote(run: string): string {
  return (
    "For local development, start an empty Postgres database:\n\n" +
    "```sh\ndocker run --name exported-app-db -e POSTGRES_PASSWORD=local -e POSTGRES_DB=app " +
    "-p 127.0.0.1:5432:5432 -d postgres:16-alpine\n" +
    `export DATABASE_URL=postgres://postgres:local@127.0.0.1:5432/app\n${run} db:migrate\n${run} dev\n\`\`\`\n\n` +
    "If the `exported-app-db` container already exists, `docker start exported-app-db` runs it again; to start " +
    "empty, run `docker rm -f exported-app-db` first.\n\n" +
    "The database starts empty; existing rows and uploaded files are not copied. The schema holds the declared " +
    "entities and fields only; storage Karst retained for removed declarations is not exported. Migrations run only " +
    `through \`${run} db:migrate\`, never at server startup.` +
    " Without `DATABASE_URL`, data calls refuse KST_STANDALONE_DATABASE_UNAVAILABLE.\n\n"
  );
}

/** The note's SQLite paragraphs: where the file is, and when migrations run. */
function nativeSqliteNote(run: string): string {
  return (
    `The app keeps its data in the SQLite file \`DATABASE_FILE\` names, \`${NATIVE_SQLITE_FILE}\` by default, through ` +
    "Node's built-in `node:sqlite` (Node 22.16 or later); there is no database server to start. The file's path, " +
    "when relative, and the `drizzle/` migrations folder resolve from the directory the server starts in, so start " +
    "it from this folder. To start empty, stop the server and delete the file with its `-wal` and `-shm` files.\n\n" +
    "The database starts empty; existing rows and uploaded files are not copied. The schema holds the declared " +
    "entities and fields only; storage Karst retained for removed declarations is not exported. At its first data " +
    "operation the server creates the file and applies the migrations in `drizzle/` it has not applied yet. " +
    `\`${run} db:migrate\` applies them without starting the server; a running server applies new ones only ` +
    "after a restart.\n\n"
  );
}

/**
 * The note's Cloudflare section (a SQLite export): the on-demand plugin, the scripts, the database
 * choice, save-at-end and migrations. Like every file in the tree, Tailwind scans it for class
 * names, so its words stay clear of utility names.
 */
function nativeCloudflareNote(manager: EjectPackageManagerV1): string {
  const run = manager === "pnpm" ? "pnpm" : "npm run";
  return (
    "\n## Cloudflare\n\n" +
    "The app also builds as one Cloudflare Worker: the server, the client files as its assets, and the " +
    "collections in a D1 database. Its Vite plugin is not a dependency, since it brings `wrangler` and " +
    `\`workerd\` (about 180 MB); install it once with \`${cloudflarePluginInstall(manager)}\`. Then:\n\n` +
    `- \`${run} build:cloudflare\` builds the Worker into \`dist/\` (\`vite build --mode cloudflare\`).\n` +
    `- \`${run} dev:cloudflare\` runs the dev server in \`workerd\`, Cloudflare's runtime, with a local D1 database.\n` +
    `- \`${run} deploy:cloudflare\` deploys the last build with \`wrangler deploy\`, through the wrangler that install ` +
    "added. It asks you to log in and creates the D1 database at the first deploy. " +
    `With wrangler logged out, \`${run} deploy:cloudflare ${manager === "pnpm" ? "" : "-- "}--temporary\` deploys to a ` +
    "temporary account for 60 minutes; logged in, it deploys to your account.\n\n" +
    `\`wrangler.jsonc\` configures the Worker, \`${NATIVE_WORKER_PATH}\` is its entry and ` +
    `\`${NATIVE_CLOUDFLARE_DATABASE_PATH}\` binds its database: D1, \`DB\` in \`wrangler.jsonc\`. To keep the ` +
    "collections in a SQLite Durable Object instead, which needs nothing created, replace `karst/db/d1` with " +
    `\`karst/db/durable-object\` and \`"DB"\` with \`"DATA"\` in \`${NATIVE_CLOUDFLARE_DATABASE_PATH}\`, ` +
    "and remove `d1_databases` from `wrangler.jsonc`.\n\n" +
    "A Worker cannot keep a database transaction open while a handler awaits, so on Cloudflare a server " +
    "function or HTTP handler that runs in one transaction on Node saves its writes together when it returns, " +
    "and none when it throws. `create` " +
    "returns the row it will save and a read by id sees the request's earlier writes, but any other read of a " +
    'collection the request already wrote refuses with a code: read before writing. A `"use transaction"` ' +
    "directive refuses the Cloudflare build, naming the function; remove it to save at the end. " +
    '`"use autocommit"` saves each operation alone, as on Node.\n\n' +
    "The Worker applies the migrations in `drizzle/` it has not applied at its first data call. " +
    `\`${NATIVE_MIGRATIONS_PATH}\` collects them when the Worker builds, so a migration \`db:generate\` ` +
    "writes takes effect at the next build and deploy.\n"
  );
}

/** The note's file-route paragraph: what the generated route files do and what to keep aligned. */
function nativeFileRoutesNote(
  routing: RoutingConfigurationV1,
  filePages: boolean,
  http: boolean,
  manager: EjectPackageManagerV1,
): string {
  return (
    `\n## Routes\n\nRoute files under \`${routing.directory}\` are copied unchanged.` +
    (filePages
      ? " The `fileRoutes` Vite plugin builds the pages from them, eagerly (`codeSplitting: false`) " +
        "and with one module instance per route file."
      : "") +
    (http
      ? ` \`${NATIVE_MIDDLEWARE_PATH}\` serves their HTTP method exports from \`${NATIVE_HTTP_ROUTES_PATH}\`, ` +
        "which imports each route module with HTTP methods; add a row there when you add one. A client-rendered " +
        `build answers an HTML GET at a handler path with the app document; \`${manager === "pnpm" ? "pnpm" : "npm run"} dev\` runs the handler.`
      : "") +
    "\n"
  );
}

/**
 * Record routes in the exported app. `recordHref` in `karst/catalog` reads the realm's
 * record-route registry, which a Karst host fills from the revision's native route rows. The
 * export fills it from this generated module, which the generated app root imports before the
 * authored root, so the server render and the client hydration read the same table.
 */
const NATIVE_RECORD_ROUTES_PATH = "karst/record-routes.ts";
const NATIVE_APP_ROOT_PATH = "karst/app.tsx";
/**
 * The catalog font in the exported app. A Karst page gets DM Sans from the project shell's
 * stylesheet; the export has no shell, so it carries the release's copy (`sansFont`) here and the
 * generated app root imports the stylesheet.
 */
const NATIVE_SANS_FONT_DIRECTORY = "karst/fonts";
const NATIVE_SANS_FONT_STYLESHEET = `${NATIVE_SANS_FONT_DIRECTORY}/dm-sans.css`;
/** The Solid plugin's default app modules, in its probing order. */
const SOLID_APP_MODULES = ["App", "app"].flatMap((name) =>
  ["tsx", "jsx", "ts", "js", "tsrx"].map((extension) => `src/${name}.${extension}`),
);
/** Authored Solid entries: the plugin then renders through them and ignores `start.app`. */
const SOLID_ENTRY_MODULES = ["entry-server", "entry-client"].flatMap((name) =>
  ["tsx", "jsx", "ts", "js", "mjs", "tsrx"].map((extension) => `src/${name}.${extension}`),
);

/**
 * The authored app module the generated root re-exports: the plugin-default app module, unless an
 * authored entry makes the plugin render through it instead. The root loads the font and, with
 * record routes, their table before the app renders. Null when record routes need a root the
 * export cannot write; undefined when only the font would, which the note then asks the app to
 * import.
 */
function nativeAppRootTarget(
  projected: readonly string[],
  recordRoutes: AcceptedPageRoutes,
): string | null | undefined {
  const app = SOLID_ENTRY_MODULES.some((path) => projected.includes(path))
    ? undefined
    : SOLID_APP_MODULES.find((path) => projected.includes(path));
  return app ?? (hasRecordRoutes(recordRoutes) ? null : undefined);
}

function hasRecordRoutes(routes: AcceptedPageRoutes): boolean {
  return routes.records.size > 0 || routes.lists.size > 0;
}

type AcceptedPageRoutes = Readonly<{
  records: ReadonlyMap<string, readonly string[]>;
  lists: ReadonlyMap<string, readonly string[]>;
}>;

function nativeRecordRoutesModule(routes: AcceptedPageRoutes): string {
  return (
    "/**\n" +
    " * Record and list pages of the exported revision: `recordHref` and `listHref` in `karst/catalog`\n" +
    " * read these tables. Generated by `karst eject --native`; keep them aligned with the routes that\n" +
    " * declare `info.record` and `info.list`. Each collection lists its pages in route order.\n" +
    " */\n" +
    `const routes: ReadonlyMap<string, readonly string[]> = new Map(${JSON.stringify([...routes.records])});\n` +
    `const lists: ReadonlyMap<string, readonly string[]> = new Map(${JSON.stringify([...routes.lists])});\n\n` +
    "type RecordRouteRegistry = { revision: 1; current: ReadonlyMap<string, readonly string[]> | undefined; lists?: ReadonlyMap<string, readonly string[]>; listeners: Set<() => void> };\n" +
    "const realm = globalThis as Record<PropertyKey, unknown>;\n" +
    'const key = Symbol.for("karst.record-routes.v1");\n' +
    "const registry = (realm[key] ??= { revision: 1, current: undefined, listeners: new Set() }) as RecordRouteRegistry;\n" +
    "registry.current = routes;\n" +
    "registry.lists = lists;\n" +
    "for (const listener of [...registry.listeners]) listener();\n"
  );
}

function nativeAppRootModule(app: string, recordRoutes: boolean): string {
  const specifier = `../${app.replace(/\.[^.]+$/u, "")}`;
  return (
    (recordRoutes
      ? "// The app root: the catalog font and the record-route table first, then the authored root.\n"
      : "// The app root: the catalog font first, then the authored root.\n") +
    `import "./${posix.relative("karst", NATIVE_SANS_FONT_STYLESHEET)}";\n` +
    (recordRoutes ? `import "./${posix.basename(NATIVE_RECORD_ROUTES_PATH, ".ts")}";\n` : "") +
    `export { default } from ${JSON.stringify(specifier)};\n`
  );
}

const NATIVE_MIDDLEWARE_PATH = "karst/middleware.ts";
const NATIVE_HTTP_ROUTES_PATH = "karst/http-routes.ts";
const NATIVE_SERVER_CONFIG_PATH = "karst/server-config.ts";
/**
 * Connects the export's database binding, `karst/db/postgres` to `DATABASE_URL` or `karst/db/sqlite`
 * to `DATABASE_FILE`; the plugin's `start.serverSetup`.
 */
const NATIVE_DATABASE_PATH = "karst/db.server.ts";
/** A SQLite export's database file when `DATABASE_FILE` is unset, relative to the server's directory. */
const NATIVE_SQLITE_FILE = "data/app.sqlite";

/**
 * A generated module's text for the export's database. Each module is written against
 * `karst/db/postgres`; the SQLite binding exports the same request-scope functions.
 */
function forDatabase(text: string, database: NativeExportDatabaseV1): string {
  return database === "postgres" ? text : text.replaceAll("karst/db/postgres", "karst/db/sqlite");
}

/** `karst/db.server.ts`: binds the generated schema to the export's database. */
function nativeDatabaseModule(
  database: NativeExportDatabaseV1,
  schemaBinding: string,
  commit: "autocommit" | undefined,
): string {
  const schema = `import { ${schemaBinding} as schema } from "../db/schema";\n\n`;
  const mode = commit === undefined ? "" : `, commit: ${JSON.stringify(commit)}`;
  if (database === "postgres")
    return `import { connect } from "karst/db/postgres";\n${schema}await connect(schema${commit === undefined ? "" : `, { commit: ${JSON.stringify(commit)} }`});\n`;
  return (
    `import { connect } from "karst/db/sqlite";\n${schema}` +
    `connect(schema, { file: process.env.DATABASE_FILE ?? ${JSON.stringify(NATIVE_SQLITE_FILE)}, migrations: "drizzle"${mode} });\n`
  );
}

/**
 * A SQLite export's Cloudflare build (`vite build --mode cloudflare`): one Worker over the Solid
 * plugin's `ssr` environment, its collections on D1 or a SQLite Durable Object. The Cloudflare Vite
 * plugin brings `wrangler` and `workerd` (about 180 MB), so the export does not depend on it: the
 * build loads it with `import()` and names the install command when it is absent [HUMAN 2026-11-23].
 */
const CLOUDFLARE_VITE_PLUGIN = "@cloudflare/vite-plugin@1.68.0";
/**
 * The `wrangler` the plugin pins as its own dependency, which also meets its peer range
 * (`^4.157.0`). The install names it, so the newest wrangler on install day, whose `workerd` may
 * be younger than a release-age cutoff, does not decide what the export installs. The
 * `deploy:cloudflare` script runs this installed binary, so the export builds and deploys with one
 * wrangler and its one `workerd`.
 */
const CLOUDFLARE_PLUGIN_WRANGLER = "wrangler@4.157.0";
const CLOUDFLARE_COMPATIBILITY_DATE = "2026-11-01";
/** The Worker entry: the plugin's request handler and the Durable Object class. */
const NATIVE_WORKER_PATH = "karst/worker.ts";
/** The Cloudflare build's `start.serverSetup`; under that mode `karst/db/sqlite` resolves here. */
const NATIVE_CLOUDFLARE_DATABASE_PATH = "karst/db.cloudflare.ts";
/** The SQL of each migration in `drizzle/`, collected when the Worker builds. */
const NATIVE_MIGRATIONS_PATH = "karst/migrations.ts";
/** The request-scope functions every generated module imports from the database binding. */
const REQUEST_SCOPE_EXPORTS =
  "commitModeOf, declareCommitMode, markAuthoredThrow, registerAuthoredClass, runInRequestScope, serverErrorAnswer, wrapServerFunctionInvocation";

/**
 * The command that installs the Cloudflare Vite plugin and its `wrangler` peer with the export's
 * package manager, at exact versions. The export's script policy already denies `workerd`'s
 * postinstall.
 */
function cloudflarePluginInstall(manager: EjectPackageManagerV1): string {
  const packages = `${CLOUDFLARE_VITE_PLUGIN} ${CLOUDFLARE_PLUGIN_WRANGLER}`;
  return manager === "pnpm"
    ? `pnpm add --save-dev --save-exact ${packages}`
    : `npm install --save-dev --save-exact ${packages}`;
}

/** A Worker name: lowercase letters, digits and dashes, at most 63 characters. */
function cloudflareWorkerName(name: string): string {
  const folded = nativePackageName(name)
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 63)
    .replace(/-+$/u, "");
  return folded.length === 0 ? "karst-export" : folded;
}

/**
 * `karst/db.cloudflare.ts`: the collections on the D1 database `wrangler.jsonc` binds as `DB`,
 * with `karst/db.server.ts`'s commit default. It also re-exports the binding's request scope, which
 * the Cloudflare build resolves `karst/db/sqlite` to, so switching to the Durable Object is an edit
 * of this file alone. It names the binding rather than importing `cloudflare:workers`: a client-mode
 * build renders its page shell by importing the built Worker in Node, where that module does not
 * exist, so the binding entry reads it at the first data call.
 */
function nativeCloudflareDatabaseModule(schemaBinding: string, commit: "autocommit" | undefined) {
  return (
    "// The Cloudflare build's database (`serverSetup` under `--mode cloudflare` in vite.config.ts):\n" +
    "// the collections on the D1 database wrangler.jsonc binds as DB. To keep them in the SQLite\n" +
    '// Durable Object instead, replace "karst/db/d1" with "karst/db/durable-object" in both imports\n' +
    '// below and "DB" with "DATA". In that mode karst/db/sqlite resolves to this file, so the\n' +
    "// request scope comes from the same binding. Generated by `karst eject --native`.\n" +
    'import { connect } from "karst/db/d1";\n' +
    `import { ${schemaBinding} as schema } from "../db/schema";\n` +
    `import { migrations } from "./${posix.basename(NATIVE_MIGRATIONS_PATH, ".ts")}";\n\n` +
    `connect(schema, { binding: "DB", migrations${commit === undefined ? "" : `, commit: ${JSON.stringify(commit)}`} });\n\n` +
    `export { ${REQUEST_SCOPE_EXPORTS} } from "karst/db/d1";\n`
  );
}

const NATIVE_WORKER_TS =
  "// The Cloudflare Worker (`main` in wrangler.jsonc): the Solid app's request handler, and the\n" +
  "// Durable Object class the DATA binding names. A client-mode build renders the page shell through\n" +
  "// `handleRequest`. Generated by `karst eject --native`.\n" +
  'export { default, handleRequest } from "virtual:solid-ssr-handler";\n' +
  'export { KarstData } from "karst/db/durable-object";\n';

const NATIVE_MIGRATIONS_TS =
  "// The SQL of each migration in drizzle/, keyed by its folder name. Vite collects the folder when\n" +
  "// the Worker builds, and the database binding applies the ones not yet applied at the first data\n" +
  "// call. Generated by `karst eject --native`.\n" +
  'const files = import.meta.glob<string>("../drizzle/*/migration.sql", { query: "?raw", import: "default", eager: true });\n\n' +
  "export const migrations: Readonly<Record<string, string>> = Object.fromEntries(\n" +
  '  Object.entries(files).map(([path, sql]) => [path.split("/").at(-2)!, sql]),\n' +
  ");\n";

/** `wrangler.jsonc`: the Worker, its D1 database and its SQLite Durable Object. */
function nativeWranglerConfig(name: string): string {
  const worker = cloudflareWorkerName(name);
  return (
    "// The Cloudflare Worker. `vite build --mode cloudflare` writes the deployable configuration to\n" +
    "// dist/server/wrangler.json, which `wrangler deploy` reads. The first deploy creates the D1\n" +
    "// database. Generated by `karst eject --native`.\n" +
    "{\n" +
    `  "name": ${JSON.stringify(worker)},\n` +
    `  "main": "./${NATIVE_WORKER_PATH}",\n` +
    `  "compatibility_date": "${CLOUDFLARE_COMPATIBILITY_DATE}",\n` +
    '  "compatibility_flags": ["nodejs_compat"],\n' +
    `  "d1_databases": [{ "binding": "DB", "database_name": ${JSON.stringify(worker)} }],\n` +
    '  "durable_objects": { "bindings": [{ "name": "DATA", "class_name": "KarstData" }] },\n' +
    '  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["KarstData"] }]\n' +
    "}\n"
  );
}

/** `drizzle.config.ts`: drizzle-kit's dialect and connection for the export's database. */
function nativeDrizzleConfig(database: NativeExportDatabaseV1): string {
  if (database === "postgres")
    return 'import { defineConfig } from "drizzle-kit";\n\nexport default defineConfig({\n  dialect: "postgresql",\n  schema: "./db/schema.ts",\n  out: "./drizzle",\n  dbCredentials: { url: process.env.DATABASE_URL ?? "" },\n});\n';
  // `drizzle-kit migrate` opens the file with `node:sqlite`, which does not create its directory.
  return (
    'import { mkdirSync } from "node:fs";\n' +
    'import { dirname } from "node:path";\n' +
    'import { defineConfig } from "drizzle-kit";\n\n' +
    `const url = process.env.DATABASE_FILE ?? ${JSON.stringify(NATIVE_SQLITE_FILE)};\n` +
    "mkdirSync(dirname(url), { recursive: true });\n\n" +
    'export default defineConfig({\n  dialect: "sqlite",\n  schema: "./db/schema.ts",\n  out: "./drizzle",\n  dbCredentials: { url },\n});\n'
  );
}

/** The Vite transform that reads commit directives at build time. */
const NATIVE_COMMIT_MODES_PATH = "karst/commit-modes.ts";
/** The Vite transform that imports each named Lucide icon from its own module. */
const NATIVE_LUCIDE_IMPORTS_PATH = "karst/lucide-imports.ts";
/** The Vite transform that grants GET at import to each server function a read declares. */
const NATIVE_READ_GRANTS_PATH = "karst/read-grants.ts";
/** The Vite transform that marks the app's own throws in server code, as Karst marks them. */
const NATIVE_AUTHORED_THROWS_PATH = "karst/authored-throws.ts";
/** The Vite resolver that lets dev pre-bundle `karst`. */
const NATIVE_KARST_DEPENDENCIES_PATH = "karst/karst-dependencies.ts";

/** Imports each module that declares a collection; `db:schema` loads it. */
const NATIVE_COLLECTIONS_PATH = "karst/collections.ts";
/** The `db:schema` script. */
const NATIVE_DB_SCHEMA_PATH = "karst/db-schema.ts";

interface NativeViteOptions {
  /** Render through the generated app root that loads the record-route table first. */
  readonly appRoot: boolean;
  /** The accepted `delivery.ssr`: SSR start mode, otherwise client mode. */
  readonly ssr: boolean;
  /** The accepted routing when it delivers file pages. */
  readonly filePages: RoutingConfigurationV1 | undefined;
  /** The route directory has HTTP method exports: the middleware serves them. */
  readonly http: boolean;
  /** The `karst` entries the source imports, which dev pre-bundles at startup. */
  readonly karstEntries: readonly string[];
  /** A SQLite export's Cloudflare build: the command that installs its Vite plugin. */
  readonly cloudflareInstall: string | undefined;
}

/**
 * The `karst` entries the accepted modules import, sorted; admission admits only the app-facing
 * ones. `karst/db/schema` is left out: the config aliases it to the export's own schema. Dev
 * pre-bundles them at startup: an entry Vite first meets when a route module loads would be pre-bundled then, and
 * Vite reloads the page (a route module is reached through `virtual:file-routes`, which its
 * startup scan does not follow).
 */
function importedKarstEntries(
  nodes: AcceptedProjectHistoryReadOnlyLoadedRevision["material"]["normalized"]["nodes"],
): readonly string[] {
  const entries = new Set<string>();
  for (const node of nodes) {
    if (node.kind !== "leaf" || node.value.kind !== "module") continue;
    for (const row of node.value.imports)
      if (row.specifier.startsWith("karst/") && row.specifier !== "karst/db/schema")
        entries.add(row.specifier);
  }
  return [...entries].sort();
}

const NATIVE_VITE_DATABASE_PLUGIN =
  "// The pinned Solid dev endpoint loads its function module before its instrumented handler.\n" +
  "// Install the database first on that route too; the SSR runner owns module caching.\n" +
  "function databaseBeforeFunctions(): Plugin {\n" +
  '  return { name: "export-database-before-functions", configureServer(server) {\n' +
  "    server.middlewares.use(async (request, _response, next) => {\n" +
  "      try {\n" +
  '        if (request.url?.startsWith("/_server/")) {\n' +
  "          const ssr = server.environments.ssr;\n" +
  '          if (!isRunnableDevEnvironment(ssr)) throw new Error("The export requires a runnable SSR environment");\n' +
  `          await ssr.runner.import("/${NATIVE_DATABASE_PATH}");\n` +
  "        }\n" +
  "        next();\n" +
  "      } catch (error) { next(error); }\n" +
  "    });\n" +
  "  } };\n" +
  "}\n\n";

/**
 * File routes as Karst serves them: every page module is delivered eagerly
 * (`codeSplitting: false`), and each route file is one module instance per environment. Upstream
 * imports each export subset of a file as its own instance (`?pick=`), which would split state a
 * page shares with its `route` configuration or a handler; here the browser imports one pick list
 * per file and every server import resolves to the whole module the HTTP middleware imports.
 */
function nativeFileRoutesVite(directory: string): string {
  return (
    `const ROUTE_DIRECTORY = fileURLToPath(new URL(${JSON.stringify(`./${directory}`)}, import.meta.url));\n` +
    "\n" +
    "/** Pages only; HTTP method exports are served by karst/middleware.ts. One pick list per file. */\n" +
    "class OneInstancePageRouter extends PageFileSystemRouter {\n" +
    "  toRoute(src: string): RouteManifestEntry | undefined {\n" +
    "    const route = super.toRoute(src);\n" +
    "    if (route === undefined || route.page !== true || route.$component === undefined) return undefined;\n" +
    "    const component = route.$component as ModuleRef;\n" +
    '    const pick = [...new Set([...component.pick, ...(route.$$route === undefined ? [] : ["route"])])].sort();\n' +
    "    return { path: route.path, page: true, $component: { src, pick }, $$route: route.$$route === undefined ? undefined : { src, pick } };\n" +
    "  }\n" +
    "}\n" +
    "\n" +
    'const ROUTE_MODULE = "\\0karst-route-module:";\n' +
    "function isRouteModule(path: string): boolean {\n" +
    "  return path.startsWith(`${ROUTE_DIRECTORY}/`) && /\\.(?:ts|tsx)$/.test(path);\n" +
    "}\n" +
    "\n" +
    "/**\n" +
    " * The server resolves a route file's pick ids to the whole module. A picked `$css` is a synthetic\n" +
    " * name for the file's stylesheet imports; the browser module exports it as `undefined` so the\n" +
    " * `route` reference, a named import, resolves.\n" +
    " */\n" +
    "function oneInstancePerRouteFile(): Plugin[] {\n" +
    "  return [{\n" +
    '    name: "export-route-module-instances",\n' +
    '    enforce: "pre",\n' +
    "    resolveId(source) {\n" +
    '      if (this.environment.config.consumer !== "server") return undefined;\n' +
    '      const [path, query] = source.split("?");\n' +
    "      if (query === undefined || !isRouteModule(path!)) return undefined;\n" +
    '      const pick = new URLSearchParams(query).getAll("pick");\n' +
    '      return pick.length === 0 ? undefined : `${ROUTE_MODULE}${path}|${pick.join(",")}`;\n' +
    "    },\n" +
    "    load(id) {\n" +
    "      if (!id.startsWith(ROUTE_MODULE)) return undefined;\n" +
    '      const [path, names] = id.slice(ROUTE_MODULE.length).split("|");\n' +
    '      const picked = names!.split(",");\n' +
    '      const exported = picked.filter((name) => name !== "$css");\n' +
    '      return `export { ${exported.join(", ")} } from ${JSON.stringify(path)};\\n` +\n' +
    '        (picked.includes("$css") ? "export const $css = undefined;\\n" : "");\n' +
    "    },\n" +
    "  }, {\n" +
    '    name: "export-route-module-css-binding",\n' +
    '    enforce: "post",\n' +
    "    transform(code, id) {\n" +
    '      if (this.environment.config.consumer === "server") return undefined;\n' +
    '      const [path, query] = id.split("?");\n' +
    '      if (query === undefined || !isRouteModule(path!) || !new URLSearchParams(query).getAll("pick").includes("$css")) return undefined;\n' +
    "      return { code: `${code}\\nexport const $css = undefined;\\n`, map: null };\n" +
    "    },\n" +
    "  }];\n" +
    "}\n" +
    "\n" +
    'const pages = new OneInstancePageRouter({ dir: ROUTE_DIRECTORY, extensions: ["ts", "tsx"], httpMethods: true });\n\n'
  );
}

/**
 * Loads the Cloudflare Vite plugin, which the export does not depend on. The specifier is a
 * variable so TypeScript and a Node build never resolve it.
 */
function nativeCloudflarePluginLoader(install: string): string {
  return (
    "// `--mode cloudflare` builds one Cloudflare Worker (README, Cloudflare). Its Vite plugin is\n" +
    "// installed on demand, and only that mode loads it.\n" +
    "async function cloudflareWorker(): Promise<PluginOption> {\n" +
    '  const name = "@cloudflare/vite-plugin";\n' +
    "  try {\n" +
    "    const { cloudflare } = (await import(name)) as { cloudflare(options: object): PluginOption };\n" +
    '    return cloudflare({ viteEnvironment: { name: "ssr" } });\n' +
    "  } catch (error) {\n" +
    "    if (!String((error as Error).message).includes(`'${name}'`)) throw error;\n" +
    `    throw new Error(\`KST_CLOUDFLARE_VITE_PLUGIN_MISSING: the Cloudflare build needs \${name}; install it with \\\`${install}\\\`\`, { cause: error });\n` +
    "  }\n" +
    "}\n\n"
  );
}

/**
 * The pinned plugin's configuration: start mode, the export's database and request scope. A SQLite
 * export's configuration also builds a Cloudflare Worker under `--mode cloudflare`; without that
 * mode it configures what a Postgres export's does.
 */
function nativeViteConfig(options: NativeViteOptions): string {
  const routing = options.filePages;
  const cloudflare = options.cloudflareInstall !== undefined;
  const start = [
    ...(options.appRoot ? [`app: "./${NATIVE_APP_ROOT_PATH}"`] : []),
    cloudflare
      ? `serverSetup: cloudflare ? "./${NATIVE_CLOUDFLARE_DATABASE_PATH}" : "./${NATIVE_DATABASE_PATH}"`
      : `serverSetup: "./${NATIVE_DATABASE_PATH}"`,
    ...(!options.http ? [] : [`middleware: "./${NATIVE_MIDDLEWARE_PATH}"`]),
    cloudflare ? "nodeServer: !cloudflare" : "nodeServer: true",
  ];
  const solid =
    `solid({ start: { ${start.join(", ")} }, ssr: ${options.ssr}, ` +
    `serverFunctions: { serverSetup: "./${NATIVE_SERVER_CONFIG_PATH}" }` +
    `${routing === undefined ? "" : ', extensions: [".tsx"]'} })`;
  const plugins = [
    "lucideImports()",
    "karstDependencies()",
    cloudflare ? "...(cloudflare ? [] : [databaseBeforeFunctions()])" : "databaseBeforeFunctions()",
    solid,
    cloudflare ? "commitModes(cloudflare)" : "commitModes()",
    "readGrants()",
    "authoredThrows()",
    ...(routing === undefined
      ? []
      : [
          "fileRoutes({ codeSplitting: false, routers: { client: pages, ssr: pages } })",
          "...oneInstancePerRouteFile()",
        ]),
    "tailwindcss()",
    ...(cloudflare ? ["...(cloudflare ? [await cloudflareWorker()] : [])"] : []),
  ];
  const config =
    `  plugins: [${plugins.join(", ")}],\n` +
    "  resolve: {\n" +
    "    // The exported project owns its database schema.\n" +
    "    alias: [{\n" +
    "      find: /^karst\\/db\\/schema$/,\n" +
    `      replacement: fileURLToPath(new URL("./${NATIVE_SCHEMA_MODULE_PATH}", import.meta.url)),\n` +
    (cloudflare
      ? "    }, ...(cloudflare ? [{\n" +
        "      // The Worker's request scope comes from its database binding.\n" +
        "      find: /^karst\\/db\\/sqlite$/,\n" +
        `      replacement: fileURLToPath(new URL("./${NATIVE_CLOUDFLARE_DATABASE_PATH}", import.meta.url)),\n` +
        "    }] : [])],\n"
      : "    }],\n") +
    "  },\n" +
    (options.karstEntries.length === 0
      ? ""
      : "  // Dev pre-bundles the karst entries the source imports at startup, so a page first loads\n" +
        "  // them bundled rather than finding one late and reloading. Add an entry the source starts to import.\n" +
        `  optimizeDeps: { include: [${options.karstEntries.map((entry) => JSON.stringify(entry)).join(", ")}] },\n`) +
    "  // The server bundles karst, so the catalog's Lucide imports resolve to their Solid source;\n" +
    "  // Lucide's browser build, which Node would load, throws on the server when it loads.\n" +
    '  ssr: { noExternal: ["karst"] },\n' +
    "  server: { port: 3000 },\n" +
    '  envPrefix: "PUBLIC_",\n' +
    "  build: {\n" +
    '    target: "esnext",\n' +
    "    assetsInlineLimit: 0,\n" +
    "  },\n" +
    (cloudflare
      ? "  // Each environment builds once; otherwise the client builds twice.\n" +
        "  ...(cloudflare ? { builder: { async buildApp(builder: ViteBuilder) {\n" +
        "    for (const environment of Object.values(builder.environments))\n" +
        "      if (!environment.isBuilt) await builder.build(environment);\n" +
        "  } } } : {}),\n"
      : "");
  return (
    'import solid from "@solidjs/vite-plugin";\n' +
    'import tailwindcss from "@tailwindcss/vite";\n' +
    (routing === undefined
      ? ""
      : 'import { PageFileSystemRouter, type ModuleRef, type RouteManifestEntry } from "filesystem-routing";\n' +
        'import { fileRoutes } from "filesystem-routing/vite";\n') +
    'import { fileURLToPath } from "node:url";\n' +
    (cloudflare
      ? 'import { defineConfig, isRunnableDevEnvironment, type Plugin, type PluginOption, type ViteBuilder } from "vite";\n'
      : 'import { defineConfig, isRunnableDevEnvironment, type Plugin } from "vite";\n') +
    `import { commitModes } from "./${NATIVE_COMMIT_MODES_PATH.replace(/\.ts$/u, "")}";\n` +
    `import { lucideImports } from "./${NATIVE_LUCIDE_IMPORTS_PATH.replace(/\.ts$/u, "")}";\n` +
    `import { readGrants } from "./${NATIVE_READ_GRANTS_PATH.replace(/\.ts$/u, "")}";\n` +
    `import { authoredThrows } from "./${NATIVE_AUTHORED_THROWS_PATH.replace(/\.ts$/u, "")}";\n` +
    `import { karstDependencies } from "./${NATIVE_KARST_DEPENDENCIES_PATH.replace(/\.ts$/u, "")}";\n\n` +
    NATIVE_VITE_DATABASE_PLUGIN +
    (cloudflare ? nativeCloudflarePluginLoader(options.cloudflareInstall!) : "") +
    (routing === undefined ? "" : nativeFileRoutesVite(routing.directory)) +
    (cloudflare
      ? "export default defineConfig(async ({ mode }) => {\n" +
        '  const cloudflare = mode === "cloudflare";\n' +
        `  return {\n${config.replace(/^(?=.)/gmu, "  ")}  };\n` +
        "});\n"
      : `export default defineConfig({\n${config}});\n`)
  );
}

/**
 * Exported server functions run in the Karst request scope: Solid calls
 * `wrapInvocation` inside its error conversion, so a throw or a thrown redirect rolls back. Solid's
 * server-error hook sends the app's own answers with their messages (`serverErrorAnswer`). With an
 * exported Router one of whose routes declares a `preload`, its flight-data collector answers a
 * single-flight write with the target page's preloaded queries, as `@solidjs/router/server`
 * documents; otherwise nothing registers and the Router reads again. Only a `preload:` property
 * counts: a method, a spread or a root `createRouter({ preload })` is not read.
 * The Router module, and through it every page, is imported at the first single-flight write, so a
 * client-mode page that touches browser globals when it loads never stops the server starting. A
 * failed import fails every later write the same way (Node keeps the module's evaluation error; the
 * Worker runs its lazy initializer once): Solid's `foldFlightData` logs the rejection and answers
 * without flight data, and the Router reads again.
 */
function nativeServerConfigModule(router: AcceptedExportedRouterV1 | undefined): string {
  const header =
    "// Pre-dispatch server-function configuration (`serverFunctions.serverSetup` in vite.config.ts).\n" +
    "// Each server function runs in one database transaction, as in Karst: it commits when the\n" +
    "// function returns and rolls back when it throws, a redirect included. Nested and direct calls\n" +
    '// join their caller\'s transaction. A "use autocommit" function commits each operation alone.\n' +
    "// A failure the app throws on purpose (an Error with no `code`) reaches the page with its message,\n" +
    '// as in Karst; any other shows "Internal Server Error".\n';
  const errors = "configureServerErrors({ onError: serverErrorAnswer });\n";
  if (router === undefined)
    return (
      header +
      'import { configureServerErrors } from "@solidjs/web";\n' +
      'import { configureServerFunctionsServer } from "@solidjs/web/server-functions/server";\n' +
      'import { serverErrorAnswer, wrapServerFunctionInvocation } from "karst/db/postgres";\n\n' +
      "configureServerFunctionsServer({ wrapInvocation: wrapServerFunctionInvocation });\n" +
      errors
    );
  const specifier = JSON.stringify(`../${router.file.replace(/\.[^./]+$/u, "")}`);
  return (
    header +
    "// A write the client sends as single flight (`X-Single-Flight`) answers with the data of the\n" +
    "// page it returns to: the Router's collector runs that page's route preloads and folds their\n" +
    "// query results into the response, so the client does not read them again. The Router module\n" +
    "// imports every page, which a client-mode app may write for the browser only, so it loads at the\n" +
    "// first such write, not with the server; if it fails to load, that write and every later one\n" +
    "// answer without flight data, and the client reads again.\n" +
    'import { configureServerErrors } from "@solidjs/web";\n' +
    'import { configureServerFunctionsServer } from "@solidjs/web/server-functions/server";\n' +
    'import { createFlightDataCollector } from "@solidjs/router/server";\n' +
    'import { serverErrorAnswer, wrapServerFunctionInvocation } from "karst/db/postgres";\n\n' +
    "let collect: ReturnType<typeof createFlightDataCollector> | undefined;\n\n" +
    "configureServerFunctionsServer({\n" +
    "  wrapInvocation: wrapServerFunctionInvocation,\n" +
    "  collectFlightData: async (event, outcome) =>\n" +
    `    (collect ??= createFlightDataCollector((await import(${specifier})).${router.name}))(event, outcome),\n` +
    "});\n" +
    errors
  );
}

const NATIVE_MIDDLEWARE_TS =
  "// The server middleware chain (`start.middleware` in vite.config.ts). It serves the HTTP method\n" +
  "// exports of the route directory through `createAPIHandler`, each request in one database\n" +
  "// transaction, as in Karst: it begins at the handler's first database\n" +
  "// operation and commits when the handler returns its Response, before the response is sent; a\n" +
  '// throw rolls it back. A "use autocommit" handler commits each operation alone instead, so a\n' +
  "// throw leaves earlier writes. A GET that returns undefined falls through to its page after the\n" +
  "// transaction settled. Failures answer as Karst does: a method the path's module does not\n" +
  "// export is a coded 404 (KST_HTTP_ROUTE_NOT_FOUND), and a throwing handler a coded JSON error. Every other\n" +
  "// request passes down the chain unchanged.\n" +
  'import type { StartMiddleware } from "@solidjs/vite-plugin";\n' +
  'import { createAPIHandler, createAPIMatcher } from "filesystem-routing/api";\n' +
  'import { commitModeOf, runInRequestScope } from "karst/db/postgres";\n' +
  `import routes, { type Handler } from "./${posix.basename(NATIVE_HTTP_ROUTES_PATH, ".ts")}";\n\n` +
  "const match = createAPIMatcher(routes);\n" +
  "const api = createAPIHandler(routes);\n" +
  'const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];\n\n' +
  "type Failure = { readonly code?: unknown; readonly fault?: unknown; readonly message?: unknown; readonly repair?: unknown };\n\n" +
  "/** A handler failure as Karst answers it: a coded error keeps its diagnostic, any other throw is KST_UNCAUGHT_THROW. */\n" +
  "function failed(error: unknown): Response {\n" +
  '  const coded = typeof error === "object" && error !== null && typeof (error as Failure).code === "string" ? error as Failure : undefined;\n' +
  "  if (coded === undefined) {\n" +
  '    return Response.json({ ok: false, code: "KST_UNCAUGHT_THROW", fault: "user", message: String(error) }, { status: 400 });\n' +
  "  }\n" +
  "  const code = coded.code as string;\n" +
  '  const fault = coded.fault === "system" ? "system" : "user";\n' +
  '  const status = fault === "system" || code === "KST_CAPABILITY_USED_AFTER_RETURN" || code === "KST_REQUEST_TRANSACTION_ABORTED" ? 500\n' +
  '    : code === "KST_UNIQUE_FIELD_CONFLICT" || code === "KST_REFERENCE_CONSTRAINT_VIOLATED" || code === "KST_WRITE_TARGET_STALE" ? 409 : 400;\n' +
  "  return Response.json({ ok: false, code, fault, message: String(coded.message ?? code),\n" +
  "    ...(coded.repair === undefined ? {} : { repair: coded.repair }) }, { status });\n" +
  "}\n\n" +
  "/** A plugin middleware: it receives the request event, whose request is `event.request`. */\n" +
  "const httpRoutes: StartMiddleware = async (event, next) => {\n" +
  "  const request = event.request;\n" +
  "  const path = new URL(request.url).pathname;\n" +
  "  const matched = match(path, request.method);\n" +
  "  if (matched === undefined) {\n" +
  '    const document = (request.method === "GET" || request.method === "HEAD") && (request.headers.get("accept") ?? "").includes("text/html");\n' +
  "    if (document || !METHODS.some((method) => match(path, method) !== undefined)) return next();\n" +
  '    return Response.json({ ok: false, code: "KST_HTTP_ROUTE_NOT_FOUND", fault: "user", message: `no HTTP entry serves ${request.method} ${path}`,\n' +
  '      repair: { id: "http-route-not-found", params: { method: request.method, path, reason: "method" } } }, { status: 404 });\n' +
  "  }\n" +
  "  const handler = matched.handler as Handler;\n" +
  "  const fallThrough = new Response(null);\n" +
  "  let rendering = false;\n" +
  "  return runInRequestScope(\n" +
  '    { kind: "http", method: request.method, path: handler.path, file: handler.file, export: handler.export },\n' +
  "    () => api(request, () => fallThrough),\n" +
  "    (response) => {\n" +
  "      if (response !== fallThrough) return response;\n" +
  "      rendering = true;\n" +
  "      return next();\n" +
  "    },\n" +
  "    commitModeOf(handler.require()[handler.export]),\n" +
  "  ).catch((error: unknown) => {\n" +
  "    if (rendering) throw error;\n" +
  "    return failed(error);\n" +
  "  });\n" +
  "};\n\n" +
  "export default [httpRoutes];\n";

/**
 * Each server module learns its functions' commit directives here, after Solid compiled them and
 * while they still hold their leading strings: the compiled `registerServerReference("id", fn)` pairs
 * a server function with the id its `wrapInvocation` hook receives, and a top-level function is the
 * value a route module exports. Eject has no ids and later functions have no row, so the export
 * cannot take a table from Karst. A placement Karst would refuse KST_COMMIT_DIRECTIVE_INVALID fails the build, because
 * it would otherwise do nothing. A top-level function that no route exports cannot be told from a
 * handler re-exported elsewhere, so its directive is recorded and never read.
 */
function nativeCommitModesModule(cloudflare: boolean): string {
  return (
    "// The Vite transform that reads commit directives at build time (`commitModes()` in\n" +
    '// vite.config.ts). It appends one call per function, which hands "use autocommit" and\n' +
    '// "use transaction" to `runInRequestScope` and `wrapServerFunctionInvocation`, so a function added\n' +
    (cloudflare
      ? '// after the export follows its directive. Under `--mode cloudflare` a "use transaction" fails the\n' +
        "// build: a Worker cannot keep a transaction open while a handler awaits. Generated by\n" +
        "// `karst eject --native`.\n"
      : "// after the export follows its directive. Generated by `karst eject --native`.\n") +
    'import type { Plugin } from "vite";\n\n' +
    "type Node = { readonly type: string; readonly [key: string]: unknown };\n\n" +
    'const MODES = new Map([["use autocommit", "autocommit"], ["use transaction", "transaction"]]);\n\n' +
    "const isNode = (value: unknown): value is Node =>\n" +
    '  typeof value === "object" && value !== null && typeof (value as Node).type === "string";\n\n' +
    "function children(node: Node): Node[] {\n" +
    "  return Object.values(node).flatMap((value) =>\n" +
    "    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],\n" +
    "  );\n" +
    "}\n\n" +
    "const isFunction = (node: unknown): node is Node =>\n" +
    '  isNode(node) && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type);\n\n' +
    "/** A string or template statement's text, when it is a commit directive. */\n" +
    "function commitText(statement: Node): string | undefined {\n" +
    '  if (statement.type !== "ExpressionStatement" || !isNode(statement.expression)) return undefined;\n' +
    "  const expression = statement.expression;\n" +
    "  const quasis = expression.quasis as readonly { readonly value: { readonly cooked: string } }[] | undefined;\n" +
    "  const text = expression.value ?? quasis?.[0]?.value.cooked;\n" +
    '  return typeof text === "string" && MODES.has(text) ? text : undefined;\n' +
    "}\n\n" +
    (cloudflare
      ? '/** Reads one parsed module; `refuse` fails the build, and so does `transaction` for a "use transaction". */\n' +
        "function commitRows(program: Node, refuse: (message: string) => never, transaction?: (name: string) => never): string[] {\n"
      : "/** Reads one parsed module; `refuse` fails the build. */\n" +
        "function commitRows(program: Node, refuse: (message: string) => never): string[] {\n") +
    "  const registers = new Set<string>();\n" +
    "  const topLevel = new Map<Node, string>();\n" +
    "  for (const statement of program.body as readonly Node[]) {\n" +
    '    if (statement.type === "ImportDeclaration") {\n' +
    "      for (const specifier of statement.specifiers as readonly Node[]) {\n" +
    '        if ((specifier.imported as Node | undefined)?.name === "registerServerReference")\n' +
    "          registers.add((specifier.local as Node).name as string);\n" +
    "      }\n" +
    "    }\n" +
    '    const declaration = statement.type === "ExportNamedDeclaration" ? (statement.declaration as Node | null) : statement;\n' +
    '    if (declaration?.type === "FunctionDeclaration" && declaration.id !== null) {\n' +
    "      topLevel.set(declaration, (declaration.id as Node).name as string);\n" +
    '    } else if (declaration?.type === "VariableDeclaration") {\n' +
    "      for (const row of declaration.declarations as readonly Node[]) {\n" +
    '        if (isFunction(row.init) && (row.id as Node).type === "Identifier") topLevel.set(row.init, (row.id as Node).name as string);\n' +
    "      }\n" +
    "    }\n" +
    "  }\n" +
    "  const rows: string[] = [];\n" +
    "  const serverFunctions = new Map<Node, string>();\n" +
    "  const prologue = new Set<Node>();\n" +
    "  const visit = (node: Node): void => {\n" +
    "    const callee = node.callee as Node | undefined;\n" +
    '    if (node.type === "CallExpression" && registers.has(callee?.name as string)) {\n' +
    "      const [id, target] = node.arguments as readonly Node[];\n" +
    '      if (isFunction(target) && typeof id?.value === "string") serverFunctions.set(target, id.value);\n' +
    "    }\n" +
    "    if (isFunction(node)) {\n" +
    "      const found: string[] = [];\n" +
    '      for (const statement of (node.body as Node).type === "BlockStatement" ? ((node.body as Node).body as readonly Node[]) : []) {\n' +
    '        if (typeof statement.directive !== "string") break;\n' +
    "        const text = commitText(statement);\n" +
    "        if (text === undefined) continue;\n" +
    "        found.push(text);\n" +
    "        prologue.add(statement);\n" +
    "      }\n" +
    '      if (found.length > 1) refuse(`repeats a directive (${found.join(", ")})`);\n' +
    "      const mode = found.length === 0 ? undefined : JSON.stringify(MODES.get(found[0]!));\n" +
    "      const server = serverFunctions.get(node);\n" +
    '      if (server !== undefined) rows.push(`$$karstCommitMode(${JSON.stringify(server)}${mode === undefined ? "" : `, ${mode}`});\\n`);\n' +
    "      else if (mode !== undefined) {\n" +
    "        const name = topLevel.get(node);\n" +
    "        if (name === undefined) refuse(`${found[0]} is not on an HTTP handler or server function`);\n" +
    "        rows.push(`$$karstCommitMode(${name}, ${mode});\\n`);\n" +
    "      }\n" +
    (cloudflare
      ? '      if (found[0] === "use transaction") transaction?.(server ?? topLevel.get(node)!);\n'
      : "") +
    "    }\n" +
    "    const text = commitText(node);\n" +
    "    if (text !== undefined && !prologue.has(node)) refuse(`${text} is outside a function's directive prologue`);\n" +
    "    children(node).forEach(visit);\n" +
    "  };\n" +
    "  visit(program);\n" +
    "  return rows;\n" +
    "}\n\n" +
    (cloudflare
      ? "export function commitModes(cloudflare = false): Plugin {\n"
      : "export function commitModes(): Plugin {\n") +
    "  return {\n" +
    '    name: "export-commit-modes",\n' +
    "    // After Solid's directive compiler, on plain JavaScript that `this.parse` reads.\n" +
    '    enforce: "post",\n' +
    "    transform(code, id) {\n" +
    '      if (this.environment.config.consumer !== "server" || id.includes("/node_modules/")) return undefined;\n' +
    "      if (!/\\.(?:[cm]?[jt]sx?|tsrx)(?:\\?|$)/.test(id)) return undefined;\n" +
    "      if (!/registerServerReference|use autocommit|use transaction/.test(code)) return undefined;\n" +
    (cloudflare
      ? '      const file = id.split("?")[0];\n' +
        "      const rows = commitRows(\n" +
        "        this.parse(code) as unknown as Node,\n" +
        "        (message) => this.error(`KST_COMMIT_DIRECTIVE_INVALID: ${message}`),\n" +
        "        cloudflare\n" +
        '          ? (name) => this.error(`KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE: "use transaction" on ${name} in ${file} asks for a transaction a Cloudflare Worker cannot hold; remove it, and the function saves its writes when it returns`)\n' +
        "          : undefined,\n" +
        "      );\n"
      : "      const rows = commitRows(this.parse(code) as unknown as Node, (message) =>\n" +
        "        this.error(`KST_COMMIT_DIRECTIVE_INVALID: ${message}`),\n" +
        "      );\n") +
    "      if (rows.length === 0) return undefined;\n" +
    "      const declare = 'import { declareCommitMode as $$karstCommitMode } from \"karst/db/postgres\";\\n';\n" +
    '      return { code: `${code}\\n${declare}${rows.join("")}`, map: null };\n' +
    "    },\n" +
    "  };\n" +
    "}\n"
  );
}

/**
 * Solid's server handler answers a GET to `/_server/data/<id>` only for an id a `GET(...)` has
 * granted, and `query(fn)` grants it when it runs. A read declared inside a component grants it
 * only while the server renders that component, which a client-mode server never does: each read
 * answers 405. This transform runs on Solid's directive output, server side, and grants each such
 * function at import. The Cloudflare tab build runs the same module.
 *
 * Security (FILE, comment): Solid exempts a declared read from its CSRF check, so a granted
 * function answers a cross-site GET from server start, where Solid answers one after the first
 * server render declared it. It matters only for a `query` that writes; a function no read names
 * stays POST-only.
 */
const NATIVE_READ_GRANTS_TS =
  "// The Vite transform that grants GET at import to a server function a read declares\n" +
  "// (`readGrants()` in vite.config.ts): `query(fn)` from @solidjs/router or `GET(fn)` over a\n" +
  '// "use server" function inside a component would grant it only while the server renders the\n' +
  "// component, so its GET answers 405 until then. Generated by `karst eject --native`.\n" +
  'import type { Plugin } from "vite";\n\n' +
  "type Node = { readonly type: string; readonly [key: string]: unknown };\n\n" +
  'const RUNTIME = "@solidjs/web/server-functions";\n' +
  'const READS = new Set([`${RUNTIME}:GET`, "@solidjs/router:query"]);\n\n' +
  "const isNode = (value: unknown): value is Node =>\n" +
  '  typeof value === "object" && value !== null && typeof (value as Node).type === "string";\n\n' +
  "function children(node: Node): Node[] {\n" +
  "  return Object.values(node).flatMap((value) =>\n" +
  "    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],\n" +
  "  );\n" +
  "}\n\n" +
  "/** The module-level registrations a read declares, by their binding's name. */\n" +
  "export function readGrantRows(program: Node): string[] {\n" +
  "  const imported = new Map<string, string>();\n" +
  "  const registered = new Set<string>();\n" +
  "  for (const statement of program.body as readonly Node[]) {\n" +
  '    if (statement.type === "ImportDeclaration") {\n' +
  "      const source = (statement.source as Node).value as string;\n" +
  "      for (const specifier of statement.specifiers as readonly Node[]) {\n" +
  '        if (specifier.type !== "ImportSpecifier") continue;\n' +
  "        const name = specifier.imported as Node;\n" +
  "        imported.set((specifier.local as Node).name as string, `${source}:${name.name ?? name.value}`);\n" +
  "      }\n" +
  '    } else if (statement.type === "VariableDeclaration") {\n' +
  "      for (const row of statement.declarations as readonly Node[]) {\n" +
  "        const init = row.init as Node | null;\n" +
  '        if (init?.type === "CallExpression" && imported.get((init.callee as Node).name as string) === `${RUNTIME}:registerServerReference`)\n' +
  "          registered.add((row.id as Node).name as string);\n" +
  "      }\n" +
  "    }\n" +
  "  }\n" +
  "  // A reference bound to a local name once in the module (`const fn = createServerReference(x)`),\n" +
  "  // then handed to a read; a name bound more than once is not resolved.\n" +
  "  const locals = new Map<string, string | null>();\n" +
  "  const passed: Node[] = [];\n" +
  "  const referenced = (node: Node | undefined): string | undefined => {\n" +
  "    const [target] = (node?.arguments ?? []) as readonly Node[];\n" +
  '    return node?.type === "CallExpression" &&\n' +
  "      imported.get((node.callee as Node).name as string) === `${RUNTIME}:createServerReference` &&\n" +
  '      target?.type === "Identifier" &&\n' +
  "      registered.has(target.name as string)\n" +
  "      ? (target.name as string)\n" +
  "      : undefined;\n" +
  "  };\n" +
  "  const visit = (node: Node): void => {\n" +
  '    if (node.type === "VariableDeclarator" && (node.id as Node).type === "Identifier") {\n' +
  "      const name = (node.id as Node).name as string;\n" +
  "      locals.set(name, locals.has(name) ? null : (referenced(node.init as Node | undefined) ?? null));\n" +
  "    }\n" +
  '    if (node.type === "CallExpression" && READS.has(imported.get((node.callee as Node).name as string) ?? "")) {\n' +
  "      const [argument] = node.arguments as readonly Node[];\n" +
  "      if (argument !== undefined) passed.push(argument);\n" +
  "    }\n" +
  "    children(node).forEach(visit);\n" +
  "  };\n" +
  "  visit(program);\n" +
  "  const rows = new Set<string>();\n" +
  "  for (const argument of passed) {\n" +
  "    const target =\n" +
  '      argument.type === "Identifier" ? locals.get(argument.name as string) : referenced(argument);\n' +
  "    if (target) rows.add(target);\n" +
  "  }\n" +
  "  return [...rows];\n" +
  "}\n\n" +
  "export function readGrants(): Plugin {\n" +
  "  return {\n" +
  '    name: "export-read-grants",\n' +
  "    // After Solid's directive compiler, on plain JavaScript that `this.parse` reads.\n" +
  '    enforce: "post",\n' +
  "    transform(code, id) {\n" +
  '      if (this.environment.config.consumer !== "server" || id.includes("/node_modules/")) return undefined;\n' +
  '      if (!/\\.(?:[cm]?[jt]sx?|tsrx)(?:\\?|$)/.test(id) || !code.includes("registerServerReference")) return undefined;\n' +
  "      const rows = readGrantRows(this.parse(code) as unknown as Node);\n" +
  "      if (rows.length === 0) return undefined;\n" +
  '      const grant = `import { GET as $$karstReadGrant, createServerReference as $$karstReadReference } from "${RUNTIME}";\\n`;\n' +
  '      return { code: `${code}\\n${grant}${rows.map((name) => `$$karstReadGrant($$karstReadReference(${name}));\\n`).join("")}`, map: null };\n' +
  "    },\n" +
  "  };\n" +
  "}\n";

/**
 * Karst sends a server function's deliberate throw, an Error or an instance of an authored Error
 * subclass with no diagnostic field, to the page with its message (KST_UNCAUGHT_THROW); Solid's
 * production server sends only a value marked `Symbol.for("solid.SafeError")` and replaces any
 * other with "Internal Server Error". Karst tells the app's throw from a package's at the `throw`
 * statement, so this transform wraps each one of the server build in `markAuthoredThrow` and
 * registers each top-level class, in place, so each line keeps its number; `serverErrorAnswer`
 * sends a marked answer. The generated `karst/` modules are Karst's and stay as they are. The
 * Cloudflare tab build runs the same module.
 */
const NATIVE_AUTHORED_THROWS_TS =
  "// The Vite transform that marks the app's own throws in server code (`authoredThrows()` in\n" +
  "// vite.config.ts), as Karst marks them: a server function that throws an Error, or an instance of\n" +
  "// an Error class the app declares, with no `code` of its own, shows the page its message (coded\n" +
  '// KST_UNCAUGHT_THROW); Solid sends any other failure as "Internal Server Error". Each `throw` goes\n' +
  "// through `markAuthoredThrow` and each top-level class is registered after its declaration, on\n" +
  "// the same line. The generated karst/ modules are left as they are.\n" +
  "// Generated by `karst eject --native`.\n" +
  'import type { Plugin } from "vite";\n\n' +
  "type Node = { readonly type: string; readonly start: number; readonly end: number; readonly [key: string]: unknown };\n\n" +
  "const isNode = (value: unknown): value is Node =>\n" +
  '  typeof value === "object" && value !== null && typeof (value as Node).type === "string";\n\n' +
  "function children(node: Node): Node[] {\n" +
  "  return Object.values(node).flatMap((value) =>\n" +
  "    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],\n" +
  "  );\n" +
  "}\n\n" +
  "/** The insertions that mark one parsed module, last first: each `throw`'s value and each top-level class. */\n" +
  "export function authoredThrowEdits(program: Node): [number, string][] {\n" +
  "  const edits: [number, string][] = [];\n" +
  "  for (const statement of program.body as readonly Node[]) {\n" +
  '    const declaration = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"\n' +
  "      ? (statement.declaration as Node | null)\n" +
  "      : statement;\n" +
  '    const id = declaration?.type === "ClassDeclaration" ? (declaration.id as Node | null) : null;\n' +
  "    if (id) edits.push([statement.end, `;$$karstClass(${id.name as string});`]);\n" +
  "  }\n" +
  "  const visit = (node: Node): void => {\n" +
  '    if (node.type === "ThrowStatement") {\n' +
  "      // Parenthesized, so `throw a, b` marks and throws `b`.\n" +
  "      const value = node.argument as Node;\n" +
  '      edits.push([value.start, "$$karstThrow(("], [value.end, "))"]);\n' +
  "    }\n" +
  "    children(node).forEach(visit);\n" +
  "  };\n" +
  "  visit(program);\n" +
  "  return edits.sort((left, right) => right[0] - left[0]);\n" +
  "}\n\n" +
  "export function authoredThrows(): Plugin {\n" +
  "  return {\n" +
  '    name: "export-authored-throws",\n' +
  "    // After Solid's directive compiler, on plain JavaScript that `this.parse` reads.\n" +
  '    enforce: "post",\n' +
  "    transform(code, id) {\n" +
  '      if (this.environment.config.consumer !== "server" || id.includes("/node_modules/")) return undefined;\n' +
  "      const root = this.environment.config.root;\n" +
  '      if (id.startsWith(root ? `${root}/karst/` : "karst/")) return undefined;\n' +
  "      if (!/\\.(?:[cm]?[jt]sx?|tsrx)(?:\\?|$)/.test(id) || !/\\bthrow\\b|\\bclass\\s+[\\w$]/.test(code)) return undefined;\n" +
  "      const edits = authoredThrowEdits(this.parse(code) as unknown as Node);\n" +
  "      if (edits.length === 0) return undefined;\n" +
  "      let marked = code;\n" +
  "      for (const [at, text] of edits) marked = marked.slice(0, at) + text + marked.slice(at);\n" +
  "      const runtime = 'import { markAuthoredThrow as $$karstThrow, registerAuthoredClass as $$karstClass } from \"karst/db/postgres\";\\n';\n" +
  "      return { code: `${marked}\\n${runtime}`, map: null };\n" +
  "    },\n" +
  "  };\n" +
  "}\n";

/**
 * Dev pre-bundles `karst`, so a page that imports `karst/catalog` loads a few bundled chunks rather
 * than each of the catalog's modules (about 450 requests). The bundle keeps the packages Vite leaves
 * out of pre-bundling, Kobalte and the other Solid-source packages, as bare imports in
 * `node_modules/.vite/deps`, and pnpm installs them beside `karst`, not at the project root. An
 * import from a pre-bundled chunk that does not resolve from there resolves from `karst`'s own
 * location, which is where an unbundled `karst` module resolves it.
 */
const NATIVE_KARST_DEPENDENCIES_TS =
  "// The Vite resolver that lets dev pre-bundle `karst` (`karstDependencies()` in vite.config.ts). A\n" +
  "// pre-bundled chunk in node_modules/.vite/deps imports the packages Vite leaves out of the bundle,\n" +
  "// such as Kobalte, by bare name, and pnpm installs them beside `karst`, not at the project root.\n" +
  "// An import from a pre-bundled chunk that does not resolve from the project resolves from `karst`.\n" +
  "// Generated by `karst eject --native`.\n" +
  'import { createRequire } from "node:module";\n' +
  'import type { Plugin } from "vite";\n\n' +
  "export function karstDependencies(): Plugin {\n" +
  "  let karst: string | null | undefined;\n" +
  "  return {\n" +
  '    name: "export-karst-dependencies",\n' +
  '    enforce: "pre",\n' +
  "    async resolveId(source, importer, options) {\n" +
  '      if (importer === undefined || !importer.includes("/node_modules/.vite/")) return null;\n' +
  '      if (/^[./\\0]/.test(source) || source.includes(":")) return null;\n' +
  "      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });\n" +
  "      if (resolved !== null) return resolved;\n" +
  "      if (karst === undefined) {\n" +
  "        try {\n" +
  '          karst = createRequire(import.meta.url).resolve("karst/catalog");\n' +
  "        } catch {\n" +
  "          karst = null;\n" +
  "        }\n" +
  "      }\n" +
  "      return karst === null ? null : this.resolve(source, karst, { ...options, skipSelf: true });\n" +
  "    },\n" +
  "  };\n" +
  "}\n";

/**
 * Karst serves `import { Plus } from "@lucide/solid"` as a module of the named icons. In an export,
 * Vite resolves the barrel through the `solid` condition to the package's source barrel, which
 * re-exports every icon; the Solid plugin keeps the package out of the dependency pre-bundle, so the
 * dev server compiles and the browser requests each icon (about 2,400 per page). The transform
 * imports each named icon from its own module, read from the package's ES module barrel, which names
 * every icon and alias beside its module. An import naming anything else stays on the barrel.
 */
const NATIVE_LUCIDE_IMPORTS_TS =
  "// The Vite transform that imports each named Lucide icon from its own module (`lucideImports()` in\n" +
  '// vite.config.ts): `import { Plus } from "@lucide/solid"` becomes\n' +
  '// `import Plus from "@lucide/solid/icons/plus"`, so only the named icons load, as in Karst. The\n' +
  "// package's barrel re-exports every icon, which Vite dev serves as about 2,400 modules. An import\n" +
  "// that also names something other than an icon (`Icon`, `LucideProvider`) stays on the barrel.\n" +
  "// Generated by `karst eject --native`.\n" +
  'import { existsSync, readFileSync } from "node:fs";\n' +
  'import { createRequire } from "node:module";\n' +
  'import { dirname, join } from "node:path";\n' +
  'import type { Plugin } from "vite";\n\n' +
  "const BARREL_IMPORT = /import\\s*\\{([^}]*)\\}\\s*from\\s*([\"'])@lucide\\/solid(?:\\/icons)?\\2;?/g;\n" +
  "const ICON_EXPORT = /export\\s*\\{([^}]*)\\}\\s*from\\s*[\"']\\.\\/icons\\/([^\"'/]+)\\.mjs[\"']/g;\n\n" +
  "/** Each icon name and alias the installed package exports, mapped to its icon module's name. */\n" +
  "function iconModules(): ReadonlyMap<string, string> {\n" +
  "  const icons = new Map<string, string>();\n" +
  "  let directory: string;\n" +
  "  try {\n" +
  '    directory = dirname(createRequire(import.meta.url).resolve("@lucide/solid"));\n' +
  "  } catch {\n" +
  "    return icons;\n" +
  "  }\n" +
  "  for (;;) {\n" +
  '    const manifest = join(directory, "package.json");\n' +
  '    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === "@lucide/solid") break;\n' +
  "    if (dirname(directory) === directory) return icons;\n" +
  "    directory = dirname(directory);\n" +
  "  }\n" +
  '  const entry = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).exports?.["."]?.import;\n' +
  '  if (typeof entry !== "string" || !existsSync(join(directory, entry))) return icons;\n' +
  '  for (const [, names, icon] of readFileSync(join(directory, entry), "utf8").matchAll(ICON_EXPORT)) {\n' +
  '    for (const name of names!.split(",")) {\n' +
  "      const alias = /^\\s*default\\s+as\\s+(\\w+)\\s*$/.exec(name)?.[1];\n" +
  "      if (alias !== undefined) icons.set(alias, icon!);\n" +
  "    }\n" +
  "  }\n" +
  "  return icons;\n" +
  "}\n\n" +
  "export function lucideImports(): Plugin {\n" +
  "  let icons: ReadonlyMap<string, string> | undefined;\n" +
  "  return {\n" +
  '    name: "export-lucide-imports",\n' +
  "    // Before the Solid plugin, on the authored source.\n" +
  '    enforce: "pre",\n' +
  "    transform(code, id) {\n" +
  '      if (id.includes("/node_modules/") || !/\\.[cm]?[jt]sx?(?:\\?|$)/.test(id)) return undefined;\n' +
  '      if (!code.includes("@lucide/solid")) return undefined;\n' +
  "      icons ??= iconModules();\n" +
  "      let changed = false;\n" +
  "      const rewritten = code.replace(BARREL_IMPORT, (statement, list: string) => {\n" +
  "        const imports: string[] = [];\n" +
  "        const types: string[] = [];\n" +
  '        for (const specifier of list.split(",").map((row) => row.trim()).filter((row) => row !== "")) {\n' +
  "          if (/^type\\s/.test(specifier)) {\n" +
  '            types.push(specifier.replace(/^type\\s+/, ""));\n' +
  "            continue;\n" +
  "          }\n" +
  "          const [name, local = name] = specifier.split(/\\s+as\\s+/);\n" +
  "          const icon = icons!.get(name!);\n" +
  "          if (icon === undefined) return statement;\n" +
  '          imports.push(`import ${local} from "@lucide/solid/icons/${icon}";`);\n' +
  "        }\n" +
  "        if (imports.length === 0) return statement;\n" +
  '        if (types.length > 0) imports.push(`import type { ${types.join(", ")} } from "@lucide/solid";`);\n' +
  "        changed = true;\n" +
  "        // One line, then the statement's own line breaks, so the lines after it keep their numbers.\n" +
  '        return imports.join(" ") + "\\n".repeat(statement.split("\\n").length - 1);\n' +
  "      });\n" +
  "      return changed ? { code: rewritten, map: null } : undefined;\n" +
  "    },\n" +
  "  };\n" +
  "}\n";

/**
 * The whole-module server manifest the middleware dispatches. It never
 * imports `virtual:file-routes`, which would evaluate every page module on the server.
 */
function nativeHttpRoutesModule(
  directory: string,
  modules: readonly AcceptedHttpRouteModuleV1[],
): string {
  const imports = modules
    .map((module, index) => {
      const specifier = posix.relative(posix.dirname(NATIVE_HTTP_ROUTES_PATH), module.file);
      return `import * as route${index} from ${JSON.stringify(specifier)};\n`;
    })
    .join("");
  const rows = modules
    .map((module, index) => {
      // `createAPIHandler` answers HEAD with the GET handler when the module exports no HEAD.
      const fields = [
        `path: ${JSON.stringify(module.routePath)}`,
        `page: ${module.page}`,
        ...(module.page ? ["$component: true"] : []),
        ...module.methods.map(
          (method) =>
            `$${method}: handler(route${index}, ${JSON.stringify(module.file)}, ${JSON.stringify(module.routePath)}, "${method}")`,
        ),
      ];
      return `  { ${fields.join(", ")} },\n`;
    })
    .join("");
  return (
    "/**\n" +
    ` * The route modules under \`${directory}\` that export HTTP methods, imported whole: a module's\n` +
    " * handlers and its page share one instance, as in Karst. Generated by `karst eject --native`;\n" +
    " * add a row here when you add a route module with HTTP method exports.\n" +
    " */\n" +
    'import type { APIHandler, FileRouteHandlers } from "filesystem-routing/api";\n' +
    imports +
    "\n" +
    "/** A handler ref with the request-scope owner: its file, route path and export. */\n" +
    "export type Handler = { readonly file: string; readonly path: string; readonly export: string; require(): Record<string, APIHandler> };\n" +
    "const handler = (module: object, file: string, path: string, name: string): Handler =>\n" +
    "  ({ file, path, export: name, require: () => module as Record<string, APIHandler> });\n\n" +
    "const routes: FileRouteHandlers[] = [\n" +
    rows +
    "];\nexport default routes;\n"
  );
}

/**
 * The collection manifest: one import per module that declares a collection, in path order. A
 * declaration may have no export and no binding, so importing the module is the only way to reach
 * it, and the import names the module's exact file.
 */
function nativeCollectionsModule(modules: readonly string[]): string {
  const imports = modules.map((path) => {
    const relative = posix.relative(posix.dirname(NATIVE_COLLECTIONS_PATH), path);
    return `import ${JSON.stringify(relative.startsWith(".") ? relative : `./${relative}`)};\n`;
  });
  return (
    "// The modules that declare a collection(). `db:schema` evaluates them to read the schema.\n" +
    "// Generated by `karst eject --native`; add a line here when a new module declares a collection,\n" +
    "// otherwise its tables are not in db/schema.ts.\n" +
    imports.join("") +
    "\nexport {};\n"
  );
}

/**
 * `node` runs this file directly, so it holds only TypeScript that Node can strip. It evaluates the
 * manifest in the SSR environment of a dev server that does not listen: the app's Vite configuration
 * applies, and Solid's `noExternal` keeps `karst/catalog` and its Lucide imports on their server
 * build, as in the app. It exits explicitly because a declaring module can hold a handle open.
 */
const NATIVE_DB_SCHEMA_TS =
  "// `db:schema`: regenerates db/schema.ts and karst-env.d.ts from the collection() calls that run\n" +
  "// when karst/collections.ts loads. A declaration Karst would refuse exits non-zero and writes\n" +
  "// nothing. A collection that no longer runs is reported, since the next migration drops its table.\n" +
  "// It loads no database. Generated by `karst eject --native`.\n" +
  'import { readFile, writeFile } from "node:fs/promises";\n' +
  'import { join } from "node:path";\n' +
  'import { fileURLToPath } from "node:url";\n' +
  'import { collectCollectionDeclarations, emitStandaloneSchemaFiles } from "karst/db/schema-emit";\n' +
  'import { createServer, isRunnableDevEnvironment } from "vite";\n\n' +
  'const root = fileURLToPath(new URL("..", import.meta.url));\n\n' +
  "try {\n" +
  "  const declarations = await collectCollectionDeclarations(async () => {\n" +
  "    const server = await createServer({\n" +
  "      root,\n" +
  '      configFile: join(root, "vite.config.ts"),\n' +
  '      appType: "custom",\n' +
  "      server: { middlewareMode: true, hmr: false, watch: null, ws: false },\n" +
  "    });\n" +
  "    try {\n" +
  "      const ssr = server.environments.ssr;\n" +
  '      if (!isRunnableDevEnvironment(ssr)) throw new Error("db:schema requires a runnable SSR environment");\n' +
  `      await ssr.runner.import("/${NATIVE_COLLECTIONS_PATH}");\n` +
  "    } finally {\n" +
  "      await server.close();\n" +
  "    }\n" +
  "  });\n" +
  "  const files = emitStandaloneSchemaFiles(declarations);\n" +
  "  const declared = new Set(declarations.map(({ name }) => name));\n" +
  `  const previous = await readFile(join(root, ${JSON.stringify(NATIVE_SCHEMA_MODULE_PATH)}), "utf8").catch(() => "");\n` +
  '  for (const [, name] of previous.matchAll(/^export \\{ __karstTable\\d+ as ("[^\\n]*") \\};$/gmu)) {\n' +
  "    if (!declared.has(JSON.parse(name!) as string))\n" +
  `      console.error(\`db:schema: collection \${name} no longer runs from ${NATIVE_COLLECTIONS_PATH}; the next migration drops its table\`);\n` +
  "  }\n" +
  "  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);\n" +
  "} catch (error) {\n" +
  "  const { code, message, stack } = error as Error & { code?: unknown };\n" +
  '  console.error(typeof code === "string" && !message.startsWith(code) ? `${code}: ${stack ?? message}` : (stack ?? message));\n' +
  "  process.exitCode = 1;\n" +
  "}\n" +
  "process.exit();\n";

/**
 * `cloudflare`: the tree holds the Cloudflare Worker's entry, which imports the Solid plugin's
 * virtual handler, which a Node install has no types for; the Cloudflare build checks it by
 * building. The database module types against the binding entries.
 */
function nativeTsconfig(routing: RoutingConfigurationV1 | undefined, cloudflare: boolean): string {
  const config = JSON.parse(STARTER_TSCONFIG_JSON) as {
    compilerOptions: Record<string, unknown>;
    exclude?: string[];
  };
  // TypeScript and Vite resolve the same project-owned schema.
  config.compilerOptions.paths = { "karst/db/schema": [`./${NATIVE_SCHEMA_MODULE_PATH}`] };
  // `import "server-only"`, which the Solid plugin resolves itself (upstream's templates reference
  // these types from `src/vite-env.d.ts`; the export keeps `src/` the accepted files), and the
  // authored router's `virtual:file-routes` import, as the plugin delivers it.
  config.compilerOptions.types = [
    ...(config.compilerOptions.types as string[]),
    "@solidjs/vite-plugin/boundary-modules",
    ...(routing === undefined ? [] : ["filesystem-routing/types"]),
  ];
  if (cloudflare) config.exclude = ["node_modules", "dist", NATIVE_WORKER_PATH];
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * A Postgres export's driver; a version the project already declares stays. A SQLite export needs
 * none: `karst/db/sqlite` and drizzle-kit use Node's built-in `node:sqlite`.
 */
const NATIVE_POSTGRES_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  pg: "8.22.0",
});
/**
 * The export's server tooling, in this order; a SQLite export omits `@types/pg`. The export's own
 * TypeScript joins it; a created project declares none.
 */
const NATIVE_SERVER_DEV_DEPENDENCIES = (
  database: NativeExportDatabaseV1,
): Readonly<Record<string, string>> => ({
  "drizzle-kit": "1.0.0-rc.5",
  ...(database === "postgres" ? { "@types/pg": "8.20.0" } : {}),
  typescript: EXPORTED_TYPESCRIPT_VERSION,
});
const DEPENDENCY_GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/**
 * The accepted `package.json` as the standalone app's: its name, the export's scripts (npm keeps
 * its `postinstall` patch applier), `karst` on the runtime archive, and the export's server
 * packages and TypeScript declared at exact versions. npm also gets the TypeScript's `valibot`
 * override. The Karst `createdWith` record is dropped. The caller records the new packages in
 * the accepted lockfile.
 */
function nativePackageManifest(
  name: string,
  accepted: Readonly<Record<string, unknown>>,
  /** Absent: the accepted `karst` specifier stays. */
  karst: string | undefined,
  routes: boolean,
  manager: EjectPackageManagerV1,
  database: NativeExportDatabaseV1,
): string {
  const {
    name: _name,
    karst: _created,
    scripts,
    dependencies,
    devDependencies,
    overrides,
    ...rest
  } = accepted;
  const group = (value: unknown): Record<string, unknown> => (record(value) ? { ...value } : {});
  const declared = (packageName: string) =>
    DEPENDENCY_GROUPS.some(
      (key) => record(accepted[key]) && Object.hasOwn(accepted[key] as object, packageName),
    );
  const add = (target: Record<string, unknown>, packages: Readonly<Record<string, string>>) => {
    for (const [packageName, version] of Object.entries(packages)) {
      if (!declared(packageName)) target[packageName] = version;
    }
    return target;
  };
  const postinstall =
    record(scripts) && typeof scripts.postinstall === "string"
      ? { postinstall: scripts.postinstall }
      : {};
  const runtime = group(dependencies);
  const development = group(devDependencies);
  // `add` skips a package any group already declares, and a folder-sourced project declares
  // `filesystem-routing` as a dev dependency. The export's HTTP middleware imports
  // `filesystem-routing/api` at run time, so under file pages that declaration moves to
  // `dependencies`, at the project's version.
  if (routes && Object.hasOwn(development, "filesystem-routing")) {
    runtime["filesystem-routing"] ??= development["filesystem-routing"];
    delete development["filesystem-routing"];
  }
  const manifest = {
    name: nativePackageName(name),
    ...rest,
    // `preview` runs the built Node server, which serves the client build and the middleware.
    scripts: {
      dev: "vite",
      build: "vite build",
      preview: "node dist/server/node.js",
      ...(database === "sqlite"
        ? {
            "build:cloudflare": "vite build --mode cloudflare",
            "dev:cloudflare": "vite dev --mode cloudflare",
            "deploy:cloudflare": "wrangler deploy",
          }
        : {}),
      "db:schema": `node ${NATIVE_DB_SCHEMA_PATH}`,
      "db:generate": `node ${NATIVE_DB_SCHEMA_PATH} && drizzle-kit generate`,
      "db:migrate": "drizzle-kit migrate",
      ...postinstall,
    },
    dependencies: add(
      { ...runtime, ...(karst === undefined ? {} : { karst }) },
      {
        ...(database === "postgres" ? NATIVE_POSTGRES_DEPENDENCIES : {}),
        ...(routes ? { "filesystem-routing": FILESYSTEM_ROUTING_VERSION } : {}),
      },
    ),
    devDependencies: add(development, NATIVE_SERVER_DEV_DEPENDENCIES(database)),
    // A project override of the same package stays (the last spread). The project's rules keep
    // their order ahead of the added one (the first spread): they begin with the release's closure
    // pins, which an eject of the reopened export checks (`projectDependencyFiles`).
    ...(manager === "npm"
      ? {
          overrides: {
            ...group(overrides),
            ...EXPORTED_TYPESCRIPT_NPM_OVERRIDES,
            ...group(overrides),
          },
        }
      : overrides === undefined
        ? {}
        : { overrides }),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Native scaffolding: the starter's Vite and TypeScript configuration, the accepted dependency
 * files with `package.json` rewritten for the standalone app (`nativePackageManifest`), the
 * release's policy files for the lockfile's manager, the runtime archive a `karst: "runtime"`
 * export depends on, a `.gitignore` (`nativeGitignore`) and a short note. The note is `README.md`
 * unless the projection already has one. No `karst` CLI script is written, and the Karst configuration only as `karstConfig`, the
 * project's own bytes.
 */
/** The exported `karst` specifier, or undefined to keep the accepted one. */
function nativeKarstSpecifier(options: NativeEjectOptionsV1): string | undefined {
  if (options.karst === "runtime") return RUNTIME_ARCHIVE_SPECIFIER;
  return options.karst === "url" ? options.runtimeUrl : undefined;
}

async function nativeScaffolding(
  karstEntries: readonly string[],
  name: string,
  options: NativeEjectOptionsV1,
  release: ReleaseEjectPolicyV1,
  dependencies: DependencyProjection,
  dependencyFiles: readonly ProjectDependencyFileV1[],
  projected: readonly string[],
  projection: ShapeProjection,
  /** The accepted modules that declare a collection, in path order. */
  collectionModules: readonly string[],
  recordRoutes: AcceptedPageRoutes,
  app: string | undefined,
  delivery: Readonly<{
    ssr: boolean;
    routing: RoutingConfigurationV1 | undefined;
    http: readonly AcceptedHttpRouteModuleV1[];
    commit: "autocommit" | undefined;
    database: NativeExportDatabaseV1;
    /** The Router with a preload the server-function setup collects single-flight data with. */
    router: AcceptedExportedRouterV1 | undefined;
  }>,
  karstConfig: Uint8Array | undefined,
  sansFont: ReadonlyMap<string, Uint8Array>,
): Promise<ReadonlyMap<string, EjectFileBodyV5>> {
  if (!sansFont.has(posix.basename(NATIVE_SANS_FONT_STYLESHEET))) {
    throw new TypeError(`the release's font has no ${posix.basename(NATIVE_SANS_FONT_STYLESHEET)}`);
  }
  const filePages = delivery.routing?.pages === "files" ? delivery.routing : undefined;
  const http = delivery.routing !== undefined && delivery.http.length > 0;
  const sqlite = delivery.database === "sqlite";
  // A tree Karst reopens keeps required columns nullable, as Karst's own tables are; a standard
  // export declares them NOT NULL [HUMAN 2026-11-23].
  const required: RequiredColumns = options.karstConfig === true ? "nullable" : "not-null";
  const files = new Map<string, EjectFileBodyV5>([
    [
      "package.json",
      nativePackageManifest(
        name,
        dependencies.manifest,
        nativeKarstSpecifier(options),
        filePages !== undefined || http,
        dependencies.manager,
        delivery.database,
      ),
    ],
    // The caller records the rewritten package.json into the accepted lockfile.
    ...dependencyFiles
      .filter((file) => file.path !== "package.json")
      .map((file) => [file.path, Uint8Array.from(file.bytes)] as const),
    ...(options.karst === "runtime"
      ? [[RUNTIME_ARCHIVE_PATH, await release.runtimeArchive()] as const]
      : []),
    ...(karstConfig === undefined ? [] : [[KARST_CONFIG_PATH, karstConfig] as const]),
    ["tsconfig.json", nativeTsconfig(filePages, sqlite)],
    [
      "vite.config.ts",
      nativeViteConfig({
        appRoot: app !== undefined,
        ssr: delivery.ssr,
        filePages,
        http,
        karstEntries,
        cloudflareInstall: sqlite ? cloudflarePluginInstall(dependencies.manager) : undefined,
      }),
    ],
    [
      NATIVE_SERVER_CONFIG_PATH,
      forDatabase(nativeServerConfigModule(delivery.router), delivery.database),
    ],
    [NATIVE_COMMIT_MODES_PATH, forDatabase(nativeCommitModesModule(sqlite), delivery.database)],
    [NATIVE_LUCIDE_IMPORTS_PATH, NATIVE_LUCIDE_IMPORTS_TS],
    [NATIVE_READ_GRANTS_PATH, NATIVE_READ_GRANTS_TS],
    [NATIVE_AUTHORED_THROWS_PATH, forDatabase(NATIVE_AUTHORED_THROWS_TS, delivery.database)],
    [NATIVE_KARST_DEPENDENCIES_PATH, NATIVE_KARST_DEPENDENCIES_TS],
    ...(!http
      ? []
      : [
          [NATIVE_MIDDLEWARE_PATH, forDatabase(NATIVE_MIDDLEWARE_TS, delivery.database)] as const,
          [
            NATIVE_HTTP_ROUTES_PATH,
            nativeHttpRoutesModule(delivery.routing!.directory, delivery.http),
          ] as const,
        ]),
    ...(app === undefined || !hasRecordRoutes(recordRoutes)
      ? []
      : [[NATIVE_RECORD_ROUTES_PATH, nativeRecordRoutesModule(recordRoutes)] as const]),
    ...(app === undefined
      ? []
      : [[NATIVE_APP_ROOT_PATH, nativeAppRootModule(app, hasRecordRoutes(recordRoutes))] as const]),
    ...[...sansFont].map(
      ([file, bytes]) => [`${NATIVE_SANS_FONT_DIRECTORY}/${file}`, Uint8Array.from(bytes)] as const,
    ),
    ...Object.entries(
      (sqlite ? standaloneSqliteSchemaFiles : standaloneSchemaFiles)(projection, required),
    ),
    [NATIVE_COLLECTIONS_PATH, nativeCollectionsModule(collectionModules)],
    [
      NATIVE_DB_SCHEMA_PATH,
      // The emitter's arguments past its defaults (`postgres`, `not-null`).
      NATIVE_DB_SCHEMA_TS.replace(
        "emitStandaloneSchemaFiles(declarations)",
        `emitStandaloneSchemaFiles(${[
          "declarations",
          ...(required === "nullable" || sqlite ? [JSON.stringify(delivery.database)] : []),
          ...(required === "nullable" ? [JSON.stringify(required)] : []),
        ].join(", ")})`,
      ),
    ],
    [
      NATIVE_DATABASE_PATH,
      nativeDatabaseModule(
        delivery.database,
        collectionSchemaBindingExportName(projection.entities.map((row) => row.entity)),
        delivery.commit,
      ),
    ],
    ["drizzle.config.ts", nativeDrizzleConfig(delivery.database)],
    ...(!sqlite
      ? []
      : ([
          ["wrangler.jsonc", nativeWranglerConfig(name)],
          [NATIVE_WORKER_PATH, NATIVE_WORKER_TS],
          [
            NATIVE_CLOUDFLARE_DATABASE_PATH,
            nativeCloudflareDatabaseModule(
              collectionSchemaBindingExportName(projection.entities.map((row) => row.entity)),
              delivery.commit,
            ),
          ],
          [NATIVE_MIGRATIONS_PATH, NATIVE_MIGRATIONS_TS],
        ] as const)),
  ]);
  for (const [path, content] of await (
    sqlite ? generateStandaloneSqliteCollectionMigration : generateStandaloneCollectionMigration
  )(projection, required))
    files.set(path, content);
  for (const [path, content] of dependencies.policy) files.set(path, content);
  // npm installs a URL dependency only when allowed (`allow-remote`).
  if (options.karst === "url" && dependencies.manager === "npm")
    files.set(".npmrc", `${dependencies.policy.get(".npmrc") ?? ""}allow-remote=root\n`);
  // The projection holds only `src/` and `public/`, so this never collides.
  files.set(GITIGNORE_PATH, nativeGitignore(sqlite));
  const hasReadme = projected.some((path) => path.toLowerCase() === README_PATH.toLowerCase());
  files.set(
    hasReadme ? EXPORT_NOTE_PATH : README_PATH,
    nativeExportNote(
      name,
      dependencies.manager,
      nativeKarstSpecifier(options) ?? acceptedKarstSpecifier(dependencies.manifest),
      karstConfig !== undefined,
      app !== undefined,
      delivery.database,
    ) +
      (delivery.routing === undefined || (filePages === undefined && !http)
        ? ""
        : nativeFileRoutesNote(
            delivery.routing,
            filePages !== undefined,
            http,
            dependencies.manager,
          )) +
      (sqlite ? nativeCloudflareNote(dependencies.manager) : ""),
  );
  return files;
}

/** `.pi` is Pi's project folder; nothing under it may leave the project through an export. */
function underPiFolder(path: string): boolean {
  return path.split("/")[0]!.toLowerCase() === ".pi";
}

async function authoredRow(path: string, kind: ProjectSourceKind, bytes: Uint8Array) {
  return Object.freeze({
    path,
    kind,
    digest: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    byteLength: bytes.byteLength,
  });
}

async function assetRow(path: string, bytes: Uint8Array) {
  return Object.freeze({
    path,
    digest: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    byteLength: bytes.byteLength,
  });
}

/**
 * Each module's execution selection, from the accepted revision's retained NF (its directive
 * prologue) under the revision's own proved configuration.
 */
function portableExecutionModulesV1(
  loaded: AcceptedProjectHistoryReadOnlyLoadedRevision,
): PortableEjectManifestV2["executionContract"]["modules"] {
  const moduleAt = acceptedModuleNfV1(loaded.material.normalized);
  const modules = loaded.material.source.files
    .filter((file) => file.kind === "module")
    .map((file) => {
      const nf = moduleAt(file.path);
      if (nf === undefined) throw new TypeError(`accepted normal form omits ${file.path}`);
      const { directives, diagnostics } = executionDirectivesOfModuleV1(nf, file.path);
      if (diagnostics.length > 0)
        throw new TypeError("retained checkpoint execution directives refused");
      const selected = resolveModuleExecutionSelection({
        sourceOwner: "project",
        defaults: loaded.accepted.admissionConfiguration,
        directives,
      });
      if (!selected.ok) throw new TypeError("retained checkpoint execution selection refused");
      return Object.freeze({ modulePath: file.path, ...selected.selection });
    })
    .sort((left, right) => comparePath(left.modulePath, right.modulePath));
  return Object.freeze(modules);
}

/** Whether accepted material carries a `package.json`, whose eject needs the release's policy. */
export function acceptedDependencyManifestV1(source: CompleteCanonicalProjectSourceV1): boolean {
  return (source.dependencies ?? []).some((file) => file.path === "package.json");
}

/**
 * Project verified final accepted material into a portable authored tree. The accepted dependency
 * files go with it, and the package-manager policy files are regenerated from `release`;
 * `release` is required when the revision has a `package.json`.
 */
export async function ejectAcceptedProjectV2(input: {
  readonly loaded: AcceptedProjectHistoryReadOnlyLoadedRevision;
  readonly name: string;
  readonly stylesheet: RetainedAcceptedStylesheetV2 | null;
  readonly release?: ReleaseEjectPolicyV1;
  readonly native?: NativeEjectOptionsV1;
  /** The project's `karst.config.json` bytes, given exactly when `native.karstConfig` asks. */
  readonly karstConfig?: Uint8Array;
  /**
   * The project store's records by digest (`AcceptedProjectHistory.readCatalogRecords`); read only
   * when a tree Karst reopens names records.
   */
  readonly readCatalogRecords?: (
    digests: readonly string[],
  ) => ReadonlyMap<string, CatalogRecordV1>;
}): Promise<EjectAcceptedProjectResultV2> {
  // Invariants, not refusals: the release metadata reader validates the install-script names.
  if ((input.native?.karstConfig === true) !== (input.karstConfig !== undefined)) {
    throw new TypeError("native eject configuration bytes do not match its options");
  }
  if (
    input.release !== undefined &&
    !input.release.allowBuilds.every((entry) => PACKAGE_NAME.test(entry))
  ) {
    throw new TypeError("eject install-script policy names an invalid package");
  }
  const dependencyFiles = [...(input.loaded.material.source.dependencies ?? [])];
  const hasManifest = dependencyFiles.some((file) => file.path === "package.json");
  if (hasManifest && input.release === undefined) {
    throw new TypeError("eject of accepted dependency files needs the running release's policy");
  }
  try {
    const name = input.name.trim();
    if (name.length === 0) return { ok: false, diagnostics: [ejectNotExportable("name")] };
    const source = [...input.loaded.material.source.files];
    const assets = [...input.loaded.material.assets.assets];
    const acceptedRecordBase64 = Buffer.from(
      encodeAcceptedProjectRevisionV3(input.loaded.accepted),
    ).toString("base64");
    const intent = input.loaded.material.deliveryIntent;
    const deliveryIntentBase64 =
      intent === undefined
        ? null
        : Buffer.from(encodeProjectDeliveryIntentBundleV4(intent)).toString("base64");
    if (input.native !== undefined && !hasManifest) {
      return {
        ok: false,
        diagnostics: [
          dependencyRefusal(
            "dependency-files",
            "native export starts from the accepted package.json; this revision has none",
          ),
        ],
      };
    }
    if (
      input.native !== undefined &&
      dependencyFiles.some(
        (file) => file.path.startsWith(".karst/vendor/") && file.path !== ".karst/vendor/lock.json",
      )
    ) {
      // The Vite scaffold has no map from a URL import to its vendored file.
      return {
        ok: false,
        diagnostics: [
          dependencyRefusal(
            "native-export-cannot-preserve-url-imports",
            "native export cannot map URL imports to their vendored files in .karst/vendor/; " +
              "replace them with registry packages or project modules, or eject the portable tree",
          ),
        ],
      };
    }
    let dependencies: DependencyProjection | undefined;
    if (hasManifest) {
      const projectedDependencies = projectDependencyFiles(
        dependencyFiles,
        input.release!,
        input.native,
      );
      if ("code" in projectedDependencies)
        return { ok: false, diagnostics: [projectedDependencies] };
      dependencies = projectedDependencies;
    }
    if (input.native?.karst === "accepted") {
      // The export keeps the dependency `karst create` writes: the release archive or its exact version.
      const karst = acceptedKarstSpecifier(dependencies!.manifest);
      if (
        karst !== RELEASE_ARCHIVE_SPECIFIER &&
        (karst === undefined || !FULL_RELEASE_VERSION.test(karst))
      ) {
        return {
          ok: false,
          diagnostics: [
            dependencyRefusal(
              "dependency-files",
              "a local native export keeps the " +
                `accepted package.json's karst dependency, which must be ${RELEASE_ARCHIVE_SPECIFIER} or an exact ` +
                `release version; this revision declares ${karst === undefined ? "none" : JSON.stringify(karst)}`,
            ),
          ],
        };
      }
    }

    const projected = [...source.map((file) => file.path), ...assets.map((asset) => asset.path)];
    for (const path of projected) {
      if (!isPortableLogicalPath(path) || (input.native !== undefined && underPiFolder(path))) {
        return { ok: false, diagnostics: [diag3857(path)] };
      }
    }
    // The native scaffold builds every module as an ES module, interpreted ones included; their
    // module execution directives stay in the source bytes and have no effect outside Karst. Commit
    // directives stay too, and the export's Vite transform reads them.
    const modules = portableExecutionModulesV1(input.loaded);
    const executionContract = Object.freeze({
      acceptedRecordBase64,
      deliveryIntentBase64,
      modules,
    });
    let database: NativeExportDatabaseV1 | undefined;
    if (input.native !== undefined) {
      const databases = nativeExportDatabasesV1(input.loaded);
      database = input.native.database ?? databases.default;
      const refused = database === "sqlite" ? databases.refused.sqlite : undefined;
      if (refused !== undefined) return { ok: false, diagnostics: [refused] };
    }
    const normalized = input.native === undefined ? undefined : input.loaded.material.normalized;
    const routing = input.loaded.accepted.admissionConfiguration.routing;
    const recordRoutes =
      normalized === undefined ? undefined : acceptedRecordRoutesV1(normalized, routing);
    const recordRouteApp =
      recordRoutes === undefined ? undefined : nativeAppRootTarget(projected, recordRoutes);
    if (recordRouteApp === null) {
      // Record links would silently render as plain text in the exported app.
      return {
        ok: false,
        diagnostics: [ejectNotExportable("native-export-cannot-preserve-record-routes")],
      };
    }
    const collections =
      normalized === undefined ? undefined : acceptedCollectionDeclarationsV1(normalized);
    const scaffolding =
      input.native === undefined
        ? undefined
        : await nativeScaffolding(
            importedKarstEntries(normalized!.nodes),
            name,
            input.native,
            input.release!,
            dependencies!,
            dependencyFiles,
            projected,
            standaloneSchemaProjection(collections!.map((row) => row.statement)),
            [...new Set(collections!.map((row) => row.path))].sort(comparePath),
            recordRoutes!,
            recordRouteApp,
            {
              ssr: input.loaded.accepted.admissionConfiguration.ssr,
              routing,
              http: routing === undefined ? [] : acceptedHttpRouteModulesV1(normalized!, routing),
              commit: input.loaded.accepted.admissionConfiguration.commit,
              database: database!,
              router: acceptedPreloadingRouterV1(normalized!, routing),
            },
            input.karstConfig,
            input.release!.sansFont(),
          );
    // Portable trees keep the accepted dependency files byte for byte and list the regenerated
    // policy beside them; the native tree derives both into its scaffolding.
    const portableDependencies = scaffolding === undefined ? dependencyFiles : [];
    const portablePolicy =
      scaffolding === undefined && dependencies !== undefined
        ? [...dependencies.policy]
            .map(([path, text]) => [path, new TextEncoder().encode(text)] as const)
            .sort(([left], [right]) => comparePath(left, right))
        : [];
    // A tree Karst reopens carries the records its source names; a runtime-archive export carries
    // none, and its markers are inert comments.
    const recordDigests =
      input.native === undefined || input.native.karstConfig === true
        ? [
            ...catalogRecordDigestsInTextsV1(
              source
                .filter((file) => isCanonicalProjectModulePath(file.path))
                .map((file) => new TextDecoder().decode(file.bytes)),
            ),
          ].sort()
        : [];
    let recordsFile: Uint8Array | undefined;
    if (recordDigests.length > 0) {
      const records = input.readCatalogRecords?.(recordDigests);
      if (records === undefined)
        return { ok: false, diagnostics: [ejectIntegrityFault("accepted-material")] };
      // Every digest a real marker names is stored; one the store lacks is marker-shaped text
      // that is not a marker (a string literal), and the file omits it.
      const stored = recordDigests.filter((digest) => records.has(digest));
      if (stored.length > 0)
        recordsFile = new TextEncoder().encode(
          joinCatalogRecordsFileV1(stored.map((digest) => records.get(digest)!)),
        );
    }
    const paths = [
      MANIFEST_PATH,
      ...projected,
      ...(recordsFile === undefined ? [] : [CATALOG_RECORDS_FILE_NAME_V1]),
      ...(input.stylesheet === null ? [] : [STYLESHEET_PATH]),
      ...(scaffolding?.keys() ?? []),
      ...portableDependencies.map((file) => file.path),
      ...portablePolicy.map(([path]) => path),
    ];
    const seen = new Map<string, string>();
    for (const path of paths) {
      if (!isPortableLogicalPath(path) || (scaffolding !== undefined && underPiFolder(path))) {
        return { ok: false, diagnostics: [diag3857(path)] };
      }
      const folded = path.toLowerCase();
      const prior = seen.get(folded);
      if (prior !== undefined) return { ok: false, diagnostics: [diag3858([prior, path])] };
      seen.set(folded, path);
    }
    const authored = Object.freeze(
      await Promise.all(source.map((file) => authoredRow(file.path, file.kind, file.bytes))),
    );
    const assetRows = Object.freeze(
      await Promise.all(assets.map((asset) => assetRow(asset.path, asset.bytes))),
    );
    const stylesheetDigest =
      input.stylesheet === null
        ? undefined
        : (hashCanonicalId("b3:", input.stylesheet.bytes) as `b3:${string}`);
    if (input.stylesheet !== null && stylesheetDigest !== input.stylesheet.contentId) {
      return { ok: false, diagnostics: [ejectIntegrityFault("stylesheet")] };
    }
    const stylesheet =
      input.stylesheet === null
        ? undefined
        : Object.freeze({
            path: STYLESHEET_PATH,
            contentId: stylesheetDigest!,
            digest: stylesheetDigest!,
            byteLength: input.stylesheet.bytes.byteLength,
          });
    const encoded = [...(scaffolding ?? [])]
      .map(
        ([path, body]) =>
          [path, typeof body === "string" ? new TextEncoder().encode(body) : body] as const,
      )
      .sort(([left], [right]) => comparePath(left, right));
    const dependencyRows =
      portableDependencies.length === 0
        ? undefined
        : Object.freeze(
            await Promise.all(
              [...portableDependencies]
                .sort((left, right) => comparePath(left.path, right.path))
                .map((file) => assetRow(file.path, file.bytes)),
            ),
          );
    const policyRows =
      portablePolicy.length === 0
        ? undefined
        : Object.freeze(
            await Promise.all(portablePolicy.map(([path, bytes]) => assetRow(path, bytes))),
          );
    const native =
      scaffolding === undefined
        ? undefined
        : Object.freeze({
            scaffolding: Object.freeze(
              await Promise.all(encoded.map(([path, bytes]) => assetRow(path, bytes))),
            ),
          });
    const recordsRow =
      recordsFile === undefined
        ? undefined
        : await assetRow(CATALOG_RECORDS_FILE_NAME_V1, recordsFile);
    const manifest: PortableEjectManifestV2 = Object.freeze({
      kind: "portable-eject",
      revision: 3,
      name,
      accepted: Object.freeze({
        acceptedRevisionId: input.loaded.accepted.acceptedRevisionId,
        acceptedRecordId: input.loaded.accepted.acceptedRecordId,
        head: input.loaded.accepted.head,
      }),
      sourceManifestId: input.loaded.accepted.sourceManifestId,
      projectAssetManifestId: input.loaded.accepted.projectAssetManifestId,
      executionContract,
      authored,
      assets: assetRows,
      ...(stylesheet === undefined ? {} : { stylesheet }),
      ...(dependencyRows === undefined ? {} : { dependencies: dependencyRows }),
      ...(policyRows === undefined ? {} : { policy: policyRows }),
      ...(recordsRow === undefined ? {} : { records: recordsRow }),
      ...(native === undefined ? {} : { native }),
    });
    const output = new Map<string, EjectFileBodyV5>();
    for (const file of source) output.set(file.path, Uint8Array.from(file.bytes));
    for (const asset of assets) output.set(asset.path, Uint8Array.from(asset.bytes));
    if (input.stylesheet !== null)
      output.set(STYLESHEET_PATH, Uint8Array.from(input.stylesheet.bytes));
    for (const [path, bytes] of encoded) output.set(path, bytes);
    for (const file of portableDependencies) output.set(file.path, Uint8Array.from(file.bytes));
    for (const [path, bytes] of portablePolicy) output.set(path, bytes);
    if (recordsFile !== undefined) output.set(CATALOG_RECORDS_FILE_NAME_V1, recordsFile);
    output.set(MANIFEST_PATH, canonicalJson(manifest));
    decodePortableEjectManifestV2(output.get(MANIFEST_PATH) as string);
    // A runtime-archive tree holds its archive as scaffolding; a kept `file:` karst's archive is the caller's.
    const karst =
      (scaffolding === undefined || input.native?.karst === "accepted") &&
      dependencies !== undefined
        ? acceptedKarstSpecifier(dependencies.manifest)
        : undefined;
    return {
      ok: true,
      manifest,
      files: output,
      releaseArchive:
        karst !== RELEASE_ARCHIVE_SPECIFIER
          ? null
          : Object.freeze({ integrity: dependencies!.karstArchiveIntegrity }),
    };
  } catch (error) {
    // Pins at two versions (KST_RELEASE_PIN_CONFLICT) are the running release's defect, not the revision's.
    if (error instanceof DependencyRefusal && error.diagnostic.code === "KST_RELEASE_PIN_CONFLICT")
      throw error;
    return { ok: false, diagnostics: [ejectIntegrityFault("accepted-material")] };
  }
}

export const PORTABLE_EJECT_MANIFEST_PATH = MANIFEST_PATH;
export const EJECT_RELEASE_ARCHIVE_PATH = RELEASE_ARCHIVE_PATH;
export const EJECT_RUNTIME_ARCHIVE_PATH = RUNTIME_ARCHIVE_PATH;
export const PORTABLE_EJECT_STYLESHEET_PATH = STYLESHEET_PATH;
