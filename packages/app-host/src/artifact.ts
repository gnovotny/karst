import { isDeepStrictEqual } from "node:util";
import { isProxy } from "node:util/types";
import type { DrizzleOperatorImport, TableImport } from "@karst/nf-effects";
import { renderEffect, type CapabilityImport, type Signature } from "@karst/nf-effects/model";
import { reifyServerFunctionTransport } from "@karst/nf-transform/server-operation-admission";
import {
  PROJECT_ASSET_LIMITS_V2,
  PROJECT_ASSET_MIME_ROSTER_V2,
  projectAssetContentTypeV2,
  type ProjectAssetContentTypeV2,
} from "@karst/nf-transform/project-asset-roster";
import { serverRoutePathOf, moduleStatements } from "@karst/nf-core";
import {
  compiledServerCallableParts,
  declarationLocalName,
  decode,
  retainedServerCallableParts,
  type EntityStatement,
  type NormNode,
} from "@karst/nf-core";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { workCount, workTimed } from "@karst/crypto/work";
import {
  decodeNativeSolidDataOperations,
  nativeDirectiveBindingName,
  type NativeFileRoutePagesV1,
  type NativeServerReferenceRecord,
} from "@karst/atlas";
import { entityProjectionView, type CollectionProjectionFacts } from "@karst/db/shape";
import {
  encodeTransportValue,
  validateCallableContract,
  type ServerCallableContract,
} from "@karst/server-operation";
import type { NfProjectEnvelope } from "@karst/nf-core";
import {
  projectionAdmissionFailure,
  type ProjectionAdmissionFailure,
} from "./residue-arguments.js";
import { serverModuleOutputPathOf } from "./server-module-artifact-digest.js";
import { retainVerifiedAssetBytes, verifiedAssetBytesOf } from "./artifact-image.js";
import { isHostAssetPathV1 } from "./asset-path.js";
import { projectShapeOnce } from "./project-shape-once.js";
import {
  artifactBytesUnchanged,
  isDeepFrozenData,
  witnessCurrentArtifactBytes,
} from "./frozen-artifact.js";

/**
 * Serve-time version artifacts. Durable, content-addressed files — never
 * shared memory. `v` (NF merkle root) is version identity. Optional
 * `assets` are admitted by {@link admitPreviewArtifact} before activation.
 */

/** How a single route's handler is executed. Live union is closed. */
export type RouteHandler =
  /** NF entry executed by the exact admitted partition and route id. */
  | {
      readonly kind: "nf";
      readonly partitionId: string;
      readonly entryId: string;
      readonly id: string;
    }
  /** Native ESM served through Solid's server-function runtime. */
  | {
      readonly kind: "module";
      readonly module: string;
      readonly export: string;
      /** Opaque Solid wire identity minted from the NF declaration identity. */
      readonly id: string;
    };

/** Retired on-disk handler tag. Decoded only as input to the KST_LEGACY_RESIDUE_ARTIFACT_REFUSED refusal. */
const LEGACY_RESIDUE_HANDLER_KIND = "residue";

/** One published route. `path` uses the FunctionRef.path vocabulary — no hand registry. */
export interface RouteEntry {
  readonly path: string;
  readonly handler: RouteHandler;
  /** The narrowing input signature. */
  readonly envelope: Signature;
  /**
   * Exact authored import locals that inject authority for this route. ABSENT
   * on pre-capability artifacts. Aliases are retained in `local`; `path` is
   * the canonical capability path consumed by every executor.
   */
  readonly capabilityImports?: readonly CapabilityImport[];
  /** Gate-resolved generated-schema table locals used by Drizzle analysis. */
  readonly tableImports?: readonly TableImport[];
  /** Import-resolved pure Drizzle operator locals. */
  readonly drizzleOperatorImports?: readonly DrizzleOperatorImport[];
  /**
   * Args schema for the [args] stage. ABSENT when the route's
   * declarative fraction names no typed args — serialization preserves
   * absence (a route without a schema round-trips without an `argsSchema`
   * key); absent still passes at checkArgs, by design. When
   * present, must be a usable {@link ArgsSchemaDescriptor} (admission
   * KST_ARGS_SCHEMA_INVALID at activation; defensive KST_ARGS_SCHEMA_INVALID in checkArgs).
   */
  readonly argsSchema?: ArgsSchemaDescriptor;
  /**
   * Authored parameter names in normal-form order. Required on executable
   * `kind: "module"` and `kind: "nf"` routes together with
   * {@link projectionVersion}; auth routes omit both.
   */
  readonly params?: readonly string[];
  /**
   * Selects host-side authored-argument projection. Native `kind: "module"`
   * and `kind: "nf"` routes must name the implemented version; absence
   * or an unknown version refuses before activation. Auth routes omit it.
   */
  readonly projectionVersion?: number;
  /**
   * Capture class dial. ABSENT ⇒ args-hash default.
   * `"full"` ⇒ the host records verbatim `args` + an ordered substrate-read
   * `tape` on the request record. Ops may also dial routes via the
   * `FULL_CAPTURE_ROUTES` env allowlist. Serialization preserves absence.
   */
  readonly capture?: "full";
}

/**
 * One static asset carried by a version artifact for the preview GET lane
 * Path is an exact-match key (not a URL-prefix); bytes are base64
 * and verified against `contentId` at admission.
 */
export interface AssetEntry {
  readonly path: string;
  readonly contentType:
    | "text/html"
    | "text/css"
    | "text/javascript"
    | "application/json"
    | "image/svg+xml"
    | ProjectAssetContentTypeV2;
  /** Decoded bytes are what is served, verbatim. */
  readonly bytesBase64: string;
  /** `hashCanonicalId("b3:", decoded bytes)`: the content id the producer already holds. */
  readonly contentId: `b3:${string}`;
  /** Browser-only debug sidecars; exact bytes live in the accepted delivery artifact closure. */
  readonly clientDebugArtifacts?: readonly Readonly<{
    readonly kind: "source-map" | "source";
    readonly url: string;
    readonly hash: `b3:${string}`;
  }>[];
}

/**
 * Server-operation artifact rows.
 *
 * The project service derives these from the accepted normal form and carries them on the
 * version artifact. The row envelope below is declared once here so producer
 * and consumer share one shape.
 *
 * The `contract` payload is the owner package's `ServerCallableContract`; the
 * parameter keeps this carrier from redeclaring that contract vocabulary.
 */
export interface ArtifactPins {
  readonly programId: string;
  readonly activationId: string;
}

/**
 * Authority-free browser projection descriptor for a callable. It
 * is NOT a `ServerFunctionRef` — minting stays host-only. It carries no handler
 * body, route, network handle, ctx, tenant, principal, scope, credential,
 * program/version selector, or minting authority.
 */
export interface OperationProjectionDescriptor {
  readonly kind: "server-function-ref";
  readonly callableId: string;
}

/**
 * One admitted server callable, carried by the version artifact. A row names no carrier or module
 * version: its version is `operationVersion`, so an edit the callable does not read leaves the row
 * unchanged, and the artifact binds it by containment.
 */
export interface ServerOperationArtifactRow<Contract = unknown> {
  readonly declarationId: string;
  readonly callableId: string;
  readonly operationVersion: string;
  /** Exact capability-module locals declared by the callable's owning file. */
  readonly capabilityImports: readonly CapabilityImport[];
  readonly contract: Contract;
  readonly projection: OperationProjectionDescriptor;
}

/**
 * What re-importing one emitted server module into a running Worker depends on, derived by
 * emission (`docs/specs/execution.md#in-place-server-module-re-import`).
 */
export interface ServerModuleReloadFactsV1 {
  /** Sorted unique output paths of the authored server modules it imports. */
  readonly imports: readonly string[];
  /** A kept authored top-level statement runs code at load beyond creating its own bindings. */
  readonly loadEffects: boolean;
  /**
   * A kept top-level binding holds a mutable value, or kept code writes a property of a function
   * or class the module declares at top level.
   */
  readonly topLevelState: boolean;
  /** Kept code, function bodies included, writes a property of an imported binding. */
  readonly foreignWrites: boolean;
}

