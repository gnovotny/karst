/**
 * NF operations on a program, durable or ephemeral:
 * the ports read and settle through the store holding the program.
 *
 * One head: an NF batch starts from the retained NF of exactly `expectedHead`. The complete
 * candidate is the unchanged modules' stored source plus the changed modules' printed text, so
 * admission re-normalizes and qualifies as for any text edit (the uncovered path).
 *
 * Checks before the executor runs, in the order the program text path applies them:
 * 1. Head: the program exists (KST_PROGRAM_HEAD_CONFLICT `missing`) and `expectedHead` is its head (KST_PROGRAM_HEAD_CONFLICT
 *    `stale-head` with the current head). An observed but superseded revision never applies.
 * 2. Write membership: every module an operation names for writing is a program path of this
 *    program (KST_PROGRAM_SOURCE_INVALID `outside-program`). Changed modules are checked again after application.
 * No `expect` basis is checked; node handles carry their own staleness (KST_SOURCE_TARGET_STALE `node-handle`,
 * from the executor).
 */
import {
  acceptedSourceAuthorImportableMembership,
  normalizeOptionsForDerive,
} from "@karst/authoring/program-admission";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import { relaxedAmbientNames } from "@karst/nf-interpreter";
import type { NormProject } from "@karst/nf-transform";
import type { LoweredProjectOptionsV1 } from "@karst/nf-transform/project";
import type { CatalogRecordResolverV1 } from "@karst/nf-core";
import {
  applyNfOperationsV1,
  nfModuleChangesV1,
  type NfModuleChangeV1,
  type NfOperationResultV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
  type NfResultRefV1,
} from "@karst/nf-transform/nf-operations";

import type { JsonValue } from "./atomic-store.js";
import type { ProgramMaterialV1 } from "./program-assembly.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import {
  programCatalogRecordResolverV1,
  type AcceptedProjectRevisionSelectorV2,
  type Program,
  type ProgramCatalogRecordReadsV1,
  type ProgramDiagnostic,
  type ProgramRevisionId,
} from "./program-store.js";
import type {
  ProgramPrepareSubmissionResultV1,
  ProgramPreparedSubmissionV1,
  ProgramRetainedNfResultV1,
  ProgramSubmissionResult,
  ProgramUpdateSubmission,
} from "./program-service.js";
import { programWritablePathV1 } from "@karst/authoring-surface/source-write-paths";

export interface ProgramNfOperationsRequestV1 {
  readonly programId: ProgramId;
  /** The head the operations were formed against; it becomes the new revision's base. */
  readonly expectedHead: ProgramRevisionId;
  readonly operations: readonly NfOperationV1[];
}

/** Per-operation results and batch aliases; refs name nodes of the saved head's NF. */
interface ProgramNfAppliedV1 {
  readonly operations: readonly NfOperationResultV1[];
  readonly aliases: Readonly<Record<string, NfResultRefV1>>;
}

export type ProgramNfOperationsResultV1 =
  | (Extract<ProgramSubmissionResult, { readonly kind: "saved" }> & ProgramNfAppliedV1)
  /** The batch changed no module; nothing was submitted and `head` is still `expectedHead`. */
  | ({
      readonly kind: "unchanged";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly head: ProgramRevisionId;
    } & ProgramNfAppliedV1)
  /** `index` names the failing operation when the executor refused one. */
  | (Extract<ProgramSubmissionResult, { readonly kind: "refused" }> & {
      readonly index?: number;
    })
  | Extract<ProgramSubmissionResult, { readonly kind: "unsettled" }>;

export interface ProgramNfAuthoringPortsV1 {
  readonly acceptedSelector: () => AcceptedProjectRevisionSelectorV2 | null;
  readonly history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision">;
  readonly open: (programId: ProgramId) => Promise<Program<ProgramMaterialV1> | null>;
  /** KST_PROGRAM_ENDED for an ID whose ephemeral program ended, consulted only when `open` finds no program. */
  readonly ended: (programId: ProgramId) => ProgramDiagnostic | null;
  readonly retainedNf: (request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
    readonly selector?: AcceptedProjectRevisionSelectorV2;
  }) => Promise<ProgramRetainedNfResultV1>;
  readonly prepareSubmission: (
    request: ProgramUpdateSubmission,
  ) => Promise<ProgramPrepareSubmissionResultV1>;
  readonly savePrepared: (
    prepared: ProgramPreparedSubmissionV1,
  ) => Promise<ProgramSubmissionResult>;
  /** The project's `authoring.autoReprint`: a batch prints every module it changes whole. */
  readonly autoReprint?: boolean;
  /** The record store holding the program: operand markers resolve against it. */
  readonly catalogRecordReads: (programId: ProgramId) => ProgramCatalogRecordReadsV1;
}

