#!/usr/bin/env node
// scripts/lint-ui-drift.test.mjs — self-test for the UI drift lint.
//
// Collected by `run-script-tests.mjs`. The lint's claim is an absence ("no colour literal outside
// the tokens"), which a blind lint also reports, so every check has sites it must still see beside
// legitimate code it must leave alone. Tree cases run in a temp repo so no shared file is edited.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ALLOWLIST,
  EXCLUDED_ROOTS,
  RATCHETS,
  colourClass,
  colourLiterals,
  listFiles,
  main,
  scan,
  scanCss,
  scanSource,
} from "./lint-ui-drift.mjs";

const HELM = "packages/helm/src/panel/a.tsx";
const PRIMITIVE = "packages/catalog/src/solid/ui/a.tsx";
const sites = (source, file = HELM) =>
  scanSource(source, file).map((s) => `${s.line} ${s.check}: ${s.what}`);
const checks = (source, file = HELM) => scanSource(source, file).map((s) => s.check);

// 1 · Colour classes: palette colours under any variant, opacity or important modifier, and
//     arbitrary values or properties holding a colour.
for (const token of [
  "text-red-500",
  "bg-slate-100",
  "border-zinc-200/50",
  "hover:bg-red-500",
  "dark:text-white",
  "dark:hover:text-zinc-200",
  "data-[state=open]:bg-blue-600",
  "[&>svg]:fill-black",
  "!bg-red-500",
  "bg-red-500!",
  "shadow-black/45",
  "ring-offset-sky-400",
  "border-t-amber-300",
  "bg-[#0d1117]",
  "text-[rgb(1,2,3)]",
  "shadow-[0_12px_32px_rgb(0_0_0/0.48)]",
  "shadow-[0_1px_2px_oklch(0_0_0/0.04)]",
  "bg-[hsl(210_40%_82%)]/50",
  "[color:red]",
  "[background-color:#fff]",
  "[--panel:#123456]",
  "text-(--color-red-500)",
  "bg-[var(--color-zinc-900)]",
  "fill-(--color-white)",
  "bg-[white]",
  "shadow-[0_0_0_1px_white]",
]) {
  assert.notEqual(colourClass(token), null, `a colour class: ${token}`);
}
for (const token of [
  "bg-background",
  "text-muted-foreground",
  "bg-destructive/12",
  "text-tag-red-foreground",
  "bg-tag-teal",
  "bg-transparent",
  "text-current",
  "border-border",
  "bg-foreground/5",
  "bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_4%)]",
  "shadow-[inset_0_0_0_1px_var(--color-border)]",
  "bg-[var(--x)]",
  "bg-(--x)",
  "[mask-image:linear-gradient(90deg,transparent_30%,black_45%)]",
  "[&>[role=presentation]]:bg-primary",
  "rounded-[calc(var(--radius)+2px)]",
  "red-500",
  "text-red",
  "white",
  "text-sm",
]) {
  assert.equal(colourClass(token), null, `not a colour class: ${token}`);
}

// 2 · Colour literals: hex of 3, 4, 6 and 8 digits, whole functional calls (to the end of a
//     template chunk when unclosed), and palette variables; not ids, fragments or semantic tokens.
assert.deepEqual(
  colourLiterals(
    "#fff #ABCD #2563eb #0000001a rgb(1 2 3) hsl(calc(1) 2% 3%) oklch(0.5 0 0) var(--color-red-500) " +
      "--color-white rgba(",
  ).map((l) => l.literal),
  [
    "#fff",
    "#ABCD",
    "#2563eb",
    "#0000001a",
    "rgb(1 2 3)",
    "hsl(calc(1) 2% 3%)",
    "oklch(0.5 0 0)",
    "--color-red-500",
    "--color-white",
    "rgba(",
  ],
);
assert.deepEqual(
  colourLiterals(
    "#main https://x.dev/#abc &#123; a#fff #abcde color-mix( myrgb( --color-primary --color-tag-red " +
      "--color-red-500x",
  ),
  [],
);

