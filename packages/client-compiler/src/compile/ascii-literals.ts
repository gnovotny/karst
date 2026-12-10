import { types as t } from "@babel/core";

import { ClientCompileError } from "./contracts";

/** A replacement of `code.slice(start, end)`. */
export interface AsciiLiteralEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * `code` with each edit's range replaced by its text: the kept slices and edit texts in start
 * order, joined once, so a chunk costs its length plus its edits rather than one copy per edit.
 * Overlapping edits have no single result and are refused.
 */
export function applyEdits(code: string, edits: readonly AsciiLiteralEdit[], name: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    if (edit.start < at)
      throw new ClientCompileError(
        "<ecosystem>",
        "closure",
        `${name}: two edits overlap at offset ${edit.start}`,
      );
    parts.push(code.slice(at, edit.start), edit.text);
    at = edit.end;
  }
  parts.push(code.slice(at));
  return parts.join("");
}

const NON_ASCII = /[\u0080-\uffff]/;
const hex = (unit: number) => `\\u${unit.toString(16).padStart(4, "0")}`;

/**
 * `literal` (the source text of a string, regex or template part) with each non-ASCII code unit
 * written as a `\u` escape, which every one of those forms reads as the same code unit. A
 * backslash before the unit escapes it (a backslash and a character read as the character), so
 * the backslash goes with it; before U+2028 or U+2029 it is a line continuation, which reads as
 * nothing.
 */
function escapedLiteral(literal: string): string {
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

/**
 * Edits that write the non-ASCII code units of `file`'s regex literals, string literals and
 * untagged template parts as escapes, and of its comments as `\u` text; nodes inside a `skip`
 * range are left alone (their caller replaces the range). One non-ASCII character makes an engine
 * hold the whole module source at two bytes per character. A tagged template's raw text is
 * observable, so it stays as written, as do identifiers.
 */
export function asciiLiteralEdits(
  code: string,
  file: t.File,
  skip: readonly { readonly start: number; readonly end: number }[],
): AsciiLiteralEdit[] {
  if (!NON_ASCII.test(code)) return [];
  const edits: AsciiLiteralEdit[] = [];
  for (const comment of file.comments ?? []) {
    const text = code.slice(comment.start!, comment.end!);
    if (NON_ASCII.test(text))
      edits.push({
        start: comment.start!,
        end: comment.end!,
        // A line terminator inside a block comment stays one.
        text: text.replace(/[\u0080-\uffff]/g, (unit) =>
          unit === "\u2028" || unit === "\u2029" ? "\n" : hex(unit.charCodeAt(0)),
        ),
      });
  }
  const edit = (node: t.Node) => {
    const text = code.slice(node.start!, node.end!);
    if (!NON_ASCII.test(text)) return;
    if (skip.some((range) => node.start! >= range.start && node.start! < range.end)) return;
    edits.push({ start: node.start!, end: node.end!, text: escapedLiteral(text) });
  };
  const visit = (node: t.Node, tagged: boolean): void => {
    if (t.isStringLiteral(node) || t.isRegExpLiteral(node)) return edit(node);
    if (t.isTemplateElement(node)) {
      if (!tagged) edit(node);
      return;
    }
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const value = (node as unknown as Record<string, unknown>)[key];
      const childTagged = t.isTaggedTemplateExpression(node) && key === "quasi";
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child !== null && typeof child === "object" && "type" in child)
          visit(
            child as t.Node,
            childTagged || (tagged && t.isTemplateLiteral(node) && key === "quasis"),
          );
      }
    }
  };
  visit(file.program, false);
  return edits;
}
