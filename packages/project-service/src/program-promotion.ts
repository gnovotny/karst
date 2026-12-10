/**
 * Program restore and promotion.
 *
 * Restore resubmits a retained revision's complete source as an `update` on
 * the current head. The service re-admits it against today's durable source,
 * and the new revision's base is the current head, so every later revision
 * stays in history. Nothing else is touched: no source rewind, no application
 * data.
 *
 * Promotion copies a retained revision's modules to a caller-chosen application
 * root and submits them as one `create-source-unit` change through the
 * authoring engine, the way reprint does. It is a separate application source
 * acceptance, never an interpreter fallback: placement and qualification stay
 * with the gate. Each module carries explicit interpreter and effective profile
 * directives, and any actual qualification refusal returns its typed repair.
 * The program store is only read.
 *
 * Both read the program through the service, so a live ephemeral program is
 * served from its in-memory chain: restore settles an unsaved successor, and
 * promotion reads the settled head without saving it first.
 * An ended ephemeral program reports KST_PROGRAM_ENDED, also to a promotion retried
 * after a restart.
 *
 * Specifiers. A module `karst-programs/<id>/a/B.tsx` promoted under root `r`
 * lands at `r/a/B.tsx`. Its relative specifiers must still name the same
 * modules from the new depth: `../../../src/store` from the old path is
 * `../../src/store` from `src/features/a/B.tsx`, and imports between the
 * program's own modules follow them. Import nodes store absolute targets that
 * are identity-bearing atoms, and the authenticated comment sidecar is bound
 * to the exact normalized file and path (a copied file loses its comments). So
 * each retained module is printed in place with its comments, as the module at
 * its new path: every import spells its target, a moved module's at its new
 * path, from there. A specifier that names no project module refuses. The
 * missing execution directives are written at the end of the printed directive
 * prologue, and the result is normalized and printed through NF again; that
 * print produces the submitted bytes.
 *
 * Inline server sites become references to the linked view's named top-level
 * server functions in that first print. Their authored comments move with the
 * bodies; identical sites share a function and keep each occurrence's notes.
 *
 * Correspondence. The printed files must re-normalize to exactly the module
 * ids they were printed from (print fixpoint), and every promoted module must
 * normalize to the retained module's normal form after that hoist, modulo paths: the same
 * top-level node ids for every non-import executable statement, and the same imports
 * (kind, names, target) with the program's own targets mapped to their new
 * paths. A project `import("…")` type inside a declaration refuses, since its
 * target is part of the declaration's id. Added execution directive statements are checked separately
 * against the retained effective profile; inert leading strings may move.
 * Any difference is a system fault (KST_ADMISSION_ARTIFACT_MISMATCH); nothing is submitted.
 */

import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
  executionDirectivesOfModuleV1,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3, SourceChangeV1 } from "@karst/authoring/project-authoring-wire";
