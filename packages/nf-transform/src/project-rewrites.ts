import ts from "@typescript/typescript6";
import { workCount } from "@karst/crypto/work";
import { SOLID_CONTROL_SPECIFIERS } from "@karst/atlas";
import { isProjectSpecifier, PLATFORM_CONTROLS } from "@karst/nf-core";

import type { ImportBinding } from "./normalize";
import { classNameAttributeNameSpans } from "./class-attribute-alias";
import { NormalizeError } from "./proto";
import { sourceScanOf } from "./source-scan";

export type ProjectImportRewriteSource = "project-export" | "solid-known" | "catalog-known";

/** One deterministic source repair applied while constructing project normal form. */
export type ProjectRewrite =
  | Readonly<{
      kind: "attribute-alias";
      rule: "className-to-class";
      path: string;
      occurrences: number;
    }>
  | Readonly<{
      kind: "import";
      rule: "missing-import";
      path: string;
      source: ProjectImportRewriteSource;
      binding: Readonly<ImportBinding>;
    }>;

export interface PreparseRewritePlan {
  readonly rewrites: readonly ProjectRewrite[];
}

export interface KnownImportRewritePlan {
  readonly binding: ImportBinding;
  readonly source: Extract<ProjectImportRewriteSource, "solid-known" | "catalog-known">;
}

interface KnownImportAmbiguity {
  readonly name: string;
  readonly providers: readonly string[];
}

export interface KnownImportRewriteDecision {
  readonly plans: readonly KnownImportRewritePlan[];
  readonly ambiguities: readonly KnownImportAmbiguity[];
}

export interface SourceBindingIndex {
  readonly isValueBound: (identifier: ts.Identifier) => boolean;
  readonly valueImport: (identifier: ts.Identifier) => ImportBinding | undefined;
}

interface PreparseRewriteContext {
  readonly allowSolidImports: boolean;
  readonly bindings: SourceBindingIndex;
}

interface SourceRewriteRule {
  readonly apply: (
    path: string,
    sourceFile: ts.SourceFile,
    context: PreparseRewriteContext,
  ) => PreparseRewritePlan;
}

const EMPTY_PREPARSE_PLAN: PreparseRewritePlan = Object.freeze({
  rewrites: Object.freeze([]),
});

const classNameAliasRule: SourceRewriteRule = {
  apply(path, sourceFile) {
    const occurrences = classNameAttributeNameSpans(sourceFile).length;
    if (occurrences === 0) return EMPTY_PREPARSE_PLAN;
    return Object.freeze({
      rewrites: Object.freeze([
        Object.freeze({
          kind: "attribute-alias" as const,
          rule: "className-to-class" as const,
          path,
          occurrences,
        }),
      ]),
    });
  },
};

// Fixed order is part of determinism. New rules join this private roster; callers
// cannot select or reorder normalization behavior.
const SOURCE_REWRITE_RULES: readonly SourceRewriteRule[] = Object.freeze([classNameAliasRule]);

export function planPreparseRewrites(
  path: string,
  sourceFile: ts.SourceFile,
  context: PreparseRewriteContext,
): PreparseRewritePlan {
  const rewrites: ProjectRewrite[] = [];
  for (const rule of SOURCE_REWRITE_RULES)
    rewrites.push(...rule.apply(path, sourceFile, context).rewrites);
  return Object.freeze({ rewrites: Object.freeze(rewrites) });
}

function isValueImportDeclaration(node: ts.Declaration): boolean {
  if (ts.isImportClause(node)) return node.isTypeOnly !== true;
  if (ts.isNamespaceImport(node)) return node.parent.isTypeOnly !== true;
  if (ts.isImportSpecifier(node)) {
    return node.isTypeOnly !== true && node.parent.parent.isTypeOnly !== true;
  }
  if (ts.isImportEqualsDeclaration(node)) return node.isTypeOnly !== true;
  return false;
}

/**
 * Names the checker resolves with no declaration in the module (`noLib`, one file): its own
 * `undefined` and `globalThis`, and a function's implicit `arguments`.
 */
const CHECKER_INTRINSIC_NAMES: ReadonlySet<string> = new Set([
  "undefined",
  "globalThis",
  "arguments",
]);

