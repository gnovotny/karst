import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { beforeAll, describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  asReleaseImageId,
  releaseModuleUrl,
  createDocumentLibraryTrackerV1,
  libraryLinkRootUrls,
} from "@karst/atlas";
import { decodeNfSuccessorV1 } from "@karst/nf-core";
import {
  compileLibraryExtension,
  libraryExtensionCandidates,
  type LibraryExtension,
} from "@karst/client-compiler/library-extension";
import { memoryFileStore } from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";
import { parseLockfile } from "@karst/dependencies/lockfile";
import {
  compileLibraryPartition,
  libraryLinkModules,
  libraryPartitionLink,
  LUCIDE_CORE_SPECIFIER,
  type LibraryPartition,
} from "@karst/client-compiler/library-partition";
import {
  prepareProgramClientSuccessor,
  type ProgramClientImagePort,
} from "../../client-runtime/src/program-client-binding.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  programClientLibrariesForV1,
  programClientLibraryBytesV1,
} from "../src/program-client-library-material.js";
import { programMaterialCodecV1, type ProgramMaterialV1 } from "../src/program-assembly.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { createProgramReconciler } from "../src/program-reconciler.js";
import { issueProgramClientSuccessor } from "../src/program-client-successor-issuer.js";
import {
  MemoryProgramBacking,
  MemoryProgramStore,
  type ProjectInstanceId,
} from "../src/program-store.js";
import type { ProjectSessionAuthorities } from "../src/session-authorities.js";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import {
  WILD_ADDON,
  WILD_OTHER_ADDON,
  wildLibrary,
  type WildAuthorities,
  type WildLibrary,
} from "./helpers/wild-library.js";

const encoder = new TextEncoder();
const libraryHash = hashCanonicalId("b3:", encoder.encode("export {};\n"));
const library = {
  hash: libraryHash,
  url: releaseModuleUrl(libraryHash),
  bytes: encoder.encode("export {};\n"),
  map: new Uint8Array(),
};
const image = asReleaseImageId(`b3:${"1".repeat(32)}`);
/** A project root with one ES module package per name (`index.js`), and its npm lockfile. */
function installed(packages: Record<string, { source: string; exports?: unknown }>) {
  const names = Object.keys(packages);
  const files = memoryFileStore(
    Object.fromEntries(
      Object.entries(packages).flatMap(([name, { source, exports }]) => [
        [
          `/project/node_modules/${name}/package.json`,
          JSON.stringify({
            name,
            version: "1.0.0",
            type: "module",
            ...(exports === undefined ? {} : { exports }),
          }),
        ],
        [`/project/node_modules/${name}/index.js`, source],
      ]),
    ),
  );
  const lockfile = parseLockfile({
    "package-lock.json": encoder.encode(
      JSON.stringify({
        name: "app",
        version: "0.0.0",
        lockfileVersion: 3,
        packages: {
          "": {
            name: "app",
            version: "0.0.0",
            dependencies: Object.fromEntries(names.map((name) => [name, "1.0.0"])),
          },
          ...Object.fromEntries(
            names.map((name) => [
              `node_modules/${name}`,
              { version: "1.0.0", integrity: `sha512-${name}` },
            ]),
          ),
        },
      }),
    ),
  });
  return { source: { files, root: "/project" }, lockfile };
}
const catalog = { source: "export function Button() {}", exports: { "./catalog": "./index.js" } };
const selector = (digit: string) => ({
  acceptedRevisionId: `apr2_b3:${digit.repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${digit.repeat(32)}` as const,
});
const A = selector("a"),
  B = selector("b");
const MAIN = "karst-programs/demo/Main.tsx";
const source =
  'import { marker } from "test-library"; export default function Panel() { return <p>{marker}</p>; }';
