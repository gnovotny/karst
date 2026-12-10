import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { hashCanonicalId } from "@karst/crypto";
import {
  clientModuleUrl,
  releaseModuleUrl,
  contentIdBoundTo,
  libraryBindingFromBytes,
  libraryLinkWildcardFromBytes,
} from "@karst/atlas";
import {
  decodeLibraryPartition,
  encodeLibraryPartition,
  LIBRARY_LAZY_RESOLVER,
  libraryPartitionLink,
} from "@karst/client-compiler/library-partition";
import {
  parseBrowserRuntimeBootConfig,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import { LIGHTNINGCSS_PACKAGE, OXIDE_PACKAGE } from "@karst/style-engine/project-authority";
import type { ClassScannerProvider, CssTransformProvider } from "@karst/style-engine";
import {
  createColdStyleProvider,
  type AcceptedColdStyleMaterialV1,
} from "@karst/style-engine/cold-style-provider";
import {
  buildColdStyleCorpus,
  createPinnedColdStyleRuntime,
} from "@karst/style-engine/cold-style-runtime";
import { normalizeProjectModules } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { InstalledKarstRuntimeAuthority } from "../src/installed-runtime-authority.js";
import { createFsEcosystemMaterialStore } from "../src/ecosystem-material.js";
import {
  closeSessionCatalogValuesV1,
  STATIC_SESSION_CATALOG_VALUES_V1,
} from "../src/session-catalog-values.js";
import {
  createProjectSessionAuthorities,
  installedAuthorityIdentityV1,
  projectBaseDerivationContextV1,
  sameInstalledAuthorityIdentityV1,
} from "../src/session-authorities.js";
import { catalogValuesWithCandidate } from "./catalog-values-fixture.js";
import { useLibraryPartitionTestStore } from "./library-partition-test-store.js";
import {
  TEST_LIBRARY_PARTITION_STORE,
  writeProjectDependencies,
} from "./project-dependencies-fixture.js";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";

const acquire = vi.hoisted(() => ({
  scanner: vi.fn<(...args: unknown[]) => Promise<ClassScannerProvider>>(),
  cssTransform: vi.fn<(...args: unknown[]) => Promise<CssTransformProvider>>(),
  bundler: vi.fn<(...args: unknown[]) => Promise<{ build: typeof build }>>(),
}));
const browserProfile = vi.hoisted(() => ({
  current: undefined as BrowserRuntimeProfile | undefined,
}));
vi.mock("@karst/browser-runtime/providers", () => ({
  browserClassScannerProviderFor: acquire.scanner,
  browserCssTransformProviderFor: acquire.cssTransform,
  browserBundlerProviderFor: acquire.bundler,
}));
vi.mock("@karst/os/browser-profile", async (original) => ({
  ...(await original<typeof import("@karst/os/browser-profile")>()),
  readValidatedBrowserRuntimeProfile: () => browserProfile.current,
}));
/** Partition compiles, counted through the compiler the store calls. */
const partitionCompiles = vi.hoisted(() => ({ count: 0 }));
vi.mock("@karst/client-compiler/library-partition", async (original) => {
  const actual = await original<typeof import("@karst/client-compiler/library-partition")>();
  return {
    ...actual,
    compileLibraryPartition: (input: Parameters<typeof actual.compileLibraryPartition>[0]) => {
      partitionCompiles.count += 1;
      return actual.compileLibraryPartition(input);
    },
  };
});
vi.mock("../src/publication-frozen.js", () => ({
  // The fixture packages import no Solid name.
  loadFrozenProjectRuntimeInputs: async () => ({
    installedGraphIdentity: GRAPH,
    library: { ...library, exports: [] },
  }),
}));

const GRAPH = `b3:${"a".repeat(32)}` as const;
const emitted = (source: string) => {
  const bytes = new TextEncoder().encode(source);
  const hash = hashCanonicalId("b3:", bytes);
  return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
};
const libraryModule = emitted("export const library = true;");
const library = Object.freeze({ ...libraryModule, url: releaseModuleUrl(libraryModule.hash) });
const profile = parseBrowserRuntimeBootConfig(
  {
    version: "a".repeat(64),
    packs: [],
    pins: {
      npm: {
        "@tailwindcss/oxide-wasm32-wasi": { version: "1", integrity: "sha256-AA==" },
        "lightningcss-wasm": { version: "1", integrity: "sha256-AA==" },
        "esbuild-wasm": { version: "1", integrity: "sha256-AA==" },
        "@sqlite.org/sqlite-wasm": { version: "1", integrity: "sha256-AA==" },
      },
    },
    authority: {
      profile: "browser-runtime",
      substitutes: {
        oxide: "@tailwindcss/oxide-wasm32-wasi",
        lightningcss: "lightningcss-wasm",
        esbuild: "esbuild-wasm",
        sqlite: "@sqlite.org/sqlite-wasm",
      },
      timeouts: { readinessMs: 1_000, probeMs: 1_000 },
      executableExclusions: [],
    },
  },
  "/runtime/boot.json",
  "a".repeat(64),
);

/** The catalog themes as the release installs them, `karst/dist/catalog/themes/<id>.css`. */
const CATALOG_THEMES_SOURCE = new URL("../../catalog/src/themes/", import.meta.url);
const CATALOG_THEME_FILES = Object.fromEntries(
  readdirSync(CATALOG_THEMES_SOURCE).map((name) => [
    `node_modules/karst/dist/catalog/themes/${name}`,
    readFileSync(new URL(name, CATALOG_THEMES_SOURCE), "utf8"),
  ]),
);

/** One installed project package: its manifest's `exports` and its files. */
type ProjectPackage = Readonly<{ exports: unknown; files: Readonly<Record<string, string>> }>;

/**
 * A dependency state naming the style wrappers, with the stylesheets the cold style reads, and the
 * project `packages` as direct dependencies.
 */
function installed(packages: Readonly<Record<string, ProjectPackage>> = {}) {
  const lock = (
    pin: Readonly<{ name: string; version: string }>,
    integrity = `sha512-${pin.name}`,
  ) => ({
    version: pin.version,
    resolved: `https://registry.npmjs.org/${pin.name}/-/fixture.tgz`,
    integrity,
  });
  const direct = Object.fromEntries(Object.keys(packages).map((name) => [name, "1.0.0"]));
  const packageFiles = Object.entries(packages).flatMap(([name, pkg]) => [
    [
      `node_modules/${name}/package.json`,
      JSON.stringify({ name, version: "1.0.0", type: "module", exports: pkg.exports }),
    ],
    ...Object.entries(pkg.files).map(([path, text]) => [`node_modules/${name}/${path}`, text]),
  ]);
  return writeProjectDependencies(root, {
    manifest: { name: "project", version: "0.0.0", dependencies: direct },
    npmLock: {
      name: "project",
      version: "0.0.0",
      lockfileVersion: 3,
      packages: {
        "": { name: "project", version: "0.0.0", dependencies: direct },
        ...Object.fromEntries(
          Object.keys(packages).map((name) => [
            `node_modules/${name}`,
            { version: "1.0.0", integrity: `sha512-${name}` },
          ]),
        ),
        // The catalog style contract binds the scanner wrapper's integrity.
        [`node_modules/${OXIDE_PACKAGE.name}`]: lock(
          OXIDE_PACKAGE,
          STATIC_SESSION_CATALOG_VALUES_V1.styleContract.scanner.integrity,
        ),
        [`node_modules/${LIGHTNINGCSS_PACKAGE.name}`]: lock(LIGHTNINGCSS_PACKAGE),
      },
    },
    files: {
      "node_modules/karst/package.json": '{"name":"karst","version":"0.0.0"}',
      // The real catalog theme, so the contract's prebuilt catalog stylesheet applies.
      "node_modules/karst/dist/catalog/theme.css": readFileSync(
        new URL("../../catalog/src/theme.css", import.meta.url),
        "utf8",
      ),
      ...CATALOG_THEME_FILES,
      "node_modules/tw-animate-css/package.json": '{"name":"tw-animate-css","version":"1.2.8"}',
      "node_modules/tw-animate-css/dist/tw-animate.css": ".fixture { opacity: 1; }\n",
      ...Object.fromEntries(packageFiles),
    },
  });
}

// The Node natives stand in for the image's wasm substitutes.
const lightningcss = createRequire(new URL("../../style-engine/package.json", import.meta.url))(
  "lightningcss",
) as Readonly<{
  Features: CssTransformProvider["features"];
  transform: CssTransformProvider["transform"];
}>;
const cssTransform = { features: lightningcss.Features, transform: vi.fn(lightningcss.transform) };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-session-providers-"));
  browserProfile.current = profile;
  const scanner = await import("../../style-engine/src/oxide-scanner");
  acquire.scanner.mockReset().mockResolvedValue(scanner);
  acquire.cssTransform.mockReset().mockResolvedValue(cssTransform);
  acquire.bundler.mockReset().mockResolvedValue({ build });
  cssTransform.transform.mockClear();
});
afterEach(async () => {
  browserProfile.current = undefined;
  await rm(root, { recursive: true, force: true });
});