/** Whether `identifier` reads a binding by name: not a declared, member, label or type name. */
function isPlainReference(identifier: ts.Identifier): boolean {
  const parent = identifier.parent as ts.Node & {
    readonly name?: ts.Node;
    readonly propertyName?: ts.Node;
    readonly label?: ts.Node;
  };
  if (parent === undefined) return false;
  if (parent.name === identifier || parent.propertyName === identifier) return false;
  if (parent.label === identifier) return false;
  return !(
    ts.isQualifiedName(parent) ||
    ts.isTypeReferenceNode(parent) ||
    ts.isExpressionWithTypeArguments(parent) ||
    ts.isTypeQueryNode(parent) ||
    ts.isImportTypeNode(parent)
  );
}

/**
 * The declaration `identifier` resolves to when the module's declared names decide it: `null`
 * when nothing declares it, `undefined` when only the checker can tell. With `noLib` and one
 * file, the checker resolves a name only to a declaration of it in the module, so a name declared
 * nowhere is unbound and a name declared once at module scope resolves to that declaration from
 * every position.
 */
function declaredResolution(identifier: ts.Identifier): ts.Declaration | null | undefined {
  if (!isPlainReference(identifier) || CHECKER_INTRINSIC_NAMES.has(identifier.text))
    return undefined;
  const entry = sourceScanOf(identifier.getSourceFile()).declaredNames.get(identifier.text);
  if (entry === undefined) return null;
  return entry.count === 1 ? entry.moduleDeclaration : undefined;
}

/**
 * `valueImport` from the module's declared names: `null` when no import specifier or namespace
 * import declares the name, so it resolves to no import from any position; the import when it is
 * the name's only declaration; `undefined` when only the checker can tell.
 */
function declaredImport(identifier: ts.Identifier): ts.Declaration | null | undefined {
  if (!isPlainReference(identifier)) return undefined;
  const entry = sourceScanOf(identifier.getSourceFile()).declaredNames.get(identifier.text);
  if (entry === undefined || !entry.imported) return null;
  return entry.count === 1 ? entry.moduleDeclaration : undefined;
}

/** Whether a symbol with these declarations is a value, as `isValueBound` asks the checker. */
function isValueDeclaration(declaration: ts.Declaration): boolean {
  return (
    ts.isVariableDeclaration(declaration) ||
    ts.isBindingElement(declaration) ||
    ts.isFunctionDeclaration(declaration) ||
    ts.isClassDeclaration(declaration) ||
    ts.isEnumDeclaration(declaration) ||
    isValueImportDeclaration(declaration)
  );
}

/** The import binding of a symbol's single declaration, as `valueImport` reads it. */
function importBindingOf(declaration: ts.Declaration): ImportBinding | undefined {
  if (ts.isNamespaceImport(declaration)) {
    const clause = declaration.parent;
    const importDeclaration = clause.parent;
    if (
      clause.isTypeOnly ||
      !ts.isImportDeclaration(importDeclaration) ||
      !ts.isStringLiteral(importDeclaration.moduleSpecifier)
    )
      return undefined;
    return Object.freeze({
      local: declaration.name.text,
      imported: "*",
      specifier: importDeclaration.moduleSpecifier.text,
    });
  }
  if (
    !ts.isImportSpecifier(declaration) ||
    declaration.isTypeOnly ||
    declaration.parent.parent.isTypeOnly
  )
    return undefined;
  const importDeclaration = declaration.parent.parent.parent;
  if (
    !ts.isImportDeclaration(importDeclaration) ||
    !ts.isStringLiteral(importDeclaration.moduleSpecifier)
  )
    return undefined;
  return Object.freeze({
    local: declaration.name.text,
    imported: (declaration.propertyName ?? declaration.name).text,
    specifier: importDeclaration.moduleSpecifier.text,
  });
}

/**
 * Bind each already depth-guarded source tree on demand; no source is reparsed. A name the
 * module's declared names decide resolves without a checker; the first other query builds the
 * module's checker (a `Program` over the module alone).
 */
