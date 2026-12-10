import { ecosystemLibraryIdsFromBytes } from "@karst/atlas";
import { isInternalPartitionSpecifier } from "@karst/client-compiler/source-only";
import {
  programClientLibraryLimitsV1,
  ownProgramClientLibraryMaterialV1,
  type ProgramClientLibraryMaterialV1,
  type ProgramClientLibraryRelinkV1,
} from "./program-client-library-material.js";
/**
 * Program assembly.
 *
 * `assembleProgram` turns one complete program source and one
 * durable accepted source occurrence into either coded diagnostics or the
 * admitted material the program store saves (`ProgramMaterialV1`,
 * owned by `programMaterialCodecV1`). It writes nothing.
 *
 * Steps:
 *
 * 1. Paths. Every program module lives at `karst-programs/<programId>/...`.
 *    Accepted application source cannot occupy that root (a collision
 *    refuses), so a program path never names an application module.
 * 2. Directives. The project service's execution-directive scan runs over each program
 *    module. Module `"use esm"` refuses (KST_EXECUTION_PROFILE_UNSUPPORTED
 *    `conflicting-execution-directives`: program declarations are always
 *    interpreted); `"use interpreter"` is accepted and preserved.
 * 3. Normalization. Program modules normalize together with the application's
 *    accepted modules at the selector, with the production derive options and
 *    the `karst/` membership accepted-source preparation uses. A program
 *    export may reuse a name another module exports.
 * 4. Ownership. Linking reads each relaxed program module's linked view
 *    (`programInlineServerView`): every inline `"use server"` site
 *    is replaced by a reference to an appended reserved top-level
 *    `"use server"` function, and client units carry site rows bound to it. The interpreted successor's declaration graph
 *    (`deriveNfProjections`) assigns every program declaration to the
 *    client or server projection; application modules are never owned.
 *    Every exported client component is a client entry; the default-exported
 *    one is the default mount entry (`programClientEntries`).
 * 5. Links. Each application import a projection references becomes one
 *    roster row `{projection, importing module, local, declaring module,
 *    export, ABI}` (`linked-call/1` for FuncDecl/ComponentDecl
 *    exports, `live-value/1` for every other export); component tags
 *    count. Server rows must target a module the accepted server image at the
 *    selector serves; client rows must not bind `"use server"` module state.
 *    Bare package imports become host rows only when exact retained installation
 *    evidence is available: base or ecosystem client bundles, or real server
 *    module bridges. Reserved capability imports bind only on supported hosts;
 *    `node:` builtins refuse.
 *    Imports no projection references are recorded as `unboundImports`.
 *    Server-owned code containing JSX refuses: the server has no renderer.
 * 6. Preparation and qualification. The interpreted successor prepares each projection's units
 *    and record (declaration-grain ownership, component-tag references), keeping only the
 *    external and environment rows each unit's statements use, and qualifies them at the issuer
 *    under the shared module profiles. Client units carry their modules' roster-free
 *    authored-site rows, derived from the canonical normalization. External rows target the
 *    save-check image (`SAVE_CHECK_TARGET`): a saved revision binds an accepted occurrence, not a
 *    served image, and activation writes the actual image into the record's external-target
 *    table (`program-activation-record.ts`).
 * 7. Cross-partition ownership, which neither qualification sees alone.
 * 8. Stored source. Program modules are stored as their submitted text with the NF
 *    module ids of that text; normalizing the stored text again must reproduce those ids. With
 *    the project's `authoring.autoReprint`, a save stores each module it changes (`reprint`) as
 *    its canonical print instead, and normalizing the print must reproduce the id.
 *
 * Covered fast path. A submission carrying
 * `covered` (issued by `programCoveredNfV1` from a trusted template-fill batch) uses that NF
 * instead of step 3, qualifies the fill's modules as covered (module-local relaxed
 * checks exempt; cross-module composition still runs) and stores the text the batch wrote for
 * each changed module (`texts`). The fill's modules carry no site rows. Every other step runs.
 * Activation derives their rows from a normalization of the saved source and qualifies them
 * without coverage, so a fill defect refuses before anything executes.
 */
