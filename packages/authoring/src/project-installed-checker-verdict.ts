import { canonicalBytewiseCompare, hashCanonicalId, sha256Hex } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import { moduleStatements, type NormNode } from "@karst/nf-core";
import { GlobalAugmentation } from "@karst/nf-core/nodes";
import { type CollectionDtsEntryV1, type DtsServingProjection } from "@karst/nf-transform";
import {
  INSTALLED_CHECKER_WITNESS_RENDERER_REVISION,
  installedCheckerVerdictProofAuthorityV1,
  type InstalledCheckerBackendCreationAttemptV1,
  type InstalledCheckerSourceChangeV1,
  type InstalledCheckerSourceDocumentV1,
  type InstalledCheckerStartupWorkV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledCheckerVerdictProofV1,
  type InstalledCheckerWorkV1,
  type OptimisticCheckTargetV1,
  type VerdictDiagnostic,
} from "@karst/ts-checker";

import {
  affectedCollectionsV1,
  collectionTypingsUsesV1,
  type CollectionTypingsShapeV1,
} from "./collection-typings-uses.js";
import { componentResultVerdictInput } from "./component-result-verdict.js";
import {
  projectTemplateCanSkipModuleCheckV1,
  projectTemplateSkipsModuleCheckV1,
  type ProjectOperationsDerivationV1,
} from "./project-template-fill.js";
import type { NativeOptimisticSourceTargetsV1 } from "./native-optimistic-template-census.js";
import { generateProjectCollectionTypings } from "./project-collection-typings.js";
import { normalizedSourceFileForDerivedV1 } from "./project-derive.js";
import type { CandidateTypingsPublisher } from "./publication-contracts.js";
import {
  derivationAuthorityComponentV1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "./project-revision-codecs.js";
import type { ResolvedDerivationContextV1 } from "./project-revision-values.js";
import {
  retainedCurrentOwnerFactsV1,
  retainedModuleDependencyPathsV1,
  type ColdFactSnapshot,
  type CurrentOwnerIndexedFactsV1,
} from "./project-revision-preparer.js";

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface ProjectInstalledCheckerProjectionWorkV1 {
  readonly authorityComponentHashesStarted: number;
  readonly authorityComponentHashesCompleted: number;
  readonly authorityComponentBytesHashed: number;
  readonly sourceRosterRowsRead: number;
  readonly invalidationPathsRead: number;
  readonly sourceIndexReads: number;
  readonly sourcePathsRead: number;
  readonly sourceBytesRead: number;
  readonly sourceHashesStarted: number;
  readonly sourceHashesCompleted: number;
  readonly sourceBytesHashed: number;
  readonly componentFilesProjected: number;
  readonly componentTargetsProjected: number;
  readonly optimisticTargetsProjected: number;
  readonly proofRowsCompared: number;
}

export interface ProjectInstalledCheckerWorkV1 {
  readonly acquisitions: readonly ProjectInstalledCheckerAuthorityAcquisitionWorkV1[];
  readonly startups: readonly InstalledCheckerStartupWorkV1[];
  readonly checks: readonly InstalledCheckerWorkV1[];
  readonly settlements: readonly InstalledCheckerWorkV1[];
  readonly projection: ProjectInstalledCheckerProjectionWorkV1;
  /** Unexpected thrown operation boundaries whose internal work was unavailable. */
  readonly unknownOperations: number;
}

export interface ProjectInstalledCheckerAuthorityAcquisitionWorkV1 {
  readonly installedPackageEntriesVisited: number;
  readonly installedExportEntriesVisited: number;
  readonly installedFileEntriesVisited: number;
  readonly installedNativeBindingEntriesVisited: number;
  readonly fileReadsStarted: number;
  readonly fileReadsCompleted: number;
  readonly fileBytesRead: number;
  readonly base64DecodesStarted: number;
  readonly base64DecodesCompleted: number;
  readonly base64BytesDecoded: number;
  readonly hashesStarted: number;
  readonly hashesCompleted: number;
  readonly hashBytes: number;
  readonly parsesStarted: number;
  readonly parsesCompleted: number;
  readonly closureEntriesVisited: number;
  readonly closureEdgesVisited: number;
  readonly metadataScansStarted: number;
  readonly metadataScansCompleted: number;
  readonly metadataEntriesVisited: number;
  readonly identityHashesStarted: number;
  readonly identityHashesCompleted: number;
  readonly identityHashBytes: number;
}

export type ProjectInstalledCheckerCheckAttemptV1 =
  | Readonly<{
      kind: "checked";
      candidate: InstalledCheckerVerdictProofV1;
      work: ProjectInstalledCheckerWorkV1;
    }>
  | Readonly<{
      kind: "refused" | "held";
      diagnostics: readonly ProjectInstalledCheckerDiagnosticV1[];
      work: ProjectInstalledCheckerWorkV1;
    }>
  | Readonly<{
      kind: "cold-required";
      work: ProjectInstalledCheckerWorkV1;
    }>;

/**
 * A successor of a pending candidate (`chained-call-preparation.md` §2.5): its verdict-ok proof
 * and the derivation's change from it. The successor supersedes it; the chain settles as one.
 */
export interface InstalledCheckerChainV1 {
  readonly basis: InstalledCheckerVerdictProofV1;
  readonly changedPaths: readonly string[];
  readonly affectedPaths: readonly string[];
}

/**
 * A successor check started before compiler preparation
 * (`type-check-beside-owner-preparation.md`): it supplies no optimistic targets, so it checks under
 * the basis roster. `sent` resolves once the backend has written the documents and sent the
 * queries, or the attempt ended first.
 */
export interface InstalledCheckerEarlyCheckV1 {
  readonly sent: Promise<void>;
  readonly checked: Promise<
    Readonly<{
      attempt: ProjectInstalledCheckerCheckAttemptV1;
      /**
       * True when supplying `optimisticTargets`, compiler preparation's, leaves the roster this
       * attempt checked under unchanged: the attempt is then the check those targets would get.
       * An attempt that ended before it read a roster adopts every roster.
       */
      adopts(optimisticTargets: readonly NativeOptimisticSourceTargetsV1[]): boolean;
    }>
  >;
}

/** `checkIsolated`'s result: the verdict and its diagnostics. */
export type InstalledCheckerIsolatedCheckV1 = Readonly<{
  kind: "ok" | "refused" | "held";
  diagnostics: readonly ProjectInstalledCheckerDiagnosticV1[];
}>;

export type ProjectInstalledCheckerSettlementAttemptV1 =
  | Readonly<{ kind: "settled"; work: ProjectInstalledCheckerWorkV1 }>
  | Readonly<{
      kind: "held";
      diagnostics: readonly VerdictDiagnostic[];
      work: ProjectInstalledCheckerWorkV1;
    }>;

export interface ProjectInstalledCheckerBackendFactoryV1 {
  readonly authorityId: `b3:${string}`;
  readonly acquisitionWork: ProjectInstalledCheckerAuthorityAcquisitionWorkV1;
  /** Exact serving posture used for the candidate collection typings. */
  readonly servingProjection: DtsServingProjection;
  /** Root-owned live declaration output, shared with stopped-project generation. */
  readonly candidateTypingsPublisher?: CandidateTypingsPublisher;
  /** Stable compiler/stdlib/Solid/catalog authority; ecosystem membership is separate. */
  readonly parserCompilerComponent?: ReturnType<
    typeof projectInstalledCheckerParserCompilerComponentV1
  >;
  /** Exact selected installed declaration membership. */
  readonly importResolutionComponent?: ReturnType<
    typeof projectInstalledCheckerImportResolutionComponentV1
  >;
  create(): Promise<InstalledCheckerBackendCreationAttemptV1>;
  /** Test lanes only: a backend outside the one `create` owns, for `checkIsolated`. */
  createIsolated?(): Promise<InstalledCheckerBackendCreationAttemptV1>;
}

type ProjectInstalledCheckerDiagnosticV1 =
  | VerdictDiagnostic
  | Readonly<{
      code: "KST_COLLECTION_DECLARATIONS_INVALID";
      fault: "user";
      message: string;
      repair: Readonly<{ id: "fix-collection-decl"; params: Readonly<Record<string, unknown>> }>;
    }>
  | Readonly<{
      code: "KST_COLLECTION_ACCESS_INVALID";
      fault: "user";
      message: string;
      repair: Readonly<{ id: "fix-collection-access"; params: Readonly<Record<string, unknown>> }>;
    }>;

export interface ProjectInstalledCheckerSelectionEvidenceV1 {
  readonly installedGraphIdentity: `b3:${string}`;
  readonly sortedRequestedSpecifiers: readonly string[];
}

/** The backend for a context, and the installed membership of one exact requested roster. */
export interface ProjectInstalledCheckerBackendSelectionV1 {
  readonly factory: ProjectInstalledCheckerBackendFactoryV1;
  /** Exact resolved membership; null exactly for the empty roster. */
  readonly evidence: ProjectInstalledCheckerSelectionEvidenceV1 | null;
}

export interface ProjectInstalledCheckerBackendSelectorV1 {
  /**
   * The backend `context` selects, with the evidence of the sorted unique roster prepared by
   * compiler preparation. The roster never selects the backend.
   */
  select(
    sortedRequestedSpecifiers: readonly string[],
    context: ResolvedDerivationContextV1,
  ): ProjectInstalledCheckerBackendSelectionV1 | Promise<ProjectInstalledCheckerBackendSelectionV1>;
}

/** Selection result retained until emitted ecosystem metadata is verified against it. */
export interface ProjectInstalledCheckerRosterSelectionV1 {
  readonly context: ResolvedDerivationContextV1;
  readonly authorityChanged: boolean;
  readonly work: ProjectInstalledCheckerWorkV1;
  /** Exact roster the selection was made from. */
  readonly sortedRequestedSpecifiers: readonly string[];
  /** Selector-resolved membership; null for the empty roster or a fixed backend factory. */
  readonly evidence: ProjectInstalledCheckerSelectionEvidenceV1 | null;
}

/** Sorted, unique, non-empty specifiers in `ecosystemSpecifiers` order. */
export function exactProjectInstalledCheckerRosterV1(value: readonly string[]): readonly string[] {
  const roster = [...value];
  if (
    roster.some(
      (specifier, index) =>
        typeof specifier !== "string" ||
        specifier.length === 0 ||
        (index > 0 && roster[index - 1]! >= specifier),
    )
  ) {
    throw new TypeError("installed checker ecosystem roster must be sorted, unique and non-empty");
  }
  return Object.freeze(roster);
}

function ownSelectionEvidence(
  evidence: ProjectInstalledCheckerSelectionEvidenceV1 | null,
  roster: readonly string[],
): ProjectInstalledCheckerSelectionEvidenceV1 | null {
  if (evidence === null) {
    if (roster.length !== 0) {
      throw new TypeError(
        "installed checker selection omits membership evidence for a requested roster",
      );
    }
    return null;
  }
  const selected = exactProjectInstalledCheckerRosterV1(evidence.sortedRequestedSpecifiers);
  if (
    roster.length === 0 ||
    !/^b3:[0-9a-f]{32}$/u.test(evidence.installedGraphIdentity) ||
    selected.length !== roster.length ||
    selected.some((specifier, index) => specifier !== roster[index])
  ) {
    throw new TypeError("installed checker selection evidence differs from the requested roster");
  }
  return Object.freeze({
    installedGraphIdentity: evidence.installedGraphIdentity,
    sortedRequestedSpecifiers: selected,
  });
}

/**
 * Emission consumes the inputs the verdict was selected from, so its ecosystem
 * metadata must name exactly that membership: no bundle for an empty roster,
 * otherwise the same roster and, when resolved, the same installed graph.
 */
export function requireSelectedProjectInstalledCheckerEcosystemV1(
  selection: Pick<
    ProjectInstalledCheckerRosterSelectionV1,
    "sortedRequestedSpecifiers" | "evidence"
  >,
  emitted: ProjectInstalledCheckerSelectionEvidenceV1 | null,
): void {
  const roster = selection.sortedRequestedSpecifiers;
  if (emitted === null) {
    if (roster.length !== 0) {
      throw new TypeError(
        `emitted client output omits the selected installed ecosystem: selected=${JSON.stringify(roster)}`,
      );
    }
    return;
  }
  if (
    emitted.sortedRequestedSpecifiers.length !== roster.length ||
    emitted.sortedRequestedSpecifiers.some((specifier, index) => specifier !== roster[index]) ||
    (selection.evidence !== null &&
      emitted.installedGraphIdentity !== selection.evidence.installedGraphIdentity)
  ) {
    throw new TypeError(
      `emitted ecosystem differs from the installed checker selection: selected=${JSON.stringify(roster)} emitted=${JSON.stringify(emitted.sortedRequestedSpecifiers)} selectedGraph=${JSON.stringify(selection.evidence?.installedGraphIdentity ?? null)} emittedGraph=${JSON.stringify(emitted.installedGraphIdentity)}`,
    );
  }
}

export interface ProjectInstalledCheckerVerdictProviderV1 {
  select(
    sortedRequestedSpecifiers: readonly string[],
    context: ResolvedDerivationContextV1,
  ): Promise<ProjectInstalledCheckerRosterSelectionV1>;
  /**
   * `optimisticTargets` carries the check targets compiler preparation derived
   * for this exact fact snapshot: one row per source path it recomputed. Only
   * that preparation holds the native facts, action roots/projections and
   * server references the census needs, so the provider never derives them.
   */
  opening(
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
  ): Promise<ProjectInstalledCheckerCheckAttemptV1>;
  /**
   * Loads an accepted revision whose passing verdict history records under the selected checker's
   * derivation context (the caller compares the ids): `opening`'s install work without its
   * diagnostics, as an `adopted` proof. A failure the accepted revision once passed (a collection
   * typings refusal, a preflight finding) holds as a system fault. After a changed checker
   * authority (`freshOpeningRequired`) it runs `opening`'s complete check instead, and a refusal
   * holds the same way.
   */
  adopting(
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
  ): Promise<ProjectInstalledCheckerCheckAttemptV1>;
  /**
   * `before`: the accepted facts, or with `chain` the pending candidate's, on whose installed
   * documents this one checks the change from it.
   */
  successor(
    before: ColdFactSnapshot,
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
    templateFill?: ProjectOperationsDerivationV1,
    chain?: InstalledCheckerChainV1,
  ): Promise<ProjectInstalledCheckerCheckAttemptV1>;
  /** `successor` with no supplied targets, started before compiler preparation. */
  earlySuccessor(
    before: ColdFactSnapshot,
    facts: ColdFactSnapshot,
    signal: AbortSignal,
    templateFill?: ProjectOperationsDerivationV1,
    chain?: InstalledCheckerChainV1,
  ): InstalledCheckerEarlyCheckV1;
  /**
   * True unless a path the change from the basis (`chain`, else the accepted revision) touched owns
   * basis optimistic targets: their sites name the basis source, so an early check under them
   * could fail on a moved site.
   */
  earlyTargetsHold(facts: ColdFactSnapshot, chain?: InstalledCheckerChainV1): boolean;
  /** True for the live backend's checked pending candidate: a `chain` basis. */
  chainable(candidate: InstalledCheckerVerdictProofV1): boolean;
  /**
   * Test lanes only (the complete-check audit): every document of `facts` checked on a fresh
   * backend, with the accepted revision's targets for the modules `optimisticTargets` omits. It
   * shares no compiler state with the live backend and changes none of the provider's.
   */
  checkIsolated(
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
  ): Promise<InstalledCheckerIsolatedCheckV1>;
  settle(
    candidate: InstalledCheckerVerdictProofV1,
    disposition: "accepted" | "abandoned",
    signal?: AbortSignal,
  ): Promise<ProjectInstalledCheckerSettlementAttemptV1>;
  /** True only for the exact accepted proof still owned by the live backend. */
  retainsAccepted(candidate: InstalledCheckerVerdictProofV1): boolean;
  reset(): Promise<void>;
}

interface MutableProjectionWork {
  authorityComponentHashesStarted: number;
  authorityComponentHashesCompleted: number;
  authorityComponentBytesHashed: number;
  sourceRosterRowsRead: number;
  invalidationPathsRead: number;
  sourceIndexReads: number;
  sourcePathsRead: number;
  sourceBytesRead: number;
  sourceHashesStarted: number;
  sourceHashesCompleted: number;
  sourceBytesHashed: number;
  componentFilesProjected: number;
  componentTargetsProjected: number;
  optimisticTargetsProjected: number;
  proofRowsCompared: number;
}

/**
 * One candidate's collection typings: the file the checker reads, and its per-collection entries
 * and remainder digest, which the next successor compares to find the affected collections.
 */
type CandidateCollectionTypingsV1 = Readonly<{
  source: string;
  sourceSha256: `sha256:${string}`;
  entries: ReadonlyMap<string, CollectionDtsEntryV1>;
  remainderSha256: `sha256:${string}`;
}>;

interface ProjectedDocument {
  readonly document: InstalledCheckerSourceDocumentV1;
  readonly sourceSha256: `sha256:${string}`;
}

const EMPTY_PROJECTION_WORK = Object.freeze({
  authorityComponentHashesStarted: 0,
  authorityComponentHashesCompleted: 0,
  authorityComponentBytesHashed: 0,
  sourceRosterRowsRead: 0,
  invalidationPathsRead: 0,
  sourceIndexReads: 0,
  sourcePathsRead: 0,
  sourceBytesRead: 0,
  sourceHashesStarted: 0,
  sourceHashesCompleted: 0,
  sourceBytesHashed: 0,
  componentFilesProjected: 0,
  componentTargetsProjected: 0,
  optimisticTargetsProjected: 0,
  proofRowsCompared: 0,
}) satisfies ProjectInstalledCheckerProjectionWorkV1;

const CHECKER_COMPONENT_PREFIX = "installed-checker-authority-component-v1\0";
const CHECKER_PARSER_COMPILER_COMPONENT_PREFIX = "installed-checker-parser-compiler-component-v1\0";
const CHECKER_IMPORT_RESOLUTION_COMPONENT_PREFIX =
  "installed-checker-import-resolution-component-v1\0";

const CHECKER_WITNESS_RENDERER_COMPONENT_SUFFIX = `\0witness-renderer-revision:${INSTALLED_CHECKER_WITNESS_RENDERER_REVISION}`;

/**
 * Every installed-checker derivation component binds the witness renderer
 * revision beside its authority identity. A renderer change alters which
 * assertions a target produces, so a proof retained under an older renderer
 * must not be reused: the accepted derivation context stops matching and the
 * project reopens cold once. A source hash alone cannot authenticate this.
 */
function installedCheckerComponent<
  N extends
    | "installed-checker-lsp-authority"
    | "installed-checker-parser-compiler"
    | "installed-checker-ecosystem-membership",
>(name: N, prefix: string, authorityId: `b3:${string}`, observeHash?: (bytes: number) => void) {
  if (!/^b3:[0-9a-f]{32}$/u.test(authorityId)) {
    throw new TypeError("installed checker authority identity is invalid");
  }
  const component = derivationAuthorityComponentV1(
    {
      revision: 1 as const,
      name,
      version: "1" as const,
      bytes: new TextEncoder().encode(
        `${prefix}${authorityId}${CHECKER_WITNESS_RENDERER_COMPONENT_SUFFIX}`,
      ),
    },
    observeHash,
  );
  return Object.freeze({
    ...component,
    name,
    version: "1" as const,
    bytes: Uint8Array.from(component.bytes) as Uint8Array<ArrayBuffer>,
  });
}

/** One canonical parser/compiler component for the installed checker authority. */
export function projectInstalledCheckerAuthorityComponentV1(
  authorityId: `b3:${string}`,
  observeHash?: (bytes: number) => void,
): Readonly<{
  revision: 1;
  name: "installed-checker-lsp-authority";
  version: "1";
  contentId: `b3:${string}`;
  bytes: Uint8Array;
}> {
  return installedCheckerComponent(
    "installed-checker-lsp-authority",
    CHECKER_COMPONENT_PREFIX,
    authorityId,
    observeHash,
  );
}

/** Stable compiler authority component, independent of selected ecosystem declarations. */
export function projectInstalledCheckerParserCompilerComponentV1(
  stableAuthorityId: `b3:${string}`,
) {
  return installedCheckerComponent(
    "installed-checker-parser-compiler",
    CHECKER_PARSER_COMPILER_COMPONENT_PREFIX,
    stableAuthorityId,
  );
}

/** Exact installed declaration membership component for import resolution. */
export function projectInstalledCheckerImportResolutionComponentV1(
  selectedAuthorityId: `b3:${string}`,
) {
  return installedCheckerComponent(
    "installed-checker-ecosystem-membership",
    CHECKER_IMPORT_RESOLUTION_COMPONENT_PREFIX,
    selectedAuthorityId,
  );
}

/** Replace the checker's stable compiler and selected declaration-membership components. */
export function replaceProjectInstalledCheckerContextV1(
  context: ResolvedDerivationContextV1,
  factory: ProjectInstalledCheckerBackendFactoryV1,
): ResolvedDerivationContextV1 {
  const parser = factory.parserCompilerComponent;
  const membership = factory.importResolutionComponent;
  if (parser === undefined || membership === undefined) {
    throw new TypeError("installed checker selection omits derivation authority components");
  }
  const parserComponents = context.parserCompiler.components
    .filter((row) => row.name !== parser.name && row.name !== "installed-checker-lsp-authority")
    .map((row) =>
      Object.freeze({
        revision: 1 as const,
        name: row.name,
        version: row.version,
        bytes: Uint8Array.from(row.bytes) as Uint8Array<ArrayBuffer>,
      }),
    );
  parserComponents.push(parser);
  const parserCompiler = derivationAuthorityV1({
    revision: 1,
    kind: "parser-compiler",
    components: parserComponents,
  });
  const components = context.importResolution.components
    .filter((row) => row.name !== membership.name)
    .map((row) =>
      Object.freeze({
        revision: 1 as const,
        name: row.name,
        version: row.version,
        bytes: Uint8Array.from(row.bytes) as Uint8Array<ArrayBuffer>,
      }),
    );
  components.push(membership);
  const importResolution = derivationAuthorityV1({
    revision: 1,
    kind: "import-resolution",
    components,
  });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: context.admissionConfiguration,
    parserCompiler,
    catalogContracts: context.catalogContracts,
    importResolution,
    correspondenceImpact: context.correspondenceImpact,
    claimExtraction: context.claimExtraction,
    authorityInputDerivation: context.authorityInputDerivation,
    preparationAlgorithm: context.preparationAlgorithm,
  });
}