export function createSourceBindingIndex(
  sourceFiles: readonly ts.SourceFile[],
): SourceBindingIndex {
  const admitted = new Set(sourceFiles);
  const checkers = new WeakMap<ts.SourceFile, ts.TypeChecker>();
  const compilerOptions: ts.CompilerOptions = {
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    noLib: true,
    noResolve: true,
    target: ts.ScriptTarget.Latest,
  };
  const checkerFor = (sourceFile: ts.SourceFile): ts.TypeChecker => {
    const prior = checkers.get(sourceFile);
    if (prior !== undefined) return prior;
    workCount("nf.source-bindings.checkers");
    const base = ts.createCompilerHost(compilerOptions, true);
    const host: ts.CompilerHost = {
      ...base,
      fileExists: (fileName) => fileName === sourceFile.fileName,
      getSourceFile: (fileName) => (fileName === sourceFile.fileName ? sourceFile : undefined),
      readFile: (fileName) => (fileName === sourceFile.fileName ? sourceFile.text : undefined),
      // This index asks about local bindings, not installed module exports. The
      // host admits only this tree; searching disk directories cannot add a file.
      directoryExists: () => false,
      getDirectories: () => [],
      writeFile: () => {},
    };
    const checker = ts
      .createProgram({
        rootNames: [sourceFile.fileName],
        options: compilerOptions,
        host,
      })
      .getTypeChecker();
    checkers.set(sourceFile, checker);
    return checker;
  };
  return Object.freeze({
    isValueBound(identifier: ts.Identifier): boolean {
      const sourceFile = identifier.getSourceFile();
      if (!admitted.has(sourceFile)) return false;
      const declared = declaredResolution(identifier);
      if (declared !== undefined) return declared !== null && isValueDeclaration(declared);
      const symbol = checkerFor(sourceFile).getSymbolAtLocation(identifier);
      if (symbol === undefined) return false;
      if ((symbol.flags & ts.SymbolFlags.Value) !== 0) return true;
      return (symbol.declarations ?? []).some(isValueImportDeclaration);
    },
    valueImport(identifier: ts.Identifier): ImportBinding | undefined {
      const sourceFile = identifier.getSourceFile();
      if (!admitted.has(sourceFile)) return undefined;
      const declared = declaredImport(identifier);
      if (declared !== undefined) return declared === null ? undefined : importBindingOf(declared);
      const declarations =
        checkerFor(sourceFile).getSymbolAtLocation(identifier)?.declarations ?? [];
      if (declarations.length !== 1) return undefined;
      return importBindingOf(declarations[0]!);
    },
  });
}

/** Exact unbound identifier tags; local bindings in unrelated scopes do not suppress repair. */
export function collectUnboundComponentTags(
  sourceFile: ts.SourceFile,
  bindings: SourceBindingIndex,
): readonly string[] {
  const tags = new Set<string>();
  for (const tag of sourceScanOf(sourceFile).componentTags) {
    if (!bindings.isValueBound(tag)) tags.add(tag.text);
  }
  return Object.freeze([...tags].sort());
}

/** Hydration-island controls. Island hydration is not supported, so a head naming one refuses. */
const SOLID_HYDRATION_ISLAND_EXPORTS: ReadonlySet<string> = new Set([
  "NoHydration",
  "Hydration",
  "HydrationScript",
]);

/** Identifier segments of a JSX head, independent of source whitespace and escapes. */
export function jsxHeadPath(name: ts.JsxTagNameExpression): readonly string[] | undefined {
  if (ts.isIdentifier(name)) return [name.text];
  if (!ts.isPropertyAccessExpression(name)) return undefined;
  const root = jsxHeadPath(name.expression as ts.JsxTagNameExpression);
  return root === undefined ? undefined : [...root, name.name.text];
}

/**
 * A JSX head naming a hydration-island control imported from `solid-js` or `@solidjs/web`
 * refuses with KST_UNSUPPORTED_SOURCE_FORM: island hydration is not supported. `path` is the head's identifier
 * segments; `imports` maps each top-level import local to its imported name (`*` for a
 * namespace) and specifier.
 */
export function refuseHydrationIslandHead(
  sourceFile: ts.SourceFile,
  tag: ts.JsxTagNameExpression,
  path: readonly string[],
  imports: ReadonlyMap<string, Readonly<{ imported: string; specifier: string }>>,
): void {
  const binding = imports.get(path[0]!);
  if (binding === undefined || !SOLID_CONTROL_SPECIFIERS.has(binding.specifier)) return;
  const imported = binding.imported === "*" ? path[1] : binding.imported;
  if (imported === undefined || !SOLID_HYDRATION_ISLAND_EXPORTS.has(imported)) return;
  const start = tag.getStart(sourceFile);
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
  throw new NormalizeError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    `<${tag.getText(sourceFile)}> names ${imported} from ${JSON.stringify(binding.specifier)}; ` +
      "hydration islands are not supported, so remove it and render its children directly",
    {
      id: "fix-parse-error",
      params: {
        candidateStart: start,
        candidateEnd: tag.end,
        candidateLine: line + 1,
        candidateColumn: character + 1,
      },
    },
  );
}

