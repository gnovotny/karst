import { hashCanonicalFieldTupleSync, sha256Hex } from "@karst/crypto";
import { channel } from "node:diagnostics_channel";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ProcessLauncher, RuntimePaths } from "@karst/os";
import { nodeProcessLauncher, nodeRuntimePaths } from "@karst/os/node";
import { createLspTransport, type LspTransport, type LspServerLaunchV1 } from "./lsp-transport";
import { attributeIntrinsicTypeRepairs } from "./intrinsic-type-repair";
import type { OptimisticCheckTargetV1 } from "./optimistic-check-targets";
import {
  INSTALLED_CATALOG_SPECIFIER,
  attributeCatalogDiagnostics,
  authoredTypeReferenceDirectives,
  type ComponentResultTarget,
  type Verdict,
  type VerdictDiagnostic,
  type VerdictPreparationEvent,
} from "./verdict";
import {
  WITNESS_RENDERER_REVISION,
  attributeRenderedWitnessDiagnosticsV1,
  renderWitnessDocumentV1,
  type RenderedWitnessDocumentV1,
} from "./witness-renderer";
import { PROJECT_TYPECHECK_LIBS } from "./project-typecheck-libs";

/** The type checker an installed verdict authority runs. */
export type InstalledTypeCheckerV1 = "strada" | "tsrs";
export const INSTALLED_STRADA_COMPILER_VERSION = "6.0.3" as const;
/** The exact `tsrs` package of the `karst` release and of its host platform package. */
export const INSTALLED_TSRS_VERSION = "0.23.0-ts7.1.0-beta" as const;
/** The TypeScript version the pinned tsrs server reports; it names tsrs's TypeScript base, not tsrs. */
export const INSTALLED_TSRS_COMPILER_VERSION = "7.1.0-beta" as const;
/** Revision of `strada-lsp-server.ts`; it enters the Strada authority identity. */
export const STRADA_LSP_SERVER_REVISION = 1 as const;
const EXPECTED_LSP_NAME = "typescript" as const;
/** Documents whose diagnostic queries one check keeps in flight together. */
const QUERY_BATCH = 16;
const STRADA_LSP_SERVER_BASENAMES: ReadonlySet<string> = new Set([
  "strada-lsp-server.js",
  "strada-lsp-server.ts",
]);

/** Checkout path of the Strada LSP server source. Tests only; releases pass the installed script. */
export function stradaLspServerSourcePath(): string {
  return fileURLToPath(new URL("./strada-lsp-server.ts", import.meta.url));
}
const RESERVED_SOURCE_PREFIX = "__karst_checker__/" as const;
const SOURCE_ROOT = "src" as const;
const CSS_MODULE_DECLARATION_PATH = `${RESERVED_SOURCE_PREFIX}styles.d.ts` as const;
const CSS_MODULE_DECLARATION_SOURCE = 'declare module "*.css" {}\n' as const;
/**
 * Upstream's server-only marker, `import "server-only"`: a module with no exports. Normalization
 * admits only its side-effect form, which names no installed package.
 */
const SERVER_ONLY_DECLARATION_PATH = `${RESERVED_SOURCE_PREFIX}server-only.d.ts` as const;
const SERVER_ONLY_DECLARATION_SOURCE = 'declare module "server-only" {}\n' as const;
/**
 * `process.env` for esm server code, which reads the project `.env` through it. Only
 * `env`, as read-only strings: the checker has no Node types (`types: []`). Declared for every
 * module: interpreted client code refuses the free name `process` (KST_EXECUTION_PROFILE_UNSUPPORTED) and relaxed
 * interpreted server code too (KST_AMBIENT_AUTHORITY_FORBIDDEN); compiled (`"use esm"`) client code has no such check.
 * `const`, not `var`: `globalThis.process` stays a type error, since interpreted admission accepts
 * the `globalThis` root and the browser has no `process`.
 */
const PROCESS_ENV_DECLARATION_PATH = `${RESERVED_SOURCE_PREFIX}process-env.d.ts` as const;
const PROCESS_ENV_DECLARATION_SOURCE =
  "declare const process: { readonly env: Readonly<Record<string, string | undefined>> };\n" as const;
/**
 * `import.meta.env` for every module: only `PUBLIC_` names are declared, so a literal
 * `import.meta.env.SECRET` is a type error (TS2339). Augments the `ImportMeta` that `lib.es5` and
 * `lib.dom` declare (`url`, `resolve` stay typed). A global script like the declarations above:
 * no import or export, which `moduleDetection: "force"` does not change for a `.d.ts` file.
 */
const IMPORT_META_ENV_DECLARATION_PATH = `${RESERVED_SOURCE_PREFIX}import-meta-env.d.ts` as const;
const IMPORT_META_ENV_DECLARATION_SOURCE =
  "interface ImportMetaEnv { readonly [name: `PUBLIC_${string}`]: string | undefined }\ninterface ImportMeta { readonly env: ImportMetaEnv }\n" as const;
/**
 * The generated file-route manifest's type. Constant and non-literal: the
 * page structure never enters it, so adding, removing or renaming a page re-checks only that page
 * and never an importer of `virtual:file-routes`. Projected only under file pages
 * (`routing.pages: "files"`, the authority's `fileRoutes`), where facts resolve
 * `virtual:file-routes` too; otherwise it stays unresolved.
 */
const FILE_ROUTES_DECLARATION_PATH = `${RESERVED_SOURCE_PREFIX}file-routes.d.ts` as const;
const FILE_ROUTES_DECLARATION_SOURCE = [
  'declare module "virtual:file-routes" {',
  '  import type { FileRouteEntry } from "@solidjs/router/fs";',
  "  export const pageRoutes: readonly FileRouteEntry[];",
  "}",
  'declare module "filesystem-routing/flags" {',
  "  export const serverRoutes: boolean;",
  "}",
  "",
].join("\n");
export const INSTALLED_CHECKER_PROJECT_DIALECT_PATH =
  `${RESERVED_SOURCE_PREFIX}project-dialect.d.ts` as const;
const CANDIDATE_COLLECTION_DECLARATION_PATH =
  `${RESERVED_SOURCE_PREFIX}candidate-collections.d.ts` as const;
const WITNESS_HELPER_DIRECTORY = "__karst_checker__" as const;
const candidateTimingChannel = channel("karst.installed.measurement.v1");

/**
 * Revision of the witness renderer and its generated helper vocabulary. A
 * change alters which assertions a target produces, so the project service binds this
 * value into the derivation authority beside the installed checker authority.
 */
export const INSTALLED_CHECKER_WITNESS_RENDERER_REVISION = WITNESS_RENDERER_REVISION;

export interface InstalledCheckerProjectDialectV1 {
  readonly path: typeof INSTALLED_CHECKER_PROJECT_DIALECT_PATH;
  readonly source: string;
  readonly sourceSha256: `sha256:${string}`;
}

export function installedCheckerProjectDialectV1(source: string): InstalledCheckerProjectDialectV1 {
  return Object.freeze({
    path: INSTALLED_CHECKER_PROJECT_DIALECT_PATH,
    source,
    sourceSha256: sha256Bytes(source),
  });
}

interface InstalledLspAuthorityCommonV1 {
  readonly revision: 2;
  readonly protocol: "lsp-stdio-v1";
  readonly compilerName: typeof EXPECTED_LSP_NAME;
  /**
   * The directory holding the project's `node_modules`. The checker's workdir links its own
   * `node_modules` there, so the compiler resolves every declaration from the installed tree and
   * nothing is copied.
   */
  readonly installedRoot: string;
  /** The project's dependency identity; it names every installed file. */
  readonly dependencyIdentity: `b3:${string}`;
  /**
   * Names the compiler, its standard library and the release declarations (Solid, `karst`): the
   * release digest, or the dependency identity from a source checkout.
   */
  readonly compilerIdentity: string;
  /** The admission configuration selects file pages: the checker declares `virtual:file-routes`. */
  readonly fileRoutes: boolean;
  readonly projectDialect: InstalledCheckerProjectDialectV1;
}

export type InstalledCheckerAuthorityV1 =
  | (InstalledLspAuthorityCommonV1 & {
      readonly checker: "strada";
      /** `strada-lsp-server.js` in a release, `strada-lsp-server.ts` from a checkout. */
      readonly executableFile: string;
      /** The `typescript@6.0.3` package directory: its `package.json` and `lib/`. */
      readonly compilerDirectory: string;
      readonly compilerVersion: typeof INSTALLED_STRADA_COMPILER_VERSION;
      readonly serverRevision: typeof STRADA_LSP_SERVER_REVISION;
    })
  | (InstalledLspAuthorityCommonV1 & {
      readonly checker: "tsrs";
      /** The native `tsrs` executable of the host's `@tsrs/<platform>` package. */
      readonly executableFile: string;
      readonly tsrsVersion: typeof INSTALLED_TSRS_VERSION;
      readonly compilerVersion: typeof INSTALLED_TSRS_COMPILER_VERSION;
    });

export interface InstalledCheckerSourceDocumentV1 {
  readonly path: string;
  readonly source: string;
  readonly sourceSha256: `sha256:${string}`;
  /** Exact normalized component targets owned by this path. */
  readonly componentTargets: readonly ComponentResultTarget[];
  /** Exact optimistic check targets owned by this path; absent means none. */
  readonly optimisticTargets?: readonly OptimisticCheckTargetV1[];
}

export type InstalledCheckerSourceManifestIdV1 = `sm1_b3:${string}`;

export type InstalledCheckerSourceChangeV1 =
  | Readonly<{
      kind: "created" | "changed";
      path: string;
      source: string;
      sourceSha256: `sha256:${string}`;
      componentTargets: readonly ComponentResultTarget[];
      optimisticTargets?: readonly OptimisticCheckTargetV1[];
    }>
  | Readonly<{ kind: "deleted"; path: string }>;

