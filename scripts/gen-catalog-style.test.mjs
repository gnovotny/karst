import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const TSX = join(REPO, "node_modules/.bin/tsx");
const GENERATOR = join(HERE, "gen-catalog-style.mts");
const GENERATED = join(REPO, "packages/style-engine/src/catalog-style-contract.gen.ts");
const CONTRACT = join(REPO, "packages/style-engine/src/catalog-style-contract-value.ts");
const PUBLIC_SURFACE = join(REPO, "packages/catalog/src/solid-roster/catalog-surface.ts");
const temp = mkdtempSync(join(REPO, ".tmp-catalog-style-"));
let cases = 0;

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 180_000,
  });
}

function check(name, operation) {
  operation();
  cases += 1;
  console.log(`  case ${cases} ${name}`);
}

try {
  const fresh = run(["--check"]);
  check("fresh generated contract", () => {
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
  });

  const copied = join(temp, "catalog-style-contract.gen.ts");
  writeFileSync(copied, readFileSync(GENERATED));
  writeFileSync(copied, `${readFileSync(copied, "utf8")}\n`);
  const stale = run(["--check", "--output", copied]);
  check("stale output refusal", () => {
    assert.equal(stale.status, 1, `${stale.stdout}\n${stale.stderr}`);
    assert.match(stale.stderr, /is stale relative to the selected catalog runtime closure/u);
  });

  const kernel = join(temp, "kernel.mts");
  writeFileSync(
    kernel,
    `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import {
      buildCatalogCandidateStyleContract,
      catalogRuntimeSourceClosure,
      catalogTemplateSources,
      CatalogStyleGenerationError,
      loadCatalogProgram,
      renderCatalogCandidateStyleContract,
      requireInspectedCatalogStylesheet,
    } from ${JSON.stringify(GENERATOR)};
    import {
      CATALOG_CANDIDATE_STYLE_CONTRACT,
      CatalogCandidateStyleContractError,
      closeCatalogCandidateStyleContract,
    } from ${JSON.stringify(CONTRACT)};
    import { CATALOG_PUBLIC_SURFACE } from ${JSON.stringify(PUBLIC_SURFACE)};

    const catalogProgram = loadCatalogProgram();
    const baseline = await buildCatalogCandidateStyleContract({ catalogProgram });
    const rendered = renderCatalogCandidateStyleContract(baseline);
    // The scanned sources: the runtime closure of the public root and every catalog template.
    const runtimePaths = catalogRuntimeSourceClosure(catalogProgram).map((row) => row.logicalPath);
    const templatePaths = catalogTemplateSources().map((row) => row.logicalPath);
    assert.equal(baseline.id, CATALOG_CANDIDATE_STYLE_CONTRACT.id);
    assert.equal(baseline.schema, "catalog-style-contract-v4");
    assert.equal(typeof baseline.stylesheet.css, "string");
    assert.ok(baseline.stylesheet.css.includes(".pointer-events-auto"));
    assert.ok(baseline.stylesheet.css.includes("var(--primary"));
    assert.ok(baseline.stylesheet.css.includes("var(--color-primary)"));
    assert.ok(baseline.stylesheet.css.includes("var(--animate-kb-collapsible-down)"));
    assert.ok(baseline.stylesheet.css.includes("@keyframes kb-collapsible-down"));
    assert.equal(Object.isFrozen(CATALOG_CANDIDATE_STYLE_CONTRACT), true);
    assert.equal(Object.isFrozen(CATALOG_CANDIDATE_STYLE_CONTRACT.candidates), true);
    console.log("kernel-case exact-closed-contract");

    // The catalog theme is a compile input: it is pinned by its export specifier and exact bytes.
    assert.equal(baseline.stylesheet.compileCss, '@import "tailwindcss";\\n@import "karst/catalog/theme.css";\\n');
    assert.equal(baseline.stylesheet.theme.specifier, "karst/catalog/theme.css");
    assert.equal(baseline.stylesheet.theme.logicalPath, "src/theme.css");
    const changedTheme = structuredClone(baseline);
    changedTheme.stylesheet.theme.css = changedTheme.stylesheet.theme.css.replace("--radius: 0.5rem;", "--radius: 1rem;");
    assert.throws(
      () => closeCatalogCandidateStyleContract(changedTheme),
      (error) => error instanceof CatalogCandidateStyleContractError,
    );
    console.log("kernel-case stylesheet-theme-pinned");

    const extra = { ...structuredClone(baseline), themePath: "catalog.css" };
    assert.throws(
      () => closeCatalogCandidateStyleContract(extra),
      (error) => error instanceof CatalogCandidateStyleContractError && error.code === "KST_STYLE_COMPILER_PIN_MISMATCH",
    );
    console.log("kernel-case extra-contract-row-refused");

    const changedCss = structuredClone(baseline);
    changedCss.stylesheet.css = changedCss.stylesheet.css.replace(
      ".pointer-events-auto",
      ".pointer-events-stale",
    );
    assert.throws(
      () => closeCatalogCandidateStyleContract(changedCss),
      (error) => error instanceof CatalogCandidateStyleContractError,
    );
    console.log("kernel-case changed-stylesheet-bytes-refused");

    const route = "/__karst/style/sci2_b3:" + "b".repeat(32) + "/" + "c".repeat(32);
    for (const css of [
      baseline.stylesheet.css + ".zz{background:url(https://x.test/a.png)}",
      baseline.stylesheet.css + ".zz{background:url(" + route + ")}",
    ]) {
      assert.throws(
        () => requireInspectedCatalogStylesheet(css),
        (error) => error instanceof CatalogStyleGenerationError,
      );
    }
    assert.equal(
      requireInspectedCatalogStylesheet(baseline.stylesheet.css),
      baseline.stylesheet.css,
    );
    console.log("kernel-case uninspectable-stylesheet-refused");

    const extraVariable = structuredClone(baseline);
    extraVariable.requiredSemanticVariables.push("--spacing-private");
    assert.throws(
      () => closeCatalogCandidateStyleContract(extraVariable),
      (error) => error instanceof CatalogCandidateStyleContractError,
    );
    console.log("kernel-case unclassified-variable-refused");

    const missingClassification = structuredClone(CATALOG_PUBLIC_SURFACE);
    missingClassification.components.shift();
    await assert.rejects(
      buildCatalogCandidateStyleContract({ catalogProgram, classification: missingClassification }),
      (error) => error instanceof CatalogStyleGenerationError && /catalog public root mismatch/u.test(error.message),
    );
    console.log("kernel-case missing-public-row-refused");

    const extraClassification = structuredClone(CATALOG_PUBLIC_SURFACE);
    extraClassification.utilities.push({ exportName: "NotAnExport", kind: "callable", reason: "adversarial" });
    await assert.rejects(
      buildCatalogCandidateStyleContract({ catalogProgram, classification: extraClassification }),
      (error) => error instanceof CatalogStyleGenerationError && /catalog public root mismatch/u.test(error.message),
    );
    console.log("kernel-case extra-public-row-refused");

    const edit = async (edits) => buildCatalogCandidateStyleContract({
      catalogProgram,
      readSource(absolute) {
        const bytes = readFileSync(absolute);
        const logical = absolute.replaceAll("\\\\", "/");
        const suffix = Object.keys(edits).find((row) => logical.endsWith(row));
        return suffix === undefined ? bytes : Buffer.from(edits[suffix](bytes.toString("utf8")));
      },
    });
    const mutate = async (suffix, candidate) => edit({
      [suffix]: (text) => text + "\\nconst __style_contract_probe = " + JSON.stringify(candidate) + ";\\n",
    });
    const keepsContract = (changed) => {
      assert.deepEqual(changed, baseline);
      assert.equal(renderCatalogCandidateStyleContract(changed), rendered);
    };
    const selected = await mutate("/src/solid/ui/button.tsx", "bg-[#010203]");
    assert.notEqual(selected.id, baseline.id);
    assert.ok(selected.candidates.includes("bg-[#010203]"));
    console.log("kernel-case selected-component-change-moves-contract");

    const helperPath = runtimePaths.find((path) => path.includes("/vendor/"));
    assert.ok(helperPath, "runtime closure must include at least one imported implementation helper");
    const helper = await mutate("/" + helperPath, "bg-[#020304]");
    assert.notEqual(helper.id, baseline.id);
    assert.ok(helper.candidates.includes("bg-[#020304]"));
    console.log("kernel-case imported-helper-change-moves-contract");

    // The HTTP transport is runtime source the scanner excludes: a class-shaped edit there is not a style input.
    assert.ok(runtimePaths.includes("src/solid/storage-runtime.ts"));
    assert.equal(baseline.candidates.includes("content-length"), false);
    keepsContract(await mutate("/src/solid/storage-runtime.ts", "font-karst-unknown"));
    console.log("kernel-case unscanned-source-edit-keeps-contract");

    // A component body edit with no new class (a repeated omit key) keeps the id and the file bytes.
    keepsContract(await edit({
      "/src/solid/ui/button.tsx": (text) => {
        const edited = text.replace('"loadingLabel",', '"loadingLabel", "loadingLabel",');
        assert.notEqual(edited, text);
        return edited;
      },
    }));
    console.log("kernel-case body-edit-keeps-contract");

    await assert.rejects(
      mutate("/src/solid/ui/button.tsx", "font-karst-unknown"),
      (error) => error instanceof CatalogStyleGenerationError
        && /unclassified Tailwind root\\/namespace: font-karst-unknown/u.test(error.message)
        && /roots=font/u.test(error.message)
        && /namespaces=--font/u.test(error.message),
    );
    console.log("kernel-case unknown-tailwind-namespace-refused");

    assert.ok(templatePaths.includes("src/templates/rows-each.tsx"));
    assert.ok(templatePaths.includes("src/templates/elements/card.gen.tsx"));
    assert.equal(templatePaths.some((path) => !path.endsWith(".tsx")), false);
    for (const candidate of ["data-[layout=grid]:grid", "data-[layout=grid]:md:grid-cols-2", "h-80"]) {
      assert.ok(baseline.candidates.includes(candidate), candidate);
    }
    assert.ok(baseline.stylesheet.css.includes('[data-layout=grid]'));
    assert.ok(baseline.stylesheet.css.includes(".h-80"));
    // A template string the catalog theme does not bind (the hole option "text-fields") is not a class.
    assert.equal(baseline.candidates.includes("text-fields"), false);
    assert.equal(baseline.requiredSemanticVariables.includes("--color-fields"), false);
    console.log("kernel-case template-classes-in-contract");

    const template = await mutate("/src/templates/rows-each.tsx", "bg-[#050607]");
    assert.notEqual(template.id, baseline.id);
    assert.ok(template.candidates.includes("bg-[#050607]"));
    assert.ok(template.stylesheet.css.includes("#050607"));
    console.log("kernel-case template-change-moves-contract");

    // The theme keys the catalog theme cache, so its bytes move the id even with the same candidates.
    const theme = await edit({ "/src/theme.css": (text) => text.replace("--radius: 0.5rem;", "--radius: 0.6rem;") });
    assert.notEqual(theme.id, baseline.id);
    assert.deepEqual(theme.candidates, baseline.candidates);
    assert.ok(theme.stylesheet.theme.css.includes("--radius: 0.6rem;"));
    console.log("kernel-case theme-change-moves-contract");

    const variable = await edit({
      "/src/theme.css": (text) => text.replace(
        "  --color-warning-foreground: var(--warning-foreground);\\n",
        "  --color-warning-foreground: var(--warning-foreground);\\n  --color-probe: var(--warning);\\n",
      ),
      "/src/solid/ui/button.tsx": (text) => text + "\\nconst __style_contract_probe = \\"bg-probe\\";\\n",
    });
    assert.notEqual(variable.id, baseline.id);
    assert.ok(variable.candidates.includes("bg-probe"));
    assert.ok(variable.requiredSemanticVariables.includes("--color-probe"));
    assert.equal(baseline.requiredSemanticVariables.includes("--color-probe"), false);
    console.log("kernel-case semantic-variable-change-moves-contract");
  `,
  );
  const checked = spawnSync(TSX, [kernel], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 180_000,
  });
  check("contract and adversarial kernel", () => {
    assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
    assert.equal((checked.stdout.match(/kernel-case /gu) ?? []).length, 17, checked.stdout);
  });

  for (const name of [
    "exact-closed-contract",
    "stylesheet-theme-pinned",
    "extra-contract-row-refused",
    "changed-stylesheet-bytes-refused",
    "uninspectable-stylesheet-refused",
    "unclassified-variable-refused",
    "missing-public-row-refused",
    "extra-public-row-refused",
    "selected-component-change-moves-contract",
    "imported-helper-change-moves-contract",
    "unscanned-source-edit-keeps-contract",
    "body-edit-keeps-contract",
    "unknown-tailwind-namespace-refused",
    "template-classes-in-contract",
    "template-change-moves-contract",
    "theme-change-moves-contract",
    "semantic-variable-change-moves-contract",
  ]) {
    check(name, () => assert.match(checked.stdout, new RegExp(`kernel-case ${name}\\n`, "u")));
  }

  assert.equal(cases, 20);
  console.log(`gen-catalog-style.test: ${cases} process cases, 17 kernel cases`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