import { workTimedAsync } from "@karst/crypto/work";
import {
  bindCatalogSourceEvidenceV1,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
  executionDirectivesOfModuleV1,
  type CatalogRecordReadsV1,
  type SourceExecutionDirectives,
} from "@karst/authoring/program-admission";
import {
  hasNoServerCopy,
  isServerModulePackageSpecifier,
} from "@karst/authoring/server-module-packages";
import {
  programCatalogRecordResolverV1,
  type ProgramCatalogRecordReadsV1,
} from "./program-store.js";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import {
  BOUNDED_SERVER_NF_PROFILE,
  type NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
import { hashCanonicalId, isCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import {
  interpretedFactsPortOfBasisV1,
  interpretedResolutionOfPortV1,
  interpretedSuccessorV1,
  SemanticInvalidationRefusalV1,
  semanticInvalidationSuccessorV1,
  type InterpretedFactsPortV1,
  type InterpretedModuleContextV1,
  type InterpretedPreparationReportV1,
  type InterpretedProjectionProducerV1,
  type InterpretedSuccessorResultV1,
} from "@karst/authoring/semantic-invalidation";
import {
  inlineServerViewSiteRows,
  isWithheldStatement,
  programInlineServerView,
  type PreparedNfRecord,
  type NfPreparedUnit,
  type NfResolutionIndex,
} from "@karst/nf-interpreter";
import {
  entityStatementFromNorm,
  harvestClassCandidates,
  nfOccurrenceV1,
  printProject,
  type NormFile,
  type NormProject,
  type ProjectSource,
  commitDirectiveDiagnosticsV1,
} from "@karst/nf-transform";
import {
  admittedQuerySourceDeclaration,
  DEFAULT_EXPORT_NAME,
  forEachRuntimeChild,
  isCanonicalProjectModulePath,
  isImportStatement,
  RELAXED_CLIENT_INVOCATION_RESOURCES,
  someRuntimeChild,
  moduleCodeStatementsV1,
  moduleStatements,
  type CatalogRecordResolverV1,
} from "@karst/nf-core";
import {
  isTrustedNfOutcomeV1,
  type NfOperationsOutcomeV1,
} from "@karst/nf-transform/nf-operations";
import {
  enforceServerOperationPlacementV1,
  isReservedCapabilitySpecifier,
} from "@karst/nf-transform/project";
import type { ProjectPathLookup } from "@karst/nf-core";
import {
  nativeDataDeclarationParts,
  ownProgramNativeQuerySources,
  type ProgramNativeQuerySource,
  declarationLocalNames,
  declaredFunction,
  holeCallName,
  holeImportFacts,
  walkLexicalScopes,
  isProjectSpecifier,
  isServerModuleExport,
  serverModuleExportCallable,
  RELAXED_PROFILE_ID,
  parseAdmissionConfigurationV1,
  resolveModuleExecutionSelection,
  encodeSharedNfExecutionProfile,
  decodeSharedNfExecutionProfile,
  type AdmissionConfigurationV1,
  type InterpreterProfile,
  type SharedNfExecutionProfile,
  type SharedHostBinding,
  type CrossHostLinkRequirement,
  type DeclKey,
  type DeclRecord,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type ExternalPartitionTarget,
  type NfDiagnostic,
  type NfExternalAbi,
  type NfRecordView,
  type NfProjectEnvelope,
  type RelaxedNfExecutionProfile,
  type MeteredResourcePosture,
  type NfExecutionProfile,
  type NormNode,
  type PartitionManifest,
  decodeNfRecordV1,
  type NfRecordV1,
} from "@karst/nf-core";
import {
  Call,
  Ident,
  InlineServerFunction,
  Member,
  Module,
  RouterServerQueryDecl,
} from "@karst/nf-core/nodes";
import { asReleaseImageId, type AuthoredSiteRosterRow } from "@karst/atlas";
import {
  InterpretedClosureMissingError,
  isInterpError,
  issuedServerRecordOf,
  serverModuleOutputPathOf,
  serverInterpreterHostBindings,
} from "@karst/app-host/publication";

import {
  ownProgramCatalogEvidenceV1,
  type ProgramCatalogEvidenceV1,
  type ProgramCatalogInputV1,
} from "./program-catalog-evidence.js";
import { ownProgramAttachmentV1, type ProgramAttachmentV1 } from "./program-attachment.js";
import {
  programAppBasisAtV1,
  programAppChangesV1,
  programNormalizationOptionsV1,
  programNormV1,
  programSemanticAuthorityV1,
  normalizationIssuedV1,
  normalizeProgramBoundedV1,
  type ProgramAppBasisResultV1,
  type ProgramAppBasisV1,
  type ProgramExternalCandidateV1,
  type ProgramModuleCandidatesV1,
  type ProgramModuleSliceV1,
  type ProgramModuleStateV1,
  type ProgramBasisV1,
} from "./program-basis.js";
import { canonicalJson, exactOwnRecord } from "./atomic-store.js";
import { packageNameOf } from "@karst/dependencies/lockfile";
import {
  bareImportRuleOf,
  ecosystemGraphIdentity,
  type ProjectDependencies,
} from "./project-dependencies.js";
import {
  ownProgramId,
  type ProgramId,
  type ProgramSourceFile,
} from "@karst/authoring-surface/program-id";
import {
  PROGRAM_DIAGNOSTICS_MAX,
  PROGRAM_MATERIAL_MAX_BYTES,
  type ProgramDiagnostic,
  type ProgramMaterialCodec,
} from "./program-records.js";
import { retainedProjectPublicationFromAcceptedRevision } from "./publication-store.js";
import {
  acceptedServerArtifactOfPublishedFile,
  projectPublishedFileBytes,
  projectServerDataBytes,
} from "./publication-reader.js";

// ── Constants ────────────────────────────────────────────────────────────────

/** Admission ABI of `ProgramMaterialV1`; part of revision identity. */
const PROGRAM_MATERIAL_ABI = "program-material/4" as const;

/**
 * Root of every program module path. A program module of program `p` lives at
 * `karst-programs/p/<relative path>`. Accepted application source under this
 * root refuses assembly (`namespace-collision`), so the two never collide.
 */
export const PROGRAM_SOURCE_ROOT = "karst-programs" as const;

const PROGRAM_CLIENT_PARTITION_ID = "program-client" as const;
const PROGRAM_SERVER_PARTITION_ID = "program-server" as const;

/**
 * The application bounded server posture (`BOUNDED_SERVER_NF_PROFILE`), except that a visitor or
 * member program keeps 10,000 activation and 100,000 invocation fuel and allocation where
 * application code has 1,000,000 of each.
 */
const ACTIVATION_RESOURCES: MeteredResourcePosture = Object.freeze({
  fuel: 10_000,
  allocation: 10_000,
  deadlineMs: 1_000,
  nfMetering: "deterministic",
});
const INVOCATION_RESOURCES: MeteredResourcePosture = Object.freeze({
  fuel: 100_000,
  allocation: 100_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic",
});

/** The strict member of a program's profile: the bounded server profile at the program postures. */
const PROGRAM_STRICT_PROFILE: NfExecutionProfile = Object.freeze({
  ...BOUNDED_SERVER_NF_PROFILE,
  activationResources: Object.freeze({
    ...BOUNDED_SERVER_NF_PROFILE.activationResources,
    ...ACTIVATION_RESOURCES,
  }),
  invocationResources: Object.freeze({
    ...BOUNDED_SERVER_NF_PROFILE.invocationResources,
    ...INVOCATION_RESOURCES,
  }),
});

function programExecutionProfile(projection: "client" | "server"): RelaxedNfExecutionProfile {
  return Object.freeze({
    id: RELAXED_PROFILE_ID,
    projection,
    interpreterAbi: "interpreter/1",
    crossing: "relaxed",
    externalCallAbi: "linked-call/1",
    liveValueAbi: "live-value/1",
    activationResources: ACTIVATION_RESOURCES,
    invocationResources:
      projection === "client" ? RELAXED_CLIENT_INVOCATION_RESOURCES : INVOCATION_RESOURCES,
  });
}

/** The relaxed profiles this assembly qualifies under, one per projection. */
export const PROGRAM_RELAXED_V1_PROFILES: Readonly<{
  client: RelaxedNfExecutionProfile;
  server: RelaxedNfExecutionProfile;
}> = Object.freeze({
  client: programExecutionProfile("client"),
  server: programExecutionProfile("server"),
});

// ── Material ─────────────────────────────────────────────────────────────────

export type ProgramProjection = "client" | "server";

export interface ProgramModuleV1 {
  /** `karst-programs/<programId>/...`. */
  readonly path: string;
  /** NF module id of `source`. */
  readonly moduleId: `b3:${string}`;
  /** The module's stored text, as submitted; normalizes to `moduleId`. */
  readonly source: string;
  /** Preserved module execution directives. `"use esm"` never reaches material. */
  readonly directives: readonly ("use interpreter" | "use strict-profile" | "use relaxed")[];
}

interface ProgramOwnerV1 {
  readonly modulePath: string;
  readonly localName: string;
  readonly nodeId: `b3:${string}`;
  readonly cellKind: "definition" | "state";
  readonly projection: ProgramProjection;
}

interface ProgramServerEntryV1 {
  readonly entryId: string;
  readonly modulePath: string;
  readonly localName: string;
}

/**
 * One application export a projection binds (the exact external dependency
 * roster). `targetModulePath` is the declaring module, also through a
 * re-exporting module.
 */
export interface ProgramExternalLinkV1 {
  readonly projection: ProgramProjection;
  readonly importingModulePath: string;
  readonly localName: string;
  readonly targetModulePath: string;
  readonly exportName: string;
  readonly abi: NfExternalAbi;
}

export interface ProgramEnvironmentV1 {
  readonly projection: ProgramProjection;
  readonly importingModulePath: string;
  readonly localName: string;
  readonly specifier: string;
  readonly importedName: string;
  readonly bindingClass: "capability" | "library";
}

/**
 * An import in the saved source that no projection references. It binds
 * nothing at activation, but reconciliation compares it with new source like
 * any roster row. `targetModulePath` is the declaring application module, or
 * null for a bare specifier.
 */
export interface ProgramUnboundImportV1 {
  readonly importingModulePath: string;
  readonly localName: string;
  readonly specifier: string;
  readonly targetModulePath: string | null;
  readonly exportName: string;
}

/**
 * The admitted material of one program revision. With the record's scope,
 * program and project it is the revision identity:
 * normalized program (`modules`), declaration ownership (`owners`,
 * `serverEntries`, `crossHostLinks`), execution profile (`profiles`), exact
 * external dependencies (`externalLinks`, `environment`, `unboundImports`)
 * and admission ABI (`abi`). Every array is sorted and duplicate-free.
 * Client entries are not stored: they derive from `modules` and `owners`
 * (`programClientEntries`), so revision identity already covers them.
 */
export interface ProgramMaterialV1 {
  readonly abi: typeof PROGRAM_MATERIAL_ABI;
  readonly modules: readonly ProgramModuleV1[];
  /**
   * Sorted static class candidates of the admitted client projection, unfiltered: rule production
   * is a property of the style epoch, not of the revision.
   */
  readonly styleCandidates?: readonly string[];
  /** Exact installed library closure, independent of the application import roster. */
  readonly clientLibraries?: ProgramClientLibraryMaterialV1;
  readonly owners: readonly ProgramOwnerV1[];
  readonly serverEntries: readonly ProgramServerEntryV1[];
  readonly nativeQuerySources: readonly ProgramNativeQuerySource[];
  readonly crossHostLinks: readonly CrossHostLinkRequirement[];
  readonly externalLinks: readonly ProgramExternalLinkV1[];
  readonly environment: readonly ProgramEnvironmentV1[];
  readonly unboundImports: readonly ProgramUnboundImportV1[];
  readonly catalogEvidence?: ProgramCatalogEvidenceV1;
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly programProfile: InterpreterProfile | null;
  readonly sharedProfiles: Readonly<{
    client: SharedNfExecutionProfile;
    server: SharedNfExecutionProfile;
  }>;
  readonly profiles: Readonly<{
    client: RelaxedNfExecutionProfile;
    server: RelaxedNfExecutionProfile;
  }>;
  /**
   * Present only on an attached program: the attachment contract derived at the revision's
   * `admittedAgainst` base (`program-attachment.ts`). Absent keeps the material of an
   * unattached program byte-identical.
   */
  readonly attachment?: ProgramAttachmentV1;
}

// ── Ports ────────────────────────────────────────────────────────────────────

/**
 * Whether the project already provides a bare package specifier to one projection. `profile` is
 * the importing module's: server packages follow the strict/relaxed split.
 */
export interface ProgramDependencyPort {
  dependsOn(specifier: string, projection: ProgramProjection, profile: InterpreterProfile): boolean;
}

/**
 * Dependency port over the project's dependency state.
 *
 * - Client, and relaxed server code: a direct dependency or a release package
 *   (`bareImportRuleOf`); on the server drizzle-orm only by an authored entry.
 * - Strict server code: the strict roster admits the specifier (`isServerModulePackageSpecifier`)
 *   and the lockfile installs its package.
 */
export function installedProgramDependencies(
  dependencies: Pick<
    ProjectDependencies,
    "manifest" | "installedPackageNames" | "releasePackageNames" | "identity"
  >,
): ProgramDependencyPort {
  const bareImports = bareImportRuleOf(dependencies);
  const packages = dependencies.installedPackageNames;
  return Object.freeze({
    dependsOn: (specifier: string, projection: ProgramProjection, profile: InterpreterProfile) =>
      projection === "client"
        ? bareImports(specifier) === null
        : profile === "relaxed"
          ? bareImports(specifier) === null &&
            !hasNoServerCopy(specifier) &&
            (packageNameOf(specifier) !== "drizzle-orm" ||
              isServerModulePackageSpecifier(specifier))
          : isServerModulePackageSpecifier(specifier) && packages.has(packageNameOf(specifier)),
  });
}

type LoadedAcceptedRevision = Extract<
  Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>,
  { readonly kind: "loaded" }
>;

/**
 * The dependency port of the selected publication, which must belong to the current dependency
 * state. Client specifiers are the session's client libraries when given.
 */
export async function retainedProgramDependencies(
  loaded: LoadedAcceptedRevision,
  clientSpecifiers: readonly string[] | undefined,
  dependencies: Pick<
    ProjectDependencies,
    "identity" | "manifest" | "installedPackageNames" | "releasePackageNames"
  >,
): Promise<ProgramDependencyPort> {
  const intent = loaded.material.deliveryIntent;
  if (intent === undefined)
    throw new TypeError("Program dependencies require an exact retained publication");
  const publication = await retainedProjectPublicationFromAcceptedRevision({ loaded, intent });
  const compiler = publication.receipt.compilerInputs;
  if (
    ecosystemGraphIdentity(dependencies.identity, compiler.sortedRequestedSpecifiers) !==
    compiler.installedGraphIdentity
  ) {
    throw new TypeError("Program dependency installation differs from the selected publication");
  }
  const provided = installedProgramDependencies(dependencies);
  return Object.freeze({
    dependsOn: (specifier: string, projection: ProgramProjection, profile: InterpreterProfile) =>
      projection === "client" && clientSpecifiers !== undefined
        ? PROGRAM_CLIENT_LIBRARY_SPECIFIERS.has(specifier) || clientSpecifiers.includes(specifier)
        : provided.dependsOn(specifier, projection, profile),
  });
}

/**
 * Served `.js` keys (`serverModuleOutputPathOf`) of the application modules
 * the accepted server image at this selector serves, or null when the
 * selector has no retained delivery. Server admission resolves roster rows
 * against the same set (KST_PROGRAM_EXTERNAL_BINDING_MISSING).
 */
type ProgramServedServerModules = (
  loaded: LoadedAcceptedRevision,
) => Promise<ReadonlySet<string> | null>;

/** Production served-module set: the retained accepted server artifact's `serverModules`. */
async function retainedServedServerModules(
  loaded: LoadedAcceptedRevision,
): Promise<ReadonlySet<string> | null> {
  const intent = loaded.material.deliveryIntent;
  if (intent === undefined) return null;
  const publication = await retainedProjectPublicationFromAcceptedRevision({ loaded, intent });
  const files = publication.material.files.filter((file) => file.role === "server-artifact");
  if (files.length !== 1)
    throw new TypeError("retained publication requires exactly one accepted server artifact");
  const artifact = acceptedServerArtifactOfPublishedFile(files[0]!, publication.material.files);
  // Interpreted server modules are the units of the record the image names, stored as the
  // publication's server data; an absent record refuses KST_HISTORY_INTEGRITY_FAILED.
  const recordId = artifact.serverRecordId;
  let record: NfRecordV1 | undefined;
  if (recordId !== undefined) {
    record = issuedServerRecordOf(recordId)?.record;
    if (record === undefined) {
      const bytes = projectServerDataBytes(publication, recordId);
      if (bytes === undefined) throw new InterpretedClosureMissingError(recordId, null);
      record = decodeNfRecordV1(bytes, { verify: "stored" }, (partId) => {
        const part = projectServerDataBytes(publication, partId);
        if (part === undefined) throw new InterpretedClosureMissingError(recordId, partId);
        return part;
      });
    }
  }
  return new Set([
    ...Object.keys(artifact.serverModules ?? {}),
    ...(record?.units ?? []).map((row) => serverModuleOutputPathOf(row.path)),
  ]);
}

/**
 * The NF of a covered template fill: the complete project a trusted NF operation batch
 * produced from retained NF at `selector`. Only `programCoveredNfV1` issues one; assembly refuses
 * any other object.
 */
export interface ProgramCoveredNfV1 {
  /** The occurrence whose application NF `normalized` includes. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  /** Application and program modules after the batch. */
  readonly normalized: NormProject;
  /** The module paths the batch changed: only their NF is the fill's output (the covered modules). */
  readonly changed: readonly string[];
  /** The text the batch wrote for each changed module: the source `normalized` holds its NF of. */
  readonly texts: ReadonlyMap<string, string>;
}

const ISSUED_COVERED = new WeakSet<ProgramCoveredNfV1>();

/**
 * The covered input for one executor outcome, or undefined when the outcome is not trusted
 * (`isTrustedNfOutcomeV1`: every operand a host-issued covered fill fragment). `retained` must be
 * the project the batch started from: every module the batch neither changed nor removed must be
 * the identical retained record, so the application NF is exactly the retained one. A removed
 * module (`outcome.removed`, a blueprint part turned off) leaves the NF.
 */
export function programCoveredNfV1(input: {
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly retained: NormProject;
  readonly outcome: NfOperationsOutcomeV1;
}): ProgramCoveredNfV1 | undefined {
  const { outcome, retained } = input;
  if (outcome.kind !== "applied" || !isTrustedNfOutcomeV1(outcome)) return undefined;
  const changed = new Set(outcome.changed.map((row) => row.path));
  // `module.remove` drops a module (a blueprint part turned off).
  const removed = new Set(outcome.removed ?? []);
  const before = new Map(retained.files.map((file) => [file.path, file]));
  for (const file of outcome.files) {
    if (!changed.has(file.path) && before.get(file.path) !== file) {
      throw new TypeError(`covered NF does not start from the retained module ${file.path}`);
    }
  }
  if (
    retained.files.some(
      (file) => !removed.has(file.path) && !outcome.files.some((row) => row.path === file.path),
    )
  ) {
    throw new TypeError("covered NF dropped a retained module");
  }
  const covered: ProgramCoveredNfV1 = Object.freeze({
    selector: Object.freeze({
      acceptedRevisionId: input.selector.acceptedRevisionId,
      acceptedRecordId: input.selector.acceptedRecordId,
    }),
    normalized: Object.freeze({
      files: outcome.files,
      autofixCount: 0,
      rewrites: Object.freeze([]),
      classDegrades: retained.classDegrades,
    }),
    changed: Object.freeze([...changed].sort(compareText)),
    texts: new Map(outcome.changed.map((row) => [row.path, row.text] as const)),
  });
  ISSUED_COVERED.add(covered);
  return covered;
}

export interface ProgramAssemblyInput {
  readonly programId: ProgramId;
  /** The complete program: every module, each under `karst-programs/<programId>/`. */
  readonly files: readonly ProgramSourceFile[];
  /** The exact durable accepted source occurrence the program links against. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly programProfile?: InterpreterProfile | null;
  readonly admissionConfiguration?: AdmissionConfigurationV1;
  readonly catalogInput?: ProgramCatalogInputV1;
  /** Retained data for requalification; new updates must carry a host-issued catalogInput. */
  readonly catalogEvidence?: ProgramCatalogEvidenceV1;
  /**
   * A covered template fill's NF (`programCoveredNfV1`); `files` must hold its changed modules' texts. The
   * fast path applies when its selector is `selector`; otherwise the submission is assembled from
   * `files` as usual.
   */
  readonly covered?: ProgramCoveredNfV1;
  /**
   * The project's `authoring.autoReprint` on a save: the paths whose submitted
   * text is not the stored head's. Each is stored as its canonical print. Absent on every other
   * assembly, which stores the text it is given.
   */
  readonly reprint?: ReadonlySet<string>;
  /**
   * An attached program's recorded contract (the program service derives it at the save base),
   * carried into the material verbatim (owned, never derived here). Requalification passes the
   * saved value through unchanged.
   */
  readonly attachment?: ProgramAttachmentV1 | null;
  /**
   * The predecessor's retained program basis (warm assembly: only changed modules are normalized,
   * checked and prepared), or `"missing"` when a predecessor revision exists but its basis was not
   * retained (the interpreted successor's `retained-basis-missing` cold reason). Absent: an opening.
   */
  readonly basis?: ProgramBasisV1 | "missing";
}

export interface ProgramAssemblyPorts {
  readonly history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision">;
  /** Record stores: the program's, for its texts, and the project's, for the application's. */
  readonly records: {
    readonly program: ProgramCatalogRecordReadsV1;
    readonly project: CatalogRecordReadsV1;
  };
  readonly dependencies: ProgramDependencyPort;
  /** Defaults to `retainedServedServerModules`. Read only when a server row exists. */
  readonly servedServerModules?: ProgramServedServerModules;
  /**
   * Installed identities host bindings bind against. Production augments the retained app
   * publication with the session's admitted partition; isolated tests may supply exact identities.
   * The default reads the occurrence's retained publication (`retainedProgramHostAuthority`).
   */
  readonly hostAuthority?: (
    loaded: LoadedAcceptedRevision,
    projections: readonly ProgramHostAuthorityProjection[],
  ) => Promise<ProgramHostAuthority>;
  /**
   * `loaded`: the occurrence the program is assembled at, whose installed partition links them.
   * `relink`: an issue's relink against its client image's extension (`programClientLibrariesForV1`).
   */
  readonly clientLibraries?: (
    specifiers: readonly string[],
    loaded: LoadedAcceptedRevision,
    relink?: ProgramClientLibraryRelinkV1,
  ) => Promise<ProgramClientLibraryMaterialV1>;
  /**
   * The shared app basis of the loaded occurrence (the service retains one per selector). Absent:
   * moved from the predecessor basis's app basis, or normalized cold.
   */
  readonly appBasis?: (loaded: LoadedAcceptedRevision) => Promise<ProgramAppBasisResultV1>;
}

export type ProgramAssemblyResult =
  | {
      readonly ok: true;
      readonly material: ProgramMaterialV1;
      /**
       * Canonical NF of the occurrence's application source plus `material.modules`: exactly what
       * normalizing the saved source with that application source yields (or on the fast path the
       * covered NF that template-set checks establish it equals). Built
       * from `basis` on first read.
       */
      readonly normalized: NormProject;
      /**
       * The covered fast path ran: normalization was skipped, and the
       * fill's modules qualified as covered.
       */
      readonly fastPath: boolean;
      /** The successor program basis: what a save retains and the next assembly advances. */
      readonly basis: ProgramBasisV1;
      /** The interpreted successor's work report, one per projection. */
      readonly reports: readonly InterpretedPreparationReportV1[];
      /**
       * The cold preparation of each projection: NF record, units (bytes and ids) and the
       * admitted view. One per projection per assembly; the successor issuers
       * read the record and units from here instead of preparing again.
       */
      readonly prepared: Readonly<Record<ProgramProjection, PreparedNfRecord>>;
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

// ── Diagnostics ──────────────────────────────────────────────────────────────

type ProgramSourceReason =
  | "invalid-path"
  | "outside-program"
  | "duplicate-path"
  | "empty-program"
  | "namespace-collision"
  | "too-large";

type ProgramLinkReason = "namespace-import" | "wrong-projection" | "server-image-unavailable";

/** KST_ADMISSION_ARTIFACT_MISMATCH reasons program assembly raises for its own invariants (system faults). */
export type ProgramInvariantReason =
  | "program-ownership-mismatch"
  | "program-link-mismatch"
  | "program-canonical-source-mismatch";

type Params = { readonly [key: string]: string | readonly string[] | null };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function compareText(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

/** Freeze a JSON-shaped value completely, including members of already frozen containers. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

function diagnostic(
  code: string,
  fault: "user" | "system",
  message: string,
  repairId: string,
  params: Params,
): ProgramDiagnostic {
  return deepFreeze({ code, fault, message, repair: { id: repairId, params } });
}

function sourceDiagnostic(reason: ProgramSourceReason, path: string | null): ProgramDiagnostic {
  return diagnostic(
    "KST_PROGRAM_SOURCE_INVALID",
    "user",
    `Program source refused (${reason})${path === null ? "" : `: ${path}`}`,
    "fix-program-paths",
    { reason, path },
  );
}

function linkDiagnostic(
  reason: ProgramLinkReason,
  /** Null when the import refuses before any projection references it. */
  projection: ProgramProjection | null,
  importingModulePath: string,
  localName: string,
  module: string,
  exportName: string,
): ProgramDiagnostic {
  return diagnostic(
    "KST_PROGRAM_LINK_REFUSED",
    "user",
    `Program link refused (${reason}): ${importingModulePath}#${localName} -> ${module}#${exportName}`,
    "revise-program-link",
    { reason, projection, importingModulePath, localName, module, export: exportName },
  );
}

/**
 * Library specifiers the program client binding serves from the page's served
 * library module (`@karst/client-runtime` `program-client-binding.ts`
 * `LIBRARY_SPECIFIERS`). Other packages require the exact retained ecosystem bundle.
 */
const PROGRAM_CLIENT_LIBRARY_SPECIFIERS: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/signals",
]);

function dependencyDiagnostic(
  reason:
    | "missing-dependency"
    | "node-builtin"
    | "server-package-unsupported"
    | "client-package-unsupported"
    | "client-export-unsupported"
    | "capability-unsupported",
  specifier: string,
  importingModulePath: string,
  projection: ProgramProjection | null,
): ProgramDiagnostic {
  const packageName = packageNameOf(specifier);
  const params = { reason, specifier, package: packageName, importingModulePath, projection };
  if (reason === "node-builtin") {
    return diagnostic(
      "KST_PROGRAM_IMPORT_NOT_BINDABLE",
      "user",
      `Programs cannot import the Node builtin ${specifier}`,
      "remove-program-import",
      params,
    );
  }
  if (reason === "client-package-unsupported") {
    return diagnostic(
      "KST_PROGRAM_IMPORT_NOT_BINDABLE",
      "user",
      `Program client package ${specifier} is absent from the admitted installed ecosystem bundle`,
      "remove-program-import",
      params,
    );
  }
  if (reason === "client-export-unsupported") {
    return diagnostic(
      "KST_PROGRAM_IMPORT_NOT_BINDABLE",
      "user",
      `Program client code imports a name of ${specifier} the library partition does not hold: it holds ${specifier} ` +
        "only as a dependency of another installed package, with the names that package uses",
      "remove-program-import",
      params,
    );
  }
  if (reason === "capability-unsupported") {
    return diagnostic(
      "KST_PROGRAM_IMPORT_NOT_BINDABLE",
      "user",
      `Program ${projection} code cannot bind this Karst capability import from ${specifier}; server capabilities require an exact admitted host binding`,
      "remove-program-import",
      params,
    );
  }
  if (reason === "server-package-unsupported") {
    return diagnostic(
      "KST_PROGRAM_IMPORT_NOT_BINDABLE",
      "user",
      `Program server code cannot import the package ${specifier}: the server runtime does not bind package imports`,
      "remove-program-import",
      params,
    );
  }
  return diagnostic(
    "KST_PROGRAM_PACKAGE_NOT_PROVIDED",
    "user",
    `Program imports ${specifier}, but the project does not provide ${packageName} to its ${projection} code`,
    "add-direct-dependency",
    params,
  );
}

function invariantDiagnostic(
  reason: ProgramInvariantReason,
  detail: Readonly<Record<string, string>>,
): ProgramDiagnostic {
  return diagnostic(
    "KST_ADMISSION_ARTIFACT_MISMATCH",
    "system",
    `KST_ADMISSION_ARTIFACT_MISMATCH ${reason}: ${Object.values(detail).join(" ")}`,
    "report-system-fault",
    { reason, ...detail },
  );
}

/**
 * KST_UNFILLED_TEMPLATE_HOLE: any reference to a `hole` bound from `karst/templates` in a program module, a call or
 * any other use. The slot is the literal name when the reference is a recognized call, otherwise
 * the local binding name.
 */
function leftoverHoleDiagnostics(file: NormFile): readonly ProgramDiagnostic[] {
  const facts = holeImportFacts(file.imports);
  if (facts === undefined) return [];
  const slots = new Set<string>();
  walkLexicalScopes(file.nf, (node, bound, _top, ancestors) => {
    if (!Ident.is(node)) return;
    const name = Ident.name(node);
    if (!facts.holeLocals.has(name) || bound(name)) return;
    const parent = ancestors.at(-1);
    const called = parent === undefined ? undefined : holeCallName(parent, facts, bound);
    slots.add(
      called?.kind === "hole" &&
        parent !== undefined &&
        Call.is(parent) &&
        Call.callee(parent) === node
        ? called.name
        : name,
    );
  });
  return [...slots]
    .sort(compareText)
    .map((slot) =>
      diagnostic(
        "KST_UNFILLED_TEMPLATE_HOLE",
        "user",
        `Program module ${file.path} references the template hole ${JSON.stringify(slot)}; a hole must be filled before the program runs`,
        "remove-template-hole",
        { slot },
      ),
    );
}

/** A program module as linking reads it: canonical NF, or its program linked view. */
type ProgramLinkFile = Pick<NormFile, "path" | "nf" | "imports">;

function jsonParams(value: Readonly<Record<string, unknown>>): Params {
  return JSON.parse(JSON.stringify(value)) as Params;
}

/** An NF diagnostic (KST_EXECUTION_PROFILE_UNSUPPORTED and others) as a program diagnostic. */
export function programDiagnosticOfNfV1(row: NfDiagnostic): ProgramDiagnostic {
  const at = [row.modulePath, row.localName].filter((part) => part !== undefined).join("#");
  return diagnostic(
    row.code,
    row.fault,
    `${row.code} ${row.reason}${at === "" ? "" : ` at ${at}`}`,
    row.repair.id,
    jsonParams({
      ...(row.modulePath === undefined ? {} : { modulePath: row.modulePath }),
      ...(row.localName === undefined ? {} : { localName: row.localName }),
      ...row.repair.params,
    }),
  );
}

interface CodedError {
  readonly code: string;
  readonly fault?: unknown;
  readonly message: string;
  readonly repair: { readonly id: string; readonly params?: unknown };
}

function isCodedError(error: unknown): error is CodedError {
  if (typeof error !== "object" || error === null) return false;
  const row = error as Partial<CodedError>;
  return (
    typeof row.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(row.code) &&
    typeof row.message === "string" &&
    typeof row.repair === "object" &&
    row.repair !== null &&
    typeof row.repair.id === "string"
  );
}

function fromCodedError(error: CodedError): ProgramDiagnostic {
  const params = error.repair.params;
  const record =
    typeof params === "object" && params !== null && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : {};
  const message =
    encoder.encode(error.message).byteLength > 4096 ? `${error.code} refusal` : error.message;
  return diagnostic(
    error.code,
    error.fault === "system" ? "system" : "user",
    message || error.code,
    error.repair.id,
    jsonParams(record),
  );
}

/** A coded normalization refusal as a program diagnostic. */
export function programCodedErrorDiagnosticV1(error: CodedError): ProgramDiagnostic {
  return fromCodedError(error);
}

/** An NF refusal as a program diagnostic. */
export function programNfDiagnosticV1(row: NfDiagnostic): ProgramDiagnostic {
  return programDiagnosticOfNfV1(row);
}

/** A KST_ADMISSION_ARTIFACT_MISMATCH program derivation invariant (system fault). */
export function programInvariantDiagnosticV1(
  reason: ProgramInvariantReason,
  detail: Readonly<Record<string, string>>,
): ProgramDiagnostic {
  return invariantDiagnostic(reason, detail);
}

/** Duplicate-free, deterministically ordered and bounded like the store's closed diagnostic list. */
export function programCanonicalDiagnosticsV1(
  diagnostics: readonly ProgramDiagnostic[],
): readonly ProgramDiagnostic[] {
  return canonicalDiagnostics(diagnostics);
}

/** Duplicate-free, deterministically ordered and bounded like the store's closed diagnostic list. */
function canonicalDiagnostics(
  diagnostics: readonly ProgramDiagnostic[],
): readonly ProgramDiagnostic[] {
  const unique = new Map<string, ProgramDiagnostic>();
  for (const row of diagnostics) unique.set(canonicalJson(row), row);
  const sorted = [...unique.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([, row]) => row);
  return Object.freeze(sorted.slice(0, PROGRAM_DIAGNOSTICS_MAX));
}

function refused(diagnostics: readonly ProgramDiagnostic[]): ProgramAssemblyResult {
  return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
}

// ── Save-time link targets ───────────────────────────────────────────────────

/**
 * The linker needs a target on every external row. A saved revision binds an
 * accepted source occurrence, not a served image, and activation writes the pinned image's real
 * `external-image` targets. Save-time preparation therefore uses one constant
 * `external-image` target whose image id is a domain-separated digest: the
 * target shape and partition id match activation, and the id cannot equal a
 * real `ReleaseImageId`. It names no selector, so a selector move leaves every unit's
 * candidate rows, and an unchanged program's record, as they were.
 */
const SAVE_CHECK_TARGET: ExternalPartitionTarget = Object.freeze({
  kind: "external-image",
  releaseImageId: asReleaseImageId(
    hashCanonicalId(
      "b3:",
      encoder.encode(canonicalJson({ domain: "program-save-check-image-v3" })),
    ),
  ),
  // The source image's ESM partition (server-host `SOURCE_IMAGE_ESM_PARTITION_ID`).
  partitionId: "esm",
});

// ── Assembly ─────────────────────────────────────────────────────────────────

const bindingKey = (modulePath: string, localName: string): string => `${modulePath}#${localName}`;

type ExternalCandidate = ProgramExternalCandidateV1;

interface CandidateLinks {
  readonly external: ReadonlyMap<string, ExternalCandidate>;
  readonly environment: ReadonlyMap<string, EnvironmentBindingRequirement>;
}

/** The declaration a carried project import binds, by the caller's resolution. */
interface ImportLookup {
  imported(path: string, local: string): DeclKey | undefined;
  declaration(key: DeclKey): DeclRecord | undefined;
}

/**
 * One candidate row per application or bare import of a program module. The
 * application import resolves through the linker's own resolution, so a
 * re-exported name targets its declaring module.
 */
function candidateLinks(
  programFiles: readonly Pick<ProgramLinkFile, "path" | "imports">[],
  programPaths: ReadonlySet<string>,
  lookup: ImportLookup,
  target: ExternalPartitionTarget,
  diagnostics: ProgramDiagnostic[],
): CandidateLinks {
  const external = new Map<string, ExternalCandidate>();
  const environment = new Map<string, EnvironmentBindingRequirement>();
  for (const file of programFiles) {
    for (const binding of file.imports) {
      const key = bindingKey(file.path, binding.local);
      if (isProjectSpecifier(binding.specifier)) {
        if (binding.imported === "*") {
          diagnostics.push(
            linkDiagnostic(
              "namespace-import",
              null,
              file.path,
              binding.local,
              binding.specifier,
              "*",
            ),
          );
          continue;
        }
        // A program link names its target by export name, which a default declaration lacks.
        if (binding.imported === DEFAULT_EXPORT_NAME) {
          diagnostics.push(
            diagnostic(
              "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
              "user",
              `KST_IMPORT_EXPORT_FORM_UNSUPPORTED: program module ${file.path} default-imports ${JSON.stringify(binding.specifier)} as ${binding.local}; ` +
                "a program module imports project and program declarations by name: export the declaration by name and use a named import",
              "use-named",
              {
                importingModulePath: file.path,
                localName: binding.local,
                specifier: binding.specifier,
              },
            ),
          );
          continue;
        }
        const declared = lookup.imported(file.path, binding.local);
        const record = declared === undefined ? undefined : lookup.declaration(declared);
        if (declared === undefined || record === undefined || !record.exported) {
          // Normalization refuses an unresolved import (KST_UNRESOLVED_IMPORT) before this point.
          diagnostics.push(
            invariantDiagnostic("program-link-mismatch", {
              binding: key,
              specifier: binding.specifier,
            }),
          );
          continue;
        }
        if (programPaths.has(declared.modulePath)) continue; // a program-to-program binding
        external.set(
          key,
          Object.freeze({
            localSlot: `external:${key}`,
            importingModulePath: file.path,
            localName: binding.local,
            target,
            exportName: binding.imported,
            // A function by name, `function` or `const` arrow, is called.
            callAbi:
              record.declKind === "ComponentDecl" ||
              declaredFunction(record.declaration) !== undefined
                ? ("linked-call/1" as const)
                : ("live-value/1" as const),
            specifier: binding.specifier,
            targetModulePath: declared.modulePath,
            declarationName: declared.localName,
            // A `"use server"` export of an arrow or function expression is a server function, not state.
            serverModuleState:
              isServerModuleExport(record.declaration) &&
              serverModuleExportCallable(record.declaration) === undefined,
          }),
        );
        continue;
      }
      if (binding.specifier.startsWith("node:")) {
        diagnostics.push(dependencyDiagnostic("node-builtin", binding.specifier, file.path, null));
        continue;
      }
      // A program host binding names its package export by name; a default import has none.
      if (binding.imported === DEFAULT_EXPORT_NAME) {
        diagnostics.push(
          diagnostic(
            "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
            "user",
            `KST_IMPORT_EXPORT_FORM_UNSUPPORTED: program module ${file.path} default-imports ${JSON.stringify(binding.specifier)} as ${binding.local}; ` +
              "a program module imports a package by export name: use a named import",
            "use-named",
            {
              importingModulePath: file.path,
              localName: binding.local,
              specifier: binding.specifier,
            },
          ),
        );
        continue;
      }
      environment.set(
        key,
        Object.freeze({
          localSlot: `environment:${key}`,
          importingModulePath: file.path,
          localName: binding.local,
          specifier: binding.specifier,
          importedName: binding.imported,
          bindingClass: isReservedCapabilitySpecifier(binding.specifier)
            ? ("capability" as const)
            : ("library" as const),
        }),
      );
    }
  }
  return { external, environment };
}

function linkerRow(row: ExternalCandidate): ExternalPartitionDependency {
  return {
    localSlot: row.localSlot,
    importingModulePath: row.importingModulePath,
    localName: row.localName,
    target: row.target,
    exportName: row.exportName,
    callAbi: row.callAbi,
  };
}

// ── Client entries ───────────────────────────────────────────────────────────

/** Entry id of a client component entry; server entries are `server:<modulePath>#<name>@<closure digest>`. */
function programClientEntryId(modulePath: string, localName: string): string {
  return `client:${modulePath}#${localName}`;
}

type ProgramEntryRow = PartitionManifest["entries"][number];

type ProgramClientEntryReason = "ambiguous-default" | "default-not-component";

function clientEntryDiagnostic(
  reason: ProgramClientEntryReason,
  candidates: readonly string[],
): ProgramDiagnostic {
  return diagnostic(
    "KST_PROGRAM_CLIENT_ENTRY_INVALID",
    "user",
    reason === "ambiguous-default"
      ? `Program has more than one default export: ${candidates.join(", ")}`
      : `Program default export is not a client component: ${candidates.join(", ")}`,
    "resubmit-program",
    { reason, candidates: [...candidates] },
  );
}

/** What a projection's host authority is read for: its manifest with the rows its statements use. */
export interface ProgramHostAuthorityProjection {
  readonly projection: ProgramProjection;
  readonly manifest: PartitionManifest;
}

/** Installed identities host bindings bind against (see `ProgramAssemblyPorts.hostAuthority`). */
export interface ProgramHostAuthority {
  readonly clientLibraryId: string | null;
  readonly clientEcosystem: ReadonlyMap<string, string>;
  readonly serverModules: Readonly<Record<string, string>>;
}
export async function retainedProgramHostAuthority(
  loaded: LoadedAcceptedRevision,
  projections: readonly ProgramHostAuthorityProjection[],
): Promise<ProgramHostAuthority> {
  if (projections.every((linked) => linked.manifest.environment.length === 0))
    return { clientLibraryId: null, clientEcosystem: new Map(), serverModules: {} };
  const intent = loaded.material.deliveryIntent;
  if (intent === undefined)
    throw new TypeError("Program host imports require actual retained installation evidence");
  const publication = await retainedProjectPublicationFromAcceptedRevision({ loaded, intent });
  const artifacts = publication.material.files.filter((file) => file.role === "server-artifact");
  const serverModules =
    artifacts.length === 1
      ? (acceptedServerArtifactOfPublishedFile(artifacts[0]!, publication.material.files)
          .serverModules ?? {})
      : {};
  const compiler = publication.receipt.compilerInputs;
  const clientEcosystem = new Map<string, string>();
  if (compiler.ecosystemModuleHash !== null) {
    const module = publication.material.files.find(
      (file) => file.role === "client-module" && file.digest === compiler.ecosystemModuleHash,
    );
    if (module === undefined)
      throw new TypeError("Program host imports lack the retained ecosystem module");
    const ids = ecosystemLibraryIdsFromBytes(projectPublishedFileBytes(module));
    for (const specifier of compiler.sortedRequestedSpecifiers) {
      const id = ids[specifier];
      if (id === undefined)
        throw new TypeError(`Program host import ${specifier} lacks its installed identity`);
      clientEcosystem.set(specifier, id);
    }
  }
  return { clientLibraryId: compiler.baseClientLibraryHash, clientEcosystem, serverModules };
}
/**
 * Server host bindings. Derivation refuses with an interpreter-coded fault (KST_INTERPRETER_EVALUATION_INVALID) when the
 * retained publication has no installed bridge for a server import; that fault has a code but no
 * typed repair, so it is rethrown as a coded error the assembly refusal path reads.
 */
function programServerHostBindings(
  ...args: Parameters<typeof serverInterpreterHostBindings>
): readonly SharedHostBinding[] {
  try {
    return serverInterpreterHostBindings(...args);
  } catch (error) {
    if (!isInterpError(error)) throw error;
    throw Object.assign(new Error(error.message), {
      code: error.code,
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { reason: "host-binding-unavailable", projection: "server" },
      },
    });
  }
}
/** The per-module profile rows of a program, from its directives and admission configuration. */
function programModuleProfiles(input: {
  readonly paths: Iterable<string>;
  readonly directives: ReadonlyMap<string, SourceExecutionDirectives>;
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly programProfile: InterpreterProfile | null;
}): SharedNfExecutionProfile["modules"] {
  return [...input.paths]
    .map((path) => {
      const resolved = resolveModuleExecutionSelection({
        sourceOwner: "program",
        defaults: input.admissionConfiguration,
        directives: input.directives.get(path)!,
        ...(input.programProfile === null ? {} : { programProfile: input.programProfile }),
      });
      if (!resolved.ok)
        throw new TypeError(`Program profile selection refused ${path}: ${resolved.reason}`);
      return { modulePath: path, profile: resolved.selection.interpreterProfile };
    })
    .sort((a, b) => compareText(a.modulePath, b.modulePath));
}