/** Ordinary Solid exports whose unbound value use cannot change a Karst declaration form. */
const KNOWN_SOLID_VALUE_EXPORTS: ReadonlySet<string> = new Set([
  "batch",
  "children",
  "createContext",
  "createDeferred",
  "createMemo",
  "createRoot",
  "createSelector",
  "createSignal",
  "getOwner",
  "onCleanup",
  "onMount",
  "runWithOwner",
  "untrack",
  "useContext",
]);

type KnownImportRewriteInput = Readonly<{
  readonly freeReferences: readonly string[];
  readonly componentTags: readonly string[];
  readonly boundNames: ReadonlySet<string>;
  /** Names some project module exports: a project export claims its name over a known package. */
  readonly projectExportNames: ReadonlySet<string>;
  readonly allowSolidImports: boolean;
  readonly catalogMembership?: ReadonlySet<string>;
}>;

export function decideKnownImportRewrites(
  input: KnownImportRewriteInput,
): KnownImportRewriteDecision {
  const candidates = new Map<string, Map<string, KnownImportRewritePlan["source"]>>();
  const offer = (
    name: string,
    specifier: string,
    source: KnownImportRewritePlan["source"],
  ): void => {
    if (input.boundNames.has(name) || input.projectExportNames.has(name)) return;
    const bySpecifier = candidates.get(name) ?? new Map();
    bySpecifier.set(specifier, source);
    candidates.set(name, bySpecifier);
  };

  for (const name of [...new Set(input.componentTags)].sort()) {
    // A platform tag renders Solid's control; any other import of its name refuses KST_RESERVED_BINDING_NAME.
    if (PLATFORM_CONTROLS.has(name)) {
      if (input.allowSolidImports) offer(name, "solid-js", "solid-known");
      continue;
    }
    if (input.catalogMembership?.has(name) === true) {
      offer(name, "karst/catalog", "catalog-known");
    }
  }
  for (const name of [...new Set(input.freeReferences)].sort()) {
    if (input.allowSolidImports && KNOWN_SOLID_VALUE_EXPORTS.has(name)) {
      offer(name, "solid-js", "solid-known");
    }
    if (input.catalogMembership?.has(name) === true) {
      offer(name, "karst/catalog", "catalog-known");
    }
  }

  const plans: KnownImportRewritePlan[] = [];
  const ambiguities: KnownImportAmbiguity[] = [];
  for (const name of [...candidates.keys()].sort()) {
    const providers = candidates.get(name)!;
    // More than one exact provider is ambiguous. Report it separately so
    // project admission can ask the author to select the intended import.
    if (providers.size !== 1) {
      ambiguities.push(
        Object.freeze({
          name,
          providers: Object.freeze([...providers.keys()].sort()),
        }),
      );
      continue;
    }
    const [[specifier, source]] = providers;
    plans.push(
      Object.freeze({
        binding: Object.freeze({ local: name, imported: name, specifier }),
        source,
      }),
    );
  }
  return Object.freeze({
    plans: Object.freeze(plans),
    ambiguities: Object.freeze(ambiguities),
  });
}

export function planKnownImportRewrites(
  input: KnownImportRewriteInput,
): readonly KnownImportRewritePlan[] {
  return decideKnownImportRewrites(input).plans;
}

export function importRewrite(
  path: string,
  source: ProjectImportRewriteSource,
  binding: ImportBinding,
): ProjectRewrite {
  return Object.freeze({
    kind: "import",
    rule: "missing-import",
    path,
    source,
    binding: Object.freeze({ ...binding }),
  });
}

export function canonicalRewriteOrder(
  rewrites: readonly ProjectRewrite[],
): readonly ProjectRewrite[] {
  const key = (rewrite: ProjectRewrite): string =>
    rewrite.kind === "attribute-alias"
      ? `${rewrite.path}\0${rewrite.rule}`
      : `${rewrite.path}\0${rewrite.rule}\0${rewrite.binding.specifier}\0${rewrite.binding.imported}\0${rewrite.binding.local}`;
  return Object.freeze(
    [...rewrites].sort((left, right) => {
      const leftKey = key(left);
      const rightKey = key(right);
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    }),
  );
}

/** One replacement of `source.slice(start, end)` by `text`, in UTF-16 offsets. */
export interface ProjectRewriteSourceEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * The enabled repairs of one file as span edits over the agent's
 * source. Each supplied provider becomes one inserted `import` statement after
 * the last top-level import (at file start, after a BOM and directive prologue,
 * when there is none); each JSX `className` attribute name becomes `class`.
 * Edits are sorted and disjoint; no other byte changes.
 */
