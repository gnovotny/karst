// Release and browser-shell builds share this output pass.
import { createRequire } from "node:module";

const ts = createRequire(import.meta.url)("@typescript/typescript6");

const NON_ASCII = /[\u0080-\uffff]/g;
/** Unicode whitespace JavaScript accepts between tokens. */
const WHITESPACE = /^[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]$/u;

const hex = (unit) => `\\u${unit.toString(16).padStart(4, "0")}`;

/**
 * `literal` (the source of a string, regex or untagged template part) with each non-ASCII code
 * unit written as a `\u` escape, which each of those forms reads as the same code unit. A
 * backslash before the unit escapes it (a backslash and a character read as the character), so
 * the backslash goes with it; before U+2028 or U+2029 it is a line continuation, which reads as
 * nothing.
 */
function escapedLiteral(literal) {
  let out = "";
  for (let index = 0; index < literal.length; index += 1) {
    const unit = literal.charCodeAt(index);
    if (unit < 0x80) {
      out += literal[index];
      continue;
    }
    let slashes = 0;
    while (out.length > slashes && out[out.length - 1 - slashes] === "\\") slashes += 1;
    if (slashes % 2 === 1) {
      out = out.slice(0, -1);
      if (unit === 0x2028 || unit === 0x2029) continue;
    }
    out += hex(unit);
  }
  return out;
}

/** `identifier` with each non-ASCII character as an identifier escape (`\u{...}`). */
function escapedIdentifier(identifier) {
  let out = "";
  for (const character of identifier) {
    const point = character.codePointAt(0);
    out += point < 0x80 ? character : `\\u{${point.toString(16)}}`;
  }
  return out;
}

/**
 * `text` (a JavaScript module) written in ASCII where that keeps its meaning: one non-ASCII
 * character makes V8 hold the whole source at two bytes per character, and esbuild's and
 * Rolldown's output keep regex literals, raw templates and comments as written.
 *
 * - String, regex and untagged template literals: each non-ASCII code unit as a `\u` escape.
 * - Identifiers: identifier escapes.
 * - Comments: each code unit as `\u` text; Unicode whitespace between tokens: a space, and a
 *   line terminator (U+2028, U+2029) a newline.
 *
 * A tagged template's raw text is observable, so its characters stay, as does all of a module
 * that holds JSX or does not parse cleanly. Text without non-ASCII is returned as is.
 */
export function asciiJavaScript(text, fileName = "module.js") {
  /** Offsets of the non-ASCII code units, ascending. */
  const hits = [];
  NON_ASCII.lastIndex = 0;
  for (let match = NON_ASCII.exec(text); match !== null; match = NON_ASCII.exec(text))
    hits.push(match.index);
  if (hits.length === 0) return text;
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  if (source.parseDiagnostics.length > 0) return text;
  /** Whether a non-ASCII unit lies in `[start, end)`. */
  const holds = (start, end) => {
    let low = 0;
    let high = hits.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (hits[middle] < start) low = middle + 1;
      else high = middle;
    }
    return low < hits.length && hits[low] < end;
  };
  /** Leaf tokens that hold non-ASCII: [start, end, kind]. */
  const tokens = [];
  let jsx = false;
  const leaf = (node, kind) => {
    const start = node.getStart(source);
    if (holds(start, node.end)) tokens.push([start, node.end, kind]);
  };
  const visit = (node, tagged) => {
    if (!holds(node.pos, node.end)) return;
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.RegularExpressionLiteral:
        return leaf(node, "literal");
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TemplateHead:
      case ts.SyntaxKind.TemplateMiddle:
      case ts.SyntaxKind.TemplateTail:
        return leaf(node, tagged ? "raw" : "literal");
      case ts.SyntaxKind.Identifier:
      case ts.SyntaxKind.PrivateIdentifier:
        return leaf(node, "identifier");
      case ts.SyntaxKind.JsxElement:
      case ts.SyntaxKind.JsxSelfClosingElement:
      case ts.SyntaxKind.JsxFragment:
        // JSX reads attribute strings and text verbatim, and names take no escapes.
        jsx = true;
        return;
      case ts.SyntaxKind.TaggedTemplateExpression:
        visit(node.tag, false);
        return visit(node.template, true);
      case ts.SyntaxKind.TemplateExpression:
        visit(node.head, tagged);
        for (const span of node.templateSpans) {
          visit(span.expression, false);
          visit(span.literal, tagged);
        }
        return;
      default:
        ts.forEachChild(node, (child) => visit(child, false));
    }
  };
  visit(source, false);
  if (jsx) return text;
  tokens.sort((left, right) => left[0] - right[0]);
  let output = "";
  let at = 0;
  let token = 0;
  for (const index of hits) {
    if (index < at) continue;
    while (token < tokens.length && tokens[token][1] <= index) token += 1;
    const [start, end, kind] = tokens[token] ?? [Infinity, Infinity, ""];
    if (start <= index) {
      if (kind === "raw") continue;
      const original = text.slice(start, end);
      output +=
        text.slice(at, start) +
        (kind === "identifier" ? escapedIdentifier(original) : escapedLiteral(original));
      at = end;
      continue;
    }
    // Between tokens: a comment or whitespace.
    const unit = text.charCodeAt(index);
    output +=
      text.slice(at, index) +
      (unit === 0x2028 || unit === 0x2029 ? "\n" : WHITESPACE.test(text[index]) ? " " : hex(unit));
    at = index + 1;
  }
  return output + text.slice(at);
}
