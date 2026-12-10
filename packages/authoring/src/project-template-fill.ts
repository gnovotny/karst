/** Covered fills execute inside project assessment; their NF stays in that derivation lifetime. */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  catalogRecordsOfModulesV1,
  type FilledTemplatePlacement,
  type NormFile,
  type NormProject,
  type ProjectSource,
  type TemplateFillValue,
} from "@karst/nf-transform";
import { workCount } from "@karst/crypto/work";
import {
  catalogRecordsOfFilesV1,
  isIssuedNfOutcomeV1,
  isKeptNfOutcomeV1,
  nfIssuedFilesEqualV1,
  nfModuleParityV1,
  nfOutcomeParityV1,
  type NfKeptNodeV1,
  type NfModuleChangeV1,
  type NfOperationsOutcomeV1,
} from "@karst/nf-transform/nf-operations";
import { checkKeptProjectNfV1, type LoweredProjectOptionsV1 } from "@karst/nf-transform/project";
import {
  importTargetOf,
  isCanonicalProjectModulePath,
  isImportStatement,
  moduleStatements,
  NO_CATALOG_RECORDS_V1,
  type JsonValue,
  type NormNode,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import type { SourceChangeV1 } from "./project-source-change.js";
import {
  normalizeBoundedProjectSourcesForDerive,
  normalizeOptionsForDerive,
} from "./project-derive.js";
import {
  boundedOutsideImportsResolverV1,
  exportedNames,
  importTargetsOf,
  moduleExportsValueV1,
  sameImportManifest,
} from "./semantic-invalidation-basis.js";
import { acceptedSourceAuthorImportableMembership } from "./accepted-source-membership.js";
import type { GateDiagnostic } from "./diagnostics.js";
import type { ProjectSnapshotV3 } from "./project-revision-values.js";
import type { CatalogSourceEvidenceClaimV1 } from "./catalog-source-evidence.js";

type ProjectTemplateRefV1 =
  | { readonly library: string }
  | { readonly project: { readonly path: string; readonly export: string } };
type Child<C = never> = {
  readonly key?: string;
  readonly template: ProjectTemplateRefV1;
  readonly fills: Readonly<Record<string, ProjectTemplateFillValueV1<C> | C>>;
};
/** One fill; `C` is `null` in an update's fills, where it clears a slot at any depth. */
export type ProjectTemplateFillValueV1<C = never> =
  | Exclude<TemplateFillValue, { readonly kind: "child-template" | "child-list" | "expression" }>
  | { readonly kind: "expression"; readonly source: string }
  | (Child<C> & { readonly kind: "child-template" })
  | { readonly kind: "child-list"; readonly items: readonly Child<C>[] };
type ProjectUpdateFillsV1 = Readonly<Record<string, ProjectTemplateFillValueV1<null> | null>>;
export interface ProjectTemplateFillSpecV1 {
  readonly template: ProjectTemplateRefV1;
  readonly fills: Readonly<Record<string, ProjectTemplateFillValueV1>>;
  readonly placement: FilledTemplatePlacement;
  readonly instanceKey?: string;
  readonly name?: string;
}
/** A blueprint create; the fill service expands it into its part fills. */
export interface ProjectBlueprintFillSpecV1 {
  readonly blueprint: string;
  readonly params: Readonly<Record<string, JsonValue>>;
  readonly placements?: Readonly<Record<string, FilledTemplatePlacement>>;
}
/**
 * A template-instance update, or an assembly update by the assembly's own id, with the request's
 * changes. The gate carries them and does not read them; the project
 * fill service's catalog-instance module refuses the changes its object does not take.
 * `placements` keep the tool's placement form, which the project fill service resolves.
 */
export type ProjectCatalogInstanceUpdateV1 = {
  readonly kind: "update" | "assembly-update";
  readonly id: string;
  readonly fills?: ProjectUpdateFillsV1;
  /** A member's fills may change a slot a shared assembly parameter feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT). */
  readonly override?: true;
  readonly repair?:
    | { readonly kind: "rebind"; readonly item: string }
    /** An instance's takes `discardEdits: true`; an assembly's takes nothing else. */
    | { readonly kind: "replace"; readonly discardEdits?: true }
    | { readonly kind: "upgrade"; readonly versions: "current" }
    /** An assembly's missing part. */
    | { readonly kind: "skip"; readonly part: string }
    | { readonly kind: "recreate"; readonly part: string };
  /** Shared parameters. */
  readonly params?: Readonly<Record<string, JsonValue>>;
  readonly placements?: Readonly<Record<string, object>>;
  readonly resolutions?: Readonly<Record<string, "keep" | "take">>;
  /**
   * Host callers: new fills for present parts of the assembly, by part key:
   * whole root slots, or values at override addresses inside the part.
   */
  readonly partFills?: Readonly<
    Record<
      string,
      | {
          readonly fills: ProjectUpdateFillsV1;
          readonly override?: true;
        }
      | { readonly at: Readonly<Record<string, ProjectTemplateFillValueV1>> }
    >
  >;
};
/**
 * A batch: its entries in order and in canonical form, references
 * unresolved, with the projection facts of its basis when an entry plans with them. The gate
 * carries it and does not read it; the project fill service owns it again, plans it inside the
 * gate and executes it as one NF batch.
 */
type ProjectBatchV1 = {
  readonly entries: readonly { readonly kind: string }[];
  readonly facts?: object;
};
/**
 * What a batch did with one entry, in the order submitted: whether it changed a module, an
 * assembly update's dropped overrides, an area or member entry's lowering (`area`), a removal's
 * report (`removal`) and what a create made (`collection`, `instance`, `assembly`), which the gate
 * carries and does not read.
 */
export type ProjectBatchEntryOutcomeV1 = {
  readonly changed: boolean;
  readonly dropped?: Readonly<Record<string, readonly string[]>>;
  readonly area?: object;
  readonly removal?: object;
  readonly collection?: string;
  readonly instance?: object;
  readonly assembly?: object;
  readonly unlinked?: readonly string[];
};
export type ProjectOperationsRequestV1 = { readonly snapshot: ProjectSnapshotV3 } & (
  | {
      readonly fills: readonly (ProjectTemplateFillSpecV1 | ProjectBlueprintFillSpecV1)[];
      readonly instanceUpdate?: never;
      readonly batch?: never;
    }
  | {
      readonly instanceUpdate: ProjectCatalogInstanceUpdateV1;
      readonly fills?: never;
      readonly batch?: never;
    }
  | {
      readonly batch: ProjectBatchV1;
      /** The call's operations chain, which the fill service continues and replaces; the gate carries it and does not read it. */
      readonly chain?: object;
      readonly fills?: never;
      readonly instanceUpdate?: never;
    }
);
type ProjectTemplateFillSummaryV1 =
  | {
      /** The created template instance's id. */
      readonly instance: string;
      readonly name: string;
      readonly covered: boolean;
      readonly declared: readonly {
        readonly slot: string;
        readonly name: string;
        readonly key: string;
      }[];
      /** A static route page: its menu link was `added`, was already `listed`, or is `absent` from every menu. */
      readonly link?: "added" | "listed" | "absent";
    }
  | {
      /** A blueprint create: the assembly it created and its parts, which the gate carries and does not read. */
      readonly covered: boolean;
      readonly assembly: {
        readonly id: string;
        readonly path: string;
        readonly blueprint: { readonly name: string; readonly version: string };
        readonly params: Readonly<Record<string, JsonValue>>;
      };
      readonly parts: readonly (
        | {
            readonly part: string;
            readonly instance: string;
            readonly name: string;
            readonly declared: readonly {
              readonly slot: string;
              readonly name: string;
              readonly key: string;
            }[];
            readonly link?: "added" | "listed" | "absent";
          }
        | { readonly part: string; readonly state: "borrowed"; readonly collection: string }
      )[];
    };
export interface ProjectOperationsServiceV1 {
  execute(
    request: ProjectOperationsRequestV1,
    signal: AbortSignal,
    accepted: NormProject,
  ): Promise<
    /** `entries`: a batch's refusal, the submitted indexes of the entries it belongs to. */
    | {
        readonly kind: "refused";
        readonly diagnostics: readonly GateDiagnostic[];
        readonly entries?: readonly number[];
      }
    /** A batch that changes no module; `entries` when an entry has an outcome to report. */
    | { readonly kind: "unchanged"; readonly entries?: readonly ProjectBatchEntryOutcomeV1[] }
    | {
        readonly kind: "applied";
        readonly change: SourceChangeV1;
        readonly files: ProjectSource;
        readonly outcome: Extract<NfOperationsOutcomeV1, { readonly kind: "applied" }>;
        /** How `outcome` wrote each module, against the accepted source. */
        readonly modules: readonly NfModuleChangeV1[];
        readonly covered: boolean;
        readonly unqualified: boolean;
        /**
         * The modules written only from verified library template code: every fill is a library
         * template, each of its slots was verified before the gate, a batch holds no entry of the
         * caller's own (an NF node edit, a refactor, `area.delete`, …), and no operation that
         * wrote the module took caller content unchecked. Empty when any of that fails.
         */
        readonly libraryPaths: readonly string[];
        readonly catalogEvidence?: CatalogSourceEvidenceClaimV1;
        readonly templates: readonly ProjectTemplateFillSummaryV1[];
        /** An assembly update: the override addresses of each part it turned off. */
        readonly dropped?: Readonly<Record<string, readonly string[]>>;
        /** A batch: each entry's outcome, in the order submitted. */
        readonly entries?: readonly ProjectBatchEntryOutcomeV1[];
      }
  >;
}
export interface ProjectOperationsAssessmentV1 {
  readonly change: SourceChangeV1;
  readonly templates: readonly ProjectTemplateFillSummaryV1[];
  /** How the fill wrote each module of `change`, against the accepted source. */
  readonly modules: readonly NfModuleChangeV1[];
  /** The modules the fill wrote only from verified library template code; a type error in one is not the caller's. */
  readonly libraryPaths: readonly string[];
  readonly dropped?: Readonly<Record<string, readonly string[]>>;
  /** A batch: each entry's outcome, in the order submitted. */
  readonly entries?: readonly ProjectBatchEntryOutcomeV1[];
  readonly skippedChecks: {
    readonly normalization: readonly string[];
    readonly moduleTypeChecks: readonly string[];
  };
}
/** One module's kept nodes from an NF operation batch (`NfChangedModuleV1.kept`). */
export interface ProjectKeptNodesV1 {
  readonly path: string;
  /** The executor's final NF root id of the module; a saved module with another id takes none. */
  readonly root: string;
  readonly kept: readonly NfKeptNodeV1[];
}

export interface ProjectOperationsDerivationV1 {
  /** Correspondence survives the full qualification path without granting normalization skips. */
  readonly catalogEvidence?: CatalogSourceEvidenceClaimV1;
  /**
   * The nodes the fill's NF operations kept in each module they rewrote (`NfChangedModuleV1.kept`),
   * from the exact issued executor result, with the module's final NF root id; an interpreted
   * successor pairs them with roster rows.
   */
  readonly keptNodes?: readonly ProjectKeptNodesV1[];
  /**
   * A qualified fill whose every slot was verified (`verification: "trusted"`): its new modules
   * skip their own type check. A kept `checked` batch is not covered.
   */
  readonly covered?: true;
  /** The executor's NF is not kept: preparation normalizes the changed modules again. */
  readonly normalizationUnavailable?: true;
  /**
   * A kept `direct` batch's direct modules: normalized and compared, here or in the call's tip, so
   * not a skipped normalization.
   */
  readonly normalizedDirect?: ReadonlySet<string>;
  readonly norm: NormProject;
  readonly sources: ReadonlyMap<string, string>;
  readonly changed: ReadonlySet<string>;
  readonly newModules: ReadonlySet<string>;
  readonly normalization: Set<string>;
  readonly moduleTypeChecks: Set<string>;
}

/** Whether a module has an import statement naming a project module or an unresolved project path (CSS excluded). */
function importsProjectModule(module: NormNode): boolean {
  return moduleStatements(module).some((statement) => {
    if (!isImportStatement(statement)) return false;
    const target = importTargetOf(statement)!;
    return (
      target.kind === "unresolved" ||
      (target.kind === "project" && isCanonicalProjectModulePath(target.target))
    );
  });
}

/**
 * Assert mode (`KARST_NF_PARITY=assert`; every Vitest lane sets it): each kept batch is also
 * normalized cold, and a difference from the kept NF, or a refusal the kept checks missed, is a
 * system fault. Off in the product unless a run sets it. Read per derivation, so a test that counts
 * parses turns it off for itself.
 */
const nfParityAsserted = (): boolean =>
  typeof process !== "undefined" && process.env["KARST_NF_PARITY"] === "assert";

function assertKeptNfParity(
  outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
  written: ProjectSource,
  options: LoweredProjectOptionsV1,
  accepted: NormProject,
  files: readonly NormFile[],
): void {
  const parity = nfOutcomeParityV1(
    outcome,
    written,
    { ...options, catalogRecords: NO_CATALOG_RECORDS_V1 },
    accepted.rewrites,
    files,
  );
  if (parity.kind === "equal") return;
  throw new Error(
    parity.kind === "cold-refused"
      ? `NF parity (${outcome.verification}): cold normalization refuses the kept batch with ${parity.code}`
      : `NF parity (${outcome.verification}): ${parity.path} ${parity.field}${parity.at === undefined ? "" : ` at [${parity.at.join(",")}]`} differs from cold normalization`,
    parity.kind === "cold-refused" ? { cause: parity.error } : undefined,
  );
}

/**
 * A kept `direct` batch's verdict: in this candidate, each direct module's executor NF is the NF
 * normalization gives its written text. A later prefix of the same call carries it for a module
 * equal to this one (`carriedDirectModulesV1`).
 */
export interface ProjectDirectVerdictV1 {
  /** The derivation policy the direct modules were normalized under (`deriveProjectOperationsV1`). */
  readonly policy: string;
  /** The candidate's path set, stylesheets included. */
  readonly paths: ReadonlySet<string>;
  /** The candidate's modules, by path. */
  readonly files: ReadonlyMap<string, NormFile>;
  /** Each direct module's written text. */
  readonly direct: ReadonlyMap<string, string>;
}

/** Whether the imports of the module at `path` reach one of `changed`, through any chain. */
function importsReach(
  path: string,
  changed: ReadonlySet<string>,
  fileAt: ReadonlyMap<string, NormFile>,
  paths: ReadonlySet<string>,
): boolean {
  if (changed.size === 0) return false;
  const seen = new Set([path]);
  const pending = [path];
  while (pending.length > 0) {
    const file = fileAt.get(pending.pop()!);
    if (file === undefined) continue;
    for (const target of importTargetsOf(file, paths)) {
      if (changed.has(target)) return true;
      if (seen.has(target)) continue;
      seen.add(target);
      pending.push(target);
    }
  }
  return false;
}

/**
 * The direct modules whose verdict `tip`, the call's last prepared prefix, already holds. A bounded
 * normalization of a module reads its text, the modules its imports reach, the path set, every
 * module's exported value names (for a name nothing binds) and the catalog records. So a module is
 * carried, under an equal policy, when its written text and issued file equal the tip's and, since
 * the tip, the path set is equal, no module its imports reach changed (NF id or imports), and no
 * changed module exports other value names or holds other catalog records.
 */
function carriedDirectModulesV1(
  tip: ProjectDirectVerdictV1 | undefined,
  verdict: ProjectDirectVerdictV1,
): ReadonlySet<string> {
  const carried = new Set<string>();
  const { paths, files, direct } = verdict;
  if (
    tip === undefined ||
    tip.policy !== verdict.policy ||
    tip.direct.size === 0 ||
    tip.paths.size !== paths.size
  )
    return carried;
  for (const path of paths) if (!tip.paths.has(path)) return carried;
  const records = (nf: NormNode) => [...catalogRecordsOfModulesV1([nf]).keys()].sort().join();
  const changed = new Set<string>();
  for (const [path, file] of files) {
    const before = tip.files.get(path);
    if (before === undefined) return carried;
    if (
      before === file ||
      (before.nf.id === file.nf.id && sameImportManifest(before.imports, file.imports))
    )
      continue;
    if (
      exportedNames(before.nf).join() !== exportedNames(file.nf).join() ||
      records(before.nf) !== records(file.nf)
    )
      return carried;
    changed.add(path);
  }
  for (const [path, text] of direct) {
    const before = tip.files.get(path);
    if (
      tip.direct.get(path) === text &&
      before !== undefined &&
      nfIssuedFilesEqualV1(files.get(path)!, before) &&
      !importsReach(path, changed, files, paths)
    )
      carried.add(path);
  }
  return carried;
}

/**
 * Whether the modules of an issued `direct` outcome outside its `directPaths` keep the executor's
 * NF, with the verdict (`ProjectDirectVerdictV1`) when they do. Each was written only by trusted,
 * or only by checked, operations, so its NF is the one normalization gives its text, given the
 * modules it reads. A direct module `tip` holds the verdict for is carried; the other direct
 * modules' written texts are normalized, bounded against `files` (the candidate: every other
 * module's NF, the kept and carried ones the executor's), and each must equal the executor's
 * module by the parity fields. Then every module the batch wrote has normalization's NF, as for a
 * kept batch. A difference or a refusal answers undefined: the gate normalizes every changed
 * module as for any `direct` batch. `placementJudged`: a normalization ran, and judged KST_SERVER_FUNCTION_INVALID
 * placement over the complete candidate, its modules and every one outside them.
 */
async function directModulesNormalizeAsExecuted(
  fill: Extract<Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>, { kind: "applied" }>,
  files: readonly NormFile[],
  options: LoweredProjectOptionsV1,
  basisRewrites: NormProject["rewrites"],
  policy: string,
  tip: ProjectDirectVerdictV1 | undefined,
): Promise<
  { readonly verdict: ProjectDirectVerdictV1; readonly placementJudged: boolean } | undefined
> {
  const direct = new Set(fill.outcome.directPaths);
  const sources = fill.files.filter((file) => direct.has(file.path));
  const own = fill.outcome.changed.filter((row) => direct.has(row.path));
  if (sources.length !== direct.size || own.length !== direct.size)
    throw new TypeError("an NF outcome's direct modules are not among its written modules");
  const fileAt = new Map(files.map((file) => [file.path, file]));
  const verdict: ProjectDirectVerdictV1 = Object.freeze({
    policy,
    paths: new Set([...fill.files.map((file) => file.path), ...fileAt.keys()]),
    files: fileAt,
    direct: new Map(sources.map((file) => [file.path, file.source])),
  });
  const carried = carriedDirectModulesV1(tip, verdict);
  if (carried.size > 0) workCount("nf.direct-modules.carried", carried.size);
  const normalized = new Set([...direct].filter((path) => !carried.has(path)));
  // No module left to normalize: every changed module has normalization's NF.
  if (normalized.size === 0) return { verdict, placementJudged: false };
  const outside = files.filter((file) => !normalized.has(file.path));
  let norm: NormProject;
  try {
    norm = await normalizeBoundedProjectSourcesForDerive(
      sources.filter((file) => normalized.has(file.path)),
      {
        ...options,
        catalogRecords: catalogRecordsOfFilesV1(files, NO_CATALOG_RECORDS_V1),
        fullProjectPaths: verdict.paths,
        resolveOutsideImports: boundedOutsideImportsResolverV1(
          (path) => fileAt.get(path),
          normalized,
          { has: (path) => fileAt.has(path) },
        ),
        outsideExportOwners: (name) =>
          outside.flatMap((file) => (moduleExportsValueV1(file.nf, name) ? [file.path] : [])),
        outsideModules: () => outside,
      },
    );
  } catch (error) {
    if (typeof (error as { code?: unknown } | null)?.code === "string") return undefined;
    throw error;
  }
  const cold = new Map(norm.files.map((file) => [file.path, file]));
  const kept = own.every((row) => {
    if (!normalized.has(row.path)) return true;
    const file = cold.get(row.path);
    return file !== undefined && nfModuleParityV1(row, file, norm, basisRewrites) === undefined;
  });
  return kept ? { verdict, placementJudged: true } : undefined;
}

/**
 * The assessment owner calls this only with the result of its installed fill service. `tip`: the
 * direct verdict of the call's last prepared prefix; `direct` is this batch's, for the next prefix.
 */
export async function deriveProjectOperationsV1<T>(
  fill: Extract<Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>, { kind: "applied" }>,
  accepted: NormProject,
  policy: {
    readonly nodeBuiltinImports: "admitted" | "refused";
    readonly databaseEngine?: "sqlite";
    readonly routing?: RoutingConfigurationV1;
  },
  operation: (derivation: ProjectOperationsDerivationV1 | undefined) => Promise<T>,
  tip?: ProjectDirectVerdictV1,
): Promise<{
  readonly value: T;
  readonly skippedChecks: ProjectOperationsAssessmentV1["skippedChecks"];
  readonly direct?: ProjectDirectVerdictV1;
}> {
  let direct: Awaited<ReturnType<typeof directModulesNormalizeAsExecuted>> = undefined;
  let current: ProjectOperationsDerivationV1 | undefined;
  const covered = fill.covered && !fill.unqualified;
  // The executor's NF stands for the written texts of a covered fill or an exact `trusted` or
  // `checked` outcome, and for an exact `direct` outcome whose direct modules normalize to the
  // executor's NF; any other outcome's changed modules are normalized again.
  let kept = covered || isKeptNfOutcomeV1(fill.outcome);
  const directPaths = isIssuedNfOutcomeV1(fill.outcome) ? fill.outcome.directPaths : undefined;
  const partly =
    !kept && directPaths !== undefined && directPaths.length < fill.outcome.changed.length;
  const keptNodes = isIssuedNfOutcomeV1(fill.outcome)
    ? fill.outcome.changed.flatMap((row) =>
        row.kept === undefined
          ? []
          : [Object.freeze({ path: row.path, root: row.file.nf.id, kept: row.kept })],
      )
    : [];
  if (kept || partly || fill.catalogEvidence !== undefined || keptNodes.length > 0) {
    if (covered && fill.outcome.verification !== "trusted")
      throw new TypeError("Covered project fills require trusted NF operations");
    const changed = new Map(fill.outcome.changed.map((row) => [row.path, row.file]));
    const removed = new Set(fill.outcome.removed);
    const acceptedPaths = new Set(accepted.files.map((file) => file.path));
    // A module removed and created again at its path (a page moved onto the starter's placeholder)
    // is a created row that replaces the accepted file in place, so the path is listed once.
    const files = [
      ...accepted.files.flatMap((file) =>
        removed.has(file.path) ? [] : [changed.get(file.path) ?? file],
      ),
      ...fill.outcome.changed
        .filter((row) => row.created && !acceptedPaths.has(row.path))
        .map((row) => row.file),
    ];
    const options = normalizeOptionsForDerive({
      ...policy,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    });
    if (partly) {
      direct = await directModulesNormalizeAsExecuted(
        fill,
        files,
        options,
        accepted.rewrites,
        JSON.stringify(policy),
        tip,
      );
      kept = direct !== undefined;
      const others = fill.outcome.changed.length - directPaths!.length;
      workCount(kept ? "nf.kept-modules.kept" : "nf.kept-modules.fallback", others);
    }
    if (kept) {
      // The candidate's module texts: the project's stylesheets are not normalized.
      const paths = new Set(files.map((file) => file.path));
      const sources = fill.files.filter((file) => paths.has(file.path));
      checkKeptProjectNfV1(files, options, {
        changedPaths: new Set(changed.keys()),
        sources,
        placementJudged: direct?.placementJudged === true,
      });
      if (nfParityAsserted()) assertKeptNfParity(fill.outcome, sources, options, accepted, files);
    }
    current = {
      norm: { files, autofixCount: 0, rewrites: [], classDegrades: [] },
      sources: new Map(fill.files.map((file) => [file.path, file.source])),
      changed: new Set(fill.outcome.changed.map((file) => file.path)),
      newModules: new Set(
        fill.outcome.changed
          .filter((file) => file.created && !importsProjectModule(file.file.nf))
          .map((file) => file.path),
      ),
      normalization: new Set(),
      moduleTypeChecks: new Set(),
      ...(covered ? { covered: true } : {}),
      ...(kept ? {} : { normalizationUnavailable: true }),
      ...(kept && partly ? { normalizedDirect: new Set(directPaths) } : {}),
      ...(fill.catalogEvidence === undefined ? {} : { catalogEvidence: fill.catalogEvidence }),
      ...(keptNodes.length === 0 ? {} : { keptNodes: Object.freeze(keptNodes) }),
    };
  }
  const value = await operation(current);
  return {
    value,
    skippedChecks: {
      normalization: [...(current?.normalization ?? [])].sort(),
      moduleTypeChecks: [...(current?.moduleTypeChecks ?? [])].sort(),
    },
    ...(direct === undefined ? {} : { direct: direct.verdict }),
  };
}
/** Ordinary cold recovery and saved-source replay have no active fill derivation. */
export function projectTemplateFillNormalFormV1(
  sources: ProjectSource,
  current?: ProjectOperationsDerivationV1,
): NormProject | undefined {
  if (current === undefined || current.normalizationUnavailable === true) return undefined;
  const paths = new Set(sources.map((file) => file.path));
  if (sources.some((file) => current.sources.get(file.path) !== file.source))
    throw new TypeError("project fill derivation changed its own source");
  const files = current.norm.files
    .filter((file) => paths.has(file.path))
    .sort((a, b) => canonicalBytewiseCompare(a.path, b.path));
  if (files.length !== sources.length)
    throw new TypeError("project fill derivation lost a normal-form module");
  for (const file of files)
    if (current.changed.has(file.path) && current.normalizedDirect?.has(file.path) !== true)
      current.normalization.add(file.path);
  return { ...current.norm, files };
}
export function projectTemplateCanSkipModuleCheckV1(
  path: string,
  source: string,
  current?: ProjectOperationsDerivationV1,
): boolean {
  return (
    current !== undefined &&
    current.covered === true &&
    current.newModules.has(path) &&
    current.sources.get(path) === source
  );
}
export function projectTemplateSkipsModuleCheckV1(
  path: string,
  source: string,
  current?: ProjectOperationsDerivationV1,
): boolean {
  if (current === undefined || !projectTemplateCanSkipModuleCheckV1(path, source, current))
    return false;
  current.moduleTypeChecks.add(path);
  return true;
}