/** Host bindings of a projection's used environment rows. */
function programHostBindingRows(
  projection: ProgramProjection,
  environment: readonly EnvironmentBindingRequirement[],
  modules: SharedNfExecutionProfile["modules"],
  authority: ProgramHostAuthority,
): readonly SharedHostBinding[] {
  const selected = new Map(modules.map((module) => [module.modulePath, module.profile]));
  return projection === "server"
    ? programServerHostBindings(
        { environment } as PartitionManifest,
        modules,
        authority.serverModules,
      )
    : environment
        .map((row) => {
          if (authority.clientLibraryId === null)
            throw new TypeError("Program client library has no retained identity");
          const installedLibraryId = PROGRAM_CLIENT_LIBRARY_SPECIFIERS.has(row.specifier)
            ? authority.clientLibraryId
            : authority.clientEcosystem.get(row.specifier);
          if (installedLibraryId === undefined)
            throw new TypeError(
              `Program client package ${row.specifier} has no retained installed identity`,
            );
          const profile = selected.get(row.importingModulePath)!;
          return {
            slot: row.localSlot,
            installedLibraryId,
            specifier: row.specifier,
            exportName: row.importedName,
            profile,
            operation: "live" as const,
            adapter:
              profile === "strict" ? ("strict-data/v1" as const) : ("relaxed-live/v1" as const),
          };
        })
        .sort((a, b) => compareText(a.slot, b.slot));
}

function sharedProgramProfile(input: {
  readonly projection: ProgramProjection;
  readonly modules: SharedNfExecutionProfile["modules"];
  readonly hostBindings: readonly SharedHostBinding[];
  readonly callGrants: SharedNfExecutionProfile["callGrants"];
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly programProfile: InterpreterProfile | null;
}): SharedNfExecutionProfile {
  const projection = input.projection;
  return decodeSharedNfExecutionProfile(
    encodeSharedNfExecutionProfile({
      id: "unified-interpreter/v1",
      sourceOwner: "program",
      projection,
      defaults: {
        defaultExecutor: input.admissionConfiguration.defaultExecutor,
        interpreterProfile: input.admissionConfiguration.interpreterProfile,
      },
      programProfile: input.programProfile,
      modules: input.modules,
      relaxed: PROGRAM_RELAXED_V1_PROFILES[projection],
      strict: PROGRAM_STRICT_PROFILE,
      hostBindings: input.hostBindings,
      callGrants: input.callGrants,
    }),
  );
}

/** The partition facts the cross-partition check reads. */
export interface ProgramPartitionFacts {
  readonly partition: Pick<
    PartitionManifest,
    "partitionId" | "ownedModules" | "owned" | "crossHostLinks"
  >;
  readonly modules: readonly Pick<NfRecordView["modules"][number], "path" | "body">[];
  readonly entries: readonly Pick<NfRecordView["entries"][number], "entryId">[];
}

/**
 * Cross-partition checks neither qualification sees alone: both partitions
 * own the same program module set; every program declaration and state cell
 * has exactly one owner across them; each non-import statement is evaluated
 * by exactly one; every client cross-host row names a server entry. A failure
 * is a derivation invariant (KST_ADMISSION_ARTIFACT_MISMATCH `program-ownership-mismatch`).
 */