export function projectRewriteSourceEdits(
  path: string,
  source: string,
  rewrites: readonly ProjectRewrite[],
): readonly ProjectRewriteSourceEdit[] {
  const own = rewrites.filter((row) => row.path === path);
  if (own.length === 0) return Object.freeze([]);
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const edits: ProjectRewriteSourceEdit[] = [];
  if (own.some((row) => row.kind === "attribute-alias")) {
    for (const span of classNameAttributeNameSpans(sourceFile)) {
      edits.push(Object.freeze({ ...span, text: "class" }));
    }
  }
  const providers = new Map<string, string[]>();
  for (const row of own) {
    if (row.kind !== "import") continue;
    const names = providers.get(row.binding.specifier) ?? [];
    const name =
      row.binding.local === row.binding.imported
        ? row.binding.imported
        : `${row.binding.imported} as ${row.binding.local}`;
    if (!names.includes(name)) names.push(name);
    providers.set(row.binding.specifier, names);
  }
  if (providers.size > 0) {
    let anchor: ts.Statement | undefined = sourceFile.statements
      .filter(ts.isImportDeclaration)
      .at(-1);
    if (anchor === undefined) {
      for (const statement of sourceFile.statements) {
        if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression))
          break;
        anchor = statement;
      }
    }
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    // The order of the synthesized import nodes: target kind (`package` before `project`), then specifier.
    const key = (specifier: string): string =>
      `${isProjectSpecifier(specifier) ? "project" : "package"}\0${specifier}`;
    const lines = [...providers]
      .sort(([left], [right]) => (key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0))
      .map(
        ([specifier, names]) => `import { ${names.join(", ")} } from ${JSON.stringify(specifier)};`,
      );
    if (anchor === undefined) {
      const start = fileHeaderEnd(source);
      edits.push(
        Object.freeze({
          start,
          end: start,
          text: lines.map((line) => `${line}${newline}`).join(""),
        }),
      );
    } else {
      // Keep comments that trail the anchor on its line with the anchor.
      let at = Math.max(
        anchor.getEnd(),
        ...(ts.getTrailingCommentRanges(source, anchor.getEnd()) ?? []).map((range) => range.end),
      );
      while (source[at] === " " || source[at] === "\t") at += 1;
      const lineBreak = source.startsWith("\r\n", at) ? 2 : source[at] === "\n" ? 1 : 0;
      edits.push(
        lineBreak === 0
          ? Object.freeze({
              start: at,
              end: at,
              text:
                lines.map((line) => `${newline}${line}`).join("") +
                (at === source.length ? "" : newline),
            })
          : Object.freeze({
              start: at + lineBreak,
              end: at + lineBreak,
              text: lines.map((line) => `${line}${newline}`).join(""),
            }),
      );
    }
  }
  return Object.freeze(edits.sort((left, right) => left.start - right.start));
}

const HEADER_PRAGMA = /@(?:ts-nocheck|ts-check|jsx|jsxFrag|jsxImportSource|jsxRuntime)\b/u;

/**
 * Offset after the file header an inserted import must not precede: a BOM, a
 * shebang, and leading comments that are detached (followed by a blank line) or
 * carry a file-level pragma TypeScript reads only at file start. A comment
 * attached to the first statement stays with that statement.
 */
export function fileHeaderEnd(source: string): number {
  let at = source.startsWith("\ufeff") ? 1 : 0;
  if (source.startsWith("#!", at)) {
    const lineEnd = source.indexOf("\n", at);
    at = lineEnd === -1 ? source.length : lineEnd + 1;
  }
  let end = at;
  for (const range of ts.getLeadingCommentRanges(source, at) ?? []) {
    let next = range.end;
    while (source[next] === " " || source[next] === "\t") next += 1;
    if (source.startsWith("\r\n", next)) next += 2;
    else if (source[next] === "\n") next += 1;
    const detached = /^[ \t]*\r?\n/u.test(source.slice(next));
    if (detached || HEADER_PRAGMA.test(source.slice(range.pos, range.end))) end = next;
  }
  return end;
}

/** Apply sorted, disjoint `projectRewriteSourceEdits` output. */
export function applyProjectRewriteSourceEdits(
  source: string,
  edits: readonly ProjectRewriteSourceEdit[],
): string {
  let result = "";
  let cursor = 0;
  for (const edit of edits) {
    result += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + source.slice(cursor);
}
