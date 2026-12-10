/** Host-only partial syntax. Its complete output still goes through ordinary source admission. */
import ts from "@typescript/typescript6";
import { canonicalJsonBytes, hashCanonicalId } from "@karst/crypto";
import { joinRelative, resolveProjectSpecifier } from "@karst/nf-core";
import type { AuthoredSiteRosterRow } from "@karst/atlas";
import type {
  SourceTargetBasisV1,
  SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";

const RULE = "partial-component/1" as const;
type Range = Readonly<{ start: number; end: number }>;
export interface PartialComponentBindingV1 {
  readonly callId: string;
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  /**
   * The streamed text's destination: `write:<file index>:<path>` or `patch-add:<section index>:<path>`
   * for a whole file, or a splice's `replace:<file index>:<path>:<replacement index>` or
   * `patch:<hunk index>:<path>:0`.
   */
  readonly destination: string;
  readonly workingSourceId: string;
  readonly draftGeneration: number;
  /**
   * A splice: the streamed text is inserted between this fixed text, which must end between the
   * children of a component's returned JSX or of a callback child's. Without it the streamed text
   * is a whole file's prefix.
   */
  readonly splice?: Readonly<{ before: string; after: string }>;
}
export interface PartialComponentManifestV1 extends Omit<PartialComponentBindingV1, "splice"> {
  readonly id: `pcp1_b3:${string}`;
  readonly rule: typeof RULE;
  readonly prefixId: string;
  readonly prefixLength: number;
  readonly sourceId: string;
  readonly received: readonly Readonly<{ input: Range; output: Range }>[];
  readonly pending: readonly Readonly<{ input: Range; reason: string }>[];
  readonly synthetic: readonly Readonly<{ output: Range; reason: string }>[];
  /** A splice's fixed text's rows, `before` then `after`: neither received nor synthetic. */
  readonly kept?: readonly Readonly<{ output: Range; reason: string }>[];
}
export type PartialComponentProjectionV1 =
  | Readonly<{ kind: "candidate"; source: string; manifest: PartialComponentManifestV1 }>
  | Readonly<{ kind: "pending" | "invalid"; reason: string }>
  | Readonly<{ kind: "unchanged" }>;
export interface PartialComponentProjectorV1 {
  /** A splice's `prefix` is its streamed text only, and its projection is never `invalid`. */
  project(prefix: string): PartialComponentProjectionV1;
  readonly work: Readonly<{
    incrementalParses: number;
    completedRegionParses: number;
    reusedRegions: number;
    candidates: number;
  }>;
}
const encoder = new TextEncoder();
const identity = (source: string) => hashCanonicalId("pcps1_b3:", encoder.encode(source));
const authenticated = new WeakSet<object>();
const same = (a: unknown, b: unknown) =>
  Buffer.from(canonicalJsonBytes(a)).equals(Buffer.from(canonicalJsonBytes(b)));
/**
 * The object capability is process-local; a serialized or forged manifest cannot authorize
 * delivery. A splice's fixed text is part of the source its id covers.
 */
export function verifyPartialComponentManifestV1(
  manifest: PartialComponentManifestV1,
  input: Omit<PartialComponentBindingV1, "splice"> & { readonly source: string },
): boolean {
  return (
    authenticated.has(manifest) &&
    manifest.callId === input.callId &&
    manifest.destination === input.destination &&
    manifest.workingSourceId === input.workingSourceId &&
    manifest.draftGeneration === input.draftGeneration &&
    same(manifest.target, input.target) &&
    same(manifest.basis, input.basis) &&
    manifest.sourceId === identity(input.source)
  );
}
/** The file path of a binding's `destination`. */
export function partialComponentDestinationPathV1(destination: string): string {
  const [kind, , ...rest] = destination.split(":");
  return (kind === "replace" || kind === "patch" ? rest.slice(0, -1) : rest).join(":");
}
type Parsed = ts.SourceFile & { readonly parseDiagnostics: readonly ts.Diagnostic[] };
const parse = (text: string): Parsed =>
  ts.createSourceFile(
    "partial.tsx",
    text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  ) as Parsed;
const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
type JsxRoot = ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement;
const jsxRoot = (node: ts.Node): node is JsxRoot =>
  ts.isJsxElement(node) || ts.isJsxFragment(node) || ts.isJsxSelfClosingElement(node);
/**
 * The JSX a callback at the end of an expression returns: down a call's last argument, a
 * function's body or its block's last statement, and parentheses (`xs.map((x) => (<li>`,
 * `(v) => { const y = f(v); return <p>`). Undefined for JSX no function returns there.
 */
function callbackRoot(node: ts.Node | undefined): JsxRoot | undefined {
  for (let callback = false; node !== undefined;) {
    if (jsxRoot(node)) return callback ? node : undefined;
    if (ts.isParenthesizedExpression(node) || ts.isReturnStatement(node)) node = node.expression;
    else if (ts.isCallExpression(node)) [node, callback] = [node.arguments.at(-1), false];
    else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
      [node, callback] = [node.body, true];
    else if (callback && ts.isBlock(node)) node = node.statements.at(-1);
    else return undefined;
  }
  return undefined;
}
/**
 * The closers of the brackets `raw` leaves open, innermost first; undefined when it closes its
 * first one, or holds a token whose brackets are not known (a slash, which may start a regular
 * expression, or a template with substitutions).
 */
function bracketClosers(raw: string): string | undefined {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, raw);
  const open: string[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    const value = scanner.getTokenText();
    if (
      scanner.isUnterminated() ||
      token === ts.SyntaxKind.SlashToken ||
      token === ts.SyntaxKind.SlashEqualsToken ||
      token === ts.SyntaxKind.TemplateHead
    )
      return undefined;
    if (value.length !== 1) continue;
    const opened = "{([".indexOf(value);
    if (opened >= 0) open.push("})]"[opened]!);
    else if ("})]".includes(value) && (open.pop() !== value || open.length === 0)) return undefined;
  }
  return open.reverse().join("");
}
/**
 * `content`: a received piece renders (see `Region`). `closes`: a synthetic closer's container,
 * by the start of its opening tag. `kept`: a splice's fixed text.
 */
