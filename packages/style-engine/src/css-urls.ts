/** CSS resource-token walker shared by rewriting and final inspection. */

export type CssResourceRef = {
  readonly kind: "url" | "local";
  readonly start: number;
  readonly end: number;
  readonly value: string;
};

function skipWs(value: string, index: number): number {
  let i = index;
  while (i < value.length) {
    const char = value[i]!;
    if (char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f") {
      i += 1;
      continue;
    }
    if (char === "/" && value[i + 1] === "*") {
      const close = value.indexOf("*/", i + 2);
      if (close === -1) return value.length;
      i = close + 2;
      continue;
    }
    break;
  }
  return i;
}

function cssEscapedChar(hex: string): string {
  const code = Number.parseInt(hex, 16);
  if (
    !Number.isInteger(code) ||
    code === 0 ||
    (code >= 0xd800 && code <= 0xdfff) ||
    code > 0x10ffff
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(code);
}

function parseCssEscape(
  value: string,
  index: number,
): { readonly char: string; readonly end: number } {
  const next = value[index + 1];
  if (next === undefined) return { char: "\\", end: index + 1 };
  if (next === "\n" || next === "\f") return { char: "", end: index + 2 };
  if (next === "\r") return { char: "", end: value[index + 2] === "\n" ? index + 3 : index + 2 };
  const hex = /^[0-9a-fA-F]{1,6}/u.exec(value.slice(index + 1));
  if (hex) {
    const consumed = hex[0].length;
    let end = index + 1 + consumed;
    if (value[end] === " ") end += 1;
    return { char: cssEscapedChar(hex[0]), end };
  }
  return { char: next === "\u0000" ? "\uFFFD" : next, end: index + 2 };
}

function isNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;
}

function isNameContinue(code: number): boolean {
  return isNameStart(code) || (code >= 48 && code <= 57) || code === 45;
}

function startsWithValidEscape(value: string, index: number): boolean {
  const next = value[index + 1];
  return (
    value[index] === "\\" && next !== undefined && next !== "\n" && next !== "\r" && next !== "\f"
  );
}

function wouldStartIdent(value: string, index: number): boolean {
  const char = value[index];
  if (char === undefined) return false;
  if (char === "-") {
    const next = value[index + 1];
    if (next === "-") return true;
    if (next !== undefined && isNameStart(next.charCodeAt(0))) return true;
    return startsWithValidEscape(value, index + 1);
  }
  return isNameStart(char.charCodeAt(0)) || startsWithValidEscape(value, index);
}

function parseIdent(
  value: string,
  index: number,
): { readonly text: string; readonly end: number } | undefined {
  if (!wouldStartIdent(value, index)) return undefined;
  let text = "";
  let i = index;
  while (i < value.length) {
    const char = value[i]!;
    if (isNameContinue(char.charCodeAt(0))) {
      text += char === "\u0000" ? "\uFFFD" : char;
      i += 1;
      continue;
    }
    if (startsWithValidEscape(value, i)) {
      const escaped = parseCssEscape(value, i);
      text += escaped.char;
      i = escaped.end;
      continue;
    }
    break;
  }
  if (i === index) return undefined;
  return { text, end: i };
}

function parseUnquotedLocal(
  value: string,
  index: number,
): { readonly text: string; readonly end: number } | undefined {
  const first = parseIdent(value, index);
  if (first === undefined) return undefined;
  const parts = [first.text];
  let i = first.end;
  while (true) {
    const afterWs = skipWs(value, i);
    if (afterWs === i) break;
    const next = parseIdent(value, afterWs);
    if (next === undefined) break;
    parts.push(next.text);
    i = next.end;
  }
  return { text: parts.join(" "), end: i };
}

function parseQuoted(
  value: string,
  index: number,
): { readonly text: string; readonly end: number } | undefined {
  const quote = value[index];
  if (quote !== '"' && quote !== "'") return undefined;
  let text = "";
  let i = index + 1;
  while (i < value.length) {
    const char = value[i]!;
    if (char === quote) return { text, end: i + 1 };
    if (char === "\\") {
      const escaped = parseCssEscape(value, i);
      text += escaped.char;
      i = escaped.end;
      continue;
    }
    text += char === "\u0000" ? "\uFFFD" : char;
    i += 1;
  }
  return undefined;
}

function parseUnquotedUrl(
  value: string,
  index: number,
): { readonly text: string; readonly end: number } | undefined {
  let text = "";
  let i = index;
  while (i < value.length) {
    const char = value[i]!;
    if (char === ")") return { text, end: i };
    if (char === "\\") {
      const escaped = parseCssEscape(value, i);
      text += escaped.char;
      i = escaped.end;
      continue;
    }
    if (char === '"' || char === "'" || char === "(" || /\s/u.test(char)) return undefined;
    text += char === "\u0000" ? "\uFFFD" : char;
    i += 1;
  }
  return undefined;
}

function parseFunction(
  value: string,
  index: number,
  name: "url" | "local",
): CssResourceRef | undefined {
  if (value.slice(index, index + name.length).toLowerCase() !== name) return undefined;
  if (value[index + name.length] !== "(") return undefined;
  let i = skipWs(value, index + name.length + 1);
  const quoted = parseQuoted(value, i);
  let inner: string;
  if (quoted !== undefined) {
    inner = quoted.text;
    i = skipWs(value, quoted.end);
  } else if (name === "url") {
    const unquoted = parseUnquotedUrl(value, i);
    if (unquoted === undefined) return undefined;
    inner = unquoted.text;
    i = skipWs(value, unquoted.end);
  } else {
    const unquoted = parseUnquotedLocal(value, i);
    if (unquoted === undefined) return undefined;
    inner = unquoted.text;
    i = skipWs(value, unquoted.end);
  }
  if (value[i] !== ")") return undefined;
  return { kind: name, start: index, end: i + 1, value: inner };
}

/**
 * Collect `url()` and `local()` function tokens outside of CSS strings.
 * image-set/at-rule params are ordinary values: walk those strings with this.
 *
 * FILE / COMMENT (security triage, 2026-11-18), two URL forms this collector does not see:
 * - A bare string in `image-set("https://evil/x" 1x)` is a URL but not a `url()` token, so raw
 *   inspection admits it; only Lightning rewriting it to `url(...)` before final inspection
 *   refuses it.
 * - `src("https://evil/x")` (CSS Values 4) passes raw and post-Lightning inspection; no shipping
 *   browser loads `src()` yet.
 * Closing both means treating strings inside `image-set()` and `src()` as URLs here.
 */
export function collectCssResourceRefs(value: string): readonly CssResourceRef[] {
  const refs: CssResourceRef[] = [];
  let quote: '"' | "'" | undefined;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (quote !== undefined) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    const rest = value.slice(index, index + 6).toLowerCase();
    if (rest.startsWith("url(") || rest.startsWith("local(")) {
      const name = rest.startsWith("url(") ? "url" : "local";
      const parsed = parseFunction(value, index, name);
      if (parsed !== undefined) {
        refs.push(parsed);
        index = parsed.end - 1;
      }
    }
  }
  return refs;
}

export function splitUrlFragment(value: string): {
  readonly locator: string;
  readonly fragment: string;
} {
  const hash = value.indexOf("#");
  if (hash <= 0) {
    return hash === 0 ? { locator: "", fragment: value } : { locator: value, fragment: "" };
  }
  return { locator: value.slice(0, hash), fragment: value.slice(hash) };
}