let partitionA: LibraryPartition, partitionB: LibraryPartition;
beforeAll(async () => {
  const { source } = installed({
    "test-library": { source: 'export const marker = "library";' },
    karst: catalog,
  });
  const packages = ["test-library", "karst"];
  partitionA = await compileLibraryPartition({ source, packages, library, compiler: "A" });
  // Same binding input, another compiler/partition. This must still requalify the program closure.
  partitionB = await compileLibraryPartition({ source, packages, library, compiler: "B" });
});

function authorities(
  partition: LibraryPartition,
  extension?: LibraryExtension,
): Pick<
  ProjectSessionAuthorities,
  "clientEcosystemBuilder" | "clientEcosystemBuilderFor" | "libraryModulesOf" | "catalogValues"
> {
  const builder = Object.assign(
    async (options: { specifiers: readonly string[] }) =>
      libraryPartitionLink(partition, options.specifiers, extension).module,
    { library },
  );
  return {
    clientEcosystemBuilder: builder,
    clientEcosystemBuilderFor: () => builder,
    libraryModulesOf: async (link) => libraryLinkModules(partition, link, extension),
    catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
  };
}

/** The client image an occurrence delivered under `page`: one per selector. */
const imageAt = (at: typeof A) => asReleaseImageId(`b3:${at.acceptedRevisionId.slice(-32)}`);

/**
 * `page`: each occurrence's client import roster (by accepted revision id; each delivers its own
 * image, `imageAt`), and the authorities whose builder selects the extension's wildcard-reached
 * roots from `extensionImports`.
 */
function lane(
  partition: LibraryPartition,
  at = A,
  backing = new MemoryProgramBacking(),
  extension?: LibraryExtension,
  page?: Readonly<{
    rosters: Readonly<Record<string, readonly string[]>>;
    authorities: WildAuthorities;
  }>,
) {
  const ids = { ...partition.libraryIds, ...extension?.libraryIds };
  const loadedAt = (selector: typeof A) => ({
    kind: "loaded" as const,
    value: {
      ...selector,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...(page === undefined
        ? {}
        : {
            ecosystem: {
              sortedRequestedSpecifiers: page.rosters[selector.acceptedRevisionId] ?? [],
            },
          }),
    },
    material: {
      source: {
        revision: 1,
        files: [
          {
            path: "src/app.tsx",
            kind: "module",
            bytes: encoder.encode("export function App() { return <main>app</main>; }"),
          },
        ],
      },
      deliveryIntent: { clientArtifactId: page === undefined ? image : imageAt(selector) },
    },
    work: {},
  });
  const loaded = loadedAt(at);
  const history = {
    accepted: () => loaded.value,
    loadAcceptedRevision: async (selector: typeof A) =>
      page === undefined ? loaded : loadedAt(selector),
  } as unknown as ProgramServicePorts["history"];
  const store = new MemoryProgramStore({
    projectId: "local-app:libraries" as ProjectInstanceId,
    material: programMaterialCodecV1(),
    backing,
  });
  const service = createProgramService({
    store,
    ids: permissiveProgramIdsForTest,
    history,
    dependencies: async () => ({ dependsOn: (specifier) => Object.hasOwn(ids, specifier) }),
    hostAuthority: async () => ({
      clientLibraryId: library.hash,
      clientEcosystem: new Map(Object.entries(ids)),
      serverModules: {},
    }),
    clientLibraries: (specifiers, _loaded, relink) =>
      programClientLibrariesForV1(
        page?.authorities ?? authorities(partition, extension),
        specifiers,
        relink,
      ),
  });
  return { history, store, service, backing };
}

async function save(opened: ReturnType<typeof lane>) {
  const saved = await opened.service.create({ programId: "demo", files: [{ path: MAIN, source }] });
  if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
  return saved.revision;
}