export function checkProgramPartitionOwnership(
  programFiles: readonly Pick<NormFile, "path" | "nf">[],
  client: ProgramPartitionFacts,
  server: ProgramPartitionFacts,
): readonly ProgramDiagnostic[] {
  const diagnostics: ProgramDiagnostic[] = [];
  const mismatch = (detail: Readonly<Record<string, string>>) =>
    diagnostics.push(invariantDiagnostic("program-ownership-mismatch", detail));
  const expectedModules = programFiles
    .map((file) => `${file.path}\0${file.nf.id}`)
    .sort(compareText)
    .join("\n");
  for (const program of [client, server]) {
    const modules = program.partition.ownedModules
      .map((row) => `${row.modulePath}\0${row.moduleId}`)
      .sort(compareText)
      .join("\n");
    if (modules !== expectedModules)
      mismatch({ partition: program.partition.partitionId, check: "module-set" });
  }
  const serverEntries = new Set(server.entries.map((entry) => entry.entryId));
  for (const link of client.partition.crossHostLinks ?? []) {
    if (
      link.serverPartitionId !== server.partition.partitionId ||
      !serverEntries.has(link.entryId)
    ) {
      mismatch({
        binding: bindingKey(link.importingModulePath, link.localName),
        check: "cross-host-entry",
      });
    }
  }
  const owners = new Map<string, number>();
  for (const program of [client, server]) {
    const hostOwners = new Set<string>();
    for (const row of program.partition.owned) {
      const key = bindingKey(row.modulePath, row.localName);
      if (hostOwners.has(key))
        mismatch({
          binding: key,
          check: "owner-overlap",
          partition: program.partition.partitionId,
        });
      hostOwners.add(key);
      owners.set(key, (owners.get(key) ?? 0) + 1);
    }
  }
  const bodies = new Map<string, number>();
  for (const program of [client, server]) {
    for (const module of program.modules) {
      for (const node of module.body) {
        if (isImportStatement(node)) continue;
        const key = `${module.path}\0${node.id}`;
        bodies.set(key, (bodies.get(key) ?? 0) + 1);
      }
    }
  }
  for (const file of programFiles) {
    // The module's assembly record is metadata, and an empty top-level block evaluates nothing
    // (`isWithheldStatement`): no projection owns or evaluates either.
    moduleCodeStatementsV1(file.nf).forEach((node, position) => {
      if (isImportStatement(node) || isWithheldStatement(node)) return;
      const names = declarationLocalNames(node);
      for (const localName of names) {
        const count = owners.get(bindingKey(file.path, localName)) ?? 0;
        if (count === 0)
          mismatch({ binding: bindingKey(file.path, localName), check: "owner-gap" });
      }
      const evaluated = bodies.get(`${file.path}\0${node.id}`) ?? 0;
      if (evaluated === 0 && names.length === 0) {
        mismatch({
          binding: bindingKey(file.path, `statement:${position}`),
          check: evaluated === 0 ? "evaluation-gap" : "evaluation-overlap",
        });
      }
    });
  }
  return diagnostics;
}

/** The bound roster rows assembly checks, with each external row's `"use server"` module-state flag. */
interface CheckedRoster {
  readonly external: readonly {
    readonly row: ProgramExternalLinkV1;
    readonly serverModuleState: boolean;
  }[];
  readonly environment: readonly ProgramEnvironmentV1[];
}

/**
 * Wrong-way crossings and package availability, per bound row. Server rows
 * must name a module the accepted server image serves. Client rows
 * must not bind `"use server"` module state; library rows need the package
 * for their projection.
 */
async function checkRoster(
  roster: CheckedRoster,
  served: () => Promise<ReadonlySet<string> | null>,
  ports: ProgramAssemblyPorts,
  diagnostics: ProgramDiagnostic[],
  profileOf: (modulePath: string) => InterpreterProfile,
): Promise<void> {
  let servedModules: ReadonlySet<string> | null | undefined;
  for (const { row, serverModuleState } of roster.external) {
    if (row.projection === "client") {
      if (serverModuleState) {
        diagnostics.push(
          linkDiagnostic(
            "wrong-projection",
            "client",
            row.importingModulePath,
            row.localName,
            row.targetModulePath,
            row.exportName,
          ),
        );
      }
      continue;
    }
    if (servedModules === undefined) servedModules = await served();
    if (servedModules === null) {
      diagnostics.push(
        linkDiagnostic(
          "server-image-unavailable",
          "server",
          row.importingModulePath,
          row.localName,
          row.targetModulePath,
          row.exportName,
        ),
      );
    } else if (!servedModules.has(serverModuleOutputPathOf(row.targetModulePath))) {
      diagnostics.push(
        linkDiagnostic(
          "wrong-projection",
          "server",
          row.importingModulePath,
          row.localName,
          row.targetModulePath,
          row.exportName,
        ),
      );
    }
  }
  for (const row of roster.environment) {
    // Client capability imports lack a publisher-owned bridge here. Server
    // rows bind the exact admitted server module capability bridge.
    if (row.bindingClass === "capability") {
      if (row.projection === "client")
        diagnostics.push(
          dependencyDiagnostic(
            "capability-unsupported",
            row.specifier,
            row.importingModulePath,
            row.projection,
          ),
        );
      continue;
    }
    if (row.bindingClass !== "library") continue;
    // Dependencies name installed candidates; retained host evidence must additionally
    // prove the exact base or ecosystem bundle before shared qualification. The session's client
    // libraries list internal partition roots, which no authored import may name.
    if (
      isInternalPartitionSpecifier(row.specifier) ||
      !ports.dependencies.dependsOn(
        row.specifier,
        row.projection,
        profileOf(row.importingModulePath),
      )
    ) {
      diagnostics.push(
        dependencyDiagnostic(
          "missing-dependency",
          row.specifier,
          row.importingModulePath,
          row.projection,
        ),
      );
    }
  }
}

const JSX_KINDS: ReadonlySet<string> = new Set(["Element", "Fragment"]);

// Runtime-analysis walker: JSX is a runtime fact.
function firstJsxNode(node: NormNode): NormNode | undefined {
  if (JSX_KINDS.has(node.kind)) return node;
  let found: NormNode | undefined;
  someRuntimeChild(node, (child) => (found = firstJsxNode(child)) !== undefined);
  return found;
}

/**
 * JSX in server-owned code. The server projection has no renderer, so the
 * runtime refuses every JSX evaluation (KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED `jsx-unsupported`); refuse
 * the statement here, once per server-owned statement that contains JSX.
 */
function serverJsxDiagnostics(
  modules: readonly Pick<NfRecordView["modules"][number], "path" | "body">[],
): readonly ProgramDiagnostic[] {
  const diagnostics: ProgramDiagnostic[] = [];
  for (const module of modules) {
    for (const node of module.body) {
      if (isImportStatement(node)) continue;
      const jsx = firstJsxNode(node);
      if (jsx === undefined) continue;
      const localName = declarationLocalNames(node)[0] ?? null;
      diagnostics.push(
        diagnostic(
          "KST_EXECUTION_PROFILE_UNSUPPORTED",
          "user",
          `KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: server-owned ${localName ?? "statement"} in ${module.path} contains JSX`,
          "choose-supported-execution-profile",
          {
            reason: "unsupported-construct",
            kind: jsx.kind,
            modulePath: module.path,
            localName,
            projection: "server",
            nodeId: jsx.id,
          },
        ),
      );
    }
  }
  return diagnostics;
}

/** The program a saved material belongs to: every module lies under its source root (`validatePaths`). */
export function programIdOfMaterialV1(material: Pick<ProgramMaterialV1, "modules">): ProgramId {
  const path = material.modules[0]?.path ?? "";
  const root = `${PROGRAM_SOURCE_ROOT}/`;
  return ownProgramId(
    path.startsWith(root) ? path.slice(root.length, path.indexOf("/", root.length)) : undefined,
  );
}

function validatePaths(
  programId: ProgramId,
  files: readonly ProgramSourceFile[],
  appPaths: readonly string[],
): readonly ProgramDiagnostic[] {
  const diagnostics: ProgramDiagnostic[] = [];
  const prefix = `${PROGRAM_SOURCE_ROOT}/${programId}/`;
  if (files.length === 0) diagnostics.push(sourceDiagnostic("empty-program", null));
  const seen = new Set<string>();
  for (const file of files) {
    if (!isCanonicalProjectModulePath(file.path))
      diagnostics.push(sourceDiagnostic("invalid-path", file.path));
    else if (!file.path.startsWith(prefix))
      diagnostics.push(sourceDiagnostic("outside-program", file.path));
    else if (seen.has(file.path)) diagnostics.push(sourceDiagnostic("duplicate-path", file.path));
    seen.add(file.path);
  }
  for (const path of appPaths) {
    if (path.startsWith(`${PROGRAM_SOURCE_ROOT}/`))
      diagnostics.push(sourceDiagnostic("namespace-collision", path));
  }
  return diagnostics;
}

/**
 * Production normalization of accepted source, with accepted-source `karst/`
 * membership. Program modules check JSX identifiers against the program
 * ambient tables instead of the application pinned set.
 */
export function normalizeProgramSourcesV1(
  files: ProjectSource,
  /** The records `files` name: program text's from its store, application text's from the project's. */
  catalogRecords: CatalogRecordResolverV1,
  programPaths?: ReadonlySet<string>,
): Promise<NormProject> {
  return normalizeProjectSourcesForDerive(files, {
    ...programNormalizationOptionsV1(programPaths),
    catalogRecords,
  });
}

async function normalizeOrRefuse(
  files: ProjectSource,
  catalogRecords: CatalogRecordResolverV1,
  programPaths: ReadonlySet<string>,
  diagnostics: ProgramDiagnostic[],
): Promise<NormProject | undefined> {
  try {
    return await normalizeProgramSourcesV1(files, catalogRecords, programPaths);
  } catch (error) {
    if (!isCodedError(error)) throw error;
    diagnostics.push(fromCodedError(error));
    return undefined;
  }
}

/** The application module source of one loaded accepted occurrence, as assembly reads it. */
export function programAppSourceV1(loaded: LoadedAcceptedRevision): ProjectSource {
  return loaded.material.source.files
    .filter((file) => file.kind === "module")
    .map((file) => Object.freeze({ path: file.path, source: decoder.decode(file.bytes) }));
}

/**
 * NF of unsaved program source (a working draft, or a synthesized create basis) with `appSource`,
 * normalized as submission normalizes it. A coded normalization refusal returns its diagnostic.
 */
async function normalizeProgramCandidateV1(
  appSource: ProjectSource,
  modules: readonly ProgramSourceFile[],
  catalogRecords: CatalogRecordResolverV1,
): Promise<
  | { readonly ok: true; readonly normalized: NormProject }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] }
> {
  const refusals: ProgramDiagnostic[] = [];
  const programPaths = new Set(modules.map((module) => module.path));
  const normalized = await normalizeOrRefuse(
    [...appSource, ...modules.map((module) => ({ path: module.path, source: module.source }))],
    catalogRecords,
    programPaths,
    refusals,
  );
  return normalized === undefined
    ? { ok: false, diagnostics: canonicalDiagnostics(refusals) }
    : { ok: true, normalized };
}

/**
 * Canonical NF of saved program modules with `appSource`, normalized as admission's print guard
 * normalizes them. Every saved module id must reproduce (KST_ADMISSION_ARTIFACT_MISMATCH otherwise); a coded
 * normalization refusal returns its diagnostic.
 */
export async function normalizeSavedProgramV1(
  appSource: ProjectSource,
  modules: readonly ProgramModuleV1[],
  catalogRecords: CatalogRecordResolverV1,
): Promise<
  | { readonly ok: true; readonly normalized: NormProject }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] }
> {
  const candidate = await normalizeProgramCandidateV1(appSource, modules, catalogRecords);
  if (!candidate.ok) return candidate;
  const { normalized } = candidate;
  const refusals: ProgramDiagnostic[] = [];
  const ids = new Map(normalized.files.map((file) => [file.path, file.nf.id]));
  for (const module of modules) {
    if (ids.get(module.path) !== module.moduleId) {
      refusals.push(
        invariantDiagnostic("program-canonical-source-mismatch", { modulePath: module.path }),
      );
    }
  }
  return refusals.length > 0
    ? { ok: false, diagnostics: canonicalDiagnostics(refusals) }
    : { ok: true, normalized };
}

/**
 * NF of program `modules` with the application of `app`, as submission normalizes them: the
 * application NF is the app basis's; only the program modules normalize (bounded). With
 * `savedIds`, every saved module id must reproduce (KST_ADMISSION_ARTIFACT_MISMATCH otherwise).
 */
export async function normalizeProgramAtV1(
  app: ProgramAppBasisV1,
  modules: readonly ProgramSourceFile[],
  /** The records `modules` name, from the program's store. */
  catalogRecords: CatalogRecordResolverV1,
  savedIds?: ReadonlyMap<string, string>,
): Promise<
  | { readonly ok: true; readonly normalized: NormProject }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] }
> {
  const programPaths = new Set(modules.map((module) => module.path));
  let norm: NormProject;
  try {
    norm = await normalizeProgramBoundedV1({
      sources: modules.map(({ path, source }) => ({ path, source })),
      programPaths,
      fileAt: (path) => app.files.get(path),
      knownPaths: { has: (path) => app.files.has(path) || programPaths.has(path) },
      paths: app.files.keys(),
      catalogRecords,
    });
  } catch (error) {
    if (!isCodedError(error)) throw error;
    return { ok: false, diagnostics: canonicalDiagnostics([fromCodedError(error)]) };
  }
  const refusals: ProgramDiagnostic[] = [];
  for (const file of norm.files) {
    if (savedIds !== undefined && savedIds.get(file.path) !== file.nf.id) {
      refusals.push(
        invariantDiagnostic("program-canonical-source-mismatch", { modulePath: file.path }),
      );
    }
  }
  if (refusals.length > 0) return { ok: false, diagnostics: canonicalDiagnostics(refusals) };
  return {
    ok: true,
    normalized: Object.freeze({
      files: Object.freeze(
        [...app.files.values(), ...norm.files].sort((left, right) =>
          compareText(left.path, right.path),
        ),
      ),
      autofixCount: 0,
      rewrites: Object.freeze([]),
      classDegrades: Object.freeze([]),
    }),
  };
}

/** Assemble and qualify one complete program against one durable selector. */
export async function assembleProgram(
  input: ProgramAssemblyInput,
  ports: ProgramAssemblyPorts,
): Promise<ProgramAssemblyResult> {
  return workTimedAsync("project-service.program-assemble", () =>
    assembleProgramUntimed(input, ports),
  );
}

/** A module's NF and the stored source it is the normalization of, from this assembly. */
interface DecidedModule {
  readonly file: NormFile;
  readonly source: string;
}

const EMPTY_HOST_AUTHORITY: ProgramHostAuthority = Object.freeze({
  clientLibraryId: null,
  clientEcosystem: new Map(),
  serverModules: {},
});
const AUTHORITY_KEYS = new WeakMap<ProgramHostAuthority, string>();

/** Canonical text of the installed identities host bindings read (the successor's `tablesKey`). */
function hostAuthorityKey(authority: ProgramHostAuthority): string {
  let key = AUTHORITY_KEYS.get(authority);
  if (key === undefined) {
    key = hashCanonicalId(
      "b3:",
      encoder.encode(
        canonicalJson({
          clientLibraryId: authority.clientLibraryId,
          clientEcosystem: [...authority.clientEcosystem].sort(([left], [right]) =>
            compareText(left, right),
          ),
          serverModules: Object.keys(authority.serverModules)
            .sort(compareText)
            .map((path) => [
              path,
              hashCanonicalId("b3:", encoder.encode(authority.serverModules[path]!)),
            ]),
        }),
      ),
    );
    AUTHORITY_KEYS.set(authority, key);
  }
  return key;
}

/** The module an authored-site row belongs to. */
function siteRowModulePath(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
}

const VIEW_FILES = new WeakMap<NormFile, NfProjectEnvelope["files"][number]>();

/**
 * One program module's linked view, memoized by its NF file. A strict module's view is
 * its NF: it keeps its inline sites, and strict qualification refuses them.
 */
function programViewOf(
  file: NormFile,
  profile: InterpreterProfile,
): NfProjectEnvelope["files"][number] | { readonly diagnostics: readonly ProgramDiagnostic[] } {
  if (profile === "strict")
    return Object.freeze({ path: file.path, module: file.nf, imports: file.imports });
  const known = VIEW_FILES.get(file);
  if (known !== undefined) return known;
  const view = programInlineServerView(
    [{ path: file.path, module: file.nf, imports: file.imports }],
    [file.path],
  );
  if (!view.ok) return { diagnostics: view.diagnostics.map(programDiagnosticOfNfV1) };
  const linked = view.files[0]!;
  VIEW_FILES.set(file, linked);
  return linked;
}

/** A module's canonical site rows as its client unit carries them, bound to its linked view. */
export function programUnitSiteRows(
  rows: readonly AuthoredSiteRosterRow[],
  module: Pick<ProgramModuleStateV1, "file" | "view">,
): readonly AuthoredSiteRosterRow[] {
  return module.view.module === module.file.nf
    ? rows
    : inlineServerViewSiteRows(rows, module.view.module);
}

/** A module's `"use esm"` refusal and directive diagnostics. */
function directiveDiagnostics(
  path: string,
  read: ReturnType<typeof executionDirectivesOfModuleV1>,
): readonly ProgramDiagnostic[] {
  const rows = read.diagnostics.map(programDiagnosticOfNfV1);
  if (!read.directives.forceEsm) return rows;
  return [
    ...rows,
    diagnostic(
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
      "user",
      `KST_EXECUTION_PROFILE_UNSUPPORTED conflicting-execution-directives at ${path}`,
      "choose-supported-execution-profile",
      {
        reason: "conflicting-execution-directives",
        modulePath: path,
        binding: path,
        directive: "use esm",
        executionProfileId: RELAXED_PROFILE_ID,
      },
    ),
  ];
}