type Piece = Readonly<{
  text: string;
  input?: Range;
  reason?: string;
  content?: boolean;
  closes?: number;
  kept?: true;
}>;
/**
 * A stand-in component's body: a faint dashed outline labelled with the component's name, so the
 * page shows where it goes before it arrives. A `.ts` module holds no JSX, so its stand-in renders
 * nothing.
 */
function standInBody(name: string, jsx = true): string {
  if (!jsx) return "return null;";
  const style =
    '{{ border: "1px dashed currentColor", "border-radius": "6px", opacity: "0.4", ' +
    'padding: "12px", margin: "4px 0", font: "12px ui-monospace, monospace" }}';
  return `return <div data-karst-stand-in="${name}" style=${style}>${name}</div>;`;
}
/**
 * A capitalized undotted tag whose name the projected module declares in no scope (a component
 * declared later in the file, not received yet) gets a module-scope stand-in (`standInBody`).
 * A name declared anywhere keeps its binding, so no import or declaration is ever replaced. A
 * function declaration hoists, so it also serves a use that runs before its position.
 */
function standIns(file: ts.SourceFile): Piece[] {
  const declared = new Set<string>(),
    tags = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      /^[A-Z]/u.test(node.tagName.text)
    )
      tags.add(node.tagName.text);
    else if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isImportClause(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportEqualsDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    )
      declared.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...tags]
    .filter((name) => !declared.has(name))
    .map((name) => ({
      text: `\nfunction ${name}(_props: unknown) { ${standInBody(name)} }`,
      reason: `Stand in for <${name}>, which is not declared yet`,
    }));
}
/**
 * `content`: the region renders received text, an expression, a self-closing element or the opening
 * tag of a component that renders its own markup.
 */
type Region = Readonly<{
  pieces: readonly Piece[];
  complete: boolean;
  end: number;
  content: boolean;
}>;
class Pending extends Error {}
class Invalid extends Error {}
const range = (start: number, end: number): Range => Object.freeze({ start, end });
function frozenCopy<T>(value: T): T {
  const copy: T = structuredClone(value);
  const freeze = (v: unknown): void => {
    if (v !== null && typeof v === "object") {
      Object.values(v).forEach(freeze);
      Object.freeze(v);
    }
  };
  freeze(copy);
  return copy;
}

/** Check actual tokens only within an atomic region, never recovered diagnostics at the open tail. */
function lexicallyClosed(raw: string, kind: "opening" | "expression"): boolean {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, raw);
  let braces = 0;
  let previous = ts.SyntaxKind.Unknown;
  const templates: number[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (scanner.isUnterminated()) return false;
    if (
      token === ts.SyntaxKind.SlashToken &&
      previous !== ts.SyntaxKind.LessThanToken &&
      ![
        ts.SyntaxKind.Identifier,
        ts.SyntaxKind.NumericLiteral,
        ts.SyntaxKind.StringLiteral,
        ts.SyntaxKind.CloseParenToken,
        ts.SyntaxKind.CloseBracketToken,
        ts.SyntaxKind.CloseBraceToken,
      ].includes(previous)
    ) {
      token = scanner.reScanSlashToken();
      if (scanner.isUnterminated()) return false;
    }
    if (token === ts.SyntaxKind.TemplateHead) {
      braces++;
      templates.push(braces);
    } else if (token === ts.SyntaxKind.OpenBraceToken) braces++;
    else if (token === ts.SyntaxKind.CloseBraceToken) {
      if (templates.at(-1) === braces) {
        token = scanner.reScanTemplateToken(false);
        if (scanner.isUnterminated()) return false;
        if (token === ts.SyntaxKind.TemplateTail) {
          templates.pop();
          braces--;
        }
      } else {
        braces--;
        if (kind === "expression" && braces === 0) return scanner.getTextPos() === raw.length;
      }
    }
    if (kind === "opening" && braces === 0) {
      if (
        token === ts.SyntaxKind.EqualsEqualsToken ||
        token === ts.SyntaxKind.EqualsEqualsEqualsToken
      ) {
        throw new Invalid("JSX attribute assignment has repeated equals tokens");
      }
      if (token === ts.SyntaxKind.GreaterThanToken) return scanner.getTextPos() === raw.length;
    }
    previous = token;
  }
  return false;
}

export type PartialComponentExecutionHeaderV1 =
  | Readonly<{ kind: "complete"; source: string }>
  | Readonly<{ kind: "pending" | "invalid"; reason: string }>;
