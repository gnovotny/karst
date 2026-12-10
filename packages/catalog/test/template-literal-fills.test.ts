/**
 * Every library template still type-checks when its literal slots take literal fills or are left
 * out. The catalog typecheck checks a template with each slot typed as declared (`hole<string>` is
 * `string`), but a fill prints the literal itself: `const title = hole<string>("title") ?? x`
 * becomes `const title = "Orders";`, whose type is `"Orders"`, so a later `title !== ""` is TS2367
 * and the write refuses (LinkedRecords' `relatedTitle`, live-brief customers-orders, 2026-11-26).
 *
 * A literal slot is a `hole` whose type is `string`, `number`, `boolean` or a union of string
 * literals, outside `optionalMember`'s control argument, and not filled by a reference
 * (`field-path`, `scope-binding`, `expression`). Each template module is checked with all of them
 * filled at once, three ways: `""`, `0`, `false` and a union's first member; `"X"`, `2`, `true`
 * and its last member; every optional one left out; against the release's `karst/*` export sources
 * (the `paths` of this package's tsconfig.json). The fill is printed as `foldNullishDefaults`
 * (`nf-transform` `template/fill.ts`) folds it: a literal before `??` replaces the expression, a
 * left-out slot leaves the default; `&&` after `false`, `""` or a left-out slot keeps the left
 * side, after `true` or a non-empty string the right. Then as `foldTemplateDecisions`
 * (`template/fold.ts`) folds it: a `const` bound once in the file whose initializer folds to a
 * literal is that literal in later tests; a conditional, `&&` or `||` whose test that decides
 * takes its branch; a template literal, `String(…)` or `JSON.stringify(…)` of known parts is a
 * string literal, and a comparison of known values its boolean. Its other rewrites (unread
 * constants and imports, `{}` entries) only remove code, which narrows no type. This is a
 * re-implementation, and stricter than the real fill since BACKLOG #1613: that one asserts an
 * unannotated `const`'s scalar no test reads to a `string`, `number` or `boolean` slot type
 * (`const title = "Orders" as string;`), while this prints the bare literal. A literal union slot
 * prints bare in both, and an annotated union `const` narrows to its initializer in both.
 * `project-service` `project-template-gate.test.ts` type-checks what the real
 * fold prints for TaskArea's settings through the gate. The real fold keeps a rewrite whose result
 * a remaining comparison or `switch` reads (folding only its comparisons of known values); this
 * one folds it, so it checks the narrower type.
 *
 * A second check type-checks each template with a collection slot in a project with two
 * collections (`TWO_COLLECTIONS`): every collection slot names `notes`, each field-path slot a
 * `notes` field its filter admits, a `Where` slot `{}`, each folded as before `??`. A type the
 * template reads over every collection rather than the filled one collapses to the fields the
 * collections share and refuses there, as the gate refuses it in a project (BUGS #1403); the
 * catalog typecheck sees no collection, and the first check fills no collection slot.
 *
 * Not covered: in the first check, an unbound field-path fill also prints a string literal, but
 * `"X"` as a computed key does not type-check against the template's unspecialized collection
 * types; a comparison
 * between two literal slots (all take the same sample); a fold whose left side is itself folded
 * (`(hole(…) ?? "") && …`), which no template writes. A union-typed local compared with its
 * members needs `as`, not an annotation: an annotated `const` narrows to its initializer.
 */
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "@typescript/typescript6";
import { expect, test } from "vitest";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATES = join(PACKAGE, "src/templates");

type Fill = "falsy" | "truthy" | "left-out";
type Primitive = string | number | boolean | null | undefined;
const UNKNOWN = Symbol("unknown");
const FILLS: readonly Fill[] = ["falsy", "truthy", "left-out"];
/**
 * A project's generated collection typings, with two collections sharing only `id`. The catalog
 * typecheck has none, so `CollectionName` is `never`; with one collection a type over every
 * collection equals that collection's. With two, a template body typed over every collection
 * refuses as it does in a project: `Parameters<typeof find>[0]["sort"]` is `Sort<CollectionName>`,
 * whose only key is the shared `id` (BUGS #1403). `notes` has a field for each field-path filter.
 */