/** Collection declarations a program module may not hold (their schema belongs to application source). */
function collectionDiagnostics(
  file: NormFile,
  schemaOwner: () => string | null,
): readonly ProgramDiagnostic[] {
  const rows: ProgramDiagnostic[] = [];
  for (const node of moduleStatements(file.nf)) {
    const collection = entityStatementFromNorm(node);
    if (collection === null) continue;
    rows.push(
      diagnostic(
        "KST_PROGRAM_DECLARES_COLLECTION",
        "user",
        `Programs cannot declare collection ${JSON.stringify(collection.name)}; its schema belongs to application source`,
        "move-collection-to-application",
        {
          reason: "canonical-schema-owner",
          modulePath: file.path,
          collection: collection.name,
          targetModulePath: schemaOwner(),
        },
      ),
    );
  }
  return rows;
}

/** `karst/db` exports that write: a Router query source may not reach one. */
const DB_WRITE_EXPORTS: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "update",
  "updateMany",
  "remove",
  "removeMany",
  "drizzle",
]);

/**
 * KST_ROUTER_QUERY_SOURCE_INVALID `effectful`: a Router query declaration (module level or in a component body) whose
 * source is a program server function, inline or a top-level declaration of the module, and
 * reaches a `karst/db` write: a direct write import, a write member of a namespace import, or
 * any other use of that namespace, in the source or in a module declaration it references,
 * transitively. A program source runs as an ordinary server entry, not in a read-only snapshot,
 * and Router re-runs it on every revalidation, so a writing source would repeat its write.
 * Program assembly derives no effect rows, so the check is syntactic. Application sources run in
 * the read-only snapshot. The span is the source argument.
 */
function querySourceWriteDiagnostics(file: NormFile): readonly ProgramDiagnostic[] {
  const writes = new Map<string, "named" | "namespace">();
  for (const binding of file.imports) {
    if (binding.specifier !== "karst/db") continue;
    if (binding.imported === "*") writes.set(binding.local, "namespace");
    else if (DB_WRITE_EXPORTS.has(binding.imported)) writes.set(binding.local, "named");
  }
  if (writes.size === 0) return [];
  const statements = moduleStatements(file.nf);
  const declared = new Map<string, NormNode>();
  for (const node of statements)
    for (const name of declarationLocalNames(node)) declared.set(name, node);
  const sources: { readonly node: NormNode; readonly path: readonly number[] }[] = [];
  const wanted = new Set<NormNode>();
  // A declaration is visited before its call's arguments, so its source is wanted when reached.
  const findSources = (node: NormNode, path: readonly number[]): void => {
    if (wanted.has(node)) sources.push({ node, path });
    if (RouterServerQueryDecl.is(node)) {
      const call = RouterServerQueryDecl.call(node);
      const source = Call.is(call) && Call.argCount(call) > 0 ? Call.arg(call, 0) : undefined;
      if (
        source !== undefined &&
        (InlineServerFunction.is(source) || (Ident.is(source) && declared.has(Ident.name(source))))
      ) {
        wanted.add(source);
      }
    }
    forEachRuntimeChild(node, (child, index) => findSources(child, [...path, index]));
  };
  findSources(file.nf, []);
  if (sources.length === 0) return [];
  // Module-free references (`write` for a write import use) of each top-level statement and source.
  const refs = new Map<NormNode, Set<string>>();
  const sourceNodes = new Set(sources.map((source) => source.node));
  const WRITE = "\0write";
  walkLexicalScopes(file.nf, (node, _bound, top, ancestors, boundBelowRoot) => {
    if (!Ident.is(node)) return;
    const name = Ident.name(node);
    if (boundBelowRoot(name)) return;
    const parent = ancestors.at(-1);
    const kind = writes.get(name);
    const ref =
      kind === "named" ||
      (kind === "namespace" &&
        !(
          parent !== undefined &&
          Member.is(parent) &&
          Member.object(parent) === node &&
          !DB_WRITE_EXPORTS.has(Member.name(parent))
        ))
        ? WRITE
        : name;
    for (const owner of [top, ...ancestors.filter((ancestor) => sourceNodes.has(ancestor))]) {
      let set = refs.get(owner);
      if (set === undefined) refs.set(owner, (set = new Set()));
      set.add(ref);
    }
  });
  const rows: ProgramDiagnostic[] = [];
  for (const source of sources) {
    const seen = new Set<NormNode>();
    const pending: string[] = Ident.is(source.node)
      ? [Ident.name(source.node)]
      : [...(refs.get(source.node) ?? [])];
    let writing = false;
    while (pending.length > 0 && !writing) {
      const name = pending.pop()!;
      if (name === WRITE) {
        writing = true;
        break;
      }
      const declaration = declared.get(name);
      if (declaration === undefined || seen.has(declaration)) continue;
      seen.add(declaration);
      pending.push(...(refs.get(declaration) ?? []));
    }
    if (!writing) continue;
    const span = nfOccurrenceV1(file, source.path)?.span;
    const params = {
      reason: "effectful",
      path: file.path,
      start: span?.start ?? 0,
      end: span?.end ?? 0,
    };
    rows.push(
      deepFreeze({
        code: "KST_ROUTER_QUERY_SOURCE_INVALID",
        fault: "user" as const,
        message: `KST_ROUTER_QUERY_SOURCE_INVALID: Managed Router query source writes through karst/db at ${file.path}:${params.start}; a query source only reads, so move the write into an action`,
        repair: { id: "bind-admitted-query-callable", params },
      }),
    );
  }
  return rows;
}

function sourceDirectives(directives: SourceExecutionDirectives): ProgramModuleV1["directives"] {
  return Object.freeze([
    ...(directives.forceNf ? ["use interpreter" as const] : []),
    ...(directives.interpreterProfile === undefined
      ? []
      : [
          directives.interpreterProfile === "strict"
            ? ("use strict-profile" as const)
            : ("use relaxed" as const),
        ]),
  ]);
}

/**
 * The native query sources one client unit holds (`programNativeQuerySourcesOf` per module): each
 * kept `RouterServerQueryDecl` whose source binding is an application server function this unit
 * binds as an external export. A program server function source, inline or named, is not one.
 */
function moduleNativeQuerySources(
  path: string,
  unit: NfPreparedUnit,
  resolution: NfResolutionIndex,
): readonly ProgramNativeQuerySource[] {
  const statements = moduleStatements(unit.node);
  const external = new Set(
    unit.unit.bindings.flatMap((binding) =>
      binding.kind === "external-export" ? [binding.local] : [],
    ),
  );
  const rows: ProgramNativeQuerySource[] = [];
  for (const index of unit.unit.body) {
    const node = statements[index]!;
    if (node.kind !== "RouterServerQueryDecl") continue;
    const parts = nativeDataDeclarationParts(node);
    if (parts === null) throw new TypeError("Program native query declaration is invalid");
    const call = parts.call;
    const source = Call.is(call) && Call.argCount(call) > 0 ? Call.arg(call, 0) : undefined;
    // The linked view replaces an inline source with a reference to the server function it appends,
    // which the query reads through its cross-host link. A strict module keeps the site, refused.
    if (source !== undefined && InlineServerFunction.is(source)) continue;
    if (source === undefined || !Ident.is(source))
      throw new TypeError("Program native query source is not a static declaration binding");
    const localName = Ident.name(source);
    if (!external.has(localName)) continue;
    const ref = resolution.imported(path, localName);
    const declaration = ref === undefined ? undefined : resolution.declaration(ref)?.declaration;
    // A `"use server"` export that is not a function is module state: its client row refuses
    // KST_PROGRAM_LINK_REFUSED `wrong-projection` (`checkRoster`).
    if (
      declaration !== undefined &&
      isServerModuleExport(declaration) &&
      !admittedQuerySourceDeclaration(declaration)
    )
      continue;
    if (
      ref === undefined ||
      declaration === undefined ||
      !admittedQuerySourceDeclaration(declaration)
    ) {
      throw new TypeError(
        "Program native query source is not an admitted application server function",
      );
    }
    const querySourceId = hashCanonicalId(
      "b3:",
      encoder.encode(
        JSON.stringify([
          "program-native-query-source/2",
          path,
          node.id,
          localName,
          ref.modulePath,
          ref.localName,
          declaration.id,
        ]),
      ),
    ) as `b3:${string}`;
    rows.push({
      querySourceId,
      importingModulePath: path,
      declarationNodeId: node.id as `b3:${string}`,
      callNodeId: call.id as `b3:${string}`,
      localName,
      targetModulePath: ref.modulePath,
      exportName: ref.localName,
      sourceDeclarationNodeId: declaration.id as `b3:${string}`,
    });
  }
  if (
    rows.some((row, index) =>
      rows.some((other, otherIndex) => index !== otherIndex && row.localName === other.localName),
    )
  ) {
    throw new TypeError("Program query source binding has ambiguous declaration ownership");
  }
  return Object.freeze(rows);
}

/** One module's share of the material rosters, from its candidates and both units. */
function moduleSlice(
  path: string,
  state: ProgramModuleStateV1,
  candidates: ProgramModuleCandidatesV1,
  client: NfPreparedUnit,
  server: NfPreparedUnit,
  resolution: NfResolutionIndex,
): ProgramModuleSliceV1 {
  const external = new Map(
    candidates.external.map(
      (row) => [bindingKey(row.importingModulePath, row.localName), row] as const,
    ),
  );
  const environment = new Map(
    candidates.environment.map(
      (row) => [bindingKey(row.importingModulePath, row.localName), row] as const,
    ),
  );
  const bound = new Set<string>();
  const externalRows: {
    readonly row: ProgramExternalLinkV1;
    readonly serverModuleState: boolean;
  }[] = [];
  const environmentRows: ProgramEnvironmentV1[] = [];
  for (const [projection, unit] of [
    ["client", client],
    ["server", server],
  ] as const) {
    for (const used of unit.usedExternals) {
      const key = bindingKey(used.importingModulePath, used.localName);
      const row = external.get(key)!;
      bound.add(key);
      externalRows.push(
        Object.freeze({
          row: Object.freeze({
            projection,
            importingModulePath: row.importingModulePath,
            localName: row.localName,
            targetModulePath: row.targetModulePath,
            exportName: row.declarationName,
            abi: row.callAbi,
          }),
          serverModuleState: row.serverModuleState,
        }),
      );
    }
    for (const used of unit.usedEnvironment) {
      const key = bindingKey(used.importingModulePath, used.localName);
      const row = environment.get(key)!;
      bound.add(key);
      environmentRows.push(
        Object.freeze({
          projection,
          importingModulePath: row.importingModulePath,
          localName: row.localName,
          specifier: row.specifier,
          importedName: row.importedName,
          bindingClass: row.bindingClass,
        }),
      );
    }
  }
  const unbound: ProgramUnboundImportV1[] = [];
  for (const [key, row] of external) {
    if (bound.has(key)) continue;
    unbound.push(
      Object.freeze({
        importingModulePath: row.importingModulePath,
        localName: row.localName,
        specifier: row.specifier,
        targetModulePath: row.targetModulePath,
        exportName: row.declarationName,
      }),
    );
  }
  for (const [key, row] of environment) {
    if (bound.has(key)) continue;
    unbound.push(
      Object.freeze({
        importingModulePath: row.importingModulePath,
        localName: row.localName,
        specifier: row.specifier,
        targetModulePath: null,
        exportName: row.importedName,
      }),
    );
  }
  const statements = moduleStatements(client.node);
  const body = client.unit.body.map((index) => statements[index]!);
  const styleCandidates = [
    ...new Set(
      harvestClassCandidates([{ ...state.file, nf: Module.build([], body) }], {
        origin: "session",
        generationTier: "workspace-author",
      }).sites.map((site) => site.candidate),
    ),
  ];
  return Object.freeze({
    candidates,
    client,
    server,
    external: Object.freeze(externalRows),
    environment: Object.freeze(environmentRows),
    unbound: Object.freeze(unbound),
    nativeQuerySources: moduleNativeQuerySources(path, client, resolution),
    styleCandidates: Object.freeze(styleCandidates),
  });
}

/**
 * The covered NF when the fast path applies: issued by `programCoveredNfV1`, at this submission's
 * selector, with exactly this submission's application and program module paths. Another selector
 * (durable source moved since the fill read its retained NF) assembles from `files`.
 */
function coveredNfAt(
  input: ProgramAssemblyInput,
  programPaths: ReadonlySet<string>,
  app: ProgramAppBasisV1,
):
  | {
      readonly files: ReadonlyMap<string, NormFile>;
      readonly changed: ReadonlySet<string>;
      readonly texts: ReadonlyMap<string, string>;
    }
  | undefined {
  const covered = input.covered;
  if (covered === undefined) return undefined;
  if (!ISSUED_COVERED.has(covered))
    throw new TypeError("Program covered NF must be issued by programCoveredNfV1");
  if (
    covered.selector.acceptedRevisionId !== input.selector.acceptedRevisionId ||
    covered.selector.acceptedRecordId !== input.selector.acceptedRecordId
  )
    return undefined;
  const files = new Map<string, NormFile>();
  let appCount = 0;
  for (const file of covered.normalized.files) {
    if (programPaths.has(file.path)) files.set(file.path, file);
    else if (app.files.has(file.path)) appCount += 1;
    else throw new TypeError("Program covered NF does not hold exactly the submitted modules");
  }
  if (files.size !== programPaths.size || appCount !== app.files.size) {
    throw new TypeError("Program covered NF does not hold exactly the submitted modules");
  }
  return {
    files,
    changed: new Set(covered.changed.filter((path) => programPaths.has(path))),
    texts: covered.texts,
  };
}