/** Received directive prologue only. Normalization and executor selection remain the caller's job. */
export function partialComponentExecutionHeaderV1(
  prefix: string,
): PartialComponentExecutionHeaderV1 {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, prefix);
  let token = scanner.scan();
  let end = 0;
  while (token === ts.SyntaxKind.StringLiteral || token === ts.SyntaxKind.SemicolonToken) {
    // Ordinary normalization omits empty statements before scanning the directive prologue.
    if (token === ts.SyntaxKind.SemicolonToken) {
      end = scanner.getTextPos();
      token = scanner.scan();
      continue;
    }
    if (scanner.isUnterminated())
      return { kind: "pending", reason: "Execution directive string is unfinished" };
    end = scanner.getTextPos();
    token = scanner.scan();
    if (token === ts.SyntaxKind.SemicolonToken) {
      end = scanner.getTextPos();
      token = scanner.scan();
    } else if (
      token !== ts.SyntaxKind.EndOfFileToken &&
      !/[\r\n]/u.test(prefix.slice(end, scanner.getTokenPos()))
    ) {
      return { kind: "invalid", reason: "Execution directive statement has no received boundary" };
    }
  }
  if (
    token === ts.SyntaxKind.EndOfFileToken ||
    scanner.isUnterminated() ||
    scanner.getTextPos() === prefix.length
  ) {
    return { kind: "pending", reason: "Waiting for the end of the module directive prologue" };
  }
  // A lone '/' might still become a comment followed by another directive.
  if (token === ts.SyntaxKind.SlashToken || token === ts.SyntaxKind.SlashEqualsToken) {
    return { kind: "pending", reason: "Waiting for a definite module statement" };
  }
  const source = prefix.slice(0, end);
  const parsed = parse(source);
  if (
    parsed.parseDiagnostics.length !== 0 ||
    parsed.statements.some(
      (statement) =>
        !ts.isEmptyStatement(statement) &&
        (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)),
    )
  ) {
    return { kind: "invalid", reason: "Module directive prologue is malformed" };
  }
  return { kind: "complete", source };
}

/**
 * TypeScript's incremental tree locates possible regions; recovered nodes are never completion
 * evidence. Each retained atomic region must have received delimiters and parse independently.
 * Only open JSX containers and the surrounding component syntax get host-owned closing tokens.
 * Completed-region checks survive append-only input. Binding qualification is deliberately not
 * cached here: every distinct candidate reaches the ordinary module-graph preparer.
 */