async function session(
  libraries?: Parameters<typeof createProjectSessionAuthorities>[6],
  libraryPartitionPath?: string,
  packages?: Parameters<typeof installed>[0],
  libraryPartitionStore?: string,
) {
  const runtime: InstalledKarstRuntimeAuthority = {
    installedGraphIdentity: GRAPH,
    packageRoot: root,
    ...(libraryPartitionPath === undefined ? {} : { libraryPartitionPath }),
    ...(libraryPartitionStore === undefined ? {} : { libraryPartitionStore }),
  };
  const store = createFsEcosystemMaterialStore(join(root, "ecosystem"));
  return {
    authorities: await createProjectSessionAuthorities(
      root,
      runtime,
      { topicNames: [] },
      store,
      undefined,
      await installed(packages),
      libraries,
    ),
    store,
  };
}

const E = new TextEncoder();
const styleId = (prefix: string, value: string) =>
  hashCanonicalId(prefix, E.encode(value)) as never;
const acquisitions = () => ({
  scanner: acquire.scanner.mock.calls.length,
  cssTransform: acquire.cssTransform.mock.calls.length,
  bundler: acquire.bundler.mock.calls.length,
});

/** A cold style runtime and provider over the session's style authority, as the authoring host builds them. */
function sessionStyle(
  style: Awaited<ReturnType<typeof session>>["authorities"]["finalStyle"],
  accepted?: AcceptedColdStyleMaterialV1,
) {
  const runtime = createPinnedColdStyleRuntime({
    native: style.native,
    admitted: style.admitted,
    catalogContract: style.catalogContract,
    loadClassScannerProvider: style.loadClassScannerProvider,
    loadCssTransformProvider: style.loadCssTransformProvider,
  });
  return createColdStyleProvider({
    ...runtime,
    async loadAccepted() {
      if (accepted === undefined) throw new Error("no accepted material");
      return { kind: "loaded", material: accepted };
    },
  });
}