async function assembleProgramUntimed(
  input: ProgramAssemblyInput,
  ports: ProgramAssemblyPorts,
): Promise<ProgramAssemblyResult> {
  let programId: ProgramId;
  try {
    programId = ownProgramId(input.programId);
  } catch {
    return refused([sourceDiagnostic("invalid-path", null)]);
  }

  const loaded = await ports.history.loadAcceptedRevision(input.selector);
  if (loaded.kind !== "loaded") {
    return refused(
      loaded.diagnostics.map((row) =>
        diagnostic(
          row.code,
          row.fault,
          `${row.code} accepted source occurrence unavailable`,
          row.repair.id,
          jsonParams(row.repair.params),
        ),
      ),
    );
  }
  if (
    loaded.value.acceptedRevisionId !== input.selector.acceptedRevisionId ||
    loaded.value.acceptedRecordId !== input.selector.acceptedRecordId
  ) {
    throw new Error("durable accepted history returned another selector");
  }
  const admissionConfiguration = parseAdmissionConfigurationV1(
    input.admissionConfiguration ?? loaded.value.admissionConfiguration,
  );
  if (admissionConfiguration === undefined)
    throw new TypeError("Program admission requires its actual normalized admission configuration");
  const programProfile = input.programProfile ?? null;
  if (programProfile !== null && programProfile !== "relaxed" && programProfile !== "strict")
    throw new TypeError("Program profile is invalid");

  const appPaths = loaded.material.source.files
    .filter((file) => file.kind === "module")
    .map((file) => file.path);
  const pathDiagnostics = validatePaths(programId, input.files, appPaths);
  if (pathDiagnostics.length > 0) return refused(pathDiagnostics);

  const previous = typeof input.basis === "object" ? input.basis : undefined;
  if (previous !== undefined && previous.programId !== programId)
    throw new TypeError("Program basis belongs to another program");
  const programPaths = new Set(input.files.map((file) => file.path));
  const paths = Object.freeze([...programPaths].sort(compareText));
  const submitted = new Map(input.files.map((file) => [file.path, file.source] as const));

  // 1. The application at the selector: shared per selector, moved from the predecessor's.
  const appBasis = await (ports.appBasis?.(loaded) ??
    programAppBasisAtV1(loaded, ports.records.project, previous?.app));
  if (!appBasis.ok) return refused([fromCodedError(appBasis.error)]);
  const app = appBasis.app;
  const knownPaths: ProjectPathLookup = Object.freeze({
    has: (path: string) => app.files.has(path) || programPaths.has(path),
  });
  const configurationKey = canonicalJson({
    defaultExecutor: admissionConfiguration.defaultExecutor,
    interpreterProfile: admissionConfiguration.interpreterProfile,
    programProfile,
  });
  const previousModule = (path: string): ProgramModuleStateV1 | undefined =>
    previous?.modules.get(path);

  /** Modules decided by this assembly before the redrive: new NF and the source stored for it. */
  const decided = new Map<string, DecidedModule>();
  const currentFile = (path: string): NormFile | undefined =>
    decided.get(path)?.file ?? previousModule(path)?.file;
  const currentSource = (path: string): string | undefined =>
    decided.get(path)?.source ?? previousModule(path)?.source;
  /** Whether a bounded normalization judged KST_SERVER_FUNCTION_INVALID placement over the application and program modules. */
  let placementJudged = false;

  /**
   * Bounded normalization of `sources` against the application and the other program modules.
   * Retained program NF a covered fill issued has no source provenance, so such a module joins the
   * batch with its stored source to answer imports.
   */
  const normalizeBatch = async (
    sources: readonly { readonly path: string; readonly source: string }[],
    outside: (path: string) => NormFile | undefined,
  ): Promise<ReadonlyMap<string, NormFile>> => {
    const batch = new Set(sources.map((row) => row.path));
    const support = paths
      .filter((path) => {
        if (batch.has(path)) return false;
        const file = outside(path);
        return file !== undefined && !normalizationIssuedV1(file);
      })
      .map((path) => ({ path, source: currentSource(path)! }));
    const all = [...sources, ...support];
    const members = new Set(all.map((row) => row.path));
    const norm = await normalizeProgramBoundedV1({
      sources: all,
      catalogRecords: await programCatalogRecordResolverV1(
        ports.records.program,
        all.map((row) => row.source),
      ),
      knownPaths,
      programPaths,
      paths: [...app.files.keys(), ...paths],
      fileAt: (path) =>
        members.has(path)
          ? undefined
          : (app.files.get(path) ?? (programPaths.has(path) ? outside(path) : undefined)),
    });
    placementJudged = true;
    return new Map(norm.files.map((file) => [file.path, file] as const));
  };

  /**
   * Auto-reprint: the canonical print of each normalized module. A print that is not the text the
   * module was normalized from is normalized again (bounded), and its module id must reproduce.
   */
  const reprintBatch = async (
    files: readonly NormFile[],
    outside: (path: string) => NormFile | undefined,
  ): Promise<Map<string, DecidedModule> | { readonly diagnostic: ProgramDiagnostic }> => {
    let printed: ReturnType<typeof printProject>;
    try {
      printed = printProject(
        { files, autofixCount: 0, rewrites: [], classDegrades: [] },
        knownPaths,
      );
    } catch (error) {
      // The printer refuses the submitted module (a comment it cannot place, for one).
      if (!isCodedError(error)) throw error;
      return { diagnostic: fromCodedError(error) };
    }
    const result = new Map<string, DecidedModule>();
    const again: { readonly path: string; readonly source: string }[] = [];
    const byPath = new Map(files.map((file) => [file.path, file] as const));
    for (const row of printed) {
      if (row.text === submitted.get(row.path))
        result.set(row.path, { file: byPath.get(row.path)!, source: row.text });
      else again.push({ path: row.path, source: row.text });
    }
    if (again.length === 0) return result;
    let renormalized: ReadonlyMap<string, NormFile>;
    try {
      renormalized = await normalizeBatch(again, (path) => byPath.get(path) ?? outside(path));
    } catch (error) {
      if (!isCodedError(error)) throw error;
      return {
        diagnostic: invariantDiagnostic("program-canonical-source-mismatch", { code: error.code }),
      };
    }
    for (const row of again) {
      const file = renormalized.get(row.path);
      if (file === undefined || file.nf.id !== byPath.get(row.path)!.nf.id) {
        return {
          diagnostic: invariantDiagnostic("program-canonical-source-mismatch", {
            modulePath: row.path,
          }),
        };
      }
      result.set(row.path, { file, source: row.source });
    }
    return result;
  };

  // 2. Changed program modules. Covered fill: the fill's NF and texts; text edit: the modules
  //    whose source differs from the retained source, normalized bounded. Each keeps its submitted
  //    text.
  const removed = (previous?.paths ?? []).filter((path) => !programPaths.has(path));
  const covered = coveredNfAt(input, programPaths, app);
  const directivesOf = new Map<string, ReturnType<typeof executionDirectivesOfModuleV1>>();
  const readDirectives = (file: NormFile) => {
    let read = directivesOf.get(file.path);
    if (read === undefined)
      directivesOf.set(file.path, (read = executionDirectivesOfModuleV1(file.nf, file.path)));
    return read;
  };
  const profileOf = (path: string, directives: SourceExecutionDirectives) =>
    resolveModuleExecutionSelection({
      sourceOwner: "program",
      defaults: admissionConfiguration,
      directives,
      ...(programProfile === null ? {} : { programProfile }),
    });
  let coveredPaths: ReadonlySet<string> = new Set();
  let fastPath = false;
  if (covered !== undefined) {
    // The covered fast path is for relaxed programs only: template-set evidence covers the relaxed
    // profile, and strict qualification refuses constructs (JSX, components, awaits) templates use.
    const fill = [...covered.files.values()].filter(
      (file) => previousModule(file.path)?.file !== file,
    );
    const relaxed = paths.every((path) => {
      const file = covered.files.get(path)!;
      const directives =
        previousModule(path)?.file === file
          ? previousModule(path)!.directives
          : readDirectives(file).directives;
      const resolved = profileOf(path, directives);
      return resolved.ok && resolved.selection.interpreterProfile === "relaxed";
    });
    if (relaxed) {
      fastPath = true;
      // Covered saves skip normalization. A changed module's NF is of the
      // text the batch wrote, which the submission must hold; any other module keeps its source.
      for (const file of fill) {
        const text = covered.changed.has(file.path)
          ? covered.texts.get(file.path)
          : submitted.get(file.path);
        if (text === undefined || text !== submitted.get(file.path)) {
          throw new TypeError(`Program covered NF is not of the submitted source of ${file.path}`);
        }
        decided.set(file.path, { file, source: text });
      }
      coveredPaths = new Set([...covered.changed].filter((path) => decided.has(path)));
    }
    directivesOf.clear();
  }
  if (!fastPath) {
    const batch = input.files.filter((file) => {
      const module = previousModule(file.path);
      return (
        module === undefined || module.source !== file.source || !normalizationIssuedV1(module.file)
      );
    });
    if (batch.length > 0) {
      const batchPaths = new Set(batch.map((file) => file.path));
      let normalized: ReadonlyMap<string, NormFile>;
      try {
        normalized = await normalizeBatch(
          batch.map((file) => ({ path: file.path, source: file.source })),
          (path) => (batchPaths.has(path) ? undefined : previousModule(path)?.file),
        );
      } catch (error) {
        if (!isCodedError(error)) throw error;
        return refused([fromCodedError(error)]);
      }
      const files = [...normalized.values()].filter((file) => programPaths.has(file.path));
      for (const file of files) {
        // A support module re-normalized for its provenance keeps its retained source.
        if (batchPaths.has(file.path))
          decided.set(file.path, { file, source: submitted.get(file.path)! });
        else if (previousModule(file.path)?.file !== file)
          decided.set(file.path, { file, source: previousModule(file.path)!.source });
      }
      const reprint =
        input.reprint === undefined
          ? []
          : files.filter((file) => batchPaths.has(file.path) && input.reprint!.has(file.path));
      if (reprint.length > 0) {
        const reprinted = await reprintBatch(
          reprint,
          (path) => normalized.get(path) ?? previousModule(path)?.file,
        );
        if ("diagnostic" in reprinted) return refused([reprinted.diagnostic]);
        for (const [path, module] of reprinted) decided.set(path, module);
      }
    }
  }

  // 3. The semantic successor: application changes (a selector move) and program changes. The
  //    redrive re-derives unchanged program importers from their stored source; application
  //    modules never import program paths, so an application redrive is an invariant fault.
  const semanticChanged = new Map<string, NormFile | null>();
  const appChanges =
    previous === undefined
      ? new Map<string, NormFile | null>()
      : programAppChangesV1(previous.app, app);
  for (const [path, file] of appChanges) semanticChanged.set(path, file);
  for (const path of removed) semanticChanged.set(path, null);
  for (const [path, module] of decided) semanticChanged.set(path, module.file);
  const redriven = new Map<string, DecidedModule>();
  let semantic: Awaited<ReturnType<typeof semanticInvalidationSuccessorV1>>;
  try {
    semantic = await semanticInvalidationSuccessorV1(previous?.semantic ?? app.semantic, {
      authority: programSemanticAuthorityV1({
        selector: app.selector,
        programId,
        program: paths.map((path) => ({ path, id: currentFile(path)!.nf.id })),
      }),
      changed: semanticChanged,
      renormalize: async (requested, view) => {
        for (const path of requested) {
          if (!programPaths.has(path) || currentSource(path) === undefined) {
            throw new TypeError(
              `Program semantic redrive cannot re-derive ${path}: only retained program modules are re-derived`,
            );
          }
        }
        const batch = new Set(requested);
        const outside = (path: string) => (batch.has(path) ? undefined : view.file(path));
        const normalized = await normalizeBatch(
          requested.map((path) => ({ path, source: currentSource(path)! })),
          outside,
        );
        for (const path of requested)
          redriven.set(path, { file: normalized.get(path)!, source: currentSource(path)! });
        return new Map(requested.map((path) => [path, normalized.get(path)!] as const));
      },
    });
  } catch (error) {
    if (error instanceof SemanticInvalidationRefusalV1) {
      const row = error.diagnostic;
      return refused([
        diagnostic(row.code, row.fault, row.message, row.repair.id, jsonParams(row.repair.params)),
      ]);
    }
    if (isCodedError(error)) return refused([fromCodedError(error)]);
    throw error;
  }
  for (const [path, module] of redriven) decided.set(path, module);
  // A selector move judges application placement without the program modules (the app basis is
  // shared by every program), so a program client caller of a helper that now reads `karst/db`
  // is unseen there. Judge it over the program as cold does, unless a normalization here did (#1195).
  if (appChanges.size > 0 && !placementJudged) {
    try {
      enforceServerOperationPlacementV1([
        ...app.files.values(),
        ...paths.map((path) => currentFile(path)!),
      ]);
    } catch (error) {
      if (isCodedError(error)) return refused([fromCodedError(error)]);
      throw error;
    }
  }

  // 4. Per-module checks on the changed modules only: directives, holes, collections, linked view.
  const modules = new Map<string, ProgramModuleStateV1>();
  for (const path of paths) {
    const retained = previousModule(path);
    if (retained !== undefined && !decided.has(path)) modules.set(path, retained);
  }
  const checked = paths.filter((path) => !modules.has(path));
  const directiveRefusals = checked.flatMap((path) =>
    directiveDiagnostics(path, readDirectives(decided.get(path)!.file)),
  );
  if (directiveRefusals.length > 0) return refused(directiveRefusals);
  let schemaOwner: string | null | undefined;
  const schemaOwnerOf = (): string | null =>
    (schemaOwner ??=
      app.paths.find((path) =>
        moduleStatements(app.files.get(path)!.nf).some(
          (node) => entityStatementFromNorm(node) !== null,
        ),
      ) ??
      app.paths[0] ??
      null);
  const moduleRefusals = checked.flatMap((path) => [
    ...leftoverHoleDiagnostics(decided.get(path)!.file),
    ...collectionDiagnostics(decided.get(path)!.file, schemaOwnerOf),
    ...querySourceWriteDiagnostics(decided.get(path)!.file),
    // A program serves no HTTP handler, so no plain function of it can carry a commit directive.
    ...commitDirectiveDiagnosticsV1(
      [{ path, module: decided.get(path)!.file.nf }],
      () => false,
      true,
    ).map((row) =>
      diagnostic(row.code, row.fault, row.message, row.repair.id, jsonParams(row.repair.params)),
    ),
  ]);
  if (moduleRefusals.length > 0) return refused(moduleRefusals);
  const moduleProfiles = programModuleProfiles({
    paths,
    directives: new Map(
      paths.map(
        (path) =>
          [
            path,
            modules.get(path)?.directives ?? readDirectives(decided.get(path)!.file).directives,
          ] as const,
      ),
    ),
    admissionConfiguration,
    programProfile,
  });
  const profiles = new Map(moduleProfiles.map((row) => [row.modulePath, row.profile] as const));
  // A retained module keeps its view unless its profile changed which view it reads; such a
  // module's candidates and site rows are derived again below.
  const reviewed: string[] = [];
  const viewRefusals: ProgramDiagnostic[] = [];
  for (const path of paths) {
    const retained = modules.get(path);
    const { file, source } = retained ?? decided.get(path)!;
    const view = programViewOf(file, profiles.get(path)!);
    if ("diagnostics" in view) {
      viewRefusals.push(...view.diagnostics);
      continue;
    }
    if (retained !== undefined) {
      if (retained.view.module.id !== view.module.id) {
        modules.set(path, Object.freeze({ ...retained, view }));
        reviewed.push(path);
      }
      continue;
    }
    modules.set(
      path,
      Object.freeze({
        path,
        file,
        source,
        view,
        directives: readDirectives(file).directives,
        defaults: Object.freeze(
          moduleStatements(file.nf).flatMap((node) =>
            isImportStatement(node) || node.defaultExport !== true
              ? []
              : declarationLocalNames(node)
                  .slice(0, 1)
                  .map((localName) =>
                    Object.freeze({ localName, component: node.kind === "ComponentDecl" }),
                  ),
          ),
        ),
      }),
    );
  }
  if (viewRefusals.length > 0) return refused(viewRefusals);

  // 5. The facts port: the semantic basis, with each program module read as its linked view.
  const base = interpretedFactsPortOfBasisV1(semantic.basis, {
    configurationKey,
    selection: (path) =>
      programPaths.has(path)
        ? { ok: true, client: "interpreter", server: "interpreter", profile: profiles.get(path)! }
        : { ok: true, client: "esm", server: "esm", profile: "relaxed" },
  });
  const port: InterpretedFactsPortV1 = Object.freeze({
    ...base,
    module: (path: string) =>
      programPaths.has(path) ? modules.get(path)!.view.module : base.module(path),
    imports: (path: string) =>
      programPaths.has(path) ? modules.get(path)!.view.imports : base.imports(path),
  });
  const resolution = interpretedResolutionOfPortV1(port);

  // Candidate rows: every module cold; warm, the changed modules and the work-item owners (an
  // imported declaration's kind or module changed); any other module the successor asks about.
  const candidates = new Map<string, ProgramModuleCandidatesV1>(previous?.candidates ?? []);
  for (const path of removed) candidates.delete(path);
  const fresh = new Set<string>();
  const candidatesOf = (path: string): ProgramModuleCandidatesV1 => {
    let known = candidates.get(path);
    if (known === undefined || !fresh.has(path)) {
      const diagnostics: ProgramDiagnostic[] = [];
      const links = candidateLinks(
        [modules.get(path)!.view],
        programPaths,
        resolution,
        SAVE_CHECK_TARGET,
        diagnostics,
      );
      const next: ProgramModuleCandidatesV1 = Object.freeze({
        external: Object.freeze([...links.external.values()]),
        environment: Object.freeze([...links.environment.values()]),
        diagnostics: Object.freeze(diagnostics),
      });
      known = next;
      candidates.set(path, known);
      fresh.add(path);
    }
    return known;
  };
  const eager =
    previous === undefined
      ? paths
      : [
          ...new Set([
            ...checked,
            ...reviewed,
            ...semantic.affected.map((item) => item.owner).filter((path) => programPaths.has(path)),
          ]),
        ];
  const candidateRefusals = eager.flatMap((path) => candidatesOf(path).diagnostics);
  if (candidateRefusals.length > 0) return refused(candidateRefusals);
  const candidatesKnown = (path: string) =>
    fresh.has(path) || previous?.candidates.has(path) === true
      ? candidates.get(path)!
      : candidatesOf(path);

  // Canonical authored-site rows of each module, which its client unit carries bound to its
  // linked view (`programUnitSiteRows`), from each module's normalization: derived
  // for the modules whose NF or resolution this assembly may change (every module cold), retained
  // for the rest. A module whose NF has no source provenance (a covered fill) has none yet.
  const sites = new Map<string, readonly AuthoredSiteRosterRow[] | null>(previous?.sites ?? []);
  for (const path of removed) sites.delete(path);
  const sited = eager.filter((path) => normalizationIssuedV1(modules.get(path)!.file));
  for (const path of eager)
    if (!normalizationIssuedV1(modules.get(path)!.file)) sites.set(path, null);
  if (sited.length > 0) {
    const rows = new Map<string, AuthoredSiteRosterRow[]>(sited.map((path) => [path, []]));
    for (const row of deriveAuthenticatedAuthoredSiteRows(
      { files: sited.map((path) => modules.get(path)!.file) },
      { files: [...app.files.values(), ...paths.map((path) => modules.get(path)!.file)] },
    )) {
      rows.get(siteRowModulePath(row))?.push(row);
    }
    for (const [path, moduleRows] of rows) sites.set(path, Object.freeze(moduleRows));
  }

  // Host authority, read once per occurrence, before the records that commit it.
  const environmentRows = paths.flatMap((path) => candidatesKnown(path).environment);
  let authority: ProgramHostAuthority | undefined = EMPTY_HOST_AUTHORITY;
  let authorityError: unknown;
  if (environmentRows.length > 0) {
    const read = (app.memo.hostAuthority ??= (ports.hostAuthority ?? retainedProgramHostAuthority)(
      loaded,
      [
        {
          projection: "client",
          manifest: { environment: environmentRows } as unknown as PartitionManifest,
        },
      ],
    ));
    try {
      authority = await read;
    } catch (error) {
      if (app.memo.hostAuthority === read) delete app.memo.hostAuthority;
      authority = undefined;
      authorityError = error;
    }
  }

  // 6. The interpreted successor: both projections, re-preparing only what the cutoff reaches.
  const producer = (projection: ProgramProjection): InterpretedProjectionProducerV1 =>
    Object.freeze({
      projection,
      partitionId:
        projection === "client" ? PROGRAM_CLIENT_PARTITION_ID : PROGRAM_SERVER_PARTITION_ID,
      // The record commits the header; modules and tables are the record's own.
      profile: sharedProgramProfile({
        projection,
        modules: [],
        hostBindings: [],
        callGrants: [],
        admissionConfiguration,
        programProfile,
      }),
      tablesKey: authority === undefined ? "unavailable" : hostAuthorityKey(authority),
      siteRosterId: null,
      dependencyEdges: "used" as const,
      record: "always" as const,
      entries: (path: string, context: InterpretedModuleContextV1) =>
        projection === "server"
          ? context.ownership.serverEntries(path).map((entry) => ({
              entryId: entry.entryId,
              modulePath: path,
              exportName: entry.localName,
              callAbi: "linked-call/1" as const,
            }))
          : moduleStatements(context.file.module).flatMap((node) => {
              if (
                isImportStatement(node) ||
                (node.exported !== true && node.defaultExport !== true) ||
                node.kind !== "ComponentDecl"
              )
                return [];
              const localName = declarationLocalNames(node)[0];
              return localName === undefined || !context.ownership.owns(path, localName)
                ? []
                : [
                    {
                      entryId: programClientEntryId(path, localName),
                      modulePath: path,
                      exportName: localName,
                      callAbi: "linked-call/1" as const,
                    },
                  ];
            }),
      rows: (
        path: string,
        context: InterpretedModuleContextV1,
        entries: readonly ProgramEntryRow[],
      ) => {
        const rows = candidatesKnown(path);
        return {
          externalCandidates: rows.external.map(linkerRow),
          environmentCandidates: rows.environment,
          crossHost: context.ownership.crossHostLinks(path).map((row) => ({
            localSlot: row.localSlot,
            localName: row.localName,
            serverPartitionId: row.serverPartitionId,
            serverModulePath: row.serverModulePath,
            serverLocalName: row.serverLocalName,
            entryId: row.entryId,
            call: { kind: "program" as const },
          })),
          operations: [],
          queries: [],
          server:
            projection === "client"
              ? null
              : {
                  entries: entries
                    .filter((entry) => entry.modulePath === path)
                    .map((entry) => ({ entryId: entry.entryId, exportName: entry.exportName })),
                  routes: [],
                  queries: [],
                },
          // Server state carries no source correspondence: only client units carry site rows, bound
          // to the linked view the unit holds.
          sites:
            projection === "client"
              ? programUnitSiteRows(sites.get(path) ?? [], modules.get(path)!)
              : [],
        };
      },
      volatile: () => [],
      hostBindings: (used: readonly EnvironmentBindingRequirement[]) => {
        if (used.length === 0) return [];
        if (authority !== undefined) {
          // Reported where the profile is built, after the refusals that precede it.
          try {
            return programHostBindingRows(projection, used, moduleProfiles, authority);
          } catch (error) {
            hostBindingFailure.set(projection, error);
          }
        }
        // Without the rows the assembly refuses below, after the refusals that read the completed
        // programs; the record over these placeholder rows is never kept.
        return used
          .map((row) => {
            const profile = profiles.get(row.importingModulePath)!;
            return {
              slot: row.localSlot,
              installedLibraryId: "unavailable",
              specifier: row.specifier,
              exportName: row.importedName,
              // Placeholders pass the host table check (strict rows as data); they never reach a record.
              profile,
              operation: profile === "strict" ? ("data" as const) : ("live" as const),
              adapter:
                profile === "strict" ? ("strict-data/v1" as const) : ("relaxed-live/v1" as const),
            };
          })
          .sort((left, right) => compareText(left.slot, right.slot));
      },
    });
  const hostBindingFailure = new Map<ProgramProjection, unknown>();
  let successor: InterpretedSuccessorResultV1;
  try {
    successor = interpretedSuccessorV1({
      facts: port,
      predecessor:
        previous !== undefined
          ? { kind: "successor", basis: previous.interpreted, workItems: semantic.affected }
          : input.basis === "missing"
            ? { kind: "successor", basis: undefined, workItems: [] }
            : { kind: "opening" },
      client: producer("client"),
      server: producer("server"),
      coverage: (path) =>
        coveredPaths.has(path)
          ? {
              kind: "covered-template-fill",
              moduleId: modules.get(path)!.view.module.id,
              freeExpressions: [],
            }
          : undefined,
    });
  } catch (error) {
    if (isCodedError(error)) return refused([fromCodedError(error)]);
    throw error;
  }
  if (!successor.ok) return refused(successor.diagnostics.map(programDiagnosticOfNfV1));
  const lateCandidates = paths.flatMap((path) =>
    fresh.has(path) && !eager.includes(path) ? candidates.get(path)!.diagnostics : [],
  );
  if (lateCandidates.length > 0) return refused(lateCandidates);
  const client = successor.client!.prepared;
  const server = successor.server!.prepared;
  const graph = successor.basis.graph!;

  // 7. Program-level checks over the changed units: owners, entries, roster rows, server JSX.
  const refusals: ProgramDiagnostic[] = [];
  const owners = paths.flatMap((path) => graph.modules.get(path)?.owners ?? []);
  const clientOwned = new Set(
    owners
      .filter((owner) => owner.projection === "client")
      .map((owner) => bindingKey(owner.modulePath, owner.localName)),
  );
  const defaults = paths.flatMap((path) =>
    modules.get(path)!.defaults.map((row) => ({
      binding: bindingKey(path, row.localName),
      component: row.component && clientOwned.has(bindingKey(path, row.localName)),
    })),
  );
  const defaultBindings = defaults.map((row) => row.binding).sort(compareText);
  if (defaults.length > 1)
    refusals.push(clientEntryDiagnostic("ambiguous-default", defaultBindings));
  else if (defaults.length === 1 && !defaults[0]!.component)
    refusals.push(clientEntryDiagnostic("default-not-component", defaultBindings));

  const slices = new Map<string, ProgramModuleSliceV1>();
  for (const path of paths) {
    const rows = candidatesKnown(path);
    const clientUnit = client.units.get(path)!;
    const serverUnit = server.units.get(path)!;
    const retained = previous?.slices.get(path);
    // A refreshed module's slice reads its imported declarations again (query source ids).
    slices.set(
      path,
      retained !== undefined &&
        !fresh.has(path) &&
        retained.candidates === rows &&
        retained.client === clientUnit &&
        retained.server === serverUnit &&
        modules.get(path) === previousModule(path)
        ? retained
        : moduleSlice(path, modules.get(path)!, rows, clientUnit, serverUnit, resolution),
    );
  }
  let nativeQuerySources: readonly ProgramNativeQuerySource[];
  try {
    nativeQuerySources = ownProgramNativeQuerySources(
      paths
        .flatMap((path) => slices.get(path)!.nativeQuerySources)
        .sort((left, right) => compareText(left.querySourceId, right.querySourceId)),
    );
  } catch {
    return refused([
      invariantDiagnostic("program-link-mismatch", { binding: "native-query-source" }),
    ]);
  }
  const externalRows = paths.flatMap((path) => slices.get(path)!.external);
  for (const source of nativeQuerySources) {
    if (
      !externalRows.some(
        ({ row }) =>
          row.projection === "server" &&
          row.importingModulePath === source.importingModulePath &&
          row.localName === source.localName,
      )
    ) {
      externalRows.push({
        row: {
          projection: "server",
          importingModulePath: source.importingModulePath,
          localName: source.localName,
          targetModulePath: source.targetModulePath,
          exportName: source.exportName,
          abi: "linked-call/1",
        },
        serverModuleState: false,
      });
    }
  }
  const environment = paths.flatMap((path) => slices.get(path)!.environment);
  await checkRoster(
    { external: externalRows, environment },
    () => (app.memo.served ??= (ports.servedServerModules ?? retainedServedServerModules)(loaded)),
    ports,
    refusals,
    (path) => profiles.get(path) ?? "strict",
  );
  const reportOf = (projection: ProgramProjection) =>
    successor.reports.find((row) => row.projection === projection)!;
  const preparedPaths = new Set([...reportOf("client").prepared, ...reportOf("server").prepared]);
  refusals.push(
    ...serverJsxDiagnostics(
      server.view.modules.filter((module) => reportOf("server").prepared.includes(module.path)),
    ),
  );
  // A client unit's module id names its withheld view; the module set compares the source modules.
  const partition = ({ view: recordView, units }: PreparedNfRecord): ProgramPartitionFacts => ({
    partition: {
      partitionId: recordView.partition.partitionId,
      ownedModules: recordView.partition.ownedModules
        .filter((row) => preparedPaths.has(row.modulePath))
        .map((row) => ({
          modulePath: row.modulePath,
          moduleId: units.get(row.modulePath)!.sourceModuleId,
        })),
      owned: recordView.partition.owned.filter((row) => preparedPaths.has(row.modulePath)),
      crossHostLinks: (recordView.partition.crossHostLinks ?? []).filter((row) =>
        preparedPaths.has(row.importingModulePath),
      ),
    },
    modules: recordView.modules.filter((module) => preparedPaths.has(module.path)),
    entries: recordView.entries,
  });
  refusals.push(
    ...checkProgramPartitionOwnership(
      paths
        .filter((path) => preparedPaths.has(path))
        .map((path) => ({ path, nf: modules.get(path)!.view.module })),
      partition(client),
      partition(server),
    ),
  );
  for (const prepared of [client, server]) {
    if (
      prepared.record.units.length !== paths.length ||
      prepared.record.units.some((row, index) => row.path !== paths[index])
    ) {
      refusals.push(
        invariantDiagnostic("program-ownership-mismatch", {
          partition: prepared.record.partitionId,
          check: "module-set",
        }),
      );
    }
  }
  if (refusals.length > 0) return refused(refusals);
  if (authorityError !== undefined) {
    if (isCodedError(authorityError)) return refused([fromCodedError(authorityError)]);
    return refused([
      diagnostic(
        "KST_PROGRAM_SUBMISSION_BASIS_FAILED",
        "system",
        "Program host imports lack actual retained installation authority",
        "report-system-fault",
        { reason: "dependency-authority-unavailable" },
      ),
    ]);
  }
  for (const row of client.manifest.environment) {
    if (
      !PROGRAM_CLIENT_LIBRARY_SPECIFIERS.has(row.specifier) &&
      !authority!.clientEcosystem.has(row.specifier)
    ) {
      refusals.push(
        dependencyDiagnostic(
          "client-package-unsupported",
          row.specifier,
          row.importingModulePath,
          "client",
        ),
      );
    }
  }
  if (refusals.length > 0) return refused(refusals);
  const sharedProfiles = {} as Record<ProgramProjection, SharedNfExecutionProfile>;
  for (const [projection, prepared] of [
    ["client", client],
    ["server", server],
  ] as const) {
    try {
      if (hostBindingFailure.has(projection)) throw hostBindingFailure.get(projection);
      sharedProfiles[projection] = sharedProgramProfile({
        projection,
        modules: moduleProfiles,
        hostBindings: prepared.record.hostBindings,
        callGrants: prepared.record.callGrants,
        admissionConfiguration,
        programProfile,
      });
    } catch (error) {
      if (!isCodedError(error)) throw error;
      refusals.push(fromCodedError(error));
    }
  }
  if (refusals.length > 0) return refused(refusals);

  let clientLibraries: ProgramClientLibraryMaterialV1 | undefined;
  if (ports.clientLibraries !== undefined) {
    const specifiers = [
      ...new Set(
        client.manifest.environment
          .map((row) => row.specifier)
          .filter((specifier) => !PROGRAM_CLIENT_LIBRARY_SPECIFIERS.has(specifier)),
      ),
    ].sort(compareText);
    if (specifiers.length > 0) {
      try {
        clientLibraries = await ports.clientLibraries(specifiers, loaded);
      } catch (error) {
        if (isCodedError(error)) return refused([fromCodedError(error)]);
        return refused([
          diagnostic(
            "KST_PROGRAM_SUBMISSION_BASIS_FAILED",
            "system",
            "Program client libraries lack an admitted closure",
            "report-system-fault",
            { reason: "dependency-authority-unavailable" },
          ),
        ]);
      }
    }
  }
  if (clientLibraries !== undefined) {
    const limits = programClientLibraryLimitsV1(clientLibraries);
    for (const row of client.manifest.environment) {
      const allowed = limits.get(row.specifier);
      if (allowed !== undefined && !allowed.has(row.importedName)) {
        refusals.push(
          dependencyDiagnostic(
            "client-export-unsupported",
            row.specifier,
            row.importingModulePath,
            "client",
          ),
        );
      }
    }
    if (refusals.length > 0) return refused(refusals);
  }

  // 8. Evidence.
  const byProjectionThenBinding = <
    T extends { projection: string; importingModulePath: string; localName: string },
  >(
    left: T,
    right: T,
  ) =>
    compareText(left.projection, right.projection) ||
    compareText(left.importingModulePath, right.importingModulePath) ||
    compareText(left.localName, right.localName);
  const canonicalModules = paths.map((path) => {
    const module = modules.get(path)!;
    return Object.freeze({
      path,
      moduleId: module.file.nf.id as `b3:${string}`,
      source: module.source,
      directives: sourceDirectives(module.directives),
    });
  });
  let catalogEvidence =
    input.catalogEvidence === undefined
      ? undefined
      : ownProgramCatalogEvidenceV1(input.catalogEvidence);
  if (input.catalogInput !== undefined) {
    if (catalogEvidence !== undefined)
      throw new TypeError("Catalog admission cannot combine retained and new evidence");
    // The host-issued claim binds the exact application and program sources (one pass over the
    // application source per catalog refill).
    const appSource = programAppSourceV1(loaded);
    const previousSource = [
      ...appSource,
      ...input.catalogInput.previousFiles.map(({ path, source }) => ({ path, source })),
    ];
    const next = [...appSource, ...input.files.map(({ path, source }) => ({ path, source }))];
    const canonicalNext = [
      ...appSource,
      ...canonicalModules.map(({ path, source }) => ({ path, source })),
    ];
    // The claim binds the submitted bytes; the source id is of the stored ones.
    const relation = bindCatalogSourceEvidenceV1({
      claim: input.catalogInput.claim,
      previous: previousSource,
      next,
      previousSourceId: hashCanonicalId("b3:", encoder.encode(canonicalJson(previousSource))),
      nextSourceId: hashCanonicalId("b3:", encoder.encode(canonicalJson(canonicalNext))),
    });
    catalogEvidence = ownProgramCatalogEvidenceV1({
      version: 1,
      previousRevisionId: input.catalogInput.previousRevisionId,
      relation,
    });
  }
  let attachment: ProgramAttachmentV1 | undefined;
  if (input.attachment !== undefined && input.attachment !== null) {
    try {
      attachment = ownProgramAttachmentV1(input.attachment, programPaths);
    } catch (error) {
      return refused([
        diagnostic(
          "KST_ATTACHMENT_OPERATIONS_INVALID",
          "user",
          `KST_ATTACHMENT_OPERATIONS_INVALID attachment contract refused: ${error instanceof Error ? error.message : String(error)}`,
          "declare-attachment-operations",
          { reason: "malformed-operations", programId },
        ),
      ]);
    }
  }

  // 9. Material: concatenations of the retained per-module slices.
  const material: ProgramMaterialV1 = {
    abi: PROGRAM_MATERIAL_ABI,
    nativeQuerySources,
    // Unfiltered: whether a candidate produces a rule depends on the style epoch, and material
    // is revision identity. Delivery compiles against the page release's epoch and filters there.
    styleCandidates: [
      ...new Set([
        ...paths.flatMap((path) => slices.get(path)!.styleCandidates),
        ...(clientLibraries?.catalogCandidates ?? []),
      ]),
    ].sort(compareText),
    ...(clientLibraries === undefined ? {} : { clientLibraries }),
    modules: canonicalModules,
    owners: owners.map((owner) => ({ ...owner, nodeId: owner.nodeId as `b3:${string}` })),
    serverEntries: [...graph.entries.values()]
      .sort((left, right) => compareText(left.entryId, right.entryId))
      .map((entry) => ({
        entryId: entry.entryId,
        modulePath: entry.modulePath,
        localName: entry.localName,
      })),
    crossHostLinks: paths
      .flatMap((path) => graph.modules.get(path)?.crossHostLinks ?? [])
      .sort((left, right) => compareText(left.localSlot, right.localSlot))
      .map((row) => ({ ...row })),
    externalLinks: externalRows.map(({ row }) => row).sort(byProjectionThenBinding),
    environment: [...environment].sort(byProjectionThenBinding),
    unboundImports: paths
      .flatMap((path) => slices.get(path)!.unbound)
      .sort(
        (left, right) =>
          compareText(left.importingModulePath, right.importingModulePath) ||
          compareText(left.localName, right.localName),
      ),
    admissionConfiguration,
    programProfile,
    sharedProfiles,
    ...(catalogEvidence === undefined ? {} : { catalogEvidence }),
    profiles: PROGRAM_RELAXED_V1_PROFILES,
    ...(attachment === undefined ? {} : { attachment }),
  };
  if (encoder.encode(canonicalJson(material)).byteLength > PROGRAM_MATERIAL_MAX_BYTES) {
    return refused([sourceDiagnostic("too-large", null)]);
  }
  const owned = ownProgramMaterialV1(material);
  const basis: ProgramBasisV1 = Object.freeze({
    programId,
    app,
    configurationKey,
    paths,
    modules,
    semantic: semantic.basis,
    interpreted: successor.basis,
    candidates,
    slices,
    sites,
    material: owned,
  });
  return {
    ok: true,
    material: owned,
    get normalized() {
      return programNormV1(basis);
    },
    fastPath,
    prepared: { client, server },
    basis,
    reports: successor.reports,
  };
}
// ── Material codec ───────────────────────────────────────────────────────────

