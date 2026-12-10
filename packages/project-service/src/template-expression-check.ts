/**
 * Checker snippet path for template expression fills.
 *
 * A fill outside the template grammar, or any fill on a checker-only (opaque) slot, is checked by
 * the warm installed checker as a small synthesized module. Each fill becomes one function whose
 * parameters are the slot's scope bindings at their recorded types and whose body assigns the
 * fill to the slot type:
 *
 *   <prelude>
 *   function __karst_fill_0(currentUser: { id: string; name: string }, query: string): void {
 *     const __karst_slot: (row: { name: string }) => boolean = (
 *   (row) => row.name.includes(query)
 *     );
 *   }
 *
 * The checker owns its own verdict backend on the same installed checker authority as the gate
 * (`createInstalledCheckerVerdictBackendV1`). That backend starts in its own scratch
 * workdir with its own accepted/current state, so a snippet never reaches the gate's projection.
 * Each check creates one snippet document on an accepted empty basis, queries it, and abandons
 * the candidate, which deletes the document again. The checker keeps the verdict of its last
 * `KEPT_VERDICTS` completed checks by snippet text, so an equal snippet is not checked again.
 *
 * Compiler options are the gate's (`installed-checker-lsp-verdict.ts` `tsconfig()`), so a snippet
 * verdict predicts the verdict of the placed fill. The checker refuses to start unless the
 * options the grammar checker's semantics depend on hold (`strict`, with no strict-family flag
 * turned off). The backend drops implicit-any diagnostics as the gate does, so an unannotated
 * parameter of a function nested in a non-grammar fill is `any` in both.
 *
 * Opaque type text (for example `ProjectRow`, or `(Props)["key"]`) resolves in the template
 * module's type scope. The caller supplies that scope as `prelude`: the template module's type
 * imports and any props type text. Only installed packages and the project dialect resolve in
 * the snippet workdir today; resolving project-local type imports against the project's documents
 * is a later integration.
 */
import ts from "@typescript/typescript6";
import { buildCanonicalProjectSource, type CompleteCanonicalProjectSourceV1 } from "@karst/atlas";
import { sha256Hex } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createInstalledCheckerVerdictBackendV1,
  type InstalledCheckerAuthorityV1,
  type InstalledCheckerSourceManifestIdV1,
  type InstalledTypeCheckerV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledCheckerVerdictProofV1,
  type VerdictDiagnostic,
} from "@karst/ts-checker";
import { printTypeFact, type ExpressionSlotFact, type ScopeBindingFact } from "@karst/nf-core";
import type { ProcessLauncher, RuntimePaths } from "@karst/os";
import { nodeRuntimePaths } from "@karst/os/node";

/** One fill to check against its slot. */
export interface TemplateExpressionFillV1 {
  /** Slot name, echoed in refusals. */
  readonly slot: string;
  /** TSX source of exactly one expression (authored, or NF printed to TSX). */
  readonly source: string;
  readonly slotType: ExpressionSlotFact;
  /** Bindings visible at the slot; bindings with unwritten types are excluded upstream. */
  readonly scope: readonly ScopeBindingFact[];
}

export interface TemplateExpressionCheckRequestV1 {
  /**
   * Imports and declarations that opaque type text needs: the template module's type imports
   * and any props type text. Must type-check on its own; a diagnostic in it holds the request.
   */
  readonly prelude?: string;
  readonly fills: readonly TemplateExpressionFillV1[];
}

/** A checker diagnostic attributed to one fill; `at` is 1-based within the fill source when inside it. */
interface TemplateExpressionDiagnosticV1 {
  readonly tsCode: number;
  readonly message: string;
  readonly at?: Readonly<{ line: number; col: number }>;
  readonly expected?: string;
  readonly actual?: string;
}

export type TemplateExpressionFillResultV1 =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH";
      slot: string;
      /** The installed checker that judged the fill. */
      checker: InstalledTypeCheckerV1;
      diagnostics: readonly TemplateExpressionDiagnosticV1[];
      repair: Readonly<{
        id: "fix-template-fill";
        params: Readonly<{ slot: string; checker: InstalledTypeCheckerV1 }>;
      }>;
    }>
  | Readonly<{
      ok: false;
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH";
      slot: string;
      binding: string;
      diagnostics: readonly TemplateExpressionDiagnosticV1[];
      repair: Readonly<{
        id: "fix-template-fill";
        params: Readonly<{ slot: string; binding: string }>;
      }>;
    }>;