export type InstalledCheckerInvalidationV1 =
  | Readonly<{
      /** Authenticated before/current reverse-dependency closure supplied by the gate owner. */
      kind: "affected";
      paths: readonly string[];
    }>
  | Readonly<{
      /** Global/ambient/module-augmentation changes query every compiler-current authored path. */
      kind: "complete";
    }>;

export interface InstalledCheckerWorkV1 {
  readonly sourceHashesStarted: number;
  readonly sourceHashesCompleted: number;
  readonly sourceBytesHashed: number;
  readonly typeReferenceParsesStarted: number;
  readonly typeReferenceParsesCompleted: number;
  readonly typeReferenceDirectivesRead: number;
  readonly sourcePreflightRefusals: number;
  readonly componentWitnessPreparationsStarted: number;
  readonly componentWitnessPreparationsCompleted: number;
  readonly componentWitnessIdentityHashesCompleted: number;
  readonly componentWitnessIdentityBytesHashed: number;
  readonly componentWitnessParsesCompleted: number;
  readonly componentWitnessScansStarted: number;
  readonly componentWitnessScansCompleted: number;
  readonly documentsCreated: number;
  readonly documentsChanged: number;
  readonly documentsDeleted: number;
  readonly documentBytesWritten: number;
  readonly lspRequestsStarted: number;
  readonly lspRequestsCompleted: number;
  readonly diagnosticQueriesStarted: number;
  readonly diagnosticQueriesCompleted: number;
  readonly componentWitnessQueriesCompleted: number;
  readonly diagnosticItemsReceived: number;
  readonly diagnosticVerdictItemsRetained: number;
  readonly compilerSnapshotClonesReported: number;
  readonly compilerProgramUpdatesReported: number;
  readonly compilerConfigRootReloadsReported: number;
  readonly compilerProjectRostersReported: number;
  readonly compilerProjectFilesReported: number;
  readonly compilerFileRequestsReported: number;
  /** TS7 LSP does not currently report exact source-read cardinality. Never interpret null as zero. */
  readonly compilerSourceReadsReported: number | null;
  /** TS7 LSP does not currently report exact parse cardinality. Never interpret null as zero. */
  readonly compilerParsesReported: number | null;
  /** Diagnostic requests are counted above; TS7 does not report internal checked-file cardinality. */
  readonly compilerFilesCheckedReported: number | null;
}

export interface InstalledCheckerStartupWorkV1 {
  readonly configurationFilesStarted: number;
  readonly configurationFilesCompleted: number;
  readonly configurationBytesWritten: number;
  readonly processesStarted: number;
  readonly initializeRequestsStarted: number;
  readonly initializeRequestsCompleted: number;
  readonly compilerSnapshotClonesReported: number;
  readonly compilerProgramUpdatesReported: number;
  readonly compilerConfigRootReloadsReported: number;
  readonly compilerProjectRostersReported: number;
  readonly compilerProjectFilesReported: number;
  readonly compilerFileRequestsReported: number;
}

export type InstalledCheckerBackendCreationAttemptV1 =
  | Readonly<{
      kind: "ready";
      backend: InstalledCheckerVerdictBackendV1;
      work: InstalledCheckerStartupWorkV1;
    }>
  | Readonly<{
      kind: "held";
      diagnostics: readonly VerdictDiagnostic[];
      work: InstalledCheckerStartupWorkV1;
    }>;

export interface InstalledCheckerVerdictProofV1 {
  readonly revision: 1;
  readonly authorityId: `b3:${string}`;
  readonly sourceManifestId: InstalledCheckerSourceManifestIdV1;
  readonly queriedPaths: readonly string[];
  readonly invalidationKind: InstalledCheckerInvalidationV1["kind"];
  /**
   * `checked`: the compiler ran the queried paths' diagnostics. `adopted`: it loaded the documents
   * and ran none, trusting the verdict accepted history records for them.
   */
  readonly verdict: "checked" | "adopted";
  readonly ok: boolean;
  readonly collectionDeclarationSha256?: `sha256:${string}`;
}

export interface InstalledCheckerProofAuthorityV1 {
  readonly authority: InstalledCheckerAuthorityV1;
  readonly sourceManifestId: InstalledCheckerSourceManifestIdV1;
  readonly basisSourceManifestId?: InstalledCheckerSourceManifestIdV1;
  readonly queriedPaths: readonly string[];
  readonly invalidationKind: InstalledCheckerInvalidationV1["kind"];
  /** Cold: complete source roster. Warm: exact touched and queried source facts only. */
  readonly sourceObservations: readonly InstalledCheckerSourceObservationV1[];
  readonly targetObservations: readonly InstalledCheckerTargetObservationV1[];
  readonly diagnostics: readonly VerdictDiagnostic[];
  readonly collectionDeclarationSha256?: `sha256:${string}`;
}

export type InstalledCheckerSourceObservationV1 =
  | Readonly<{ path: string; kind: "present"; sourceSha256: `sha256:${string}` }>
  | Readonly<{ path: string; kind: "absent" }>;

export interface InstalledCheckerTargetObservationV1 {
  readonly path: string;
  readonly componentTargets: readonly ComponentResultTarget[];
  /** Exact validated optimistic target records, including an explicit empty roster. */
  readonly optimisticTargets: readonly OptimisticCheckTargetV1[];
}

export type InstalledCheckerCheckAttemptV1 =
  | Readonly<{
      kind: "checked";
      candidate: InstalledCheckerVerdictProofV1;
      verdict: Verdict;
      work: InstalledCheckerWorkV1;
    }>
  | Readonly<{
      kind: "held";
      diagnostics: readonly VerdictDiagnostic[];
      work: InstalledCheckerWorkV1;
    }>;

export type InstalledCheckerSettlementAttemptV1 =
  | Readonly<{ kind: "settled"; work: InstalledCheckerWorkV1 }>
  | Readonly<{
      kind: "held";
      diagnostics: readonly VerdictDiagnostic[];
      work: InstalledCheckerWorkV1;
    }>;

type InstalledCheckerOpeningInputV1 = Readonly<{
  sourceManifestId: InstalledCheckerSourceManifestIdV1;
  documents: readonly InstalledCheckerSourceDocumentV1[];
  collectionDeclaration?: Readonly<{ source: string; sourceSha256: `sha256:${string}` }>;
  /** Called once the documents are written and the first diagnostic queries are sent. */
  onSent?: () => void;
}>;

export interface InstalledCheckerVerdictBackendV1 {
  readonly authorityId: `b3:${string}`;
  /** Installs the complete roster and checks every document. */
  open(
    input: InstalledCheckerOpeningInputV1,
    signal?: AbortSignal,
  ): Promise<InstalledCheckerCheckAttemptV1>;
  /**
   * Installs the complete roster as `open` does and runs no document diagnostics: the candidate is
   * an `adopted` proof with a passing verdict. A document that fails preflight holds. One
   * diagnostic request on a generated declaration builds the compiler's program, so the first
   * successor check does not.
   */
  adopt(
    input: InstalledCheckerOpeningInputV1,
    signal?: AbortSignal,
  ): Promise<InstalledCheckerCheckAttemptV1>;
  /**
   * `basis`: the accepted proof, or the pending one when its verdict is ok. A successor of the
   * pending candidate supersedes it: it can no longer be settled, and the chain settles as one.
   */
  prepare(
    input: Readonly<{
      basis: InstalledCheckerVerdictProofV1;
      sourceManifestId: InstalledCheckerSourceManifestIdV1;
      changes: readonly InstalledCheckerSourceChangeV1[];
      invalidation: InstalledCheckerInvalidationV1;
      collectionDeclaration?: Readonly<{ source: string; sourceSha256: `sha256:${string}` }>;
      /** Gate-owned fill decision; applies only to its exact created source in affected checks. */
      coveredNewModule?: (path: string, source: string) => boolean;
      /** Called once the documents are written and the first diagnostic queries are sent. */
      onSent?: () => void;
    }>,
    signal?: AbortSignal,
  ): Promise<InstalledCheckerCheckAttemptV1>;
  settle(
    candidate: InstalledCheckerVerdictProofV1,
    disposition: "accepted" | "abandoned",
    signal?: AbortSignal,
  ): Promise<InstalledCheckerSettlementAttemptV1>;
  close(): Promise<void>;
  readonly closed: boolean;
}

interface DocumentState {
  readonly path: string;
  readonly source: string;
  readonly sourceSha256: `sha256:${string}`;
  readonly componentTargets: readonly ComponentResultTarget[];
  readonly optimisticTargets: readonly OptimisticCheckTargetV1[];
  readonly renderedSource: string;
  readonly witness?: RenderedWitnessDocumentV1;
  readonly helperRelativePath?: string;
  readonly helperSource?: string;
  readonly preflightDiagnostics: readonly VerdictDiagnostic[];
}

interface ProofRecord {
  readonly backend: object;
  readonly generation: number;
  readonly authority: InstalledCheckerAuthorityV1;
  readonly sourceManifestId: InstalledCheckerSourceManifestIdV1;
  readonly basisSourceManifestId?: InstalledCheckerSourceManifestIdV1;
  readonly queriedPaths: readonly string[];
  readonly invalidationKind: InstalledCheckerInvalidationV1["kind"];
  readonly sourceObservations: readonly InstalledCheckerSourceObservationV1[];
  readonly targetObservations: readonly InstalledCheckerTargetObservationV1[];
  readonly diagnostics: readonly VerdictDiagnostic[];
  readonly verdictOk: boolean;
  readonly collectionDeclarationSha256?: `sha256:${string}`;
}

const proofAuthority = new WeakMap<InstalledCheckerVerdictProofV1, ProofRecord>();

