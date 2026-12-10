import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { hashCanonicalId } from "@karst/crypto";

import { beforeAll, describe, expect, it } from "vitest";

import {
  entityStatementFromNorm,
  nativeFactsViewV1,
  normalizeProjectModules,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import { resolveSpecifier, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  validatePatchManifest,
  type PatchManifest,
} from "@karst/atlas";
import {
  ClientCompileError,
  CLIENT_COMPILE_CODE,
  type EmitRevisionOutput,
  type EmittedModule,
} from "@karst/client-compiler";
import { clientOwnerCompilationFactsV1 } from "@karst/client-compiler/session-compile";
import {
  clientTransformPort,
  installClientTransformPort,
} from "../../client-compiler/src/compile/client-transform-port";

import {
  assembleRevisionManifest,
  clientRevisionClaimOwnerV1,
  clientRevisionClaimPartitionV1,
  clientRevisionSourceModuleIdV1,
  compileClientRevisionClaimPartitionV1,
  transitionClientRevisionClaimOwnerV1,
  materializeClientRevisionClaimOwnerV1,
  materializeClientRevisionPublicationOwnerV1,
} from "../src/client-revision";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import { nativeDataEvidenceV1 } from "../src/native-owner-evidence.js";
import { compileRevisionImage as compileRevisionImageWithoutFixture } from "../src/client-revision-with-ecosystem";
import {
  assetEntryFromClientModule,
  assetsFromEmit,
  issuedClientModuleEntry,
} from "../src/publish";
import { deriveProject } from "../src/project-derive";
import { clientEcosystemBuilderFixture } from "./fixtures";

const HEX_A = "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_B = "b".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_C = "c".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_1 = "1".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_2 = "2".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const B3_A = `b3:${HEX_A}`;
const B3_B = `b3:${HEX_B}`;
const B3_C = `b3:${HEX_C}`;
const IMAGE_A = asReleaseImageId(`b3:${HEX_1}`);
const IMAGE_B = asReleaseImageId(`b3:${HEX_2}`);
const ENTRY = "app/main.tsx#App";
const PATCH_PROJECT_ID = `npr2_b3:${HEX_A}` as const;
const PATCH_SOURCE_TARGET = certifiedSourceTargetV1({
  revision: 1,
  head: { sessionId: "session", walEpoch: "epoch", seq: 1, projectId: PATCH_PROJECT_ID },
  acceptedRevisionId: `apr2_b3:${HEX_A}`,
  acceptedTransitionId: `apt3_b3:${HEX_B}`,
  correspondenceId: `pci1_b3:${HEX_C}`,
  rosterId: `b3:${HEX_C}`,
});
const PATCH_APPLICATION_PLAN = currentClientApplicationPlanV1({
  revision: 1,
  sourceTarget: PATCH_SOURCE_TARGET,
  imageId: IMAGE_B,
  predecessorImageId: IMAGE_A,
  bindings: [],
  renames: [],
  disposals: [],
});
const PATCH_SIGNAL_PLAN = runtimeSignalPlanV1({
  revision: 1,
  sourceTarget: PATCH_SOURCE_TARGET,
  imageId: IMAGE_B,
  predecessorImageId: IMAGE_A,
  origins: [],
  links: [],
  untagged: [{ declarationSlot: ENTRY, site: null }],
  moves: [],
});

let clientEcosystemBuilder: Awaited<ReturnType<typeof clientEcosystemBuilderFixture>>;

beforeAll(async () => {
  clientEcosystemBuilder = await clientEcosystemBuilderFixture();
});

function compileRevisionImage(input: Parameters<typeof compileRevisionImageWithoutFixture>[0]) {
  return compileRevisionImageWithoutFixture({
    ...input,
    clientEcosystemBuilder: input.clientEcosystemBuilder ?? clientEcosystemBuilder,
  });
}

function currentClientFacts(
  sources: ProjectSource,
  project: NormProject,
  file: NormProject["files"][number],
  entry: string,
) {
  const knownPaths = new Set(project.files.map((row) => row.path));
  const targets = [
    ...new Set(
      file.imports
        .filter((binding) => binding.specifier.startsWith("."))
        .map((binding) => binding.specifier),
    ),
  ].map((routedSpecifier) => {
    const targetPath = resolveSpecifier(file.path, routedSpecifier, knownPaths);
    const target = project.files.find((row) => row.path === targetPath);
    if (target === undefined) throw new Error(`test target missing: ${routedSpecifier}`);
    const imported = file.imports
      .filter((binding) => binding.specifier === routedSpecifier)
      .map((binding) => binding.imported);
    return {
      routedSpecifier,
      targetPath: target.path,
      targetModuleId: target.nf.id,
      exports: imported.map((authored) => {
        const declaration = target.nf.children.find((node) =>
          authored === "default"
            ? node.defaultExport === true
            : node.exported === true && node.atoms.includes(authored),
        );
        if (declaration === undefined)
          throw new Error(`test export missing: ${target.path}#${authored}`);
        return { authored, declaration };
      }),
    };
  });
  const view = nativeFactsViewV1({
    files: project.files.map((row) => ({ path: row.path, module: { nf: row.nf } })),
  });
  return Object.freeze({
    ownerProject: Object.freeze({
      ...project,
      files: Object.freeze([file]),
    }),
    verificationProject: project,
    ownerCompilation: clientOwnerCompilationFactsV1({
      entry: entry as `${string}#${string}`,
      owner: file,
      resolvedTargets: targets,
    }),
    admittedEntityNames: Object.freeze(
      project.files.flatMap((candidate) =>
        candidate.nf.children.flatMap((node) => {
          const entity = entityStatementFromNorm(node);
          return entity === null ? [] : [entity.name];
        }),
      ),
    ),
    sources,
    nativeEvidence: nativeDataEvidenceV1(
      view,
      sources.map((row) => row.path),
    ),
    view,
  });
}

function emitted(hash: string, url = `/m/${hash.replace(":", "-")}.js`): EmittedModule {
  return {
    bytes: new Uint8Array([1, 2, 3]),
    hash,
    url,
    map: new Uint8Array(),
  };
}

function emit(over: Partial<EmitRevisionOutput> = {}): EmitRevisionOutput {
  return {
    cold: emitted(B3_B),
    linkOwners: [],
    library: emitted(B3_A),
    ecosystem: emitted(B3_C),
    sites: new Map(),
    ecosystemTouched: ["@kobalte/core"],
    dynamicModules: [],
    authoredImportTables: [],
    projectNamespaces: [],
    keyedCallbacksClosed: true,
    ...over,
    authoredSiteBindings: over.authoredSiteBindings ?? [],
    authoredSiteAttributes: over.authoredSiteAttributes ?? [],
    signalFacts: over.signalFacts ?? { origins: [], links: [], untagged: [] },
  };
}

const unchangedClientTransition = Object.freeze({
  server: Object.freeze({ kind: "unchanged" as const }),
  native: Object.freeze({ kind: "unchanged" as const }),
  ecosystem: Object.freeze({ kind: "unchanged" as const }),
  compiler: Object.freeze({ kind: "unchanged" as const }),
});

async function contentModule(source: string): Promise<EmittedModule> {
  const bytes = new TextEncoder().encode(source);
  const hash = hashCanonicalId("b3:", bytes);
  return {
    bytes,
    hash,
    url: `/m/${hash.replace(":", "-")}.js`,
    map: new Uint8Array(),
  };
}

describe("assembleRevisionManifest", () => {
  it("carries the published image's ReleaseImageId, not a recomputed one", () => {
    const first = assembleRevisionManifest({
      emit: emit(),
      image: { imageId: IMAGE_A },
      projectId: "todo",
      entry: ENTRY,
    });
    const second = assembleRevisionManifest({
      emit: emit(),
      image: { imageId: IMAGE_B },
      projectId: "todo",
      entry: ENTRY,
    });
    expect(first.imageId).toBe(IMAGE_A);
    expect(second.imageId).toBe(IMAGE_B);
    expect(first.imageId).not.toBe(second.imageId);
  });

  it("emits one ClientModuleRef per served module (library + ecosystem)", () => {
    const manifest = assembleRevisionManifest({
      emit: emit(),
      image: { imageId: IMAGE_A },
      projectId: "todo",
      entry: ENTRY,
    });
    expect(manifest.library).toEqual([
      { url: `/m/b3-${HEX_A}.js`, hash: B3_A },
      { url: `/m/b3-${HEX_C}.js`, hash: B3_C },
    ]);
    expect(manifest.cold).toEqual({ url: `/m/b3-${HEX_B}.js`, hash: B3_B });
  });

  it("omits ecosystem from library when the emit has none", () => {
    const manifest = assembleRevisionManifest({
      emit: emit({ ecosystem: undefined, ecosystemTouched: [] }),
      image: { imageId: IMAGE_A },
      projectId: "todo",
      entry: ENTRY,
    });
    expect(manifest.library).toEqual([{ url: `/m/b3-${HEX_A}.js`, hash: B3_A }]);
    expect(manifest.ecosystemTouched).toEqual([]);
  });

  it("copies projectId, entry, and ecosystemTouched through unchanged", () => {
    const manifest = assembleRevisionManifest({
      emit: emit({ ecosystemTouched: ["@kobalte/core", "@solidjs/web"] }),
      image: { imageId: IMAGE_A },
      projectId: "kanban",
      entry: "app/board.tsx#Board",
    });
    expect(manifest.projectId).toBe("kanban");
    expect(manifest.entry).toBe("app/board.tsx#Board");
    expect(manifest.ecosystemTouched).toEqual(["@kobalte/core", "@solidjs/web"]);
  });

  it("copies ecosystemTouched and freezes the assembled manifest", () => {
    const touched = ["@kobalte/core"];
    const manifest = assembleRevisionManifest({
      emit: emit({ ecosystemTouched: touched }),
      image: { imageId: IMAGE_A },
      projectId: "todo",
      entry: ENTRY,
    });
    touched.push("@solidjs/web");
    expect(manifest.ecosystemTouched).toEqual(["@kobalte/core"]);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.library)).toBe(true);
    expect(Object.isFrozen(manifest.ecosystemTouched)).toBe(true);
    expect(() => {
      (manifest as { projectId: string }).projectId = "other";
    }).toThrow();
  });

  it("preserves served urls from the emit rather than rewriting them", () => {
    const custom = emit({
      library: emitted(B3_A, "/m/custom-library.js"),
      ecosystem: undefined,
    });
    const manifest = assembleRevisionManifest({
      emit: custom,
      image: { imageId: IMAGE_A },
      projectId: "todo",
      entry: ENTRY,
    });
    expect(manifest.library[0]).toEqual({ url: "/m/custom-library.js", hash: B3_A });
  });

  // A patch manifest carries one certified transition. The signal plan is part
  // of it, so the assembler admits the patch arm only when all three certified
  // values arrive together; two of three assembles a cold revision instead of a
  // patch whose signal plan was invented here.
  it("admits the patch arm only with a supplied signal plan", () => {
    const patchBase = {
      compilerExecutionId: `b3:${HEX_B}` as const,
      predecessorImageId: IMAGE_A,
      deltas: [],
      removed: [],
      sourceTarget: PATCH_SOURCE_TARGET,
      applicationPlan: PATCH_APPLICATION_PLAN,
    };
    const withoutSignalPlan = assembleRevisionManifest({
      emit: emit(),
      image: { imageId: IMAGE_B },
      projectId: PATCH_PROJECT_ID,
      entry: ENTRY,
      patch: patchBase,
    });
    expect(Object.hasOwn(withoutSignalPlan, "signalPlan")).toBe(false);
    expect(Object.hasOwn(withoutSignalPlan, "predecessorImageId")).toBe(false);

    const patch = assembleRevisionManifest({
      emit: emit(),
      image: { imageId: IMAGE_B },
      projectId: PATCH_PROJECT_ID,
      entry: ENTRY,
      patch: { ...patchBase, signalPlan: PATCH_SIGNAL_PLAN },
    });
    expect(validatePatchManifest(patch as PatchManifest)).toEqual([]);
    expect((patch as PatchManifest).signalPlan.predecessorImageId).toBe(IMAGE_A);
    expect((patch as PatchManifest).signalPlan.untagged).toEqual([
      { declarationSlot: ENTRY, site: null },
    ]);
  });
});