type TemplateExpressionCheckOutcomeV1 =
  | Readonly<{ kind: "checked"; results: readonly TemplateExpressionFillResultV1[] }>
  /** No verdict: the backend could not start or check, or the prelude does not type-check. */
  | Readonly<{ kind: "held"; diagnostics: readonly VerdictDiagnostic[] }>;

export interface TemplateExpressionCheckerV1 {
  check(request: TemplateExpressionCheckRequestV1): Promise<TemplateExpressionCheckOutcomeV1>;
  close(): Promise<void>;
}

/** Thrown for a malformed request (caller defect), never for an ill-typed fill. */
export class TemplateExpressionRequestError extends TypeError {
  constructor(message: string) {
    super(`template expression check: ${message}`);
    this.name = "TemplateExpressionRequestError";
  }
}

const BASIS_PATH = "template-checks/basis.ts";
const BASIS_SOURCE = "export {};\n";
const SNIPPET_PATH = "template-checks/fills.tsx";
const RESERVED_PREFIX = "__karst_";
/** Snippet verdicts one checker keeps, least recently used first out. */
const KEPT_VERDICTS = 32;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
/** `Cannot find name 'x'.` and `Cannot find name 'x'. Did you mean 'y'?` */
const UNRESOLVED_NAME_CODES: ReadonlySet<number> = new Set([2304, 2552]);
const STRICT_FAMILY = [
  "noImplicitAny",
  "noImplicitThis",
  "strictNullChecks",
  "strictFunctionTypes",
  "strictBindCallApply",
  "strictPropertyInitialization",
  "alwaysStrict",
  "useUnknownInCatchVariables",
] as const;

const sha256 = (text: string): `sha256:${string}` => `sha256:${sha256Hex(text)}`;

const encoder = new TextEncoder();

/**
 * Source manifest id of the snippet workdir's complete roster: the accepted
 * basis module, plus the fill snippet for a candidate.
 */
async function templateExpressionSourceManifestIdV1(
  snippetSource?: string,
): Promise<InstalledCheckerSourceManifestIdV1> {
  const files: CompleteCanonicalProjectSourceV1["files"][number][] = [
    { path: BASIS_PATH, kind: "module", bytes: encoder.encode(BASIS_SOURCE) },
  ];
  if (snippetSource !== undefined) {
    files.push({ path: SNIPPET_PATH, kind: "module", bytes: encoder.encode(snippetSource) });
  }
  return (await buildCanonicalProjectSource({ revision: 1, files })).manifest.manifestId;
}

const EXPRESSION_PREFIX = "const __karst_value = (";