export function createPartialComponentProjectorV1(
  input: PartialComponentBindingV1,
): PartialComponentProjectorV1 {
  const { splice, ...bound } = input;
  const binding = frozenCopy(bound);
  // A splice walks the virtual prefix `before + S`; input ranges are offsets into `S`.
  const before = splice?.before ?? "",
    after = splice?.after ?? "",
    base = before.length;
  let streamed = "",
    text = before,
    sf = parse(before);
  let lastSource: string | undefined;
  /** Permanent: `invalid` for a write, held as `pending` for a splice. */
  let invalid: string | undefined;
  /** A splice's containers open at the end of `before`, innermost first. */
  let open: readonly number[] | undefined;
  const work = { incrementalParses: 0, completedRegionParses: 0, reusedRegions: 0, candidates: 0 };
  // Keys are actual source intervals. Only lexically closed regions enter this cache.
  const closed = new Map<string, boolean>();
  function syntax(key: string, source: string): boolean {
    const prior = closed.get(key);
    if (prior !== undefined) {
      work.reusedRegions++;
      return prior;
    }
    work.completedRegionParses++;
    const valid = parse(source).parseDiagnostics.length === 0;
    if (valid) closed.set(key, valid);
    return valid;
  }
  /** `content`: the piece renders (see `Region`). */
  function received(start: number, end: number, content = false): Piece {
    return { text: text.slice(start, end), input: range(start - base, end - base), content };
  }
  function synthetic(value: string, reason: string): Piece {
    return { text: value, reason };
  }
  function candidate(
    projected: readonly Piece[],
    pending: PartialComponentManifestV1["pending"],
  ): PartialComponentProjectionV1 {
    const module = projected.map((piece) => piece.text).join("");
    // Stand-ins are a function of the projected module, so an unchanged module is unchanged.
    if (module === lastSource) return { kind: "unchanged" };
    const parsed = parse(module);
    if (parsed.parseDiagnostics.length !== 0)
      throw new Pending("The projected module is not complete syntax");
    const pieces = [...projected, ...standIns(parsed)];
    const source = pieces.map((piece) => piece.text).join("");
    const receivedRows: { input: Range; output: Range }[] = [];
    const syntheticRows: { output: Range; reason: string }[] = [];
    const keptRows: { output: Range; reason: string }[] = [];
    let at = 0;
    for (const piece of pieces) {
      const output = range(at, at + piece.text.length);
      at = output.end;
      if (piece.input !== undefined)
        receivedRows.push(Object.freeze({ input: piece.input, output }));
      else
        (piece.kept ? keptRows : syntheticRows).push(
          Object.freeze({ output, reason: piece.reason! }),
        );
    }
    const fields = {
      ...binding,
      rule: RULE,
      prefixId: identity(streamed),
      prefixLength: streamed.length,
      sourceId: identity(source),
      received: Object.freeze(receivedRows),
      pending: Object.freeze(pending),
      synthetic: Object.freeze(syntheticRows),
      ...(splice === undefined ? {} : { kept: Object.freeze(keptRows) }),
    };
    const manifest: PartialComponentManifestV1 = Object.freeze({
      ...fields,
      id: hashCanonicalId("pcp1_b3:", canonicalJsonBytes(fields)),
    });
    authenticated.add(manifest);
    lastSource = module;
    work.candidates++;
    return { kind: "candidate", source, manifest };
  }
  function project(): PartialComponentProjectionV1 {
    const pending: { input: Range; reason: string }[] = [];
    const omit = (start: number, end: number, reason: string): Region => {
      pending.push(Object.freeze({ input: range(start - base, end - base), reason }));
      return { pieces: [synthetic("{null}", reason)], complete: false, end, content: false };
    };
    // A component's opening tag counts as content only where it renders its own markup: one this
    // module declares, a relative import or a catalog component. Package components (Solid's
    // control flow, routers, providers) and context `.Provider`/`.Consumer` render only children.
    const ownMarkup = new Set<string>();
    for (const statement of sf.statements) {
      if (ts.isImportDeclaration(statement)) {
        if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const from = statement.moduleSpecifier.text;
        if (!from.startsWith(".") && from !== "karst/catalog") continue;
        const clause = statement.importClause;
        if (clause?.name !== undefined) ownMarkup.add(clause.name.text);
        const bindings = clause?.namedBindings;
        if (bindings === undefined) continue;
        if (ts.isNamespaceImport(bindings)) ownMarkup.add(bindings.name.text);
        else for (const element of bindings.elements) ownMarkup.add(element.name.text);
      } else if (
        (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
        statement.name !== undefined
      )
        ownMarkup.add(statement.name.text);
      else if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name)) ownMarkup.add(declaration.name.text);
    }
    // A lowercase undotted tag is intrinsic even where a local binding shares its name.
    const rendersOwnContent = (tag: string): boolean =>
      (tag.includes(".") || /^[A-Z]/u.test(tag)) &&
      !/\.(?:Provider|Consumer)$/u.test(tag) &&
      ownMarkup.has(tag.split(".")[0]!);
    function jsx(node: ts.JsxChild): Region {
      const start = node.getStart(sf),
        end = node.end;
      if (ts.isJsxText(node)) {
        if (/[}>]/u.test(text.slice(node.pos, end)))
          throw new Invalid("Unescaped JSX text delimiter");
        // A splice's text before the insertion is its own; only the streamed text waits.
        const from = Math.min(Math.max(node.pos, base), end);
        const own = from > node.pos ? [received(node.pos, from)] : [];
        // JSX text is closed by a real '<' or '{', never by the parser's temporary EOF. A splice's
        // whitespace there is closed by the text after the insertion.
        if (end === text.length && (splice === undefined || /\S/u.test(text.slice(from, end)))) {
          const omitted = omit(from, end, "Text is awaiting its lexical boundary");
          return { ...omitted, pieces: [...own, ...omitted.pieces] };
        }
        return {
          pieces:
            from < end ? [...own, received(from, end, /\S/u.test(text.slice(from, end)))] : own,
          complete: end < text.length,
          end,
          content: /\S/u.test(text.slice(node.pos, end)),
        };
      }
      if (ts.isJsxExpression(node)) {
        const raw = text.slice(start, end);
        if (
          !raw.endsWith("}") ||
          !syntax(`expression:${start}:${end}`, `const value = <div>${raw}</div>;`)
        ) {
          const region = callback(node, start);
          if (region !== undefined) return region;
          if (lexicallyClosed(raw, "expression"))
            throw new Invalid("Malformed completed JSX expression");
          return omit(start, text.length, "Expression is incomplete");
        }
        return { pieces: [received(start, end, true)], complete: true, end, content: true };
      }
      if (!jsxRoot(node)) throw new Pending("Unsupported JSX region");
      const fragment = ts.isJsxFragment(node);
      const selfClosing = ts.isJsxSelfClosingElement(node);
      const opening = fragment ? node.openingFragment : selfClosing ? node : node.openingElement;
      const openingStart = opening.getStart(sf),
        openingEnd = opening.end;
      const raw = text.slice(openingStart, openingEnd);
      const name = ts.isJsxOpeningFragment(opening) ? "" : opening.tagName.getText(sf);
      const closer = fragment ? "</>" : `</${name}>`;
      // An independent complete JSX parse checks strings, escaped text, comments, props, spread
      // expressions and callbacks. Ends-with alone is never sufficient (e.g. title=\">).
      if (
        !raw.endsWith(selfClosing ? "/>" : ">") ||
        !syntax(
          `opening:${openingStart}:${openingEnd}`,
          `const value = ${raw}${selfClosing ? "" : closer};`,
        )
      ) {
        // Scanned without its type-argument list, whose `>` does not close the tag
        // (`<Select<string>`); a list not yet closed leaves a tag that is not closed either.
        const lexical = (end: number): string => {
          if (ts.isJsxOpeningFragment(opening) || opening.typeArguments === undefined)
            return text.slice(openingStart, end);
          const listClose = text.indexOf(">", opening.typeArguments.end);
          if (listClose < 0 || listClose >= end) return "";
          return text.slice(openingStart, opening.tagName.end) + text.slice(listClose + 1, end);
        };
        if (
          lexicallyClosed(lexical(openingEnd), "opening") ||
          lexicallyClosed(lexical(text.length), "opening")
        )
          throw new Invalid("Malformed completed JSX opening tag");
        return omit(start, text.length, "Opening tag and props are incomplete");
      }
      if (selfClosing)
        return { pieces: [received(start, end, true)], complete: true, end, content: true };
      let content = !fragment && rendersOwnContent(name);
      const pieces: Piece[] = [received(openingStart, openingEnd, content)];
      let childrenComplete = true;
      for (const child of node.children) {
        if (!childrenComplete) break;
        const result = jsx(child);
        pieces.push(...result.pieces);
        childrenComplete = result.complete;
        content ||= result.content;
      }
      const closing = fragment ? node.closingFragment : node.closingElement;
      const closingStart = closing.getStart(sf),
        closingEnd = closing.end;
      const closingRaw = text.slice(closingStart, closingEnd);
      // A splice's text never closes, even in part, a container open before it.
      if (splice !== undefined && openingStart < base && closingEnd > base && closingRaw.trim())
        throw new Invalid("The inserted text closes the markup it is inserted in");
      const actualClose =
        closingEnd > closingStart &&
        (fragment
          ? closingRaw === "</>"
          : new RegExp(`^</${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*>$`, "u").test(
              closingRaw,
            ));
      if (actualClose) {
        // An unfinished child before a real close cannot be repaired by appending input.
        if (!childrenComplete) throw new Invalid("Malformed child before a received closing tag");
        pieces.push(received(closingStart, closingEnd));
        return { pieces, complete: true, end: closingEnd, content };
      }
      if (closingRaw.length > 0 && !closer.startsWith(closingRaw.trimEnd()))
        throw new Invalid("Mismatched JSX closing tag");
      pieces.push({
        ...synthetic(closer, "Close the unfinished JSX container"),
        closes: openingStart,
      });
      // A splice's `after` holds the closers of the containers open before it.
      if (openingStart >= base)
        pending.push(
          Object.freeze({
            input: range(Math.min(closingStart, text.length) - base, text.length - base),
            reason: "Container children are unfinished",
          }),
        );
      return { pieces, complete: false, end: text.length, content };
    }
    /**
     * An unfinished expression child whose callback returns JSX: its received header, which must
     * be complete syntax with only known brackets open, the JSX walked as any other, then those
     * brackets closed (`)`, `}`, `))}`). Undefined, for the caller to omit as before, otherwise:
     * the JSX's opening tag still arriving, or received text after the JSX that is not the start
     * of those closers.
     */
    function callback(node: ts.JsxExpression, start: number): Region | undefined {
      const root = callbackRoot(node.expression);
      if (root === undefined) return undefined;
      const rootStart = root.getStart(sf);
      const header = text.slice(start, rootStart);
      const closers = bracketClosers(header);
      if (
        closers === undefined ||
        !syntax(
          `callback:${start}:${rootStart}`,
          `const value = <div>${header} null${closers}</div>;`,
        )
      )
        return undefined;
      const mark = pending.length;
      const body = jsx(root);
      const rest = text.slice(body.end).replace(/[\s;]/gu, "");
      if (
        body.pieces[0]?.input === undefined ||
        rest.length >= closers.length ||
        !closers.startsWith(rest)
      ) {
        pending.length = mark;
        return undefined;
      }
      if (body.end < text.length)
        pending.push(
          Object.freeze({
            input: range(body.end - base, text.length - base),
            reason: "Callback closing syntax is unfinished",
          }),
        );
      return {
        pieces: [
          received(start, rootStart),
          ...body.pieces,
          { ...synthetic(closers, "Close the unfinished callback"), closes: start },
        ],
        complete: false,
        end: text.length,
        content: body.content,
      };
    }
    type Component = {
      fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
      statement: ts.Statement;
    };
    const components: Component[] = [];
    for (const statement of sf.statements) {
      if (ts.isFunctionDeclaration(statement)) components.push({ fn: statement, statement });
      else if (ts.isExportAssignment(statement)) {
        const expression = unwrap(statement.expression);
        if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression))
          components.push({ fn: expression, statement });
      } else if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.length === 1
      ) {
        const init = statement.declarationList.declarations[0]!.initializer;
        if (
          init !== undefined &&
          (ts.isArrowFunction(unwrap(init)) || ts.isFunctionExpression(unwrap(init)))
        ) {
          components.push({
            fn: unwrap(init) as ts.ArrowFunction | ts.FunctionExpression,
            statement,
          });
        }
      }
    }
    // Complete prefixes consisting only of imports/setup cannot replace an unseen component.
    // After a component arrives, later complete declarations requalify its ordinary bindings.
    const hasComponent = components.some(({ fn }) => {
      if (fn.body === undefined) return false;
      if (!ts.isBlock(fn.body)) return jsxRoot(unwrap(fn.body));
      return fn.body.statements.some(
        (statement) =>
          ts.isReturnStatement(statement) &&
          statement.expression !== undefined &&
          jsxRoot(unwrap(statement.expression)),
      );
    });
    if (!hasComponent) throw new Pending("Waiting for a component JSX return");
    if (
      splice === undefined &&
      text.trimEnd().match(/[;}]$/u) &&
      sf.parseDiagnostics.length === 0
    ) {
      return candidate([received(0, text.length)], []);
    }
    const component = components.at(-1);
    if (component === undefined) throw new Pending("Waiting for a component declaration");
    const { fn, statement } = component;
    if (
      fn.asteriskToken !== undefined ||
      fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
    ) {
      throw new Pending("Async and generator components require complete source");
    }
    if (fn.body === undefined) throw new Pending("Waiting for the component body");
    let expression: ts.Expression | undefined;
    const block = ts.isBlock(fn.body);
    if (block) {
      const ret = fn.body.statements.at(-1);
      if (ret === undefined || !ts.isReturnStatement(ret))
        throw new Pending("Waiting for completed setup and a direct JSX return");
      expression = ret.expression;
    } else expression = fn.body;
    if (expression === undefined) throw new Pending("Waiting for a direct JSX return");
    const root = unwrap(expression);
    if (!jsxRoot(root)) throw new Pending("Waiting for a direct JSX return");
    const rootStart = root.getStart(sf);
    const expressionStart = expression.getStart(sf);
    // Keep authored parenthesis tokens in the header and mirror only that received opening count.
    const parentheses = text.slice(expressionStart, rootStart);
    const scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      true,
      ts.LanguageVariant.JSX,
      parentheses,
    );
    let openingCount = 0;
    for (
      let token = scanner.scan();
      token !== ts.SyntaxKind.EndOfFileToken;
      token = scanner.scan()
    ) {
      if (token !== ts.SyntaxKind.OpenParenToken)
        throw new Pending("Waiting for a direct JSX expression");
      openingCount++;
    }
    const suffix = ")".repeat(openingCount) + (block ? ";\n}" : ";");
    const header = text.slice(0, rootStart);
    if (!syntax(`setup:${rootStart}`, header + "null" + suffix))
      throw new Invalid("Completed setup or preceding declarations are malformed");
    const body = jsx(root);
    if (body.pieces.length === 1 && body.pieces[0]!.input === undefined)
      throw new Pending("Waiting for a complete opening tag");
    // Empty containers would replace the saved page with a blank one (a rewrite's outer <main>).
    if (splice === undefined && !body.content) throw new Pending("Waiting for rendered content");
    const pieces = [received(0, rootStart), ...body.pieces];
    if (body.complete) {
      if (splice !== undefined)
        throw new Invalid("The inserted text closes the markup it is inserted in");
      const remainder = text.slice(body.end);
      // Only unfinished component punctuation may be synthesized. Never drop a received statement,
      // declaration, comment, or scope change after the JSX in order to obtain a runnable module.
      if (
        /^[\s);}]*$/u.test(remainder) &&
        remainder.replace(/\s/gu, "").split(")").length - 1 > openingCount
      ) {
        throw new Invalid("Unexpected closing parenthesis after JSX");
      }
      if (!/^[\s);}]*$/u.test(remainder))
        throw new Pending("Following source must complete before the module can requalify");
      if (sf.statements.some((other) => other !== statement && other.getStart(sf) >= body.end)) {
        throw new Pending("Following declarations are incomplete");
      }
      // A real completed body with an erroneous suffix is malformed, not an open component.
      const completeBody =
        block &&
        fn.body.getLastToken(sf)?.kind === ts.SyntaxKind.CloseBraceToken &&
        fn.body.getLastToken(sf)!.getWidth(sf) > 0;
      if (completeBody) throw new Invalid("Received component closing syntax is malformed");
      pending.push(
        Object.freeze({
          input: range(body.end, text.length),
          reason: "Component closing syntax is unfinished",
        }),
      );
    }
    if (splice === undefined) {
      pieces.push(synthetic(suffix, "Close the unfinished component"));
      return candidate(pieces, pending);
    }
    // A splice: `before`'s own pieces, which must be exactly its received text, then the inserted
    // text's, then the closers of the containers open at the end of `before`, which `after` holds.
    let at = -base,
      next = 0;
    for (; at < 0; next++) {
      const input = pieces[next]?.input;
      if (input?.start !== at)
        throw new Pending("The text before the insertion does not end between JSX children");
      at = input.end;
    }
    // A received piece crossing the insertion point would drop the start of the inserted text.
    if (at !== 0)
      throw new Pending("The text before the insertion does not end between JSX children");
    const tail = pieces.slice(next);
    const depth = open?.length ?? tail.length;
    const closers = tail.slice(tail.length - depth);
    if (
      depth === 0 ||
      closers.length !== depth ||
      closers.some(
        (piece, index) =>
          piece.closes === undefined || (open !== undefined && piece.closes !== open[index]),
      )
    )
      throw new Invalid("The inserted text closes the markup it is inserted in");
    if (open === undefined) {
      // The probe of `before` alone.
      open = closers.map((piece) => piece.closes!);
      return { kind: "unchanged" };
    }
    const inserted = tail.slice(0, tail.length - depth);
    // As for a write, only rendered content paints: here the inserted text's own.
    if (!inserted.some((piece) => piece.content)) throw new Pending("Waiting for rendered content");
    return candidate(
      [
        { text: before, reason: "Text before the insertion", kept: true },
        ...inserted,
        { text: after, reason: "Text after the insertion", kept: true },
      ],
      pending,
    );
  }
  // A splice holds every projection unless `before` alone ends between a component's JSX children.
  if (splice !== undefined) {
    try {
      project();
    } catch (error) {
      if (!(error instanceof Pending || error instanceof Invalid)) throw error;
    }
    if (open === undefined)
      invalid = "The text before the insertion does not end between JSX children";
  }
  const held = (reason: string): PartialComponentProjectionV1 => {
    invalid = reason;
    return { kind: splice === undefined ? "invalid" : "pending", reason };
  };
  return Object.freeze({
    get work() {
      return Object.freeze({ ...work });
    },
    project(prefix: string): PartialComponentProjectionV1 {
      if (invalid !== undefined) return held(invalid);
      if (!prefix.startsWith(streamed)) return held("Source prefix changed after binding");
      if (prefix === streamed) return { kind: "unchanged" };
      const oldLength = text.length;
      streamed = prefix;
      text = before + prefix;
      sf = ts.updateSourceFile(
        sf,
        text,
        ts.createTextChangeRange(ts.createTextSpan(oldLength, 0), text.length - oldLength),
      ) as Parsed;
      work.incrementalParses++;
      try {
        return project();
      } catch (error) {
        if (error instanceof Invalid) return held(error.message);
        if (error instanceof Pending) return { kind: "pending", reason: error.message };
        throw error;
      }
    },
  });
}

