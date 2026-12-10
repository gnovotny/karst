/**
 * The installed catalog bundler over the checkout-built installed tree
 * (`prepareSharedCheckoutCatalogAuthority`): the exact catalog population, ecosystem rosters, and
 * bundler refusals from the same graph the checker authority reads. The project-service proofs over
 * the same authority live in `checker-catalog-service.test.ts`, `checker-catalog-dialog-service.test.ts`,
 * and `checker-integration-service.test.ts`.
 */
import { buildClientLibrary } from "@karst/client-compiler";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { solidCatalogKnowledge } from "@karst/catalog/solid-knowledge";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { testEcosystemBundleBuilder } from "../../client-compiler/test/frozen-client-library-fixture";
import {
  ecosystemGraphIdentity,
  type ProjectDependencies,
} from "../../project-service/src/project-dependencies.js";
import {
  CATALOG_SPECIFIER,
  KARST_CHECKOUT,
  digestFile,
  isInside,
  prepareSharedCheckoutCatalogAuthority,
  removeCheckoutCatalogAuthority,
  type CheckoutCatalogAuthority,
} from "./checker-integration-fixture";

function canonicalCatalogPopulation(): readonly string[] {
  const membership = solidCatalogKnowledge.runtimeMembership;
  return Object.freeze([...membership.components, ...membership.utilities].sort());
}

function exportedRuntimeNames(declaration: string): string[] {
  const names = new Set<string>();
  for (const block of declaration.matchAll(/^export \{([^}]+)\}/gmu)) {
    for (const part of block[1]!.split(",")) {
      const member = part.trim();
      if (member === "" || member.startsWith("type ")) continue;
      const renamed = /^(\S+)\s+as\s+(\S+)$/u.exec(member);
      const name = (renamed?.[2] ?? member).trim();
      if (name !== "") names.add(name);
    }
  }
  return [...names].sort();
}

function exportedNamesFromBundle(code: string): string[] {
  const names = new Set<string>();
  for (const block of code.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
    for (const part of block[1]!.split(",")) {
      const member = part.trim();
      if (member === "" || member === "*") continue;
      const renamed = /^(?:type\s+)?(\S+)\s+as\s+(\S+)$/u.exec(member);
      const name = (renamed?.[2] ?? member.replace(/^type\s+/u, "")).trim();
      if (name !== "") names.add(name);
    }
  }
  return [...names].sort();
}

describe("installed catalog checker and bundler correspondence", () => {
  const population = canonicalCatalogPopulation();
  let fixture: CheckoutCatalogAuthority | undefined;
  let project = "";
  let dependencies!: ProjectDependencies;
  let installedGraphIdentity!: `b3:${string}`;
  // The checker resolves karst/catalog from the project's installed tree by package lookup.
  let authority!: Readonly<{
    projectRoot: string;
    projectTsconfigPath: string;
    installedTreeRoot: string;
    installedPackageRoot: string;
    declarationFile: string;
    runtimeFile: string;
  }>;
  let library!: Awaited<ReturnType<typeof buildClientLibrary>>;
  let builder!: ReturnType<typeof testEcosystemBundleBuilder>;
  let manifestDigest = "";
  let lockDigest = "";

  beforeAll(async () => {
    fixture = await prepareSharedCheckoutCatalogAuthority();
    ({ dependencies, manifestDigest, lockDigest } = fixture);
    installedGraphIdentity = ecosystemGraphIdentity(dependencies.identity, []);
    project = fixture.authorityRoot;
    authority = Object.freeze({
      projectRoot: project,
      projectTsconfigPath: join(project, "tsconfig.json"),
      installedTreeRoot: join(project, "node_modules"),
      installedPackageRoot: join(project, "node_modules/karst"),
      declarationFile: join(project, "node_modules/karst/dist/catalog/index.d.ts"),
      runtimeFile: join(project, "node_modules/karst/dist/catalog/index.js"),
    });
    const installedKarst = join(project, "node_modules/karst");
    library = await buildClientLibrary({
      dev: false,
      inputs: {
        runtimeRoot: join(installedKarst, "dist/runtime"),
        clientExecutorModule: join(installedKarst, "dist/runtime/client-executor.js"),
      },
    });
    builder = testEcosystemBundleBuilder(project, installedGraphIdentity);
  }, 600_000);

  afterAll(() => {
    removeCheckoutCatalogAuthority(fixture);
  });

  it("resolves karst/catalog from a lockfile/installed graph outside the Karst checkout", () => {
    const tsconfig = JSON.parse(readFileSync(authority.projectTsconfigPath, "utf8")) as {
      compilerOptions?: { paths?: unknown; baseUrl?: unknown };
    };
    expect(isInside(KARST_CHECKOUT, authority.projectRoot)).toBe(false);
    expect(isInside(KARST_CHECKOUT, authority.installedPackageRoot)).toBe(false);
    expect(tsconfig.compilerOptions?.paths).toBeUndefined();
    expect(tsconfig.compilerOptions?.baseUrl).toBeUndefined();
    expect(digestFile(join(authority.projectRoot, "package.json"))).toBe(manifestDigest);
    expect(digestFile(join(authority.projectRoot, "package-lock.json"))).toBe(lockDigest);
  });

  it("installed dist/catalog/index.d.ts exports the exact classified population", () => {
    expect(population).toEqual([...population].sort());
    expect(exportedRuntimeNames(readFileSync(authority.declarationFile, "utf8"))).toEqual([
      ...population,
    ]);
  });

  it("bundles the exact classified population from the same installed graph", async () => {
    const bundled = await builder({
      specifiers: [CATALOG_SPECIFIER],
      dev: false,
      libraryUrl: library.url,
      libraryHash: library.hash,
    });
    expect(bundled.bytes.byteLength).toBeGreaterThan(0);
    expect(exportedNamesFromBundle(new TextDecoder().decode(bundled.bytes))).toEqual([
      ...population,
    ]);
  }, 180_000);

  it("keeps catalog-only, router-only, and combined ecosystem rosters exact and distinct", async () => {
    const cases = [
      [CATALOG_SPECIFIER],
      ["@solidjs/router"],
      ["@solidjs/router", CATALOG_SPECIFIER],
    ] as const;
    const identities = new Set<string>();
    for (const requested of cases) {
      const sorted = sourceOnlyRequestedEcosystemSpecifiers(requested);
      const graphIdentity = ecosystemGraphIdentity(dependencies.identity, sorted);
      const exactBuilder = testEcosystemBundleBuilder(project, graphIdentity);
      const module = await exactBuilder({
        specifiers: requested,
        dev: false,
        libraryUrl: library.url,
        libraryHash: library.hash,
      });
      identities.add(
        JSON.stringify([graphIdentity, sorted, library.hash, module.hash, module.url]),
      );
    }
    expect(identities.size).toBe(cases.length);
  }, 180_000);
});