/** The source is exactly one expression, so it cannot close the snippet's wrapper. */
function requireOneExpression(source: string): string {
  const trimmed = source.trim();
  const file = ts.createSourceFile(
    "fill.tsx",
    `${EXPRESSION_PREFIX}${trimmed});`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const parseDiagnostics = (
    file as ts.SourceFile & { readonly parseDiagnostics: readonly ts.Diagnostic[] }
  ).parseDiagnostics;
  const statement = file.statements[0];
  const declarations =
    statement !== undefined && ts.isVariableStatement(statement)
      ? statement.declarationList.declarations
      : undefined;
  const initializer = declarations?.length === 1 ? declarations[0]!.initializer : undefined;
  if (
    parseDiagnostics.length > 0 ||
    file.statements.length !== 1 ||
    initializer === undefined ||
    !ts.isParenthesizedExpression(initializer) ||
    initializer.getStart(file) !== EXPRESSION_PREFIX.length - 1 ||
    initializer.end !== EXPRESSION_PREFIX.length + trimmed.length + 1
  ) {
    throw new TemplateExpressionRequestError("fill source is not exactly one expression");
  }
  return trimmed;
}

function requireName(name: string, what: string): void {
  if (!IDENTIFIER.test(name) || name.startsWith(RESERVED_PREFIX)) {
    throw new TemplateExpressionRequestError(`${what} '${name}' is not a usable identifier`);
  }
}

/** Parameter text; an optional fact is an optional parameter. */
const paramText = (binding: ScopeBindingFact): string =>
  binding.type.kind === "optional"
    ? `${binding.name}?: ${printTypeFact(binding.type.inner)}`
    : `${binding.name}: ${printTypeFact(binding.type)}`;

/** TypeScript text of an expression slot's type: its result, or an arrow type over its parameters. */
export function templateSlotTypeTextV1(slot: ExpressionSlotFact): string {
  const result = printTypeFact(slot.result);
  if (slot.params.length === 0) return result;
  return `(${slot.params.map(paramText).join(", ")}) => ${result}`;
}

interface FillSpan {
  /** 1-based line range of the fill's function, inclusive. */
  readonly first: number;
  readonly last: number;
  /** 1-based line of the fill's first source line. */
  readonly fillLine: number;
  readonly fillLines: number;
}

/** Synthesize one snippet module for every fill; returns the per-fill line spans. */
export function synthesizeTemplateExpressionSnippetV1(
  request: TemplateExpressionCheckRequestV1,
): Readonly<{ source: string; preludeLines: number; spans: readonly FillSpan[] }> {
  const prelude =
    request.prelude === undefined || request.prelude.trim() === ""
      ? ""
      : `${request.prelude.replace(/\s+$/u, "")}\n`;
  const lines: string[] = prelude === "" ? [] : prelude.slice(0, -1).split("\n");
  const preludeLines = lines.length;
  const spans: FillSpan[] = [];
  request.fills.forEach((fill, index) => {
    const source = requireOneExpression(fill.source);
    const names = new Set<string>();
    for (const binding of fill.scope) {
      requireName(binding.name, "scope binding");
      if (names.has(binding.name))
        throw new TemplateExpressionRequestError(`scope binding '${binding.name}' repeats`);
      names.add(binding.name);
    }
    for (const param of fill.slotType.params) requireName(param.name, "slot parameter");
    const first = lines.length + 1;
    lines.push(`function __karst_fill_${index}(${fill.scope.map(paramText).join(", ")}): void {`);
    lines.push(`  const __karst_slot: ${templateSlotTypeTextV1(fill.slotType)} = (`);
    const fillLine = lines.length + 1;
    const fillLines = source.split("\n");
    lines.push(...fillLines);
    lines.push("  );");
    lines.push("}");
    spans.push({ first, last: lines.length, fillLine, fillLines: fillLines.length });
  });
  return { source: `${lines.join("\n")}\n`, preludeLines, spans };
}

function attribute(diagnostic: VerdictDiagnostic, span: FillSpan): TemplateExpressionDiagnosticV1 {
  const line = diagnostic.line!;
  const inside = line >= span.fillLine && line < span.fillLine + span.fillLines;
  return Object.freeze({
    tsCode: diagnostic.tsCode,
    message: diagnostic.message,
    ...(inside
      ? { at: Object.freeze({ line: line - span.fillLine + 1, col: diagnostic.col! }) }
      : {}),
    ...("expected" in diagnostic && diagnostic.expected !== undefined
      ? { expected: diagnostic.expected }
      : {}),
    ...("actual" in diagnostic && diagnostic.actual !== undefined
      ? { actual: diagnostic.actual }
      : {}),
  });
}

function refusal(
  slot: string,
  diagnostics: readonly TemplateExpressionDiagnosticV1[],
  checker: InstalledTypeCheckerV1,
): TemplateExpressionFillResultV1 {
  // Source order inside the fill, then slot-level diagnostics (the assignment to the slot type).
  // The first diagnostic picks the code, as the grammar checker reports its first finding.
  const frozen = Object.freeze(
    [...diagnostics].sort((left, right) =>
      left.at === undefined || right.at === undefined
        ? Number(left.at === undefined) - Number(right.at === undefined)
        : left.at.line - right.at.line || left.at.col - right.at.col,
    ),
  );
  const first = frozen[0]!;
  const binding =
    first.at !== undefined && UNRESOLVED_NAME_CODES.has(first.tsCode)
      ? /^Cannot find name '([^']+)'/u.exec(first.message)?.[1]
      : undefined;
  if (binding !== undefined) {
    return Object.freeze({
      ok: false,
      code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot,
      binding,
      diagnostics: frozen,
      repair: Object.freeze({ id: "fix-template-fill", params: Object.freeze({ slot, binding }) }),
    });
  }
  return Object.freeze({
    ok: false,
    code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    slot,
    checker,
    diagnostics: frozen,
    repair: Object.freeze({ id: "fix-template-fill", params: Object.freeze({ slot, checker }) }),
  });
}