const TWO_COLLECTIONS = `interface KarstCollectionRegistry {
  readonly notes: {
    readonly body: { readonly type: "text"; readonly required: true; readonly unique: false };
    readonly createdAt: { readonly type: "date"; readonly required: false; readonly unique: false };
    readonly score: { readonly type: "number"; readonly required: false; readonly unique: false };
    readonly stage: {
      readonly type: "enum";
      readonly values: readonly ["open", "done"];
      readonly required: false;
      readonly unique: false;
    };
    readonly done: { readonly type: "boolean"; readonly required: false; readonly unique: false };
    readonly file: { readonly type: "blob"; readonly required: false };
    readonly author: {
      readonly type: "relationship";
      readonly collection: "people";
      readonly required: false;
      readonly unique: false;
    };
    readonly parent: {
      readonly type: "relationship";
      readonly collection: "notes";
      readonly required: false;
      readonly unique: false;
    };
  };
  readonly people: {
    readonly name: { readonly type: "text"; readonly required: true; readonly unique: false };
  };
}
interface KarstCollectionCapabilities {
  readonly blob: true;
}
`;
/**
 * The `notes` field a field-path slot takes, by the slot's filter: every `TemplateFieldFilter`
 * (`nf-core` `template-holes.ts`). A filter missing here throws.
 */
const NOTES_FIELD_BY_FILTER: Readonly<Record<string, string>> = {
  any: "body",
  text: "body",
  writable: "body",
  "editable-scalar": "body",
  sortable: "body",
  date: "createdAt",
  number: "score",
  comparable: "score",
  boolean: "done",
  groupable: "stage",
  enum: "stage",
  "enum-or-boolean": "stage",
  blob: "file",
  relationship: "author",
  "relationship-to": "parent",
};

/** The printed literals of `type`, falsy first, or undefined when a fill is no literal. */
function literalsOf(type: ts.TypeNode, file: ts.SourceFile): readonly [string, string] | undefined {
  if (type.kind === ts.SyntaxKind.StringKeyword) return ['""', '"X"'];
  // Not 1: TypeScript exempts 0 and 1 from its always-truthy check (TS2872), but not 2.
  if (type.kind === ts.SyntaxKind.NumberKeyword) return ["0", "2"];
  if (type.kind === ts.SyntaxKind.BooleanKeyword) return ["false", "true"];
  const members = ts.isUnionTypeNode(type) ? type.types : [type];
  if (
    !members.every((member) => ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal))
  )
    return undefined;
  return [members[0]!.getText(file), members.at(-1)!.getText(file)];
}

/** `call`'s spec member `name`. */
function specMember(call: ts.CallExpression, name: string): ts.Expression | undefined {
  const spec = call.arguments[1];
  if (spec === undefined || !ts.isObjectLiteralExpression(spec)) return undefined;
  return spec.properties.find(
    (row): row is ts.PropertyAssignment =>
      ts.isPropertyAssignment(row) && ts.isIdentifier(row.name) && row.name.text === name,
  )?.initializer;
}

/** The literals a fill of `node` prints, when it is a literal slot's `hole` call. */
function literalSlot(
  node: ts.Node,
  file: ts.SourceFile,
): { readonly literals: readonly [string, string]; readonly required: boolean } | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== "hole" ||
    node.typeArguments?.length !== 1
  )
    return undefined;
  const kind = specMember(node, "kind");
  if (
    kind !== undefined &&
    ts.isStringLiteral(kind) &&
    ["field-path", "scope-binding", "expression"].includes(kind.text)
  )
    return undefined;
  const parent = node.parent;
  if (
    ts.isCallExpression(parent) &&
    ts.isIdentifier(parent.expression) &&
    parent.expression.text === "optionalMember" &&
    parent.arguments[0] === node
  )
    return undefined;
  const literals = literalsOf(node.typeArguments[0]!, file);
  if (literals === undefined) return undefined;
  return { literals, required: specMember(node, "required")?.kind !== ts.SyntaxKind.FalseKeyword };
}

/** The number of literal slot `hole` calls in `file`. */
function slotCount(file: ts.SourceFile): number {
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (literalSlot(node, file) !== undefined) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return count;
}