/**
 * Where a projection's newest received bytes render (follow the stream's indicator): among the
 * element rows of the projected module's top-level components (`rows`, the candidate's roster
 * rows of that module, spans in `source`, the projected source), the innermost one covering the
 * end of the last received output range, less its trailing whitespace (the whitespace between two
 * siblings is received once the next tag starts, and belongs to the sibling before it), then the
 * element sites enclosing it in its component, innermost first, at most `max`. Undefined when no
 * element covers that end: the bytes ended outside every component's markup, as a prefix that is
 * complete syntax does.
 */
export function partialComponentSiteV1(
  manifest: Pick<PartialComponentManifestV1, "received">,
  rows: readonly AuthoredSiteRosterRow[],
  max: number,
  source: string,
): Readonly<{ component: string; ids: readonly string[] }> | undefined {
  let at = manifest.received.at(-1)?.output.end;
  if (at === undefined) return undefined;
  while (at > 0 && /\s/u.test(source[at - 1]!)) at--;
  type Element = Extract<AuthoredSiteRosterRow, { kind: "element" }>;
  /** The top-level component an element row is written in. */
  const componentOf = (row: AuthoredSiteRosterRow): string | undefined =>
    row.kind === "element" &&
    row.ref.container.kind === "declaration" &&
    row.ref.container.declaration.scope === "module"
      ? row.ref.container.declaration.localName
      : undefined;
  let inner: Element | undefined;
  for (const row of rows)
    if (
      componentOf(row) !== undefined &&
      row.span.start < at &&
      at <= row.span.end &&
      (inner === undefined || row.span.end - row.span.start < inner.span.end - inner.span.start)
    )
      inner = row as Element;
  if (inner === undefined) return undefined;
  const component = componentOf(inner)!;
  const bySite = new Map<string, Element>();
  for (const row of rows)
    if (componentOf(row) === component) bySite.set(row.ref.siteId, row as Element);
  const ids: string[] = [];
  for (let row: Element | undefined = inner; row !== undefined && ids.length < max;) {
    ids.push(row.ref.siteId);
    const parent: Element["syntacticParent"] = row.syntacticParent;
    row =
      parent?.container.kind === "declaration" &&
      parent.container.declaration.scope === "module" &&
      parent.container.declaration.localName === component
        ? bySite.get(parent.siteId)
        : undefined;
  }
  return Object.freeze({ component, ids: Object.freeze(ids) });
}