// 3 · Every string form is read, and a class site is not counted again as a literal.
assert.deepEqual(
  sites(
    [
      'const a = cn("p-2 text-red-500", ok && "hover:bg-[#fff]");', // 1
      "const b = cva('flex', { variants: { tone: { bad: 'bg-zinc-900' } } });", // 2
      'const c = <div class="border-white" classList={{ "text-sky-400": on }} />;', // 3
      "const d = `p-2 ${x} text-amber-300 ${y} bg-[oklch(0.5_0_0)]`;", // 4
      'const e = { border: "2px solid #2563eb", fill: "rgba(37,99,235,0.08)" };', // 5
      "const f = `rgb(${r},${g},${b})`;", // 6
      'const g = "text-(--color-red-500) bg-[var(--color-zinc-900)] p-2";', // 7
      'const h = { background: "var(--color-black)" };', // 8
    ].join("\n"),
  ),
  [
    "1 colour-class: text-red-500",
    "1 colour-class: hover:bg-[#fff]",
    "2 colour-class: bg-zinc-900",
    "3 colour-class: border-white",
    "3 colour-class: text-sky-400",
    "4 colour-class: text-amber-300",
    "4 colour-class: bg-[oklch(0.5_0_0)]",
    "5 colour-literal: #2563eb",
    "5 colour-literal: rgba(37,99,235,0.08)",
    "6 colour-literal: rgb(",
    "7 colour-class: text-(--color-red-500)",
    "7 colour-class: bg-[var(--color-zinc-900)]",
    "8 colour-literal: --color-black",
  ],
);

// 4 · Prose is not read: comments, JSX text, module specifiers, and named colours outside a style.
assert.deepEqual(
  sites(
    [
      "// text-red-500 and #fff in a comment",
      "/* bg-[#000] */",
      'import x from "./#abc";',
      "const p = <p>Order #1042 is red, white and text-red-500</p>;",
      'const tone = { color: "red", label: "white" };',
      'const q = <Badge color="red" />;',
      'const r = <a href="#main" />;',
      'const s = <svg><path fill="currentColor" stroke="none" /></svg>;',
      'const t = <div class="bg-background text-muted-foreground bg-destructive/12" />;',
    ].join("\n"),
  ),
  [],
);

// 5 · Named colours count where the string is a style value, in each style form.
assert.deepEqual(
  sites(
    [
      'const a = <div style={{ color: "white", "background-color": "red" }} />;', // 1
      'const b = <div style="border: 1px solid black" />;', // 2
      'el.style.cssText = "position:absolute;" + `background:${x};color:white`;', // 3
      'el.style.color = "navy";', // 4
      'el.style.setProperty("--ring", "gold");', // 5
      'Object.assign(el.style, { outlineColor: "teal" });', // 6
      'el.setAttribute("style", "color: tan");', // 7
      'const c = <svg><rect fill="rebeccapurple" /></svg>;', // 8
      'const d = <div style={{ color: "var(--color-primary)", fill: "currentColor" }} />;', // 9
      'const e = <div style={{ "mask-image": "linear-gradient(black, transparent)" }} />;', // 10
      'const panel = { color: "plum" };', // 11
      "const f = <div style={panel} />;", // 12
      'const g = <div style={on ? { color: "pink" } : ({ color: "peru" } as Style)} />;', // 13
      'const unused = { color: "tomato" };', // 14
      "function f(panel) { const unused = 1; return <div style={panel} />; }", // 15: `panel` was already read at 12; shadowing is not checked
      'function g() { const inner = { color: "coral" }; return 0; }', // 16
      "const h = <div style={inner} />;", // 17: inner is not top-level
    ].join("\n"),
  ),
  [
    "1 colour-literal: color: white",
    "1 colour-literal: background-color: red",
    "2 colour-literal: border: black",
    "3 colour-literal: color: white",
    "4 colour-literal: color: navy",
    "5 colour-literal: --ring: gold",
    "6 colour-literal: outline-color: teal",
    "7 colour-literal: color: tan",
    "8 colour-literal: fill: rebeccapurple",
    "11 colour-literal: color: plum",
    "13 colour-literal: color: pink",
    "13 colour-literal: color: peru",
  ],
);