/** A complete, publishable version of a tenant's served surface. */
export interface VersionArtifact {
  /** Immutable served-project image identity. */
  readonly v: string;
  /**
   * The exact module whose NF/residue carries this served image. Absent only on
   * legacy artifacts where `v` itself is the carrier module id.
   */
  readonly carrier?: Readonly<{
    readonly path: string;
    readonly moduleId: string;
  }>;
  readonly tenantId: string;
  /**
   * Identity of the emitter that produced `residue[].source` — committed into
   * the ReleaseImageId. Bumped beside the emitter, never here.
   */
  readonly emitterAbi: string;
  readonly routes: readonly RouteEntry[];
  /** Transpiled ES / function-wrapper sources (the interpreted vehicle's input). */
  readonly residue: readonly { readonly module: string; readonly source: string }[];
  /**
   * Native server ESM graph, keyed by nested `.js` path below
   * `serverModules/`. ABSENT identifies a retained pre-cut artifact; activation
   * refuses a non-empty `residue` payload. An object (including an empty one) is
   * an explicit module-lane projection.
   */
  readonly serverModules?: Readonly<Record<string, string>>;
  /**
   * Sorted unique bare package roots reached by {@link serverModules}. The
   * executor materializes exactly this link set; `node:` and publisher-minted
   * capability modules never appear here.
   */
  readonly serverPackages?: readonly string[];
  /**
   * The project's dependency identity {@link serverPackages} link under;
   * publication sets it whenever that roster is non-empty. The served layout and the server execution
   * manifest carry it, so the same package names over another installed tree are another image
   * and another Worker generation.
   */
  readonly serverPackageIdentity?: string;
  /**
   * Per authored module of {@link serverModules}, keyed by its output path, what re-importing it
   * into a running Worker depends on. Present with {@link serverModules}; generated `__karst/`
   * modules have no row.
   */
  readonly serverModuleFacts?: Readonly<Record<string, ServerModuleReloadFactsV1>>;
  /**
   * The environment names this image's server code reads with a literal key, sorted and unique:
   * the emitted authored modules of {@link serverModules} (`process.env` and the
   * `import.meta.env` carrier) and the kept statements of the {@link serverRecordId} record's
   * units. Unfiltered by `.env` grammar. Publication sets it with {@link serverModules}; Helm's
   * Secrets status reads it through the publication, and no executor reads it.
   */
  readonly environmentNames?: readonly string[];
  /**
   * Exact pg-proxy metadata table spelling to canonical entity identity for
   * the closed native module graph. Keys include the fixed schema qualifier
   * (for example `public.task`). Present with {@link serverModules}, including as
   * an empty object when the graph declares no entity.
   */
  readonly serverTableEntities?: Readonly<Record<string, string>>;
  /** Exact one-projection collection registry bound to server module execution. */
  readonly serverCollectionFacts?: CollectionProjectionFacts;
  /** The lowered IR, for the interp lane. Raw bytes, byte-preserved on round-trip. */
  readonly nfProto: Uint8Array;
  /**
   * Preview static assets. ABSENT when the version has no shell
   * serialization preserves absence (assets-free artifacts round-trip without
   * an `assets` key), exactly like route `requires` / `argsSchema`.
   */
  readonly assets?: readonly AssetEntry[];
  /**
   * Entity declarations for this version. ABSENT when the module
   * declares no entities — serialization preserves absence (entity-free
   * artifacts round-trip without an `entities` key), exactly like `assets` /
   * route `requires` / `argsSchema`. Full `fields` (write-validator truth),
   * not a names-only projection.
   */
  readonly entities?: readonly EntityStatement[];
  /**
   * Canonical operation/entity contributor project used only to re-derive
   * declaration identity and operation correspondence. An artifact with
   * interpreted server code carries the complete project. This field
   * grants no execution vehicle.
   */
  readonly canonicalProject?: NfProjectEnvelope;
  /**
   * Canonical operation rows. ABSENT means "the project service did not derive them"
   * (including retained pre-projection artifacts); an EMPTY array means
   * "derived, and the complete project declares none". Native registration is
   * carried only by the canonical data-operations entry below.
   */
  readonly serverOperations?: readonly ServerOperationArtifactRow[];
  /**
   * The one program/activation pin pair of every {@link serverOperations} row. Present exactly when
   * the artifact carries at least one row; rows do not repeat it, so an edit that changes only the
   * program id leaves every row's bytes unchanged.
   */
  readonly operationPins?: ArtifactPins;
  /** Canonical T4D payload stored only as native-solid/data-operations.bin. */
  readonly nativeSolidDataOperations?: Uint8Array;
  /** Complete UI plan, source roster and native SSR output; host activation binds it. */
  readonly uiArtifact?: Uint8Array;
  /**
   * The server NF record id (`NfRecordId`) of this image's interpreted server code.
   * The ReleaseImage commits it as the digest-only entry {@link SERVER_RECORD_ENTRY_KEY};
   * the record and units travel beside the image. ABSENT when the
   * image has no interpreted server code.
   */
  readonly serverRecordId?: string;
  /**
   * `admission.effectsAnalysis: false`: route authority is the open authority and operation
   * versions use reference reach, so the host's re-derivations run the open twin, never effects
   * analysis. ABSENT when analysis is on.
   */
  readonly effectsAnalysis?: false;
  /**
   * The file-page structure: route root, routing directory and the
   * outlet/page rows the generated `virtual:file-routes` manifest is derived from. ABSENT unless
   * the project selects `routing.pages: "files"`. Image-bound: it is part of `routes.json`, so it
   * persists with the accepted revision and decodes on restore without a route-directory scan.
   * Structure only; page executables are bound by the client image, HTTP entries separately.
   */
  readonly filePages?: NativeFileRoutePagesV1;
  /**
   * The HTTP method table of the project's route files. ABSENT when the
   * project configures no route directory or has no HTTP handler. Image-bound: it is part of
   * `routes.json`, so it persists with the accepted revision and decodes on restore.
   */
  readonly httpEntries?: HttpEntryTableV1;
}

const FILE_PAGES_KEYS = "directory,pages,revision,rootId,routes,structureVersion";
const FILE_PAGE_ROW_KEYS = "config,file,fullPath,parentId,path,role,routeId";

/**
 * Validate a decoded file-page structure and return a frozen copy: closed field sets; the root
 * outlet first (`virtual:file-routes` at `/`); unique route ids and files; every page and layout a
 * file under `directory` whose parent is an earlier outlet or layout (manifest pre-order); and each
 * full path its parent's full path joined with its own path. Throws a TypeError.
 */
export function admitFileRoutePagesV1(value: unknown, label: string): NativeFileRoutePagesV1 {
  const fail = (detail: string): never => {
    throw new TypeError(`${label} ${detail}`);
  };
  const text = (field: unknown, name: string): string =>
    typeof field === "string" && field.length > 0
      ? field
      : fail(`${name} must be a non-empty string`);
  const keys = (record: object): string =>
    Object.keys(record).sort(canonicalBytewiseCompare).join(",");
  const join = (parent: string, path: string): string =>
    `/${[parent, path]
      .flatMap((part) => part.split("/"))
      .filter(Boolean)
      .join("/")}`;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return fail("must be an object");
  const record = value as Record<string, unknown>;
  if (keys(record) !== FILE_PAGES_KEYS) fail("has an invalid field set");
  if (record.revision !== 1 || record.pages !== "files")
    fail("has an unknown revision or page mode");
  const rootId = text(record.rootId, "rootId");
  const directory = text(record.directory, "directory");
  const structureVersion = text(record.structureVersion, "structureVersion");
  if (!Array.isArray(record.routes) || record.routes.length === 0)
    return fail("routes must be a non-empty array");
  const seen = new Map<string, Readonly<{ role: string; fullPath: string }>>();
  const files = new Set<string>();
  const routes = (record.routes as unknown[]).map((entry, index) => {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      keys(entry) !== FILE_PAGE_ROW_KEYS
    ) {
      return fail("route has an invalid field set");
    }
    const row = entry as Record<string, unknown>;
    const routeId = text(row.routeId, "routeId");
    const at = (detail: string): never => fail(`route ${JSON.stringify(routeId)} ${detail}`);
    if (seen.has(routeId)) at("is repeated");
    const file = text(row.file, "file");
    const path = text(row.path, "path");
    const fullPath = text(row.fullPath, "fullPath");
    if (typeof row.config !== "boolean") at("has an invalid config flag");
    const role = row.role;
    if (index === 0) {
      if (
        role !== "outlet" ||
        row.parentId !== null ||
        file !== "virtual:file-routes" ||
        path !== "/" ||
        fullPath !== "/" ||
        row.config !== false
      )
        at("is not the root outlet");
    } else {
      if (role !== "page" && role !== "layout") at("has an invalid role");
      const parent = typeof row.parentId === "string" ? seen.get(row.parentId) : undefined;
      if (parent === undefined || parent.role === "page")
        at("names no earlier outlet or layout parent");
      if (!file.startsWith(`${directory}/`) || files.has(file))
        at("names a file outside the directory or repeats one");
      if (!path.startsWith("/") || fullPath !== join(parent!.fullPath, path))
        at("has an inconsistent path");
      files.add(file);
    }
    seen.set(routeId, Object.freeze({ role: role as string, fullPath }));
    return Object.freeze({
      routeId,
      parentId: row.parentId as string | null,
      role: role as "outlet" | "page" | "layout",
      file,
      path,
      fullPath,
      config: row.config as boolean,
    });
  });
  return Object.freeze({
    revision: 1 as const,
    rootId,
    directory,
    pages: "files" as const,
    structureVersion,
    routes: Object.freeze(routes),
  });
}