export function installedCheckerVerdictProofAuthorityV1(
  proof: InstalledCheckerVerdictProofV1,
): InstalledCheckerProofAuthorityV1 | undefined {
  const record = proofAuthority.get(proof);
  if (record === undefined) return undefined;
  return Object.freeze({
    authority: record.authority,
    sourceManifestId: record.sourceManifestId,
    ...(record.basisSourceManifestId === undefined
      ? {}
      : { basisSourceManifestId: record.basisSourceManifestId }),
    queriedPaths: record.queriedPaths,
    invalidationKind: record.invalidationKind,
    sourceObservations: record.sourceObservations,
    targetObservations: record.targetObservations,
    diagnostics: record.diagnostics,
    ...(record.collectionDeclarationSha256 === undefined
      ? {}
      : {
          collectionDeclarationSha256: record.collectionDeclarationSha256,
        }),
  });
}

type ReportedWorkKey = Exclude<
  keyof InstalledCheckerWorkV1,
  "compilerSourceReadsReported" | "compilerParsesReported" | "compilerFilesCheckedReported"
>;
type MutableWork = {
  -readonly [K in ReportedWorkKey]: InstalledCheckerWorkV1[K];
};

type MutableStartupWork = {
  -readonly [K in keyof InstalledCheckerStartupWorkV1]: InstalledCheckerStartupWorkV1[K];
};

function emptyWork(): MutableWork {
  return {
    sourceHashesStarted: 0,
    sourceHashesCompleted: 0,
    sourceBytesHashed: 0,
    typeReferenceParsesStarted: 0,
    typeReferenceParsesCompleted: 0,
    typeReferenceDirectivesRead: 0,
    sourcePreflightRefusals: 0,
    componentWitnessPreparationsStarted: 0,
    componentWitnessPreparationsCompleted: 0,
    componentWitnessIdentityHashesCompleted: 0,
    componentWitnessIdentityBytesHashed: 0,
    componentWitnessParsesCompleted: 0,
    componentWitnessScansStarted: 0,
    componentWitnessScansCompleted: 0,
    documentsCreated: 0,
    documentsChanged: 0,
    documentsDeleted: 0,
    documentBytesWritten: 0,
    lspRequestsStarted: 0,
    lspRequestsCompleted: 0,
    diagnosticQueriesStarted: 0,
    diagnosticQueriesCompleted: 0,
    componentWitnessQueriesCompleted: 0,
    diagnosticItemsReceived: 0,
    diagnosticVerdictItemsRetained: 0,
    compilerSnapshotClonesReported: 0,
    compilerProgramUpdatesReported: 0,
    compilerConfigRootReloadsReported: 0,
    compilerProjectRostersReported: 0,
    compilerProjectFilesReported: 0,
    compilerFileRequestsReported: 0,
  };
}

function emptyStartupWork(): MutableStartupWork {
  return {
    configurationFilesStarted: 0,
    configurationFilesCompleted: 0,
    configurationBytesWritten: 0,
    processesStarted: 0,
    initializeRequestsStarted: 0,
    initializeRequestsCompleted: 0,
    compilerSnapshotClonesReported: 0,
    compilerProgramUpdatesReported: 0,
    compilerConfigRootReloadsReported: 0,
    compilerProjectRostersReported: 0,
    compilerProjectFilesReported: 0,
    compilerFileRequestsReported: 0,
  };
}

function finishStartupWork(work: MutableStartupWork): InstalledCheckerStartupWorkV1 {
  return Object.freeze({ ...work });
}

function finishWork(work: MutableWork): InstalledCheckerWorkV1 {
  return Object.freeze({
    ...work,
    compilerSourceReadsReported: null,
    compilerParsesReported: null,
    compilerFilesCheckedReported: null,
  });
}

function systemDiagnostic(message: string): VerdictDiagnostic {
  return Object.freeze({
    code: "KST_TYPE_CHECKER_FAILED",
    fault: "system",
    tsCode: 0,
    message,
    repair: Object.freeze({
      id: "fix-verdict-lane-config",
      params: Object.freeze({ tsCode: 0 }),
    }),
  });
}

function typeReferenceDiagnostic(path: string, specifier: string): VerdictDiagnostic {
  return Object.freeze({
    code: "KST_TYPE_ERROR",
    fault: "user",
    file: path,
    tsCode: 0,
    message: `authored type reference ${JSON.stringify(specifier)} in ${path} is not supported`,
    repair: Object.freeze({
      id: "resolve-type-error",
      params: Object.freeze({ tsCode: 0 }),
    }),
  });
}

function sha256Bytes(bytes: string | Uint8Array): `sha256:${string}` {
  return `sha256:${sha256Hex(bytes)}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, member]) => `${JSON.stringify(key)}:${stableJson(member)}`)
    .join(",")}}`;
}

function safeSourcePath(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\0") &&
    !path.includes("\\") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
    !path.startsWith(RESERVED_SOURCE_PREFIX) &&
    /\.[cm]?[jt]sx?$/u.test(path)
  );
}

function requireSortedUniquePaths(paths: readonly string[], label: string): readonly string[] {
  let previous = "";
  return Object.freeze(
    paths.map((path) => {
      if (!safeSourcePath(path) || path <= previous) {
        throw new Error(`${label} paths must be safe, unique, and sorted`);
      }
      previous = path;
      return path;
    }),
  );
}

function checkerLabel(authority: InstalledCheckerAuthorityV1): "Strada" | "tsrs" {
  return authority.checker === "strada" ? "Strada" : "tsrs";
}

/**
 * Shape checks only: installed files are trusted and the dependency
 * identity names them, so nothing under `node_modules` is read or hashed here.
 */
function validateAuthority(input: InstalledCheckerAuthorityV1): InstalledCheckerAuthorityV1 {
  if (
    input.revision !== 2 ||
    input.protocol !== "lsp-stdio-v1" ||
    input.compilerName !== EXPECTED_LSP_NAME ||
    typeof input.dependencyIdentity !== "string" ||
    !/^b3:[0-9a-z]+$/u.test(input.dependencyIdentity) ||
    typeof input.compilerIdentity !== "string" ||
    input.compilerIdentity === "" ||
    typeof input.fileRoutes !== "boolean" ||
    (input.checker === "strada"
      ? input.compilerVersion !== INSTALLED_STRADA_COMPILER_VERSION ||
        input.serverRevision !== STRADA_LSP_SERVER_REVISION
      : input.checker !== "tsrs" ||
        input.tsrsVersion !== INSTALLED_TSRS_VERSION ||
        input.compilerVersion !== INSTALLED_TSRS_COMPILER_VERSION)
  )
    throw new Error("verdict: installed type checker LSP authority is invalid");
  if (
    !isAbsolute(input.executableFile) ||
    (input.checker === "strada"
      ? !STRADA_LSP_SERVER_BASENAMES.has(basename(input.executableFile)) ||
        !isAbsolute(input.compilerDirectory)
      : basename(input.executableFile) !== "tsrs")
  )
    throw new Error(`verdict: installed ${checkerLabel(input)} executable is invalid`);
  if (!isAbsolute(input.installedRoot) || !existsSync(join(input.installedRoot, "node_modules"))) {
    throw new Error("verdict: the installed tree is absent");
  }
  if (
    input.projectDialect.path !== INSTALLED_CHECKER_PROJECT_DIALECT_PATH ||
    sha256Bytes(input.projectDialect.source) !== input.projectDialect.sourceSha256
  )
    throw new Error("verdict: project dialect declaration identity changed");
  return Object.freeze({
    ...input,
    projectDialect: Object.freeze({ ...input.projectDialect }),
  });
}

/**
 * The checker's fixed compiler options. `noImplicitAny` is on so inference matches `tsc --strict`
 * (an evolving `const xs = []`, an auto-typed `let x;`); the diagnostics it adds are dropped
 * (`IMPLICIT_ANY_TS_CODES`), so an implicit `any` is still not an error.
 */
const CHECKER_COMPILER_OPTIONS = Object.freeze({
  strict: true,
  noImplicitAny: true,
  noEmit: true,
  skipLibCheck: true,
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  moduleDetection: "force",
  allowImportingTsExtensions: true,
  jsx: "preserve",
  jsxImportSource: "@solidjs/web",
  lib: Object.freeze([...PROJECT_TYPECHECK_LIBS]),
  types: Object.freeze([]),
});

/**
 * The codes TypeScript 6.0.3's checker reports as errors only under `noImplicitAny`; each site
 * types the value `any`, as it does with the flag off. Excluded: 7009 (`new` on a non-constructor;
 * with the flag off TS2350 or TS2679 refuses instead), 7014 (reported without the flag), 7041
 * (`noImplicitThis`), and the shared codes 2339, 2551 and 2576 the flag adds on element access to
 * a missing property. A code missing here refuses; it never accepts. The set enters the authority
 * identity, so changing it re-derives restored checker state. Exported for tests only.
 */
export const IMPLICIT_ANY_TS_CODES: ReadonlySet<number> = new Set([
  2602, 7005, 7006, 7008, 7010, 7011, 7012, 7013, 7015, 7016, 7017, 7018, 7019, 7020, 7022, 7023,
  7024, 7025, 7026, 7031, 7032, 7033, 7034, 7039, 7051, 7052, 7053, 7055, 7057,
]);

