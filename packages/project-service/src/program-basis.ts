/**
 * Retained program preparation.
 *
 * Two kinds of basis, owned by the program service:
 *
 * - **App basis** (`ProgramAppBasisV1`): one accepted application occurrence (selector) normalized
 *   with program options, its export map and its semantic-invalidation basis. Every program at that
 *   selector shares it. A selector move (`programAppBasisAtV1` with a predecessor) re-normalizes
 *   only the application modules whose accepted source changed, bounded, and the modules the
 *   semantic redrive names.
 * - **Program basis** (`ProgramBasisV1`): one program at one (revision, selector):
 *   its program NF and stored source per module, the semantic-invalidation basis over
 *   application and program modules, the interpreted successor basis (both projections' units,
 *   records and issuer qualification), per-module candidate rows and material slices, and the
 *   material. Warm assembly (`assembleProgram` with `basis`) advances it by the changed
 *   modules only.
 *
 * Retention (`createProgramBasesV1`): per program the head's basis, replaced by a committed
 * save and released on program end or service close; app bases while a retained program basis
 * references them, plus the most recent one. A candidate basis lives on its host-held preparation.
 * Activation keeps a few more bases per program (`activation`): a revision at an image's selector
 * that is not the head's (a straggler, a pinned revision, a streamed candidate, an older image).
 *
 * Bounded normalization (`normalizeProgramBoundedV1`) answers the imports of modules outside the
 * normalized batch from retained NF, routed through re-exports to the declaring module, with the
 * imported modules and everything they import as read-only support. The answer reads module NF
 * directly, so a module normalized earlier in the same successor needs no bound resolution rows.
 */