function mutableProjectionWork(): MutableProjectionWork {
  return { ...EMPTY_PROJECTION_WORK };
}

function work(
  projection: MutableProjectionWork = mutableProjectionWork(),
  startups: readonly InstalledCheckerStartupWorkV1[] = [],
  checks: readonly InstalledCheckerWorkV1[] = [],
  settlements: readonly InstalledCheckerWorkV1[] = [],
  acquisitions: readonly ProjectInstalledCheckerAuthorityAcquisitionWorkV1[] = [],
  unknownOperations = 0,
): ProjectInstalledCheckerWorkV1 {
  // The documents this check projected: the opening's whole roster, a successor's changed owners.
  if (projection.sourcePathsRead > 0)
    workCount("installed-checker.source-paths-read", projection.sourcePathsRead);
  return Object.freeze({
    acquisitions: Object.freeze([...acquisitions]),
    startups: Object.freeze([...startups]),
    checks: Object.freeze([...checks]),
    settlements: Object.freeze([...settlements]),
    projection: Object.freeze({ ...projection }),
    unknownOperations,
  });
}

export function emptyProjectInstalledCheckerWorkV1(): ProjectInstalledCheckerWorkV1 {
  return work();
}

export function mergeProjectInstalledCheckerWorkV1(
  left: ProjectInstalledCheckerWorkV1 | undefined,
  right: ProjectInstalledCheckerWorkV1 | undefined,
): ProjectInstalledCheckerWorkV1 | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Object.freeze({
    acquisitions: Object.freeze([...left.acquisitions, ...right.acquisitions]),
    startups: Object.freeze([...left.startups, ...right.startups]),
    checks: Object.freeze([...left.checks, ...right.checks]),
    settlements: Object.freeze([...left.settlements, ...right.settlements]),
    unknownOperations: left.unknownOperations + right.unknownOperations,
    projection: Object.freeze(
      Object.fromEntries(
        Object.keys(EMPTY_PROJECTION_WORK).map((name) => {
          const key = name as keyof ProjectInstalledCheckerProjectionWorkV1;
          return [key, left.projection[key] + right.projection[key]];
        }),
      ) as unknown as ProjectInstalledCheckerProjectionWorkV1,
    ),
  });
}