function parserCompilerAuthorityIdentity(authority: InstalledCheckerAuthorityV1) {
  return {
    revision: authority.revision,
    checker: authority.checker,
    ...(authority.checker === "strada" ? { serverRevision: authority.serverRevision } : {}),
    ...(authority.checker === "tsrs" ? { tsrsVersion: authority.tsrsVersion } : {}),
    compilerIdentity: authority.compilerIdentity,
    protocol: authority.protocol,
    compilerName: authority.compilerName,
    compilerVersion: authority.compilerVersion,
    compilerOptions: CHECKER_COMPILER_OPTIONS,
    implicitAnyTsCodes: [...IMPLICIT_ANY_TS_CODES].sort((left, right) => left - right),
    cssModuleDeclaration: {
      path: CSS_MODULE_DECLARATION_PATH,
      source: CSS_MODULE_DECLARATION_SOURCE,
    },
    serverOnlyDeclaration: {
      path: SERVER_ONLY_DECLARATION_PATH,
      source: SERVER_ONLY_DECLARATION_SOURCE,
    },
    processEnvDeclaration: {
      path: PROCESS_ENV_DECLARATION_PATH,
      source: PROCESS_ENV_DECLARATION_SOURCE,
    },
    importMetaEnvDeclaration: {
      path: IMPORT_META_ENV_DECLARATION_PATH,
      source: IMPORT_META_ENV_DECLARATION_SOURCE,
    },
    ...(authority.fileRoutes
      ? {
          fileRoutesDeclaration: {
            path: FILE_ROUTES_DECLARATION_PATH,
            source: FILE_ROUTES_DECLARATION_SOURCE,
          },
        }
      : {}),
    projectDialect: {
      path: authority.projectDialect.path,
      sourceSha256: authority.projectDialect.sourceSha256,
    },
  };
}

function authorityIdentityBytes(authority: InstalledCheckerAuthorityV1): string {
  return stableJson({
    ...parserCompilerAuthorityIdentity(authority),
    dependencyIdentity: authority.dependencyIdentity,
  });
}

const AUTHORITY_ID_DOMAIN = "installed-checker-authority-v4";
const PARSER_COMPILER_AUTHORITY_ID_DOMAIN = "installed-checker-parser-compiler-v1";

/** Stable compiler/stdlib/Solid identity, excluding the project's other packages. */
export function installedCheckerParserCompilerAuthorityIdV1(
  authority: InstalledCheckerAuthorityV1,
): `b3:${string}` {
  return hashCanonicalFieldTupleSync(PARSER_COMPILER_AUTHORITY_ID_DOMAIN, [
    stableJson(parserCompilerAuthorityIdentity(authority)),
  ]) as `b3:${string}`;
}

export interface InstalledCheckerAuthorityDescriptorV1 {
  readonly name: "installed-checker-lsp-authority";
  readonly version: "3";
  readonly authorityId: `b3:${string}`;
  /** A fresh copy of the exact content-only authority descriptor bytes. */
  readonly bytes: Uint8Array;
}

/** Canonical content descriptor used by the independent derivation-context binding. */
export function installedCheckerAuthorityDescriptorV1(
  authority: InstalledCheckerAuthorityV1,
): InstalledCheckerAuthorityDescriptorV1 {
  const text = authorityIdentityBytes(authority);
  const retained = new TextEncoder().encode(text);
  const authorityId = hashCanonicalFieldTupleSync(AUTHORITY_ID_DOMAIN, [text]) as `b3:${string}`;
  return Object.freeze({
    name: "installed-checker-lsp-authority",
    version: "3",
    authorityId,
    get bytes() {
      return Uint8Array.from(retained);
    },
  });
}

/** Canonical identity used by the project service's independent derivation-context binding. */
export function installedCheckerAuthorityIdV1(
  authority: InstalledCheckerAuthorityV1,
): `b3:${string}` {
  return installedCheckerAuthorityDescriptorV1(authority).authorityId;
}

function writeConfigurationFile(
  destination: string,
  source: string,
  work: MutableStartupWork,
): void {
  work.configurationFilesStarted += 1;
  const bytes = Buffer.from(source);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
  work.configurationBytesWritten += bytes.byteLength;
  work.configurationFilesCompleted += 1;
}

const URL_IMPORT_DECLARATION_PATH = `${RESERVED_SOURCE_PREFIX}url-imports.d.ts` as const;

/**
 * The vendored URL imports under `installedRoot`: each URL with types maps
 * to its vendored declarations, and each URL without them is a shorthand ambient module, typed
 * `any`. The dependency identity names the vendor lock, so a backend never outlives it.
 */
function vendoredUrlTypes(installedRoot: string): {
  readonly paths: Record<string, string[]>;
  readonly untyped: string[];
} {
  const vendor = join(installedRoot, ".karst", "vendor");
  const lock = join(vendor, "lock.json");
  if (!existsSync(lock)) return { paths: {}, untyped: [] };
  const modules =
    (
      JSON.parse(readFileSync(lock, "utf8")) as {
        modules?: Record<string, { path?: unknown; types?: unknown }>;
      }
    ).modules ?? {};
  const paths: Record<string, string[]> = {};
  const untyped: string[] = [];
  for (const url of Object.keys(modules).sort()) {
    const row = modules[url]!;
    if (typeof row.path !== "string" || row.path.endsWith(".d.ts")) continue;
    if (typeof row.types === "string") paths[url] = [join(vendor, ...row.types.split("/"))];
    else untyped.push(url);
  }
  return { paths, untyped };
}

function tsconfig(paths: Readonly<Record<string, string[]>> = {}): string {
  return JSON.stringify(
    {
      compilerOptions: {
        ...(Object.keys(paths).length === 0 ? {} : { paths }),
        ...CHECKER_COMPILER_OPTIONS,
      },
      include: [`${SOURCE_ROOT}/**/*`],
    },
    null,
    2,
  );
}

function sourceAbsolute(workdir: string, path: string): string {
  return join(workdir, SOURCE_ROOT, ...path.split("/"));
}

function prepareDocument(
  path: string,
  source: string,
  sourceSha256: `sha256:${string}`,
  targetsInput: readonly ComponentResultTarget[],
  optimisticInput: readonly OptimisticCheckTargetV1[] | undefined,
  work: MutableWork,
): DocumentState {
  if (!safeSourcePath(path)) throw new Error("verdict: source path is invalid");
  work.sourceHashesStarted += 1;
  work.sourceBytesHashed += Buffer.byteLength(source);
  if (sha256Bytes(source) !== sourceSha256) {
    throw new Error("verdict: source content identity changed");
  }
  work.sourceHashesCompleted += 1;
  const observe = (event: VerdictPreparationEvent): void => {
    if (event.kind === "witness-identity-hashed") {
      work.componentWitnessIdentityHashesCompleted += 1;
      work.componentWitnessIdentityBytesHashed += event.bytes;
    } else if (event.kind === "source-scan-started") {
      work.componentWitnessScansStarted += 1;
    } else if (event.kind === "source-scan-completed") {
      work.componentWitnessScansCompleted += 1;
    } else if (event.purpose === "type-reference-directive") {
      work.typeReferenceParsesCompleted += 1;
    } else {
      work.componentWitnessParsesCompleted += 1;
    }
  };
  work.typeReferenceParsesStarted += 1;
  const typeReferences = authoredTypeReferenceDirectives(path, source, observe);
  work.typeReferenceDirectivesRead += typeReferences.length;
  const preflightDiagnostics = Object.freeze(
    typeReferences.map((directive) => typeReferenceDiagnostic(directive.path, directive.specifier)),
  );
  work.sourcePreflightRefusals += preflightDiagnostics.length;
  work.componentWitnessPreparationsStarted += 1;
  // One renderer owns every generated fragment: component-result and
  // optimistic checks share one edit map against the authored coordinates.
  const witness = renderWitnessDocumentV1(
    {
      path,
      source,
      // The renderer owns component and optimistic target validation alike.
      componentTargets: targetsInput,
      optimisticTargets: optimisticInput ?? [],
      helperDirectory: WITNESS_HELPER_DIRECTORY,
    },
    observe,
  );
  work.componentWitnessPreparationsCompleted += 1;
  const { componentTargets, optimisticTargets, renderedSource } = witness;
  if (witness.helper === undefined) {
    return Object.freeze({
      path,
      source,
      sourceSha256,
      componentTargets,
      optimisticTargets,
      renderedSource,
      preflightDiagnostics,
    });
  }
  return Object.freeze({
    path,
    source,
    sourceSha256,
    componentTargets,
    optimisticTargets,
    renderedSource,
    witness,
    helperRelativePath: witness.helper.path,
    helperSource: witness.helper.source,
    preflightDiagnostics,
  });
}

type MutableCompilerLogWork = Pick<
  MutableWork,
  | "compilerSnapshotClonesReported"
  | "compilerProgramUpdatesReported"
  | "compilerConfigRootReloadsReported"
  | "compilerProjectRostersReported"
  | "compilerProjectFilesReported"
  | "compilerFileRequestsReported"
>;

function accumulateCompilerLogs(work: MutableCompilerLogWork, logs: readonly string[]): void {
  for (const log of logs) {
    work.compilerSnapshotClonesReported += (
      log.match(/======== Cloning snapshot \d+ ========/gu) ?? []
    ).length;
    work.compilerProgramUpdatesReported += (
      log.match(/Program update for .+ completed in /gu) ?? []
    ).length;
    work.compilerConfigRootReloadsReported += (
      log.match(/Reloading file names for config:/gu) ?? []
    ).length;
    work.compilerFileRequestsReported += (
      log.match(/(?:^|\n)\s*DidRequestFile(?:\n|$)/gu) ?? []
    ).length;
    for (const match of log.matchAll(/(?:^|\n)Project '.+'\n\s*Files \((\d+)\)/gu)) {
      work.compilerProjectRostersReported += 1;
      work.compilerProjectFilesReported += Number(match[1]);
    }
  }
}

function assignability(message: string): { readonly actual?: string; readonly expected?: string } {
  // LSP includes indented compiler details after the assignability headline.
  const match =
    /^(?:Argument of type|Type) '(.*)' is not assignable to (?:parameter of )?type '(.*)'\.$/u.exec(
      message.split("\n", 1)[0]!,
    );
  return match === null ? {} : { actual: match[1]!, expected: match[2]! };
}

