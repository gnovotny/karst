import { parseSync } from "@babel/core";
import { expect, test } from "vitest";

import {
  applyEdits,
  asciiLiteralEdits,
  type AsciiLiteralEdit,
} from "../src/compile/ascii-literals";

/** `code` with its ASCII edits applied. */
function ascii(
  code: string,
  skip: readonly { readonly start: number; readonly end: number }[] = [],
): string {
  const file = parseSync(code, { babelrc: false, configFile: false, sourceType: "module" })!;
  let text = code;
  for (const edit of asciiLiteralEdits(code, file, skip).sort((a, b) => b.start - a.start))
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return text;
}

// Built from escapes so this file stays ASCII: each value holds the literal characters.
const E = "\u00e9";
const LS = "\u2028";
const SMILE = "\ud83d\ude00";

test("strings, untagged templates and regexes are written in ASCII with the same values", () => {
  const values = [
    `"a${E}b"`,
    `'\\${E}'`,
    `"\\\\${E}"`,
    `"x\\${LS}y"`,
    `"${SMILE}"`,
    `\`t${E}\${1 + 1}m${E}\${2}e${E}\``,
    `\`\\${E}\``,
    `/[${E}${SMILE}]+/u.source`,
    `/${E}+/i.test("${E.toUpperCase()}")`,
    `({ "k${E}": 1 })["k${E}"]`,
    `[/* ${E}${LS}${SMILE} */ 1] // ${E}`,
    `[/${SMILE}/u.test("${SMILE}"), "${SMILE}", \`${SMILE}\`]`,
  ];
  for (const value of values) {
    const code = `export default ${value};`;
    const rewritten = ascii(code);
    expect(rewritten, value).not.toMatch(/[\u0080-\uffff]/);
    const evaluate = (text: string) =>
      // eslint-disable-next-line typescript/no-implied-eval
      new Function(`return ${text.slice("export default ".length, -1)}`)() as unknown;
    const before = evaluate(code);
    const after = evaluate(rewritten);
    // A regex `source` keeps the escape's spelling; the pattern still matches the same text.
    if (value.endsWith(".source"))
      expect(new RegExp(after as string, "u").test(`${E}${SMILE}`)).toBe(true);
    else expect(after, value).toEqual(before);
  }
});

test("a tagged template's raw text and skipped nodes are left as they are", () => {
  const tagged = `export default String.raw\`${E}\`;`;
  expect(ascii(tagged)).toBe(tagged);
  const code = `import "./${E}.js"; export default "${E}";`;
  const rewritten = ascii(code, [{ start: code.indexOf('"'), end: code.indexOf(";") }]);
  expect(rewritten).toBe(`import "./${E}.js"; export default "\\u00e9";`);
  // A node inside a skipped range, such as a template import specifier's element, is left too.
  const dynamic = `export default import(\`./${E}.js\`);`;
  expect(ascii(dynamic, [{ start: dynamic.indexOf("`"), end: dynamic.lastIndexOf(")") }])).toBe(
    dynamic,
  );
  expect(ascii("export default 'plain';")).toBe("export default 'plain';");
});

/** The splice `applyEdits` replaced: one whole-string copy per edit, last edit first. */
function spliceEach(code: string, edits: readonly AsciiLiteralEdit[]): string {
  let text = code;
  for (const edit of [...edits].sort((a, b) => b.start - a.start))
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return text;
}

test("applyEdits joins many edits in one pass, equal to splicing them one at a time", () => {
  // Non-ASCII units (a surrogate pair among them) in kept text and in edit texts, edits that touch,
  // one at each end, and edits given out of order.
  const units = ["a", "b", E, SMILE, LS, '"', "\\", "\n", "x"];
  let seed = 7;
  const next = (limit: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % limit;
  };
  const code = Array.from({ length: 4000 }, () => units[next(units.length)]).join("");
  const edits: AsciiLiteralEdit[] = [];
  const last = code.length - 1;
  for (let at = 0; ;) {
    const start = edits.length === 0 || next(3) === 0 ? at : at + next(12);
    const end = Math.min(last, start + 1 + next(6));
    if (start >= end) break;
    edits.push({ start, end, text: units.slice(0, next(units.length)).join("") });
    at = end;
  }
  edits.push({ start: last, end: code.length, text: "end" });
  expect(edits.length).toBeGreaterThan(300);
  expect(edits[0]!.start).toBe(0);
  const shuffled = edits
    .map((edit, index) => [next(1000), index, edit] as const)
    .sort(([left, li], [right, ri]) => left - right || li - ri);
  const given = shuffled.map(([, , edit]) => edit);
  expect(applyEdits(code, given, "chunk.js")).toBe(spliceEach(code, edits));
  expect(applyEdits(code, [], "chunk.js")).toBe(code);
});

test("applyEdits refuses edits that overlap", () => {
  expect(() =>
    applyEdits(
      "abcdefgh",
      [
        { start: 3, end: 8, text: "x" },
        { start: 0, end: 5, text: "y" },
      ],
      "chunk.js",
    ),
  ).toThrow(/chunk\.js: two edits overlap at offset 3/u);
});