/**
 * The catalog's disclosure components: a page holds one open while a stream writes inside it.
 * The four dialog roots only; a `TabsContent` is not one.
 */
const CATALOG_DISCLOSURES: ReadonlySet<string> = new Set([
  "Dialog",
  "Sheet",
  "Drawer",
  "AlertDialog",
]);

/**
 * The members of `site.ids` that are catalog disclosure elements (the focus's `reveal`),
 * innermost first: an element whose head is the module's import of `Dialog`, `Sheet`, `Drawer` or
 * `AlertDialog` from `karst/catalog` under any local name, or that member of a namespace import of
 * it. A project component of one of those names is none: its head names a
 * declaration, not that import. `rows` are the roster rows `site` was mapped from and `imports`
 * the same unit's import rows.
 */
export function partialComponentRevealV1(
  site: Readonly<{ component: string; ids: readonly string[] }>,
  rows: readonly AuthoredSiteRosterRow[],
  imports: readonly Readonly<{ local: string; imported: string; specifier: string }>[],
): readonly string[] {
  /** Local name to the catalog export it binds; `*` for a namespace. */
  const catalog = new Map<string, string>();
  for (const row of imports)
    if (
      row.specifier === "karst/catalog" &&
      (row.imported === "*" || CATALOG_DISCLOSURES.has(row.imported))
    )
      catalog.set(row.local, row.imported);
  if (catalog.size === 0) return [];
  const disclosures = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "element" || row.head.kind !== "component") continue;
    const { container } = row.ref;
    if (
      container.kind !== "declaration" ||
      container.declaration.scope !== "module" ||
      container.declaration.localName !== site.component ||
      // An import binding is this module's own; a project import's head names its declaration.
      row.head.binding.scope !== "module" ||
      row.head.binding.modulePath !== container.declaration.modulePath
    )
      continue;
    const imported = catalog.get(row.head.binding.localName);
    const members = row.head.members ?? [];
    if (
      imported === "*"
        ? members.length === 1 && CATALOG_DISCLOSURES.has(members[0]!)
        : imported !== undefined && members.length === 0
    )
      disclosures.add(row.ref.siteId);
  }
  return site.ids.filter((id) => disclosures.has(id));
}