describe("Program installed library closure", () => {
  it("admits an independent import, retains exact bytes through restart, and loads its genuine namespace before binding", async () => {
    const first = lane(partitionA);
    const revision = await save(first);
    expect(revision.material.clientLibraries?.refs.roots.map((root) => root.specifier)).toEqual([
      "test-library",
    ]);
    const restarted = lane(partitionA, A, first.backing);
    const retained = (await restarted.service.open("demo"))!.head;
    expect(retained.material).toEqual(revision.material);
    const closure = retained.material.clientLibraries!;
    for (const ref of closure.refs.modules)
      expect(hashCanonicalId("b3:", programClientLibraryBytesV1(closure, ref.url)!)).toBe(ref.hash);
    expect(programClientLibraryBytesV1(closure, "/m/foreign.js")).toBeUndefined();
    const issued = await issueProgramClientSuccessor(
      { revision: retained, occurrence: await restarted.history.loadAcceptedRevision(A) },
      { bases: restarted.service },
    );
    if (!issued.ok) throw new Error(JSON.stringify(issued));
    const message = issued.successor({ basis: null });
    expect(decodeNfSuccessorV1(message, { verify: "stored" }).binding).toMatchObject({
      clientLibraries: closure.refs,
    });
    const namespace = Object.freeze({ marker: {} });
    const installation = {};
    const observed: string[] = [];
    const port: ProgramClientImagePort = {
      current: () => ({
        releaseImageId: image,
        installation,
        revealGeneration: 0,
        library: {},
        libraryId: library.hash,
      }),
      resolveExport: () => ({ status: "module-missing" }),
      onSuperseded: () => () => {},
      hostDiagnostic: () => undefined,
      prepareLibraries: async (refs) => {
        observed.push(refs.link.hash);
        return new Map([
          [
            "test-library",
            {
              namespace,
              installedLibraryId: partitionA.libraryIds["test-library"]!,
            },
          ],
        ]);
      },
    };
    const bound = await prepareProgramClientSuccessor(message, { image: port });
    if (!bound.ok) throw new Error(JSON.stringify(bound));
    expect(observed).toEqual([closure.refs.link.hash]);
    expect(bound.binding.resolveEnvironment(`environment:${MAIN}#marker`)).toBe(namespace.marker);
    bound.binding.release();
    const conflict = await prepareProgramClientSuccessor(message, {
      image: {
        ...port,
        prepareLibraries: async () => {
          throw new Error("partition differs");
        },
      },
    });
    expect(conflict).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_BINDING_MISSING", reason: "library-unavailable" }],
    });
    const corrupt = JSON.parse(JSON.stringify(retained.material)) as ProgramMaterialV1;
    (corrupt.clientLibraries!.sources as string[])[0] += "\n";
    expect(() => programMaterialCodecV1().own(corrupt)).toThrow("bytes differ");
    await Promise.all([first.service.close(), restarted.service.close()]);
  });

  it("delivers catalog component classes when only program source imports the catalog", async () => {
    const opened = lane(partitionA);
    const saved = await opened.service.create({
      programId: "demo",
      files: [
        {
          path: MAIN,
          source:
            'import { Button } from "karst/catalog"; export default function Panel() { return <Button>go</Button>; }',
        },
      ],
    });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    expect(saved.revision.material.styleCandidates).toEqual(
      expect.arrayContaining(["bg-primary", "inline-flex"]),
    );
    expect(
      saved.revision.material.clientLibraries?.refs.roots.map((root) => root.specifier),
    ).toEqual(["karst/catalog"]);
    await opened.service.close();
  });

  it("requalifies after A to B restart only at the first activation, writing a successor for partition B", async () => {
    const first = lane(partitionA);
    const saved = await save(first);
    await first.service.close();
    const second = lane(partitionB, B, first.backing);
    const reconciler = createProgramReconciler({
      service: second.service,
      history: second.history,
    });
    // Restart reconciles nothing: the saved A closure stays head with no record at B.
    expect(await reconciler.recover()).toEqual([]);
    await reconciler.idle();
    expect(await second.service.history("demo")).toHaveLength(1);
    expect(
      await second.service.compatibilityFor({
        programId: "demo",
        revisionId: saved.revisionId,
        selector: B,
      }),
    ).toBeNull();
    // The saved A closure cannot be issued against B as it is.
    const stale = await issueProgramClientSuccessor(
      { revision: saved, occurrence: await second.history.loadAcceptedRevision(B) },
      { bases: second.service },
    );
    expect(stale).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_ROSTER_STALE" }],
    });

    // The first activation waits for the successor and activates it.
    const basis = await reconciler.activationBasis({
      programId: "demo",
      selector: B,
      waitMs: 5_000,
    });
    if (!basis.ok) throw new Error(JSON.stringify(basis.diagnostics));
    const successor = basis.revision;
    expect(successor).toMatchObject({ baseRevisionId: saved.revisionId, admittedAgainst: B });
    expect(successor.material.modules).toEqual(saved.material.modules);
    expect(successor.material.clientLibraries!.refs.binding.partition).toBe(partitionB.identity);
    expect((await second.service.history("demo"))!.map((row) => row.revisionId)).toEqual([
      successor.revisionId,
      saved.revisionId,
    ]);
    expect(await second.service.suspensionFor("demo")).toBeNull();
    const issued = await issueProgramClientSuccessor(
      { revision: successor, occurrence: await second.history.loadAcceptedRevision(B) },
      { bases: second.service },
    );
    expect(issued.ok, JSON.stringify(issued)).toBe(true);
    await second.service.close();
  });

  it("suspends at the first activation with the re-admission failure when the new installation drops an imported package", async () => {
    const first = lane(partitionA);
    const saved = await save(first);
    await first.service.close();
    const without = lane(
      await compileLibraryPartition({
        source: installed({ karst: catalog }).source,
        packages: ["karst"],
        library,
        compiler: "C",
      }),
      B,
      first.backing,
    );
    const reconciler = createProgramReconciler({
      service: without.service,
      history: without.history,
    });
    expect(await reconciler.recover()).toEqual([]);
    const refused = await reconciler.activationBasis({
      programId: "demo",
      selector: B,
      waitMs: 5_000,
    });
    expect(refused.ok).toBe(false);
    // KST_PROGRAM_SUSPENDED, then the actual re-admission refusal: the package is no longer provided.
    expect(
      refused.ok ? [] : refused.diagnostics.map((row) => [row.code, row.repair.params?.reason]),
    ).toEqual([
      ["KST_PROGRAM_SUSPENDED", "program-suspended"],
      ["KST_PROGRAM_PACKAGE_NOT_PROVIDED", "missing-dependency"],
    ]);
    const suspension = await without.service.suspensionFor("demo");
    expect(suspension).toMatchObject({ revisionId: saved.revisionId, selector: B });
    expect(refused.ok ? [] : refused.diagnostics.slice(1)).toEqual(suspension!.diagnostics);
    expect((await without.service.open("demo"))!.head.material.modules[0]!.source).toBe(source);
    await without.service.close();
  });
});