/** `file`'s text with every literal slot filled by `fill`. */
function filledSource(file: ts.SourceFile, fill: Fill): string {
  /** The printed fill of `node`, or undefined when it is no slot or stays (required, left out). */
  const printedFill = (node: ts.Node): string | undefined => {
    const slot = literalSlot(node, file);
    if (slot === undefined) return undefined;
    if (fill === "left-out") return slot.required ? undefined : "undefined";
    return slot.literals[fill === "falsy" ? 0 : 1];
  };
  const unparenthesized = (node: ts.Node): ts.Node =>
    ts.isParenthesizedExpression(node) ? unparenthesized(node.expression) : node;
  // A name one declaration binds in the whole file, as a fill's placeholder is (`template/fold.ts`).
  const declared = new Map<string, number>();
  const count = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    )
      declared.set(node.name.text, (declared.get(node.name.text) ?? 0) + 1);
    ts.forEachChild(node, count);
  };
  count(file);
  /** Each `const` bound once whose initializer folds to a literal, as the fold reads it. */
  const known = new Map<string, Primitive>();
  /** The value `node` folds to, as `foldTemplateDecisions` evaluates it, or UNKNOWN. */
  const evaluate = (node: ts.Expression): Primitive | typeof UNKNOWN => {
    const own = printedFill(node);
    if (own !== undefined) return own === "undefined" ? undefined : (JSON.parse(own) as Primitive);
    if (ts.isParenthesizedExpression(node)) return evaluate(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node))
      return node.text === "undefined"
        ? undefined
        : known.has(node.text)
          ? known.get(node.text)
          : UNKNOWN;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const value = evaluate(node.operand);
      return value === UNKNOWN ? UNKNOWN : !value;
    }
    if (ts.isConditionalExpression(node)) {
      const test = evaluate(node.condition);
      return test === UNKNOWN ? UNKNOWN : evaluate(test ? node.whenTrue : node.whenFalse);
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const value = evaluate(span.expression);
        if (value === UNKNOWN) return UNKNOWN;
        text += String(value) + span.literal.text;
      }
      return text;
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const callee = node.expression.getText(file);
      const value = evaluate(node.arguments[0]!);
      if (value === UNKNOWN) return UNKNOWN;
      if (callee === "String") return String(value);
      if (callee === "JSON.stringify" && value !== undefined) return JSON.stringify(value);
      return UNKNOWN;
    }
    if (!ts.isBinaryExpression(node)) return UNKNOWN;
    const left = evaluate(node.left);
    if (left === UNKNOWN) return UNKNOWN;
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken) return left ?? evaluate(node.right);
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return left ? evaluate(node.right) : left;
    if (op === ts.SyntaxKind.BarBarToken) return left ? left : evaluate(node.right);
    const right = evaluate(node.right);
    if (right === UNKNOWN) return UNKNOWN;
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) return left === right;
    if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken) return left !== right;
    return UNKNOWN;
  };
  const literal = (value: Primitive): string =>
    value === undefined ? "undefined" : JSON.stringify(value);
  const render = (node: ts.Node, start = node.getStart(file)): string => {
    const own = printedFill(node);
    if (own !== undefined) return own;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0 &&
      declared.get(node.name.text) === 1
    ) {
      const value = evaluate(node.initializer);
      if (value !== UNKNOWN) known.set(node.name.text, value);
    }
    // A known test takes its branch; a string built of known parts is that string.
    if (ts.isConditionalExpression(node)) {
      const test = evaluate(node.condition);
      if (test !== UNKNOWN) return render(test ? node.whenTrue : node.whenFalse);
    }
    if (ts.isTemplateExpression(node) || ts.isCallExpression(node)) {
      const value = evaluate(node);
      if (typeof value === "string") return literal(value);
    }
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        node.operatorToken.kind,
      )
    ) {
      const value = evaluate(node);
      if (typeof value === "boolean") return literal(value);
    }
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(
        node.operatorToken.kind,
      ) &&
      printedFill(unparenthesized(node.left)) === undefined
    ) {
      const left = evaluate(node.left);
      const and = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      if (left !== UNKNOWN && Boolean(left) === and) return render(node.right);
      if (
        left !== UNKNOWN &&
        typeof left !== "number" &&
        ts.isIdentifier(unparenthesized(node.left))
      )
        return literal(left);
    }
    if (ts.isBinaryExpression(node)) {
      const left = printedFill(unparenthesized(node.left));
      const op = node.operatorToken.kind;
      if (left !== undefined && op === ts.SyntaxKind.QuestionQuestionToken)
        return left === "undefined" ? render(node.right) : left;
      if (left !== undefined && op === ts.SyntaxKind.AmpersandAmpersandToken) {
        if (left === "undefined" || left === "false" || left === '""') return left;
        if (left === "true" || left.startsWith('"')) return render(node.right);
      }
    }
    let text = "";
    let at = start;
    ts.forEachChild(node, (child) => {
      text += file.text.slice(at, child.getStart(file)) + render(child);
      at = child.getEnd();
    });
    return text + file.text.slice(at, node.getEnd());
  };
  return render(file, 0);
}