// 6 · Foundation values: a literal font, font size, radius or transition duration, not a token.
assert.deepEqual(
  sites(
    [
      'const a = <div style={{ "font-size": "13px", borderRadius: "4px" }} />;', // 1
      'el.style.cssText = "transition: opacity 150ms ease;border-radius:3px";', // 2
      'const b = <div style={{ "font-size": "var(--text-xs)", "border-radius": "0", transition: "none" }} />;',
      'const c = <div style={{ "border-radius": `${r}px` }} />;',
      "el.style.cssText = `border-radius:${LINE}px;transition: opacity var(--d)`;",
      'el.style.font = "12px/18px monospace";', // 6
    ].join("\n"),
  ),
  [
    "1 foundation: font-size: 13px",
    "1 foundation: border-radius: 4px",
    "2 foundation: transition: opacity 150ms ease",
    "2 foundation: border-radius: 3px",
    "6 foundation: font: 12px/18px monospace",
  ],
);

// 7 · The import boundary holds in Helm and chat, for every import form, and nowhere else.
for (const source of [
  'import { Dialog } from "@kobalte/core/dialog";',
  'import type { DialogRootProps } from "@kobalte/core";',
  'export { X } from "@kobalte/core";',
  'import { X } from "lucide-solid";',
  'import { X } from "@lucide/solid";',
  'import X from "lucide-solid/icons/x";',
  'const m = await import("@lucide/solid");',
  'const m = require("@kobalte/core");',
  'let t: import("@kobalte/core").Foo;',
]) {
  assert.deepEqual(checks(source), ["import-boundary"], source);
  assert.deepEqual(checks(source, "packages/chat/src/a.ts"), ["import-boundary"], source);
  assert.deepEqual(checks(source, PRIMITIVE), [], `the catalog may import: ${source}`);
  assert.deepEqual(checks(source, "packages/catalog/starters/x/src/a.tsx"), [], source);
}
assert.deepEqual(checks('import { Button } from "@karst/catalog";'), []);
assert.deepEqual(checks('const s = "@kobalte/core";'), [], "a string that is not a specifier");

// 8 · Ratchet sites: composite roles and native controls outside the primitive layer. A role is
//     counted once per value it can take, never for the comparison that picks it.
assert.deepEqual(
  sites(
    [
      'const a = <div role="dialog" />;', // 1
      'const b = <ul role={many ? "listbox" : "group"} />;', // 2
      'const c = <p role="status" /> ;', // 3
      'const d = <button type="button" />;', // 4
      "const e = <Button /> ;", // 5
      "const f = <><input /><textarea></textarea><select></select></>;", // 6
      'const g = <div role={k === "tab" ? "tab" : undefined} />;', // 7
      'const h = <div role={props.role ?? "menu"} />;', // 8
    ].join("\n"),
  ),
  [
    '1 composite-role: role="dialog"',
    '2 composite-role: role="listbox"',
    "4 native-control: <button>",
    "6 native-control: <input>",
    "6 native-control: <textarea>",
    "6 native-control: <select>",
    '7 composite-role: role="tab"',
    '8 composite-role: role="menu"',
  ],
);
assert.deepEqual(checks('const a = <div role="dialog"><button /></div>;', PRIMITIVE), []);
assert.deepEqual(checks("const a = 1 < button;", "packages/helm/src/a.ts"), [], "no JSX in .ts");

// 9 · Stylesheets: literals in declaration values, named colours in colour properties only, and
//     foundation values; a one-declaration string of a CSS string file is read the same way.
assert.deepEqual(
  scanCss(
    [
      "/* #fff in a comment */",
      ".a { color: #fff; background: rgb(0 0 0 / 0.1); }",
      ".b:hover { border-color: white; font-family: Red Hat; }",
      ".c { color: var(--color-foreground); mask-image: linear-gradient(black, transparent); }",
      ":root { --x: oklch(0.5 0 0); --y: var(--color-sky-400); }",
      ".d { font-size: 1rem; border-radius: var(--radius-lg); transition: opacity 180ms; }",
    ].join("\n"),
  ).map((s) => `${s.line} ${s.check}: ${s.what}`),
  [
    "2 colour-literal: color: #fff",
    "2 colour-literal: background: rgb(0 0 0 / 0.1)",
    "3 colour-literal: border-color: white",
    "5 colour-literal: --x: oklch(0.5 0 0)",
    "5 colour-literal: --y: --color-sky-400",
    "6 foundation: font-size: 1rem",
    "6 foundation: transition: opacity 180ms",
  ],
);
const generator = [
  "const css = [",
  '  ".a {",', // 2
  '  "  font-size: 0.875rem;",', // 3
  '  "  color: white;",', // 4
  '  "  border-radius: var(--radius-xs);",', // 5
  '  "missing: theme;",', // 6
  '  ".b { color: navy; border-radius: 4px }",', // 7: a one-line rule, last declaration bare
  "  `.c {", // 8: a multi-line template literal
  "    font-size: 12px;", // 9
  "  }`,",
  '  "@media (hover: hover) { :scope:where(.d) { font: inherit; } }",',
  "];",
  'throw new Error("refused: font-size 13px");',
].join("\n");
assert.deepEqual(
  scanSource(generator, "scripts/gen.mts", { cssStrings: true }).map(
    (s) => `${s.line} ${s.check}: ${s.what}`,
  ),
  [
    "3 foundation: font-size: 0.875rem",
    "4 colour-literal: color: white",
    "7 colour-literal: color: navy",
    "7 foundation: border-radius: 4px",
    "9 foundation: font-size: 12px",
  ],
);
assert.deepEqual(scanSource(generator, "scripts/gen.mts"), [], "without the flag it is not CSS");