/**
 * A relative import's names: export name to local name for each used only as a JSX tag, and the
 * export names imported only as types; null when no stand-in may serve it.
 */
type ImportedNames = Readonly<{
  components: ReadonlyMap<string, string>;
  types: ReadonlySet<string>;
}>;
type RelativeImport = Readonly<{ specifier: string; names: ImportedNames | null }>;
function relativeImports(source: string): readonly RelativeImport[] {
  const file = parse(source);
  const imports = file.statements.filter(
    (statement): statement is ts.ImportDeclaration & { moduleSpecifier: ts.StringLiteral } =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      /^\.\.?\//u.test(statement.moduleSpecifier.text),
  );
  if (imports.length === 0) return [];
  // Identifiers outside import declarations and JSX tag names.
  const used = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node)) used.add(node.text);
    const tag =
      (ts.isJsxOpeningElement(node) ||
        ts.isJsxSelfClosingElement(node) ||
        ts.isJsxClosingElement(node)) &&
      ts.isIdentifier(node.tagName)
        ? node.tagName
        : undefined;
    ts.forEachChild(node, (child) => {
      if (child !== tag) visit(child);
    });
  };
  visit(file);
  return imports.map((statement) => {
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    // Side-effect, default type-only and namespace imports get none.
    if (
      clause === undefined ||
      (clause.isTypeOnly && clause.name !== undefined) ||
      (bindings !== undefined && !ts.isNamedImports(bindings))
    )
      return { specifier, names: null };
    const components = new Map<string, string>();
    const types = new Set<string>();
    if (clause.name !== undefined) components.set("default", clause.name.text);
    for (const element of bindings?.elements ?? []) {
      const exported = element.propertyName ?? element.name;
      if (!ts.isIdentifier(exported)) return { specifier, names: null };
      if (!clause.isTypeOnly && !element.isTypeOnly)
        components.set(exported.text, element.name.text);
      else if (exported.text === "default") return { specifier, names: null };
      else types.add(exported.text);
    }
    for (const local of components.values())
      if (!/^[A-Z]/u.test(local) || used.has(local)) return { specifier, names: null };
    return { specifier, names: { components, types } };
  });
}