/** The HTTP methods a route file can export, in upstream order. */
export type HttpEntryMethodV1 = "HEAD" | "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "OPTIONS";
const HTTP_ENTRY_METHODS: ReadonlySet<string> = new Set([
  "HEAD",
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "OPTIONS",
]);

/**
 * The executable target of one HTTP entry. A body edit of the handler, or of any module its
 * closure reaches, changes `version`; the entry's structure stays the same.
 */
export interface HttpEntryBindingV1 {
  /**
   * The execution selection of the route file and the handler's declaring module. `esm`: the
   * route file's emitted module serves. `interpreter`: the relaxed route file declares the handler
   * and the image's server NF record serves it, as its entry of the same entry id.
   */
  readonly executor: "esm" | "interpreter";
  /**
   * `esm`: a key of {@link VersionArtifact.serverModules}, the route file's emitted module.
   * `interpreter`: the route file's project path, a unit of the server record.
   */
  readonly module: string;
  /** The route file's method export. */
  readonly export: string;
  /** Changes with the handler or any module the route file imports; a change witness, never a cache key. */
  readonly version: string;
  /** The handler closure's transitive effects: the host narrows its Karst capability calls to them. */
  readonly envelope: Signature;
  /** The authored capability imports the handler closure reaches. */
  readonly capabilityImports: readonly CapabilityImport[];
  /**
   * Present when each collection operation of the handler commits alone; absent, the handler runs
   * in one transaction. The handler's directive, else the project's `data.database.commit`.
   */
  readonly commit?: "autocommit";
}

export interface HttpEntryV1 {
  /** `hash(["http", projectScope, directory, relPath, method])`. */
  readonly entryId: string;
  readonly method: HttpEntryMethodV1;
  /** Served pattern: groups and trailing slash removed, upstream `:param` and `*rest` syntax. */
  readonly path: string;
  /** Project path of the route file. */
  readonly file: string;
  /** The route file's method export. */
  readonly export: HttpEntryMethodV1;
  /**
   * The route file is also a file page: a `GET` returning `undefined` falls through to that page,
   * which the project gateway serves as the document.
   */
  readonly page?: true;
  /** The route file's emitted module and method export. */
  readonly binding: HttpEntryBindingV1;
}

export interface HttpEntryTableV1 {
  /** Digest of every entry's method, path, file, export and page; bindings never change it. */
  readonly structureVersion: string;
  readonly entries: readonly HttpEntryV1[];
}

const HTTP_ENTRY_KEYS = "binding,entryId,export,file,method,path";
const HTTP_PAGE_ENTRY_KEYS = "binding,entryId,export,file,method,page,path";
const HTTP_BINDING_KEYS = "capabilityImports,envelope,executor,export,module,version";
const HTTP_IMMEDIATE_BINDING_KEYS =
  "capabilityImports,commit,envelope,executor,export,module,version";

/**
 * Validate a decoded HTTP method table against its image: closed field sets, known methods,
 * unique entry ids, and bindings that name an emitted server module. Throws a TypeError.
 */
export function admitHttpEntryTableV1(
  value: unknown,
  serverModules: Readonly<Record<string, string>> | undefined,
  label: string,
  /** The image's {@link VersionArtifact.serverRecordId}: an interpreted entry needs one. */
  serverRecordId: string | undefined,
): HttpEntryTableV1 {
  const fail = (detail: string): never => {
    throw new TypeError(`${label} ${detail}`);
  };
  const text = (field: unknown, name: string): string =>
    typeof field === "string" && field.length > 0
      ? field
      : fail(`${name} must be a non-empty string`);
  const keys = (record: object): string =>
    Object.keys(record).sort(canonicalBytewiseCompare).join(",");
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return fail("must be an object");
  const table = value as Record<string, unknown>;
  if (keys(table) !== "entries,structureVersion") fail("has an invalid field set");
  text(table.structureVersion, "structureVersion");
  if (!Array.isArray(table.entries)) return fail("entries must be an array");
  const ids = new Set<string>();
  for (const entry of table.entries as unknown[]) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      (keys(entry) !== HTTP_ENTRY_KEYS && keys(entry) !== HTTP_PAGE_ENTRY_KEYS)
    ) {
      fail("entry has an invalid field set");
    }
    const row = entry as Record<string, unknown>;
    if ("page" in row && row.page !== true) fail("entry page must be true when present");
    const id = text(row.entryId, "entryId");
    if (ids.has(id)) fail(`repeats entry ${JSON.stringify(id)}`);
    ids.add(id);
    if (!HTTP_ENTRY_METHODS.has(text(row.method, "method")) || row.export !== row.method) {
      fail(`entry ${JSON.stringify(id)} names an unknown method`);
    }
    if (!text(row.path, "path").startsWith("/"))
      fail(`entry ${JSON.stringify(id)} path is not absolute`);
    text(row.file, "file");
    // A servable image carries no unbindable entry.
    const binding = row.binding as Record<string, unknown> | null;
    if (
      binding === null ||
      typeof binding !== "object" ||
      Array.isArray(binding) ||
      (keys(binding) !== HTTP_BINDING_KEYS &&
        (keys(binding) !== HTTP_IMMEDIATE_BINDING_KEYS || binding.commit !== "autocommit")) ||
      (binding.executor !== "esm" && binding.executor !== "interpreter")
    ) {
      return fail(`entry ${JSON.stringify(id)} binding has an invalid field set`);
    }
    if (
      binding.executor === "esm" &&
      serverModules?.[text(binding.module, "binding.module")] === undefined
    ) {
      fail(`entry ${JSON.stringify(id)} binds a module the image does not carry`);
    }
    // The record's entries travel beside the image; the host checks the installed record's.
    if (
      binding.executor === "interpreter" &&
      (text(binding.module, "binding.module") !== row.file ||
        binding.export !== row.export ||
        serverRecordId === undefined)
    ) {
      fail(`entry ${JSON.stringify(id)} binds no interpreted record entry of its route file`);
    }
    text(binding.export, "binding.export");
    text(binding.version, "binding.version");
    const envelope = binding.envelope as Record<string, unknown> | null;
    if (
      envelope === null ||
      typeof envelope !== "object" ||
      typeof envelope.name !== "string" ||
      !Array.isArray(envelope.effects) ||
      !envelope.effects.every(
        (effect: unknown) =>
          typeof effect === "object" &&
          effect !== null &&
          typeof (effect as Record<string, unknown>).kind === "string" &&
          typeof (effect as Record<string, unknown>).subject === "string",
      )
    ) {
      fail(`entry ${JSON.stringify(id)} binding envelope is malformed`);
    }
    if (
      !Array.isArray(binding.capabilityImports) ||
      !binding.capabilityImports.every(
        (row: unknown) =>
          typeof row === "object" &&
          row !== null &&
          typeof (row as Record<string, unknown>).local === "string" &&
          Array.isArray((row as Record<string, unknown>).path) &&
          ((row as Record<string, unknown>).path as unknown[]).every(
            (part) => typeof part === "string",
          ),
      )
    ) {
      fail(`entry ${JSON.stringify(id)} binding capability imports are malformed`);
    }
  }
  return value as HttpEntryTableV1;
}

/** ReleaseImage entry naming the server NF record by its id; it has no layout file. */
export const SERVER_RECORD_ENTRY_KEY = "interpreted/server-record";

/** Closed contentType union for runtime admission (TS types are erased). */
const ALLOWED_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "text/css",
  "text/javascript",
  "application/json",
  "image/svg+xml",
  ...PROJECT_ASSET_MIME_ROSTER_V2.map(projectAssetContentTypeV2),
]);

/** Emitted style assets keep their compile-input route; the stylesheet is routed by its digest. */
const FINAL_STYLE_ASSET_PATH_RE =
  /^__karst\/(?:style\/sci2_b3:[0-9a-f]{32}|stylesheet)\/[0-9a-f]{32}$/;

/**
 * Decoded asset budgets. Project assets (`project-assets/`, the project's `public/`) take the
 * project asset limit, so a `public/` the gate admits loads; every other image file (shell,
 * stylesheet, emitted style assets, client modules, interpreted units) shares 16 MiB.
 */
const PROJECT_ASSET_PREFIX = "project-assets/";
const ASSET_SIZE_BUDGETS = Object.freeze({
  project: { bytes: PROJECT_ASSET_LIMITS_V2.bytes, label: "project asset" },
  other: { bytes: 16 * 1024 * 1024, label: "non-project asset" },
});

/**
 * Fail-closed preview admission refusal (KST_PREVIEW_ARTIFACT_INVALID). Activation refuses a
 * version that yields any failure; active version survives a refused swap.
 */