/**
 * Every string an operation batch carries: the operand texts whose root markers the executor lifts,
 * so a caller prefetches the records they name (catalog records design 3.4).
 */
export function nfOperationTextsV1(operations: readonly NfOperationV1[]): readonly string[] {
  const texts: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") texts.push(value);
    else if (Array.isArray(value)) for (const item of value) visit(item);
    else if (typeof value === "object" && value !== null)
      for (const item of Object.values(value)) visit(item);
  };
  visit(operations);
  return texts;
}

/**
 * The synchronous program normalizer's options for a file set: derive options with the
 * accepted-source `karst/` membership and, for `programPaths`, the relaxed ambient table.
 * `typeMembership` adds named exports to the membership of a specifier; library template
 * preparation (`gen-template-tables`) adds the type-only `CollectionName` from `karst/db`.
 */
export function programNormalizeOptionsV1(
  programPaths: ReadonlySet<string>,
  typeMembership: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): LoweredProjectOptionsV1 {
  const membership = new Map(acceptedSourceAuthorImportableMembership());
  for (const [specifier, names] of typeMembership) {
    membership.set(specifier, new Set([...(membership.get(specifier) ?? []), ...names]));
  }
  return normalizeOptionsForDerive({
    authorImportableMembership: membership,
    ...(programPaths.size === 0
      ? {}
      : { programAmbient: { modulePaths: programPaths, names: relaxedAmbientNames() } }),
  });
}

function refusal(
  selector: AcceptedProjectRevisionSelectorV2 | null,
  diagnostic: ProgramDiagnostic,
  extra: { readonly currentHead?: ProgramRevisionId | null; readonly index?: number } = {},
): Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }> {
  return Object.freeze({
    kind: "refused" as const,
    selector,
    diagnostics: Object.freeze([diagnostic]),
    ...extra,
  });
}

function diagnostic(
  code: string,
  message: string,
  id: string,
  params: Record<string, JsonValue>,
): ProgramDiagnostic {
  return Object.freeze({
    code,
    fault: "user" as const,
    message,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  });
}

function isRouteOperation(operation: NfOperationV1): boolean {
  return (
    operation.kind === "route.create" ||
    operation.kind === "route.layout" ||
    operation.kind === "route.remove" ||
    operation.kind === "route.record" ||
    operation.kind === "route.link"
  );
}

/** A program declares no collection. */
function isCollectionOperation(operation: NfOperationV1): boolean {
  return operation.kind === "collection.field.add";
}

/** Module paths an operation writes, as it names them; aliases add none. */
export function writtenPaths(operation: NfOperationV1): readonly string[] {
  const named = (ref: unknown): string[] =>
    typeof ref === "object" &&
    ref !== null &&
    "path" in ref &&
    typeof ref.path === "string" &&
    "kind" in ref &&
    ref.kind !== "alias" &&
    ref.kind !== "expression"
      ? [ref.path]
      : [];
  switch (operation.kind) {
    case "module.create":
      return [operation.path];
    case "route.create":
      return operation.parent === undefined ? [] : named(operation.parent);
    case "route.layout":
      return [];
    case "route.remove":
      return [];
    case "route.record":
    case "route.link":
      return [];
    case "module.remove":
      return [operation.path];
    case "module.import.ensure":
      return [operation.module.path];
    case "collection.field.add":
      return [operation.module.path];
    case "module.assembly.set":
      return [operation.module.path];
    case "declaration.create":
      return named(operation.owner);
    case "declaration.replace":
      return named(operation.target);
    case "declaration.remove":
      return named(operation.target);
    case "instance.update":
      return [
        ...new Set([
          ...operation.previous.flatMap((member) => named(member.target)),
          ...operation.next.flatMap((member) => named(member.owner)),
        ]),
      ];
    case "jsx.insert":
      return named(operation.parent);
    case "jsx.replace":
      return named(operation.target);
    case "jsx.remove":
      return named(operation.target);
    // A move to another module writes both.
    case "jsx.move":
      return [...new Set([...named(operation.target), ...named(operation.parent)])];
    case "jsx.property.set":
      return named(operation.target);
    case "jsx.property.remove":
      return named(operation.target);
    case "jsx.content.set":
      return named(operation.target);
    case "expression.replace":
      return named(operation.target);
    case "expression.element.insert":
      return named(operation.target);
    case "expression.property.set":
      return named(operation.target);
    case "jsdoc.tag.set":
      return named(operation.target);
    case "jsdoc.tag.remove":
      return named(operation.target);
    case "area.record.set":
      return [operation.module.path];
    case "area.record.remove":
      return [operation.module.path];
    // A refactor writes every module that uses the name; these are the ones it names.
    case "rename":
    case "parameter.add":
    case "parameter.remove":
      return named(operation.target);
    case "component.extract":
      return [
        ...new Set([
          ...named(operation.target),
          operation.destination.kind === "new-module"
            ? operation.destination.path
            : operation.destination.module.path,
        ]),
      ];
  }
}