function systemHeld(message: string): TemplateExpressionCheckOutcomeV1 {
  return Object.freeze({
    kind: "held",
    diagnostics: Object.freeze([
      Object.freeze({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system",
        tsCode: 0,
        message,
        repair: Object.freeze({
          id: "fix-verdict-lane-config",
          params: Object.freeze({ tsCode: 0 }),
        }),
      } satisfies VerdictDiagnostic),
    ]),
  });
}

/** The gate's options must keep the semantics the grammar checker mirrors. */
function requirePinnedOptions(workdir: string): void {
  const config = JSON.parse(readFileSync(join(workdir, "tsconfig.json"), "utf8")) as {
    readonly compilerOptions?: Readonly<Record<string, unknown>>;
  };
  const options = config.compilerOptions ?? {};
  const off = STRICT_FAMILY.filter((flag) => options[flag] === false);
  if (options.strict !== true || off.length > 0 || options.exactOptionalPropertyTypes === true) {
    throw new Error(
      `snippet compiler options drifted from the grammar checker's assumptions: ${JSON.stringify(options)}`,
    );
  }
}

interface Warm {
  readonly backend: InstalledCheckerVerdictBackendV1;
  readonly basis: InstalledCheckerVerdictProofV1;
}

/** The installed checker authority snippet backends start on, with its identity. */
export type TemplateExpressionLaunchV1 = Readonly<{
  authority: InstalledCheckerAuthorityV1;
  authorityId: `b3:${string}`;
}>;

/**
 * Snippet checker bound to one installed checker authority. The backend starts on the first check and
 * stays warm until `close`; a held backend is dropped and the next check starts a fresh one.
 * Checks run one at a time.
 */