/** This package's tsconfig.json: the release's `karst/*` export sources as `paths`. */
function packageConfig(): ts.ParsedCommandLine {
  return ts.getParsedCommandLineOfConfigFile(join(PACKAGE, "tsconfig.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  })!;
}

/** Every template module, parsed. */
function templateFiles(): ts.SourceFile[] {
  return readdirSync(TEMPLATES, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => {
      const path = join(TEMPLATES, name);
      return ts.createSourceFile(
        path,
        ts.sys.readFile(path)!,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
    });
}

/**
 * Each diagnostic of `files` (path to text, served before the disk) in one program. Each file sits
 * beside its template, so its relative imports resolve as the template's do.
 */
function typeErrors(files: ReadonlyMap<string, string>): string[] {
  const options = { ...packageConfig().options, incremental: false, noEmit: true };
  const host = ts.createCompilerHost(options, true);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (name) => files.has(name) || fileExists.call(host, name);
  host.readFile = (name) => files.get(name) ?? readFile.call(host, name);
  host.getSourceFile = (name, language, ...rest) => {
    const text = files.get(name);
    return text === undefined
      ? getSourceFile.call(host, name, language, ...rest)
      : ts.createSourceFile(name, text, language, true, ts.ScriptKind.TSX);
  };
  const program = ts.createProgram([...files.keys()], options, host);
  return [...files.keys()].flatMap((name) => {
    const source = program.getSourceFile(name)!;
    return [
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    ].map((diagnostic) => {
      const { line, character } = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      const text = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
      return `${name.slice(TEMPLATES.length + 1)}:${line + 1}:${character + 1} TS${diagnostic.code} ${text}`;
    });
  });
}

test("every template type-checks with its literal slots filled by literals or left out", () => {
  const variants = new Map<string, string>();
  let slots = 0;
  for (const file of templateFiles()) {
    slots += slotCount(file);
    for (const fill of FILLS)
      variants.set(file.fileName.replace(/\.tsx$/u, `.${fill}.tsx`), filledSource(file, fill));
  }
  // About 100 hole calls; a parse that finds none would pass vacuously.
  expect(slots).toBeGreaterThan(50);
  expect(typeErrors(variants)).toEqual([]);
}, 60_000);

/** The text a fill prints for `node` in a project whose every collection slot names `notes`. */
function notesFill(node: ts.Node, file: ts.SourceFile): string | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== "hole"
  )
    return undefined;
  const type = node.typeArguments?.[0]?.getText(file);
  if (type === "CollectionName") return '"notes"';
  if (type === "Where<CollectionName>") return "{}";
  const kind = specMember(node, "kind");
  if (kind === undefined || !ts.isStringLiteral(kind) || kind.text !== "field-path")
    return undefined;
  // An unfilled field slot stays `string`, a key the collapsed sort type admits (BUGS #1403).
  const filter = specMember(node, "filter");
  const name = filter === undefined ? "any" : ts.isStringLiteral(filter) ? filter.text : undefined;
  const field = name === undefined ? undefined : NOTES_FIELD_BY_FILTER[name];
  if (field === undefined)
    throw new Error(`${file.fileName}: no notes field for filter ${filter?.getText(file)}`);
  return JSON.stringify(field);
}

test("every template that reads collection typings type-checks in a project with two collections", () => {
  const files = new Map([[join(TEMPLATES, "two-collections.d.ts"), TWO_COLLECTIONS]]);
  for (const file of templateFiles()) {
    if (!file.text.includes("hole<CollectionName>(")) continue;
    const slots: { readonly node: ts.Node; readonly text: string }[] = [];
    const visit = (node: ts.Node): void => {
      // A filled slot before `??` replaces the expression, as `foldNullishDefaults` prints it.
      const left =
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
          ? notesFill(node.left, file)
          : undefined;
      const text = left ?? notesFill(node, file);
      if (text === undefined) ts.forEachChild(node, visit);
      else slots.push({ node, text });
    };
    visit(file);
    let text = file.text;
    for (const slot of slots.reverse())
      text = `${text.slice(0, slot.node.getStart(file))}${slot.text}${text.slice(slot.node.getEnd())}`;
    files.set(file.fileName.replace(/\.tsx$/u, ".notes.tsx"), text);
  }
  // About 50 templates import karst/db; a filter that finds none would pass vacuously.
  expect(files.size).toBeGreaterThan(20);
  expect(typeErrors(files)).toEqual([]);
}, 60_000);