export interface PreviewAdmissionFailure {
  readonly code: "KST_PREVIEW_ARTIFACT_INVALID";
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "fix-preview-asset";
    readonly params: {
      readonly path: string;
      readonly reason:
        | "path-grammar"
        | "duplicate"
        | "content-id-mismatch"
        | "content-type"
        | "size-budget";
    };
  };
}

/**
 * Fail-closed collection declaration admission (KST_ARTIFACT_COLLECTIONS_INVALID). Fault
 * `user` — collections are user-authored; the artifact field and repair id
 * retain their internal entity spelling.
 */
export interface EntityAdmissionFailure {
  readonly code: "KST_ARTIFACT_COLLECTIONS_INVALID";
  readonly fault: "user";
  readonly message: string;
  readonly repair:
    | { readonly id: "fix-entity-decl"; readonly reason: "duplicate-name"; readonly name: string }
    | {
        readonly id: "fix-entity-decl";
        readonly reason: "dangling-ref";
        readonly entity: string;
        readonly field: string;
        readonly target: string;
      };
}

/**
 * Fail-closed args-schema admission (KST_ARGS_SCHEMA_INVALID). Fault `system`
 * the project service produced the schema. Typed repair metadata mirrors the preview
 * admission discipline even though the registry fault axis is system.
 */
export interface SchemaAdmissionFailure {
  readonly code: "KST_ARGS_SCHEMA_INVALID";
  readonly fault: "system";
  readonly message: string;
  readonly repair: { readonly id: "fix-args-schema"; readonly path: string };
}

/** Native generated-schema bytes and their physical→entity authority map disagree. */
interface ServerModuleSchemaAdmissionFailure {
  readonly code: "KST_SERVER_MODULE_UNAVAILABLE";
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "republish-version";
    readonly params: {
      readonly version: string;
      readonly reason: "invalid-layout";
      readonly module: "serverTableEntities" | "serverCollectionFacts";
    };
  };
}

/**
 * Retired residue vehicle at activation/admission. A non-empty `artifact.residue`
 * payload or an on-disk `{kind:"residue"}` handler is present. Stored bytes stay
 * recoverable; nothing is materialized, activated, or dispatched to an executor.
 */
interface LegacyResidueAdmissionFailure {
  readonly code: "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED";
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "republish-version";
    readonly params: {
      readonly version: string;
      readonly reason: "legacy-residue" | "legacy-residue-handler";
      readonly module?: string;
    };
  };
}

/**
 * The ordered admission stage a refusal fired at. All five sit
 * INSIDE {@link admitPreviewArtifact}, the single chokepoint both reachable
 * admission paths go through — `storeResolver.resolve` (the publication fence)
 * and `ServerHost.#materializeVersion` (before any install or `ACTIVE` change).
 * It is an admission-stage axis, never a call-site or serve-time one; do not
 * confuse it with `@karst/server-operation/query`'s runtime `QueryFaultPhase`.
 */
export type ArtifactAdmissionPhase =
  /** malformed-shape gate, before any decode */
  | "shape"
  /** `nfProto` decode */
  | "decode"
  /** decoded-root / carrier identity and operation pins */
  | "identity"
  /** whole-set duplicate / bijection checks */
  | "set"
  /** per-candidate independent re-derivation + `isDeepStrictEqual` */
  | "rederive";

/**
 * Fail-closed server-operation artifact admission (KST_SERVER_OPERATION_ARTIFACT_MISMATCH). Fault
 * `system` — the project service produced the rows. A single-message
 * shape (a free reason token leading the `message`), NOT a closed typed-reason
 * enum: the reason vocabulary is a free token, not a runtime union. Payload fields are exactly the ones
 * `docs/specs/diagnostics.md` registers for KST_SERVER_OPERATION_ARTIFACT_MISMATCH, nested under
 * `repair.params` per registry convention 3 (`{repair: {id, params?}}`) — the
 * spelling the graph, service and storage `report-system-fault` emitters use.
 * Each is present only when the refusal can name it from the candidate
 * artifact, never fabricated. `phase` is always present — it is the one field
 * every refusal knows.
 */
export interface ServerOperationAdmissionFailure {
  readonly code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH";
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: ArtifactAdmissionPhase;
      readonly callable?: string;
      readonly operationVersion?: string;
      readonly programId?: string;
    };
  };
}

/** Union of every activation admission refusal. */
export type ArtifactAdmissionFailure =
  | PreviewAdmissionFailure
  | EntityAdmissionFailure
  | SchemaAdmissionFailure
  | ServerModuleSchemaAdmissionFailure
  | LegacyResidueAdmissionFailure
  | ProjectionAdmissionFailure
  | ServerOperationAdmissionFailure;

function decodedHandlerKind(handler: RouteEntry["handler"]): string {
  return (handler as { readonly kind: string }).kind;
}

function admitLegacyResidueVehicle(v: VersionArtifact, failures: ArtifactAdmissionFailure[]): void {
  if (v.residue.length > 0) {
    failures.push({
      code: "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED",
      fault: "system",
      message: `version ${JSON.stringify(v.v)} carries a non-empty legacy residue payload`,
      repair: {
        id: "republish-version",
        params: { version: v.v, reason: "legacy-residue" },
      },
    });
  }
  for (const route of v.routes) {
    if (decodedHandlerKind(route.handler) !== LEGACY_RESIDUE_HANDLER_KIND) continue;
    const module = (route.handler as { readonly module?: string }).module;
    failures.push({
      code: "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED",
      fault: "system",
      message: `route ${JSON.stringify(route.path)} names retired handler kind ${JSON.stringify(LEGACY_RESIDUE_HANDLER_KIND)}`,
      repair: {
        id: "republish-version",
        params: {
          version: v.v,
          reason: "legacy-residue-handler",
          ...(typeof module === "string" ? { module } : {}),
        },
      },
    });
  }
}

function assetFailure(
  path: string,
  reason: "path-grammar" | "duplicate" | "content-id-mismatch" | "content-type" | "size-budget",
  message: string,
): PreviewAdmissionFailure {
  return {
    code: "KST_PREVIEW_ARTIFACT_INVALID",
    fault: "system",
    message,
    repair: { id: "fix-preview-asset", params: { path, reason } },
  };
}

/**
 * The single args-schema descriptor type for produce, admit, and check
 * Flat object of primitive leaves; producer emits string-only
 * today (enrichment deferred to #129). Owned here so service/pipeline share
 * one authority — no hand-congruent mirrors.
 */
export interface ArgsSchemaDescriptor {
  readonly type: "object";
  readonly properties: Readonly<
    Record<string, { readonly type: "string" | "number" | "integer" | "boolean" }>
  >;
  readonly required?: readonly string[];
}

/** Closed leaf-type set for the runtime argsSchema descriptor grammar. */
const DESCRIPTOR_LEAF_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "integer",
  "boolean",
]);

/**
 * Single runtime authority for a present `RouteEntry.argsSchema` grammar
 * Absent schema is not passed here — it admits and
 * checkArgs-passes trivially. Grammar: `type:"object"`, plain-object
 * `properties` with leaves of type string|number|integer|boolean, optional
 * `string[]` `required` whose members name declared properties.
 *
 * Pipeline and admission both call this — no second grammar copy may exist.
 */
export function isUsableArgsSchema(x: unknown): x is ArgsSchemaDescriptor {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  if ((x as { type?: unknown }).type !== "object") return false;
  const props = (x as { properties?: unknown }).properties;
  if (typeof props !== "object" || props === null || Array.isArray(props)) return false;
  for (const spec of Object.values(props as Record<string, unknown>)) {
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) return false;
    const leaf = (spec as { type?: unknown }).type;
    if (typeof leaf !== "string" || !DESCRIPTOR_LEAF_TYPES.has(leaf)) return false;
  }
  const req = (x as { required?: unknown }).required;
  if (req === undefined) return true;
  if (!Array.isArray(req) || !req.every((f) => typeof f === "string")) return false;
  const declared = new Set(Object.keys(props as Record<string, unknown>));
  return req.every((f) => declared.has(f));
}

function admitEntities(v: VersionArtifact, failures: ArtifactAdmissionFailure[]): void {
  const entities = v.entities;
  if (entities === undefined || entities.length === 0) return;

  const seen = new Set<string>();
  const names = new Set<string>();
  for (const ent of entities) {
    names.add(ent.name);
  }

  for (const ent of entities) {
    if (seen.has(ent.name)) {
      failures.push({
        code: "KST_ARTIFACT_COLLECTIONS_INVALID",
        fault: "user",
        message: `duplicate collection name ${JSON.stringify(ent.name)} in artifact.entities`,
        repair: { id: "fix-entity-decl", reason: "duplicate-name", name: ent.name },
      });
    } else {
      seen.add(ent.name);
    }

    for (const [field, spec] of Object.entries(ent.fields)) {
      if (spec.type.kind !== "reference") continue;
      const target = spec.type.entity;
      if (!names.has(target)) {
        failures.push({
          code: "KST_ARTIFACT_COLLECTIONS_INVALID",
          fault: "user",
          message: `collection ${JSON.stringify(ent.name)} stored field ${JSON.stringify(field)} references undeclared collection ${JSON.stringify(target)}`,
          repair: {
            id: "fix-entity-decl",
            reason: "dangling-ref",
            entity: ent.name,
            field,
            target,
          },
        });
      }
    }
  }
}