function sha256(source: string, observed: MutableProjectionWork): `sha256:${string}` {
  observed.sourceHashesStarted += 1;
  const bytes = Buffer.byteLength(source);
  observed.sourceBytesHashed += bytes;
  const digest = `sha256:${sha256Hex(source)}` as const;
  observed.sourceHashesCompleted += 1;
  return digest;
}

function sameTargets(
  left: readonly {
    readonly path: string;
    readonly name: string;
    readonly declarationStart: number;
  }[],
  right: readonly {
    readonly path: string;
    readonly name: string;
    readonly declarationStart: number;
  }[],
): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        row.path === other.path &&
        row.name === other.name &&
        row.declarationStart === other.declarationStart
      );
    })
  );
}

const EMPTY_OPTIMISTIC_TARGETS: readonly OptimisticCheckTargetV1[] = Object.freeze([]);
const EMPTY_PATHS: ReadonlySet<string> = new Set();
const EMPTY_SUPPLIED_TARGETS: readonly NativeOptimisticSourceTargetsV1[] = Object.freeze([]);

/**
 * Key-order-independent serialization of one target roster. Array order is
 * retained because target order is part of the checked contract; object key
 * order is not, because the oracle's target validator rebuilds every record.
 */
function canonicalTargetJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalTargetJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, member]) => member !== undefined)
    .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
    .map(([key, member]) => `${JSON.stringify(key)}:${canonicalTargetJson(member)}`)
    .join(",")}}`;
}

/** Exact content identity of one path's optimistic check targets, in order. */
function optimisticTargetsDigest(targets: readonly OptimisticCheckTargetV1[]): string {
  return canonicalTargetJson(targets);
}

/**
 * The complete current per-path optimistic target roster.
 *
 * `supplied` carries exactly the paths this compiler preparation recomputed.
 * A complete preparation names every module; an addressed successor names only
 * its closure, and every other path keeps the targets the compiler already
 * holds — the same retained analysis its emission reuses. A supplied path that
 * is not a current module is an identity break, not a warning.
 */
function optimisticTargetRosterV1(
  facts: ColdFactSnapshot,
  supplied: readonly NativeOptimisticSourceTargetsV1[],
  retained: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  observed: MutableProjectionWork,
): ReadonlyMap<string, readonly OptimisticCheckTargetV1[]> {
  const modules = new Set<string>();
  for (const file of facts.source.source.files) {
    observed.sourceRosterRowsRead += 1;
    if (file.kind === "module") modules.add(file.path);
  }
  const roster = new Map<string, readonly OptimisticCheckTargetV1[]>();
  for (const path of modules) {
    roster.set(path, retained.get(path) ?? EMPTY_OPTIMISTIC_TARGETS);
  }
  const named = new Set<string>();
  for (const row of supplied) {
    if (!modules.has(row.path)) {
      throw new TypeError(
        `installed checker optimistic check targets name a path that is not a current module: ${row.path}`,
      );
    }
    if (named.has(row.path)) {
      throw new TypeError(`installed checker optimistic check targets repeat ${row.path}`);
    }
    named.add(row.path);
    roster.set(row.path, Object.freeze([...row.targets]));
  }
  return roster;
}

/**
 * True when `supplied` changes nothing in `roster`: each row names a distinct path of `roster` and
 * carries the targets it already holds there. `optimisticTargetRosterV1` over the same basis then
 * returns an equal roster.
 */
function rosterKeepsV1(
  roster: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  supplied: readonly NativeOptimisticSourceTargetsV1[],
): boolean {
  const named = new Set<string>();
  for (const row of supplied) {
    const held = roster.get(row.path);
    if (held === undefined || named.has(row.path)) return false;
    named.add(row.path);
    if (optimisticTargetsDigest(row.targets) !== optimisticTargetsDigest(held)) return false;
  }
  return true;
}

/** What one check reports beside its attempt: the roster it checked under, when its queries are out. */
interface CheckObserverV1 {
  roster?: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>;
  readonly onSent?: () => void;
}

function ownedOptimisticTargets(
  targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  path: string,
  observed: MutableProjectionWork,
): readonly OptimisticCheckTargetV1[] {
  const owned = targets.get(path) ?? EMPTY_OPTIMISTIC_TARGETS;
  observed.optimisticTargetsProjected += owned.length;
  return owned;
}

function projectOwnerDocument(
  owner: CurrentOwnerIndexedFactsV1,
  targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  observed: MutableProjectionWork,
): ProjectedDocument | undefined {
  observed.sourcePathsRead += 1;
  if (owner.source === null || owner.file === null) return undefined;
  const projected = componentResultVerdictInput(
    Object.freeze({ files: Object.freeze([owner.file]) }),
  );
  const source = projected.files[owner.path];
  if (source === undefined || source !== owner.source.source) {
    throw new TypeError("installed checker source projection differs from retained current source");
  }
  observed.sourceBytesRead += Buffer.byteLength(source);
  observed.componentFilesProjected += 1;
  observed.componentTargetsProjected += projected.componentTargets.length;
  const sourceSha256 = sha256(source, observed);
  return Object.freeze({
    sourceSha256,
    document: Object.freeze({
      path: owner.path,
      source,
      sourceSha256,
      componentTargets: projected.componentTargets,
      optimisticTargets: ownedOptimisticTargets(targets, owner.path, observed),
    }),
  });
}

function openingDocuments(
  facts: ColdFactSnapshot,
  targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  observed: MutableProjectionWork,
): readonly InstalledCheckerSourceDocumentV1[] {
  const projected = componentResultVerdictInput(facts.derived);
  const moduleSources = new Map<string, string>();
  for (const file of facts.source.source.files) {
    observed.sourceRosterRowsRead += 1;
    if (file.kind === "module") moduleSources.set(file.path, UTF8_FATAL.decode(file.bytes));
  }
  const paths = Object.keys(projected.files).sort(canonicalBytewiseCompare);
  if (paths.length !== moduleSources.size) {
    throw new TypeError("installed checker opening projection is not the complete module roster");
  }
  return Object.freeze(
    paths.map((path) => {
      observed.sourcePathsRead += 1;
      const source = projected.files[path]!;
      if (moduleSources.get(path) !== source) {
        throw new TypeError(
          "installed checker opening source differs from canonical project source",
        );
      }
      const componentTargets = Object.freeze(
        projected.componentTargets.filter((row) => row.path === path),
      );
      observed.sourceBytesRead += Buffer.byteLength(source);
      observed.componentFilesProjected += 1;
      observed.componentTargetsProjected += componentTargets.length;
      const owner = currentOwner(facts, path, observed);
      if (owner === undefined || owner.source === null || owner.file === null) {
        throw new TypeError("installed checker opening source has no retained current owner");
      }
      return Object.freeze({
        path,
        source,
        sourceSha256: sha256(source, observed),
        componentTargets,
        optimisticTargets: ownedOptimisticTargets(targets, path, observed),
      });
    }),
  );
}

function currentOwner(
  facts: ColdFactSnapshot,
  path: string,
  observed: MutableProjectionWork,
): CurrentOwnerIndexedFactsV1 | undefined {
  return retainedCurrentOwnerFactsV1(facts, path, () => {
    observed.sourceIndexReads += 1;
  });
}

/** A checker fault: KST_TYPE_CHECKER_FAILED, a system hold. */
export function systemDiagnostic(error: unknown): VerdictDiagnostic {
  return Object.freeze({
    code: "KST_TYPE_CHECKER_FAILED",
    fault: "system",
    message: error instanceof Error ? error.message : String(error),
    tsCode: 0,
    repair: Object.freeze({
      id: "fix-verdict-lane-config",
      params: Object.freeze({ tsCode: 0 }),
    }),
  });
}

function requireExpectedContext(
  facts: ColdFactSnapshot,
  selected: ProjectInstalledCheckerBackendFactoryV1,
  observed: MutableProjectionWork,
): void {
  observed.authorityComponentHashesStarted += 1;
  const observeHash = (bytes: number) => {
    observed.authorityComponentHashesCompleted += 1;
    observed.authorityComponentBytesHashed += bytes;
  };
  const expectedContentId =
    selected.parserCompilerComponent === undefined
      ? projectInstalledCheckerAuthorityComponentV1(selected.authorityId, observeHash).contentId
      : derivationAuthorityComponentV1(
          {
            revision: 1,
            name: selected.parserCompilerComponent.name,
            version: selected.parserCompilerComponent.version,
            bytes: selected.parserCompilerComponent.bytes,
          },
          observeHash,
        ).contentId;
  if (
    selected.parserCompilerComponent !== undefined &&
    expectedContentId !== selected.parserCompilerComponent.contentId
  ) {
    throw new TypeError("installed checker parser/compiler component identity is invalid");
  }
  observed.proofRowsCompared += facts.claimAuthorities.parserCompiler.length;
  if (
    facts.claimAuthorities.parserCompiler.filter((contentId) => contentId === expectedContentId)
      .length !== 1
  ) {
    throw new TypeError(
      "installed checker authority is absent from the exact parser/compiler context",
    );
  }
}

/**
 * The specifiers whose declarations can see the collection typings. The typings are a global
 * script: the `KarstCollectionRegistry`, `KarstCollectionTitles` and `KarstCollectionCapabilities`
 * interfaces, the ambient `karst/db/schema` module, and a `karst` augmentation no collection
 * changes. Of the release's declarations only `karst/db`'s names those interfaces.
 */
const COLLECTION_TYPINGS_SPECIFIERS: ReadonlySet<string> = new Set(["karst/db", "karst/db/schema"]);
const COLLECTION_TYPINGS_GLOBAL_PREFIX = "KarstCollection";
// `declare` refuses KST_UNSUPPORTED_SOURCE_FORM, so authored source can name the global interfaces but not merge
// into them. A `\u` escape can spell such a name, so a module holding one counts as naming them.
const IDENTIFIER_ESCAPE = "\\u";

/**
 * Whether a `karst/db` or `karst/db/schema` importer can read an affected collection's typings:
 * its normalized module names one (`collectionTypingsUsesV1`) or reaches `karst/db` in a form that
 * rule does not read. A module with no normalized file counts as reading every collection.
 */
function readsAffectedCollection(
  facts: ColdFactSnapshot,
  path: string,
  affected: ReadonlySet<string>,
  observed: MutableProjectionWork,
): boolean {
  const nf = currentOwner(facts, path, observed)?.normalizedFile?.nf;
  if (nf === undefined) return true;
  const uses = collectionTypingsUsesV1(nf);
  if (uses === "all") return true;
  for (const name of uses) if (affected.has(name)) return true;
  return false;
}

/**
 * Every current module whose diagnostics can change when only the collection typings change, given
 * the collections the change affects (`affectedCollectionsV1`): a module that imports `karst/db`
 * or `karst/db/schema` (any form, `import()` types included) and reads an affected collection, or
 * every such module for `all`; a module that names a global collection interface; and every
 * transitive importer of one, which a typings-derived type reaches through an exported signature.
 * Sorted. Undefined when the snapshot retains no dependency index; the caller then checks
 * completely.
 */
function collectionTypingsDependentsV1(
  facts: ColdFactSnapshot,
  affected: ReadonlySet<string> | "all",
  observed: MutableProjectionWork,
): readonly string[] | undefined {
  const dependents = new Set<string>();
  const importers = new Set<string>();
  for (const row of facts.resolutions) {
    if (COLLECTION_TYPINGS_SPECIFIERS.has(row.specifier)) importers.add(row.sourcePath);
  }
  for (const path of importers) {
    if (affected === "all" || readsAffectedCollection(facts, path, affected, observed))
      dependents.add(path);
  }
  for (const file of facts.source.source.files) {
    if (file.kind !== "module") continue;
    const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
    if (bytes.includes(COLLECTION_TYPINGS_GLOBAL_PREFIX) || bytes.includes(IDENTIFIER_ESCAPE))
      dependents.add(file.path);
  }
  const queue = [...dependents];
  for (let index = 0; index < queue.length; index += 1) {
    const importers = retainedModuleDependencyPathsV1(facts, queue[index]!, "importers");
    if (importers === undefined) return undefined;
    for (const importer of importers) {
      if (dependents.has(importer)) continue;
      dependents.add(importer);
      queue.push(importer);
    }
  }
  return Object.freeze([...dependents].sort(canonicalBytewiseCompare));
}

/** The module holds a `declare global` block. */
function augmentsGlobal(module: NormNode | undefined): boolean {
  return module !== undefined && moduleStatements(module).some(GlobalAugmentation.is);
}

function successorProjection(
  before: ColdFactSnapshot,
  facts: ColdFactSnapshot,
  /** The change from `before`: the facts' impact, or a chained derivation's (`InstalledCheckerChainV1`). */
  delta: Readonly<{ changedPaths: readonly string[]; affectedPaths: readonly string[] }>,
  targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  acceptedDigests: ReadonlyMap<string, string>,
  observed: MutableProjectionWork,
  /** The modules that can see changed collection typings; undefined checks completely. */
  typingsDependents: readonly string[] | undefined,
  /** Paths the pending basis already touched: the proof observes them too. */
  touched: ReadonlySet<string>,
  templateFill?: ProjectOperationsDerivationV1,
): Readonly<{
  changes: readonly InstalledCheckerSourceChangeV1[];
  queriedPaths: readonly string[];
  expected: ReadonlyMap<string, ProjectedDocument | undefined>;
  invalidationKind: "complete" | "affected";
}> {
  const changes: InstalledCheckerSourceChangeV1[] = [];
  const expected = new Map<string, ProjectedDocument | undefined>();
  const covered = new Set<string>();
  let completeInvalidation = typingsDependents === undefined;
  for (const path of delta.changedPaths) {
    observed.invalidationPathsRead += 1;
    const prior = currentOwner(before, path, observed);
    const current = currentOwner(facts, path, observed);
    // A changed lib reference or `declare global` block reaches modules that do not import this
    // one, which an affected check would not visit.
    if (
      (prior?.libReferenceDirectives.length ?? 0) !==
        (current?.libReferenceDirectives.length ?? 0) ||
      prior?.libReferenceDirectives.some(
        (value, index) => value !== current?.libReferenceDirectives[index],
      ) === true ||
      augmentsGlobal(prior?.normalizedFile?.nf) ||
      augmentsGlobal(current?.normalizedFile?.nf)
    )
      completeInvalidation = true;
    const priorModule = prior?.source !== null && prior?.source !== undefined;
    const currentDocument =
      current === undefined ? undefined : projectOwnerDocument(current, targets, observed);
    if (!priorModule && currentDocument === undefined) continue;
    expected.set(path, currentDocument);
    if (currentDocument === undefined) {
      changes.push(Object.freeze({ kind: "deleted", path }));
    } else {
      changes.push(
        Object.freeze({
          kind: priorModule ? "changed" : "created",
          ...currentDocument.document,
        }),
      );
    }
  }
  if (completeInvalidation) {
    changes.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
    const documents = openingDocuments(facts, targets, observed);
    for (const document of documents) {
      if (!expected.has(document.path)) {
        expected.set(
          document.path,
          Object.freeze({ document, sourceSha256: document.sourceSha256 }),
        );
      }
    }
    expectTouched(facts, targets, touched, expected, observed);
    return Object.freeze({
      changes: Object.freeze(changes),
      queriedPaths: Object.freeze(documents.map((row) => row.path)),
      expected,
      invalidationKind: "complete" as const,
    });
  }
  // Complete invalidation (changed lib references) keeps its complete diagnostic
  // proof. Only the affected-path request can consume a template proof for a newly
  // added standalone module, and never for one that can see changed collection typings.
  const seesTypings = new Set(typingsDependents);
  for (const change of changes)
    if (
      change.kind === "created" &&
      !seesTypings.has(change.path) &&
      (targets.get(change.path)?.length ?? 0) === 0 &&
      projectTemplateCanSkipModuleCheckV1(change.path, change.source, templateFill)
    )
      covered.add(change.path);
  // The backend rewrites the changed typings file; the modules that see it are
  // queried beside the edit's own affected set and need no source resend.
  const invalidated = new Set([...delta.affectedPaths, ...seesTypings]);
  const queriedPaths = [...invalidated].flatMap((path) => {
    observed.invalidationPathsRead += 1;
    const owner = currentOwner(facts, path, observed);
    if (owner === undefined || owner.source === null || owner.file === null) return [];
    if (!expected.has(path)) {
      const currentDocument = projectOwnerDocument(owner, targets, observed);
      expected.set(path, currentDocument);
    }
    return covered.has(path) ? [] : [path];
  });
  // A mapping's checked type obligations depend on values another file owns:
  // a view key, a query result, an action contract. Editing that file changes
  // the mapping owner's target text while its own source bytes stay identical.
  // The compiler re-renders a document only when it arrives as `changed`, so
  // an unresent owner would keep being checked against a stale target while
  // emission uses the current one. The census is a whole-project pass, so the
  // moved owners are exactly the paths whose target digest differs from the
  // accepted one; no reverse dependency edges are required to find them. An
  // owner already queried (an affected path or a typings dependent) is resent too.
  const sent = new Set(changes.map((change) => change.path));
  const queried = new Set(queriedPaths);
  for (const [path, owned] of targets) {
    if (sent.has(path)) continue;
    const digest = optimisticTargetsDigest(owned);
    if (acceptedDigests.get(path) === digest) continue;
    observed.invalidationPathsRead += 1;
    const owner = currentOwner(facts, path, observed);
    if (owner === undefined || owner.source === null || owner.file === null) continue;
    if (!acceptedDigests.has(path)) {
      throw new TypeError(
        `installed checker optimistic targets name a module the compiler does not hold: ${path}`,
      );
    }
    const currentDocument = expected.get(path) ?? projectOwnerDocument(owner, targets, observed);
    if (currentDocument === undefined) continue;
    expected.set(path, currentDocument);
    if (!queried.has(path)) queriedPaths.push(path);
    changes.push(Object.freeze({ kind: "changed" as const, ...currentDocument.document }));
  }
  expectTouched(facts, targets, touched, expected, observed);
  queriedPaths.sort(canonicalBytewiseCompare);
  changes.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
  return Object.freeze({
    changes: Object.freeze(changes),
    queriedPaths: Object.freeze(queriedPaths),
    expected,
    invalidationKind: "affected" as const,
  });
}

/** A path the pending basis touched and this change does not: its current document, or none. */
function expectTouched(
  facts: ColdFactSnapshot,
  targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
  touched: ReadonlySet<string>,
  expected: Map<string, ProjectedDocument | undefined>,
  observed: MutableProjectionWork,
): void {
  for (const path of touched) {
    if (expected.has(path)) continue;
    const owner = currentOwner(facts, path, observed);
    expected.set(
      path,
      owner === undefined ? undefined : projectOwnerDocument(owner, targets, observed),
    );
  }
}

function validateProof(
  candidate: InstalledCheckerVerdictProofV1,
  facts: ColdFactSnapshot,
  expected: ReadonlyMap<string, ProjectedDocument | undefined>,
  queriedPaths: readonly string[],
  kind: "complete" | "affected",
  basisManifestId: string | undefined,
  expectedAuthorityId: `b3:${string}`,
  backendAuthorityId: `b3:${string}`,
  collectionDeclarationSha256: `sha256:${string}`,
  observed: MutableProjectionWork,
): void {
  const authority = installedCheckerVerdictProofAuthorityV1(candidate);
  if (authority === undefined) throw new TypeError("installed checker proof is not authentic");
  observed.proofRowsCompared += 7;
  if (
    candidate.authorityId !== expectedAuthorityId ||
    backendAuthorityId !== expectedAuthorityId ||
    authority.sourceManifestId !== facts.source.manifest.manifestId ||
    authority.basisSourceManifestId !== basisManifestId ||
    authority.invalidationKind !== kind ||
    authority.queriedPaths.length !== queriedPaths.length ||
    authority.queriedPaths.some((path, index) => path !== queriedPaths[index]) ||
    authority.collectionDeclarationSha256 !== collectionDeclarationSha256 ||
    candidate.collectionDeclarationSha256 !== collectionDeclarationSha256
  )
    throw new TypeError("installed checker proof does not match the project fact frontier");
  if (authority.sourceObservations.length !== expected.size) {
    throw new TypeError("installed checker proof source observation roster is incomplete");
  }
  for (const observation of authority.sourceObservations) {
    observed.proofRowsCompared += 1;
    if (!expected.has(observation.path)) {
      throw new TypeError("installed checker proof observes an unrequested source path");
    }
    const document = expected.get(observation.path);
    if (document === undefined) {
      if (observation.kind !== "absent") {
        throw new TypeError("installed checker proof substitutes a deleted source path");
      }
    } else if (
      observation.kind !== "present" ||
      observation.sourceSha256 !== document.sourceSha256
    ) {
      throw new TypeError("installed checker proof source identity differs from current facts");
    }
  }
  const present = [...expected.entries()]
    .flatMap(([path, document]) => (document === undefined ? [] : [[path, document] as const]))
    .sort((left, right) => canonicalBytewiseCompare(left[0], right[0]));
  if (authority.targetObservations.length !== present.length) {
    throw new TypeError("installed checker proof component target roster is incomplete");
  }
  for (const [index, [path, document]] of present.entries()) {
    const observation = authority.targetObservations[index];
    observed.proofRowsCompared += 1;
    if (
      observation === undefined ||
      observation.path !== path ||
      !sameTargets(observation.componentTargets, document.document.componentTargets)
    )
      throw new TypeError("installed checker proof component targets differ from current facts");
    if (
      optimisticTargetsDigest(observation.optimisticTargets) !==
      optimisticTargetsDigest(document.document.optimisticTargets ?? EMPTY_OPTIMISTIC_TARGETS)
    )
      throw new TypeError("installed checker proof optimistic targets differ from current facts");
  }
}

/** Retained service owner for one installed checker compiler lifecycle. */
export function createProjectInstalledCheckerVerdictProviderV1(
  input: ProjectInstalledCheckerBackendFactoryV1 | ProjectInstalledCheckerBackendSelectorV1,
): ProjectInstalledCheckerVerdictProviderV1 {
  const selector = "select" in input ? input : undefined;
  let factory: ProjectInstalledCheckerBackendFactoryV1 | undefined =
    selector === undefined ? (input as ProjectInstalledCheckerBackendFactoryV1) : undefined;
  let backend: InstalledCheckerVerdictBackendV1 | undefined;
  let accepted: InstalledCheckerVerdictProofV1 | undefined;
  /**
   * The exact optimistic check targets, and their digests, the live compiler
   * holds for the accepted proof. Retained beside `accepted` so an addressed
   * successor can complete its roster and so a target that moved without its
   * own source changing is detected and resent.
   */
  let acceptedTargets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]> = new Map();
  let acceptedTargetDigests: ReadonlyMap<string, string> = new Map();
  /**
   * The per-collection typings entries of the accepted proof's candidate, set and cleared with
   * `accepted`, so a successor whose typings changed re-checks only the modules that read an
   * affected collection. Undefined beside a set `accepted` re-checks every module that sees them.
   */
  let acceptedTypings: CollectionTypingsShapeV1 | undefined;
  const forgetAccepted = (): void => {
    accepted = undefined;
    acceptedTargets = new Map();
    acceptedTargetDigests = new Map();
    acceptedTypings = undefined;
  };
  let freshOpeningRequired = false;
  let publicationSequence = 0;
  const checkedDeclarations = new WeakMap<
    InstalledCheckerVerdictProofV1,
    Readonly<{
      declaration: CandidateCollectionTypingsV1;
      sequence: number;
      factory: ProjectInstalledCheckerBackendFactoryV1;
      targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>;
      /** The paths the backend's pending chain has touched, through this candidate. */
      touched: ReadonlySet<string>;
    }>
  >();
  const reportedAuthorities = new Set<string>();
  const ownFactory = (candidate: ProjectInstalledCheckerBackendFactoryV1) => {
    const acquisitionWork = Object.freeze({ ...candidate.acquisitionWork });
    if (
      !/^b3:[0-9a-f]{32}$/u.test(candidate.authorityId) ||
      Object.values(acquisitionWork).some((count) => !Number.isSafeInteger(count) || count < 0)
    ) {
      throw new TypeError("installed checker factory authority or acquisition work is invalid");
    }
    return candidate;
  };
  if (factory !== undefined) factory = ownFactory(factory);
  const takeAcquisition = (
    selected: ProjectInstalledCheckerBackendFactoryV1,
  ): readonly ProjectInstalledCheckerAuthorityAcquisitionWorkV1[] => {
    if (reportedAuthorities.has(selected.authorityId)) return Object.freeze([]);
    reportedAuthorities.add(selected.authorityId);
    return Object.freeze([Object.freeze({ ...selected.acquisitionWork })]);
  };

  const candidateCollectionDeclaration = async (
    facts: ColdFactSnapshot,
    signal: AbortSignal,
    sequence: number,
  ): Promise<CandidateCollectionTypingsV1> => {
    // Provenance-bearing normalized files belong to this exact derived source
    // snapshot. This is the same pure generator used by the stopped CLI.
    const files = facts.derived.files.map(normalizedSourceFileForDerivedV1);
    const { declarations, entries, remainderSha256 } = generateProjectCollectionTypings(
      { files },
      factory!.servingProjection,
    );
    const bytes = new TextEncoder().encode(declarations);
    if (signal.aborted || sequence !== publicationSequence) {
      throw new TypeError("candidate collection typings generation is obsolete");
    }
    return Object.freeze({
      source: declarations,
      sourceSha256: `sha256:${sha256Hex(bytes)}`,
      entries,
      remainderSha256,
    });
  };

  const generationFailure = async (
    error: unknown,
  ): Promise<
    Readonly<{
      kind: "held" | "refused";
      diagnostics: readonly ProjectInstalledCheckerDiagnosticV1[];
    }>
  > => {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "KST_COLLECTION_DECLARATIONS_INVALID" ||
        error.code === "KST_COLLECTION_ACCESS_INVALID") &&
      "repair" in error
    ) {
      // Both carry their own registered repair (`CollectionRosterError`, `CollectionAccessError`).
      const diagnostic = {
        code: error.code,
        fault: "user",
        message: error.message,
        repair: error.repair,
      } as ProjectInstalledCheckerDiagnosticV1;
      return Object.freeze({
        kind: "refused",
        diagnostics: Object.freeze([Object.freeze(diagnostic)]),
      });
    }
    return Object.freeze({ kind: "held", diagnostics: Object.freeze([systemDiagnostic(error)]) });
  };

  const ensureOpeningBackend = async (): Promise<
    Readonly<{
      backend?: InstalledCheckerVerdictBackendV1;
      startup: readonly InstalledCheckerStartupWorkV1[];
      diagnostics?: readonly VerdictDiagnostic[];
    }>
  > => {
    if (backend !== undefined && !backend.closed) {
      return Object.freeze({ backend, startup: Object.freeze([]) });
    }
    if (factory === undefined) throw new TypeError("installed checker authority is not selected");
    const created = await factory.create();
    workCount("installed-checker.backend-starts");
    if (created.kind === "held") {
      return Object.freeze({
        startup: Object.freeze([created.work]),
        diagnostics: created.diagnostics,
      });
    }
    backend = created.backend;
    forgetAccepted();
    return Object.freeze({ backend, startup: Object.freeze([created.work]) });
  };

  const terminalChecked = async (
    result: Awaited<ReturnType<InstalledCheckerVerdictBackendV1["open"]>>,
    facts: ColdFactSnapshot,
    expected: ReadonlyMap<string, ProjectedDocument | undefined>,
    queriedPaths: readonly string[],
    invalidationKind: "complete" | "affected",
    basisManifestId: string | undefined,
    collectionDeclarationSha256: `sha256:${string}`,
    collectionDeclaration: CandidateCollectionTypingsV1,
    targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>,
    touched: ReadonlySet<string>,
    sequence: number,
    observed: MutableProjectionWork,
    startups: readonly InstalledCheckerStartupWorkV1[],
    acquisitions: readonly ProjectInstalledCheckerAuthorityAcquisitionWorkV1[],
    signal: AbortSignal,
  ): Promise<ProjectInstalledCheckerCheckAttemptV1> => {
    workCount("installed-checker.queried-paths", queriedPaths.length);
    if (result.kind === "held") {
      if (freshOpeningRequired && backend !== undefined && !backend.closed) {
        await backend.close();
      }
      if (backend?.closed === true) backend = undefined;
      return Object.freeze({
        kind: "held",
        diagnostics: result.diagnostics,
        work: work(observed, startups, [result.work], [], acquisitions),
      });
    }
    try {
      validateProof(
        result.candidate,
        facts,
        expected,
        queriedPaths,
        invalidationKind,
        basisManifestId,
        factory!.authorityId,
        backend!.authorityId,
        collectionDeclarationSha256,
        observed,
      );
    } catch (error) {
      const settlement = await backend!.settle(result.candidate, "abandoned", signal);
      if (backend?.closed === true) backend = undefined;
      return Object.freeze({
        kind: "held",
        diagnostics:
          settlement.kind === "held"
            ? settlement.diagnostics
            : Object.freeze([systemDiagnostic(error)]),
        work: work(observed, startups, [result.work], [settlement.work], acquisitions),
      });
    }
    if (!result.verdict.ok) {
      const settlement = await backend!.settle(result.candidate, "abandoned", signal);
      if (backend?.closed === true) backend = undefined;
      return Object.freeze({
        kind: settlement.kind === "settled" ? "refused" : "held",
        diagnostics:
          settlement.kind === "settled" ? result.verdict.diagnostics : settlement.diagnostics,
        work: work(observed, startups, [result.work], [settlement.work], acquisitions),
      });
    }
    checkedDeclarations.set(
      result.candidate,
      Object.freeze({
        declaration: collectionDeclaration,
        sequence,
        factory: factory!,
        targets,
        touched,
      }),
    );
    return Object.freeze({
      kind: "checked",
      candidate: result.candidate,
      work: work(observed, startups, [result.work], [], acquisitions),
    });
  };

  /** One complete install of `facts`: checked by `open`, or `adopt`ed without diagnostics. */
  /** A complete check's input: every document of `facts`, its targets and collection typings. */
  const completeInput = async (
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
    sequence: number,
    observed: MutableProjectionWork,
    observer?: CheckObserverV1,
  ) => {
    requireExpectedContext(facts, factory!, observed);
    const targets = optimisticTargetRosterV1(facts, optimisticTargets, acceptedTargets, observed);
    if (observer !== undefined) observer.roster = targets;
    const collectionDeclaration = await candidateCollectionDeclaration(facts, signal, sequence);
    return {
      targets,
      collectionDeclaration,
      documents: openingDocuments(facts, targets, observed),
    };
  };

  const completeOpening = async (
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
    mode: "open" | "adopt",
    observer?: CheckObserverV1,
  ): Promise<ProjectInstalledCheckerCheckAttemptV1> => {
    const sequence = ++publicationSequence;
    const observed = mutableProjectionWork();
    const acquisitions = factory === undefined ? Object.freeze([]) : takeAcquisition(factory);
    let input: Awaited<ReturnType<typeof completeInput>>;
    try {
      input = await completeInput(facts, optimisticTargets, signal, sequence, observed, observer);
    } catch (error) {
      const failure = await generationFailure(error);
      return Object.freeze({
        kind: failure.kind,
        diagnostics: failure.diagnostics,
        work: work(observed, [], [], [], acquisitions),
      });
    }
    const { documents, targets, collectionDeclaration } = input;
    const expected = new Map(
      documents.map(
        (document) =>
          [
            document.path,
            Object.freeze({
              document,
              sourceSha256: document.sourceSha256,
            }),
          ] as const,
      ),
    );
    const started = await ensureOpeningBackend();
    if (started.backend === undefined) {
      return Object.freeze({
        kind: "held",
        diagnostics: started.diagnostics!,
        work: work(observed, started.startup, [], [], acquisitions),
      });
    }
    const result = await started.backend[mode](
      {
        sourceManifestId: facts.source.manifest.manifestId,
        documents,
        collectionDeclaration,
        ...(observer?.onSent === undefined ? {} : { onSent: observer.onSent }),
      },
      signal,
    );
    return terminalChecked(
      result,
      facts,
      expected,
      documents.map((row) => row.path),
      "complete",
      undefined,
      collectionDeclaration.sourceSha256,
      collectionDeclaration,
      targets,
      new Set(expected.keys()),
      sequence,
      observed,
      started.startup,
      acquisitions,
      signal,
    );
  };

  const successorCheck = async (
    before: ColdFactSnapshot,
    facts: ColdFactSnapshot,
    optimisticTargets: readonly NativeOptimisticSourceTargetsV1[],
    signal: AbortSignal,
    templateFill?: ProjectOperationsDerivationV1,
    chain?: InstalledCheckerChainV1,
    observer?: CheckObserverV1,
  ): Promise<ProjectInstalledCheckerCheckAttemptV1> => {
    if (freshOpeningRequired)
      return completeOpening(facts, optimisticTargets, signal, "open", observer);
    const sequence = ++publicationSequence;
    const observed = mutableProjectionWork();
    const acquisitions = factory === undefined ? Object.freeze([]) : takeAcquisition(factory);
    if (backend === undefined || backend.closed || accepted === undefined) {
      return Object.freeze({
        kind: "cold-required",
        work: work(observed, [], [], [], acquisitions),
      });
    }
    // A chained successor checks on the pending candidate's installed documents and targets.
    const tip = chain === undefined ? undefined : checkedDeclarations.get(chain.basis);
    if (chain !== undefined) checkedDeclarations.delete(chain.basis);
    const basis = chain?.basis ?? accepted;
    const basisTargets = tip?.targets ?? acceptedTargets;
    let projected: ReturnType<typeof successorProjection>;
    let targets: ReadonlyMap<string, readonly OptimisticCheckTargetV1[]>;
    let collectionDeclaration: Awaited<ReturnType<typeof candidateCollectionDeclaration>>;
    try {
      // `chainable` admitted the basis; one no longer pending fails the step, which settles it.
      if (chain !== undefined && tip?.factory !== factory)
        throw new TypeError("installed checker chain basis is not pending");
      requireExpectedContext(facts, factory!, observed);
      targets = optimisticTargetRosterV1(facts, optimisticTargets, basisTargets, observed);
      if (observer !== undefined) observer.roster = targets;
      collectionDeclaration = await candidateCollectionDeclaration(facts, signal, sequence);
      const basisTypings =
        tip === undefined
          ? acceptedTypings
          : Object.freeze({
              entries: tip.declaration.entries,
              remainderSha256: tip.declaration.remainderSha256,
            });
      projected = successorProjection(
        before,
        facts,
        chain ?? facts.impact,
        targets,
        tip === undefined
          ? acceptedTargetDigests
          : new Map(
              [...tip.targets].map(([path, owned]) => [path, optimisticTargetsDigest(owned)]),
            ),
        observed,
        basis.collectionDeclarationSha256 === collectionDeclaration.sourceSha256
          ? Object.freeze([])
          : collectionTypingsDependentsV1(
              facts,
              basisTypings === undefined
                ? "all"
                : affectedCollectionsV1(basisTypings, collectionDeclaration),
              observed,
            ),
        tip?.touched ?? EMPTY_PATHS,
        templateFill,
      );
    } catch (error) {
      const failure = await generationFailure(error);
      // The chain was handed over: nothing else settles it.
      const settled =
        chain === undefined ? undefined : await backend.settle(chain.basis, "abandoned");
      // A held settlement closed the backend.
      if (settled?.kind === "held") backend = undefined;
      return Object.freeze({
        kind: settled?.kind === "held" ? "held" : failure.kind,
        diagnostics: settled?.kind === "held" ? settled.diagnostics : failure.diagnostics,
        work: work(observed, [], [], settled === undefined ? [] : [settled.work], acquisitions),
      });
    }
    const result = await backend.prepare(
      {
        basis,
        sourceManifestId: facts.source.manifest.manifestId,
        changes: projected.changes,
        collectionDeclaration,
        coveredNewModule: (path, source) =>
          projectTemplateSkipsModuleCheckV1(path, source, templateFill),
        invalidation:
          projected.invalidationKind === "complete"
            ? { kind: "complete" }
            : { kind: "affected", paths: projected.queriedPaths },
        ...(observer?.onSent === undefined ? {} : { onSent: observer.onSent }),
      },
      signal,
    );
    return terminalChecked(
      result,
      facts,
      projected.expected,
      projected.queriedPaths,
      projected.invalidationKind,
      before.source.manifest.manifestId,
      collectionDeclaration.sourceSha256,
      collectionDeclaration,
      targets,
      new Set([...(tip?.touched ?? EMPTY_PATHS), ...projected.changes.map((row) => row.path)]),
      sequence,
      observed,
      [],
      acquisitions,
      signal,
    );
  };

  const provider: ProjectInstalledCheckerVerdictProviderV1 = {
    async select(sortedRequestedSpecifiers, context) {
      const roster = exactProjectInstalledCheckerRosterV1(sortedRequestedSpecifiers);
      let evidence: ProjectInstalledCheckerSelectionEvidenceV1 | null = null;
      let selected = factory;
      if (selector !== undefined) {
        const selection = await selector.select(roster, context);
        evidence = ownSelectionEvidence(selection.evidence, roster);
        selected = selection.factory;
      }
      if (selected === undefined)
        throw new TypeError("installed checker authority is not selected");
      const next = ownFactory(selected);
      const priorAuthorityId = factory?.authorityId;
      const authorityChanged =
        priorAuthorityId !== undefined && priorAuthorityId !== next.authorityId;
      if (authorityChanged) {
        publicationSequence += 1;
        const current = backend;
        backend = undefined;
        forgetAccepted();
        if (current !== undefined) await current.close();
        freshOpeningRequired = true;
      }
      factory = next;
      const selectedContext =
        next.parserCompilerComponent === undefined || next.importResolutionComponent === undefined
          ? context
          : replaceProjectInstalledCheckerContextV1(context, next);
      return Object.freeze({
        context: selectedContext,
        authorityChanged,
        work: work(mutableProjectionWork(), [], [], [], takeAcquisition(next)),
        sortedRequestedSpecifiers: roster,
        evidence,
      });
    },
    opening(facts, optimisticTargets, signal) {
      return completeOpening(facts, optimisticTargets, signal, "open");
    },
    async adopting(facts, optimisticTargets, signal) {
      // A changed checker authority has no recorded verdict to adopt.
      const adopted = await completeOpening(
        facts,
        optimisticTargets,
        signal,
        freshOpeningRequired ? "open" : "adopt",
      );
      if (adopted.kind !== "refused") return adopted;
      return Object.freeze({
        kind: "held",
        diagnostics: Object.freeze(
          adopted.diagnostics.map((diagnostic) =>
            systemDiagnostic(
              new Error(`accepted revision no longer adopts: ${diagnostic.message}`),
            ),
          ),
        ),
        work: adopted.work,
      });
    },
    successor(before, facts, optimisticTargets, signal, templateFill, chain) {
      return successorCheck(before, facts, optimisticTargets, signal, templateFill, chain);
    },
    earlyTargetsHold(facts, chain) {
      const basisTargets =
        chain === undefined ? acceptedTargets : checkedDeclarations.get(chain.basis)?.targets;
      return !(chain ?? facts.impact).changedPaths.some(
        (path) => (basisTargets?.get(path)?.length ?? 0) > 0,
      );
    },
    earlySuccessor(before, facts, signal, templateFill, chain) {
      let sent!: () => void;
      const sentPromise = new Promise<void>((resolve) => (sent = resolve));
      const observer: CheckObserverV1 = { onSent: () => sent() };
      const attempt = successorCheck(
        before,
        facts,
        EMPTY_SUPPLIED_TARGETS,
        signal,
        templateFill,
        chain,
        observer,
      ).finally(() => sent());
      return Object.freeze({
        sent: sentPromise,
        checked: attempt.then((value) => {
          const roster = observer.roster;
          return Object.freeze({
            attempt: value,
            adopts: (optimisticTargets: readonly NativeOptimisticSourceTargetsV1[]) =>
              roster === undefined || rosterKeepsV1(roster, optimisticTargets),
          });
        }),
      });
    },
    async settle(
      candidate: InstalledCheckerVerdictProofV1,
      disposition: "accepted" | "abandoned",
      signal?: AbortSignal,
    ) {
      if (backend === undefined || backend.closed) {
        return Object.freeze({
          kind: "held",
          diagnostics: Object.freeze([
            systemDiagnostic(
              new TypeError("installed checker backend is unavailable for settlement"),
            ),
          ]),
          work: work(),
        });
      }
      const checked = checkedDeclarations.get(candidate);
      if (disposition === "accepted" && checked === undefined) {
        return Object.freeze({
          kind: "held",
          diagnostics: Object.freeze([
            systemDiagnostic(
              new TypeError("installed checker candidate has no checked collection declaration"),
            ),
          ]),
          work: work(),
        });
      }
      const settlingBackend = backend;
      const result = await settlingBackend.settle(candidate, disposition, signal);
      checkedDeclarations.delete(candidate);
      if (result.kind === "settled" && disposition === "accepted") {
        try {
          const publisher = checked!.factory.candidateTypingsPublisher;
          if (publisher !== undefined) {
            const bytes = new TextEncoder().encode(checked!.declaration.source);
            const published = await publisher.publish(
              {
                typings: { publicNamespaceFingerprint: hashCanonicalId("b3:", bytes), bytes },
                freshness: "fresh",
              },
              {
                signal: signal ?? new AbortController().signal,
                isCurrent: () =>
                  checked!.sequence === publicationSequence &&
                  backend === settlingBackend &&
                  !settlingBackend.closed &&
                  factory?.authorityId === candidate.authorityId,
              },
            );
            if (published.kind === "obsolete")
              throw new TypeError("accepted collection typings publication is obsolete");
          }
          accepted = candidate;
          // The compiler now holds exactly these targets; the next successor
          // compares its census against them to find moved mapping owners.
          acceptedTargets = checked!.targets;
          acceptedTargetDigests = new Map(
            [...checked!.targets].map(
              ([path, owned]) => [path, optimisticTargetsDigest(owned)] as const,
            ),
          );
          acceptedTypings = Object.freeze({
            entries: checked!.declaration.entries,
            remainderSha256: checked!.declaration.remainderSha256,
          });
          freshOpeningRequired = false;
        } catch (error) {
          publicationSequence += 1;
          backend = undefined;
          forgetAccepted();
          freshOpeningRequired = true;
          try {
            await settlingBackend.close();
          } catch {
            /* Preserve the publication failure. */
          }
          return Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([systemDiagnostic(error)]),
            work: work(mutableProjectionWork(), [], [], [result.work]),
          });
        }
      }
      if (backend.closed) {
        backend = undefined;
        forgetAccepted();
      }
      return Object.freeze({
        ...result,
        work: work(mutableProjectionWork(), [], [], [result.work]),
      });
    },
    retainsAccepted(candidate) {
      return backend !== undefined && !backend.closed && accepted === candidate;
    },
    chainable(candidate) {
      return (
        backend !== undefined &&
        !backend.closed &&
        accepted !== undefined &&
        !freshOpeningRequired &&
        checkedDeclarations.get(candidate)?.factory === factory
      );
    },
    async checkIsolated(facts, optimisticTargets, signal) {
      if (factory?.createIsolated === undefined)
        throw new TypeError("installed checker factory has no isolated backend");
      let input: Awaited<ReturnType<typeof completeInput>>;
      try {
        input = await completeInput(
          facts,
          optimisticTargets,
          signal,
          publicationSequence,
          mutableProjectionWork(),
        );
      } catch (error) {
        return generationFailure(error);
      }
      const created = await factory.createIsolated();
      if (created.kind === "held")
        return Object.freeze({ kind: "held", diagnostics: created.diagnostics });
      try {
        const result = await created.backend.open(
          {
            sourceManifestId: facts.source.manifest.manifestId,
            documents: input.documents,
            collectionDeclaration: input.collectionDeclaration,
          },
          signal,
        );
        return Object.freeze({
          kind: result.kind === "held" ? "held" : result.verdict.ok ? "ok" : "refused",
          diagnostics: result.kind === "held" ? result.diagnostics : result.verdict.diagnostics,
        });
      } finally {
        await created.backend.close();
      }
    },
    async reset() {
      publicationSequence += 1;
      const current = backend;
      backend = undefined;
      forgetAccepted();
      freshOpeningRequired = false;
      if (current !== undefined) await current.close();
    },
  };
  return Object.freeze(provider);
}