describe("Program imports of a package whose wildcard-reached specifier the page imports", () => {
  const PROGRAM =
    'import { marker } from "wild"; export default function Panel() { return <p>{String(marker.instance)}</p>; }';
  let wild: WildLibrary;
  beforeAll(async () => {
    wild = await wildLibrary();
  });

  /** A lane whose occurrences A and B import `rosters`, with the program saved at A. */
  async function savedOn(
    rosters: Readonly<Record<string, readonly string[]>>,
    page: WildAuthorities = wild.authorities(),
  ) {
    const opened = lane(wild.partition, A, undefined, await wild.extensionFor([]), {
      rosters,
      authorities: page,
    });
    const saved = await opened.service.create({
      programId: "demo",
      files: [{ path: MAIN, source: PROGRAM }],
    });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    const issue = async (at: typeof A) =>
      issueProgramClientSuccessor(
        { revision: saved.revision, occurrence: await opened.history.loadAcceptedRevision(at) },
        { bases: opened.service },
      );
    return { ...opened, saved: saved.revision, issue };
  }

  it("loads the program against the page's extension, so the page keeps one instance of the package", async () => {
    const roster = ["wild", WILD_ADDON];
    const explicit = await wild.extensionFor([]);
    const { link: pageLink, extension: imported } = await wild.pageLink(roster);
    const pageRoots = libraryLinkRootUrls(pageLink.bytes)!;
    // The mechanism: building the addon re-chunks the explicit root, so its URL differs.
    expect(pageRoots.get("wild")).not.toBe(
      explicit.roots.find((root) => root.specifier === "wild")!.url,
    );
    expect(imported.libraryIds.wild).toBe(explicit.libraryIds.wild);
    const lane = await savedOn({ [A.acceptedRevisionId]: roster });
    // Admission binds the explicit roots only: the retained closure does not depend on app imports.
    expect(lane.saved.material.clientLibraries!.refs.binding.extension).toBe(explicit.identity);
    const issued = await lane.issue(A);
    if (!issued.ok) throw new Error(JSON.stringify(issued));
    const libraries = issued.record.clientLibraries!;
    expect(libraries.refs.binding).toEqual({
      partition: wild.partition.identity,
      extension: imported.identity,
    });
    expect(libraries.refs.roots).toEqual([
      expect.objectContaining({
        specifier: "wild",
        url: pageRoots.get("wild"),
        installedLibraryId: imported.libraryIds.wild,
      }),
    ]);
    const pageModules = new Set(
      libraryLinkModules(wild.partition, pageLink, imported).map((module) => module.url),
    );
    for (const ref of libraries.refs.modules) {
      if (ref.url !== libraries.refs.link.url) expect(pageModules).toContain(ref.url);
      expect(hashCanonicalId("b3:", programClientLibraryBytesV1(libraries, ref.url)!)).toBe(
        ref.hash,
      );
    }
    // The page evaluated its revision's binding; the program's claim names the same one.
    const tracker = createDocumentLibraryTrackerV1();
    tracker.claim({
      base: library.hash,
      partition: wild.partition.identity,
      extension: imported.identity,
    });
    const namespace = Object.freeze({ marker: { instance: "wild" } });
    const bound = await prepareProgramClientSuccessor(issued.successor({ basis: null }), {
      image: {
        current: () => ({
          releaseImageId: imageAt(A),
          installation: tracker,
          revealGeneration: 0,
          library: {},
          libraryId: library.hash,
        }),
        resolveExport: () => ({ status: "module-missing" }),
        onSuperseded: () => () => {},
        hostDiagnostic: () => undefined,
        prepareLibraries: async (refs) => {
          tracker.claim({ base: library.hash, ...refs.binding });
          return new Map([
            ["wild", { namespace, installedLibraryId: refs.roots[0]!.installedLibraryId }],
          ]);
        },
      },
    });
    if (!bound.ok) throw new Error(JSON.stringify(bound));
    expect(bound.binding.resolveEnvironment(`environment:${MAIN}#marker`)).toBe(namespace.marker);
    bound.binding.release();
    await lane.service.close();
  });

  it("issues one saved revision to two images, each closure binding its own image's extension", async () => {
    const lane = await savedOn({
      [A.acceptedRevisionId]: ["wild", WILD_ADDON],
      [B.acceptedRevisionId]: ["wild", WILD_OTHER_ADDON],
    });
    const saved = JSON.parse(JSON.stringify(lane.saved.material)) as unknown;
    const atA = await lane.issue(A);
    const atB = await lane.issue(B);
    if (!atA.ok || !atB.ok) throw new Error(JSON.stringify([atA, atB]));
    for (const [issued, roster] of [
      [atA, ["wild", WILD_ADDON]],
      [atB, ["wild", WILD_OTHER_ADDON]],
    ] as const) {
      const { link, extension } = await wild.pageLink(roster);
      const libraries = issued.record.clientLibraries!;
      expect(libraries.refs.binding.extension).toBe(extension.identity);
      const root = libraryLinkRootUrls(link.bytes)!.get("wild")!;
      expect(libraries.refs.roots[0]!.url).toBe(root);
      expect(programClientLibraryBytesV1(libraries, root)).toBeDefined();
    }
    expect(atA.record.clientLibraries!.refs.binding).not.toEqual(
      atB.record.clientLibraries!.refs.binding,
    );
    expect(JSON.parse(JSON.stringify(lane.saved.material))).toEqual(saved);
    await lane.service.close();
  });

  it("shares one closure per link across issues, equal to a cold derivation", async () => {
    // The image binds the explicit-root extension: the admitted closure itself.
    const same = await savedOn({ [A.acceptedRevisionId]: ["wild"] });
    const kept = await same.issue(A);
    if (!kept.ok) throw new Error(JSON.stringify(kept));
    expect(kept.record.clientLibraries).toBe(same.saved.material.clientLibraries);
    // Fresh authorities derive cold.
    expect(kept.record.clientLibraries).toEqual(
      await programClientLibrariesForV1(wild.authorities(), ["wild"]),
    );
    await same.service.close();

    const roster = ["wild", WILD_ADDON];
    const relinked = await savedOn({ [A.acceptedRevisionId]: roster });
    const first = await relinked.issue(A);
    const second = await relinked.issue(A);
    if (!first.ok || !second.ok) throw new Error(JSON.stringify([first, second]));
    // Warm: the second issue shares the first one's closure and decoded sources.
    expect(second.record.clientLibraries).toBe(first.record.clientLibraries);
    // Cold: fresh authorities relink the admitted closure to the same closure.
    expect(first.record.clientLibraries).toEqual(
      await programClientLibrariesForV1(wild.authorities(), ["wild"], {
        extensionImports: roster,
        admitted: relinked.saved.material.clientLibraries!,
      }),
    );
    await relinked.service.close();
  });

  it.each([
    [
      "the page's extension lacks a root the program imports: the link's system refusal",
      () => authorities(wild.partition).clientEcosystemBuilder!,
      {
        code: "KST_CLIENT_COMPILE_FAILED",
        fault: "system",
        message: expect.stringContaining('"wild" is not'),
      },
    ],
    [
      "the relink fails uncoded: the dependency authority's fault",
      () => () => Promise.reject(new TypeError("authority gone")),
      {
        code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED",
        fault: "system",
        repair: { params: { reason: "dependency-authority-unavailable" } },
      },
    ],
  ])("refuses the issue when %s", async (_label, relinkBuilder, diagnostic) => {
    const page = wild.authorities();
    const relink = relinkBuilder();
    const lane = await savedOn(
      { [A.acceptedRevisionId]: [WILD_ADDON] },
      {
        ...page,
        clientEcosystemBuilder: Object.assign(
          async (options: {
            specifiers: readonly string[];
            extensionImports?: readonly string[];
          }) =>
            options.extensionImports === undefined
              ? page.clientEcosystemBuilder!(options as never)
              : (relink as (options: never) => ReturnType<typeof page.libraryModulesOf>)(
                  options as never,
                ),
          { library },
        ) as never,
      },
    );
    expect(await lane.issue(A)).toMatchObject({
      ok: false,
      diagnostics: [diagnostic],
    });
    await lane.service.close();
  });
});