/** Link components of other routers that this `@solidjs/router` lacks: an ordinary `<a>` replaces them. */
const ROUTER_LINK_COMPONENTS: ReadonlySet<string> = new Set(["A", "Link", "NavLink"]);

/** The checker's message, plus a one-line hint for a missing Router link component export. */
function hintedMessage(code: number, message: string): string {
  if (code !== 2305 && code !== 2724) return message;
  const member =
    /^(?:Module )?'"@solidjs\/router"' has no exported member (?:named )?'([^']+)'/u.exec(
      message,
    )?.[1];
  return member === undefined || !ROUTER_LINK_COMPONENTS.has(member)
    ? message
    : `${message} Hint: this Router has no ${member} component: write <a href="/path">…</a>; the Router handles same-origin links.`;
}

interface LspDiagnostic {
  readonly range?: {
    readonly start?: { readonly line?: unknown; readonly character?: unknown };
  };
  readonly code?: unknown;
  readonly message?: unknown;
  readonly severity?: unknown;
}

function diagnosticFromLsp(label: string, path: string, input: LspDiagnostic): VerdictDiagnostic {
  const line = input.range?.start?.line;
  const character = input.range?.start?.character;
  if (
    typeof input.code !== "number" ||
    typeof input.message !== "string" ||
    typeof line !== "number" ||
    typeof character !== "number"
  )
    throw new Error(`verdict: ${label} LSP diagnostic changed shape`);
  return Object.freeze({
    code: "KST_TYPE_ERROR",
    fault: "user",
    file: path,
    line: line + 1,
    col: character + 1,
    tsCode: input.code,
    message: hintedMessage(input.code, input.message),
    ...assignability(input.message),
    repair: Object.freeze({
      id: "resolve-type-error",
      params: Object.freeze({ tsCode: input.code }),
    }),
  });
}

function responseItems(label: string, response: unknown): readonly LspDiagnostic[] {
  if (response === null || typeof response !== "object" || Array.isArray(response)) {
    throw new Error(`verdict: ${label} LSP diagnostic response changed shape`);
  }
  const row = response as {
    readonly kind?: unknown;
    readonly items?: unknown;
    readonly relatedDocuments?: unknown;
  };
  if (row.kind !== "full" || !Array.isArray(row.items)) {
    throw new Error(`verdict: ${label} LSP diagnostic response was not complete`);
  }
  if (row.relatedDocuments !== undefined) {
    throw new Error(`verdict: ${label} LSP returned unrequested related diagnostics`);
  }
  const items = row.items as readonly LspDiagnostic[];
  for (const item of items) {
    if (typeof item.severity !== "number") {
      throw new Error(`verdict: ${label} LSP diagnostic severity changed shape`);
    }
  }
  return items;
}

function freezeVerdict(diagnostics: readonly VerdictDiagnostic[], durationMs: number): Verdict {
  const frozenDiagnostics = Object.freeze([...diagnostics]) as unknown as VerdictDiagnostic[];
  return Object.freeze({
    ok: diagnostics.length === 0,
    diagnostics: frozenDiagnostics,
    durationMs,
  });
}

function lspServerLaunch(authority: InstalledCheckerAuthorityV1): LspServerLaunchV1 {
  if (authority.checker === "strada") {
    return {
      program: { kind: "runtime-script", path: authority.executableFile },
      args: ["--compiler-directory", authority.compilerDirectory],
      label: "Strada LSP",
    };
  }
  // tsrs serves the tsgo LSP.
  return {
    program: { kind: "executable", path: authority.executableFile },
    args: ["--lsp", "--stdio"],
    label: "tsrs LSP",
  };
}

/**
 * Every configured standard library and every library it reaches through `/// <reference lib>`,
 * as missing files in the tsrs library directory beside its executable.
 */
function missingTsrsLibraries(executableFile: string): string[] {
  const libDirectory = dirname(executableFile);
  const missing: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string, referencedBy: string | undefined): void => {
    const file = join(libDirectory, `lib.${name.toLowerCase()}.d.ts`);
    if (seen.has(file)) return;
    seen.add(file);
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      missing.push(
        referencedBy === undefined
          ? `${file} named by the lib option is not installed`
          : `${file} referenced by ${referencedBy} is not installed`,
      );
      return;
    }
    for (const match of source.matchAll(
      /^\/\/\/\s*<reference\s+lib\s*=\s*["']([^"']+)["']\s*\/>/gmu,
    )) {
      visit(match[1]!, file);
    }
  };
  for (const name of PROJECT_TYPECHECK_LIBS) visit(name, undefined);
  return missing;
}

/**
 * tsrs reports no program-wide error over pull diagnostics, so the backend runs the compiler once
 * over the configuration before serving: any option, configuration or global error is reported.
 */
async function tsrsProgramWideErrors(
  executableFile: string,
  workdir: string,
  work: MutableStartupWork,
  launcher: ProcessLauncher = nodeProcessLauncher,
): Promise<string[]> {
  work.processesStarted += 1;
  const child = launcher.launch({
    program: { kind: "executable", path: executableFile },
    args: ["-p", join(workdir, "tsconfig.json"), "--noEmit", "--pretty", "false"],
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    cwd: workdir,
  });
  let output = "";
  // The exit can be observed before the pipes drain; the output is read only once both closed.
  const drained = [child.stdout, child.stderr].map((stream) =>
    stream === undefined
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          stream.on("data", (chunk: Buffer) => {
            output += chunk.toString("utf8");
          });
          stream.once("close", resolve);
          stream.once("error", () => resolve());
        }),
  );
  const [exit] = await Promise.all([child.exit, ...drained]);
  if (exit.error !== undefined)
    throw new Error(`verdict: tsrs configuration check failed: ${exit.error.message}`);
  if (exit.code === 0) return [];
  const lines = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.length === 0 ? [`tsrs exited with ${String(exit.code ?? exit.signal)}`] : lines;
}

interface StartedCheckerBackend {
  readonly authority: InstalledCheckerAuthorityV1;
  readonly exactAuthorityId: `b3:${string}`;
  readonly workdir: string;
  readonly transport: LspTransport;
}

/** tsrs configurations whose program-wide check passed in this process. */
const CLEAN_TSRS_CONFIGURATIONS = new Set<string>();

