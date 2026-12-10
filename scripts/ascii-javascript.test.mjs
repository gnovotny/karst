import assert from "node:assert/strict";
import { test } from "node:test";

import { asciiJavaScript } from "./ascii-javascript.mjs";

// Built from escapes so this file stays ASCII: each line holds the literal characters.
const NON_ASCII = /[\u0080-\uffff]/;
const evaluate = (code) => new Function(code)();

test("literals, identifiers and comments are written in ASCII with the same meaning", () => {
  const probes = [
    "\u200c",
    "\u201cab\u201d",
    "\u2026x",
    "\\\u2026",
    "\ud83d\ude00\ud83d\ude00",
    "x",
  ];
  const regexes = [
    "/[\\p{ID_Continue}$\u200c\u200d]/u",
    "/\u201c[^\u201d\\n]*\u201d/g",
    "/\\\u2026x/",
    "/\\\\\u2026/",
    "/\ud83d\ude00+/u",
    "/(?<n\u00e9>a)\\k<n\u00e9>/",
  ];
  for (const regex of regexes) {
    const code = `return ${regex};`;
    const rewritten = asciiJavaScript(code);
    assert.ok(!NON_ASCII.test(rewritten), rewritten);
    for (const probe of probes)
      assert.equal(
        evaluate(rewritten).test(probe),
        evaluate(code).test(probe),
        `${regex} on ${probe}`,
      );
  }
  const values = [
    'return "a\u00e9b";',
    "return '\\\u00e9';",
    'return "\\\\\u00e9";',
    'return "x\\\u2028y";',
    'return "\ud83d\ude00";',
    "return `t\u00e9${1 + 1}m\u00e9${`i\u00e9`}e\u00e9`;",
    "return String.raw`a${`i\u00e9`}b`;",
    "const caf\u00e9 = 1; return { caf\u00e9, ['k\u00e9']: caf\u00e9 + 1 };",
    "const \ud835\udc9c = [/\ud83d\ude00/u.test(`\ud83d\ude00`)]; return \ud835\udc9c;",
    "class C { #v\u00e9 = 2; get() { return this.#v\u00e9; } } return new C().get();",
    "// note \u2192 \u00e9\u2028return 1;",
    "/* \u2014 \u2028 */ return\u00a0[2];",
  ];
  for (const code of values) {
    const rewritten = asciiJavaScript(code);
    assert.ok(!NON_ASCII.test(rewritten), rewritten);
    assert.deepEqual(evaluate(rewritten), evaluate(code), code);
  }
});

test("a tagged template's raw text and unparsable modules are left as written", () => {
  const tagged = "return String.raw`\u201c${1}\u201d`;";
  assert.equal(asciiJavaScript(tagged), tagged);
  const broken = "return '\u00e9' +;";
  assert.equal(asciiJavaScript(broken), broken);
  const jsx = 'const x = <a title="\u00e9">\u00e9</a>;';
  assert.equal(asciiJavaScript(jsx), jsx);
  const plain = "return /a+/u;";
  assert.equal(asciiJavaScript(plain), plain);
});