describe("Program imports of a held library root", () => {
  // `lib` and `lib2` share `count` of `held`, so the partition holds `held` with only that name.
  const { source, lockfile } = installed({
    lib: { source: 'import { count } from "held"; export const viaLib = () => count();' },
    lib2: { source: 'import { count } from "held"; export const viaLib2 = () => count();' },
    held: {
      source: "let calls = 0; export function count() { return ++calls; } export const unused = 1;",
    },
  });

  it("admits a name the held root keeps and refuses another with its reason", async () => {
    const partition = await compileLibraryPartition({
      source,
      packages: ["lib", "lib2"],
      library,
      compiler: "held",
    });
    const extension = await compileLibraryExtension({
      partition,
      source,
      lockfile,
      candidates: await libraryExtensionCandidates(source, ["held"]),
      // `held` is a held root: nothing compiles.
      libraryExports: [],
    });
    const { service } = lane(partition, A, undefined, extension);
    const create = (programId: string, name: string) =>
      service.create({
        programId,
        files: [
          {
            path: `karst-programs/${programId}/Main.tsx`,
            source: `import { ${name} } from "held"; export default function Panel() { return <p>{String(${name})}</p>; }`,
          },
        ],
      });
    expect(await create("kept", "count")).toMatchObject({ kind: "saved" });
    expect(await create("unkept", "unused")).toMatchObject({
      diagnostics: [
        {
          code: "KST_PROGRAM_IMPORT_NOT_BINDABLE",
          repair: { params: { reason: "client-export-unsupported", specifier: "held" } },
        },
      ],
    });
    await service.close();
  });
});