export function createTemplateExpressionCheckerV1(
  launch: TemplateExpressionLaunchV1,
  /** `checker` is the launch authority's checker; it labels a type mismatch (KST_TEMPLATE_FILL_TYPE_MISMATCH). */
  options: Readonly<{
    checker: InstalledTypeCheckerV1;
    paths?: RuntimePaths;
    launcher?: ProcessLauncher;
  }>,
): TemplateExpressionCheckerV1 {
  const basePaths = options.paths ?? nodeRuntimePaths;
  let warm: Warm | undefined;
  let closed = false;
  let queue: Promise<unknown> = Promise.resolve();
  /**
   * Verdict diagnostics of completed checks, by snippet text. The text is the whole varying input:
   * the basis document and compiler options are fixed per backend (`BASIS_SOURCE`,
   * `requirePinnedOptions`), the authority per checker, and `drop` clears the store with the
   * backend. Only a check that returned `checked` is kept.
   */
  const kept = new Map<string, readonly VerdictDiagnostic[]>();

  const drop = async (): Promise<void> => {
    const prior = warm;
    warm = undefined;
    kept.clear();
    if (prior !== undefined && !prior.backend.closed) await prior.backend.close();
  };

  const start = async (): Promise<Warm | TemplateExpressionCheckOutcomeV1> => {
    let workdir: string | undefined;
    const paths: RuntimePaths = {
      homeDirectory: () => basePaths.homeDirectory(),
      scratchDirectory: (prefix) => (workdir = basePaths.scratchDirectory(prefix)),
    };
    const created = await createInstalledCheckerVerdictBackendV1(
      launch.authority,
      paths,
      options.launcher,
    );
    if (created.kind === "held")
      return Object.freeze({ kind: "held", diagnostics: created.diagnostics });
    const backend = created.backend;
    const fail = async (
      outcome: TemplateExpressionCheckOutcomeV1,
    ): Promise<TemplateExpressionCheckOutcomeV1> => {
      if (!backend.closed) await backend.close();
      return outcome;
    };
    try {
      if (workdir === undefined) throw new Error("snippet backend workdir was not observed");
      requirePinnedOptions(workdir);
      const opened = await backend.open({
        sourceManifestId: await templateExpressionSourceManifestIdV1(),
        documents: [
          {
            path: BASIS_PATH,
            source: BASIS_SOURCE,
            sourceSha256: sha256(BASIS_SOURCE),
            componentTargets: [],
          },
        ],
      });
      if (opened.kind === "held")
        return fail(Object.freeze({ kind: "held", diagnostics: opened.diagnostics }));
      if (!opened.verdict.ok)
        return fail(Object.freeze({ kind: "held", diagnostics: opened.verdict.diagnostics }));
      const settled = await backend.settle(opened.candidate, "accepted");
      if (settled.kind === "held")
        return fail(Object.freeze({ kind: "held", diagnostics: settled.diagnostics }));
      return { backend, basis: opened.candidate };
    } catch (error) {
      return fail(systemHeld(error instanceof Error ? error.message : String(error)));
    }
  };

  const run = async (
    request: TemplateExpressionCheckRequestV1,
  ): Promise<TemplateExpressionCheckOutcomeV1> => {
    if (closed) throw new TemplateExpressionRequestError("checker is closed");
    if (request.fills.length === 0)
      return Object.freeze({ kind: "checked", results: Object.freeze([]) });
    const snippet = synthesizeTemplateExpressionSnippetV1(request);
    // Kept verdicts live with the backend that produced them.
    if (warm !== undefined && warm.backend.closed) {
      warm = undefined;
      kept.clear();
    }
    const reused = kept.get(snippet.source);
    if (reused !== undefined) {
      kept.delete(snippet.source);
      kept.set(snippet.source, reused);
      workCount("project-service.template-expression-check.reused");
      return verdictOutcome(request, snippet.spans, reused);
    }
    if (warm === undefined) {
      const started = await start();
      if (!("backend" in started)) return started;
      warm = started;
    }
    const { backend, basis } = warm;
    workCount("project-service.template-expression-check.checked");
    const prepared = await backend.prepare({
      basis,
      sourceManifestId: await templateExpressionSourceManifestIdV1(snippet.source),
      changes: [
        {
          kind: "created",
          path: SNIPPET_PATH,
          source: snippet.source,
          sourceSha256: sha256(snippet.source),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: [SNIPPET_PATH] },
    });
    if (prepared.kind === "held") {
      await drop();
      return Object.freeze({ kind: "held", diagnostics: prepared.diagnostics });
    }
    const settled = await backend.settle(prepared.candidate, "abandoned");
    // The verdict came from a complete diagnostic query; a failed rollback only retires the backend.
    if (settled.kind === "held") await drop();
    const outcome = verdictOutcome(request, snippet.spans, prepared.verdict.diagnostics);
    if (outcome.kind === "checked" && settled.kind !== "held") {
      kept.set(snippet.source, prepared.verdict.diagnostics);
      if (kept.size > KEPT_VERDICTS) kept.delete(kept.keys().next().value!);
    }
    return outcome;
  };

  /** Attribute a snippet verdict's diagnostics to the request's fills. */
  const verdictOutcome = (
    request: TemplateExpressionCheckRequestV1,
    spans: readonly FillSpan[],
    verdict: readonly VerdictDiagnostic[],
  ): TemplateExpressionCheckOutcomeV1 => {
    const byFill = spans.map((): TemplateExpressionDiagnosticV1[] => []);
    const unattributed: VerdictDiagnostic[] = [];
    for (const diagnostic of verdict) {
      const line = diagnostic.line;
      const index =
        diagnostic.fault !== "user" || line === undefined || diagnostic.col === undefined
          ? -1
          : spans.findIndex((span) => line >= span.first && line <= span.last);
      if (index < 0) unattributed.push(diagnostic);
      else byFill[index]!.push(attribute(diagnostic, spans[index]!));
    }
    // Prelude or system diagnostics leave no verdict for any fill.
    if (unattributed.length > 0)
      return Object.freeze({ kind: "held", diagnostics: Object.freeze(unattributed) });
    return Object.freeze({
      kind: "checked",
      results: Object.freeze(
        byFill.map((diagnostics, index) =>
          diagnostics.length === 0
            ? Object.freeze({ ok: true as const })
            : refusal(request.fills[index]!.slot, diagnostics, options.checker),
        ),
      ),
    });
  };

  return Object.freeze({
    check(request: TemplateExpressionCheckRequestV1) {
      const result = queue.then(() => run(request));
      queue = result.catch(() => undefined);
      return result;
    },
    async close() {
      closed = true;
      await queue;
      await drop();
    },
  });
}