const PROJECTIONS: ReadonlySet<string> = new Set(["client", "server"]);
const ABIS: ReadonlySet<string> = new Set(["linked-call/1", "live-value/1"]);

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be a non-empty string`);
  return value;
}

function b3(value: unknown, at: string): `b3:${string}` {
  if (!isCanonicalId("b3:", value)) throw new TypeError(`${at} must be a b3 canonical id`);
  return value as `b3:${string}`;
}

function literal<T extends string>(value: unknown, allowed: ReadonlySet<string>, at: string): T {
  if (typeof value !== "string" || !allowed.has(value))
    throw new TypeError(`${at} is not an admitted value`);
  return value as T;
}

function array(value: unknown, at: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return value;
}

function sortedUnique<T>(rows: readonly T[], key: (row: T) => string, at: string): readonly T[] {
  for (let index = 1; index < rows.length; index += 1) {
    if (compareText(key(rows[index - 1]!), key(rows[index]!)) >= 0) {
      throw new TypeError(`${at} must be sorted and duplicate-free`);
    }
  }
  return Object.freeze([...rows]);
}

const joinKey = (...parts: readonly string[]): string => parts.join("\0");

function ownProfile(
  value: unknown,
  projection: ProgramProjection,
  at: string,
): RelaxedNfExecutionProfile {
  const row = exactOwnRecord(
    value,
    [
      "id",
      "projection",
      "interpreterAbi",
      "crossing",
      "externalCallAbi",
      "liveValueAbi",
      "activationResources",
      "invocationResources",
    ],
    [],
    at,
  );
  const readableId = row.id === RELAXED_PROFILE_ID;
  if (
    !readableId ||
    row.projection !== projection ||
    row.crossing !== "relaxed" ||
    row.interpreterAbi !== "interpreter/1" ||
    row.externalCallAbi !== "linked-call/1" ||
    row.liveValueAbi !== "live-value/1"
  ) {
    throw new TypeError(`${at} is not the ${RELAXED_PROFILE_ID} ${projection} profile`);
  }
  const resources = (entry: unknown, where: string): MeteredResourcePosture => {
    const posture = exactOwnRecord(
      entry,
      ["fuel", "allocation", "deadlineMs", "nfMetering"],
      [],
      where,
    );
    for (const key of ["fuel", "allocation", "deadlineMs"] as const) {
      if (!Number.isSafeInteger(posture[key]) || (posture[key] as number) < 0) {
        throw new TypeError(`${where}.${key} must be a non-negative safe integer`);
      }
    }
    if (posture.nfMetering !== "deterministic")
      throw new TypeError(`${where}.nfMetering must be deterministic`);
    return {
      fuel: posture.fuel as number,
      allocation: posture.allocation as number,
      deadlineMs: posture.deadlineMs as number,
      nfMetering: "deterministic",
    };
  };
  return {
    id: row.id as typeof RELAXED_PROFILE_ID,
    projection,
    interpreterAbi: "interpreter/1",
    crossing: "relaxed",
    externalCallAbi: "linked-call/1",
    liveValueAbi: "live-value/1",
    activationResources: resources(row.activationResources, `${at}.activationResources`),
    invocationResources: resources(row.invocationResources, `${at}.invocationResources`),
  };
}

/**
 * Materials this function returned, with their canonical byte length. Each is deeply frozen, so
 * owning one again under a bound it meets returns it without validating it again.
 */
const OWNED_MATERIALS = new WeakMap<object, number>();

/**
 * Own one `ProgramMaterialV1`: exact keys, closed literals, sorted
 * duplicate-free rows, references into the program's own modules, and the
 * canonical byte bound. Returns a fresh deeply frozen copy, or the value itself when this
 * function returned it.
 */
export function ownProgramMaterialV1(
  value: unknown,
  maxCanonicalBytes: number = PROGRAM_MATERIAL_MAX_BYTES,
): ProgramMaterialV1 {
  const ownedBytes =
    typeof value === "object" && value !== null ? OWNED_MATERIALS.get(value) : undefined;
  if (ownedBytes !== undefined && ownedBytes <= maxCanonicalBytes)
    return value as ProgramMaterialV1;
  const at = "program material";
  let canonical: string;
  try {
    canonical = canonicalJson(value);
  } catch (error) {
    throw new TypeError(`${at} must be a JSON value`, { cause: error });
  }
  const canonicalBytes = encoder.encode(canonical).byteLength;
  if (canonicalBytes > maxCanonicalBytes) {
    throw new TypeError(`${at} exceeds ${maxCanonicalBytes} canonical bytes`);
  }
  const row = exactOwnRecord(
    value,
    [
      "abi",
      "modules",
      "owners",
      "serverEntries",
      "crossHostLinks",
      "externalLinks",
      "environment",
      "unboundImports",
      "profiles",
      "nativeQuerySources",
      "admissionConfiguration",
      "programProfile",
      "sharedProfiles",
    ],
    ["attachment", "styleCandidates", "catalogEvidence", "clientLibraries"],
    at,
  );
  if (row.abi !== PROGRAM_MATERIAL_ABI)
    throw new TypeError(`${at}.abi is not ${PROGRAM_MATERIAL_ABI}`);

  const modules = sortedUnique(
    array(row.modules, `${at}.modules`).map((entry, index) => {
      const where = `${at}.modules[${index}]`;
      const module = exactOwnRecord(entry, ["path", "moduleId", "source", "directives"], [], where);
      const directives = array(module.directives, `${where}.directives`);
      if (
        directives.length > 2 ||
        new Set(directives).size !== directives.length ||
        directives.some(
          (directive) =>
            !["use interpreter", "use strict-profile", "use relaxed"].includes(directive as string),
        ) ||
        (directives.includes("use strict-profile") && directives.includes("use relaxed"))
      ) {
        throw new TypeError(`${where}.directives admits only one "use interpreter"`);
      }
      if (typeof module.source !== "string")
        throw new TypeError(`${where}.source must be a string`);
      return {
        path: text(module.path, `${where}.path`),
        moduleId: b3(module.moduleId, `${where}.moduleId`),
        source: module.source,
        directives: Object.freeze([...directives]) as readonly (
          | "use interpreter"
          | "use strict-profile"
          | "use relaxed"
        )[],
      };
    }),
    (module) => module.path,
    `${at}.modules`,
  );
  if (modules.length === 0) throw new TypeError(`${at}.modules must not be empty`);
  const namespace = /^karst-programs\/([^/]+)\//u.exec(modules[0]!.path)?.[1];
  const prefix = `${PROGRAM_SOURCE_ROOT}/${namespace ?? ""}/`;
  if (namespace === undefined)
    throw new TypeError(`${at}.modules must live under ${PROGRAM_SOURCE_ROOT}/<programId>/`);
  ownProgramId(namespace, `${at}.modules program namespace`);
  for (const module of modules) {
    if (!isCanonicalProjectModulePath(module.path) || !module.path.startsWith(prefix)) {
      throw new TypeError(`${at}.modules path ${JSON.stringify(module.path)} is outside ${prefix}`);
    }
  }
  const modulePaths = new Set(modules.map((module) => module.path));
  const programPath = (value: unknown, where: string): string => {
    const path = text(value, where);
    if (!modulePaths.has(path)) throw new TypeError(`${where} must name a module of this program`);
    return path;
  };

  const owners = sortedUnique(
    array(row.owners, `${at}.owners`).map((entry, index) => {
      const where = `${at}.owners[${index}]`;
      const owner = exactOwnRecord(
        entry,
        ["modulePath", "localName", "nodeId", "cellKind", "projection"],
        [],
        where,
      );
      return {
        modulePath: programPath(owner.modulePath, `${where}.modulePath`),
        localName: text(owner.localName, `${where}.localName`),
        nodeId: b3(owner.nodeId, `${where}.nodeId`),
        cellKind: literal<"definition" | "state">(
          owner.cellKind,
          new Set(["definition", "state"]),
          `${where}.cellKind`,
        ),
        projection: literal<ProgramProjection>(
          owner.projection,
          PROJECTIONS,
          `${where}.projection`,
        ),
      };
    }),
    (owner) => joinKey(owner.modulePath, owner.localName, owner.projection),
    `${at}.owners`,
  );

  const serverEntries = sortedUnique(
    array(row.serverEntries, `${at}.serverEntries`).map((entry, index) => {
      const where = `${at}.serverEntries[${index}]`;
      const server = exactOwnRecord(entry, ["entryId", "modulePath", "localName"], [], where);
      return {
        entryId: text(server.entryId, `${where}.entryId`),
        modulePath: programPath(server.modulePath, `${where}.modulePath`),
        localName: text(server.localName, `${where}.localName`),
      };
    }),
    (entry) => entry.entryId,
    `${at}.serverEntries`,
  );

  const crossHostLinks = sortedUnique(
    array(row.crossHostLinks, `${at}.crossHostLinks`).map((entry, index) => {
      const where = `${at}.crossHostLinks[${index}]`;
      const link = exactOwnRecord(
        entry,
        [
          "localSlot",
          "importingModulePath",
          "localName",
          "serverPartitionId",
          "serverModulePath",
          "serverLocalName",
          "entryId",
        ],
        [],
        where,
      );
      if (link.serverPartitionId !== PROGRAM_SERVER_PARTITION_ID) {
        throw new TypeError(`${where}.serverPartitionId must be ${PROGRAM_SERVER_PARTITION_ID}`);
      }
      return {
        localSlot: text(link.localSlot, `${where}.localSlot`),
        importingModulePath: programPath(link.importingModulePath, `${where}.importingModulePath`),
        localName: text(link.localName, `${where}.localName`),
        serverPartitionId: PROGRAM_SERVER_PARTITION_ID,
        serverModulePath: programPath(link.serverModulePath, `${where}.serverModulePath`),
        serverLocalName: text(link.serverLocalName, `${where}.serverLocalName`),
        entryId: text(link.entryId, `${where}.entryId`),
      };
    }),
    (link) => link.localSlot,
    `${at}.crossHostLinks`,
  );
  const entriesById = new Map(serverEntries.map((entry) => [entry.entryId, entry]));
  crossHostLinks.forEach((link, index) => {
    const entry = entriesById.get(link.entryId);
    if (
      entry === undefined ||
      entry.modulePath !== link.serverModulePath ||
      entry.localName !== link.serverLocalName
    ) {
      throw new TypeError(
        `${at}.crossHostLinks[${index}] must name a server entry of the same declaration`,
      );
    }
  });

  const externalLinks = sortedUnique(
    array(row.externalLinks, `${at}.externalLinks`).map((entry, index) => {
      const where = `${at}.externalLinks[${index}]`;
      const link = exactOwnRecord(
        entry,
        ["projection", "importingModulePath", "localName", "targetModulePath", "exportName", "abi"],
        [],
        where,
      );
      const targetModulePath = text(link.targetModulePath, `${where}.targetModulePath`);
      if (
        !isCanonicalProjectModulePath(targetModulePath) ||
        targetModulePath.startsWith(`${PROGRAM_SOURCE_ROOT}/`)
      ) {
        throw new TypeError(`${where}.targetModulePath must be an application module path`);
      }
      return {
        projection: literal<ProgramProjection>(link.projection, PROJECTIONS, `${where}.projection`),
        importingModulePath: programPath(link.importingModulePath, `${where}.importingModulePath`),
        localName: text(link.localName, `${where}.localName`),
        targetModulePath,
        exportName: text(link.exportName, `${where}.exportName`),
        abi: literal<NfExternalAbi>(link.abi, ABIS, `${where}.abi`),
      };
    }),
    (link) => joinKey(link.projection, link.importingModulePath, link.localName),
    `${at}.externalLinks`,
  );

  const environment = sortedUnique(
    array(row.environment, `${at}.environment`).map((entry, index) => {
      const where = `${at}.environment[${index}]`;
      const binding = exactOwnRecord(
        entry,
        [
          "projection",
          "importingModulePath",
          "localName",
          "specifier",
          "importedName",
          "bindingClass",
        ],
        [],
        where,
      );
      const specifier = text(binding.specifier, `${where}.specifier`);
      if (isProjectSpecifier(specifier))
        throw new TypeError(`${where}.specifier must be a bare specifier`);
      return {
        projection: literal<ProgramProjection>(
          binding.projection,
          PROJECTIONS,
          `${where}.projection`,
        ),
        importingModulePath: programPath(
          binding.importingModulePath,
          `${where}.importingModulePath`,
        ),
        localName: text(binding.localName, `${where}.localName`),
        specifier,
        importedName: text(binding.importedName, `${where}.importedName`),
        bindingClass: literal<"capability" | "library">(
          binding.bindingClass,
          new Set(["capability", "library"]),
          `${where}.bindingClass`,
        ),
      };
    }),
    (binding) => joinKey(binding.projection, binding.importingModulePath, binding.localName),
    `${at}.environment`,
  );

  const unboundImports = sortedUnique(
    array(row.unboundImports, `${at}.unboundImports`).map((entry, index) => {
      const where = `${at}.unboundImports[${index}]`;
      const binding = exactOwnRecord(
        entry,
        ["importingModulePath", "localName", "specifier", "targetModulePath", "exportName"],
        [],
        where,
      );
      const specifier = text(binding.specifier, `${where}.specifier`);
      let targetModulePath: string | null = null;
      if (isProjectSpecifier(specifier)) {
        targetModulePath = text(binding.targetModulePath, `${where}.targetModulePath`);
        if (
          !isCanonicalProjectModulePath(targetModulePath) ||
          targetModulePath.startsWith(`${PROGRAM_SOURCE_ROOT}/`)
        ) {
          throw new TypeError(`${where}.targetModulePath must be an application module path`);
        }
      } else if (binding.targetModulePath !== null) {
        throw new TypeError(`${where}.targetModulePath must be null for a bare specifier`);
      }
      return {
        importingModulePath: programPath(
          binding.importingModulePath,
          `${where}.importingModulePath`,
        ),
        localName: text(binding.localName, `${where}.localName`),
        specifier,
        targetModulePath,
        exportName: text(binding.exportName, `${where}.exportName`),
      };
    }),
    (binding) => joinKey(binding.importingModulePath, binding.localName),
    `${at}.unboundImports`,
  );

  const profiles = exactOwnRecord(row.profiles, ["client", "server"], [], `${at}.profiles`);
  const admissionConfiguration = parseAdmissionConfigurationV1(row.admissionConfiguration);
  if (admissionConfiguration === undefined)
    throw new TypeError(`${at}.admissionConfiguration is invalid`);
  if (
    row.programProfile !== null &&
    row.programProfile !== "strict" &&
    row.programProfile !== "relaxed"
  )
    throw new TypeError(`${at}.programProfile is invalid`);
  const selected = exactOwnRecord(
    row.sharedProfiles,
    ["client", "server"],
    [],
    `${at}.sharedProfiles`,
  );
  const sharedProfiles = {
    client: decodeSharedNfExecutionProfile(
      encodeSharedNfExecutionProfile(selected.client as SharedNfExecutionProfile),
    ),
    server: decodeSharedNfExecutionProfile(
      encodeSharedNfExecutionProfile(selected.server as SharedNfExecutionProfile),
    ),
  };
  for (const projection of ["client", "server"] as const) {
    const profile = sharedProfiles[projection];
    if (
      profile.sourceOwner !== "program" ||
      profile.projection !== projection ||
      profile.programProfile !== row.programProfile ||
      profile.defaults.defaultExecutor.client !== admissionConfiguration.defaultExecutor.client ||
      profile.defaults.defaultExecutor.server !== admissionConfiguration.defaultExecutor.server ||
      profile.defaults.interpreterProfile !== admissionConfiguration.interpreterProfile ||
      canonicalJson(profile.relaxed) !== canonicalJson(profiles[projection]) ||
      profile.modules.some((module) => !modulePaths.has(module.modulePath))
    ) {
      throw new TypeError(
        `${at}.sharedProfiles does not bind its actual source owner and saved defaults`,
      );
    }
  }
  const owned: ProgramMaterialV1 = deepFreeze({
    abi: PROGRAM_MATERIAL_ABI,
    nativeQuerySources: ownProgramNativeQuerySources(row.nativeQuerySources),
    ...(row.clientLibraries === undefined
      ? {}
      : { clientLibraries: ownProgramClientLibraryMaterialV1(row.clientLibraries) }),
    ...(row.styleCandidates === undefined
      ? {}
      : {
          styleCandidates: sortedUnique(
            array(row.styleCandidates, `${at}.styleCandidates`).map((candidate) =>
              text(candidate, `${at}.styleCandidates`),
            ),
            (candidate) => candidate,
            `${at}.styleCandidates`,
          ),
        }),
    modules,
    owners,
    serverEntries,
    crossHostLinks,
    externalLinks,
    environment,
    unboundImports,
    admissionConfiguration,
    programProfile: row.programProfile,
    sharedProfiles,
    ...(row.catalogEvidence === undefined
      ? {}
      : { catalogEvidence: ownProgramCatalogEvidenceV1(row.catalogEvidence) }),
    profiles: {
      client: ownProfile(profiles.client, "client", `${at}.profiles.client`),
      server: ownProfile(profiles.server, "server", `${at}.profiles.server`),
    },
    ...(Object.hasOwn(row, "attachment")
      ? {
          attachment: ownProgramAttachmentV1(row.attachment, modulePaths, `${at}.attachment`),
        }
      : {}),
  });
  OWNED_MATERIALS.set(owned, canonicalBytes);
  return owned;
}

/** The store's material codec for `ProgramMaterialV1`. */
export function programMaterialCodecV1(
  maxCanonicalBytes: number = PROGRAM_MATERIAL_MAX_BYTES,
): ProgramMaterialCodec<ProgramMaterialV1> {
  return Object.freeze({
    maxCanonicalBytes,
    own: (value: unknown) => ownProgramMaterialV1(value, maxCanonicalBytes),
    moduleTexts: (material: ProgramMaterialV1) => material.modules.map((module) => module.source),
  });
}