/**
 * Check 1: the program exists and `expectedHead` is its head; the refusal names the current head.
 * An ended ephemeral program reports its KST_PROGRAM_ENDED instead of KST_PROGRAM_HEAD_CONFLICT `missing`.
 */
export async function programHeadV1(
  ports: Pick<ProgramNfAuthoringPortsV1, "acceptedSelector" | "open" | "ended">,
  programId: ProgramId,
  expectedHead: ProgramRevisionId,
): Promise<
  | { readonly kind: "head"; readonly program: Program<ProgramMaterialV1> }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>
> {
  const selector = ports.acceptedSelector();
  const program = await ports.open(programId);
  if (program === null) {
    const ended = ports.ended(programId);
    if (ended !== null) return refusal(selector, ended, { currentHead: null });
    return refusal(
      selector,
      diagnostic(
        "KST_PROGRAM_HEAD_CONFLICT",
        `Program ${programId} does not exist; create it instead`,
        "refresh-program-head",
        { reason: "missing", programId, currentHead: null },
      ),
      { currentHead: null },
    );
  }
  const currentHead = program.head.revisionId;
  if (currentHead !== expectedHead) {
    return refusal(
      selector,
      diagnostic(
        "KST_PROGRAM_HEAD_CONFLICT",
        `Program ${programId} head is ${currentHead}, not the expected head`,
        "refresh-program-head",
        { reason: "stale-head", programId, currentHead },
      ),
      { currentHead },
    );
  }
  return { kind: "head", program };
}

/**
 * The source an NF batch runs over: a saved revision's retained NF, or unsaved program source (a
 * working draft or a create basis) normalized with the application of `selector`.
 */
export interface ProgramNfSourceV1 {
  /** The occurrence whose application source `normalized` includes. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly sourceOwner?: "project";
  /** The program modules' source, per path. */
  readonly modules: readonly { readonly path: string; readonly source: string }[];
  /** Application and program modules' NF and exports. */
  readonly normalized: NormProject;
}

/** An executed batch, not yet submitted. */
export interface ProgramNfExecutedV1 {
  readonly kind: "executed";
  readonly retained: ProgramNfSourceV1;
  readonly outcome: Extract<NfOperationsOutcomeV1, { readonly kind: "applied" }>;
  readonly applied: ProgramNfAppliedV1;
  /** The complete candidate source: stored modules with the changed ones replaced by their print and the removed ones gone. */
  readonly files: readonly { readonly path: string; readonly source: string }[];
}

/**
 * How an executed batch wrote each module, and the modules it removed. A spliced module's diff is
 * against the text of the source the batch ran over (`retained`): a saved head's, or a working draft's.
 */
export function nfExecutedModuleChangesV1(
  executed: ProgramNfExecutedV1,
): readonly NfModuleChangeV1[] {
  return nfModuleChangesV1(
    executed.retained.normalized.files,
    executed.outcome.changed,
    executed.outcome.removed,
  );
}

/**
 * Checks 1–2 and the executor over the retained NF of `expectedHead` (by default at the occurrence
 * the head was admitted against; `options.selector` names another). Submits nothing.
 */
export async function executeProgramNfOperationsV1(
  ports: ProgramNfAuthoringPortsV1,
  request: ProgramNfOperationsRequestV1,
  options: { readonly selector?: AcceptedProjectRevisionSelectorV2 } = {},
): Promise<
  ProgramNfExecutedV1 | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>
