/** CSS selector class decoding shared by classification and utility normalization. */
function hexEscapeCodePoint(hex: string): string {
  const code = Number.parseInt(hex, 16);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  return String.fromCodePoint(code);
}

function readIdentChar(
  input: string,
  index: number,
  start: boolean,
): { readonly char: string; readonly end: number } | undefined {
  const char = input[index];
  if (char === undefined) return undefined;
  if (char === "\\") {
    const next = input[index + 1];
    if (next === undefined || next === "\n" || next === "\r") return undefined;
    if (/[0-9a-fA-F]/u.test(next)) {
      let hex = next;
      let end = index + 2;
      while (end < input.length && hex.length < 6 && /[0-9a-fA-F]/u.test(input[end]!)) {
        hex += input[end]!;
        end += 1;
      }
      if (input[end] === " ") end += 1;
      return { char: hexEscapeCodePoint(hex), end };
    }
    return { char: next, end: index + 2 };
  }
  if (start) {
    if (/[A-Za-z_]/u.test(char) || char.charCodeAt(0) > 0x7f) return { char, end: index + 1 };
    return undefined;
  }
  if (/[A-Za-z0-9_-]/u.test(char) || char.charCodeAt(0) > 0x7f) return { char, end: index + 1 };
  return undefined;
}

function parseIdent(
  input: string,
  start: number,
): { readonly value: string; readonly end: number } | undefined {
  let index = start;
  let value = "";
  if (input[index] === "-") {
    value = "-";
    index += 1;
  }
  const first = readIdentChar(input, index, true);
  if (first === undefined) return undefined;
  value += first.char;
  index = first.end;
  while (index < input.length) {
    const next = readIdentChar(input, index, false);
    if (next === undefined) break;
    value += next.char;
    index = next.end;
  }
  return { value, end: index };
}

function skipQuoted(input: string, start: number, quote: "'" | '"'): number {
  let escaped = false;
  for (let index = start + 1; index < input.length; index += 1) {
    const char = input[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === quote) return index + 1;
  }
  return input.length;
}

function skipAttribute(input: string, start: number): number {
  for (let index = start + 1; index < input.length; index += 1) {
    const char = input[index]!;
    if (char === '"' || char === "'") {
      index = skipQuoted(input, index, char) - 1;
      continue;
    }
    if (char === "]") return index + 1;
  }
  return input.length;
}

export function classNamesInSelector(selector: string): readonly string[] {
  const names: string[] = [];
  let index = 0;
  while (index < selector.length) {
    const char = selector[index]!;
    if (char === '"' || char === "'") {
      index = skipQuoted(selector, index, char);
      continue;
    }
    if (char === "[") {
      index = skipAttribute(selector, index);
      continue;
    }
    if (char === ".") {
      const ident = parseIdent(selector, index + 1);
      if (ident !== undefined) {
        names.push(ident.value);
        index = ident.end;
        continue;
      }
    }
    index += 1;
  }
  return Object.freeze(names);
}