// 10 · The tree: allowlist rows match their sites as a multiset, so a new, swapped or gone site
//      fails; stale rows and gone token sources fail; ratchets fail above and below their budget;
//      tests, `.d.ts` and `*.gen.*` are not read; a CSS string file is read.
const repo = mkdtempSync(join(tmpdir(), "lint-ui-drift-"));
const write = (rel, text) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
};
try {
  const bad = 'export const a = "text-red-500 bg-[#000]";\n';
  write("packages/helm/src/bad.ts", bad);
  write("packages/helm/src/bad.test.ts", bad);
  write("packages/helm/src/test/fixture.ts", bad);
  write("packages/helm/src/types.d.ts", 'declare const a: "text-red-500";\n');
  write("packages/helm/src/ui-style.gen.css", ".a { color: #fff; }\n");
  write("packages/helm/src/view.tsx", 'export const v = <div role="tab"><button /></div>;\n');
  write("packages/catalog/src/solid/lib/palette.ts", 'export const p = "#2563eb";\n');
  write("packages/catalog/starters/x/src/app.css", ".a { color: red; }\n");
  write("packages/chat/src/clean.tsx", 'export const c = <div class="bg-background" />;\n');
  write("scripts/gen.mts", 'export const css = ["  border-radius: 999px;"];\n');

  const tokens = { "packages/catalog/src/solid/lib/palette.ts": "test token source" };
  const ratchets = { "composite-role": 1, "native-control": 1 };
  const rows = [
    ["packages/helm/src/bad.ts", "colour-class", ["text-red-500", "bg-[#000]"], "test"],
    ["packages/catalog/starters/x/src/app.css", "colour-literal", ["color: red"], "test"],
    ["scripts/gen.mts", "foundation", ["border-radius: 999px"], "test"],
  ];
  const options = {
    allowlist: rows,
    ratchets,
    tokenSources: tokens,
    cssStringFiles: ["scripts/gen.mts"],
  };

  assert.deepEqual(scan(repo, options), {
    violations: [],
    stale: [],
    ratchets: [
      {
        check: "composite-role",
        count: 1,
        budget: 1,
        sites: ['packages/helm/src/view.tsx:1: composite-role: role="tab"'],
      },
      {
        check: "native-control",
        count: 1,
        budget: 1,
        sites: ["packages/helm/src/view.tsx:1: native-control: <button>"],
      },
    ],
    scanned: 6,
  });

  // No rows: every site is reported, the token source's literal is not.
  assert.deepEqual(scan(repo, { ...options, allowlist: [] }).violations, [
    "packages/catalog/starters/x/src/app.css:1: colour-literal: color: red",
    "packages/helm/src/bad.ts:1: colour-class: text-red-500",
    "packages/helm/src/bad.ts:1: colour-class: bg-[#000]",
    "scripts/gen.mts:1: foundation: border-radius: 999px",
  ]);
  assert.deepEqual(scan(repo, { ...options, tokenSources: {} }).violations, [
    "packages/catalog/src/solid/lib/palette.ts:1: colour-literal: #2563eb",
  ]);

  // A swapped site keeps the count and still fails: the new one is unlisted, the old one stale.
  write("packages/helm/src/bad.ts", 'export const a = "text-red-500 bg-zinc-900/80";\n');
  const swapped = scan(repo, options);
  assert.deepEqual(swapped.violations, [
    "packages/helm/src/bad.ts:1: colour-class: bg-zinc-900/80",
  ]);
  assert.deepEqual(swapped.stale, [
    "packages/helm/src/bad.ts colour-class: allowed site gone: bg-[#000]; delete it from the row",
  ]);
  write("packages/helm/src/bad.ts", bad);

  // A site repeated beyond its row fails; a row naming a site twice needs both.
  write("packages/helm/src/bad.ts", 'export const a = "text-red-500 bg-[#000] text-red-500";\n');
  assert.deepEqual(scan(repo, options).violations, [
    "packages/helm/src/bad.ts:1: colour-class: text-red-500",
  ]);
  write("packages/helm/src/bad.ts", bad);
  const twiceSite = [
    [
      "packages/helm/src/bad.ts",
      "colour-class",
      ["text-red-500", "text-red-500", "bg-[#000]"],
      "test",
    ],
    ...rows.slice(1),
  ];
  assert.equal(scan(repo, { ...options, allowlist: twiceSite }).stale.length, 1);

  const gone = [...rows, ["packages/helm/src/gone.ts", "colour-literal", ["#fff"], "test"]];
  assert.equal(scan(repo, { ...options, allowlist: gone }).stale.length, 1);
  const twice = [...rows, rows[0]];
  assert.deepEqual(scan(repo, { ...options, allowlist: twice }).stale, [
    "packages/helm/src/bad.ts colour-class: duplicate row",
  ]);
  const goneToken = { ...tokens, "packages/catalog/src/theme.css": "test" };
  assert.deepEqual(scan(repo, { ...options, tokenSources: goneToken }).stale, [
    "packages/catalog/src/theme.css: token source is gone",
  ]);

  const { log, error } = console;
  console.log = console.error = () => {};
  try {
    assert.equal(main(repo, options), 0);
    assert.equal(main(repo, { ...options, allowlist: [] }), 1);
    assert.equal(main(repo, { ...options, allowlist: gone }), 1);
    assert.equal(main(repo, { ...options, ratchets: { ...ratchets, "native-control": 0 } }), 1);
    assert.equal(main(repo, { ...options, ratchets: { ...ratchets, "native-control": 2 } }), 1);
  } finally {
    Object.assign(console, { log, error });
  }
} finally {
  rmSync(repo, { recursive: true, force: true });
}