export type PartialImportFileV1 = Readonly<{ path: string; source: string }>;
/**
 * Stand-in modules for project modules a streamed call imports but has not written yet. Each
 * exports, for every capitalized name the written modules import from it and use only as a JSX
 * tag name, a stand-in component (`standInBody`), and for every name imported only as a type,
 * `any`; a module any written module imports in another way gets none. `known` holds every path
 * of the working source and the call's request, so a module the call writes, partly or
 * completely, replaces its stand-in. Each module's imports are read once per exact source;
 * resolution against `known` runs on every call.
 */
export function createPartialImportStandInsV1(): (
  written: readonly PartialImportFileV1[],
  known: Pick<ReadonlySet<string>, "has">,
) => readonly PartialImportFileV1[] {
  const read = new Map<string, { source: string; imports: readonly RelativeImport[] }>();
  return (written, known) => {
    const targets = new Map<
      string,
      { components: Map<string, string>; types: Set<string> } | null
    >();
    for (const { path, source } of written) {
      let file = read.get(path);
      if (file?.source !== source) {
        file = { source, imports: relativeImports(source) };
        read.set(path, file);
      }
      for (const { specifier, names } of file.imports) {
        let missing: boolean;
        try {
          missing = resolveProjectSpecifier(path, specifier, known).kind === "missing";
        } catch {
          // A `.ts`/`.tsx` twin: the gate refuses it.
          missing = false;
        }
        if (!missing) continue;
        const joined = joinRelative(path, specifier)!;
        const target = /\.tsx?$/u.test(joined) ? joined : `${joined}.tsx`;
        const merged = targets.get(target);
        if (names === null || merged === null) {
          targets.set(target, null);
          continue;
        }
        const into = merged ?? { components: new Map<string, string>(), types: new Set<string>() };
        for (const [exported, local] of names.components) into.components.set(exported, local);
        for (const exported of names.types) into.types.add(exported);
        targets.set(target, into);
      }
    }
    const standIns: PartialImportFileV1[] = [];
    for (const [path, names] of [...targets].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (names === null) continue;
      const jsx = path.endsWith(".tsx");
      // A type alias and a function may share a name: a name imported both ways gets both.
      const exports = [...new Set([...names.components.keys(), ...names.types])]
        .sort()
        .flatMap((exported) => {
          const local = names.components.get(exported);
          return [
            ...(names.types.has(exported) ? [`export type ${exported} = any;\n`] : []),
            ...(local === undefined
              ? []
              : [
                  exported === "default"
                    ? `export default function (_props: unknown) { ${standInBody(local, jsx)} }\n`
                    : `export function ${exported}(_props: unknown) { ${standInBody(exported, jsx)} }\n`,
                ]),
          ];
        });
      standIns.push({ path, source: exports.join("") });
    }
    return standIns;
  };
}
