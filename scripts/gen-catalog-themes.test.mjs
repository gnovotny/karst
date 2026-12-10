// scripts/gen-catalog-themes.test.mjs — the catalog themes are fresh without network, have the
// shape docs/specs/styling.md#catalog-css states, and a stale or extra file fails --check.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-catalog-themes.mts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const CATALOG = join(REPO, "packages/catalog/src");
const THEMES = join(CATALOG, "themes");

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], { cwd: REPO, encoding: "utf8", timeout: 120_000 });
}

// 1. The checked-in themes equal the generator's output. --check reads fonts from the checked-in
// files and never fetches.
const fresh = run(["--check"]);
assert.equal(fresh.status, 0, `--check failed:\n${fresh.stdout}\n${fresh.stderr}`);
assert.match(fresh.stdout, /catalog themes up to date \(42 themes\)/u);

// 2. The list: tweakcn's 42 presets in order, the R6 renames, six swatches per mode.
const list = readFileSync(join(CATALOG, "themes.gen.ts"), "utf8");
const rows = [...list.matchAll(/^ {2}(\{.*\}),$/gmu)].map((match) => JSON.parse(match[1]));
assert.equal(rows.length, 42);
const ids = rows.map((row) => row.id);
assert.equal(new Set(ids).size, ids.length);
assert.equal(ids[0], "modern-minimal");
assert.equal(ids[1], "violet-bloom");
for (const [id, label] of [
  ["titter", "Titter"],
  ["soupabase", "Soupabase"],
  ["vercool", "Vercool"],
  ["clawed", "Clawed"],
  ["tea-tree-chat", "Tea Tree Chat"],
])
  assert.equal(rows.find((row) => row.id === id)?.label, label, id);
for (const id of ["twitter", "supabase", "vercel", "claude", "t3-chat"])
  assert.ok(!ids.includes(id));
for (const row of rows)
  for (const mode of ["light", "dark"])
    assert.deepEqual(
      Object.keys(row.swatches[mode]),
      ["background", "foreground", "primary", "accent", "secondary", "border"],
      `${row.id} ${mode}`,
    );
assert.deepEqual(readdirSync(THEMES).sort(), ids.map((id) => `${id}.css`).sort());
// Each row's look starts with its id (`catalog-theme-look.test.mjs` owns the words).
for (const row of rows) assert.ok(row.look.startsWith(`\`${row.id}\`: `), row.id);

// 2b. The colors: the catalog theme as `default`, then each theme, every app.update color in both modes.
const colorRows = [
  ...readFileSync(join(CATALOG, "theme-palettes.gen.ts"), "utf8").matchAll(/^ {2}(\[.*\]),$/gmu),
].map((match) => JSON.parse(match[1]));
assert.deepEqual(
  colorRows.map(([id]) => id),
  ["default", ...ids],
);
// Each row adds the catalog theme's 26 status and tag colors, which no catalog theme overrides.
for (const [id, modes] of colorRows)
  for (const mode of ["light", "dark"]) {
    assert.equal(Object.keys(modes[mode]).length, 27 + 26, `${id} ${mode}`);
    assert.ok(!Object.keys(modes[mode]).some((key) => key.startsWith("chart-")), id);
    assert.equal(modes[mode]["tag-red"], colorRows[0][1][mode]["tag-red"], `${id} ${mode}`);
  }
assert.equal(colorRows[0][1].light.primary, "oklch(0.24 0.008 264)");

// 3. Each theme file: font faces, then :root and the dark block; no spacing or tracking; the
// Karst-only tokens untouched.
for (const id of ids) {
  const css = readFileSync(join(THEMES, `${id}.css`), "utf8");
  const root = /\n:root \{\n([^}]*)\n\}\n/u.exec(css)?.[1];
  const dark = /\n\.dark,\n\[data-kb-theme="dark"\] \{\n([^}]*)\n\}\n$/u.exec(css)?.[1];
  assert.ok(root !== undefined && dark !== undefined, id);
  for (const name of [
    "--background:",
    "--primary:",
    "--sidebar-ring:",
    "--shadow-2xs:",
    "--shadow-2xl:",
  ]) {
    assert.ok(root.includes(name), `${id} :root ${name}`);
    assert.ok(dark.includes(name), `${id} dark ${name}`);
  }
  for (const name of ["--radius:", "--font-sans:", "--font-serif:", "--font-mono:"]) {
    assert.ok(root.includes(name), `${id} :root ${name}`);
    assert.ok(!dark.includes(name), `${id} dark ${name}`);
  }
  assert.doesNotMatch(
    css,
    /--(?:spacing|tracking|letter-spacing|info|success|warning|error|tag-)/u,
    id,
  );
  for (const face of css.match(/@font-face \{[^}]*\}/gu) ?? []) {
    assert.match(
      face,
      /\n {2}src: url\(https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2\) format\('woff2'\);\n/u,
      id,
    );
    assert.doesNotMatch(face, /local\(/u, id);
  }
}
const violet = readFileSync(join(THEMES, "violet-bloom.css"), "utf8");
assert.match(
  violet,
  /font-family: 'Plus Jakarta Sans';\n {2}font-style: normal;\n {2}font-weight: 200 800;/u,
);
assert.match(violet, /--font-sans: "Plus Jakarta Sans", sans-serif;/u);
// A system first family gets no face: Vercool's serif stack starts with Georgia, Perpetuity's
// stacks with Courier New.
const vercool = readFileSync(join(THEMES, "vercool.css"), "utf8");
assert.match(vercool, /--font-serif: Georgia, serif;/u);
assert.deepEqual(
  [...vercool.matchAll(/font-family: '([^']+)';/gu)].map((match) => match[1]),
  ["Geist", "Geist Mono"],
);
assert.doesNotMatch(readFileSync(join(THEMES, "perpetuity.css"), "utf8"), /@font-face/u);

// 4. A changed token or an extra file fails --check.
const root = mkdtempSync(join(REPO, ".tmp-catalog-themes-"));
try {
  cpSync(THEMES, join(root, "themes"), { recursive: true });
  cpSync(join(CATALOG, "themes.gen.ts"), join(root, "themes.gen.ts"));
  cpSync(join(CATALOG, "theme-palettes.gen.ts"), join(root, "theme-palettes.gen.ts"));
  assert.equal(run(["--check", "--out", root]).status, 0);
  const copy = join(root, "themes/violet-bloom.css");
  writeFileSync(copy, readFileSync(copy, "utf8").replace("--radius: 1.4rem;", "--radius: 1rem;"));
  const stale = run(["--check", "--out", root]);
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stderr, /catalog themes are stale: .*violet-bloom\.css/u);
  cpSync(join(THEMES, "violet-bloom.css"), copy);
  writeFileSync(join(root, "themes/extra.css"), ":root {}\n");
  const extra = run(["--check", "--out", root]);
  assert.equal(extra.status, 1, extra.stdout + extra.stderr);
  assert.match(extra.stderr, /extra\.css/u);
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(
  "gen-catalog-themes tests: freshness, list shape, theme file shape, stale and extra files passed",
);
