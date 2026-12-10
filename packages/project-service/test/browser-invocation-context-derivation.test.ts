import { describe, expect, test } from "vitest";
import { SolidCatalogSurface } from "@karst/authoring/project-session";
import {
  acceptedLibraryLinkDiffersV1,
  projectBaseDerivationContextV1,
} from "../src/session-authorities.js";

describe("browser server-module derivation authority", () => {
  test("binds the browser mode while retaining the Node parser component bytes", () => {
    const finalDerivation = Object.freeze({
      parserVersion: "6.0.1",
      installedAuthorityId: `b3:${"1".repeat(32)}` as `b3:${string}`,
      runtimeInstalledGraphIdentity: `b3:${"2".repeat(32)}` as `b3:${string}`,
      clientLibraryHash: `b3:${"3".repeat(32)}`,
      clientLibraryUrl: `/m/b3-${"3".repeat(32)}.js`,
      libraryPartitionIdentity: `b3:${"6".repeat(32)}` as `b3:${string}`,
      styleAuthorityId: `b3:${"4".repeat(32)}`,
      styleSafetyPolicyId: `b3:${"5".repeat(32)}`,
    });
    const solidCatalog = SolidCatalogSurface.open();
    const node = projectBaseDerivationContextV1({ solidCatalog, finalDerivation }, "nf");
    const browser = projectBaseDerivationContextV1(
      {
        solidCatalog,
        finalDerivation: { ...finalDerivation, serverModuleContextMode: "explicit-browser" },
      },
      "nf",
    );

    expect(new TextDecoder().decode(node.parserCompiler.components[0]!.bytes)).toBe(
      JSON.stringify({
        domain: "project-parser-compiler",
        version: "source-complete-incremental-basis+authored-sites/16",
        value: { parserVersion: "6.0.1" },
      }),
    );
    expect(browser.parserCompiler.authorityId).not.toBe(node.parserCompiler.authorityId);
    expect(browser.id).not.toBe(node.id);
    expect(browser.claimExtraction.authorityId).toBe(node.claimExtraction.authorityId);
    expect(browser.preparationAlgorithm.authorityId).toBe(node.preparationAlgorithm.authorityId);
  });
});

describe("library partition derivation authority", () => {
  // A partition change keeps the context; startup detects it by the accepted link.
  test("a different library partition leaves the derivation context unchanged", () => {
    const finalDerivation = Object.freeze({
      parserVersion: "6.0.1",
      installedAuthorityId: `b3:${"1".repeat(32)}` as `b3:${string}`,
      runtimeInstalledGraphIdentity: `b3:${"2".repeat(32)}` as `b3:${string}`,
      clientLibraryHash: `b3:${"3".repeat(32)}`,
      clientLibraryUrl: `/m/b3-${"3".repeat(32)}.js`,
      libraryPartitionIdentity: `b3:${"6".repeat(32)}` as `b3:${string}`,
      styleAuthorityId: `b3:${"4".repeat(32)}`,
      styleSafetyPolicyId: `b3:${"5".repeat(32)}`,
    });
    const solidCatalog = SolidCatalogSurface.open();
    const before = projectBaseDerivationContextV1({ solidCatalog, finalDerivation }, "nf");
    const after = projectBaseDerivationContextV1(
      {
        solidCatalog,
        finalDerivation: { ...finalDerivation, libraryPartitionIdentity: `b3:${"7".repeat(32)}` },
      },
      "nf",
    );

    expect(after.id).toBe(before.id);
  });

  test("startup detects a different link for the accepted roster", async () => {
    const roster = Object.freeze(["@karst/catalog", "karst/helm"]);
    const accepted = (ecosystemModuleHash: `b3:${string}`) =>
      ({
        ecosystem: { ecosystemModuleHash, sortedRequestedSpecifiers: roster },
      }) as Parameters<typeof acceptedLibraryLinkDiffersV1>[0];
    const requested: (readonly string[])[] = [];
    const session = {
      libraryLinkHash: async (specifiers: readonly string[]) => {
        requested.push(specifiers);
        return `b3:${"8".repeat(32)}` as const;
      },
    };

    expect(await acceptedLibraryLinkDiffersV1(accepted(`b3:${"8".repeat(32)}`), session)).toBe(
      false,
    );
    expect(await acceptedLibraryLinkDiffersV1(accepted(`b3:${"9".repeat(32)}`), session)).toBe(
      true,
    );
    expect(requested).toEqual([roster, roster]);
    // A revision without client libraries links nothing.
    expect(await acceptedLibraryLinkDiffersV1({}, session)).toBe(false);
    expect(requested).toHaveLength(2);
  });
});
