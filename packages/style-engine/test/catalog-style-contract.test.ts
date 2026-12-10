import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  CATALOG_CANDIDATE_STYLE_CONTRACT,
  catalogStyleContractId,
} from "../src/catalog-style-contract-value";
import { verifyCatalogStyleContract } from "../src/catalog-style-contract";
import { catalogThemeDefinitionsCss, isCatalogThemeCss } from "../src/catalog-theme";
import { productionStyleEngineAuthority } from "../src/production-authority";
import {
  EDITED_CATALOG_CONTRACT,
  EDITED_THEME_CSS,
  reidentifyContract,
} from "./edited-catalog-contract";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PACKAGE_JSON = path.resolve(PACKAGE_ROOT, "../catalog/package.json");

describe("catalog candidate/style contract", () => {
  // The value module closes the generated contract without its content hashes; this recomputes them.
  test("admits the exact generated contract as a closed immutable value", () => {
    const verified = verifyCatalogStyleContract(
      structuredClone(CATALOG_CANDIDATE_STYLE_CONTRACT),
      CATALOG_CANDIDATE_STYLE_CONTRACT.id,
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("expected verified contract");
    expect(verified.value.id).toBe(CATALOG_CANDIDATE_STYLE_CONTRACT.id);
    expect(verified.value.candidates.length).toBeGreaterThan(0);
    expect(Object.isFrozen(verified.value)).toBe(true);
    expect(Object.isFrozen(verified.value.candidates)).toBe(true);
    expect(verified.value.stylesheet.contentId).toBe(
      CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.contentId,
    );
    expect(verified.value.stylesheet.css).toContain(".pointer-events-auto");
    expect(verified.value.stylesheet.css).toContain("var(--color-primary)");
    expect(verified.value.stylesheet.css).toContain("var(--animate-kb-collapsible-down)");
  });

  // Template fills are copied into programs, which runtime discovery does not scan.
  test("covers classes that appear only in catalog templates", () => {
    for (const candidate of [
      "data-[layout=grid]:grid",
      "data-[layout=grid]:md:grid-cols-2",
      "h-80",
    ]) {
      expect(CATALOG_CANDIDATE_STYLE_CONTRACT.candidates).toContain(candidate);
    }
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css).toContain("[data-layout=grid]");
  });

  // The id is the style identity: every field is a style input, and each one moves it.
  test("the contract id hashes exactly the contract's style inputs", () => {
    const { id, ...projection } = CATALOG_CANDIDATE_STYLE_CONTRACT;
    expect(catalogStyleContractId(projection)).toBe(id);
    expect(catalogStyleContractId(CATALOG_CANDIDATE_STYLE_CONTRACT)).toBe(id);
    const leaves: string[] = [];
    const walk = (value: unknown, path: string): void => {
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        for (const [key, child] of Object.entries(value))
          walk(child, path === "" ? key : `${path}.${key}`);
      } else leaves.push(path);
    };
    walk(projection, "");
    expect(leaves.sort()).toEqual([
      "candidates",
      "optimizer.package",
      "optimizer.presetId",
      "optimizer.version",
      "requiredSemanticVariables",
      "scanner.adapterContentId",
      "scanner.adapterPolicy",
      "scanner.integrity",
      "scanner.nativeSelectionPolicy",
      "scanner.package",
      "scanner.version",
      "schema",
      "stylesheet.byteLength",
      "stylesheet.compileCss",
      "stylesheet.contentId",
      "stylesheet.css",
      "stylesheet.theme.byteLength",
      "stylesheet.theme.contentId",
      "stylesheet.theme.css",
      "stylesheet.theme.logicalPath",
      "stylesheet.theme.specifier",
      "stylesheet.twAnimate.contentId",
      "stylesheet.twAnimate.css",
      "stylesheet.twAnimate.integrity",
      "stylesheet.twAnimate.package",
      "stylesheet.twAnimate.version",
      "stylesheet.utilityOrder",
      "tailwind.derivationPolicyId",
      "tailwind.integrity",
      "tailwind.package",
      "tailwind.version",
    ]);
    for (const leaf of leaves) {
      const changed = structuredClone(projection) as Record<string, unknown>;
      const keys = leaf.split(".");
      const parent = keys
        .slice(0, -1)
        .reduce((row, key) => row[key] as Record<string, unknown>, changed);
      const last = keys.at(-1)!;
      const value = parent[last];
      parent[last] = Array.isArray(value)
        ? value.slice(1)
        : typeof value === "number"
          ? value + 1
          : `${String(value)}~`;
      expect(catalogStyleContractId(changed as typeof projection), leaf).not.toBe(id);
    }
  });

  test("refuses a changed contract identity", () => {
    const changed = { ...CATALOG_CANDIDATE_STYLE_CONTRACT, id: `b3:${"0".repeat(32)}` };
    expect(verifyCatalogStyleContract(changed, CATALOG_CANDIDATE_STYLE_CONTRACT.id)).toEqual({
      ok: false,
      diagnostic: { code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" },
    });
  });

  test("refuses a closed contract under a different admitted authority identity", () => {
    expect(
      verifyCatalogStyleContract(CATALOG_CANDIDATE_STYLE_CONTRACT, `b3:${"0".repeat(32)}`),
    ).toEqual({
      ok: false,
      diagnostic: { code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" },
    });
  });

  test("refuses changed candidate rows under the original identity", () => {
    const changed = {
      ...CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidates: CATALOG_CANDIDATE_STYLE_CONTRACT.candidates.slice(1),
    };
    expect(verifyCatalogStyleContract(changed, CATALOG_CANDIDATE_STYLE_CONTRACT.id).ok).toBe(false);
  });

  test.each([
    [
      "optimizer pin",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        optimizer: { ...contract.optimizer, version: "1.31.0" },
      }),
    ],
    [
      "optimizer preset",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        optimizer: { ...contract.optimizer, presetId: "unselected" },
      }),
    ],
    [
      "Tailwind pin",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        tailwind: { ...contract.tailwind, version: "4.3.1" },
      }),
    ],
    [
      "scanner wrapper",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        scanner: { ...contract.scanner, version: "4.3.1" },
      }),
    ],
    [
      "scanner adapter",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        scanner: { ...contract.scanner, adapterContentId: `b3:${"f".repeat(32)}` },
      }),
    ],
    [
      "native-selection policy",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        scanner: { ...contract.scanner, nativeSelectionPolicy: "style-native-selection-v1" },
      }),
    ],
  ])("refuses a self-consistent contract with a stale %s", (_label, mutate) => {
    const { id: _priorId, ...projection } = mutate(CATALOG_CANDIDATE_STYLE_CONTRACT);
    const changed = reidentifyContract(
      projection as Omit<typeof CATALOG_CANDIDATE_STYLE_CONTRACT, "id">,
    );
    expect(verifyCatalogStyleContract(changed, changed.id)).toEqual({
      ok: false,
      diagnostic: { code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" },
    });
  });

  test.each([
    [
      "theme bytes",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        stylesheet: {
          ...contract.stylesheet,
          theme: {
            ...contract.stylesheet.theme,
            css: contract.stylesheet.theme.css.replace("0.5rem", "0.6rem"),
          },
        },
      }),
    ],
    [
      "theme specifier",
      (contract: typeof CATALOG_CANDIDATE_STYLE_CONTRACT) => ({
        ...contract,
        stylesheet: {
          ...contract.stylesheet,
          theme: { ...contract.stylesheet.theme, specifier: "karst/catalog/other.css" },
        },
      }),
    ],
  ])("refuses a self-consistent contract with a malformed %s", (_label, mutate) => {
    const { id: _priorId, ...projection } = mutate(CATALOG_CANDIDATE_STYLE_CONTRACT);
    const changed = reidentifyContract(
      projection as Omit<typeof CATALOG_CANDIDATE_STYLE_CONTRACT, "id">,
    );
    expect(verifyCatalogStyleContract(changed, changed.id).ok).toBe(false);
  });

  test("refuses extra contract fields", () => {
    expect(
      verifyCatalogStyleContract(
        {
          ...CATALOG_CANDIDATE_STYLE_CONTRACT,
          themeCss: "@theme {}",
        },
        CATALOG_CANDIDATE_STYLE_CONTRACT.id,
      ).ok,
    ).toBe(false);
  });

  test("does not invoke hostile accessors", () => {
    let invoked = false;
    const hostile = {};
    Object.defineProperty(hostile, "schema", {
      enumerable: true,
      get() {
        invoked = true;
        throw new Error("must not run");
      },
    });
    expect(verifyCatalogStyleContract(hostile, CATALOG_CANDIDATE_STYLE_CONTRACT.id).ok).toBe(false);
    expect(invoked).toBe(false);
  });

  test("contains the exact full stylesheet compiled from the pinned theme export", () => {
    const serialized = JSON.stringify(CATALOG_CANDIDATE_STYLE_CONTRACT);
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.byteLength).toBeGreaterThan(0);
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css).toContain(
      "@keyframes kb-collapsible-down",
    );
    expect(serialized).not.toContain("@karst/catalog/theme.css");
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.theme.css).toBe(
      readFileSync(new URL("../../catalog/src/theme.css", import.meta.url), "utf8"),
    );
  });

  test("keeps the candidate/style contract off every public catalog export", () => {
    const packageJson = JSON.parse(readFileSync(CATALOG_PACKAGE_JSON, "utf8")) as {
      readonly exports: Readonly<Record<string, string>>;
    };
    expect(packageJson.exports["./catalog-style-contract"]).toBeUndefined();
    expect(packageJson.exports["./internal/catalog-style-contract"]).toBeUndefined();
    expect(packageJson.exports["./internal/catalog-style-contract-schema"]).toBeUndefined();
    expect(packageJson.exports["./style-authority"]).toBeUndefined();
    expect(packageJson.exports["./theme.css"]).toBeUndefined();
    expect(packageJson.exports["./solid"]).toBeUndefined();
  });

  test("a regenerated session contract names its own authority and catalog theme", () => {
    const contract = CATALOG_CANDIDATE_STYLE_CONTRACT;
    const edited = EDITED_CATALOG_CONTRACT;
    const css = EDITED_THEME_CSS;
    expect(css).not.toBe(contract.stylesheet.theme.css);
    // A regenerated catalog part verifies under the build's toolchain pins.
    expect(verifyCatalogStyleContract(edited, edited.id).ok).toBe(true);

    const stock = productionStyleEngineAuthority(undefined, CATALOG_CANDIDATE_STYLE_CONTRACT);
    const session = productionStyleEngineAuthority(undefined, edited);
    expect(stock.catalog).toEqual({ id: contract.id, contract });
    expect(session.catalog).toEqual({ id: edited.id, contract: edited });
    expect(session.id).not.toBe(stock.id);

    // The theme cache follows the contract id, in either order.
    expect(isCatalogThemeCss(contract.stylesheet.theme.css, contract)).toBe(true);
    expect(isCatalogThemeCss(contract.stylesheet.theme.css, edited)).toBe(false);
    expect(isCatalogThemeCss(css, edited)).toBe(true);
    expect(isCatalogThemeCss(css, contract)).toBe(false);
    expect(catalogThemeDefinitionsCss(edited)).toContain("0.6rem");
    expect(catalogThemeDefinitionsCss(contract)).not.toContain("0.6rem");
  });
});