/**
 * The native worker reports physical SQL reach, while route envelopes name
 * canonical entities. The serialized map is therefore executable authority,
 * not metadata: independently recompute it from the artifact's complete
 * generated-schema entity roster and refuse any missing, extra, or relabelled
 * row before a worker is materialized.
 */
function admitServerTableEntities(v: VersionArtifact, failures: ArtifactAdmissionFailure[]): void {
  if (v.serverModules === undefined) return;
  const expectedEntries = (v.entities ?? [])
    .map((entity) => {
      const mapped = entityProjectionView(entity);
      return [`${mapped.schema}.${mapped.table}`, entity.name] as const;
    })
    .sort(([a], [b]) => canonicalBytewiseCompare(a, b));
  const physicalNames = new Set(expectedEntries.map(([physical]) => physical));
  const expected = Object.fromEntries(expectedEntries);
  const actual = v.serverTableEntities ?? {};
  if (physicalNames.size === expectedEntries.length && isDeepStrictEqual(actual, expected)) return;
  failures.push({
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    message:
      "serverTableEntities disagrees with the independently mapped generated-schema entity roster",
    repair: {
      id: "republish-version",
      params: {
        version: v.v,
        reason: "invalid-layout",
        module: "serverTableEntities",
      },
    },
  });
}

function admitServerCollectionFacts(
  v: VersionArtifact,
  failures: ArtifactAdmissionFailure[],
): void {
  if (v.serverModules === undefined) return;
  let agrees = false;
  try {
    agrees = isDeepStrictEqual(
      v.serverCollectionFacts,
      projectShapeOnce(v.entities ?? []).collectionFacts,
    );
  } catch {
    // A malformed roster can make projection itself refuse; preview still owes a coded result.
  }
  if (agrees) return;
  failures.push({
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    message: "serverCollectionFacts disagrees with the independently projected collection roster",
    repair: {
      id: "republish-version",
      params: { version: v.v, reason: "invalid-layout", module: "serverCollectionFacts" },
    },
  });
}

function admitArgsSchemas(v: VersionArtifact, failures: ArtifactAdmissionFailure[]): void {
  for (const route of v.routes) {
    if (route.argsSchema === undefined) continue;
    if (isUsableArgsSchema(route.argsSchema)) continue;
    failures.push({
      code: "KST_ARGS_SCHEMA_INVALID",
      fault: "system",
      message: `route ${JSON.stringify(route.path)} argsSchema fails the descriptor grammar`,
      repair: { id: "fix-args-schema", path: route.path },
    });
  }
}

function admitProjectionDescriptors(
  v: VersionArtifact,
  failures: ArtifactAdmissionFailure[],
): void {
  for (const route of v.routes) {
    const failure = projectionAdmissionFailure(route);
    if (failure !== undefined) failures.push(failure);
  }
}

/* ───────────────────────────────────────────────────────────────────────────
 * Structural server-operation artifact admission (KST_SERVER_OPERATION_ARTIFACT_MISMATCH)
 *
 * DISCIPLINE (cross-boundary clause). `@karst/authoring`
 * depends on this package, so admission can never import service code. It
 * re-derives INDEPENDENTLY from the decoded normal form using only the owner
 * packages both sides share — `@karst/nf-core`'s declaration projections,
 * `@karst/graph`'s `reifyServerFunctionTransport`, `@karst/server-operation`'s
 * contract validator. An agreement between the project service and a service-authored
 * checker would prove nothing. Stored data is evidence, never authority.
 *
 * This synchronous API is the cheap preview/persistence shape fence. It does
 * not authenticate an executable image and must never be the sole serving or
 * operation-ingress authority. `admitSelectedArtifactForServing` is the deep
 * async boundary: it binds the store-selected ReleaseImageId and host pins,
 * re-admits the authenticated contributor or complete linked project, and
 * independently verifies the full callable closure, version, witness,
 * partition entry, and route.
 *
 * Wire v2 carries the `exported` flag, so this per-module carrier now witnesses
 * the canonical bare spelling of its own exported declarations and owners.
 * Export-table consistency outside graph admission is tracked separately by
 * HRD-267; serving does not rely on this per-carrier structural view.
 * ─────────────────────────────────────────────────────────────────────────── */

/** The fixed V0.1 callable narrowing axes. */
const OPERATION_NARROWING: readonly string[] = [
  "activation",
  "anonymous-session",
  "callable-version",
  "program",
  "tenant",
];

/** The fixed V0.1 accepted adapter. */
const OPERATION_EXECUTION = {
  vehicle: "interpreted-rpc-shell",
  meteringPolicy: "tenant-default",
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Whether an identity disagrees with a declaration this carrier witnesses
 * exactly. Every declaration is identified as `<path>#<name>`; `#`
 * cannot occur in an identifier, so the split at the last `#` is exact. The
 * path is compared when the caller knows the declaring module; otherwise
 * selected-image admission supplies the authenticated contributor or complete
 * linked project witness.
 */
function declarationIdentityDisagrees(
  identity: string,
  declaration: NormNode,
  modulePath: string | undefined,
): boolean {
  const localName = declarationLocalName(declaration);
  const separator = identity.lastIndexOf("#");
  if (localName === undefined || separator <= 0 || identity.slice(separator + 1) !== localName)
    return true;
  return modulePath !== undefined && identity.slice(0, separator) !== modulePath;
}

/**
 * One `(ownerId, occurrence)` position. The pair is JSON-framed rather than
 * concatenated, so `Card` + `Arun` cannot collide with `CardA` + `run`; the
 * framing is also what the refusal message prints.
 */
/** Everything the carrier's own normal form independently witnesses. */
interface DecodedDeclarationSurface {
  /** Interpreted and selected compiled server callables by content id. */
  readonly callables: ReadonlyMap<string, NormNode>;
}

function decodedSurfaceOf(module: NormNode): DecodedDeclarationSurface {
  const callables = new Map<string, NormNode>();

  for (const child of moduleStatements(module)) {
    // InlineServerFunction cannot reach here (module children are statements).
    if (child.kind === "InlineServerCallableDecl" || compiledServerCallableParts(child) !== null) {
      callables.set(child.id, child);
    }
  }

  return { callables };
}

/**
 * Recent carrier decodes by exact nfProto text. Admission decodes the same
 * carrier several times per edit; `decode` is a pure function of the text and
 * returns frozen nodes, so an equal text reuses its result.
 */
const DECODED_CARRIERS = new Map<string, NormNode | string>();
const DECODED_CARRIER_LIMIT = 4;

/** Decode the carrier's own normal form; `string` is the refusal detail. */
function decodeCarrierModule(v: VersionArtifact): NormNode | string {
  const text = new TextDecoder().decode(v.nfProto);
  const retained = DECODED_CARRIERS.get(text);
  if (retained !== undefined) {
    DECODED_CARRIERS.delete(text);
    DECODED_CARRIERS.set(text, retained);
    return retained;
  }
  const decoded = decodeCarrierText(text);
  DECODED_CARRIERS.set(text, decoded);
  if (DECODED_CARRIERS.size > DECODED_CARRIER_LIMIT) {
    DECODED_CARRIERS.delete(DECODED_CARRIERS.keys().next().value!);
  }
  return decoded;
}

function decodeCarrierText(text: string): NormNode | string {
  let module: NormNode;
  try {
    module = decode(text);
  } catch {
    return "artifact nfProto is malformed or corrupt";
  }
  if (module.kind !== "Module") return "artifact nfProto root is not a Module";
  return module;
}

/* ── operation admission ─────────────────────────────────────────────────── */

interface OperationCandidate {
  readonly declarationId: string;
  readonly callableId: string;
  readonly operationVersion: string;
  readonly capabilityImports: readonly CapabilityImport[];
  readonly contract: ServerCallableContract;
  readonly projection: { readonly kind: string; readonly callableId: string };
}

function ownClosedDataRecord(
  value: unknown,
  keys: readonly string[],
): Readonly<Record<string, unknown>> | null {
  if (typeof value !== "object" || value === null || isProxy(value)) return null;
  let prototype: object | null;
  let ownKeys: readonly PropertyKey[];
  try {
    if (Array.isArray(value)) return null;
    prototype = Object.getPrototypeOf(value);
    ownKeys = Reflect.ownKeys(value);
  } catch {
    return null;
  }
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (ownKeys.length !== keys.length || ownKeys.some((key) => typeof key !== "string")) return null;
  const expected = new Set(keys);
  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys as string[]) {
    if (!expected.has(key)) return null;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      return null;
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function ownArrayData(value: unknown): readonly unknown[] | null {
  if (typeof value !== "object" || value === null || isProxy(value)) return null;
  let keys: readonly PropertyKey[];
  let lengthDescriptor: PropertyDescriptor | undefined;
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
    keys = Reflect.ownKeys(value);
    lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  } catch {
    return null;
  }
  if (
    lengthDescriptor === undefined ||
    lengthDescriptor.enumerable ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  )
    return null;
  const out: unknown[] = [];
  for (let index = 0; index < lengthDescriptor.value; index += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    } catch {
      return null;
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    out.push(descriptor.value);
  }
  const expected = new Set(["length", ...out.map((_, index) => String(index))]);
  if (keys.some((key) => typeof key !== "string" || !expected.has(key))) return null;
  return out;
}

/**
 * Detach one JSON-like admission value without invoking user-controlled
 * accessors or Proxy traps. Operation rows cross a stored-data boundary, so
 * owner validators may only see this ordinary own-data snapshot.
 */
function ownDataSnapshot(value: unknown): unknown {
  return ownDataSnapshotWithin(value, new Set());
}

/** `ancestors` holds the objects on the current path; each call removes what it added. */
function ownDataSnapshotWithin(value: unknown, ancestors: Set<object>): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === undefined
  )
    return value;
  if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) return null;
  ancestors.add(value);
  try {
    return ownObjectSnapshot(value, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

function ownObjectSnapshot(value: object, ancestors: Set<object>): unknown {
  if (Array.isArray(value)) {
    const values = ownArrayData(value);
    if (values === null) return null;
    const snapshot: unknown[] = [];
    for (const entry of values) {
      const detached = ownDataSnapshotWithin(entry, ancestors);
      if (detached === null && entry !== null) return null;
      snapshot.push(detached);
    }
    return Object.freeze(snapshot);
  }
  let prototype: object | null;
  let keys: readonly PropertyKey[];
  try {
    prototype = Object.getPrototypeOf(value);
    keys = Reflect.ownKeys(value);
  } catch {
    return null;
  }
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.some((key) => typeof key !== "string")
  )
    return null;
  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys as readonly string[]) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      return null;
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    const detached = ownDataSnapshotWithin(descriptor.value, ancestors);
    if (detached === null && descriptor.value !== null) return null;
    snapshot[key] = detached;
  }
  return Object.freeze(snapshot);
}

