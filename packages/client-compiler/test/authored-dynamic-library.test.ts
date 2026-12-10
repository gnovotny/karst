import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  asReleaseImageId,
  releaseModuleUrl,
  ecosystemLibraryIdsFromBytes,
  libraryLinkWildcardFromBytes,
} from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import {
  clientRevisionClaimOwnerV1,
  compileRevisionImage,
  materializeClientRevisionPublicationOwnerV1,
} from "../../authoring/src/client-revision-core";
import {
  clientInputForRevision,
  refuseInternalPartitionImportsOfFileV1,
} from "../src/compile/client-input";
import type { EmitRevisionInput, EmittedModule } from "../src/compile/contracts";
import { emitRevision } from "../src/compile/emit-revision";
import {
  materializeClientLinkCompositionV1,
  type EcosystemBundleBuilder,
} from "../src/compile/emit-revision-core";
import { memoryFileStore } from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";
import { parseLockfile } from "@karst/dependencies/lockfile";
import {
  compileLibraryExtension,
  libraryExtensionCandidates,
  libraryExtensionCandidatesFor,
  type LibraryExtension,
} from "../src/compile/library-extension";
import {
  compileLibraryPartition,
  libraryLinkModules,
  libraryPartitionLink,
  LUCIDE_CORE_SPECIFIER,
  type LibraryPartition,
} from "../src/compile/library-partition";
import { applicationInterpretedClientProducerV1 } from "../../authoring/src/interpreted-successor-application";
import { planApplicationClient } from "../src/compile/application-interpreter";
import { emitSourceOnlyRevision } from "../src/compile/source-only";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";

const encode = (source: string) => new TextEncoder().encode(source);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = encode("export {};\n");
const hash = hashCanonicalId("b3:", bytes);
const library: EmittedModule = { bytes, hash, url: releaseModuleUrl(hash), map: new Uint8Array() };
const graph = `b3:${"a".repeat(32)}` as const;
let partition: LibraryPartition;
let directory: string;
let project: Awaited<ReturnType<typeof normalizeProjectModules>>;
let revision: EmitRevisionInput;