import type { AcceptedProjectHistory } from "@karst/authoring/project-session";
import { canonicalBytewiseCompare, randomToken } from "@karst/crypto";
import { relaxedAmbientNames } from "@karst/nf-interpreter";
import { REPRINT_MAX_CHANGED_FILES_V1 } from "@karst/authoring-surface/reprint-contract";
import type {
  ToolInvocationIdV1,
  ToolInvocationTransportV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  printProject,
  type NormFile,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import {
  someChild,
  importTargetOf,
  isCanonicalProjectModulePath,
  isProjectSpecifier,
  projectPathSet,
  exactImportSpecifier,
  resolveCssSpecifier,
  resolveModuleExecutionSelection,
  resolveSpecifier,
  type CatalogRecordResolverV1,
  type NfDiagnostic,
  type NormNode,
  moduleStatements,
} from "@karst/nf-core";
import {
  ExprStmt,
  ImportDecl,
  NamespaceImportDecl,
  SideEffectImport,
  StrLit,
} from "@karst/nf-core/nodes";

import { canonicalJson } from "./atomic-store.js";
import { writeProjectCatalogRecordsV1 } from "./catalog-record-writes.js";
import { hoistProgramInlineFunctions } from "./program-inline-promotion.js";
import { PROGRAM_SOURCE_ROOT, type ProgramMaterialV1 } from "./program-assembly.js";
import { programCatalogRecordResolverV1 } from "./program-store.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramDiagnostic, ProgramRevisionId } from "./program-records.js";
import type { ProgramService, ProgramSubmissionResult } from "./program-service.js";
import type {
  FinalAuthoringDeliveryV1,
  FinalAuthoringSupersededDeliveryV1,
  FinalAuthoringInvocationEngineV1,
  FinalAuthoringInvocationTerminalV1,
  FinalAuthoringPlanV1,
} from "./project-authoring-invocation.js";

const PROGRAM_HISTORY_REFUSED = "KST_PROGRAM_HISTORY_REQUEST_REFUSED" as const;

/**
 * Promotion's tool name in the engine's invocation key, like reprint's: the engine's
 * assess-then-commit path for a caller that carries no consent.
 */
export const PROGRAM_PROMOTION_TOOL_NAME_V1 = "program-promote";

/** One accepted change carries at most this many files; promotion never splits. */
export const PROGRAM_PROMOTION_MAX_FILES = REPRINT_MAX_CHANGED_FILES_V1;

type ProgramHistoryReason =
  | "unknown-revision"
  | "invalid-target-root"
  | "target-exists"
  | "too-many-files";

const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

type Params = { readonly [key: string]: string | readonly string[] | null };

function freezeDiagnostic(
  code: string,
  fault: "user" | "system",
  message: string,
  repairId: string,
  params: Params,
): ProgramDiagnostic {
  return Object.freeze({
    code,
    fault,
    message,
    repair: Object.freeze({
      id: repairId,
      params: Object.freeze(JSON.parse(JSON.stringify(params)) as Params),
    }),
  }) as ProgramDiagnostic;
}

function historyRefusal(
  reason: ProgramHistoryReason,
  at: Readonly<{ programId: string; revisionId: string; targetRoot: string | null }>,
  paths: readonly string[] = [],
  detail = "",
): ProgramDiagnostic {
  return freezeDiagnostic(
    PROGRAM_HISTORY_REFUSED,
    "user",
    `Program ${at.targetRoot === null ? "restore" : "promotion"} refused (${reason}): ${at.programId}@${at.revisionId}${detail}`,
    "revise-program-history-request",
    {
      reason,
      programId: at.programId,
      revisionId: at.revisionId,
      targetRoot: at.targetRoot,
      paths: [...paths],
    },
  );
}

type ProgramPromotionCorrespondenceCheck =
  | "module-missing"
  | "module-extra"
  | "normal-form"
  | "program-root"
  | "unresolved"
  | "print-refused"
  | "print-fixpoint"
  | "execution-directives"
  | "import-type-relocation";

function correspondenceFault(
  check: ProgramPromotionCorrespondenceCheck,
  detail: Readonly<{ modulePath?: string; specifier?: string; code?: string }>,
): ProgramDiagnostic {
  return freezeDiagnostic(
    "KST_ADMISSION_ARTIFACT_MISMATCH",
    "system",
    `KST_ADMISSION_ARTIFACT_MISMATCH program-promotion-correspondence-mismatch (${check}): ${Object.values(detail).join(" ")}`,
    "report-system-fault",
    { reason: "program-promotion-correspondence-mismatch", check, ...detail },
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
    typeof params === "object" && params !== null && !Array.isArray(params) ? params : {};
  const message =
    UTF8.encode(error.message).byteLength > 4096 ? `${error.code} refusal` : error.message;
  return freezeDiagnostic(
    error.code,
    error.fault === "system" ? "system" : "user",
    message || error.code,
    error.repair.id,
    record as Params,
  );
}

function fromNf(row: NfDiagnostic): ProgramDiagnostic {
  return freezeDiagnostic(
    row.code,
    row.fault,
    `${row.code} ${row.reason} at ${row.modulePath ?? ""}`,
    row.repair.id,
    row.repair.params as Params,
  );
}

/**
 * A project or unresolved `ImportType` target is an absolute path inside the
 * declaration's node id, which moving a program module changes, so promotion
 * does not carry it. Package targets are path-free.
 */
function importTypePromotionRefusals(files: readonly NormFile[]): readonly ProgramDiagnostic[] {
  const refusals: ProgramDiagnostic[] = [];
  for (const file of files) {
    const visit = (node: NormNode): boolean => {
      if (node.kind === "ImportType" && importTargetOf(node)!.kind !== "package") {
        refusals.push(correspondenceFault("import-type-relocation", { modulePath: file.path }));
        return true;
      }
      return someChild(node, visit);
    };
    visit(file.nf);
  }
  return refusals;
}

/**
 * Production normalization of accepted source, as assembly and preparation use
 * it. `programPaths` are still program modules: their JSX identifiers are
 * checked against the relaxed ambient tables. Promoted modules are application source.
 */
async function normalize(
  files: ProjectSource,
  catalogRecords: CatalogRecordResolverV1,
  programPaths?: ReadonlySet<string>,
): Promise<NormProject | { readonly refused: ProgramDiagnostic }> {
  try {
    return await normalizeProjectSourcesForDerive(files, {
      catalogRecords,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      // Program modules refuse `node:` as KST_PROGRAM_IMPORT_NOT_BINDABLE; the promoted successor passes the project gate.
      nodeBuiltinImports: "admitted",
      ...(programPaths === undefined || programPaths.size === 0
        ? {}
        : { programAmbient: { modulePaths: programPaths, names: relaxedAmbientNames() } }),
    });
  } catch (error) {
    if (!isCodedError(error)) throw error;
    return { refused: fromCodedError(error) };
  }
}

// ── Restore ──────────────────────────────────────────────────────────────────

export interface ProgramRestoreRequest {
  readonly programId: ProgramId;
  /** A revision in the program's history. */
  readonly revisionId: ProgramRevisionId;
  /** The program's current head; the restored revision's base. */
  readonly expectedHead: ProgramRevisionId;
}

/**
 * Restore one retained revision as a new head. The result is the service's
 * own submission result: `saved` (a new revision whose base is
 * `expectedHead`), `refused` (re-admission diagnostics, a stale head, or
 * KST_PROGRAM_HISTORY_REQUEST_REFUSED `unknown-revision`) or `unsettled`.
 */
export function createProgramRestore(
  service: Pick<ProgramService, "history" | "update" | "ended">,
): (request: ProgramRestoreRequest) => Promise<ProgramSubmissionResult> {
  return async (request) => {
    const history = await service.history(request.programId);
    const revision = history?.find((row) => row.revisionId === request.revisionId);
    if (revision === undefined) {
      const ended = history === null ? await service.ended(request.programId) : null;
      return Object.freeze({
        kind: "refused" as const,
        // Refused before any source occurrence was read.
        selector: null,
        diagnostics: Object.freeze([
          ended ??
            historyRefusal("unknown-revision", {
              programId: request.programId,
              revisionId: request.revisionId,
              targetRoot: null,
            }),
        ]),
      });
    }
    return service.update({
      programId: request.programId,
      expectedHead: request.expectedHead,
      programProfile: revision.material.programProfile,
      files: Object.freeze(
        revision.material.modules.map((module) =>
          Object.freeze({ path: module.path, source: module.source }),
        ),
      ),
    });
  };
}

// ── Promotion planning ───────────────────────────────────────────────────────

/** A directory of canonical path segments; the NF module-path rule decides. */
function validTargetRoot(root: string): boolean {
  return (
    typeof root === "string" &&
    root.length > 0 &&
    !root.startsWith("/") &&
    !root.endsWith("/") &&
    !root.split("/").some((segment) => segment === "" || segment === "." || segment === "..") &&
    isCanonicalProjectModulePath(`${root}/module.ts`) &&
    root !== PROGRAM_SOURCE_ROOT &&
    !root.startsWith(`${PROGRAM_SOURCE_ROOT}/`)
  );
}

export interface ProgramPromotionPlanInput {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  readonly material: ProgramMaterialV1;
  readonly targetRoot: string;
  /** Every source path of the accepted snapshot, modules and stylesheets. */
  readonly snapshotPaths: ReadonlySet<string>;
  /** The accepted snapshot's module source. */
  readonly appSource: ProjectSource;
  /**
   * The records the program modules (from the program's store) and `appSource` (from the
   * project's) name; relocation and print keep every marker's digest.
   */
  readonly catalogRecords: CatalogRecordResolverV1;
}

export type ProgramPromotionPlan =
  | {
      readonly ok: true;
      readonly files: readonly { readonly path: string; readonly source: string }[];
      /** The NF the files print, holding the catalog records their markers name. */
      readonly modules: readonly NormNode[];
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

function refusedPlan(...diagnostics: ProgramDiagnostic[]): ProgramPromotionPlan {
  return Object.freeze({ ok: false as const, diagnostics: Object.freeze(diagnostics) });
}

/** A project-relative target of one specifier, or the specifier itself when it names no project file. */
function specifierTarget(
  fromPath: string,
  specifier: string,
  knownPaths: ReadonlySet<string>,
): string | null {
  if (!isProjectSpecifier(specifier)) return null;
  return specifier.endsWith(".css")
    ? resolveCssSpecifier(fromPath, specifier)
    : resolveSpecifier(fromPath, specifier, knownPaths);
}

/** Execution selection is checked separately; these inert NF statements only carry its spelling. */
function isExecutionDirectiveNode(node: NormNode): boolean {
  if (!ExprStmt.is(node)) return false;
  const expression = ExprStmt.expression(node);
  return (
    StrLit.is(expression) &&
    ["use interpreter", "use strict-profile", "use relaxed"].includes(StrLit.value(expression))
  );
}

/**
 * Add only the missing effective directives of `module`, printed as `source`, at the end of its
 * directive prologue (after `"use server"`).
 */
function materializeExecutionDirectives(
  source: string,
  end: number,
  module: NormNode,
  profile: "strict" | "relaxed",
): string {
  const present = new Set<string>();
  for (const statement of moduleStatements(module)) {
    const expression = ExprStmt.is(statement) ? ExprStmt.expression(statement) : undefined;
    if (expression === undefined || !StrLit.is(expression)) break;
    present.add(StrLit.value(expression));
  }
  const added = [
    "use interpreter",
    profile === "strict" ? "use strict-profile" : "use relaxed",
  ].filter((directive) => !present.has(directive));
  return added.length === 0
    ? source
    : `${source.slice(0, end)}\n${added.map((value) => `${JSON.stringify(value)};`).join("\n")}\n${source.slice(end)}`;
}

/**
 * The path-free normal form of one module: every non-import statement by node
 * id, every import statement by kind, names and target (the program's own
 * targets through `moved`), plus the import manifest.
 */
function modulePathFreeShape(
  file: NormFile,
  knownPaths: ReadonlySet<string>,
  moved: ReadonlyMap<string, string>,
): string {
  const target = (specifier: string): string => {
    const resolved = specifierTarget(file.path, specifier, knownPaths);
    return resolved === null ? `specifier:${specifier}` : `path:${moved.get(resolved) ?? resolved}`;
  };
  const importShape = (node: NormNode): unknown => {
    const imported = importTargetOf(node);
    if (imported === undefined) return undefined;
    const nodeTarget =
      imported.kind === "project"
        ? `project:${moved.get(imported.target) ?? imported.target}`
        : `${imported.kind}:${imported.target}`;
    if (ImportDecl.is(node)) {
      return {
        target: nodeTarget,
        typeOnly: ImportDecl.typeOnly(node),
        bindings: Array.from({ length: ImportDecl.bindingCount(node) }, (_, i) => [
          ImportDecl.bindingMode(node, i),
          ImportDecl.bindingImported(node, i),
          ImportDecl.bindingLocal(node, i),
        ]),
      };
    }
    if (NamespaceImportDecl.is(node)) {
      return {
        target: nodeTarget,
        mode: NamespaceImportDecl.mode(node),
        local: NamespaceImportDecl.local(node),
        members: NamespaceImportDecl.members(node),
      };
    }
    return SideEffectImport.is(node) ? { target: nodeTarget } : undefined;
  };
  const statement = (node: NormNode): unknown => {
    const shape = importShape(node);
    return shape === undefined
      ? node.id
      : {
          kind: node.kind,
          ...shape,
          exported: node.exported === true,
          defaultExport: node.defaultExport === true,
        };
  };
  return canonicalJson({
    kind: file.nf.kind,
    children: moduleStatements(file.nf)
      .filter((node) => !isExecutionDirectiveNode(node))
      .map(statement),
    imports: file.imports
      .map((binding) => ({
        target: target(binding.specifier),
        imported: binding.imported,
        local: binding.local,
      }))
      .sort((left, right) => canonicalBytewiseCompare(canonicalJson(left), canonicalJson(right))),
  });
}

/**
 * Promoted modules correspond to retained modules: each retained module has
 * a promoted module at its mapped path with the same path-free normal form.
 */
export function programPromotionCorrespondence(input: {
  readonly retained: readonly NormFile[];
  readonly retainedKnownPaths: ReadonlySet<string>;
  readonly promoted: readonly NormFile[];
  readonly promotedKnownPaths: ReadonlySet<string>;
  /** Retained path to promoted path. */
  readonly moved: ReadonlyMap<string, string>;
}): readonly ProgramDiagnostic[] {
  const identity = new Map<string, string>();
  const promoted = new Map(input.promoted.map((file) => [file.path, file]));
  const diagnostics: ProgramDiagnostic[] = [];
  for (const retained of input.retained) {
    const path = input.moved.get(retained.path);
    const candidate = path === undefined ? undefined : promoted.get(path);
    if (candidate === undefined) {
      diagnostics.push(correspondenceFault("module-missing", { modulePath: retained.path }));
      continue;
    }
    if (
      modulePathFreeShape(retained, input.retainedKnownPaths, input.moved) !==
      modulePathFreeShape(candidate, input.promotedKnownPaths, identity)
    ) {
      diagnostics.push(correspondenceFault("normal-form", { modulePath: candidate.path }));
    }
  }
  const expected = new Set(input.retained.map((file) => input.moved.get(file.path)));
  for (const file of input.promoted) {
    if (!expected.has(file.path))
      diagnostics.push(correspondenceFault("module-extra", { modulePath: file.path }));
  }
  return diagnostics;
}

/**
 * Print a retained revision's modules as application source under `targetRoot`.
 * Refusals: KST_PROGRAM_HISTORY_REQUEST_REFUSED for the request, NF normalization codes when the retained
 * source no longer normalizes against the snapshot, KST_ADMISSION_ARTIFACT_MISMATCH on a failed
 * correspondence or print fixpoint.
 */
export async function planProgramPromotion(
  input: ProgramPromotionPlanInput,
): Promise<ProgramPromotionPlan> {
  const at = {
    programId: input.programId,
    revisionId: input.revisionId,
    targetRoot: input.targetRoot,
  };
  if (!validTargetRoot(input.targetRoot))
    return refusedPlan(historyRefusal("invalid-target-root", at));
  const modules = input.material.modules;
  if (modules.length > PROGRAM_PROMOTION_MAX_FILES) {
    return refusedPlan(
      historyRefusal(
        "too-many-files",
        at,
        [],
        `: ${modules.length} modules, one accepted change carries at most ${PROGRAM_PROMOTION_MAX_FILES}`,
      ),
    );
  }
  const prefix = `${PROGRAM_SOURCE_ROOT}/${input.programId}/`;
  const moved = new Map<string, string>();
  for (const module of modules) {
    // The material codec keeps every module under this prefix.
    if (!module.path.startsWith(prefix))
      return refusedPlan(correspondenceFault("program-root", { modulePath: module.path }));
    const path = `${input.targetRoot}/${module.path.slice(prefix.length)}`;
    if (!isCanonicalProjectModulePath(path))
      return refusedPlan(historyRefusal("invalid-target-root", at, [path]));
    moved.set(module.path, path);
  }
  // A twin with the other extension occupies the path too: extensionless specifiers would become ambiguous.
  const occupied = [...moved.values()]
    .flatMap((path) => {
      const stem = path.replace(/\.tsx?$/u, "");
      return [`${stem}.ts`, `${stem}.tsx`].filter((candidate) =>
        input.snapshotPaths.has(candidate),
      );
    })
    .sort(canonicalBytewiseCompare);
  if (occupied.length > 0) return refusedPlan(historyRefusal("target-exists", at, occupied));

  const appPaths = input.appSource.map((file) => file.path);
  const oldPaths = new Set([...appPaths, ...moved.keys()]);
  const newPaths = new Set([...appPaths, ...moved.values()]);

  // The retained program as the snapshot's normalization sees it.
  const retainedNorm = await normalize(
    [
      ...input.appSource,
      ...modules.map((module) => ({ path: module.path, source: module.source })),
    ],
    input.catalogRecords,
    new Set(modules.map((module) => module.path)),
  );
  if ("refused" in retainedNorm) return refusedPlan(retainedNorm.refused);
  const retainedFiles = retainedNorm.files.filter((file) => moved.has(file.path));
  // Printed at their promoted paths, so each import names its target from there.
  const hoisted = hoistProgramInlineFunctions(retainedNorm, retainedFiles, moved, newPaths);
  if (!hoisted.ok)
    return "diagnostics" in hoisted
      ? refusedPlan(...hoisted.diagnostics.map(fromNf))
      : refusedPlan(correspondenceFault("normal-form", { modulePath: hoisted.modulePath }));
  const importTypes = importTypePromotionRefusals(retainedFiles);
  if (importTypes.length > 0) return refusedPlan(...importTypes);

  const profiles = new Map<string, "strict" | "relaxed">();
  const selectionDiagnostics: NfDiagnostic[] = [];
  const retainedNf = new Map(retainedFiles.map((file) => [file.path, file.nf]));
  for (const module of modules) {
    const read = executionDirectivesOfModuleV1(retainedNf.get(module.path)!, module.path);
    selectionDiagnostics.push(...read.diagnostics);
    const directives = read.directives;
    const selection = resolveModuleExecutionSelection({
      sourceOwner: "program",
      defaults: input.material.admissionConfiguration,
      directives,
      ...(input.material.programProfile === null
        ? {}
        : { programProfile: input.material.programProfile }),
    });
    if (!selection.ok)
      return refusedPlan(correspondenceFault("execution-directives", { modulePath: module.path }));
    const profile = selection.selection.interpreterProfile;
    for (const host of [
      input.material.sharedProfiles.client,
      input.material.sharedProfiles.server,
    ]) {
      if (host.modules.some((row) => row.modulePath === module.path && row.profile !== profile)) {
        return refusedPlan(
          correspondenceFault("execution-directives", { modulePath: module.path }),
        );
      }
    }
    profiles.set(module.path, profile);
  }
  if (selectionDiagnostics.length > 0) return refusedPlan(...selectionDiagnostics.map(fromNf));
  // A specifier naming no project module has no spelling at the new path.
  for (const module of modules) {
    for (const statement of moduleStatements(retainedNf.get(module.path)!)) {
      const target = importTargetOf(statement);
      if (target?.kind === "unresolved")
        return refusedPlan(
          correspondenceFault("unresolved", {
            modulePath: module.path,
            specifier: exactImportSpecifier(target, module.path),
          }),
        );
    }
  }
  const relocated = modules.map((module) => {
    const { source, prologueEnd } = hoisted.sources.get(module.path)!;
    return {
      path: moved.get(module.path)!,
      source: materializeExecutionDirectives(
        source,
        prologueEnd,
        retainedNf.get(module.path)!,
        profiles.get(module.path)!,
      ),
    };
  });
  const relocatedNorm = await normalize([...input.appSource, ...relocated], input.catalogRecords);
  if ("refused" in relocatedNorm) return refusedPlan(relocatedNorm.refused);
  const promotedPaths = new Set(moved.values());
  const relocatedFiles = relocatedNorm.files.filter((file) => promotedPaths.has(file.path));
  const printed = printProject(
    { ...relocatedNorm, files: relocatedFiles },
    projectPathSet(relocatedNorm.files),
  ).map((file) => Object.freeze({ path: file.path, source: file.text }));

  // Print fixpoint: the printed bytes re-normalize to the ids they were printed from.
  const printedNorm = await normalize([...input.appSource, ...printed], input.catalogRecords);
  if ("refused" in printedNorm) {
    return refusedPlan(correspondenceFault("print-refused", { code: printedNorm.refused.code }));
  }
  const relocatedIds = new Map(relocatedFiles.map((file) => [file.path, file.nf.id]));
  const printedFiles = printedNorm.files.filter((file) => promotedPaths.has(file.path));
  const faults: ProgramDiagnostic[] = [];
  for (const file of printedFiles) {
    if (relocatedIds.get(file.path) !== file.nf.id)
      faults.push(correspondenceFault("print-fixpoint", { modulePath: file.path }));
  }
  faults.push(
    ...programPromotionCorrespondence({
      retained: hoisted.expected,
      retainedKnownPaths: oldPaths,
      promoted: printedFiles,
      promotedKnownPaths: newPaths,
      moved,
    }),
  );

  // Every module carries its retained effective selection into the application owner.
  const scan: NfDiagnostic[] = [];
  const printedNf = new Map(printedFiles.map((file) => [file.path, file.nf]));
  for (const module of modules) {
    const path = moved.get(module.path)!;
    const before = executionDirectivesOfModuleV1(
      retainedNf.get(module.path)!,
      module.path,
    ).directives;
    const read = executionDirectivesOfModuleV1(printedNf.get(path)!, path);
    scan.push(...read.diagnostics);
    const after = read.directives;
    if (
      !after.forceNf ||
      after.forceEsm ||
      after.interpreterProfile !== profiles.get(module.path) ||
      before.serverDirective !== after.serverDirective ||
      before.clientDirective !== after.clientDirective
    ) {
      faults.push(correspondenceFault("execution-directives", { modulePath: path }));
    }
  }
  if (scan.length > 0) return refusedPlan(...scan.map(fromNf));
  if (faults.length > 0) return refusedPlan(...faults);
  return Object.freeze({
    ok: true as const,
    files: Object.freeze(
      [...printed].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
    ),
    modules: Object.freeze(printedFiles.map((file) => file.nf)),
  });
}

// ── Promotion submission ─────────────────────────────────────────────────────

export interface ProgramPromotionRequest {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  /** Canonical project directory the modules land under; never `karst-programs/`. */
  readonly targetRoot: string;
  readonly invocationId: ToolInvocationIdV1;
}

export type ProgramPromotionResult =
  | {
      /** A new accepted application revision holds the promoted modules. */
      readonly kind: "accepted";
      readonly snapshot: ProjectSnapshotV3;
      /**
       * The created modules; after a restart, those under the target root whose bytes the
       * revision changed (possibly none).
       */
      readonly promoted: readonly string[];
      readonly diagnostics: readonly unknown[];
      readonly delivery: FinalAuthoringDeliveryV1 | FinalAuthoringSupersededDeliveryV1;
    }
  | {
      readonly kind: "confirmation-required";
      readonly snapshot: ProjectSnapshotV3;
      readonly reasons: readonly string[];
      readonly diagnostics: readonly unknown[];
    }
  | {
      /**
       * Nothing was accepted. Gate diagnostics (KST_EXECUTION_PROFILE_UNSUPPORTED and the rest) arrive
       * exactly as the engine returned them.
       */
      readonly kind: "refused" | "held" | "stale" | "reconciling";
      readonly diagnostics: readonly [unknown, ...unknown[]];
    };

export interface ProgramPromotionPorts {
  readonly engine: Pick<FinalAuthoringInvocationEngineV1, "run">;
  /** Promotion stores the promoted text's catalog records here before submitting it. */
  readonly history: Pick<
    AcceptedProjectHistory,
    "loadAcceptedRevision" | "readCatalogRecords" | "writeCatalogRecords"
  >;
  /** Read-only: promotion never writes the program store. */
  readonly programs: Pick<ProgramService, "history" | "ended" | "catalogRecordReads">;
  readonly transport: ToolInvocationTransportV1;
}

type CreateUnit = Extract<
  SourceChangeV1["changes"][number],
  { readonly operation: "create-source-unit" }
>;

function systemFault(message: string, reason: string): unknown {
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message,
    repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
  });
}

function notAccepted(
  kind: "refused" | "held" | "stale" | "reconciling",
  diagnostics: readonly unknown[],
  fallback: () => unknown,
): ProgramPromotionResult {
  return Object.freeze({
    kind,
    diagnostics: Object.freeze(
      diagnostics.length === 0 ? [fallback()] : [...diagnostics],
    ) as readonly [unknown, ...unknown[]],
  });
}

function planRefusal(diagnostics: readonly ProgramDiagnostic[]): ProgramPromotionResult {
  return notAccepted(
    diagnostics.some((row) => row.fault === "system") ? "held" : "refused",
    diagnostics,
    () => systemFault("promotion plan refused without a diagnostic", "empty-refusal"),
  );
}

function terminalResult(value: FinalAuthoringInvocationTerminalV1): ProgramPromotionResult {
  if (value.kind === "accepted") {
    return Object.freeze({
      kind: "accepted" as const,
      snapshot: Object.freeze({
        revision: 3 as const,
        accepted: Object.freeze({
          acceptedRevisionId: value.accepted.acceptedRevisionId,
          acceptedRecordId: value.accepted.acceptedRecordId,
        }),
        head: value.accepted.head,
        derivationContextId: value.accepted.derivationAuthority.derivationContextId,
      }) as ProjectSnapshotV3,
      promoted: value.paths,
      diagnostics: Object.freeze([...value.diagnostics]),
      delivery: value.delivery,
    });
  }
  if (value.kind === "confirmation-required") {
    return Object.freeze({
      kind: "confirmation-required" as const,
      snapshot: value.snapshot,
      reasons: Object.freeze([...value.assessment.reasons]),
      diagnostics: Object.freeze([...value.assessment.diagnostics]),
    });
  }
  if (value.kind === "unchanged") {
    // A create-only change cannot settle unchanged.
    return notAccepted("held", [], () => systemFault("promotion settled unchanged", "unchanged"));
  }
  const kind = value.kind === "cancelled" ? "held" : value.kind;
  return notAccepted(kind, value.diagnostics, () =>
    systemFault(`promotion ended ${value.kind}`, value.kind),
  );
}

/** The internal restore and promotion port a ready project runtime exposes. */
export interface ProgramHistoryPort {
  restore(request: ProgramRestoreRequest): Promise<ProgramSubmissionResult>;
  promote(request: ProgramPromotionRequest): Promise<ProgramPromotionResult>;
}

/** A fresh invocation identity for one promotion request. */
export function mintProgramPromotionInvocationIdV1(): ToolInvocationIdV1 {
  return `ati1_b3:${randomToken(16, "hex")}`;
}

/**
 * Bind one caller transport to the shared engine for promotion. The engine looks the invocation up
 * in history and plans only for an id it has not committed; the plan stores the promoted text's
 * catalog records before it returns the change. The engine owns assessment, commit and delivery.
 */
export function createProgramPromotion(
  ports: ProgramPromotionPorts,
): (request: ProgramPromotionRequest) => Promise<ProgramPromotionResult> {
  async function plan(
    request: ProgramPromotionRequest,
    snapshot: ProjectSnapshotV3,
  ): Promise<FinalAuthoringPlanV1> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): FinalAuthoringPlanV1 => {
      const result = planRefusal(diagnostics);
      return Object.freeze({
        kind: result.kind === "held" ? "held" : "refused",
        diagnostics: (result as { diagnostics: readonly [unknown, ...unknown[]] }).diagnostics,
      });
    };
    const at = {
      programId: request.programId,
      revisionId: request.revisionId,
      targetRoot: request.targetRoot,
    };
    const history = await ports.programs.history(request.programId);
    const revision = history?.find((row) => row.revisionId === request.revisionId);
    if (revision === undefined) {
      // An ended ephemeral program: KST_PROGRAM_ENDED.
      const ended = history === null ? await ports.programs.ended(request.programId) : null;
      return refused([ended ?? historyRefusal("unknown-revision", at)]);
    }
    const loaded = await ports.history.loadAcceptedRevision(snapshot.accepted);
    if (loaded.kind !== "loaded")
      return Object.freeze({ kind: "held", diagnostics: loaded.diagnostics });
    const files = loaded.material.source.files;
    const appSource = files
      .filter((file) => file.kind === "module")
      .map((file) => Object.freeze({ path: file.path, source: UTF8_FATAL.decode(file.bytes) }));
    const planned = await planProgramPromotion({
      programId: request.programId,
      revisionId: request.revisionId,
      material: revision.material,
      targetRoot: request.targetRoot,
      snapshotPaths: new Set(files.map((file) => file.path)),
      appSource,
      catalogRecords: await programCatalogRecordResolverV1(
        ports.programs.catalogRecordReads(request.programId),
        revision.material.modules.map((module) => module.source),
        { reads: ports.history, texts: appSource.map((file) => file.source) },
      ),
    });
    if (!planned.ok) return refused(planned.diagnostics);
    // The program's records, as the printed NF holds them, enter the project store before the
    // change that names them is assessed.
    await writeProjectCatalogRecordsV1(ports.history, planned.modules);
    const changes = planned.files.map((file) =>
      Object.freeze({
        operation: "create-source-unit" as const,
        path: file.path,
        source: UTF8.encode(file.source),
      }),
    );
    return Object.freeze({
      kind: "changes",
      changes: Object.freeze(changes) as unknown as readonly [CreateUnit, ...CreateUnit[]],
    });
  }

  return async (request) =>
    terminalResult(
      await ports.engine.run({
        toolName: PROGRAM_PROMOTION_TOOL_NAME_V1,
        transport: ports.transport,
        invocationId: request.invocationId,
        requestBytes: UTF8.encode(
          canonicalJson({
            programId: request.programId,
            revisionId: request.revisionId,
            targetRoot: request.targetRoot,
          }),
        ),
        plan: (snapshot) => plan(request, snapshot),
        // Promotion creates only modules under its target root.
        requested: (path) => path.startsWith(`${request.targetRoot}/`),
      }),
    );
}