function parseCapabilityImports(value: unknown): readonly CapabilityImport[] | string {
  if (!Array.isArray(value)) return "row capabilityImports is not an array";
  const seen = new Set<string>();
  const parsed: CapabilityImport[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry) || !isText(entry["local"])) {
      return `row capabilityImports[${index}] has an empty local`;
    }
    if (seen.has(entry["local"] as string)) {
      return `row capabilityImports repeats local ${JSON.stringify(entry["local"])}`;
    }
    const path = entry["path"];
    if (!Array.isArray(path) || path.length === 0 || path.some((part) => !isText(part))) {
      return `row capabilityImports[${index}] has a malformed path`;
    }
    const namespaceExport = entry["namespaceExport"];
    if (namespaceExport !== undefined && !isText(namespaceExport)) {
      return `row capabilityImports[${index}] has a malformed namespace export`;
    }
    seen.add(entry["local"] as string);
    parsed.push({
      local: entry["local"] as string,
      path: path as string[],
      ...(namespaceExport === undefined ? {} : { namespaceExport: namespaceExport as string }),
    });
  }
  return parsed;
}

function operationFailure(
  token: string,
  phase: ArtifactAdmissionPhase,
  detail: string,
  payload: {
    readonly callable?: string;
    readonly operationVersion?: string;
    readonly programId?: string;
  } = {},
): ServerOperationAdmissionFailure {
  return {
    code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
    fault: "system",
    message: `${token}: ${detail}`,
    repair: {
      id: "report-system-fault",
      // Registry convention 3: payload fields ride under `params`, never as
      // siblings of `id`.
      params: {
        phase,
        ...(payload.callable === undefined ? {} : { callable: payload.callable }),
        ...(payload.operationVersion === undefined
          ? {}
          : { operationVersion: payload.operationVersion }),
        ...(payload.programId === undefined ? {} : { programId: payload.programId }),
      },
    },
  };
}

/** The parse of each deeply frozen operation row that parsed. */
const PARSED_OPERATION_ROWS = new WeakMap<object, OperationCandidate>();

function parseOperationCandidate(value: unknown): OperationCandidate | string {
  if (!isRecord(value)) return "row is not an object";
  for (const field of ["declarationId", "callableId", "operationVersion"]) {
    if (!isText(value[field])) return `row has an empty ${field}`;
  }
  const projection = value["projection"];
  if (
    !isRecord(projection) ||
    projection["kind"] !== "server-function-ref" ||
    !isText(projection["callableId"])
  ) {
    return "row carries a malformed operation projection descriptor";
  }
  // The OWNER package's own validator, never a host-local contract mirror.
  const validation = validateCallableContract(value["contract"]);
  if (!validation.ok) {
    return `row contract is refused by the owner contract validator (${validation.reason})`;
  }
  const capabilityImports = parseCapabilityImports(value["capabilityImports"]);
  if (typeof capabilityImports === "string") return capabilityImports;
  return {
    declarationId: value["declarationId"] as string,
    callableId: value["callableId"] as string,
    operationVersion: value["operationVersion"] as string,
    capabilityImports,
    contract: validation.contract,
    projection: {
      kind: projection["kind"] as string,
      callableId: projection["callableId"] as string,
    },
  };
}

/**
 * Every disagreement between one LOCAL row and the decoded declaration.
 * `"unrederivable"` is a distinct verdict, never a silent pass: a declaration
 * this host cannot project is `operation-rederive-failed`, not agreement.
 */
type RowVerdict =
  | { readonly kind: "agrees" }
  | { readonly kind: "unrederivable" }
  | { readonly kind: "disagrees"; readonly detail: string };

const AGREES: RowVerdict = { kind: "agrees" };
const UNREDERIVABLE: RowVerdict = { kind: "unrederivable" };
const disagrees = (detail: string): RowVerdict => ({ kind: "disagrees", detail });

function encodedTransportShape(value: unknown): string | null {
  const result = encodeTransportValue(value);
  return result.ok ? result.encoded : null;
}

function transportShapesCorrespond(left: unknown, right: unknown): boolean {
  const encodedLeft = encodedTransportShape(left);
  const encodedRight = encodedTransportShape(right);
  return encodedLeft !== null && encodedLeft === encodedRight;
}

function operationRowDisagreement(
  row: OperationCandidate,
  declaration: NormNode,
  artifact: VersionArtifact,
  reference: NativeServerReferenceRecord | undefined,
): RowVerdict {
  const parts =
    retainedServerCallableParts(declaration) ?? compiledServerCallableParts(declaration);
  const transport = reifyServerFunctionTransport(declaration);
  if (parts === null || transport === null) return UNREDERIVABLE;
  const contract = row.contract;
  const sourcePath = reference?.modulePath ?? artifact.carrier?.path;
  if (declarationIdentityDisagrees(row.callableId, declaration, sourcePath)) {
    return disagrees("callableId is not the decoded declaration's canonical identity");
  }
  if (contract.callableId !== row.callableId) return disagrees("contract names another callable");
  if (contract.meaning !== parts.name)
    return disagrees("contract meaning is not the declaration name");
  if (!transportShapesCorrespond(contract.args, transport.args)) {
    return disagrees("contract argument transport disagrees with the decoded declaration");
  }
  if (!transportShapesCorrespond(contract.result, transport.result)) {
    return disagrees("contract result transport disagrees with the decoded declaration");
  }
  if (!isDeepStrictEqual(contract.authorization.narrowing, OPERATION_NARROWING)) {
    return disagrees("contract authorization narrowing is not the fixed V0.1 axis list");
  }
  if (
    !isDeepStrictEqual(contract.execution, OPERATION_EXECUTION) &&
    !isDeepStrictEqual(contract.execution, { ...OPERATION_EXECUTION, commit: "autocommit" })
  ) {
    return disagrees("contract execution is not the fixed accepted adapter");
  }
  const routeExport =
    reference?.exportName ??
    (parts.form === "inline" ? nativeDirectiveBindingName(row.callableId) : parts.name);
  const moduleRoutes = artifact.routes.filter(
    (route) =>
      route.path === serverRoutePathOf(row.callableId) &&
      route.handler.kind === "module" &&
      (sourcePath === undefined || route.handler.module === serverModuleOutputPathOf(sourcePath)) &&
      route.handler.export === routeExport,
  );
  // An interpreted callable's route is a row of the server NF record the image names, not
  // an image route; the host composes it at install.
  const interpreted =
    moduleRoutes.length === 0 &&
    artifact.serverRecordId !== undefined &&
    (sourcePath === undefined ||
      !Object.hasOwn(artifact.serverModules ?? {}, serverModuleOutputPathOf(sourcePath)));
  if (moduleRoutes.length !== 1 && !interpreted) {
    return disagrees("callable has no single exact executor route binding");
  }
  if (moduleRoutes.length === 1) {
    const routeEffects = moduleRoutes[0]!.envelope.effects
      .map(renderEffect)
      .sort(canonicalBytewiseCompare);
    const contractEffects = [...contract.effects.direct, ...contract.effects.transitive]
      .filter((effect, index, all) => all.indexOf(effect) === index)
      .sort(canonicalBytewiseCompare);
    if (!isDeepStrictEqual(routeEffects, contractEffects)) {
      return disagrees("compiled callable route envelope disagrees with its operation effects");
    }
    if (!isDeepStrictEqual(moduleRoutes[0]!.capabilityImports ?? [], row.capabilityImports)) {
      return disagrees(
        "compiled callable route capability imports disagree with its operation row",
      );
    }
  }
  // An interpreted row's effects are facts of the issuer-qualified server record; neither this
  // preview nor selected-image admission re-derives them.
  if (
    row.projection.kind !== "server-function-ref" ||
    row.projection.callableId !== row.callableId
  ) {
    return disagrees("projection descriptor is for another callable");
  }
  return AGREES;
}