> {
  const { programId, expectedHead } = request;
  const selector = ports.acceptedSelector();
  const head = await programHeadV1(ports, programId, expectedHead);
  if (head.kind === "refused") return head;

  if (request.operations.some(isRouteOperation))
    return refusal(
      selector,
      diagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        "Routes belong to application source",
        "fix-source-request",
        {
          component: "nf-operations",
          reason: "request-shape",
        },
      ),
    );
  if (request.operations.some(isCollectionOperation))
    return refusal(
      selector,
      diagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        "Collections belong to application source",
        "fix-source-request",
        {
          component: "nf-operations",
          reason: "request-shape",
        },
      ),
    );
  const outside = request.operations
    .flatMap(writtenPaths)
    .find((path) => !programWritablePathV1(programId, path));
  if (outside !== undefined) {
    return refusal(
      selector,
      diagnostic(
        "KST_PROGRAM_SOURCE_INVALID",
        "The mutation names source outside its authorized target",
        "fix-program-paths",
        { reason: "outside-program", path: outside },
      ),
    );
  }

  const retainedResult = await ports.retainedNf({
    programId,
    revisionId: expectedHead,
    ...(options.selector === undefined ? {} : { selector: options.selector }),
  });
  if (retainedResult.kind === "refused") return retainedResult;
  return executeProgramNfOperationsOnV1(
    programId,
    retainedResult.retained,
    request.operations,
    await programCatalogRecordResolverV1(
      ports.catalogRecordReads(programId),
      nfOperationTextsV1(request.operations),
    ),
    selector,
    ports.autoReprint === true,
  );
}

/**
 * The executor over `source` with its write-membership checks (2, and the changed modules after
 * application), and no head or basis check. Callers own the basis (`executeProgramNfOperationsV1` checks the head; a working
 * draft is checked by its source target). Refusals name `selector`.
 */
export function executeProgramNfOperationsOnV1(
  programId: ProgramId,
  source: ProgramNfSourceV1,
  operations: readonly NfOperationV1[],
  /** The program's records the operand texts name (`nfOperationTextsV1`). */
  catalogRecords: CatalogRecordResolverV1,
  selector: AcceptedProjectRevisionSelectorV2 | null = source.selector,
  reprint = false,
): ProgramNfExecutedV1 | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }> {
  if (operations.some(isRouteOperation))
    return refusal(
      selector,
      diagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        "Routes belong to application source",
        "fix-source-request",
        {
          component: "nf-operations",
          reason: "request-shape",
        },
      ),
    );
  if (operations.some(isCollectionOperation))
    return refusal(
      selector,
      diagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        "Collections belong to application source",
        "fix-source-request",
        {
          component: "nf-operations",
          reason: "request-shape",
        },
      ),
    );
  const outside = operations
    .flatMap(writtenPaths)
    .find((path) => !programWritablePathV1(programId, path));
  if (outside !== undefined) {
    return refusal(
      selector,
      diagnostic(
        "KST_PROGRAM_SOURCE_INVALID",
        "The mutation names source outside its authorized target",
        "fix-program-paths",
        { reason: "outside-program", path: outside },
      ),
    );
  }
  const stored = new Map(source.modules.map((module) => [module.path, module.source]));
  const outcome = applyNfOperationsV1({
    files: source.normalized.files,
    catalogMembership: acceptedSourceAuthorImportableMembership().get("karst/catalog"),
    entryPath: null,
    operations,
    catalogRecords,
    reprint,
  });
  if (outcome.kind === "refused") {
    const row = outcome.diagnostic;
    return refusal(
      selector,
      Object.freeze({
        code: row.code,
        fault: "user" as const,
        message: row.message,
        repair: Object.freeze({
          id: row.repair.id,
          params: JSON.parse(JSON.stringify(row.repair.params ?? {})) as Record<string, JsonValue>,
        }),
      }),
      outcome.index === undefined ? {} : { index: outcome.index },
    );
  }
  const applied: ProgramNfAppliedV1 = Object.freeze({
    operations: outcome.operations,
    aliases: outcome.aliases,
  });
  const escaped = outcome.changed.find((change) => !programWritablePathV1(programId, change.path));
  if (escaped !== undefined) {
    return refusal(
      selector,
      diagnostic(
        "KST_PROGRAM_SOURCE_INVALID",
        "The operations require an edit outside their authorized target; repair that owner separately",
        "fix-program-paths",
        { reason: "outside-program", path: escaped.path },
      ),
    );
  }
  const files = new Map(stored);
  for (const path of outcome.removed ?? []) files.delete(path);
  for (const change of outcome.changed) files.set(change.path, change.text);
  return Object.freeze({
    kind: "executed" as const,
    retained: source,
    outcome,
    applied,
    files: Object.freeze([...files].map(([path, source]) => Object.freeze({ path, source }))),
  });
}