/** A project root with one ES module package per name, its `index.js` the given source. */
function installed(packages: Record<string, string>) {
  return {
    root: "/project",
    files: memoryFileStore(
      Object.fromEntries(
        Object.entries(packages).flatMap(([name, source]) => [
          [
            `/project/node_modules/${name}/package.json`,
            JSON.stringify({ name, version: "1.0.0", type: "module" }),
          ],
          [`/project/node_modules/${name}/index.js`, source],
        ]),
      ),
    ),
  };
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "karst-authored-dynamic-library-"));
  partition = await compileLibraryPartition({
    compiler: "authored-dynamic-test",
    library,
    packages: ["first", "second"],
    source: installed({
      first:
        'export default "first-default"; export const collision = "first"; export let count = 0; export function bump() { count += 1; }',
      second:
        'export default "second-default"; export const collision = "second"; export const secondOnly = true;',
    }),
  });
  project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
    const state = { count: 0 };
    const load = () => import("first");
    export default function App() { state.count += 1; void load(); return <div>{state.count}</div>; }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
  );
  revision = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "authored-dynamic-library",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "dynamic",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(32)}`,
    }),
  });
});
afterAll(async () => {
  if (directory !== undefined) await rm(directory, { recursive: true, force: true });
});

function builderFor(): EcosystemBundleBuilder {
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) =>
      libraryPartitionLink(partition, options.specifiers).module,
    {
      library,
      libraryModulesOf: async (link: EmittedModule) => libraryLinkModules(partition, link),
      candidateFor: (options: Parameters<EcosystemBundleBuilder>[0], module: EmittedModule) => ({
        revision: 1 as const,
        ecosystemCandidateDigest: hashCanonicalId("b3:", module.bytes),
        installedGraphIdentity: graph,
        sortedRequestedSpecifiers: [...options.specifiers]
          .filter((specifier) => specifier !== "solid-js")
          .sort(),
        baseClientLibraryHash: hash,
        ecosystemModuleHash: module.hash as `b3:${string}`,
        ecosystemModuleUrl: module.url,
      }),
    },
  );
}

const rootUrl = (specifier: string) =>
  partition.roots.find((root) => root.specifier === specifier)!.url;
const tableModule = (emitted: Awaited<ReturnType<typeof emitRevision>>, specifier = "first") => {
  const entry = emitted.authoredImportTables
    .flatMap((table) => table.entries)
    .find((entry) => entry.authoredSpecifier === specifier)!;
  if (entry.target.kind !== "module") throw new Error("expected installed module");
  return entry.target.ref;
};

async function writeModules(modules: readonly EmittedModule[]): Promise<void> {
  await Promise.all(
    modules.map((module) =>
      writeFile(
        join(directory, basename(module.url)),
        decode(module.bytes).replaceAll(/"\/m\/(?:r\/)?/gu, '"./'),
      ),
    ),
  );
}
const loadModule = (url: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(directory, basename(url))).href);

describe("authored dynamic imports of stable libraries", () => {
  test("keeps the fixed-core link for an empty authored roster during cold emission and recovery", async () => {
    const emptyProject = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: "export default function App() { return <div>Fixed core</div>; }",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    const emptyRevision = clientInputForRevision({
      routing: undefined,
      project: emptyProject,
      projectId: "fixed-core",
    });
    const emitted = await emitRevision(emptyRevision, builderFor());
    const link = libraryPartitionLink(partition, []);
    expect(emitted.ecosystem?.hash).toBe(link.module.hash);
    const retained = await emitSourceOnlyRevision({
      installedGraphIdentity: graph,
      library,
      revision: emptyRevision,
      ecosystem: { module: link.module, coveredSpecifiers: [] },
    });
    expect(retained.ecosystem?.hash).toBe(link.module.hash);
    expect(retained.cold.hash).toBe(emitted.cold.hash);
  });

  test("loads each exact namespace with its default and colliding exports and preserves its live state", async () => {
    const input = {
      ...revision,
      foreignSpecifiers: ["first", "second"],
      authoredImportTables: revision.authoredImportTables!.map((table) => ({
        ...table,
        entries: [
          ...table.entries,
          { authoredSpecifier: "second", target: { kind: "module" as const, specifier: "second" } },
        ],
      })),
    };
    const emitted = await emitRevision(input, builderFor());
    const firstRef = tableModule(emitted);
    const secondRef = tableModule(emitted, "second");
    expect(firstRef.url).toBe(rootUrl("first"));
    expect(secondRef.url).toBe(rootUrl("second"));
    expect(firstRef.hash).not.toBe(secondRef.hash);
    expect(emitted.dynamicModules.map((module) => module.url).sort()).toEqual(
      [firstRef.url, secondRef.url].sort(),
    );
    const initial = libraryPartitionLink(partition, ["first"]);
    const added = libraryPartitionLink(partition, ["first", "second"]);
    await writeModules([initial.module, ...initial.closure, added.module, ...added.closure]);
    await loadModule(initial.module.url);
    const first = await loadModule(firstRef.url);
    expect(first.default).toBe("first-default");
    expect(first.collision).toBe("first");
    expect(first).not.toHaveProperty("secondOnly");
    first.bump();
    await loadModule(added.module.url);
    const second = await loadModule(secondRef.url);
    expect(second.default).toBe("second-default");
    expect(second.collision).toBe("second");
    expect(await loadModule(firstRef.url)).toBe(first);
    expect(first.count).toBe(1);
  });

  test("keeps import-table, scope and reader identities when only another library joins the roster", async () => {
    const builder = builderFor();
    const before = await emitRevision(revision, builder);
    const after = await emitRevision(
      { ...revision, foreignSpecifiers: [...revision.foreignSpecifiers, "second"] },
      builder,
    );
    expect(after.ecosystem!.hash).not.toBe(before.ecosystem!.hash);
    expect(after.authoredImportTables).toEqual(before.authoredImportTables);
    expect(after.linkOwners.map((owner) => owner.authorityId)).toEqual(
      before.linkOwners.map((owner) => owner.authorityId),
    );
    const materialize = (emitted: typeof before) =>
      materializeClientLinkCompositionV1({
        owners: emitted.linkOwners,
        entry: revision.entry,
        libraryUrl: library.url,
      });
    const [oldLink, newLink] = await Promise.all([materialize(before), materialize(after)]);
    expect([...newLink.deltas].map(([slot, module]) => [slot, module.hash])).toEqual(
      [...oldLink.deltas].map(([slot, module]) => [slot, module.hash]),
    );
    expect(newLink.module.hash).toBe(oldLink.module.hash);
  });

  test("uses the admitted closure on recovery without calling the builder", async () => {
    const link = libraryPartitionLink(partition, revision.foreignSpecifiers);
    const recovery = Object.assign(
      async () => {
        throw new Error("recovery must not build");
      },
      {
        library,
        libraryModulesOf: async () => link.closure,
      },
    );
    const emitted = await emitRevision(revision, recovery, link.module);
    expect(tableModule(emitted).url).toBe(rootUrl("first"));
    const retained = await emitSourceOnlyRevision({
      installedGraphIdentity: graph,
      library,
      revision: {
        ...revision,
        authenticatedModules: new Map(link.closure.map((module) => [module.url, module])),
      },
      ecosystem: { module: link.module, coveredSpecifiers: ["first"] },
    });
    expect(retained.authoredImportTables).toEqual(emitted.authoredImportTables);
  });

  test("refuses a stable link whose exact namespace bytes were not supplied", async () => {
    const link = libraryPartitionLink(partition, revision.foreignSpecifiers);
    const missing = Object.assign(async () => link.module, { library });
    await expect(emitRevision(revision, missing)).rejects.toMatchObject({
      code: "KST_CLIENT_COMPILE_FAILED",
      phase: "closure",
    });
  });

  test.each([false, true])(
    "retains exact root bytes when the daemon materializes an owner (recovery: %s)",
    async (recovery) => {
      const clientEcosystemBuilder = recovery
        ? Object.assign(
            async () => {
              throw new Error("recovery must not build");
            },
            {
              library,
              libraryModulesOf: async (link: EmittedModule) => libraryLinkModules(partition, link),
            },
          )
        : builderFor();
      const manifest = await compileRevisionImage({
        project,
        authoredSiteRoster: revision.authoredSiteRoster,
        projectId: revision.projectId,
        clientEcosystemBuilder,
        ...(recovery
          ? {
              ecosystemOverride: libraryPartitionLink(partition, revision.foreignSpecifiers).module,
            }
          : {}),
        ports: { publish: async () => ({ imageId: asReleaseImageId(`b3:${"b".repeat(32)}`) }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest)!;
      const publication = await materializeClientRevisionPublicationOwnerV1(owner);
      expect(publication.dynamicModules.map((module) => module.url)).toEqual([rootUrl("first")]);
      expect(publication.authoredImportTables).toEqual(manifest.authoredImportTables);
    },
  );
});

describe("authored imports of a held library root", () => {
  // `lib` and `lib2` share `count` of `held`, so the partition holds `held` with only that name.
  const packages = installed({
    lib: 'import { count } from "held"; export const viaLib = () => count();',
    lib2: 'import { count } from "held"; export const viaLib2 = () => count();',
    held: "let calls = 0; export function count() { return ++calls; } export const unused = 1;",
  });
  const lockfile = parseLockfile({
    "package-lock.json": encode(
      JSON.stringify({
        name: "app",
        version: "0.0.0",
        lockfileVersion: 3,
        packages: {
          "": {
            name: "app",
            version: "0.0.0",
            dependencies: { held: "1.0.0", lib: "1.0.0", lib2: "1.0.0" },
          },
          ...Object.fromEntries(
            ["held", "lib", "lib2"].map((name) => [
              `node_modules/${name}`,
              { version: "1.0.0", integrity: `sha512-${name}` },
            ]),
          ),
        },
      }),
    ),
  });

  async function emitWith(source: string) {
    const heldPartition = await compileLibraryPartition({
      compiler: "held-test",
      library,
      source: packages,
      packages: ["lib", "lib2"],
    });
    const extension = await compileLibraryExtension({
      partition: heldPartition,
      source: packages,
      lockfile,
      candidates: await libraryExtensionCandidates(packages, ["held"]),
      // `held` is a held root: nothing compiles.
      libraryExports: [],
    });
    const heldProject = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
    const input = clientInputForRevision({
      routing: undefined,
      project: heldProject,
      projectId: "held-library",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(heldProject, {
        sessionId: "held",
        walEpoch: "e",
        seq: 0,
        projectId: `npr2_b3:${"a".repeat(32)}`,
      }),
    });
    const builder = Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]) =>
        libraryPartitionLink(heldPartition, options.specifiers, extension).module,
      {
        library,
        libraryModulesOf: async (link: EmittedModule) =>
          libraryLinkModules(heldPartition, link, extension),
      },
    );
    return emitRevision(input, builder as EcosystemBundleBuilder);
  }

  test("refuses a dynamic import with KST_HELD_LIBRARY_EXPORT_UNAVAILABLE", async () => {
    const emitted = emitWith(
      'const load = () => import("held");\nexport default function App() { void load(); return <div />; }',
    );
    await expect(emitted).rejects.toMatchObject({
      code: "KST_HELD_LIBRARY_EXPORT_UNAVAILABLE",
      fault: "user",
      repair: { id: "remove-import", params: { specifier: "held", name: "*", exports: ["count"] } },
    });
  });
});

describe("import-table entries of a project package's wildcard-reached subpaths", () => {
  const wild = {
    root: "/project",
    files: memoryFileStore({
      "/project/node_modules/wild/package.json": JSON.stringify({
        name: "wild",
        version: "1.0.0",
        type: "module",
        exports: { ".": "./index.js", "./parts/*": "./parts/*.js", "./parts/b": "./parts/b.js" },
      }),
      "/project/node_modules/wild/index.js": 'export const root = "root";\n',
      "/project/node_modules/wild/parts/a.js":
        'import { root } from "wild";\nexport const a = root;\n',
      "/project/node_modules/wild/parts/b.js": 'export const b = "b";\n',
    }),
  };
  const lockfile = parseLockfile({
    "package-lock.json": encode(
      JSON.stringify({
        name: "app",
        version: "0.0.0",
        lockfileVersion: 3,
        packages: {
          "": { name: "app", version: "0.0.0", dependencies: { wild: "1.0.0" } },
          "node_modules/wild": { version: "1.0.0", integrity: "sha512-wild" },
        },
      }),
    ),
  });

  /** Emit one file, linking each roster as the session builder does; returns each extension selection built. */
  async function emitWith(source: string) {
    const candidates = await libraryExtensionCandidates(wild, ["wild"]);
    const built = new Map<string, Promise<LibraryExtension>>();
    const extensionOf = (imported: readonly string[]) => {
      const selected = libraryExtensionCandidatesFor(candidates, imported);
      const key = JSON.stringify(selected.wildcard);
      if (!built.has(key))
        built.set(
          key,
          compileLibraryExtension({
            partition,
            source: wild,
            lockfile,
            candidates: selected,
            libraryExports: [],
          }),
        );
      return built.get(key)!;
    };
    const builder = Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]) =>
        libraryPartitionLink(
          partition,
          options.specifiers,
          await extensionOf(options.extensionImports ?? options.specifiers),
        ).module,
      {
        library,
        libraryModulesOf: async (link: EmittedModule) =>
          libraryLinkModules(
            partition,
            link,
            await extensionOf(libraryLinkWildcardFromBytes(link.bytes)),
          ),
      },
    ) as EcosystemBundleBuilder;
    const wildProject = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
    const input = clientInputForRevision({
      routing: undefined,
      project: wildProject,
      projectId: "wild-library",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(wildProject, {
        sessionId: "wild",
        walEpoch: "e",
        seq: 0,
        projectId: `npr2_b3:${"a".repeat(32)}`,
      }),
    });
    const emitted = await emitRevision(input, builder).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    return { emitted, selections: [...built.keys()].sort() };
  }
  const app = (typeImport: string) =>
    `import { root } from "wild";\nimport type { T } from "${typeImport}";\n` +
    "const load = (name: string) => import(name);\n" +
    'export default function App() { void load("x"); return <div>{root}</div>; }\n';

  test("a type-only import's table entry binds the revision's extension, not one selected by its own specifier", async () => {
    // An explicit subpath links through the revision's extension: one build.
    const explicit = await emitWith(app("wild/parts/b"));
    expect("value" in explicit.emitted).toBe(true);
    expect(explicit.selections).toEqual(["[]"]);
    // A wildcard-reached subpath the revision does not import is not in its extension: refused,
    // with no second extension build.
    const reached = await emitWith(app("wild/parts/a"));
    expect(reached.selections).toEqual(["[]"]);
    expect("error" in reached.emitted && String(reached.emitted.error)).toMatch(
      /"wild\/parts\/a" is not an installed browser library/u,
    );
  });
});

describe("barrel imports of a partition package", () => {
  // The release's Lucide, installed beside the catalog: 2,161 roots.
  let lucide: Promise<LibraryPartition> | undefined;
  const lucidePartition = () =>
    (lucide ??= compileLibraryPartition({
      compiler: "barrel-test",
      library,
      packages: ["@lucide/solid"],
      source: { files: diskFileStore(), root: join(import.meta.dirname, "../../catalog") },
    }));
  const BELL = "@lucide/solid/icons/bell";
  const TRIANGLE = "@lucide/solid/icons/triangle-exclamation-point";

  /** The compiled (`esm`) or interpreted client of `source`, linked against the Lucide partition. */
  async function emitLucide(
    source: string,
    executor: "esm" | "interpreter",
    others: Readonly<Record<string, string>> = {},
  ) {
    const partition = await lucidePartition();
    const lucideProject = await normalizeProjectModules(
      [
        { path: "app/main.tsx", source },
        ...Object.entries(others).map(([path, text]) => ({ path, source: text })),
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    const input = clientInputForRevision({
      routing: undefined,
      project: lucideProject,
      projectId: "barrel-imports",
      barrels: partition.barrels,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(lucideProject, {
        sessionId: "barrel",
        walEpoch: "e",
        seq: 0,
        projectId: `npr2_b3:${"a".repeat(32)}`,
      }),
    });
    const defaults = {
      defaultExecutor: { client: executor, server: "esm" },
      interpreterProfile: "relaxed",
    } as const;
    const plan =
      executor === "esm"
        ? undefined
        : planApplicationClient({
            project: lucideProject,
            defaults,
            ssr: false,
            entry: input.entryCarrier ?? input.entry,
          });
    const builder = Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]) =>
        libraryPartitionLink(partition, options.specifiers).module,
      {
        library,
        libraryModulesOf: async (link: EmittedModule) => libraryLinkModules(partition, link),
      },
    );
    const emitted = await emitRevision(
      plan === undefined
        ? input
        : {
            ...input,
            interpretedClient: {
              slots: plan.slots,
              prepare: (ids) => plan.prepare(ids, interpretedClientTransportOfLaneInputV1(input)),
            },
          },
      builder,
    );
    const link = emitted.ecosystem!;
    return {
      partition,
      input,
      emitted,
      ids: ecosystemLibraryIdsFromBytes(link.bytes),
      closure: libraryLinkModules(partition, link).map((module) => module.url),
    };
  }

  test(
    "binds Bell, BellIcon and AlertTriangle to their icon roots, compiled and interpreted",
    { timeout: 120_000 },
    async () => {
      const source = (names: string) =>
        `import { ${names} } from "@lucide/solid";\n` +
        "export default function App() { return <div><Bell /><BellIcon /><AlertTriangle /></div>; }\n";
      const partition = await lucidePartition();
      const rootUrlOf = (specifier: string) =>
        partition.roots.find((root) => root.specifier === specifier)!.url;
      // Exactly the two icon roots and the modules they share: never the entry's 2,296 icons.
      const expected = libraryPartitionLink(partition, [BELL, TRIANGLE]);
      for (const executor of ["esm", "interpreter"] as const) {
        const { input, emitted, ids, closure } = await emitLucide(
          source("Bell, BellIcon, AlertTriangle"),
          executor,
        );
        expect(
          input.foreignSpecifiers.filter((specifier) => specifier.startsWith("@lucide")),
        ).toEqual([BELL, TRIANGLE]);
        expect(emitted.ecosystem!.hash).toBe(expected.module.hash);
        expect(closure).toEqual(expected.closure.map((module) => module.url));
        expect(closure).not.toContain(rootUrlOf("@lucide/solid"));
        expect(Object.keys(ids)).toEqual([BELL, TRIANGLE]);
        const code = decode(emitted.cold.bytes);
        if (executor === "esm") {
          expect(code).toContain(JSON.stringify(rootUrlOf(BELL)));
          expect(code).toContain(JSON.stringify(rootUrlOf(TRIANGLE)));
          expect(emitted.interpreted).toBeUndefined();
        } else {
          // The authored names bind the icon roots' identities; the link namespace answers them.
          expect(
            emitted
              .interpreted!.record.hostBindings.filter((row) => row.specifier === "@lucide/solid")
              .map((row) => [row.exportName, row.installedLibraryId])
              .sort(),
          ).toEqual([
            ["AlertTriangle", ids[TRIANGLE]],
            ["Bell", ids[BELL]],
            ["BellIcon", ids[BELL]],
          ]);
          const linkText = decode(emitted.ecosystem!.bytes);
          for (const alias of ["Bell", "BellIcon", "AlertTriangle"])
            expect(linkText).toContain(`["${alias}","default"]`);
        }
      }
    },
  );

  test(
    "maps core names to the core root, never the barrel, and leaves other bindings unchanged when an icon joins",
    { timeout: 120_000 },
    async () => {
      const iconSource =
        'import { Bell, LucideProvider } from "@lucide/solid";\n' +
        "export default function App() { return <LucideProvider><Bell /></LucideProvider>; }\n";
      const mixed = await emitLucide(iconSource, "esm");
      expect(Object.keys(mixed.ids)).toEqual([LUCIDE_CORE_SPECIFIER, BELL]);
      const rootUrlOf = (specifier: string) =>
        mixed.partition.roots.find((root) => root.specifier === specifier)!.url;
      expect(mixed.closure).toContain(rootUrlOf(LUCIDE_CORE_SPECIFIER));
      expect(mixed.closure).toContain(rootUrlOf(BELL));
      expect(mixed.closure).not.toContain(rootUrlOf("@lucide/solid"));
      const code = decode(mixed.emitted.cold.bytes);
      expect(code).toContain(JSON.stringify(rootUrlOf(LUCIDE_CORE_SPECIFIER)));
      const interpreted = await emitLucide(iconSource, "interpreter");
      expect(interpreted.closure).not.toContain(rootUrlOf("@lucide/solid"));
      expect(
        interpreted.emitted
          .interpreted!.record.hostBindings.filter((row) => row.specifier === "@lucide/solid")
          .map((row) => [row.exportName, row.installedLibraryId])
          .sort(),
      ).toEqual([
        ["Bell", interpreted.ids[BELL]],
        ["LucideProvider", interpreted.ids[LUCIDE_CORE_SPECIFIER]],
      ]);
      // A binding identity covers only its own root, so an icon import added to `app/main.tsx`
      // leaves `app/other.tsx`, which imports `Bell`, compiled exactly as before.
      const other = {
        "app/other.tsx":
          'import { Bell } from "@lucide/solid";\nexport function Other() { return <Bell />; }\n',
      };
      const app = (names: string, uses: string) =>
        `import { ${names} } from "@lucide/solid";\nimport { Other } from "./other";\n` +
        `export default function App() { return <div>${uses}<Other /></div>; }\n`;
      const one = await emitLucide(app("Bell", "<Bell />"), "esm", other);
      const two = await emitLucide(
        app("Bell, AlertTriangle", "<Bell /><AlertTriangle />"),
        "esm",
        other,
      );
      const ownerOf = (emitted: typeof one, path: string) =>
        emitted.emitted.linkOwners.find((owner) => owner.path === path)!.authorityId;
      expect(ownerOf(two, "app/main.tsx")).not.toBe(ownerOf(one, "app/main.tsx"));
      expect(ownerOf(two, "app/other.tsx")).toBe(ownerOf(one, "app/other.tsx"));
      expect(Object.keys(one.ids)).toEqual([BELL]);
      expect(two.ids[BELL]).toBe(one.ids[BELL]);
      expect(Object.keys(two.ids)).toEqual([BELL, TRIANGLE]);
    },
  );

  describe("an authored import of the internal core root", () => {
    const REFUSED = `"${LUCIDE_CORE_SPECIFIER}" is not an installed browser library`;
    const NAMED =
      `import { Icon } from "${LUCIDE_CORE_SPECIFIER}";\n` +
      "export default function App() { return <Icon />; }\n";

    const DYNAMIC =
      `const load = () => import("${LUCIDE_CORE_SPECIFIER}");\n` +
      "export default function App() { void load(); return <div />; }\n";

    test.each([
      ["a named import", NAMED],
      [
        "a namespace import",
        `import * as core from "${LUCIDE_CORE_SPECIFIER}";\n` +
          "export default function App() { return <core.Icon />; }\n",
      ],
      ["a dynamic import", DYNAMIC],
    ])("%s refuses, compiled and interpreted", { timeout: 120_000 }, async (_label, source) => {
      for (const executor of ["esm", "interpreter"] as const)
        await expect(emitLucide(source, executor)).rejects.toThrow(REFUSED);
    });

    // The edit's transport refuses the authored import for every module (KST_UNLOADABLE_IMPORT_SPECIFIER), as a cold
    // revision does in `clientInputForRevision`; the successor's producer binds only rows that
    // passed it, so the barrel's own mapping to the core binds.
    test("an interpreted successor's transport refuses it even where the link serves the core", async () => {
      const partition = await lucidePartition();
      // A sibling's `{ LucideProvider } from "@lucide/solid"` puts the core in the link, so the
      // specifier has an id: only the authored row tells this binding from the barrel's.
      const ids = Object.assign((specifier: string) => partition.libraryIds[specifier], {
        barrelOf: (specifier: string, name: string) => partition.barrels.get(specifier)?.get(name),
      });
      expect(ids(LUCIDE_CORE_SPECIFIER)).toBeDefined();
      const dynamicAuthored = await normalizeProjectModules(
        [{ path: "app/main.tsx", source: DYNAMIC }],
        { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
      );
      const defaults = {
        defaultExecutor: { client: "interpreter", server: "esm" },
        interpreterProfile: "relaxed",
      } as const;
      // An interpreted unit has no dynamic import of any specifier, so a successor never reads one.
      expect(() =>
        planApplicationClient({
          project: dynamicAuthored,
          defaults,
          ssr: false,
          entry: "app/main.tsx#App",
        })!.prepare(ids),
      ).toThrow(/KST_EXECUTION_PROFILE_UNSUPPORTED/u);
      const namedAuthored = await normalizeProjectModules(
        [{ path: "app/main.tsx", source: NAMED }],
        { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
      );
      for (const project of [namedAuthored, dynamicAuthored])
        expect(() => refuseInternalPartitionImportsOfFileV1(project.files[0]!)).toThrow(
          expect.objectContaining({
            code: "KST_UNLOADABLE_IMPORT_SPECIFIER",
            message: expect.stringContaining(REFUSED),
          }),
        );
      const row = {
        localSlot: "environment:app/main.tsx#Icon",
        importingModulePath: "app/main.tsx",
        localName: "Icon",
        specifier: LUCIDE_CORE_SPECIFIER,
        importedName: "Icon",
        bindingClass: "library",
      } as const;
      const producer = applicationInterpretedClientProducerV1({
        defaults,
        installedLibraryIdOf: ids,
        tablesKey: "installed-libraries",
        serverOnly: [],
      });
      expect(
        producer.hostBindings!(
          [{ ...row, specifier: "@lucide/solid", importedName: "LucideProvider" }],
          () => "relaxed",
        ),
      ).toMatchObject([
        {
          specifier: "@lucide/solid",
          exportName: "LucideProvider",
          installedLibraryId: ids(LUCIDE_CORE_SPECIFIER),
        },
      ]);
    });
  });
});