/** The artifact-level operation pins when present as exactly two non-empty strings. */
export function operationPinsOf(v: VersionArtifact): ArtifactPins | undefined {
  const pins = ownClosedDataRecord(v.operationPins, ["activationId", "programId"]);
  return pins === null || !isText(pins["programId"]) || !isText(pins["activationId"])
    ? undefined
    : { programId: pins["programId"] as string, activationId: pins["activationId"] as string };
}

/**
 * Fail-closed structural admission of operation rows. ABSENT admits: derivation
 * did not run and the artifact makes no claim (Driver decision 8). An EMPTY
 * collection admits too, unless the decoded module actually declares callables.
 */
function admitServerOperations(v: VersionArtifact, failures: ArtifactAdmissionFailure[]): void {
  const collection: unknown = v.serverOperations;
  if (collection === undefined) {
    if (v.operationPins !== undefined) {
      failures.push(
        operationFailure(
          "operation-pins-unexpected",
          "identity",
          "an artifact without operation rows carries no operation pins",
        ),
      );
    }
    return;
  }

  const out: ServerOperationAdmissionFailure[] = [];
  const flush = (): boolean => {
    if (out.length === 0) return false;
    failures.push(...out);
    return true;
  };

  // ── shape ────────────────────────────────────────────────────────────────
  const values = ownArrayData(collection);
  if (values === null) {
    failures.push(
      operationFailure(
        "operation-artifacts-malformed",
        "shape",
        "serverOperations is not an array",
      ),
    );
    return;
  }
  const rows: OperationCandidate[] = [];
  for (const [index, entry] of values.entries()) {
    // A deeply frozen row cannot change, so its parse stands; an unchanged row piece decodes to
    // the same frozen value in every revision. Only a row whose snapshot succeeded (no proxy or
    // accessor at any depth) is checked for freezing, so no trap runs.
    const known =
      typeof entry === "object" && entry !== null ? PARSED_OPERATION_ROWS.get(entry) : undefined;
    if (known !== undefined) {
      rows.push(known);
      continue;
    }
    const snapshot = ownDataSnapshot(entry);
    const parsed =
      snapshot === null
        ? "row is not an ordinary closed own-data value"
        : parseOperationCandidate(snapshot);
    if (typeof parsed !== "string" && isDeepFrozenData(entry))
      PARSED_OPERATION_ROWS.set(entry as object, parsed);
    if (typeof parsed === "string") {
      out.push(
        operationFailure("operation-artifacts-malformed", "shape", `row ${index}: ${parsed}`),
      );
    } else {
      rows.push(parsed);
    }
  }
  if (flush()) return;

  // ── decode ───────────────────────────────────────────────────────────────
  const decoded = decodeCarrierModule(v);
  if (typeof decoded === "string") {
    failures.push(operationFailure("operation-nf-decode-failed", "decode", decoded));
    return;
  }

  // ── identity ─────────────────────────────────────────────────────────────
  if (decoded.id !== (v.carrier?.moduleId ?? v.v)) {
    failures.push(
      operationFailure(
        "operation-artifact-version-stale",
        "identity",
        "artifact carrier disagrees with the decoded nfProto root id",
      ),
    );
    return;
  }
  // One pin pair for the whole roster: present exactly when rows are.
  const pins = operationPinsOf(v);
  if (rows.length > 0 && pins === undefined) {
    out.push(
      operationFailure(
        "operation-pins-required",
        "identity",
        "operation rows require exactly one artifact-level program/activation pin pair",
      ),
    );
  } else if (rows.length === 0 && v.operationPins !== undefined) {
    out.push(
      operationFailure(
        "operation-pins-unexpected",
        "identity",
        "an artifact without operation rows carries no operation pins",
      ),
    );
  }
  if (flush()) return;

  // ── set ──────────────────────────────────────────────────────────────────
  if (rows.length === 0) return;
  const surface = decodedSurfaceOf(decoded);

  let nativeReferences: readonly NativeServerReferenceRecord[] = [];
  // Only the row re-derivation below reads the native references.
  if (v.nativeSolidDataOperations !== undefined) {
    try {
      workCount("server-host.native-data-decode.bytes", v.nativeSolidDataOperations.length);
      nativeReferences = workTimed("server-host.native-data-decode", () =>
        decodeNativeSolidDataOperations(v.nativeSolidDataOperations!),
      ).serverReferences;
    } catch {
      // The native projection has its own admission boundary. Without a
      // decoded reference this preview can still verify a single-file carrier.
    }
  }

  let previous: string | undefined;
  for (const row of rows) {
    if (previous !== undefined) {
      const order = canonicalBytewiseCompare(previous, row.callableId);
      if (order === 0) {
        out.push(
          operationFailure(
            "operation-callable-duplicate",
            "set",
            `repeated callableId ${JSON.stringify(row.callableId)}`,
            { callable: row.callableId },
          ),
        );
      } else if (order > 0) {
        out.push(
          operationFailure(
            "operation-artifacts-unsorted",
            "set",
            `serverOperations is not sorted by callableId (${JSON.stringify(previous)} precedes ${JSON.stringify(row.callableId)})`,
          ),
        );
      }
    }
    previous = row.callableId;
  }

  // ── rederive ─────────────────────────────────────────────────────────────
  for (const row of rows) {
    const payload = {
      callable: row.callableId,
      operationVersion: row.operationVersion,
      programId: pins!.programId,
    };
    const declaration = surface.callables.get(row.declarationId);
    if (declaration !== undefined) {
      const references = nativeReferences.filter(
        (reference) =>
          reference.callableId === row.callableId && reference.declarationId === row.declarationId,
      );
      const verdict = operationRowDisagreement(
        row,
        declaration,
        v,
        references.length === 1 ? references[0] : undefined,
      );
      if (verdict.kind === "unrederivable") {
        out.push(
          operationFailure(
            "operation-rederive-failed",
            "rederive",
            `accepted declaration ${JSON.stringify(row.callableId)} could not be re-derived from the decoded normal form`,
            payload,
          ),
        );
        continue;
      }
      if (verdict.kind === "disagrees") {
        out.push(
          operationFailure(
            "operation-row-forged",
            "rederive",
            `row ${JSON.stringify(row.callableId)}: ${verdict.detail}`,
            payload,
          ),
        );
        continue;
      }
      // A cross-file root can reach a non-root local declaration here. Selected-image admission
      // verifies an ESM row's complete executable route; an interpreted row's route is a record row.
    } else if (row.projection.callableId !== row.callableId) {
      out.push(
        operationFailure(
          "operation-row-forged",
          "rederive",
          `row ${JSON.stringify(row.callableId)}: projection descriptor is for another callable`,
          payload,
        ),
      );
      continue;
    }
    if (row.contract.version !== row.operationVersion) {
      out.push(
        operationFailure(
          "operation-version-stale",
          "rederive",
          `row ${JSON.stringify(row.callableId)} carries operationVersion ${JSON.stringify(row.operationVersion)} while its own contract commits ${JSON.stringify(row.contract.version)}`,
          payload,
        ),
      );
    }
  }
  flush();
}