describe("browser session provider demand", () => {
  test("metadata/context construction does not initialize services or change identity after acquisition", async () => {
    const { authorities } = await session();
    const before = projectBaseDerivationContextV1(authorities, "nf");
    expect(acquisitions()).toEqual({ scanner: 0, cssTransform: 0, bundler: 0 });
    expect(authorities.finalStyle.cssTransformProvider).toBeUndefined();
    expect(authorities.finalStyle.classScannerProvider).toBeUndefined();
    expect(await authorities.finalStyle.loadCssTransformProvider?.()).toBe(cssTransform);
    expect(acquire.cssTransform).toHaveBeenCalledExactlyOnceWith(profile);
    expect(projectBaseDerivationContextV1(authorities, "nf")).toEqual(before);
    expect(Object.isFrozen(authorities.finalStyle.native)).toBe(true);
    expect(Object.isFrozen(authorities.finalDerivation)).toBe(true);
  });

  test("recovery acquires only the scanner; the first compile acquires the CSS transform once", async () => {
    const { authorities } = await session();
    const style = authorities.finalStyle;
    const source = 'const App = <div class="p-4 grid">x</div>;';
    const built = await buildColdStyleCorpus({
      catalogContract: style.catalogContract,
      sourceFiles: [
        { path: "src/app.tsx", kind: "module", bytes: E.encode(source) },
        { path: "styles/app.css", kind: "stylesheet", bytes: E.encode('@import "tailwindcss";\n') },
      ],
      selectedCssPaths: ["styles/app.css"],
      modules: (
        await normalizeProjectModules([{ path: "src/app.tsx", source }], {
          catalogRecords: NO_CATALOG_RECORDS_V1,
        })
      ).files,
      assets: [],
      candidateDiscovery: "tailwind-scanner",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: style.native,
      admitted: style.admitted,
    });
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const signal = new AbortController().signal;

    const live = sessionStyle(style);
    const opening = (label: string) =>
      live.prepare(
        {
          kind: "opening",
          normalizedProjectRevisionId: styleId("npr2_b3:", label),
          corpus: built.corpus,
        },
        signal,
      );
    const first = await opening("first");
    if (first.kind !== "prepared") throw new Error(JSON.stringify(first));
    expect(acquisitions()).toEqual({ scanner: 1, cssTransform: 1, bundler: 0 });
    const firstPasses = cssTransform.transform.mock.calls.length;
    expect(firstPasses).toBeGreaterThan(0);
    expect((await opening("second")).kind).toBe("prepared");
    expect(cssTransform.transform.mock.calls.length).toBeGreaterThan(firstPasses);
    expect(acquisitions()).toEqual({ scanner: 1, cssTransform: 1, bundler: 0 });

    const preparedRevisionId = styleId("prep3_b3:", "first");
    const acceptedRevisionId = styleId("apr2_b3:", "first");
    const bound = await live.bindSettlement(first.value.settlement, preparedRevisionId);
    if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
    expect(
      (
        await live.settle(bound.value, {
          kind: "committed",
          preparedRevisionId,
          acceptedRevisionId,
        })
      ).kind,
    ).toBe("settled");
    const accepted: AcceptedColdStyleMaterialV1 = Object.freeze({
      acceptedRevisionId,
      acceptedRecordId: styleId("aprr3_b3:", "first"),
      ...first.value.material,
    });

    // A restart: a new runtime recovers the accepted revision.
    acquire.scanner.mockClear();
    acquire.cssTransform.mockClear();
    cssTransform.transform.mockClear();
    const recovered = await sessionStyle(style, accepted).recover(
      {
        occurrence: {
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
          acceptedStyleStateId: accepted.acceptedStyleState.acceptedStyleStateId,
        },
        corpus: built.corpus,
      },
      signal,
    );
    expect(recovered.kind).toBe("recovered");
    expect(acquisitions()).toEqual({ scanner: 1, cssTransform: 0, bundler: 0 });
    expect(cssTransform.transform).not.toHaveBeenCalled();
  });
});