import {
  acceptedSourceAuthorImportableMembership,
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  type CatalogRecordReadsV1,
  type SourceExecutionDirectives,
} from "@karst/authoring/program-admission";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import {
  bindSemanticInvalidationBasisV1,
  boundedOutsideImportsResolverV1,
  exportDeclarationOfV1,
  normalizeBoundedForDeriveV1,
  SemanticInvalidationRefusalV1,
  semanticInvalidationSuccessorV1,
  type InterpretedPreparationReportV1,
  type InterpretedSuccessorBasisV1,
  type SemanticBasisAuthorityV1,
  type SemanticInvalidationBasisV1,
} from "@karst/authoring/semantic-invalidation";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { relaxedAmbientNames } from "@karst/nf-interpreter";
import {
  issuedSpansOfV1,
  type NormFile,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import { exportedValueNamesV1 } from "@karst/nf-transform/project";
import {
  resolveProjectSpecifier,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type CatalogRecordResolverV1,
  type NfProjectEnvelope,
  type ProjectPathLookup,
} from "@karst/nf-core";
import type { ProgramNativeQuerySource } from "@karst/nf-core";
import type { NfPreparedUnit } from "@karst/nf-interpreter";
import type { AuthoredSiteRosterRow } from "@karst/atlas";

import { canonicalJson } from "./atomic-store.js";
import type {
  ProgramHostAuthority,
  ProgramEnvironmentV1,
  ProgramExternalLinkV1,
  ProgramMaterialV1,
  ProgramUnboundImportV1,
} from "./program-assembly.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramDiagnostic, ProgramRevisionId } from "./program-records.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const compareText = canonicalBytewiseCompare;

/** One durable or logical accepted occurrence, loaded. */
export type LoadedAcceptedRevision = Extract<
  Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>,
  { readonly kind: "loaded" }
>;

/** A coded normalization refusal (NormalizeError and friends). */
export interface ProgramCodedErrorV1 {
  readonly code: string;
  readonly fault?: unknown;
  readonly message: string;
  readonly repair: { readonly id: string; readonly params?: unknown };
}

export function isProgramCodedErrorV1(error: unknown): error is ProgramCodedErrorV1 {
  if (typeof error !== "object" || error === null) return false;
  const row = error as Partial<ProgramCodedErrorV1>;
  return (
    typeof row.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(row.code) &&
    typeof row.message === "string" &&
    typeof row.repair === "object" &&
    row.repair !== null &&
    typeof row.repair.id === "string"
  );
}

/** A semantic redrive refusal (KST_UNRESOLVED_IMPORT ambiguity) as a coded error. */
function redriveCodedError(error: SemanticInvalidationRefusalV1): ProgramCodedErrorV1 {
  const { code, fault, message, repair } = error.diagnostic;
  return { code, fault, message, repair };
}

// ── Normalization ────────────────────────────────────────────────────────────

/**
 * The options program normalization uses (accepted-source membership, admitted builtins). Program
 * modules additionally check JSX identifiers against the relaxed ambient tables.
 */
export function programNormalizationOptionsV1(programPaths?: ReadonlySet<string>) {
  return {
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    // Application source is gate-admitted; program modules refuse `node:` as KST_PROGRAM_IMPORT_NOT_BINDABLE.
    nodeBuiltinImports: "admitted" as const,
    ...(programPaths === undefined || programPaths.size === 0
      ? {}
      : { programAmbient: { modulePaths: programPaths, names: relaxedAmbientNames() } }),
  };
}

/**
 * Normalize `sources` (a batch of modules) as full normalization of the whole project would:
 * imports resolve and spell against `knownPaths`, and modules outside the batch are answered from
 * `fileAt` (normalization-issued NF). Refusals throw as normalization does.
 */
export async function normalizeProgramBoundedV1(input: {
  readonly sources: ProjectSource;
  readonly fileAt: (path: string) => NormFile | undefined;
  readonly knownPaths: ProjectPathLookup;
  /** Every module path `knownPaths` holds: KST_SERVER_FUNCTION_INVALID placement is judged over the whole program. */
  readonly paths: Iterable<string>;
  /** Program module paths (relaxed ambient JSX names). */
  readonly programPaths: ReadonlySet<string>;
  /** The resolver of the records `sources` name, from their owner's store. */
  readonly catalogRecords: CatalogRecordResolverV1;
}): Promise<NormProject> {
  const batch = new Set(input.sources.map((file) => file.path));
  const paths = [...input.paths];
  const norm = await normalizeBoundedForDeriveV1(input.sources, {
    ...programNormalizationOptionsV1(input.programPaths),
    catalogRecords: input.catalogRecords,
    fullProjectPaths: input.knownPaths,
    resolveOutsideImports: boundedOutsideImportsResolverV1(input.fileAt, batch, input.knownPaths),
    outsideModules: () =>
      paths.flatMap((path) => {
        const file = batch.has(path) ? undefined : input.fileAt(path);
        return file === undefined ? [] : [file];
      }),
  });
  // Bounded (cold-derivation) normalization keeps an import of a name the target does not export
  // as an unresolved row; whole normalization refuses it. Refuse it the same way.
  const byPath = new Map(norm.files.map((file) => [file.path, file] as const));
  for (const file of norm.files) {
    const missing = file.unresolvedProjectImports?.[0];
    if (missing === undefined) continue;
    const target = resolveProjectSpecifier(file.path, missing.specifier, input.knownPaths);
    const targetFile =
      target.kind === "resolved"
        ? (byPath.get(target.path) ?? input.fileAt(target.path))
        : undefined;
    throw Object.freeze({
      code: "KST_UNRESOLVED_IMPORT",
      fault: "user",
      message: `import ${JSON.stringify(missing.imported)} from ${JSON.stringify(missing.specifier)} does not resolve to an exported declaration`,
      repair: Object.freeze({
        id: "fix-import",
        params: Object.freeze({
          name: missing.imported,
          candidates:
            targetFile === undefined ? [] : [...valueExportsOfV1(targetFile)].sort(compareText),
        }),
      }),
    }) satisfies ProgramCodedErrorV1;
  }
  return norm;
}

/** Whether `file` was issued by normalization (bounded outside-import answers require it). */
export function normalizationIssuedV1(file: NormFile): boolean {
  return issuedSpansOfV1(file) !== null;
}

const VALUE_EXPORTS = new WeakMap<NormFile, readonly string[]>();

/** The value names `file` exports. */
function valueExportsOfV1(file: NormFile): readonly string[] {
  let names = VALUE_EXPORTS.get(file);
  if (names === undefined) {
    names = Object.freeze([...exportedValueNamesV1(file.nf as never)]);
    VALUE_EXPORTS.set(file, names);
  }
  return names;
}

function selectorKey(selector: AcceptedProjectRevisionSelectorV2): string {
  return `${selector.acceptedRevisionId}\0${selector.acceptedRecordId}`;
}

function digest(value: unknown): `b3:${string}` {
  return hashCanonicalId("b3:", encoder.encode(canonicalJson(value))) as `b3:${string}`;
}

/** Program normalization options, as the derivation context of every program semantic basis. */
const PROGRAM_DERIVATION_CONTEXT_ID = digest({
  domain: "program-semantic-derivation/2",
  membership: "accepted-source",
  nodeBuiltinImports: "admitted",
  programAmbient: [...relaxedAmbientNames()].sort(compareText),
});
const PROGRAM_IMPORT_RESOLUTION_ID = digest({ domain: "program-import-resolution/2" });

/** The authority of a program semantic basis; the domain keeps it apart from application snapshot ids. */
export function programSemanticAuthorityV1(input: {
  readonly selector: AcceptedProjectRevisionSelectorV2;
  /** Null for an app basis. */
  readonly programId: ProgramId | null;
  readonly program: readonly { readonly path: string; readonly id: string }[];
}): SemanticBasisAuthorityV1 {
  return Object.freeze({
    basisId: digest({
      domain: "program-semantic-basis/2",
      acceptedRecordId: input.selector.acceptedRecordId,
      owner: input.programId ?? "app",
      program: [...input.program].sort((left, right) => compareText(left.path, right.path)),
    }),
    derivationContextId: PROGRAM_DERIVATION_CONTEXT_ID,
    importResolution: PROGRAM_IMPORT_RESOLUTION_ID,
  });
}

// ── App basis ────────────────────────────────────────────────────────────────

/** One accepted application occurrence, normalized with program options. Shared by every program. */
export interface ProgramAppBasisV1 {
  readonly selector: AcceptedProjectRevisionSelectorV2;
  /** Accepted module source by path (the selector-move diff). */
  readonly sources: ReadonlyMap<string, string>;
  /** Application NF by path; unchanged paths keep their objects across selector moves. */
  readonly files: ReadonlyMap<string, NormFile>;
  /** Sorted application module paths. */
  readonly paths: readonly string[];
  readonly semantic: SemanticInvalidationBasisV1;
  /** Per-occurrence reads of the retained publication, memoized once each (see assembly). */
  readonly memo: {
    hostAuthority?: Promise<ProgramHostAuthority>;
    served?: Promise<ReadonlySet<string> | null>;
  };
}

export type ProgramAppBasisResultV1 =
  | { readonly ok: true; readonly app: ProgramAppBasisV1 }
  | { readonly ok: false; readonly error: ProgramCodedErrorV1 };

function appSourcesOf(loaded: LoadedAcceptedRevision): Map<string, string> {
  return new Map(
    loaded.material.source.files
      .filter((file) => file.kind === "module")
      .map((file) => [file.path, decoder.decode(file.bytes)] as const),
  );
}

function issueApp(
  selector: AcceptedProjectRevisionSelectorV2,
  sources: ReadonlyMap<string, string>,
  files: ReadonlyMap<string, NormFile>,
  semantic: SemanticInvalidationBasisV1,
): ProgramAppBasisV1 {
  return Object.freeze({
    selector: Object.freeze({
      acceptedRevisionId: selector.acceptedRevisionId,
      acceptedRecordId: selector.acceptedRecordId,
    }),
    sources,
    files,
    paths: Object.freeze([...files.keys()].sort(compareText)),
    semantic,
    memo: {},
  });
}

/**
 * The app basis of `loaded`. With `previous` (another selector's basis), only the modules whose
 * accepted source changed are normalized, bounded, plus the importers the semantic redrive names;
 * every other module keeps its NF object. Without it, the whole application normalizes once.
 */
export async function programAppBasisAtV1(
  loaded: LoadedAcceptedRevision,
  /** The project's record store: the application text's records. */
  records: CatalogRecordReadsV1,
  previous?: ProgramAppBasisV1,
): Promise<ProgramAppBasisResultV1> {
  const selector = loaded.value;
  if (previous !== undefined && selectorKey(previous.selector) === selectorKey(selector))
    return { ok: true, app: previous };
  const sources = appSourcesOf(loaded);
  try {
    if (previous === undefined) {
      const norm = await normalizeProjectSourcesForDerive(
        [...sources].map(([path, source]) => ({ path, source })),
        {
          ...programNormalizationOptionsV1(),
          catalogRecords: catalogRecordResolverOfHistoryV1(records),
        },
      );
      const files = new Map(norm.files.map((file) => [file.path, file] as const));
      const semantic = bindSemanticInvalidationBasisV1({
        authority: programSemanticAuthorityV1({ selector, programId: null, program: [] }),
        files: norm.files,
      });
      return { ok: true, app: issueApp(selector, sources, files, semantic) };
    }
    const changedSources = [...sources].filter(
      ([path, source]) => previous.sources.get(path) !== source,
    );
    const removed = previous.paths.filter((path) => !sources.has(path));
    const knownPaths: ProjectPathLookup = { has: (path) => sources.has(path) };
    const batch = new Set(changedSources.map(([path]) => path));
    const fileAt = (path: string) =>
      sources.has(path) && !batch.has(path) ? previous.files.get(path) : undefined;
    const normalized =
      changedSources.length === 0
        ? []
        : (
            await normalizeProgramBoundedV1({
              sources: changedSources.map(([path, source]) => ({ path, source })),
              fileAt,
              knownPaths,
              paths: sources.keys(),
              programPaths: new Set(),
              catalogRecords: catalogRecordResolverOfHistoryV1(records),
            })
          ).files;
    const changed = new Map<string, NormFile | null>([
      ...normalized.map((file) => [file.path, file] as const),
      ...removed.map((path) => [path, null] as const),
    ]);
    const files = new Map(previous.files);
    for (const [path, file] of changed)
      if (file === null) files.delete(path);
      else files.set(path, file);
    const successor = await semanticInvalidationSuccessorV1(previous.semantic, {
      authority: programSemanticAuthorityV1({ selector, programId: null, program: [] }),
      changed,
      renormalize: async (paths, view) => {
        const batchPaths = new Set(paths);
        const batchSources = paths.map((path) => ({ path, source: sources.get(path)! }));
        const norm = await normalizeProgramBoundedV1({
          sources: batchSources,
          fileAt: (path) => (batchPaths.has(path) ? undefined : view.file(path)),
          knownPaths,
          paths: sources.keys(),
          programPaths: new Set(),
          catalogRecords: catalogRecordResolverOfHistoryV1(records),
        });
        return new Map(norm.files.map((file) => [file.path, file] as const));
      },
    });
    // Redriven importers carry new NF: the basis's files are the successor's.
    const redriven = successor.redriven.filter((path) => sources.has(path));
    for (const path of redriven) {
      const file = successor.basis.files.find((row) => row.path === path)?.file;
      if (file !== undefined) files.set(path, file);
    }
    return { ok: true, app: issueApp(selector, sources, files, successor.basis) };
  } catch (error) {
    if (error instanceof SemanticInvalidationRefusalV1)
      return { ok: false, error: redriveCodedError(error) };
    if (isProgramCodedErrorV1(error)) return { ok: false, error };
    throw error;
  }
}

/**
 * Whether the application module `modulePath` of `app` still declares the exported binding
 * `exportName` (the default export for `"default"`): what a saved external roster row names.
 */
export function programAppDeclaresExportV1(
  app: ProgramAppBasisV1,
  modulePath: string,
  exportName: string,
): boolean {
  const file = app.files.get(modulePath);
  return file !== undefined && exportDeclarationOfV1(file.nf, exportName) !== undefined;
}

/** The application modules whose NF differs between two app bases (`null`: removed). */
export function programAppChangesV1(
  before: ProgramAppBasisV1,
  after: ProgramAppBasisV1,
): ReadonlyMap<string, NormFile | null> {
  const changed = new Map<string, NormFile | null>();
  if (before === after) return changed;
  for (const [path, file] of after.files)
    if (before.files.get(path) !== file) changed.set(path, file);
  for (const path of before.files.keys()) if (!after.files.has(path)) changed.set(path, null);
  return changed;
}

// ── Program basis ────────────────────────────────────────────────────────────

/** One program module's retained state. */
export interface ProgramModuleStateV1 {
  readonly path: string;
  /** Authored NF: the stored source's normalization, or a covered fill's NF. */
  readonly file: NormFile;
  /** Stored source (material): the submitted text. */
  readonly source: string;
  /** The module's linked view: a relaxed module's inline sites replaced by references. */
  readonly view: NfProjectEnvelope["files"][number];
  readonly directives: SourceExecutionDirectives;
  /** Default-exported top-level declarations: local name and whether it is a `ComponentDecl`. */
  readonly defaults: readonly { readonly localName: string; readonly component: boolean }[];
}

/** One application import of a program module as a candidate external row. */
export type ProgramExternalCandidateV1 = ExternalPartitionDependency & {
  readonly specifier: string;
  readonly targetModulePath: string;
  readonly declarationName: string;
  readonly serverModuleState: boolean;
};

/** A program module's candidate rows (both projections read the same ones) and their refusals. */
export interface ProgramModuleCandidatesV1 {
  readonly external: readonly ProgramExternalCandidateV1[];
  readonly environment: readonly EnvironmentBindingRequirement[];
  readonly diagnostics: readonly ProgramDiagnostic[];
}

/** One module's share of the material rosters, valid for its candidates and both units. */
export interface ProgramModuleSliceV1 {
  readonly candidates: ProgramModuleCandidatesV1;
  readonly client: NfPreparedUnit;
  readonly server: NfPreparedUnit;
  /** Bound application exports, with the target's `"use server"` module-state flag. */
  readonly external: readonly {
    readonly row: ProgramExternalLinkV1;
    readonly serverModuleState: boolean;
  }[];
  readonly environment: readonly ProgramEnvironmentV1[];
  readonly unbound: readonly ProgramUnboundImportV1[];
  readonly nativeQuerySources: readonly ProgramNativeQuerySource[];
  readonly styleCandidates: readonly string[];
}

/** One program at one (revision, selector). */
export interface ProgramBasisV1 {
  readonly programId: ProgramId;
  readonly app: ProgramAppBasisV1;
  /** Execution selection inputs (admission defaults, program profile). */
  readonly configurationKey: string;
  /** Sorted program module paths. */
  readonly paths: readonly string[];
  readonly modules: ReadonlyMap<string, ProgramModuleStateV1>;
  /** Over application and program modules (authored NF). */
  readonly semantic: SemanticInvalidationBasisV1;
  readonly interpreted: InterpretedSuccessorBasisV1;
  readonly candidates: ReadonlyMap<string, ProgramModuleCandidatesV1>;
  readonly slices: ReadonlyMap<string, ProgramModuleSliceV1>;
  /**
   * Each program module's roster-free authored-site rows, as its client unit carries them. Null
   * for a module whose NF has no source provenance (a covered fill's output): its rows
   * are derived when an activation record is built (`programActivationRecordV1`).
   */
  readonly sites: ReadonlyMap<string, readonly AuthoredSiteRosterRow[] | null>;
  readonly material: ProgramMaterialV1;
}

/** The program basis of one revision at one accepted occurrence, for an activation. */
export type ProgramBasisAtResultV1 =
  | {
      readonly ok: true;
      readonly basis: ProgramBasisV1;
      /** The assembly's preparation reports; empty when a retained basis answered. */
      readonly reports: readonly InterpretedPreparationReportV1[];
    }
  | {
      readonly ok: false;
      /** The assembly's refusal at that occurrence (or the occurrence's own). */
      readonly diagnostics: readonly ProgramDiagnostic[];
      /** The occurrence's application, when it normalized: an issuer names the saved row it lost. */
      readonly app?: ProgramAppBasisV1;
    };

/** What successor issuers read the program basis through (the program service). */
export interface ProgramBasisPortV1 {
  programBasisAt(request: {
    readonly revision: { readonly revisionId: string; readonly material: ProgramMaterialV1 };
    readonly occurrence: LoadedAcceptedRevision;
  }): Promise<ProgramBasisAtResultV1>;
  /**
   * `libraries` linked against the extension `occurrence`'s client image binds, so a page of
   * that image loads them beside its own (BUGS #1501). Throws the link's coded refusal when that
   * extension lacks one of their roots. Absent: the admitted closure is issued as it is.
   */
  clientLibrariesAt?(
    libraries: NonNullable<ProgramMaterialV1["clientLibraries"]>,
    occurrence: LoadedAcceptedRevision,
  ): Promise<NonNullable<ProgramMaterialV1["clientLibraries"]>>;
}

const PROGRAM_NF = new WeakMap<ProgramBasisV1, NormProject>();

/** The program's canonical NF: application and program modules in path order. Built once per basis. */
export function programNormV1(basis: ProgramBasisV1): NormProject {
  let norm = PROGRAM_NF.get(basis);
  if (norm === undefined) {
    const files = [
      ...basis.app.files.values(),
      ...basis.paths.map((path) => basis.modules.get(path)!.file),
    ].sort((left, right) => compareText(left.path, right.path));
    norm = Object.freeze({
      files: Object.freeze(files),
      autofixCount: 0,
      rewrites: Object.freeze([]),
      classDegrades: Object.freeze([]),
    });
    PROGRAM_NF.set(basis, norm);
  }
  return norm;
}

const APP_SOURCE_TEXT = new WeakMap<ProgramAppBasisV1, string>();
const SOURCE_IDS = new WeakMap<ProgramBasisV1, `b3:${string}`>();

/**
 * The exact source of the program at its selector: the accepted application modules, then the
 * canonical program modules (`{path, source}` rows), as the program source roster and catalog
 * evidence name it. The application half's canonical text is built once per app basis.
 */
export function programSourceIdV1(basis: ProgramBasisV1): `b3:${string}` {
  let id = SOURCE_IDS.get(basis);
  if (id === undefined) {
    let app = APP_SOURCE_TEXT.get(basis.app);
    if (app === undefined) {
      app = canonicalJson([...basis.app.sources].map(([path, source]) => ({ path, source }))).slice(
        1,
        -1,
      );
      APP_SOURCE_TEXT.set(basis.app, app);
    }
    const program = canonicalJson(
      basis.material.modules.map(({ path, source }) => ({ path, source })),
    ).slice(1, -1);
    id = hashCanonicalId(
      "b3:",
      encoder.encode(`[${app}${app.length > 0 && program.length > 0 ? "," : ""}${program}]`),
    ) as `b3:${string}`;
    SOURCE_IDS.set(basis, id);
  }
  return id;
}

// ── Retention ────────────────────────────────────────────────────────────────

/** Bases per program an activation keeps beside the head (oldest first out). */
const ACTIVATION_BASES_PER_PROGRAM = 4;

export interface ProgramBasesV1 {
  /** The shared app basis of `loaded`: retained, moved from the most recent one, or bound cold. */
  appAt(loaded: LoadedAcceptedRevision): Promise<ProgramAppBasisResultV1>;
  /** The retained basis of exactly `revisionId`, the program's head. */
  head(programId: ProgramId, revisionId: ProgramRevisionId): ProgramBasisV1 | undefined;
  /** The program's retained basis, whatever revision it describes: a warm assembly's predecessor. */
  program(programId: ProgramId): ProgramBasisV1 | undefined;
  /**
   * A committed save (the revision's basis replaces the program's head), or a qualified
   * requalification of the head at another selector (the same revision, moved).
   */
  commit(programId: ProgramId, revisionId: ProgramRevisionId, basis: ProgramBasisV1): void;
  /**
   * The retained basis of `revisionId` at exactly `selector`: the head's, or one an activation kept
   * (`retainActivation`). Undefined when neither is retained.
   */
  at(
    programId: ProgramId,
    revisionId: string,
    selector: AcceptedProjectRevisionSelectorV2,
  ): ProgramBasisV1 | undefined;
  /** Keep a basis an activation assembled (a revision at an image's selector), bounded per program. */
  retainActivation(programId: ProgramId, revisionId: string, basis: ProgramBasisV1): void;
  /** Program end or deletion: drop the program's bases. */
  release(programId: ProgramId): void;
  /** Service close: drop everything. */
  close(): void;
  /** Retained counts (tests and measurement). */
  readonly size: { readonly programs: number; readonly apps: number; readonly activations: number };
}

export function createProgramBasesV1(
  /** The project's record store: the application text's records. */
  records: CatalogRecordReadsV1,
): ProgramBasesV1 {
  const apps = new Map<string, Promise<ProgramAppBasisResultV1>>();
  let latest: { readonly key: string; readonly app: ProgramAppBasisV1 } | undefined;
  const heads = new Map<
    ProgramId,
    { readonly revisionId: ProgramRevisionId; readonly basis: ProgramBasisV1 }
  >();
  /** Per program, activation bases by `revisionId\0selector`, oldest first. */
  const activations = new Map<ProgramId, Map<string, ProgramBasisV1>>();
  const activationKey = (revisionId: string, selector: AcceptedProjectRevisionSelectorV2) =>
    `${revisionId}\0${selectorKey(selector)}`;
  /** Keep the app bases a retained program basis references, and the most recent one. */
  function prune(): void {
    const keep = new Set([...heads.values()].map((entry) => selectorKey(entry.basis.app.selector)));
    for (const kept of activations.values())
      for (const basis of kept.values()) keep.add(selectorKey(basis.app.selector));
    if (latest !== undefined) keep.add(latest.key);
    for (const key of [...apps.keys()]) if (!keep.has(key)) apps.delete(key);
  }
  return Object.freeze({
    appAt(loaded: LoadedAcceptedRevision): Promise<ProgramAppBasisResultV1> {
      const key = selectorKey(loaded.value);
      const known = apps.get(key);
      if (known !== undefined) return known;
      const from = latest?.app;
      const pending = programAppBasisAtV1(loaded, records, from).then(
        (result) => {
          if (result.ok && apps.get(key) === pending) {
            latest = { key, app: result.app };
            prune();
          } else if (!result.ok) apps.delete(key);
          return result;
        },
        (error: unknown) => {
          apps.delete(key);
          throw error;
        },
      );
      apps.set(key, pending);
      return pending;
    },
    head(programId: ProgramId, revisionId: ProgramRevisionId) {
      const entry = heads.get(programId);
      return entry !== undefined && entry.revisionId === revisionId ? entry.basis : undefined;
    },
    program: (programId: ProgramId) => heads.get(programId)?.basis,
    commit(programId: ProgramId, revisionId: ProgramRevisionId, basis: ProgramBasisV1) {
      if (basis.programId !== programId)
        throw new TypeError("Program basis belongs to another program");
      heads.set(programId, Object.freeze({ revisionId, basis }));
      apps.set(
        selectorKey(basis.app.selector),
        Promise.resolve({ ok: true as const, app: basis.app }),
      );
      prune();
    },
    at(programId: ProgramId, revisionId: string, selector: AcceptedProjectRevisionSelectorV2) {
      const head = heads.get(programId);
      if (
        head !== undefined &&
        head.revisionId === revisionId &&
        selectorKey(head.basis.app.selector) === selectorKey(selector)
      )
        return head.basis;
      const kept = activations.get(programId);
      const key = activationKey(revisionId, selector);
      const basis = kept?.get(key);
      if (basis !== undefined) {
        kept!.delete(key);
        kept!.set(key, basis);
      }
      return basis;
    },
    retainActivation(programId: ProgramId, revisionId: string, basis: ProgramBasisV1) {
      if (basis.programId !== programId)
        throw new TypeError("Program basis belongs to another program");
      let kept = activations.get(programId);
      if (kept === undefined) activations.set(programId, (kept = new Map()));
      const key = activationKey(revisionId, basis.app.selector);
      kept.delete(key);
      kept.set(key, basis);
      while (kept.size > ACTIVATION_BASES_PER_PROGRAM) kept.delete(kept.keys().next().value!);
      apps.set(
        selectorKey(basis.app.selector),
        Promise.resolve({ ok: true as const, app: basis.app }),
      );
      prune();
    },
    release(programId: ProgramId) {
      heads.delete(programId);
      activations.delete(programId);
      prune();
    },
    close() {
      heads.clear();
      activations.clear();
      apps.clear();
      latest = undefined;
    },
    get size() {
      let kept = 0;
      for (const bases of activations.values()) kept += bases.size;
      return { programs: heads.size, apps: apps.size, activations: kept };
    },
  });
}