/**
 * Artifacts this process preview-admitted without refusal, or decoded from bytes that count as
 * admitted, and whether selected-image admission re-derives their operations. Only artifacts deeply
 * frozen apart from their byte fields are recorded; the byte fields cannot be frozen, so every
 * reuse first compares them with the copies taken when the record was made. Selected-image
 * admission reuses the result for the same object.
 */
const previewAdmitted = new WeakMap<VersionArtifact, "issuer-signed" | "rederived">();

/**
 * How `v` counts as preview-admitted in this process, if it does and `bytes` (`v` itself, or a
 * snapshot of it) still carries the byte fields seen when that was recorded. Package-private.
 */
export function previewAdmissionOf(
  v: VersionArtifact,
  bytes: VersionArtifact = v,
): "issuer-signed" | "rederived" | undefined {
  const mode = previewAdmitted.get(v);
  if (mode === undefined) return undefined;
  if (artifactBytesUnchanged(v, bytes)) return mode;
  previewAdmitted.delete(v);
  return undefined;
}

/**
 * Record `v` as preview-admitted without admitting it here. Package-private: the decoders call
 * it, and an encode whose bytes equal the accepted record's, for an artifact decoded from canonical
 * accepted bytes (byte-identical to bytes whose artifact passed admission when they were encoded) plus serving assets admitted by
 * {@link admitArtifactAssets}. `"issuer-signed"` marks the issuer's signed data, whose operation
 * rows selected-image admission does not re-derive.
 */
export function recordPreviewAdmission(
  v: VersionArtifact,
  mode: "issuer-signed" | "rederived",
): void {
  // A full rederivation already ran on this object; a signature does not weaken that mark.
  if (mode === "issuer-signed" && previewAdmitted.get(v) === "rederived") return;
  if (witnessCurrentArtifactBytes(v)) previewAdmitted.set(v, mode);
}

/**
 * Pure activation admission (preview assets + entities
 * and argsSchema; operation rows). No IO. Returns every refusal;
 * empty array means the artifact
 * may activate. Artifacts with no `assets`, no `entities`, no present
 * `argsSchema`, and no present `serverOperations`
 * admits trivially.
 */
export function admitPreviewArtifact(v: VersionArtifact): readonly ArtifactAdmissionFailure[] {
  // Taken before admitting: the witness holds exactly the bytes this admission reads.
  const witnessed = witnessCurrentArtifactBytes(v);
  workCount("server-host.admit-preview-artifact");
  const failures = workTimed("server-host.admit-preview-artifact", () =>
    admitPreviewArtifactUntimed(v),
  );
  if (failures.length === 0 && witnessed) previewAdmitted.set(v, "rederived");
  return failures;
}

/**
 * The asset checks of preview admission alone (path grammar, duplicates, content type, content id,
 * size budget). Package-private: the deploy decoder admits the serving assets a publication adds
 * to its accepted artifact, which acceptance did not see.
 */
export function admitArtifactAssets(v: VersionArtifact): readonly ArtifactAdmissionFailure[] {
  const failures: ArtifactAdmissionFailure[] = [];
  workTimed("server-host.admit-artifact-assets", () => admitAssets(v.assets, failures));
  return failures;
}

function admitAssets(
  assets: VersionArtifact["assets"],
  failures: ArtifactAdmissionFailure[],
): void {
  if (assets !== undefined && assets.length > 0) {
    const seen = new Set<string>();
    const totals = { project: 0, other: 0 };
    const budgetEmitted = { project: false, other: false };
    let decodes = 0;
    let decodedBytes = 0;

    for (const entry of assets) {
      const path = entry.path;

      if (!isHostAssetPathV1(path) && !FINAL_STYLE_ASSET_PATH_RE.test(path)) {
        failures.push(
          assetFailure(
            path,
            "path-grammar",
            `asset path ${JSON.stringify(path)} fails the exact-match path grammar`,
          ),
        );
      }

      if (seen.has(path)) {
        failures.push(
          assetFailure(path, "duplicate", `duplicate asset path ${JSON.stringify(path)}`),
        );
      } else {
        seen.add(path);
      }

      if (!ALLOWED_CONTENT_TYPES.has(entry.contentType)) {
        failures.push(
          assetFailure(
            path,
            "content-type",
            `asset ${JSON.stringify(path)} contentType ${JSON.stringify(entry.contentType)} is outside the closed union`,
          ),
        );
      }

      if (entry.clientDebugArtifacts !== undefined) {
        const descriptors = ownArrayData(entry.clientDebugArtifacts);
        const debugPaths = new Set<string>();
        if (
          entry.contentType !== "text/javascript" ||
          !/^m\/b3-[0-9a-f]{32}\.js$/u.test(path) ||
          descriptors === null ||
          descriptors.some((value) => {
            const descriptor = ownClosedDataRecord(value, ["kind", "url", "hash"]);
            if (
              descriptor === null ||
              (descriptor.kind !== "source-map" && descriptor.kind !== "source") ||
              typeof descriptor.hash !== "string" ||
              !/^b3:[0-9a-f]{32}$/u.test(descriptor.hash) ||
              typeof descriptor.url !== "string" ||
              !descriptor.url.startsWith("/m/debug/") ||
              debugPaths.has(descriptor.url)
            )
              return true;
            debugPaths.add(descriptor.url);
            return false;
          })
        ) {
          failures.push(
            assetFailure(
              path,
              "path-grammar",
              `asset ${JSON.stringify(path)} carries invalid client debug descriptors`,
            ),
          );
        }
      }

      // A frozen entry whose bytes this process already verified is not decoded or hashed again.
      let byteLength = verifiedAssetBytesOf(entry)?.byteLength;
      if (byteLength === undefined) {
        const decoded = Buffer.from(entry.bytesBase64, "base64");
        byteLength = decoded.byteLength;
        decodes += 1;
        decodedBytes += byteLength;
        const bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        if (hashCanonicalId("b3:", bytes) !== entry.contentId) {
          failures.push(
            assetFailure(
              path,
              "content-id-mismatch",
              `asset ${JSON.stringify(path)} contentId does not match decoded bytesBase64`,
            ),
          );
        } else {
          // The verified id is also the bytes' image-entry digest, so the layout does not hash them again.
          retainVerifiedAssetBytes(entry, bytes, entry.contentId);
        }
      }

      const budget = path.startsWith(PROJECT_ASSET_PREFIX) ? "project" : "other";
      totals[budget] += byteLength;
      if (!budgetEmitted[budget] && totals[budget] > ASSET_SIZE_BUDGETS[budget].bytes) {
        budgetEmitted[budget] = true;
        const { bytes, label } = ASSET_SIZE_BUDGETS[budget];
        failures.push(
          assetFailure(
            path,
            "size-budget",
            `total decoded ${label} bytes ${totals[budget]} exceed the ${bytes}-byte budget`,
          ),
        );
      }
    }
    workCount("server-host.asset-base64-decode", decodes);
    workCount("server-host.asset-base64-decode.bytes", decodedBytes);
    workCount("server-host.asset-content-id.bytes", decodedBytes);
    workCount("server-host.admit-preview-asset-cache.hit", assets.length - decodes);
  }
}

function admitPreviewArtifactUntimed(v: VersionArtifact): readonly ArtifactAdmissionFailure[] {
  const failures: ArtifactAdmissionFailure[] = [];

  admitLegacyResidueVehicle(v, failures);
  if (failures.some((failure) => failure.code === "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED"))
    return failures;

  admitAssets(v.assets, failures);
  admitEntities(v, failures);
  admitServerTableEntities(v, failures);
  admitServerCollectionFacts(v, failures);
  admitArgsSchemas(v, failures);
  admitProjectionDescriptors(v, failures);
  admitServerOperations(v, failures);

  return failures;
}

/**
 * Artifact admission refused (KST_PREVIEW_ARTIFACT_INVALID / KST_ARTIFACT_COLLECTIONS_INVALID / KST_ARGS_SCHEMA_INVALID). Thrown by
 * {@link ServerHost.activate} when {@link admitPreviewArtifact} returns any
 * failure. Leaves residue, serving pointer, and `#activeVersion` untouched so
 * a refused swap keeps the already-active version. `code` / `fault` mirror the
 * first failure (every refusal is still on {@link failures}).
 */
export class ArtifactAdmissionError extends Error {
  readonly code: ArtifactAdmissionFailure["code"];
  readonly fault: ArtifactAdmissionFailure["fault"];
  readonly failures: readonly ArtifactAdmissionFailure[];
  constructor(failures: readonly ArtifactAdmissionFailure[]) {
    const first = failures[0];
    super(first?.message ?? `artifact admission refused (${failures.length} failure(s))`);
    this.name = "ArtifactAdmissionError";
    this.code = first?.code ?? "KST_PREVIEW_ARTIFACT_INVALID";
    this.fault = first?.fault ?? "system";
    this.failures = failures;
  }
}