describe("Program imports of Lucide", () => {
  let partition: LibraryPartition;
  beforeAll(async () => {
    partition = await compileLibraryPartition({
      source: { files: diskFileStore(), root: new URL("../../catalog", import.meta.url).pathname },
      packages: ["@lucide/solid"],
      library,
      compiler: "lucide",
    });
  }, 120_000);
  const create = (service: ReturnType<typeof lane>["service"], programId: string, text: string) =>
    service.create({
      programId,
      files: [{ path: `karst-programs/${programId}/Main.tsx`, source: text }],
    });
  const urlOf = (specifier: string) =>
    partition.roots.find((root) => root.specifier === specifier)!.url;

  it("links a barrel-named icon's generated module", async () => {
    const { service } = lane(partition);
    const saved = await create(
      service,
      "bell",
      'import { Bell } from "@lucide/solid"; export default function Panel() { return <Bell />; }',
    );
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    const closure = saved.revision.material.clientLibraries!;
    expect(closure.refs.modules.map((module) => module.url)).toContain(
      urlOf("@lucide/solid/icons/bell"),
    );
    expect(programClientLibraryBytesV1(closure, urlOf("@lucide/solid/icons/bell"))).toBeDefined();
    await service.close();
  });

  it("refuses a default import of an icon's subpath: a program imports a package by export name", async () => {
    const { service } = lane(partition);
    expect(
      await create(
        service,
        "subpath",
        'import Bell from "@lucide/solid/icons/bell"; export default function Panel() { return <Bell />; }',
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED" }],
    });
    await service.close();
  });

  it.each([
    [
      "a named import",
      `import { Icon } from "${LUCIDE_CORE_SPECIFIER}"; export default function Panel() { return <Icon />; }`,
      "KST_PROGRAM_PACKAGE_NOT_PROVIDED",
      "missing-dependency",
    ],
    [
      "a namespace import",
      `import * as core from "${LUCIDE_CORE_SPECIFIER}"; export default function Panel() { return <core.Icon />; }`,
      "KST_PROGRAM_PACKAGE_NOT_PROVIDED",
      "missing-dependency",
    ],
    // A program has no dynamic import of any specifier.
    [
      "a dynamic import",
      `const load = () => import("${LUCIDE_CORE_SPECIFIER}"); export default function Panel() { void load(); return <p />; }`,
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
      "unsupported-construct",
    ],
  ])("refuses %s of the internal core root", async (_label, text, code, reason) => {
    const { service } = lane(partition);
    expect(await create(service, "core", text)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code, repair: { params: { reason } } }],
    });
    await service.close();
  });
});