// 11 · The live rows are well formed: each lists its sites and has a reason.
for (const [file, check, list, reason] of ALLOWLIST) {
  assert.ok(list.length > 0 && reason.length > 20, `${file} ${check}`);
}
assert.deepEqual(Object.keys(RATCHETS).sort(), ["composite-role", "native-control"]);

// 12 · An excluded root is skipped beside a scanned sibling, and each excluded root still exists.
const excludedRepo = mkdtempSync(join(tmpdir(), "lint-ui-drift-excluded-"));
try {
  for (const root of Object.keys(EXCLUDED_ROOTS)) {
    mkdirSync(join(excludedRepo, root, "src"), { recursive: true });
    writeFileSync(join(excludedRepo, root, "src/a.tsx"), "export const a = 1;\n");
  }
  mkdirSync(join(excludedRepo, "packages/catalog/starters/empty/src"), { recursive: true });
  writeFileSync(join(excludedRepo, "packages/catalog/starters/empty/src/app.tsx"), "export {};\n");
  assert.deepEqual(listFiles(excludedRepo), ["packages/catalog/starters/empty/src/app.tsx"]);
} finally {
  rmSync(excludedRepo, { recursive: true, force: true });
}
for (const [root, reason] of Object.entries(EXCLUDED_ROOTS)) {
  assert.ok(existsSync(join(dirname(fileURLToPath(import.meta.url)), "..", root)), root);
  assert.ok(reason.length > 20, root);
}

console.log(
  "lint-ui-drift tests: colour classes, colour literals, string forms, prose, style contexts, " +
    "foundation values, import boundary, ratchet sites, stylesheets, CSS strings, allowlist " +
    "multisets, ratchets and excluded roots passed; the CI step owns the live-tree sweep.",
);
