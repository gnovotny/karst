/**
 * Keyed `Show` with a callback child through the platform Tier-0 screen that
 * production contract admission runs
 * (docs/specs/preparation-and-admission.md#incremental-derivation).
 */
import { expect, test } from "vitest";
import type { NormNode } from "@karst/nf-core";

import {
  checkCatalogTier0V1,
  checkPlatformControlTier0,
  deriveProject,
} from "../src/project-derive";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { SolidCatalogSurface } from "../src/solid-catalog-surface";

const MAIN = "app/main.tsx";

function findTag(node: NormNode, tag: string): NormNode | undefined {
  if (node.kind === "Element" && node.atoms[0] === tag) return node;
  for (const child of node.children) {
    const found = findTag(child, tag);
    if (found !== undefined) return found;
  }
  return undefined;
}

async function showTier0(jsx: string) {
  const project = await deriveProject([
    {
      path: MAIN,
      source: [
        'import { createSignal, Show } from "solid-js";',
        "export function App() {",
        "  const [count, setCount] = createSignal(1);",
        "  const save = (next: number) => { setCount(next); };",
        `  return ${jsx};`,
        "}",
        "",
      ].join("\n"),
    },
  ]);
  const file = project.files[0]!;
  // Same context production builds in the catalog Tier-0 occurrence walk.
  return checkPlatformControlTier0("Show", {
    project,
    filePath: MAIN,
    element: findTag(file.module.nf, "Show")!,
    retainedCompiledExpressions: file.module.retainedCompiledExpressions,
  });
}

test.each([
  ["keyed with an element child", "<Show when={count()} keyed><span>ok</span></Show>"],
  ["keyed={false}", "<Show when={count()} keyed={false}><span>ok</span></Show>"],
  ["a callback child without keyed", "<Show when={count()}>{value => <p>{value()}</p>}</Show>"],
  ["keyed with a callback child", "<Show when={count()} keyed>{value => <p>{value}</p>}</Show>"],
])("Show admits %s", async (_label, jsx) => {
  expect(await showTier0(jsx)).toEqual({ ok: true });
});

// The production contract-admission path: cold facts, then the catalog Tier-0 check, which
// throws KST_ELEMENT_BINDING_INVALID on the first refused site and returns the admitted sites.
const encoder = new TextEncoder();

function derivationContext() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: `${kind}-fixture`, version: "1", bytes: encoder.encode(kind) },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

async function productionFacts(jsx: string) {
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: [
          {
            path: "src/App.tsx",
            kind: "module",
            bytes: encoder.encode(
              [
                'import { createSignal, For, Show } from "solid-js";',
                "export function App() {",
                "  const [count, setCount] = createSignal(1);",
                "  const save = (next: number) => { setCount(next); };",
                `  return ${jsx};`,
                "}",
                "",
              ].join("\n"),
            ),
          },
        ],
      },
      assets: { revision: 1, assets: [] },
      derivationContext: derivationContext(),
    },
    new AbortController().signal,
  );
  return facts;
}

async function prepareProduction(jsx: string) {
  const facts = await productionFacts(jsx);
  return checkCatalogTier0V1(SolidCatalogSurface.open(), facts, null);
}

test("production contract admission admits the ledger's keyed Show composition", async () => {
  const check = await prepareProduction(
    "<Show when={count()} keyed>{value => <><p>{value}</p><button onClick={() => save(value + 1)}>Increment</button></>}</Show>",
  );
  expect(check.sites.length).toBeGreaterThan(0);
  expect(check.sites.every((site) => site.result.ok)).toBe(true);
});

test("production contract admission keeps the site while ordinary attributes defer to the checker", async () => {
  const check = await prepareProduction("<Show when={count()} bogus><span>ok</span></Show>");
  expect(check.sites.length).toBeGreaterThan(0);
  expect(check.sites.every((site) => site.result.ok)).toBe(true);
});

test("the catalog Tier-0 check refuses the first failing occurrence", async () => {
  const facts = await productionFacts("<For each={[1, 2]}><span>row</span></For>");
  const catalog = SolidCatalogSurface.open();
  let refusal: unknown;
  try {
    checkCatalogTier0V1(catalog, facts, null);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toMatchObject({
    code: "KST_ELEMENT_BINDING_INVALID",
    fault: "user",
    file: "src/App.tsx",
    repair: {
      id: "fix-element-binding",
      params: {
        component: "For",
        issues: [
          {
            kind: "children",
            path: ["children"],
            expected: "template-arrow",
            actual: "element-children",
          },
        ],
      },
    },
  });
  // An affected-path pass reads only the named files.
  expect(checkCatalogTier0V1(catalog, facts, []).sites).toEqual([]);
  expect(() => checkCatalogTier0V1(catalog, facts, ["src/App.tsx"])).toThrow(
    /KST_ELEMENT_BINDING_INVALID/u,
  );
});

test("the catalog Tier-0 check admits every occurrence", async () => {
  const facts = await productionFacts("<For each={[1, 2]}>{(row) => <span>{row}</span>}</For>");
  const check = checkCatalogTier0V1(SolidCatalogSurface.open(), facts, null);
  expect(check.sites.map((site) => [site.component, site.resolved.kind, site.result])).toEqual([
    ["For", "platform", { ok: true }],
    ["span", "intrinsic", { ok: true }],
  ]);
});