describe("catalog themes", () => {
  // The done case of the app-and-helm-themes design, Stage 1.
  const THEMED_CSS =
    '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n' +
    '@import "karst/catalog/themes/violet-bloom.css";\n';

  // A project class reading the shadow scale.
  const SOURCE = 'const App = <div class="shadow-sm">x</div>;';

  async function compiled(style: Parameters<typeof sessionStyle>[0]) {
    const built = await buildColdStyleCorpus({
      catalogContract: style.catalogContract,
      sourceFiles: [
        { path: "src/app.tsx", kind: "module", bytes: E.encode(SOURCE) },
        { path: "src/app.css", kind: "stylesheet", bytes: E.encode(THEMED_CSS) },
      ],
      selectedCssPaths: ["src/app.css"],
      modules: (
        await normalizeProjectModules([{ path: "src/app.tsx", source: SOURCE }], {
          catalogRecords: NO_CATALOG_RECORDS_V1,
        })
      ).files,
      assets: [],
      candidateDiscovery: "tailwind-scanner",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: style.native,
      admitted: style.admitted,
    });
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const prepared = await sessionStyle(style).prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: styleId("npr2_b3:", "themed"),
        corpus: built.corpus,
      },
      new AbortController().signal,
    );
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    return new TextDecoder().decode(prepared.value.material.artifact.css.bytes);
  }

  function expectVioletBloom(css: string) {
    // Light and dark tokens, radius, font stack and shadow scale.
    expect(css).toMatch(/:root\{[^}]*--primary:#7033ff[^}]*--radius:1\.4rem/u);
    expect(css).toMatch(/--font-sans:\s*"?Plus Jakarta Sans"?,\s*sans-serif/u);
    expect(css).toContain("--shadow-2xl:0px 2px 3px 0px");
    expect(css).toMatch(/\.dark,\[data-kb-theme=(?:"dark"|dark)\]\{[^}]*--primary:#8c5cff/u);
    // `shadow-sm` reads the scale, and the theme's value is the last one declared: the catalog
    // theme's Tailwind default comes before it.
    expect(css).toMatch(/\.shadow-sm\{--tw-shadow:var\(--shadow-sm\)/u);
    const scale = [...css.matchAll(/--shadow-sm:([^;}]+)/gu)].map((match) => match[1]);
    expect(scale[0]).toMatch(/^0 1px 3px 0 (?:rgb\(0 0 0\/\.1\)|#0000001a)/u);
    expect(scale.at(-1)).toMatch(/^0(?:px)? 2px 3px 0(?:px)? /u);
    // The Google font faces, kept with their remote URLs.
    const faces = css.match(/@font-face\{[^}]*\}/gu) ?? [];
    expect(faces.some((face) => face.includes("Plus Jakarta Sans"))).toBe(true);
    expect(faces.some((face) => face.includes("IBM Plex Mono"))).toBe(true);
    expect(faces.length).toBeGreaterThanOrEqual(3);
    for (const face of faces) expect(face).toMatch(/src:url\("?https:\/\/fonts\.gstatic\.com\//u);
  }

  test("a project stylesheet importing a theme compiles on the browser runtime", async () => {
    const style = (await session()).authorities.finalStyle;
    expectVioletBloom(await compiled(style));
    // The prebuilt catalog stylesheet a catalog import composes reads the same scale.
    const catalog = style.catalogContract.stylesheet.css;
    for (const name of ["shadow", "shadow-xs", "shadow-sm", "shadow-lg"])
      expect(catalog).toContain(`.${name}{--tw-shadow:var(--${name})`);
    // No scale value is baked in (before: `0 1px 3px 0 var(--tw-shadow-color,#0000001a), …`).
    expect(catalog).not.toContain("0 1px 3px 0 var(--tw-shadow-color,#0000001a)");
  });

  test("the same stylesheet compiles on the local runtime", async () => {
    const style = (await session()).authorities.finalStyle;
    browserProfile.current = undefined;
    // The Node natives the local runtime selects, over the same installed package stylesheets.
    expectVioletBloom(
      await compiled({
        ...style,
        native: styleCompileNativeAuthority(),
        loadClassScannerProvider: undefined,
        loadCssTransformProvider: undefined,
      }),
    );
  });
});

describe("a link's closure", () => {
  test("trusts each row's stored hash: bound to its bytes, not hashed again", async () => {
    // A hash of other bytes: re-hashing here would refuse or replace it.
    const { hash } = emitted("export const other = true;");
    const url = releaseModuleUrl(hash);
    const bytes = encodeLibraryPartition({
      identity: `b3:${"b".repeat(32)}`,
      specifiers: ["fixture"],
      library: { url: library.url, hash: library.hash },
      router: undefined,
      routerFiles: [],
      packages: [],
      read: [],
      resolver: LIBRARY_LAZY_RESOLVER,
      modules: new Map([
        [
          url,
          {
            url,
            hash,
            bytes: new TextEncoder().encode("export const fixture = true;"),
            imports: [],
            lazyImports: [],
          },
        ],
      ]),
      roots: [{ specifier: "fixture", file: "fixture@1.0.0:index.js", url }],
      held: [],
      lazy: [],
      assets: {},
      libraryIds: { fixture: `b3:${"c".repeat(32)}` },
      barrels: new Map(),
      exclusions: [],
    });
    const path = join(root, "library-partition.bin");
    await writeFile(path, bytes);
    const { authorities } = await session(undefined, path);
    const link = libraryPartitionLink(decodeLibraryPartition(bytes), ["fixture"]).module;
    const module = (await authorities.libraryModulesOf(link)).find((row) => row.url === url);
    expect(module!.hash).toBe(hash);
    expect(contentIdBoundTo(module!.bytes)).toBe(hash);
  });

  test("a stored link names its wildcard roots: a fresh session re-derives its extension and its hash", async () => {
    const path = join(root, "library-partition.bin");
    await writeFile(
      path,
      encodeLibraryPartition({
        identity: `b3:${"b".repeat(32)}`,
        specifiers: [],
        library: { url: library.url, hash: library.hash },
        router: undefined,
        routerFiles: [],
        packages: [],
        read: [],
        resolver: LIBRARY_LAZY_RESOLVER,
        modules: new Map(),
        roots: [],
        held: [],
        lazy: [],
        assets: {},
        libraryIds: {},
        barrels: new Map(),
        exclusions: [],
      }),
    );
    const packages = {
      wild: {
        exports: { ".": "./index.js", "./parts/*": "./parts/*.js" },
        files: {
          "index.js": 'export const root = "root";\n',
          "parts/a.js": 'import { root } from "wild";\nexport const a = `a:${root}`;\n',
          "parts/b.js": 'export const b = "b";\n',
        },
      },
    };
    const options = (specifiers: readonly string[], extensionImports?: readonly string[]) => ({
      specifiers,
      dev: false,
      libraryUrl: library.url,
      libraryHash: library.hash,
      ...(extensionImports === undefined ? {} : { extensionImports }),
    });
    const extensionOf = (module: { bytes: Uint8Array }) =>
      libraryBindingFromBytes(module.bytes)!.extension;
    const first = await session(undefined, path, packages);
    const builder = first.authorities.clientEcosystemBuilderFor();
    const revisionOptions = options(["wild", "wild/parts/a"]);
    const revision = await builder(revisionOptions);
    expect(libraryLinkWildcardFromBytes(revision.bytes)).toEqual(["wild/parts/a"]);
    const digest = builder.candidateFor!(revisionOptions, revision)!.ecosystemCandidateDigest;

    // A restart: a new session reads the stored link back and has only its bytes.
    const second = await session(undefined, path, packages);
    const stored = (await second.store.readCandidate(digest))!.module;
    expect(stored.hash).toBe(revision.hash);
    expect(await second.authorities.libraryLinkHash(["wild", "wild/parts/a"])).toBe(stored.hash);
    // Its closure binds the extension its wildcard line selects, which builds `wild/parts/a`.
    const closure = await second.authorities.libraryModulesOf(stored);
    expect(closure.some((module) => new TextDecoder().decode(module.bytes).includes("a:"))).toBe(
      true,
    );
    // A projection's selection, a roster importing no wildcard-reached root, binds that extension.
    const part = await second.authorities.clientEcosystemBuilderFor()(
      options(["wild"], libraryLinkWildcardFromBytes(stored.bytes)),
    );
    const alone = await second.authorities.clientEcosystemBuilderFor()(options(["wild"]));
    expect(extensionOf(part)).toBe(extensionOf(stored));
    expect(extensionOf(alone)).not.toBe(extensionOf(stored));
    // A program issue relinks with the image's whole roster (`clientLibrariesAt`): that extension too.
    const relinked = await second.authorities.clientEcosystemBuilderFor()(
      options(["wild"], ["wild", "wild/parts/a"]),
    );
    expect(extensionOf(relinked)).toBe(extensionOf(stored));
    // Programs bind the explicit export subpaths.
    expect(Object.keys(await second.authorities.clientLibraryIds())).toEqual(["wild"]);
  });
});

describe("installed authority identity", () => {
  test("each component alone makes the identity differ", () => {
    const identity = {
      dependencyIdentity: "d",
      libraryPartitionIdentity: "p",
      styleAuthorityId: "s",
      clientLibraryHash: "c",
    };
    expect(sameInstalledAuthorityIdentityV1(identity, { ...identity })).toBe(true);
    for (const key of Object.keys(identity) as (keyof typeof identity)[]) {
      expect(sameInstalledAuthorityIdentityV1(identity, { ...identity, [key]: "other" }), key).toBe(
        false,
      );
    }
  });

  test("regenerated catalog values change the style authority and the derivation context, nothing else", async () => {
    const before = (await session()).authorities;
    // Received as JSON over IPC, closed with its hashes checked.
    const values = closeSessionCatalogValuesV1(
      JSON.parse(JSON.stringify(catalogValuesWithCandidate("swap-test-candidate"))),
    );
    const after = (await session({ catalogValues: values })).authorities;
    const left = installedAuthorityIdentityV1(before);
    const right = installedAuthorityIdentityV1(after);
    expect(right.styleAuthorityId).not.toBe(left.styleAuthorityId);
    expect({ ...right, styleAuthorityId: left.styleAuthorityId }).toEqual(left);
    expect(sameInstalledAuthorityIdentityV1(left, right)).toBe(false);
    expect(projectBaseDerivationContextV1(after, "nf").id).not.toBe(
      projectBaseDerivationContextV1(before, "nf").id,
    );
    expect(after.finalStyle.catalogContract).toBe(values.styleContract);
  });
});

describe("a successor's library partition", () => {
  test("takes the compiled partition while its reads answer the same; under an overlay compiles its own", async () => {
    const first = (await session()).authorities;
    const compiled = first.compiledLibraryPartition!;
    expect(compiled.reads?.size).toBeGreaterThan(0);
    partitionCompiles.count = 0;
    // A dependency change adding a project package the partition does not read.
    const added = {
      exports: { ".": "./index.js" },
      files: { "index.js": "export const a = 1;\n" },
    };
    const next = (await session({ compiledPartition: compiled }, undefined, { added })).authorities;
    expect(next.projectDependencies.identity).not.toBe(first.projectDependencies.identity);
    expect(partitionCompiles.count).toBe(0);
    expect(next.compiledLibraryPartition).toBe(compiled);
    expect(next.finalDerivation.libraryPartitionIdentity).toBe(compiled.partition.identity);
    // An active swap's overlay holds the package's own files, yet its partition is compiled.
    const overlay = join(root, "overlay");
    await cp(join(root, "node_modules/karst/dist"), join(overlay, "dist"), { recursive: true });
    const swapped = (await session({ overlayRoot: overlay, compiledPartition: compiled }))
      .authorities;
    expect(partitionCompiles.count).toBe(1);
    expect(swapped.compiledLibraryPartition).toBeUndefined();
    expect(swapped.libraryOverlayRoot).toBe(overlay);
  });

  test("a start takes the test store's partition while its reads answer the same, equal to a cold start's", async () => {
    const store = join(root, "partition-store");
    useLibraryPartitionTestStore(store);
    // A Router installed (else the compile asks every ancestor of the root for it) and a `karst`
    // entry (else its exclusion names the root): the store keeps only a compile under the root.
    const rootedTree = {
      "@solidjs/router": {
        exports: "./index.js",
        files: { "index.js": "export const Router = 1;" },
      },
      karst: { exports: { ".": "./index.js" }, files: { "index.js": "export {};" } },
    };
    try {
      const cold = (await session(undefined, undefined, rootedTree)).authorities;
      partitionCompiles.count = 0;
      // The first start through the store compiles and stores; the next reuses it.
      const first = (await session(undefined, undefined, rootedTree, TEST_LIBRARY_PARTITION_STORE))
        .authorities;
      expect(partitionCompiles.count).toBe(1);
      const warm = (await session(undefined, undefined, rootedTree, TEST_LIBRARY_PARTITION_STORE))
        .authorities;
      expect(partitionCompiles.count).toBe(1);
      expect(warm.compiledLibraryPartition).not.toBe(first.compiledLibraryPartition);
      expect(warm.finalDerivation.libraryPartitionIdentity).toBe(
        cold.finalDerivation.libraryPartitionIdentity,
      );
      expect(encodeLibraryPartition(warm.compiledLibraryPartition!.partition)).toEqual(
        encodeLibraryPartition(cold.compiledLibraryPartition!.partition),
      );
    } finally {
      useLibraryPartitionTestStore();
    }
  });
});