async function startCheckerBackend(
  input: InstalledCheckerAuthorityV1,
  work: MutableStartupWork,
  paths: RuntimePaths = nodeRuntimePaths,
  launcher?: ProcessLauncher,
): Promise<StartedCheckerBackend> {
  let workdir: string | undefined;
  let transport: LspTransport | undefined;
  try {
    const authority = validateAuthority(input);
    const exactAuthorityId = installedCheckerAuthorityIdV1(authority);
    workdir = paths.scratchDirectory("checker-lsp-");
    mkdirSync(join(workdir, SOURCE_ROOT), { recursive: true });
    // The compiler resolves packages through this link into the installed tree, opening only the
    // declarations authored imports reach.
    symlinkSync(
      join(authority.installedRoot, "node_modules"),
      join(workdir, "node_modules"),
      "dir",
    );
    writeConfigurationFile(
      sourceAbsolute(workdir, authority.projectDialect.path),
      authority.projectDialect.source,
      work,
    );
    writeConfigurationFile(
      sourceAbsolute(workdir, CSS_MODULE_DECLARATION_PATH),
      CSS_MODULE_DECLARATION_SOURCE,
      work,
    );
    writeConfigurationFile(
      sourceAbsolute(workdir, SERVER_ONLY_DECLARATION_PATH),
      SERVER_ONLY_DECLARATION_SOURCE,
      work,
    );
    writeConfigurationFile(
      sourceAbsolute(workdir, PROCESS_ENV_DECLARATION_PATH),
      PROCESS_ENV_DECLARATION_SOURCE,
      work,
    );
    writeConfigurationFile(
      sourceAbsolute(workdir, IMPORT_META_ENV_DECLARATION_PATH),
      IMPORT_META_ENV_DECLARATION_SOURCE,
      work,
    );
    if (authority.fileRoutes) {
      writeConfigurationFile(
        sourceAbsolute(workdir, FILE_ROUTES_DECLARATION_PATH),
        FILE_ROUTES_DECLARATION_SOURCE,
        work,
      );
    }
    const urlTypes = vendoredUrlTypes(authority.installedRoot);
    if (urlTypes.untyped.length > 0) {
      writeConfigurationFile(
        sourceAbsolute(workdir, URL_IMPORT_DECLARATION_PATH),
        urlTypes.untyped.map((url) => `declare module ${JSON.stringify(url)};\n`).join(""),
        work,
      );
    }
    writeConfigurationFile(join(workdir, "tsconfig.json"), tsconfig(urlTypes.paths), work);
    if (authority.checker === "tsrs") {
      // A program-wide error is never a clean verdict. Strada's server enforces it per
      // request; tsrs is checked here, once per configuration and process, since the check runs
      // before any source exists and its configuration is fixed for the backend. An injected
      // launcher may change what runs, so it is always checked.
      const configuration =
        launcher === undefined
          ? JSON.stringify([
              exactAuthorityId,
              authority.installedRoot,
              authority.executableFile,
              urlTypes,
            ])
          : undefined;
      if (configuration === undefined || !CLEAN_TSRS_CONFIGURATIONS.has(configuration)) {
        const missing = missingTsrsLibraries(authority.executableFile);
        const programErrors =
          missing.length > 0
            ? missing
            : await tsrsProgramWideErrors(authority.executableFile, workdir, work, launcher);
        if (programErrors.length > 0) {
          throw new Error(`verdict: program-wide TypeScript errors: ${programErrors.join("; ")}`);
        }
        if (configuration !== undefined) CLEAN_TSRS_CONFIGURATIONS.add(configuration);
      }
    }
    transport = createLspTransport(lspServerLaunch(authority), workdir, launcher);
    work.processesStarted += 1;
    work.initializeRequestsStarted += 1;
    const initialization = (await transport.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(workdir).href,
      capabilities: {
        workspace: {
          diagnostics: { refreshSupport: true },
          didChangeWatchedFiles: { dynamicRegistration: true },
        },
        textDocument: {
          diagnostic: { dynamicRegistration: true, relatedDocumentSupport: false },
        },
      },
      initializationOptions: { disablePushDiagnostics: true },
      workspaceFolders: [{ uri: pathToFileURL(workdir).href, name: "checker" }],
    })) as { readonly serverInfo?: { readonly name?: unknown; readonly version?: unknown } };
    work.initializeRequestsCompleted += 1;
    if (
      initialization.serverInfo?.name !== authority.compilerName ||
      initialization.serverInfo.version !== authority.compilerVersion
    ) {
      throw new Error(
        `verdict: installed ${checkerLabel(authority)} LSP identity changed (${String(initialization.serverInfo?.name)} ${String(initialization.serverInfo?.version)})`,
      );
    }
    transport.notify("initialized", {});
    accumulateCompilerLogs(work, transport.drainLogMessages());
    return { authority, exactAuthorityId, workdir, transport };
  } catch (error) {
    await transport?.close();
    if (workdir !== undefined) rmSync(workdir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Retained installed-checker backend. Karst sends addressed deltas; the
 * backend owns the isolated disk projection and compiler-current overlay.
 */
async function createReadyInstalledCheckerVerdictBackendV1(
  input: InstalledCheckerAuthorityV1,
  startupWork: MutableStartupWork,
  paths?: RuntimePaths,
  launcher?: ProcessLauncher,
): Promise<InstalledCheckerVerdictBackendV1> {
  const { authority, exactAuthorityId, workdir, transport } = await startCheckerBackend(
    input,
    startupWork,
    paths,
    launcher,
  );
  const label = checkerLabel(authority);

  const identity = Object.freeze({});
  let accepted = new Map<string, DocumentState>();
  let current = new Map<string, DocumentState>();
  let acceptedProof: InstalledCheckerVerdictProofV1 | undefined;
  let pendingProof: InstalledCheckerVerdictProofV1 | undefined;
  let acceptedCollectionDeclaration:
    | Readonly<{ source: string; sourceSha256: `sha256:${string}` }>
    | undefined;
  let currentCollectionDeclaration:
    | Readonly<{ source: string; sourceSha256: `sha256:${string}` }>
    | undefined;
  let pendingTouched = new Set<string>();
  let pendingUninstalled = new Set<string>();
  // Paths an abandoned candidate left installed: the document disk and LSP still hold (undefined:
  // absent) while `current` already holds the accepted one. The next `prepare` resolves them.
  const stale = new Map<string, DocumentState | undefined>();
  /** What disk and LSP hold for a path: a preflight-refused document was never installed. */
  const installedDocument = (path: string): DocumentState | undefined =>
    stale.has(path)
      ? stale.get(path)
      : pendingUninstalled.has(path)
        ? accepted.get(path)
        : current.get(path);
  let generation = 0;
  let queue: Promise<void> = Promise.resolve();
  let backendClosed = false;
  let activeCandidateTiming:
    | { startedNs?: bigint; lastDiagnosticResponseNs?: bigint; diagnosticResponses: number }
    | undefined;

  const markProjectionStart = (): void => {
    if (activeCandidateTiming !== undefined && activeCandidateTiming.startedNs === undefined) {
      activeCandidateTiming.startedNs = process.hrtime.bigint();
    }
  };

  const publishCandidateTiming = (
    timing: NonNullable<typeof activeCandidateTiming>,
    sourceManifestId: InstalledCheckerSourceManifestIdV1,
    outcome: "checked" | "held",
    verdictOk: boolean | null,
    diagnosticCount: number | null,
  ): void => {
    try {
      candidateTimingChannel.publish(
        Object.freeze({
          kind: "checker-candidate-verdict",
          sourceManifestId,
          authorityId: exactAuthorityId,
          outcome,
          verdictOk,
          diagnosticCount,
          diagnosticResponses: timing.diagnosticResponses,
          // Null excludes a preflight failure without a completed diagnostic response from p95.
          // Ends when this thread reads the last response, so it includes this thread's busy time, not only tsrs time.
          durationMs:
            outcome === "checked" &&
            timing.startedNs !== undefined &&
            timing.lastDiagnosticResponseNs !== undefined
              ? Number(timing.lastDiagnosticResponseNs - timing.startedNs) / 1_000_000
              : null,
        }),
      );
    } catch {
      /* Best-effort publication; the selected observer must contain its own errors. */
    }
  };

  const runSerialized = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation, operation);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const closeNow = async (): Promise<void> => {
    if (backendClosed) return;
    backendClosed = true;
    await transport.close();
    rmSync(workdir, { recursive: true, force: true });
  };

  const notifyChanges = (
    paths: readonly { readonly path: string; readonly type: 1 | 2 | 3 }[],
  ): void => {
    if (paths.length === 0) return;
    transport.notify("workspace/didChangeWatchedFiles", {
      changes: paths.map(({ path, type }) => ({
        uri: pathToFileURL(sourceAbsolute(workdir, path)).href,
        type,
      })),
    });
  };

  const installCollectionDeclaration = (
    next: Readonly<{ source: string; sourceSha256: `sha256:${string}` }> | undefined,
    work: MutableWork,
  ): readonly { path: string; type: 1 | 2 | 3 }[] => {
    if (next !== undefined && sha256Bytes(next.source) !== next.sourceSha256) {
      throw new Error("verdict: candidate collection declaration identity changed");
    }
    const before = currentCollectionDeclaration;
    if (before?.sourceSha256 === next?.sourceSha256) return [];
    const absolute = sourceAbsolute(workdir, CANDIDATE_COLLECTION_DECLARATION_PATH);
    markProjectionStart();
    currentCollectionDeclaration = next;
    if (next === undefined) {
      unlinkSync(absolute);
      work.documentsDeleted += 1;
      return [{ path: CANDIDATE_COLLECTION_DECLARATION_PATH, type: 3 }];
    }
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, next.source, "utf8");
    work.documentBytesWritten += Buffer.byteLength(next.source);
    if (before === undefined) work.documentsCreated += 1;
    else work.documentsChanged += 1;
    return [{ path: CANDIDATE_COLLECTION_DECLARATION_PATH, type: before === undefined ? 1 : 2 }];
  };

  // The witness helper is content-addressed, so documents needing the same
  // generated vocabulary share one file. It may only be unlinked once no other
  // installed document still references it.
  const helperSharedWith = (helperPath: string, exceptPath: string): boolean => {
    for (const path of current.keys()) {
      if (path !== exceptPath && installedDocument(path)?.helperRelativePath === helperPath)
        return true;
    }
    for (const [path, document] of stale) {
      if (path !== exceptPath && document?.helperRelativePath === helperPath) return true;
    }
    return false;
  };

  const removeDocumentFiles = (
    document: DocumentState,
    work: MutableWork,
  ): readonly { path: string; type: 3 }[] => {
    const removed: Array<{ path: string; type: 3 }> = [];
    const helper =
      document.helperRelativePath !== undefined &&
      !helperSharedWith(document.helperRelativePath, document.path)
        ? document.helperRelativePath
        : undefined;
    for (const path of [document.path, helper].filter(
      (path): path is string => path !== undefined,
    )) {
      markProjectionStart();
      unlinkSync(sourceAbsolute(workdir, path));
      work.documentsDeleted += 1;
      removed.push({ path, type: 3 });
    }
    return removed;
  };

  const writeDocumentFiles = (
    document: DocumentState,
    replacing: DocumentState | undefined,
    work: MutableWork,
  ): readonly { path: string; type: 1 | 2 | 3 }[] => {
    const changes: Array<{ path: string; type: 1 | 2 | 3 }> = [];
    if (
      replacing?.helperRelativePath !== undefined &&
      replacing.helperRelativePath !== document.helperRelativePath &&
      !helperSharedWith(replacing.helperRelativePath, replacing.path)
    ) {
      markProjectionStart();
      unlinkSync(sourceAbsolute(workdir, replacing.helperRelativePath));
      work.documentsDeleted += 1;
      changes.push({ path: replacing.helperRelativePath, type: 3 });
    }
    const write = (path: string, source: string, existed: boolean): void => {
      const absolute = sourceAbsolute(workdir, path);
      markProjectionStart();
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, source, "utf8");
      work.documentBytesWritten += Buffer.byteLength(source);
      if (existed) work.documentsChanged += 1;
      else work.documentsCreated += 1;
      changes.push({ path, type: existed ? 2 : 1 });
    };
    write(document.path, document.renderedSource, replacing !== undefined);
    if (document.helperRelativePath !== undefined && document.helperSource !== undefined) {
      write(
        document.helperRelativePath,
        document.helperSource,
        existsSync(sourceAbsolute(workdir, document.helperRelativePath)),
      );
    }
    return changes;
  };

  const request = async (
    method: string,
    params: unknown,
    work: MutableWork,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    work.lspRequestsStarted += 1;
    const result = await transport.request(method, params, signal);
    if (method === "textDocument/diagnostic" && activeCandidateTiming !== undefined) {
      activeCandidateTiming.lastDiagnosticResponseNs = process.hrtime.bigint();
      activeCandidateTiming.diagnosticResponses += 1;
    }
    work.lspRequestsCompleted += 1;
    return result;
  };

  const queryPath = async (
    path: string,
    fileAttribution: string,
    work: MutableWork,
    signal?: AbortSignal,
  ): Promise<readonly VerdictDiagnostic[]> => {
    work.diagnosticQueriesStarted += 1;
    const response = await request(
      "textDocument/diagnostic",
      {
        textDocument: { uri: pathToFileURL(sourceAbsolute(workdir, path)).href },
      },
      work,
      signal,
    );
    const received = responseItems(label, response);
    work.diagnosticItemsReceived += received.length;
    // Match the CLI verdict surface: informational and hint diagnostics do
    // not fail a candidate, while errors and warnings remain verdict material.
    // An implicit `any` is not an error.
    const diagnostics = received
      .filter(
        (item) =>
          (item.severity === 1 || item.severity === 2) &&
          !(typeof item.code === "number" && IMPLICIT_ANY_TS_CODES.has(item.code)),
      )
      .map((item) => diagnosticFromLsp(label, fileAttribution, item));
    work.diagnosticQueriesCompleted += 1;
    work.diagnosticVerdictItemsRetained += diagnostics.length;
    return diagnostics;
  };

  const queryDocument = async (
    document: DocumentState,
    work: MutableWork,
    signal?: AbortSignal,
  ): Promise<readonly VerdictDiagnostic[]> => {
    if (document.preflightDiagnostics.length > 0) {
      work.diagnosticVerdictItemsRetained += document.preflightDiagnostics.length;
      return document.preflightDiagnostics;
    }
    // The queries read one installed projection; issuing them together spares a round trip each.
    const witness = document.witness;
    const helperPath =
      document.helperRelativePath !== undefined && witness !== undefined
        ? document.helperRelativePath
        : undefined;
    const [ownDiagnostics, helperDiagnostics] = await Promise.all([
      queryPath(document.path, document.path, work, signal),
      helperPath === undefined ? undefined : queryPath(helperPath, helperPath, work, signal),
    ]);
    let diagnostics = [...ownDiagnostics];
    if (helperDiagnostics !== undefined && witness !== undefined) {
      work.componentWitnessQueriesCompleted += 1;
      diagnostics = [
        ...attributeRenderedWitnessDiagnosticsV1(witness, diagnostics, helperDiagnostics),
      ];
    }
    return attributeIntrinsicTypeRepairs(
      attributeCatalogDiagnostics({
        diagnostics,
        authoredFiles: new Set([document.path]),
        packageSpecifier: INSTALLED_CATALOG_SPECIFIER,
      }),
      { [document.path]: document.source },
    );
  };

  const queriedPathsOf = (
    sourceManifestId: InstalledCheckerSourceManifestIdV1,
    invalidation: InstalledCheckerInvalidationV1,
  ): readonly string[] => {
    if (!/^sm1_b3:[0-9a-f]{32}$/u.test(sourceManifestId)) {
      throw new Error("verdict: source manifest identity is invalid");
    }
    const queryPaths =
      invalidation.kind === "complete"
        ? Object.freeze([...current.keys()].sort())
        : requireSortedUniquePaths(invalidation.paths, "affected diagnostic");
    for (const path of queryPaths) {
      if (!current.has(path))
        throw new Error("verdict: affected diagnostic path is not compiler-current");
    }
    return queryPaths;
  };

  const check = async (
    sourceManifestId: InstalledCheckerSourceManifestIdV1,
    basisSourceManifestId: InstalledCheckerSourceManifestIdV1 | undefined,
    invalidation: InstalledCheckerInvalidationV1,
    work: MutableWork,
    signal?: AbortSignal,
    onSent?: () => void,
  ): Promise<InstalledCheckerCheckAttemptV1> => {
    const started = performance.now();
    const queryPaths = queriedPathsOf(sourceManifestId, invalidation);
    // Only a diagnostic-free candidate can become the accepted basis. Warm
    // checks therefore need diagnostics from the exact queried closure only.
    // Bounded batches, so a complete check does not put every document's queries in flight at once.
    const diagnostics: VerdictDiagnostic[] = [];
    for (let start = 0; start < queryPaths.length; start += QUERY_BATCH) {
      // Each query's request is written before `queryDocument` first awaits.
      const batch = Promise.all(
        queryPaths
          .slice(start, start + QUERY_BATCH)
          .map((path) => queryDocument(current.get(path)!, work, signal)),
      );
      if (start === 0) onSent?.();
      diagnostics.push(...(await batch).flat());
    }
    accumulateCompilerLogs(work, transport.drainLogMessages());
    return candidate(
      sourceManifestId,
      basisSourceManifestId,
      invalidation,
      queryPaths,
      "checked",
      diagnostics,
      performance.now() - started,
      work,
    );
  };

  /** Records the pending candidate over the compiler-current documents. */
  const candidate = (
    sourceManifestId: InstalledCheckerSourceManifestIdV1,
    basisSourceManifestId: InstalledCheckerSourceManifestIdV1 | undefined,
    invalidation: InstalledCheckerInvalidationV1,
    queryPaths: readonly string[],
    verdict: InstalledCheckerVerdictProofV1["verdict"],
    diagnostics: readonly VerdictDiagnostic[],
    durationMs: number,
    work: MutableWork,
  ): InstalledCheckerCheckAttemptV1 => {
    const observedPaths = [...new Set([...pendingTouched, ...queryPaths])].sort();
    const sourceObservations = Object.freeze(
      observedPaths.map((path): InstalledCheckerSourceObservationV1 => {
        const document = current.get(path);
        return document === undefined
          ? Object.freeze({ path, kind: "absent" })
          : Object.freeze({ path, kind: "present", sourceSha256: document.sourceSha256 });
      }),
    );
    const targetObservations = Object.freeze(
      observedPaths.flatMap((path) => {
        const document = current.get(path);
        return document === undefined
          ? []
          : [
              Object.freeze({
                path,
                componentTargets: document.componentTargets,
                optimisticTargets: document.optimisticTargets,
              } satisfies InstalledCheckerTargetObservationV1),
            ];
      }),
    );
    generation += 1;
    const proof = Object.freeze({
      revision: 1,
      authorityId: exactAuthorityId,
      sourceManifestId,
      queriedPaths: queryPaths,
      invalidationKind: invalidation.kind,
      verdict,
      ok: diagnostics.length === 0,
      ...(currentCollectionDeclaration === undefined
        ? {}
        : {
            collectionDeclarationSha256: currentCollectionDeclaration.sourceSha256,
          }),
    } satisfies InstalledCheckerVerdictProofV1);
    proofAuthority.set(
      proof,
      Object.freeze({
        backend: identity,
        generation,
        authority,
        sourceManifestId,
        ...(basisSourceManifestId === undefined ? {} : { basisSourceManifestId }),
        queriedPaths: queryPaths,
        invalidationKind: invalidation.kind,
        sourceObservations,
        targetObservations,
        diagnostics: Object.freeze(diagnostics),
        verdictOk: diagnostics.length === 0,
        ...(currentCollectionDeclaration === undefined
          ? {}
          : {
              collectionDeclarationSha256: currentCollectionDeclaration.sourceSha256,
            }),
      }),
    );
    pendingProof = proof;
    return Object.freeze({
      kind: "checked",
      candidate: proof,
      verdict: freezeVerdict(diagnostics, durationMs),
      work: finishWork(work),
    });
  };

  const held = async (
    error: unknown,
    work: MutableWork,
  ): Promise<InstalledCheckerCheckAttemptV1> => {
    accumulateCompilerLogs(work, transport.drainLogMessages());
    await closeNow();
    return Object.freeze({
      kind: "held",
      diagnostics: Object.freeze([
        systemDiagnostic(error instanceof Error ? error.message : String(error)),
      ]),
      work: finishWork(work),
    });
  };

  /**
   * Writes every stale path back to its accepted document and requires each restored present
   * document to query empty, as the accepted verdict did.
   */
  const restoreStale = async (work: MutableWork, signal?: AbortSignal): Promise<void> => {
    const diskChanges: Array<{ path: string; type: 1 | 2 | 3 }> = [];
    const restoredPaths = [...stale.keys()].sort();
    for (const path of restoredPaths) {
      const now = stale.get(path);
      const restore = current.get(path);
      stale.delete(path);
      if (restore === undefined) {
        if (now !== undefined) diskChanges.push(...removeDocumentFiles(now, work));
      } else {
        diskChanges.push(...writeDocumentFiles(restore, now, work));
      }
    }
    notifyChanges(diskChanges);
    // A deletion-only rollback has no surviving touched URI to query.
    // Its notifications precede every later request on this serialized connection.
    for (const path of restoredPaths) {
      const document = current.get(path);
      if (document === undefined) continue;
      if ((await queryDocument(document, work, signal)).length !== 0) {
        throw new Error(
          `verdict: ${label} abandoned-candidate restoration did not reproduce accepted diagnostics`,
        );
      }
    }
  };

  /** Installs an opening roster on an empty backend. */
  const installOpening = (
    input: InstalledCheckerOpeningInputV1,
    adopting: boolean,
    work: MutableWork,
  ): void => {
    if (
      backendClosed ||
      current.size > 0 ||
      acceptedProof !== undefined ||
      pendingProof !== undefined
    ) {
      throw new Error(`verdict: ${label} LSP backend is not opening`);
    }
    if (input.documents.length === 0) throw new Error("verdict: no source documents");
    let previous = "";
    const diskChanges: Array<{ path: string; type: 1 | 2 | 3 }> = [];
    diskChanges.push(...installCollectionDeclaration(input.collectionDeclaration, work));
    for (const inputDocument of input.documents) {
      if (inputDocument.path <= previous) {
        throw new Error("verdict: opening documents are not unique and path-sorted");
      }
      previous = inputDocument.path;
      const document = prepareDocument(
        inputDocument.path,
        inputDocument.source,
        inputDocument.sourceSha256,
        inputDocument.componentTargets,
        inputDocument.optimisticTargets,
        work,
      );
      // The accepted revision passed preflight; a finding now is drift, never a verdict.
      if (adopting && document.preflightDiagnostics.length > 0) {
        throw new Error(
          `verdict: accepted ${document.path} no longer passes preflight: ${document.preflightDiagnostics[0]!.message}`,
        );
      }
      current.set(document.path, document);
      pendingTouched.add(document.path);
      if (document.preflightDiagnostics.length === 0) {
        diskChanges.push(...writeDocumentFiles(document, undefined, work));
      } else {
        pendingUninstalled.add(document.path);
      }
    }
    notifyChanges(diskChanges);
  };

  const backend: InstalledCheckerVerdictBackendV1 = {
    authorityId: exactAuthorityId,
    open(input, signal) {
      return runSerialized(async () => {
        const work = emptyWork();
        try {
          installOpening(input, false, work);
          return await check(
            input.sourceManifestId,
            undefined,
            { kind: "complete" },
            work,
            signal,
            input.onSent,
          );
        } catch (error) {
          return held(error, work);
        }
      });
    },
    adopt(input, signal) {
      return runSerialized(async () => {
        const work = emptyWork();
        try {
          installOpening(input, true, work);
          const queryPaths = queriedPathsOf(input.sourceManifestId, { kind: "complete" });
          // Builds the program over the installed roster; this response is not verdict material.
          await request(
            "textDocument/diagnostic",
            {
              textDocument: {
                uri: pathToFileURL(sourceAbsolute(workdir, CSS_MODULE_DECLARATION_PATH)).href,
              },
            },
            work,
            signal,
          );
          accumulateCompilerLogs(work, transport.drainLogMessages());
          return candidate(
            input.sourceManifestId,
            undefined,
            { kind: "complete" },
            queryPaths,
            "adopted",
            [],
            0,
            work,
          );
        } catch (error) {
          return held(error, work);
        }
      });
    },
    prepare(input, signal) {
      return runSerialized(async () => {
        const work = emptyWork();
        let timing: typeof activeCandidateTiming;
        try {
          if (backendClosed) throw new Error(`verdict: ${label} LSP backend is closed`);
          // A chained candidate's touched paths keep accumulating, so settling it settles the chain.
          const chained = pendingProof !== undefined && input.basis === pendingProof;
          if (pendingProof !== undefined && !chained)
            throw new Error(`verdict: prior ${label} candidate is unsettled`);
          const basis = proofAuthority.get(input.basis);
          if (
            basis === undefined ||
            basis.backend !== identity ||
            (chained ? acceptedProof === undefined : input.basis !== acceptedProof) ||
            !basis.verdictOk
          )
            throw new Error(`verdict: ${label} accepted basis is not authentic and current`);
          if (candidateTimingChannel.hasSubscribers) {
            timing = { diagnosticResponses: 0 };
            activeCandidateTiming = timing;
          }
          let previous = "";
          const documents = new Map<string, DocumentState | undefined>();
          for (const change of input.changes) {
            if (!safeSourcePath(change.path) || change.path <= previous) {
              throw new Error("verdict: source changes are not safe, unique, and path-sorted");
            }
            previous = change.path;
            const before = current.get(change.path);
            if (change.kind === "deleted") {
              if (before === undefined) throw new Error("verdict: deleted source is absent");
              documents.set(change.path, undefined);
            } else {
              if ((change.kind === "created") !== (before === undefined)) {
                throw new Error(
                  "verdict: source change kind does not match compiler-current state",
                );
              }
              documents.set(
                change.path,
                prepareDocument(
                  change.path,
                  change.source,
                  change.sourceSha256,
                  change.componentTargets,
                  change.optimisticTargets,
                  work,
                ),
              );
            }
          }
          // A stale path this candidate installs over needs no restore: the LSP ends with this
          // candidate's document either way. Any other stale path restores all of them first.
          for (const path of stale.keys()) {
            if (
              !documents.has(path) ||
              (documents.get(path)?.preflightDiagnostics.length ?? 0) > 0
            ) {
              await restoreStale(work, signal);
              break;
            }
          }
          const diskChanges: Array<{ path: string; type: 1 | 2 | 3 }> = [];
          diskChanges.push(...installCollectionDeclaration(input.collectionDeclaration, work));
          for (const [path, document] of documents) {
            const before = installedDocument(path);
            if (document === undefined) {
              if (before !== undefined) diskChanges.push(...removeDocumentFiles(before, work));
              current.delete(path);
              pendingUninstalled.delete(path);
            } else if (document.preflightDiagnostics.length === 0) {
              diskChanges.push(...writeDocumentFiles(document, before, work));
              current.set(path, document);
              pendingUninstalled.delete(path);
            } else {
              // An uninstalled path holds the accepted document: a chained step may have
              // installed another one there, which goes back first.
              const restore = accepted.get(path);
              if (before !== restore) {
                if (restore !== undefined)
                  diskChanges.push(...writeDocumentFiles(restore, before, work));
                else if (before !== undefined)
                  diskChanges.push(...removeDocumentFiles(before, work));
              }
              current.set(path, document);
              pendingUninstalled.add(path);
            }
            stale.delete(path);
            pendingTouched.add(path);
          }
          if (input.invalidation.kind === "affected") {
            const queried = new Set(input.invalidation.paths);
            for (const change of input.changes) {
              if (change.kind !== "deleted" && !queried.has(change.path)) {
                const document = current.get(change.path);
                if (
                  change.kind === "created" &&
                  document !== undefined &&
                  document.preflightDiagnostics.length === 0 &&
                  document.optimisticTargets.length === 0 &&
                  input.coveredNewModule?.(change.path, document.source) === true
                )
                  continue;
                throw new Error("verdict: affected diagnostics omit a changed source path");
              }
            }
          }
          notifyChanges(diskChanges);
          const result = await check(
            input.sourceManifestId,
            basis.sourceManifestId,
            input.invalidation,
            work,
            signal,
            input.onSent,
          );
          if (timing !== undefined)
            publishCandidateTiming(
              timing,
              input.sourceManifestId,
              result.kind,
              result.kind === "checked" ? result.verdict.ok : null,
              result.kind === "checked" ? result.verdict.diagnostics.length : null,
            );
          return result;
        } catch (error) {
          if (timing !== undefined)
            publishCandidateTiming(timing, input.sourceManifestId, "held", null, null);
          return held(error, work);
        } finally {
          if (activeCandidateTiming === timing) activeCandidateTiming = undefined;
        }
      });
    },
    settle(candidate, disposition, signal) {
      return runSerialized(async () => {
        const work = emptyWork();
        try {
          if (backendClosed) throw new Error(`verdict: ${label} LSP backend is closed`);
          if (signal?.aborted === true) throw new Error(`${label} LSP settlement was cancelled`);
          const record = proofAuthority.get(candidate);
          if (
            record === undefined ||
            record.backend !== identity ||
            candidate !== pendingProof ||
            record.generation !== generation
          )
            throw new Error(`verdict: ${label} candidate is not authentic and current`);
          if (disposition === "accepted") {
            if (!record.verdictOk)
              throw new Error(`verdict: refused ${label} candidate cannot be accepted`);
            for (const path of pendingTouched) {
              const document = current.get(path);
              if (document === undefined) accepted.delete(path);
              else accepted.set(path, document);
            }
            acceptedProof = candidate;
            acceptedCollectionDeclaration = currentCollectionDeclaration;
            pendingProof = undefined;
            pendingTouched = new Set();
            pendingUninstalled = new Set();
            return Object.freeze({ kind: "settled", work: finishWork(work) });
          }
          if (acceptedProof === undefined) {
            await closeNow();
            return Object.freeze({ kind: "settled", work: finishWork(work) });
          }
          notifyChanges(installCollectionDeclaration(acceptedCollectionDeclaration, work));
          // The candidate's documents stay installed; the next `prepare` overwrites or restores
          // them. A preflight-refused source never reached disk or LSP.
          for (const path of pendingTouched) {
            if (!pendingUninstalled.has(path)) stale.set(path, current.get(path));
            const restore = accepted.get(path);
            if (restore === undefined) current.delete(path);
            else current.set(path, restore);
          }
          pendingProof = undefined;
          pendingTouched = new Set();
          pendingUninstalled = new Set();
          accumulateCompilerLogs(work, transport.drainLogMessages());
          return Object.freeze({ kind: "settled", work: finishWork(work) });
        } catch (error) {
          accumulateCompilerLogs(work, transport.drainLogMessages());
          await closeNow();
          return Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([
              systemDiagnostic(error instanceof Error ? error.message : String(error)),
            ]),
            work: finishWork(work),
          });
        }
      });
    },
    close() {
      return runSerialized(closeNow);
    },
    get closed() {
      return backendClosed || transport.closed;
    },
  };
  return backend;
}

/**
 * Start a retained backend over the installed tree. The authority is checked for shape only;
 * the installed files it names are trusted.
 */
export async function createInstalledCheckerVerdictBackendV1(
  input: InstalledCheckerAuthorityV1,
  paths?: RuntimePaths,
  launcher?: ProcessLauncher,
): Promise<InstalledCheckerBackendCreationAttemptV1> {
  const work = emptyStartupWork();
  try {
    const backend = await createReadyInstalledCheckerVerdictBackendV1(input, work, paths, launcher);
    return Object.freeze({ kind: "ready", backend, work: finishStartupWork(work) });
  } catch (error) {
    return Object.freeze({
      kind: "held",
      diagnostics: Object.freeze([
        systemDiagnostic(error instanceof Error ? error.message : String(error)),
      ]),
      work: finishStartupWork(work),
    });
  }
}
