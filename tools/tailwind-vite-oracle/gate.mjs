#!/usr/bin/env node
/**
 * Semantic oracle gate: official @tailwindcss/vite@4.3.2 vs virtual Oxide.
 * Vite post-minification is off so Vite 8's Lightning 1.33 cannot transform.
 * Unclassified differences, unexpected Vite results, and missing Karst
 * dispositions fail closed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { Scanner } from "@tailwindcss/oxide";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const json = process.argv.includes("--json");
const require = createRequire(import.meta.url);
const STRIP = "--experimental-strip-types";

async function loadContract() {
  const url = pathToFileURL(path.resolve(HERE, "../../packages/style-engine/src/oracle.ts")).href;
  try {
    return await import(url);
  } catch (error) {
    if (!process.execArgv.includes(STRIP)) {
      const result = spawnSync(process.execPath, [STRIP, ...process.argv.slice(1)], {
        stdio: "inherit",
        env: process.env,
      });
      process.exit(result.status === null ? 1 : result.status);
    }
    throw error;
  }
}

function packageVersion(packageName) {
  let dir = path.dirname(require.resolve(packageName));
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "package.json");
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      if (parsed.name === packageName) return parsed.version;
    }
    dir = path.dirname(dir);
  }
  throw new Error(`could not locate ${packageName} package.json`);
}

const SCANNER_FIXTURES = [
  {
    id: "class",
    file: "class.tsx",
    intended: ["flex", "p-4"],
    expectedSelectors: [".flex", ".p-4"],
    content: `export function Card() {\n  return <section class="flex p-4">Ok</section>;\n}\n`,
  },
  {
    id: "className",
    file: "className.tsx",
    intended: ["gap-2"],
    expectedSelectors: [".gap-2"],
    content: `export function Card() {\n  return <section className="gap-2">Ok</section>;\n}\n`,
  },
  {
    id: "classList",
    file: "classList.tsx",
    intended: ["hidden"],
    expectedSelectors: [".hidden"],
    content: `export function Card() {\n  return <section classList={{ hidden: true }}>Ok</section>;\n}\n`,
  },
  {
    id: "js-string-escape",
    file: "js-string-escape.tsx",
    intended: ["flex", "gap-2"],
    expectedSelectors: [".flex", ".gap-2"],
    content: `export function Card() {\n  return <section class={"flex gap-2"}>Ok</section>;\n}\n`,
  },
  {
    id: "jsx-entity",
    file: "jsx-entity.tsx",
    intended: ["p-4"],
    expectedSelectors: [".p-4"],
    content: `export function Card() {\n  return <section class="p-4">A&nbsp;B</section>;\n}\n`,
  },
  {
    id: "cva",
    file: "cva.tsx",
    intended: ["inline-flex", "px-4"],
    expectedSelectors: [".inline-flex", ".px-4"],
    content: `const button = { base: "inline-flex", md: "px-4" };\nexport function Card() {\n  return <section class={button.base}>Ok</section>;\n}\n`,
  },
  {
    id: "cn-helper",
    file: "cn.tsx",
    intended: ["flex", "items-center"],
    expectedSelectors: [".flex", ".items-center"],
    content: `function cn(...parts) { return parts.filter(Boolean).join(" "); }\nexport function Card() {\n  return <section class={cn("flex", "items-center")}>Ok</section>;\n}\n`,
  },
  {
    id: "lookup-table",
    file: "lookup.tsx",
    intended: ["bg-green-500", "bg-red-500"],
    expectedSelectors: [".bg-green-500", ".bg-red-500"],
    content: `const tones = { ok: "bg-green-500", danger: "bg-red-500" };\nexport function Card() {\n  return <section class={tones.ok}>Ok</section>;\n}\n`,
  },
];

const POLICY_FIXTURES = [
  {
    id: "policy.config-directive",
    css: `@import "tailwindcss";\n@config "./tailwind.config.js";\n@source "./card.tsx";\n`,
    files: {
      "tailwind.config.js": `export default { theme: { extend: { colors: { brand: "#ff0000" } } } };\n`,
      "card.tsx": `export function Card() { return <section class="bg-brand">Ok</section>; }\n`,
    },
    evidence: (css, helpers) => helpers.semanticRuleSelectors(css).includes(".bg-brand"),
  },
  {
    id: "policy.plugin-directive",
    css: `@import "tailwindcss";\n@plugin "./plugin.js";\n`,
    files: {
      "plugin.js": `export default function plugin({ addUtilities }) { addUtilities({ ".from-plugin": { color: "red" } }) }\n`,
    },
    evidence: (css, helpers) => helpers.semanticRuleSelectors(css).includes(".from-plugin"),
  },
  {
    id: "policy.external-url",
    css: `@import "https://example.com/remote.css";\n@import "tailwindcss" source(none);\n`,
    files: {},
    evidence: (css) => css.includes("https://example.com/remote.css"),
  },
  {
    id: "policy.root-absolute-url",
    css: `@import "tailwindcss" source(none);\n.hero { background: url("/logo.png"); }\n`,
    files: {},
    evidence: (css) => /url\((['"]?)\/logo\.png\1\)/.test(css),
  },
  {
    id: "policy.data-url",
    css: `@import "tailwindcss" source(none);\n.hero { background: url("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="); }\n`,
    files: {},
    evidence: (css) => css.includes("data:image/gif;base64"),
  },
  {
    id: "policy.local-font",
    css: `@import "tailwindcss" source(none);\n@font-face { font-family: X; src: local("Arial"); }\n`,
    files: {},
    evidence: (css) => /local\(/.test(css),
  },
  {
    id: "policy.envelope-glob-vs-vite-fs",
    css: `@import "tailwindcss" source(none);\n@source "./**/*.tsx";\n`,
    files: {
      "app/card.tsx": `export function Card() { return <section class="underline">Ok</section>; }\n`,
      "secret/hidden.tsx": `export function Secret() { return <section class="line-through">X</section>; }\n`,
    },
    evidence: (css, helpers) => helpers.semanticRuleSelectors(css).includes(".line-through"),
  },
  {
    id: "policy.nf-print-vs-raw-comments",
    css: `@import "tailwindcss";\n@source "./card.tsx";\n`,
    files: {
      "card.tsx": `export function Card() {\n  // hidden\n  return <section>Ok</section>;\n}\n`,
    },
    evidence: (css, helpers) => helpers.semanticRuleSelectors(css).includes(".hidden"),
  },
  {
    id: "policy.shadowroot-document-selectors",
    css: `@import "tailwindcss" source(none);\nbody { color: red; }\n`,
    files: {},
    evidence: (css, helpers) => helpers.semanticRuleSelectors(css).includes("body"),
  },
  {
    id: "policy.no-public-root",
    css: `@import "tailwindcss" source(none);\n.hero { background: url("/favicon.ico"); }\n`,
    files: {},
    evidence: (css) => /url\((['"]?)\/favicon\.ico\1\)/.test(css),
  },
];

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function oxideCandidates(content, extension) {
  const scanner = new Scanner({ sources: [] });
  return uniqueSorted(scanner.scanFiles([{ content, extension }]));
}

async function viteCss(files, css) {
  const root = mkdtempSync(path.join(HERE, ".scratch-"));
  try {
    writeFileSync(
      path.join(root, "index.html"),
      `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body></body></html>\n`,
    );
    writeFileSync(path.join(root, "style.css"), css);
    for (const [name, content] of Object.entries(files)) {
      const full = path.join(root, name);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    const result = await build({
      configFile: false,
      root,
      logLevel: "error",
      plugins: [tailwindcss()],
      build: {
        write: false,
        cssCodeSplit: false,
        cssMinify: false,
        minify: false,
        rollupOptions: { input: path.join(root, "index.html") },
      },
    });
    const outputs = result.output ?? [];
    const emitted = outputs
      .filter((item) => item.type === "asset" && item.fileName.endsWith(".css"))
      .map((item) => item.source)
      .join("\n");
    if (!emitted) throw new Error("vite oracle produced no CSS");
    return { ok: true, css: String(emitted) };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const contract = await loadContract();
  const {
    classifyOracleDifference,
    expectedRefusalRoster,
    semanticCssDeltaSelectors,
    semanticCssHasDeclaration,
    semanticRuleSelectors,
  } = contract;

  const vitePluginVersion = packageVersion("@tailwindcss/vite");
  const tailwindVersion = packageVersion("tailwindcss");
  const twAnimateCssVersion = packageVersion("tw-animate-css");
  if (
    vitePluginVersion !== "4.3.2" ||
    tailwindVersion !== "4.3.2" ||
    twAnimateCssVersion !== "1.2.8"
  ) {
    throw new Error(
      `oracle pins drifted: vite-plugin ${vitePluginVersion} tailwindcss ${tailwindVersion} ` +
        `tw-animate-css ${twAnimateCssVersion}`,
    );
  }

  const baseline = await viteCss({}, `@import "tailwindcss" source(none);\n`);
  if (!baseline.ok) throw new Error(`baseline vite css failed: ${baseline.error}`);

  const helpers = { semanticRuleSelectors, semanticCssDeltaSelectors };
  const scannerAgreement = [];
  const unclassified = [];

  const animationClasses = [
    "animate-in",
    "animate-out",
    "fade-in",
    "fade-out",
    "zoom-in-95",
    "zoom-out-95",
    "slide-in-from-left-2",
    "slide-out-to-right-2",
    "animate-caret-blink",
  ];
  const animationCompiled = await viteCss(
    { "animation.tsx": `<div class=${JSON.stringify(animationClasses.join(" "))}></div>\n` },
    '@import "tailwindcss";\n@import "tw-animate-css";\n',
  );
  const animationSelectors = animationCompiled.ok
    ? semanticRuleSelectors(animationCompiled.css)
    : [];
  const animationMissing = animationClasses.filter(
    (name) => !animationSelectors.includes(`.${name}`),
  );
  const animationOutcome = {
    fixtureId: "package.tw-animate-css",
    ok:
      animationCompiled.ok &&
      animationMissing.length === 0 &&
      semanticCssHasDeclaration(animationCompiled.css, ".animate-in", "animation") &&
      semanticCssHasDeclaration(animationCompiled.css, ".animate-out", "animation") &&
      semanticCssHasDeclaration(animationCompiled.css, ".fade-in", "--tw-enter-opacity") &&
      semanticCssHasDeclaration(animationCompiled.css, ".fade-out", "--tw-exit-opacity") &&
      semanticCssHasDeclaration(animationCompiled.css, ".zoom-in-95", "--tw-enter-scale") &&
      semanticCssHasDeclaration(animationCompiled.css, ".zoom-out-95", "--tw-exit-scale") &&
      semanticCssHasDeclaration(
        animationCompiled.css,
        ".slide-in-from-left-2",
        "--tw-enter-translate-x",
      ) &&
      semanticCssHasDeclaration(
        animationCompiled.css,
        ".slide-out-to-right-2",
        "--tw-exit-translate-x",
      ) &&
      semanticCssHasDeclaration(animationCompiled.css, ".animate-caret-blink", "animation"),
    missingSelectors: animationMissing,
    error: animationCompiled.ok ? undefined : animationCompiled.error,
  };
  if (!animationOutcome.ok) {
    unclassified.push({
      fixtureId: animationOutcome.fixtureId,
      kind: "css",
      missingSemantic: animationCompiled.ok ? animationMissing : animationCompiled.error,
    });
  }

  for (const fixture of SCANNER_FIXTURES) {
    const oxide = oxideCandidates(fixture.content, "tsx");
    const compiled = await viteCss(
      { [fixture.file]: fixture.content },
      `@import "tailwindcss";\n@source ${JSON.stringify("./" + fixture.file)};\n`,
    );
    const missingFromOxide = fixture.intended.filter((name) => !oxide.includes(name));
    let missingSemantic = [...fixture.expectedSelectors];
    let semanticSelectors = [];
    let ok = compiled.ok && missingFromOxide.length === 0;
    if (compiled.ok) {
      semanticSelectors = [...semanticCssDeltaSelectors(baseline.css, compiled.css)];
      missingSemantic = fixture.expectedSelectors.filter(
        (selector) => !semanticSelectors.includes(selector),
      );
      ok = ok && missingSemantic.length === 0;
      if (
        fixture.expectedSelectors.includes(".flex") &&
        !semanticCssHasDeclaration(compiled.css, ".flex", "display", "flex")
      ) {
        ok = false;
        missingSemantic = [...new Set([...missingSemantic, ".flex{display:flex}"])];
      }
    }
    scannerAgreement.push({
      fixtureId: fixture.id,
      ok,
      intended: fixture.intended,
      oxide,
      semanticSelectors,
      missingFromOxide,
      missingSemantic: compiled.ok ? missingSemantic : [`vite: ${compiled.error}`],
    });
    if (!ok) {
      unclassified.push({
        fixtureId: fixture.id,
        kind: "css",
        missingFromOxide,
        missingSemantic: compiled.ok ? missingSemantic : compiled.error,
      });
    }
  }

  const policyOutcomes = [];
  const roster = expectedRefusalRoster();
  for (const policy of roster) {
    const fixture = POLICY_FIXTURES.find((row) => row.id === policy.id);
    if (fixture === undefined) {
      unclassified.push({
        fixtureId: policy.id,
        kind: "policy",
        reason: "missing executable fixture",
      });
      policyOutcomes.push({
        fixtureId: policy.id,
        ok: false,
        reason: "missing executable fixture",
      });
      continue;
    }
    const compiled = await viteCss(fixture.files, fixture.css);
    const viteOutcome = compiled.ok ? "accepted" : "error";
    const evidenceOk = compiled.ok && fixture.evidence(compiled.css, helpers);
    const karst = policy.disposition === "refusal" ? policy.diagnostic : "none";
    let classified;
    try {
      if (!evidenceOk) {
        throw new Error(
          compiled.ok
            ? `unexpected Vite result: ${policy.id} accepted without expected evidence`
            : `unexpected Vite result: ${policy.id} ${compiled.error}`,
        );
      }
      classified = classifyOracleDifference({
        fixtureId: policy.id,
        kind: policy.disposition === "refusal" ? "refusal" : "policy",
        karst,
        vite: viteOutcome === "accepted" ? "emitted" : viteOutcome,
      });
    } catch (error) {
      unclassified.push({
        fixtureId: policy.id,
        kind: "policy",
        reason: String(error?.message ?? error),
      });
      policyOutcomes.push({
        fixtureId: policy.id,
        ok: false,
        disposition: policy.disposition,
        diagnostic: policy.diagnostic,
        repair: policy.repair,
        viteOutcome,
        error: String(error?.message ?? error),
      });
      continue;
    }
    policyOutcomes.push({
      fixtureId: policy.id,
      ok: classified.ok === true,
      disposition: policy.disposition,
      diagnostic: policy.diagnostic,
      repair: policy.repair,
      viteOutcome,
      owningTask: policy.owningTask,
    });
  }

  const report = {
    oracleRoot: path.relative(path.resolve(HERE, "../.."), HERE),
    pins: {
      "@tailwindcss/vite": vitePluginVersion,
      tailwindcss: tailwindVersion,
      "tw-animate-css": twAnimateCssVersion,
      vite: packageVersion("vite"),
    },
    cssMinify: false,
    scannerAgreement,
    animationOutcome,
    policyOutcomes,
    unclassified,
  };

  if (json) process.stdout.write(`${JSON.stringify(report)}\n`);
  else {
    console.log(
      `tailwind-vite-oracle: ${scannerAgreement.length} scanner fixtures, ${policyOutcomes.length} policy fixtures`,
    );
    if (unclassified.length > 0) {
      console.error("unclassified oracle differences", unclassified);
    }
  }
  if (unclassified.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