describe("compileRevisionImage", () => {
  it("requires direct client-library authority", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: "export function App() { return <div>root</div>; }\n",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    await expect(
      compileRevisionImageWithoutFixture({
        project,
        projectId: "explicit-library-authority",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_COMPILE_FAILED",
      fault: "system",
      repair: { id: "report-system-fault" },
    });
  });

  it("a vehicle revision produces a manifest whose every ClientModuleRef.url is a published asset", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `export function App(props: {}) {
  return <div>root</div>;
}
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const published = new Map<string, Uint8Array>();
    const manifest = await compileRevisionImage({
      project,
      projectId: "todo",
      ports: {
        publish: async (modules) => {
          for (const mod of modules) published.set(mod.url, mod.bytes);
          const assets = assetsFromEmit(modules);
          expect(assets.map((a) => a.path).sort()).toEqual(
            modules.map((m) => m.url.slice(1)).sort(),
          );
          return { imageId: IMAGE_A };
        },
      },
    });
    expect(manifest).toBeDefined();
    expect(Object.hasOwn(manifest, "executor")).toBe(false);
    expect(manifest!.entry).toBe("app/main.tsx#App");
    expect(published.has(manifest!.cold.url)).toBe(true);
    for (const ref of [manifest!.cold, ...manifest!.library]) {
      expect(published.has(ref.url), ref.url).toBe(true);
    }
  }, 60_000);

  it("carries authenticated import tables and namespaces and publishes every dynamic module before execute", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/lazy.tsx",
          source: `export function Lazy(props: {}) { return <div>lazy</div>; }\n`,
        },
        {
          path: "app/main.tsx",
          source: `export function App(props: { target: string }) {
  const local = () => import("./lazy");
  const remote = () => import("https://cdn.example.test/remote.js");
  return <button onClick={remote}>load</button>;
}\n`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const remote = await contentModule("export const remote = true;\n");
    const published: EmittedModule[] = [];
    const manifest = await compileRevisionImage({
      project,
      projectId: "exact-activation-a",
      authenticatedModules: new Map([["https://cdn.example.test/remote.js", remote]]),
      ports: {
        publish: async (modules) => {
          published.push(...modules);
          return { imageId: IMAGE_A };
        },
      },
    });
    expect(published.map((module) => module.hash)).toContain(remote.hash);
    expect(manifest.authoredImportTables).toHaveLength(1);
    expect(manifest.authoredImportTables![0]!.tableId).toMatch(/^ait:sha256:/);
    expect(manifest.authoredImportTables![0]!.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ authoredSpecifier: "./lazy" }),
        expect.objectContaining({
          authoredSpecifier: "https://cdn.example.test/remote.js",
          target: {
            kind: "module",
            ref: { url: remote.url, hash: remote.hash, kind: "authored-dynamic" },
          },
        }),
      ]),
    );
    expect(manifest.projectNamespaces).toHaveLength(1);
    expect(manifest.library.map((module) => module.hash)).not.toContain(remote.hash);
    expect(Object.isFrozen(manifest.authoredImportTables)).toBe(true);
    expect(Object.isFrozen(manifest.projectNamespaces)).toBe(true);
  }, 60_000);

  it("compiles an ordinary project helper call with a real external Solid import", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/helpers.tsx",
          source: "export function helper() { return 1; }\n",
        },
        {
          path: "app/main.tsx",
          source: `import { onCleanup } from "solid-js";
import { helper } from "./helpers";
export function App(props: {}) {
  const n = helper();
  onCleanup(() => {});
  return <div>{n}</div>;
}
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const published: EmittedModule[] = [];
    const manifest = await compileRevisionImage({
      project,
      projectId: "ordinary-helper",
      ports: {
        publish: async (modules) => {
          published.push(...modules);
          return { imageId: IMAGE_A };
        },
      },
    });
    expect(published.map((module) => module.hash)).toContain(manifest.cold.hash);
    expect(
      new TextDecoder().decode(
        published.find((module) => module.hash === manifest.cold.hash)!.bytes,
      ),
    ).toContain("helper");
  }, 60_000);

  // The compiler reads printed declaration text, so it cannot run the effects
  // analysis; the daemon holds the NF that produced each partition and derives
  // receiver and effect facts there. A cold compile must publish both halves of the signal
  // plan's input, keyed by the same `<module>#<local>` slot the compiler emits.
  it("carries emitted signal facts and NF-derived receiver facts on the publication owner", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export function Card(props: { children?: unknown }) {
  return <section>{props.children}</section>;
}

export function App(props: {}) {
  const [draft, setDraft] = createSignal("");
  return <div>{draft()}</div>;
}
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    // Signal calls are only tagged into `signalFacts.origins` against a real
    // authored-site roster; without one every creation the compiler sees
    // lands in `untagged` instead (still valid, but not what this case pins).
    const head = {
      sessionId: "session",
      walEpoch: "epoch",
      seq: 1,
      projectId: PATCH_PROJECT_ID,
    } as const;
    const manifest = await compileRevisionImage({
      project,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, head),
      projectId: "todo",
      ports: { publish: async () => ({ imageId: IMAGE_A }) },
    });
    const owner = clientRevisionClaimOwnerV1(manifest);
    expect(owner).toBeDefined();
    const events: string[] = [];
    const publication = await materializeClientRevisionPublicationOwnerV1(owner!, (event) => {
      events.push(event.kind);
    });
    expect(events.length).toBeGreaterThan(0);
    // The next edit materializes this owner again as its accepted predecessor.
    const repeatedEvents: string[] = [];
    await expect(
      materializeClientRevisionPublicationOwnerV1(owner!, (event) => {
        repeatedEvents.push(event.kind);
      }),
    ).resolves.toBe(publication);
    expect(repeatedEvents).toEqual([]);
    expect([...publication.deltas.keys()]).toEqual(["app/main.tsx#App", "app/main.tsx#Card"]);
    for (const [slot, module] of publication.deltas) {
      expect(hashCanonicalId("b3:", module.bytes)).toBe(module.hash);
      expect(new TextDecoder().decode(module.bytes)).toContain(`_$define(${JSON.stringify(slot)},`);
    }

    // The fixture's one `createSignal("")` call in `App` must show up as a
    // real tagged origin with a real fingerprint, not merely an array of
    // unknown shape.
    expect(publication.signalFacts.origins).toHaveLength(1);
    expect(publication.signalFacts.origins[0]).toMatchObject({
      declarationSlot: "app/main.tsx#App",
    });
    expect(publication.signalFacts.origins[0]?.fingerprint).not.toBeNull();
    // `Card` reads `props.children` exactly once as a direct JSX child, so its
    // slot is the proven receiver a `passed-children` link needs.
    expect(publication.receiverFacts.get("app/main.tsx#Card")).toEqual({
      childrenReadOnce: true,
    });
    expect(publication.receiverFacts.get("app/main.tsx#App")?.childrenReadOnce).toBe(false);
  }, 60_000);

  // A cold emit links the whole composition; its publication owner must not
  // link it again (the first edit after restart materializes
  // the restored accepted owner as its predecessor).
  it("reuses the cold emit's link when materializing its publication owner", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            "export function Card() { return <b>card</b>; }\n" +
            "export function App() { return <main><Card /></main>; }\n",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const ops: string[] = [];
    const port = clientTransformPort();
    const restore = installClientTransformPort({
      run(op, input) {
        ops.push(op);
        return port.run(op, input);
      },
    });
    try {
      const head = {
        sessionId: "session",
        walEpoch: "epoch",
        seq: 1,
        projectId: PATCH_PROJECT_ID,
      } as const;
      const manifest = await compileRevisionImage({
        project,
        authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, head),
        projectId: "reused-cold-link",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const linkChecks = ops.filter((op) => op === "checkMergedModule").length;
      expect(linkChecks).toBeGreaterThan(0);
      ops.length = 0;
      const publication = await materializeClientRevisionPublicationOwnerV1(
        clientRevisionClaimOwnerV1(manifest)!,
      );
      expect(ops).toEqual([]);
      expect([...publication.deltas.keys()]).toEqual(["app/main.tsx#App", "app/main.tsx#Card"]);
    } finally {
      restore();
    }
  }, 60_000);

  // UI plan composition materializes the publication during preparation
  // without an observer; delivery's observed call must still see that work once.
  it("reports unobserved materialization work to the first later observer", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: "export function App() { return <main><span>once</span></main>; }\n",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const manifest = await compileRevisionImage({
      project,
      projectId: "unobserved-materialization",
      ports: { publish: async () => ({ imageId: IMAGE_A }) },
    });
    const owner = clientRevisionClaimOwnerV1(manifest)!;
    const publication = await materializeClientRevisionPublicationOwnerV1(owner);
    const first: string[] = [];
    await expect(
      materializeClientRevisionPublicationOwnerV1(owner, (event) => first.push(event.kind)),
    ).resolves.toBe(publication);
    expect(first).toContain("partition-node");
    expect(first).toContain("input-owner");
    const repeated: string[] = [];
    await materializeClientRevisionPublicationOwnerV1(owner, (event) => repeated.push(event.kind));
    expect(repeated).toEqual([]);
  }, 60_000);

  it("compiles one source to the same owner authority at two accepted heads", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: "export function App() { return <main><span>same</span></main>; }\n",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const projectId = PATCH_PROJECT_ID;
    const ownerAt = async (seq: number) => {
      const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
        sessionId: "head-independent-owner",
        walEpoch: "epoch",
        seq,
        projectId,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "head-independent-owner",
        authoredSiteRoster: roster,
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("compiled owner missing");
      return clientRevisionClaimPartitionV1(owner, "app/main.tsx")!;
    };
    const first = await ownerAt(0);
    const later = await ownerAt(1);
    expect(later.authorityId).toBe(first.authorityId);
    expect(later.authorityBytes).toEqual(first.authorityBytes);
  }, 60_000);

  // `transitionClientRevisionClaimOwnerV1` merges receiver facts as: retained
  // facts minus every touched source path, plus each changed module's freshly
  // analyzed facts. A stale merge would keep a touched module's OLD facts
  // (silently wrong receiver continuity) or keep a removed declaration's
  // facts forever (a slot that can never again go missing). `Card` here is a
  // standalone declaration never rendered, exactly like `Detail` in the
  // sibling "delete and replace" case below: what is exercised is the facts
  // merge, not JSX site wiring.
  describe("receiver facts across a warm transition", () => {
    const ownerFor = async (source: string, projectId: string) => {
      const sources = Object.freeze([{ path: "app/main.tsx", source }]);
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId,
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client partition owner missing");
      return { sources, project, owner };
    };

    const warmEditMain = async (
      before: Awaited<ReturnType<typeof ownerFor>>,
      nextSource: string,
      projectId: string,
    ) => {
      const cold = await ownerFor(nextSource, projectId);
      const file = cold.project.files[0]!;
      const module = await compileClientRevisionClaimPartitionV1({
        before: before.owner,
        generatedOwners: "unchanged",
        entryOwner: "unchanged",
        file,
        currentCompilerFacts: currentClientFacts(
          cold.sources,
          cold.project,
          file,
          cold.owner.entry,
        ),
      });
      return transitionClientRevisionClaimOwnerV1({
        before: before.owner,
        current: unchangedClientTransition,
        changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
      });
    };

    const cardReadsOnce =
      `export function Card(props: { children?: unknown }) { return <section>{props.children}</section>; }\n` +
      `export function App(props: {}) { return <div>hi</div>; }\n`;

    it("recomputes a changed module's receiver facts instead of keeping the stale ones", async () => {
      const before = await ownerFor(cardReadsOnce, "warm-receiver-facts-changed");
      const cardReadsTwice =
        `export function Card(props: { children?: unknown }) {` +
        ` return <section>{props.children}{props.children}</section>; }\n` +
        `export function App(props: {}) { return <div>hi</div>; }\n`;
      const warm = await warmEditMain(before, cardReadsTwice, "warm-receiver-facts-changed");
      const publication = await materializeClientRevisionPublicationOwnerV1(warm);
      expect(publication.receiverFacts.get("app/main.tsx#Card")).toEqual({
        childrenReadOnce: false,
      });
    }, 60_000);

    it("loses a removed declaration's facts rather than retaining them forever", async () => {
      const before = await ownerFor(cardReadsOnce, "warm-receiver-facts-removed");
      const withoutCard = `export function App(props: {}) { return <div>hi</div>; }\n`;
      const warm = await warmEditMain(before, withoutCard, "warm-receiver-facts-removed");
      const publication = await materializeClientRevisionPublicationOwnerV1(warm);
      expect(publication.receiverFacts.has("app/main.tsx#Card")).toBe(false);
    }, 60_000);

    it("keeps an untouched module's proven facts through a sibling's warm edit", async () => {
      const sources = Object.freeze([
        {
          path: "app/card.tsx",
          source: `export function Card(props: { children?: unknown }) { return <section>{props.children}</section>; }\n`,
        },
        {
          path: "app/main.tsx",
          source: `export function App(props: {}) { return <div>hi</div>; }\n`,
        },
      ]);
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "warm-receiver-facts-untouched",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const before = clientRevisionClaimOwnerV1(manifest);
      if (before === undefined) throw new Error("client partition owner missing");

      const editedSources = Object.freeze(
        sources.map((row) =>
          row.path === "app/main.tsx"
            ? Object.freeze({
                ...row,
                source: `export function App(props: {}) { return <div>bye</div>; }\n`,
              })
            : row,
        ),
      );
      const editedProject = await normalizeProjectModules(editedSources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const file = editedProject.files.find((row) => row.path === "app/main.tsx")!;
      const module = await compileClientRevisionClaimPartitionV1({
        before,
        generatedOwners: "unchanged",
        entryOwner: "unchanged",
        file,
        currentCompilerFacts: currentClientFacts(editedSources, editedProject, file, before.entry),
      });
      const warm = transitionClientRevisionClaimOwnerV1({
        before,
        current: unchangedClientTransition,
        changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
      });
      const publication = await materializeClientRevisionPublicationOwnerV1(warm);
      expect(publication.receiverFacts.get("app/card.tsx#Card")).toEqual({
        childrenReadOnce: true,
      });
    }, 60_000);
  });

  it("warm source partitions delete and replace declarations exactly like a fresh cold emit", async () => {
    const ownerFor = async (source: string) => {
      const sources = Object.freeze([{ path: "app/main.tsx", source }]);
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "partition-successor",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client partition owner missing");
      return { sources, project, owner };
    };
    const before = await ownerFor(
      `export function App() { return <div>app</div>; }\n` +
        `function Detail() { return <span>before detail</span>; }\n`,
    );
    for (const source of [
      `export function App() { return <div>app</div>; }\n`,
      `export function App() { return <div>app</div>; }\n` +
        `function Detail() { return <span>after detail</span>; }\n`,
    ]) {
      const cold = await ownerFor(source);
      const file = cold.project.files[0]!;
      const warmModule = await compileClientRevisionClaimPartitionV1({
        before: before.owner,
        generatedOwners: "unchanged",
        entryOwner: "unchanged",
        file,
        currentCompilerFacts: currentClientFacts(
          cold.sources,
          cold.project,
          file,
          cold.owner.entry,
        ),
      });
      const warm = transitionClientRevisionClaimOwnerV1({
        before: before.owner,
        current: unchangedClientTransition,
        changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module: warmModule }],
      });
      const coldModule = clientRevisionClaimPartitionV1(cold.owner, file.path);
      const retainedWarmModule = clientRevisionClaimPartitionV1(warm, file.path);
      expect(coldModule).toBeDefined();
      expect(retainedWarmModule?.authorityId).toBe(coldModule?.authorityId);
      expect(retainedWarmModule?.authorityBytes).toEqual(coldModule?.authorityBytes);
      expect(warm.artifactAuthorityId).toBe(cold.owner.artifactAuthorityId);
      expect(warm.manifest.authorityId).toBe(cold.owner.manifest.authorityId);
      expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
        (await materializeClientRevisionClaimOwnerV1(cold.owner)).bytes,
      );
    }
  }, 120_000);

  it("retains collection-only source identity outside executable client partitions", async () => {
    const sources = Object.freeze([
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Todo = collection("todo", { title: { type: "text" } });\n',
      },
      {
        path: "app/main.tsx",
        source: "export function App() { return <div>todos</div>; }\n",
      },
    ]);
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const entityNames = project.files.flatMap((file) =>
      file.nf.children.flatMap((node) => {
        const entity = entityStatementFromNorm(node);
        return entity === null ? [] : [entity.name];
      }),
    );
    const manifest = await compileRevisionImage({
      project,
      projectId: "current-owner-collection",
      admittedEntityNames: entityNames,
      ports: { publish: async () => ({ imageId: IMAGE_A }) },
    });
    const before = clientRevisionClaimOwnerV1(manifest);
    if (before === undefined) throw new Error("client partition owner missing");
    const schema = project.files.find((file) => file.path === "app/schema.ts")!;
    const file = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(clientRevisionClaimPartitionV1(before, schema.path)).toBeUndefined();
    expect(clientRevisionSourceModuleIdV1(before, schema.path)).toBe(schema.nf.id);
    const module = await compileClientRevisionClaimPartitionV1({
      before,
      generatedOwners: "unchanged",
      entryOwner: "unchanged",
      file,
      currentCompilerFacts: currentClientFacts(sources, project, file, before.entry),
    });
    const warm = transitionClientRevisionClaimOwnerV1({
      before,
      current: unchangedClientTransition,
      changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
    });
    expect(clientRevisionClaimPartitionV1(warm, file.path)?.authorityId).toBe(
      clientRevisionClaimPartitionV1(before, file.path)?.authorityId,
    );
    expect(clientRevisionClaimPartitionV1(warm, schema.path)).toBeUndefined();
    expect(clientRevisionSourceModuleIdV1(warm, schema.path)).toBe(schema.nf.id);
    expect(warm.sourceModules).toEqual(before.sourceModules);
    expect(warm.manifest.authorityId).toBe(before.manifest.authorityId);
    expect(() =>
      transitionClientRevisionClaimOwnerV1({
        before,
        current: unchangedClientTransition,
        changes: [
          { path: schema.path, moduleId: schema.nf.id as `b3:${string}` },
          {
            path: schema.path,
            moduleId: hashCanonicalId("b3:", new TextEncoder().encode("forged-schema")),
          },
        ],
      }),
    ).toThrow(/conflicting current client source identities/);
    const editedSources = Object.freeze(
      sources.map((row) =>
        row.path === schema.path
          ? Object.freeze({
              ...row,
              source:
                'import { collection } from "karst/db";\nexport const Todo = collection("todo", { title: { type: "number" } });\n',
            })
          : row,
      ),
    );
    const editedProject = await normalizeProjectModules(editedSources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const editedSchema = editedProject.files.find((row) => row.path === schema.path)!;
    const editedManifest = await compileRevisionImage({
      project: editedProject,
      projectId: "current-owner-collection",
      admittedEntityNames: ["todo"],
      ports: { publish: async () => ({ imageId: IMAGE_A }) },
    });
    const editedCold = clientRevisionClaimOwnerV1(editedManifest);
    if (editedCold === undefined) throw new Error("edited collection source owner missing");
    const editedWarm = transitionClientRevisionClaimOwnerV1({
      before,
      current: unchangedClientTransition,
      changes: [{ path: editedSchema.path, moduleId: editedSchema.nf.id as `b3:${string}` }],
    });
    expect(clientRevisionClaimPartitionV1(editedWarm, editedSchema.path)).toBeUndefined();
    expect(clientRevisionSourceModuleIdV1(editedWarm, editedSchema.path)).toBe(editedSchema.nf.id);
    expect(editedWarm.artifactAuthorityId).toBe(before.artifactAuthorityId);
    expect(editedWarm.manifest.authorityId).not.toBe(before.manifest.authorityId);
    expect(editedWarm.manifest.authorityId).toBe(editedCold.manifest.authorityId);
    const removedSources = Object.freeze(sources.filter((row) => row.path !== schema.path));
    const removedProject = await normalizeProjectModules(removedSources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const removedManifest = await compileRevisionImage({
      project: removedProject,
      projectId: "current-owner-collection",
      ports: { publish: async () => ({ imageId: IMAGE_A }) },
    });
    const removedCold = clientRevisionClaimOwnerV1(removedManifest);
    if (removedCold === undefined) throw new Error("removed collection source owner missing");
    const removedWarm = transitionClientRevisionClaimOwnerV1({
      before,
      current: unchangedClientTransition,
      changes: [{ path: schema.path, moduleId: null }],
    });
    expect(clientRevisionSourceModuleIdV1(removedWarm, schema.path)).toBeUndefined();
    expect(removedWarm.sourceModules).toEqual(removedCold.sourceModules);
    expect(removedWarm.manifest.authorityId).toBe(removedCold.manifest.authorityId);
    expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
      (await materializeClientRevisionClaimOwnerV1(before)).bytes,
    );
  }, 120_000);

  it("keeps cold and warm partition identity canonical across file deletion", async () => {
    const compile = async (sources: ProjectSource) => {
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "canonical-partition-delete",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client partition owner missing");
      return owner;
    };
    const before = await compile([
      { path: "app/a.tsx", source: "export function A() { return <p>a</p>; }\n" },
      { path: "app/b.tsx", source: "export function B() { return <p>b</p>; }\n" },
      { path: "app/main.tsx", source: "export function App() { return <p>app</p>; }\n" },
    ]);
    const cold = await compile([
      { path: "app/a.tsx", source: "export function A() { return <p>a</p>; }\n" },
      { path: "app/main.tsx", source: "export function App() { return <p>app</p>; }\n" },
    ]);
    const warm = transitionClientRevisionClaimOwnerV1({
      before,
      current: unchangedClientTransition,
      changes: [{ path: "app/b.tsx", moduleId: null }],
    });
    expect(warm.artifactAuthorityId).toBe(cold.artifactAuthorityId);
    expect(warm.manifest.authorityId).toBe(cold.manifest.authorityId);
    expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
      (await materializeClientRevisionClaimOwnerV1(cold)).bytes,
    );
  }, 120_000);

  it("compiles a new private helper from current owner facts", async () => {
    const compile = async (source: string) => {
      const sources = Object.freeze([{ path: "app/main.tsx", source }]);
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "current-helper",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client partition owner missing");
      return { sources, project, owner };
    };
    const before = await compile("export function App() { return <p>before</p>; }\n");
    const cold = await compile(
      "function label() { return 'after'; }\nexport function App() { return <p>{label()}</p>; }\n",
    );
    const file = cold.project.files[0]!;
    const module = await compileClientRevisionClaimPartitionV1({
      before: before.owner,
      generatedOwners: "unchanged",
      entryOwner: "unchanged",
      file,
      currentCompilerFacts: currentClientFacts(cold.sources, cold.project, file, cold.owner.entry),
    });
    const warm = transitionClientRevisionClaimOwnerV1({
      before: before.owner,
      current: unchangedClientTransition,
      changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
    });
    expect(warm.artifactAuthorityId).toBe(cold.owner.artifactAuthorityId);
    expect(warm.manifest.authorityId).toBe(cold.owner.manifest.authorityId);
    expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
      (await materializeClientRevisionClaimOwnerV1(cold.owner)).bytes,
    );
  }, 120_000);

  it("retargets a project import using current indexed target facts", async () => {
    const compile = async (specifier: "./a" | "./b") => {
      const sources = Object.freeze([
        { path: "app/a.tsx", source: "export function helperA() { return 'a'; }\n" },
        { path: "app/b.tsx", source: "export function helperB() { return 'b'; }\n" },
        {
          path: "app/main.tsx",
          source: `import { ${specifier === "./a" ? "helperA" : "helperB"} as helper } from ${JSON.stringify(specifier)};\nexport function App() { return <p>{helper()}</p>; }\n`,
        },
      ]);
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "current-import-target",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client partition owner missing");
      return { sources, project, owner };
    };
    const before = await compile("./a");
    const cold = await compile("./b");
    const file = cold.project.files.find((row) => row.path === "app/main.tsx")!;
    const module = await compileClientRevisionClaimPartitionV1({
      before: before.owner,
      generatedOwners: "unchanged",
      entryOwner: "unchanged",
      file,
      currentCompilerFacts: currentClientFacts(cold.sources, cold.project, file, cold.owner.entry),
    });
    const warm = transitionClientRevisionClaimOwnerV1({
      before: before.owner,
      current: unchangedClientTransition,
      changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
    });
    expect(warm.artifactAuthorityId).toBe(cold.owner.artifactAuthorityId);
    expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
      (await materializeClientRevisionClaimOwnerV1(cold.owner)).bytes,
    );
  }, 120_000);

  it("retains current module metadata when a successor emits identical bytes", async () => {
    const compile = async (source: string) => {
      const sources = Object.freeze([{ path: "app/main.tsx", source }]);
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "same-bytes-current-metadata",
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client partition owner missing");
      return { sources, project, owner };
    };
    const before = await compile("export function App(value: string) { return <p>{value}</p>; }\n");
    const equalBytes = await compile(
      "export function App(value: number) { return <p>{value}</p>; }\n",
    );
    const firstFile = equalBytes.project.files[0]!;
    const firstModule = await compileClientRevisionClaimPartitionV1({
      before: before.owner,
      generatedOwners: "unchanged",
      entryOwner: "unchanged",
      file: firstFile,
      currentCompilerFacts: currentClientFacts(
        equalBytes.sources,
        equalBytes.project,
        firstFile,
        equalBytes.owner.entry,
      ),
    });
    expect(firstModule.authorityId).toBe(
      clientRevisionClaimPartitionV1(before.owner, firstFile.path)?.authorityId,
    );
    const firstWarm = transitionClientRevisionClaimOwnerV1({
      before: before.owner,
      current: unchangedClientTransition,
      changes: [
        { path: firstFile.path, moduleId: firstFile.nf.id as `b3:${string}`, module: firstModule },
      ],
    });
    expect(firstWarm.sourceModules).toContainEqual({
      path: firstFile.path,
      moduleId: firstFile.nf.id,
    });
    expect(firstWarm.manifest.authorityId).toBe(equalBytes.owner.manifest.authorityId);

    const second = await compile(
      "function twice(value: number) { return value * 2; }\n" +
        "export function App(value: number) { return <p>{twice(value)}</p>; }\n",
    );
    const secondFile = second.project.files[0]!;
    const secondModule = await compileClientRevisionClaimPartitionV1({
      before: firstWarm,
      generatedOwners: "unchanged",
      entryOwner: "unchanged",
      file: secondFile,
      currentCompilerFacts: currentClientFacts(
        second.sources,
        second.project,
        secondFile,
        second.owner.entry,
      ),
    });
    const secondWarm = transitionClientRevisionClaimOwnerV1({
      before: firstWarm,
      current: unchangedClientTransition,
      changes: [
        {
          path: secondFile.path,
          moduleId: secondFile.nf.id as `b3:${string}`,
          module: secondModule,
        },
      ],
    });
    expect(secondWarm.artifactAuthorityId).toBe(second.owner.artifactAuthorityId);
    expect(secondWarm.manifest.authorityId).toBe(second.owner.manifest.authorityId);
    expect((await materializeClientRevisionClaimOwnerV1(secondWarm)).bytes).toEqual(
      (await materializeClientRevisionClaimOwnerV1(second.owner)).bytes,
    );
  }, 120_000);

  it("retains an unrelated generated Router owner outside the authored source roster", async () => {
    const ownerFor = async (helperBody: string) => {
      const sources = Object.freeze([
        {
          path: "app/api.tsx",
          source: [
            'import { query } from "@solidjs/router";',
            'export async function load(): Promise<string> { "use server"; return "ok"; }',
            'export const result = query(load, "result");',
          ].join("\n"),
        },
        { path: "app/helper.tsx", source: `export function helper() { ${helperBody} }\n` },
        {
          path: "app/main.tsx",
          source: "export function App() { return <main>app</main>; }\n",
        },
      ]);
      const derived = await deriveProject(sources, {
        routing: undefined,
        artifactPins: { programId: "router-owner", activationId: "router-activation" },
      });
      const project = Object.freeze({
        files: Object.freeze(
          derived.files.map((file) =>
            Object.freeze({
              path: file.path,
              nf: file.module.nf,
              imports: file.imports,
            }),
          ),
        ),
        autofixCount: derived.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: Object.freeze([]),
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "generated-owner-local-edit",
        admittedServerReferences: derived.nativeServerReferences,
        nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
        nativeRouterActions: derived.nativeRouterActions,
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client owner missing");
      return { sources, project, owner };
    };
    const before = await ownerFor("return 'before';");
    const cold = await ownerFor("return 'after';");
    expect(before.owner.sourcePaths).toEqual(["app/api.tsx", "app/helper.tsx", "app/main.tsx"]);
    const file = cold.project.files.find((row) => row.path === "app/helper.tsx")!;
    const view = nativeFactsViewV1({
      files: cold.project.files.map((row) => ({ path: row.path, module: { nf: row.nf } })),
    });
    const ownerProject = Object.freeze({
      ...cold.project,
      files: Object.freeze([file]),
    });
    const module = await compileClientRevisionClaimPartitionV1({
      before: before.owner,
      generatedOwners: "unchanged",
      entryOwner: "unchanged",
      file,
      currentCompilerFacts: Object.freeze({
        ownerProject,
        verificationProject: ownerProject,
        ownerCompilation: clientOwnerCompilationFactsV1({
          entry: cold.owner.entry,
          owner: file,
          resolvedTargets: Object.freeze([]),
        }),
        admittedEntityNames: Object.freeze([]),
        sources: Object.freeze(cold.sources.filter((row) => row.path === file.path)),
        nativeEvidence: nativeDataEvidenceV1(view, [file.path]),
        view,
      }),
    });
    const warm = transitionClientRevisionClaimOwnerV1({
      before: before.owner,
      current: unchangedClientTransition,
      changes: [{ path: file.path, moduleId: file.nf.id as `b3:${string}`, module }],
    });
    expect(warm.sourcePaths).toEqual(before.owner.sourcePaths);
    expect(warm.artifactAuthorityId).toBe(cold.owner.artifactAuthorityId);
    expect(warm.manifest.authorityId).toBe(cold.owner.manifest.authorityId);
    expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
      (await materializeClientRevisionClaimOwnerV1(cold.owner)).bytes,
    );
  }, 120_000);

  it("warm source partitions delete generated server declarations like a fresh cold emit", async () => {
    const ownerFor = async (api: string, main: string) => {
      const sources = Object.freeze([
        { path: "app/api.tsx", source: api },
        { path: "app/main.tsx", source: main },
      ]);
      const derived = await deriveProject(sources, {
        routing: undefined,
        artifactPins: { programId: "program-partition", activationId: "activation-partition" },
      });
      if (derived.nativeServerReferences === undefined) {
        throw new Error("generated server declaration fixture lacks admitted references");
      }
      const project = Object.freeze({
        files: Object.freeze(
          derived.files.map((file) =>
            Object.freeze({
              path: file.path,
              nf: file.module.nf,
              imports: file.imports,
            }),
          ),
        ),
        autofixCount: derived.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: Object.freeze([]),
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "generated-partition-successor",
        admittedServerReferences: derived.nativeServerReferences,
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("generated client partition owner missing");
      return { sources, project, owner };
    };
    const before = await ownerFor(
      `export async function keep(): Promise<string> { "use server"; return "keep"; }\n` +
        `export async function retired(): Promise<string> { "use server"; return "before"; }\n`,
      `import { keep, retired } from "./api";\n` +
        `export function App() { return <div>{keep()}{retired()}</div>; }\n`,
    );
    const api = `export async function keep(): Promise<string> { "use server"; return "keep"; }\n`;
    const main =
      `import { keep } from "./api";\n` + `export function App() { return <div>{keep()}</div>; }\n`;
    {
      const cold = await ownerFor(api, main);
      const warmModules = await Promise.all(
        cold.project.files.map(async (file) =>
          Object.freeze({
            file,
            module: await compileClientRevisionClaimPartitionV1({
              before: before.owner,
              generatedOwners: "unchanged",
              entryOwner: "unchanged",
              file,
              currentAdmittedServerReferences: cold.owner.admittedServerReferences,
              currentCompilerFacts: currentClientFacts(
                cold.sources,
                cold.project,
                file,
                cold.owner.entry,
              ),
            }),
          }),
        ),
      );
      const warm = transitionClientRevisionClaimOwnerV1({
        before: before.owner,
        current: unchangedClientTransition,
        changes: warmModules.map(({ file, module }) => ({
          path: file.path,
          moduleId: file.nf.id as `b3:${string}`,
          module,
        })),
      });
      for (const file of cold.project.files) {
        expect(clientRevisionClaimPartitionV1(warm, file.path)?.authorityBytes).toEqual(
          clientRevisionClaimPartitionV1(cold.owner, file.path)?.authorityBytes,
        );
      }
      expect(warm.artifactAuthorityId).toBe(cold.owner.artifactAuthorityId);
    }
  }, 120_000);

  it("warm source partitions replace body-derived server-call authority like a fresh cold emit", async () => {
    const ownerFor = async (main: string) => {
      const sources = Object.freeze([
        {
          path: "app/api.tsx",
          source:
            `export async function one(): Promise<string> { "use server"; return "one"; }\n` +
            `export async function two(): Promise<string> { "use server"; return "two"; }\n`,
        },
        { path: "app/main.tsx", source: main },
      ]);
      const derived = await deriveProject(sources, {
        routing: undefined,
        artifactPins: {
          programId: "program-body-authority",
          activationId: "activation-body-authority",
        },
      });
      if (derived.nativeServerReferences === undefined)
        throw new Error("server references missing");
      const project = Object.freeze({
        files: Object.freeze(
          derived.files.map((file) =>
            Object.freeze({
              path: file.path,
              nf: file.module.nf,
              imports: file.imports,
            }),
          ),
        ),
        autofixCount: derived.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: Object.freeze([]),
      });
      const manifest = await compileRevisionImage({
        project,
        projectId: "body-authority-successor",
        admittedServerReferences: derived.nativeServerReferences,
        ports: { publish: async () => ({ imageId: IMAGE_A }) },
      });
      const owner = clientRevisionClaimOwnerV1(manifest);
      if (owner === undefined) throw new Error("client owner missing");
      return { sources, project, owner };
    };
    const bothImports = `import { one, two } from "./api";\n`;
    const beforeBoth = await ownerFor(
      bothImports + `export function App() { return <div>{one()}{two()}</div>; }\n`,
    );
    const beforeOne = await ownerFor(
      bothImports + `export function App() { return <div>{one()}</div>; }\n`,
    );
    for (const [, before] of [
      ["remove", beforeBoth],
      ["switch", beforeOne],
    ] as const) {
      const cold = await ownerFor(
        bothImports + `export function App() { return <div>{two()}</div>; }\n`,
      );
      const file = cold.project.files.find((row) => row.path === "app/main.tsx")!;
      const warmModule = await compileClientRevisionClaimPartitionV1({
        before: before.owner,
        generatedOwners: "unchanged",
        entryOwner: "unchanged",
        file,
        currentAdmittedServerReferences: cold.owner.admittedServerReferences,
        currentCompilerFacts: currentClientFacts(
          cold.sources,
          cold.project,
          file,
          cold.owner.entry,
        ),
      });
      const coldModule = clientRevisionClaimPartitionV1(cold.owner, file.path)!;
      expect(warmModule.authorityBytes).toEqual(coldModule.authorityBytes);
      expect(warmModule.authorityId).toBe(coldModule.authorityId);
      // The source scope owns admitted export stubs. Its transport roster
      // changes with the caller even though its normalized source is identical.
      const api = cold.project.files.find((row) => row.path === "app/api.tsx")!;
      expect(api.nf.id).toBe(before.project.files.find((row) => row.path === api.path)!.nf.id);
      const warmApi = await compileClientRevisionClaimPartitionV1({
        before: before.owner,
        generatedOwners: "unchanged",
        entryOwner: "unchanged",
        file: api,
        currentAdmittedServerReferences: cold.owner.admittedServerReferences,
        currentCompilerFacts: currentClientFacts(cold.sources, cold.project, api, cold.owner.entry),
      });
      const warm = transitionClientRevisionClaimOwnerV1({
        before: before.owner,
        current: {
          ...unchangedClientTransition,
          server: {
            kind: "current",
            value: { admittedServerReferences: cold.owner.admittedServerReferences },
          },
        },
        changes: [
          { path: file.path, moduleId: file.nf.id as `b3:${string}`, module: warmModule },
          { path: api.path, moduleId: api.nf.id as `b3:${string}`, module: warmApi },
        ],
      });
      expect(clientRevisionClaimPartitionV1(warm, file.path)?.authorityId).toBe(
        coldModule.authorityId,
      );
      expect((await materializeClientRevisionClaimOwnerV1(warm)).bytes).toEqual(
        (await materializeClientRevisionClaimOwnerV1(cold.owner)).bytes,
      );
    }
  }, 120_000);

  it("an empty projectId is a coded ClientCompileError", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `export function App(props: {}) {
  return <div>root</div>;
}
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    let caught: unknown;
    try {
      await compileRevisionImage({
        project,
        projectId: "",
        ports: {
          publish: async () => ({ imageId: IMAGE_A }),
        },
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    expect(caught).not.toBeInstanceOf(RangeError);
    const err = caught as ClientCompileError;
    expect(err.code).toBe(CLIENT_COMPILE_CODE);
    expect(err.slot.length).toBeGreaterThan(0);
    expect(err.phase.length).toBeGreaterThan(0);
    expect(err.cause).toBeInstanceOf(RangeError);
  });

  it("a predecessor never creates pre-accept patch authority", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `export function App(props: {}) { return <div>v2</div>; }
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    let published: readonly EmittedModule[] = [];
    const manifest = await compileRevisionImage({
      project,
      projectId: "todo",
      predecessor: { imageId: IMAGE_A, project, changed: [ENTRY], departed: [] },
      ports: {
        publish: async (modules) => {
          published = modules;
          return { imageId: IMAGE_B };
        },
      },
    });

    expect(manifest.imageId).toBe(IMAGE_B);
    expect(manifest).not.toHaveProperty("predecessorImageId");
    expect(manifest).not.toHaveProperty("deltas");
    expect(manifest).not.toHaveProperty("sourceTarget");
    expect(manifest).not.toHaveProperty("applicationPlan");
    expect(published.map((module) => module.hash)).toEqual([
      manifest.cold.hash,
      manifest.library[0]!.hash,
    ]);
  }, 120_000);
  it("adding a foreign specifier changes the existing ecosystem bundle hash", async () => {
    const base = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `import { twMerge } from "tailwind-merge";
export function App(props: {}) { return <div class={twMerge("v1")}>v1</div>; }
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const next = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
export function App(props: {}) { return <div class={twMerge(clsx("v2"))}>v2</div>; }
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const first = await compileRevisionImage({
      project: base,
      projectId: "todo",
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      ports: { publish: async () => ({ imageId: IMAGE_A }) },
    });
    const second = await compileRevisionImage({
      project: next,
      projectId: "todo",
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      predecessor: {
        imageId: IMAGE_A,
        project: base,
        changed: [ENTRY],
        departed: [],
        ecosystemTouched: ["clsx", "tailwind-merge"],
      },
      ports: { publish: async () => ({ imageId: IMAGE_B }) },
    });
    expect(first).toBeDefined();
    expect(first!.library).toHaveLength(2);
    expect(second.library).toHaveLength(2);
    expect(second.library[1]!.hash).not.toBe(first!.library[1]!.hash);
    expect(second.ecosystemTouched).toEqual(["clsx", "tailwind-merge"]);
  }, 180_000);
});

describe("issued client module asset entries", () => {
  const debug = (hash: string) =>
    Object.freeze({
      kind: "source-map" as const,
      url: `/m/debug/${hash.slice(3)}.map`,
      hash,
      bytes: new Uint8Array(),
    });
  const moduleWith = (code: string, debugArtifacts?: readonly ReturnType<typeof debug>[]) => {
    const bytes = new TextEncoder().encode(code);
    const hash = hashCanonicalId("b3:", bytes);
    return {
      bytes,
      hash,
      url: `/m/${hash.replace(":", "-")}.js`,
      map: new Uint8Array(),
      ...(debugArtifacts === undefined ? {} : { debugArtifacts }),
    };
  };

  it("keeps the predecessor entry only while the module id and debug descriptors are unchanged", () => {
    const first = moduleWith("export const a = 1;\n", [
      debug(hashCanonicalId("b3:", Uint8Array.of(1))),
    ]);
    const prior = assetEntryFromClientModule(first);
    expect(issuedClientModuleEntry(prior, { ...first })).toBe(prior);
    // Same module id, new source-map descriptor: the entry is rebuilt.
    expect(
      issuedClientModuleEntry(prior, {
        ...first,
        debugArtifacts: [debug(hashCanonicalId("b3:", Uint8Array.of(2)))],
      }),
    ).toBeUndefined();
    expect(issuedClientModuleEntry(prior, { ...first, debugArtifacts: [] })).toBeUndefined();
    // Another module id: the entry is rebuilt.
    expect(
      issuedClientModuleEntry(prior, moduleWith("export const a = 2;\n", first.debugArtifacts)),
    ).toBeUndefined();
    expect(issuedClientModuleEntry(undefined, first)).toBeUndefined();
  });
});
