import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const TSX = join(REPO, "node_modules/.bin/tsx");
const GENERATOR = join(HERE, "gen-ui-style.mts");
const GENERATED = join(REPO, "packages/helm/src/ui-style.gen.css");
const temp = mkdtempSync(join(REPO, ".tmp-ui-style-"));
let cases = 0;

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], { cwd: REPO, encoding: "utf8", timeout: 300_000 });
}

function check(name, operation) {
  operation();
  cases += 1;
  console.log(`  case ${cases} ${name}`);
}

try {
  const fresh = run(["--check"]);
  check("fresh generated stylesheet", () => {
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
    assert.match(fresh.stdout, /UI stylesheet up to date/u);
  });

  const copied = join(temp, "ui-style.gen.css");
  writeFileSync(copied, `${readFileSync(GENERATED, "utf8")}\n`);
  const stale = run(["--check", "--output", copied]);
  check("stale output refusal", () => {
    assert.equal(stale.status, 1, `${stale.stdout}\n${stale.stderr}`);
    assert.match(stale.stderr, /is stale relative to the panel sources/u);
  });

  const scanned = run(["--check", "--output", "packages/helm/src/panel/ui-style.gen.css"]);
  check("output inside the scanned panel sources refused", () => {
    assert.equal(scanned.status, 1, `${scanned.stdout}\n${scanned.stderr}`);
    assert.match(scanned.stderr, /must not be a scanned panel source/u);
  });

  const kernel = join(temp, "kernel.mts");
  writeFileSync(
    kernel,
    `
    import assert from "node:assert/strict";
    import {
      buildUiStylesheet,
      catalogImportNames,
      springEasing,
      uiStylesheetInput,
    } from ${JSON.stringify(GENERATOR)};
    import { readCatalogThemeCss } from ${JSON.stringify(join(HERE, "gen-catalog-style.mts"))};

    // The dictation spring: finite stops from 0 to 1, overshooting a little and settling.
    const stops = springEasing({ stiffness: 260, damping: 20, steps: 20, durationMs: 520 })
      .replace(/^linear\\(|\\)$/gu, "")
      .split(", ")
      .map(Number);
    assert.equal(stops.length, 21);
    assert.ok(stops.every(Number.isFinite));
    assert.equal(stops[0], 0);
    assert.equal(stops.at(-1), 1);
    assert.ok(Math.max(...stops) > 1 && Math.max(...stops) < 1.1);
    assert.throws(() => springEasing({ stiffness: 100, damping: 20, steps: 4, durationMs: 300 }), /damping/u);
    import { loadCatalogProgram } from ${JSON.stringify(join(HERE, "catalog-program.mts"))};

    const catalogProgram = loadCatalogProgram();
    const source = (path, content) => ({ path, content });
    // A semantic token the starter theme does not bind is not a class: no candidate, no rule.
    const unbound = await buildUiStylesheet({
      catalogProgram,
      panel: [source("packages/helm/src/panel/x.tsx", 'export const X = () => <p class="bg-banana" />;')],
    });
    assert.equal(unbound.candidates.includes("bg-banana"), false);
    assert.equal(unbound.requiredThemeNames.includes("--color-banana"), false);
    assert.doesNotMatch(unbound.css, /bg-banana/u);
    // Scanned catalog components contribute their classes; the panel's own classes are kept.
    const built = await buildUiStylesheet({
      catalogProgram,
      panel: [source("packages/helm/src/panel/x.tsx",
        'import { Button } from "@karst/catalog";\\nexport const X = () => <Button class="bg-sidebar" />;')],
    });
    assert.deepEqual(built.catalogExports, ["Button"]);
    assert.ok(built.sources.includes("packages/catalog/src/solid/ui/button.tsx"));
    assert.ok(built.css.includes(".bg-sidebar {"));
    assert.ok(built.css.includes(".bg-primary {"), "button variant classes come from the catalog closure");
    // Imports that cannot name their components refuse.
    assert.throws(() => catalogImportNames([source("a.ts", 'import * as C from "@karst/catalog";')]), /namespace-imports/u);
    assert.throws(() => catalogImportNames([source("a.ts", 'import { B } from "@karst/catalog/button";')]), /subpath/u);
    assert.deepEqual(catalogImportNames([source("a.ts", 'import type { B } from "@karst/catalog";')]), []);
    // Preflight and base cover Helm hosts and chat roots; document-root rules target a Helm host
    // scope root, never a chat root, which inherits them from the application page.
    const input = uiStylesheetInput();
    assert.ok(input.includes("@scope (:is([data-helm-shell], [data-helm], [data-history], [data-settings], [data-launcher], [data-chat], [data-helm-overlay], [data-helm-dock])) {"));
    assert.equal(input.match(/^\\s*:scope:where\\(:not\\(\\[data-chat\\]\\)\\) \\{$/gmu)?.length, 2);
    assert.doesNotMatch(input, /^\\s*:scope \\{$/mu);
    assert.doesNotMatch(input, /^html,$/mu);
    assert.doesNotMatch(input, /^\\s*body \\{$/mu);
    // A host takes the page's text color, not its background: a closed Studio's aside holds only
    // the launcher, and an open one paints its own surface.
    assert.match(input, /^\\s*:scope:where\\(:not\\(\\[data-chat\\]\\)\\) \\{\\n\\s*@apply text-foreground;\\n\\s*\\}$/mu);
    // Helm's own theme redefines the raw names and rebinds every --color-* name @theme resolved on :root.
    const helmThemeRule = (mode) => {
      const start = input.indexOf(\`:is([data-helm-shell][data-helm-theme="\${mode}"], :root[data-helm-theme="\${mode}"] \`);
      assert.notEqual(start, -1, mode);
      return input.slice(start, input.indexOf("}", start));
    };
    const colorNames = [...input.matchAll(/^\\s*(--color-[a-z0-9-]+): var\\(--/gmu)].map((match) => match[1]);
    assert.ok(colorNames.includes("--color-sidebar"));
    for (const [mode, sidebar] of [["light", "--sidebar: oklch(0.965 0.003 264);"], ["dark", "--sidebar: oklch(0.212 0.003 264);"]]) {
      const rule = helmThemeRule(mode);
      assert.ok(rule.includes(\`color-scheme: \${mode};\`), mode);
      assert.ok(rule.includes(sidebar), mode);
      for (const name of colorNames) assert.ok(rule.includes(\`\${name}: var(--\`), \`\${mode} \${name}\`);
    }
    // Helm's palettes, after the compile: the starter's and each catalog theme's values per mode,
    // and one rule for every palette that rebinds the names @theme resolved on :root, each kept
    // only when the compiled sheet reads it.
    const css = built.css;
    const ruleAt = (selector) => {
      const start = css.indexOf(\`:is([data-helm-shell]\${selector}, :root\${selector} \`);
      assert.notEqual(start, -1, selector);
      return css.slice(start, css.indexOf("}", start));
    };
    ruleAt('[data-helm-palette="violet-bloom"]');
    ruleAt('[data-helm-palette="default"][data-helm-theme="dark"]');
    const paletteBindings = ruleAt("[data-helm-palette]");
    assert.ok(paletteBindings.includes("--color-sidebar: var(--sidebar);"));
    assert.ok(paletteBindings.includes("--color-primary: var(--primary);"));
    assert.ok(!paletteBindings.includes("--color-chart-1"), "a name the sheet never reads is left out");
    assert.ok(!css.includes("--chart-1: "));
    // A dark value equal to the palette's light one is left out: the light rule matches in dark too.
    const monoLight = ruleAt('[data-helm-palette="mono"]');
    const monoDark = ruleAt('[data-helm-palette="mono"][data-helm-theme="dark"]');
    assert.ok(monoLight.includes("--primary: #737373;"));
    assert.ok(!monoDark.includes("--primary:"));
    assert.ok(monoDark.includes("--background: #0a0a0a;"));
    // Helm's font faces are its own families, so they never replace one of the page's.
    assert.ok(css.includes('font-family: "Helm Geist Mono";'));
    // Fonts and radius are a rule of their own, which a palette shown for its colors only skips.
    const monoShape = ruleAt('[data-helm-palette="mono"]:not([data-helm-palette-colors])');
    assert.ok(monoShape.includes('--font-mono: "Helm Geist Mono", monospace;'));
    assert.ok(monoShape.includes("--radius: "));
    assert.doesNotMatch(monoLight, /--(?:font|radius)/u);
    assert.doesNotMatch(paletteBindings, /--(?:default-font|radius)/u);
    assert.doesNotMatch(css, /font-family: 'Geist Mono';/u);
    // A face whose family no kept font stack names is left out (--font-serif is never read).
    assert.ok(!css.includes("--font-serif"));
    assert.ok(!css.includes('"Helm Lora"'));
    assert.ok(!css.includes("--karst-theme"));
    // A :has() on the root, or one whose subject is every descendant, restyles the whole page on any
    // change in it, so the sheet holds neither.
    assert.doesNotMatch(css, /:root:has\\(/u);
    assert.doesNotMatch(css, /:has\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\) \\*/u);
    // A skipped token that emits (a tw-animate-css utility) is checked, and passes with no theme names.
    const animated = await buildUiStylesheet({
      catalogProgram,
      panel: [source("packages/helm/src/panel/x.tsx", 'export const X = () => <p class="running" />;')],
    });
    assert.ok(animated.css.includes(".running {"));
    // A starter statement with no panel mapping refuses instead of being dropped.
    assert.throws(() => uiStylesheetInput('@import "tailwindcss";\\n.extra { color: red; }\\n'), /not mapped/u);
    // A quote or brace inside a comment is not code: the starter still splits into its statements.
    const commented = \`@import "tailwindcss";\\n\${readCatalogThemeCss()}\`.replace(
      "@utility shimmer {",
      "@utility shimmer {\\n  /* Sidebar's { footer */",
    );
    assert.ok(commented.includes("Sidebar's { footer"));
    assert.ok(uiStylesheetInput(commented).includes("/* Sidebar's { footer */"));
    console.log("kernel ok");
  `,
  );
  const kernelRun = spawnSync(TSX, [kernel], { cwd: REPO, encoding: "utf8", timeout: 300_000 });
  check("kernel: fallback names, catalog closure, import and starter refusals", () => {
    assert.equal(kernelRun.status, 0, `${kernelRun.stdout}\n${kernelRun.stderr}`);
    assert.match(kernelRun.stdout, /kernel ok/u);
  });
} finally {
  rmSync(temp, { recursive: true, force: true });
}

console.log(`gen-ui-style.test: ${cases} cases`);
