// Client arm: authored fixture → NF normalization → clientInputForRevision →
// emitRevision, then exact artifact-store publication at the product /m/b3-… URLs.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { Module } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { hashCanonicalId } from "@karst/crypto";
import { loadBackendOptions } from "./backend.mjs";
import { COMPILED_BY, validateClientCompilerProductionEvidence } from "./integration.mjs";
import { DIST, FIXTURES, FIXTURE_PATH, PKG, REPO } from "./paths.mjs";

function importLines(source) {
  return source.match(/^import\s+[^;]+;$/gm) ?? [];
}

// The parity fixture is deliberately untyped vehicle source. The installed checker
// checks extracted component witnesses that do not retain its file-level
// @ts-nocheck, so carry that existing intent onto each retained source line.
function checkerAdmittedFixtureSource(source) {
  const ignored = [
    'import { Button } from "karst/catalog";',
    "await { then:",
    "const optionalMember =",
    "const optionalIndex =",
    "const optionalCall =",
    "() => (groupedRecord?.branch).value",
    "setOptimisticItems(optimistic);",
    "setItems((xs) => [...xs, titleText]);",
    'setItems((xs) => ["inserted", ...xs]);',
    "revealTwoRelease()?.();",
    "revealOneRelease()?.();",
    "asyncRelease()?.();",
    "optimisticRelease()?.();",
  ];
  const typed = source
    .replace(
      "async function* stageAStreamRows() {",
      "function asAdmittedValue(value: any): any { return value; }\n\nasync function* stageAStreamRows() {",
    )
    .replace(
      "const [items, setItems] = createSignal([]);",
      "const [items, setItems] = createSignal<any>([]);",
    )
    .replace(
      "const [optimisticItems, setOptimisticItems] = createSignal([]);",
      "const [optimisticItems, setOptimisticItems] = createSignal<any>([]);",
    )
    .replace(
      "const [h4Release, setH4Release] = createSignal();",
      "const [h4Release, setH4Release] = createSignal<any>();",
    )
    .replace(
      "const [h5Reject, setH5Reject] = createSignal();",
      "const [h5Reject, setH5Reject] = createSignal<any>();",
    )
    .replace(
      "const [f2Release, setF2Release] = createSignal();",
      "const [f2Release, setF2Release] = createSignal<any>();",
    )
    .replace(
      "const stream = createMemo(() => stageAStreamRows());",
      "const stream = createMemo<any>(() => stageAStreamRows());",
    )
    .replace(
      "const otherStream = createMemo(() => stageAStreamRows());",
      "const otherStream = createMemo<any>(() => stageAStreamRows());",
    )
    .replace(
      'return { componentResult: "object" };',
      'return asAdmittedValue({ componentResult: "object" });',
    )
    .replace("return Promise.resolve(null);", "return asAdmittedValue(Promise.resolve(null));")
    // The checker needs these deliberately untyped fixture values marked as such,
    // but a runtime identity call adds a Solid scope owner and changes the
    // reactive graph under test. TypeScript assertions erase before emit.
    .replace("{row}</span>", "{row as any}</span>")
    .replace("{item}</li>", "{item as any}</li>")
    .replace("{value}</span>", "{value as any}</span>")
    .replaceAll("{retainedGetter()}</span>", "{retainedGetter() as any}</span>");
  return typed
    .split("\n")
    .map((line) =>
      ignored.some((fragment) => line.includes(fragment)) ? `// @ts-ignore\n${line}` : line,
    )
    .join("\n");
}

function canonicalSourceCompleteJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== "object")
    throw new TypeError("source-complete authority contains a noncanonical JSON value");
  if (value instanceof Uint8Array) return `{"bytes":[${[...value].join(",")}]}`;
  if (Array.isArray(value)) return `[${value.map(canonicalSourceCompleteJson).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalSourceCompleteJson(entry)}`)
    .join(",")}}`;
}

/** The linked deltas whose hash changed, as the patch loader selects them, and removed slots. */
function changedDeltas(beforeInput, before, afterInput, after) {
  const current = new Set(afterInput.declarations.map((declaration) => declaration.def));
  return {
    deltas: new Map([...after].filter(([slot, module]) => before.get(slot)?.hash !== module.hash)),
    removed: beforeInput.declarations
      .map((declaration) => declaration.def)
      .filter((slot) => !current.has(slot)),
  };
}

/** Writes a module at its URL path under `outDir`: `/m/` or, for a release module, `/m/r/`. */
function writeModule(outDir, mod) {
  const file = path.join(outDir, mod.url.slice(1));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(mod.bytes));
}

async function fixtureCompiler() {
  const projectRoot = mkdtempSync(path.join(tmpdir(), "karst-solid-installed-"));
  const packageRoot = path.join(projectRoot, "node_modules", "karst");
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    path.join(packageRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "karst",
        type: "module",
        exports: { "./catalog": "./catalog.js" },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    path.join(packageRoot, "catalog.js"),
    `export { Button } from ${JSON.stringify(
      path.join(REPO, "packages/catalog/src/solid/ui/button.tsx"),
    )};\n`,
  );
  const solidScope = path.join(projectRoot, "node_modules", "@solidjs");
  mkdirSync(solidScope, { recursive: true });
  symlinkSync(
    path.join(PKG, "node_modules", "@solidjs", "router"),
    path.join(solidScope, "router"),
    "dir",
  );

  const [{ frozenClientLibraryFixture, testEcosystemBundleBuilder }, revision, linked] =
    await Promise.all([
      import("../frozen-client-library-fixture.ts"),
      import("../../src/compile/emit-revision.ts"),
      import("../linked-deltas.ts"),
    ]);
  const library = await frozenClientLibraryFixture();
  const installedGraphIdentity = `b3:${"6".repeat(32)}`;
  const selectedSpecifiers = Object.freeze(["@solidjs/router", "karst/catalog"]);
  const installedEcosystemBuilder = testEcosystemBundleBuilder(projectRoot, installedGraphIdentity);
  const candidates = new Map();
  const ecosystem = Object.assign(
    async (options) => {
      const module = await installedEcosystemBuilder(options);
      const sortedRequestedSpecifiers = [...selectedSpecifiers];
      const candidateBytes = new TextEncoder().encode(
        canonicalSourceCompleteJson({
          domain: "ecosystem-candidate-v1",
          installedGraphIdentity,
          sortedRequestedSpecifiers,
          baseClientLibraryHash: options.libraryHash,
          ecosystemModuleHash: module.hash,
          ecosystemModuleUrl: module.url,
          bytesBase64: Buffer.from(module.bytes).toString("base64"),
          mapBase64: Buffer.from(module.map).toString("base64"),
        }),
      );
      candidates.set(
        module.hash,
        Object.freeze({
          revision: 1,
          ecosystemCandidateDigest: hashCanonicalId("b3:", candidateBytes),
          installedGraphIdentity,
          sortedRequestedSpecifiers: Object.freeze(sortedRequestedSpecifiers),
          baseClientLibraryHash: options.libraryHash,
          ecosystemModuleHash: module.hash,
          ecosystemModuleUrl: module.url,
        }),
      );
      return module;
    },
    {
      library,
      installedGraphIdentity,
      candidateFor: (_options, module) => candidates.get(module.hash),
    },
  );
  return {
    clientEcosystemBuilder: ecosystem,
    emitRevision: (input) => revision.emitRevision(input, ecosystem),
    linkedDeltas: (input, emit) => linked.linkedDeltas(input, emit),
    dispose: () => rmSync(projectRoot, { recursive: true, force: true }),
  };
}

function clientAsset(mod) {
  const bytes = Buffer.from(mod.bytes);
  return Object.freeze({
    path: mod.url.slice(1),
    contentType: "text/javascript",
    bytesBase64: bytes.toString("base64"),
    contentId: mod.hash,
  });
}

async function buildProductionDelivery({
  daemon,
  serverHost,
  projects,
  inputs,
  emits,
  deltasV2,
  accepted,
}) {
  const tenantId = "solid-differential-todo";
  const artifactRoot = mkdtempSync(path.join(tmpdir(), "karst-solid-differential-"));
  const store = new serverHost.FsArtifactStore(artifactRoot);
  const artifacts = [];
  const imageIds = [];
  const manifests = [];
  const publish = async (version, predecessor) => {
    const emit = emits[version];
    const input = inputs[version];
    const moduleAssets = [
      emit.library,
      ...(emit.ecosystem === undefined ? [] : [emit.ecosystem]),
      emit.cold,
      ...(predecessor === undefined ? [] : [...deltasV2.deltas.values()]),
    ];
    const assets = [...new Map(moduleAssets.map((mod) => [mod.url, clientAsset(mod)])).values()];
    const project = projects[version];
    if (project === undefined) throw new Error(`client compiler ${version} project is missing`);
    const artifact = await daemon.buildAcceptedProjectArtifact({
      project,
      admissionConfiguration: {
        defaultExecutor: { client: "esm", server: "esm" },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      tenantId,
      coordinate: { kind: "module", carrierPath: FIXTURE_PATH },
      assets,
    });
    const storeImageId = await store.publish(artifact);
    const manifest =
      predecessor === undefined
        ? coldRevisionManifest(input, emit, accepted[version])
        : successorRevisionManifest(input, emit, deltasV2, predecessor, accepted[version]);
    artifacts.push(artifact);
    imageIds.push(storeImageId);
    manifests.push(manifest);
    return { artifact, storeImageId, manifest };
  };

  const initial = await publish("v1", undefined);
  const initialEvidence = await validateClientCompilerProductionEvidence({
    stage: "initial",
    store,
    tenantId,
    compilerProjectId: accepted.v1.projectId,
    ...initial,
  });
  const successor = await publish("v2", initial.manifest);
  let compilerCorrespondenceRefusal = null;
  try {
    await validateClientCompilerProductionEvidence({
      stage: "successor",
      initialEvidence,
      store,
      tenantId,
      compilerProjectId: accepted.v2.projectId,
      ...successor,
      manifest: {
        ...successor.manifest,
        predecessorImageId: successor.manifest.imageId,
      },
    });
  } catch (error) {
    compilerCorrespondenceRefusal = error instanceof Error ? error.message : String(error);
  }
  if (
    compilerCorrespondenceRefusal !==
    "production evidence refused: successor predecessor is not the initial image"
  ) {
    throw new Error(
      `client compiler correspondence mutation did not refuse exactly: ${String(compilerCorrespondenceRefusal)}`,
    );
  }
  const compilerEvidence = await validateClientCompilerProductionEvidence({
    stage: "successor",
    initialEvidence,
    store,
    tenantId,
    compilerProjectId: accepted.v2.projectId,
    ...successor,
  });
  return {
    artifactRoot,
    tenantId,
    artifacts,
    imageIds,
    manifests,
    compilerEvidence,
    compilerCorrespondenceMutation: Object.freeze({
      refused: true,
      reason: compilerCorrespondenceRefusal,
    }),
    compilerRoute: {
      compiledBy: COMPILED_BY.clientCompiler,
    },
  };
}

function revisionManifest(input, emit, accepted) {
  return {
    compilerExecutionId: accepted.compilerExecutionId,
    imageId: accepted.compilerExecutionId,
    projectId: accepted.projectId,
    library: [
      { url: emit.library.url, hash: emit.library.hash },
      ...(emit.ecosystem === undefined
        ? []
        : [{ url: emit.ecosystem.url, hash: emit.ecosystem.hash }]),
    ],
    cold: { url: emit.cold.url, hash: emit.cold.hash },
    entry: input.entry,
    ecosystemTouched: [...emit.ecosystemTouched],
    sourceTarget: accepted.sourceTarget,
    applicationPlan: accepted.applicationPlan,
    signalPlan: accepted.signalPlan,
    ...(accepted.serverIdentities === undefined
      ? {}
      : { serverIdentities: accepted.serverIdentities }),
  };
}

/**
 * The revision manifest has no `executor`, and `bootOnce`
 * refuses a frame that carries it, so the COLD form no longer adds it either. Kept
 * as a named wrapper rather than inlined: the cold and patch forms differing was
 * the whole reason this existed, and a future divergence should land here.
 */
function coldRevisionManifest(input, emit, accepted) {
  return revisionManifest(input, emit, accepted);
}

function successorRevisionManifest(input, emit, deltas, predecessor, accepted) {
  return {
    ...revisionManifest(input, emit, accepted),
    predecessorImageId: predecessor.imageId,
    deltas: [...deltas.deltas.entries()].map(([slot, module]) => ({
      slot,
      url: module.url,
      hash: module.hash,
    })),
    removed: [...deltas.removed],
  };
}

export async function buildClient() {
  const options = await loadBackendOptions();
  const sources = Object.fromEntries(
    Object.entries(FIXTURES).map(([version, fixture]) => [
      version,
      checkerAdmittedFixtureSource(readFileSync(fixture, "utf8")),
    ]),
  );

  const prev = process.cwd();
  const previousNodePath = process.env.NODE_PATH;
  process.env.NODE_PATH = [path.join(REPO, "node_modules/.pnpm/node_modules"), previousNodePath]
    .filter(Boolean)
    .join(path.delimiter);
  Module._initPaths();
  // The runtime environment `solidForkChildEnvironment` gives the test's child, so a direct run
  // (`write-leave-set.mjs`, `gate.mjs --json`) resolves Solid to source rather than declarations.
  process.env.TSX_TSCONFIG_PATH ??= path.join(PKG, "tsconfig.runtime.json");
  await import(
    pathToFileURL(path.join(REPO, "packages/solid-kernel/test/runtime-globals.mjs")).href
  );
  await import("tsx/esm");
  let disposeCompiler = () => undefined;
  process.chdir(PKG);
  try {
    const nf = await import("@karst/nf-transform");
    const daemon = await import(
      pathToFileURL(path.join(REPO, "packages/authoring/src/index.ts")).href
    );
    const serverHost = await import(
      pathToFileURL(path.join(REPO, "packages/app-host/src/index.ts")).href
    );
    const { deriveAuthenticatedAuthoredSiteRoster } = await import(
      pathToFileURL(path.join(REPO, "packages/authoring/src/authored-site-occurrences.ts")).href
    );
    const { admittedNativeClientInput } = await import(
      pathToFileURL(path.join(REPO, "packages/authoring/src/client-revision-core.ts")).href
    );
    const { serverOperationProgramIdV1 } = await import(
      pathToFileURL(path.join(REPO, "packages/authoring/src/server-operation-artifact.ts")).href
    );
    await import("../../src/index.ts");
    const { acceptDifferentialClientRevisions, DIFFERENTIAL_ACCEPTED_PROJECT_ID } =
      await import("./accepted-project-seam.ts");
    const compiler = await fixtureCompiler();
    disposeCompiler = compiler.dispose;

    const catalog = daemon.SolidCatalogSurface.open();
    const vehicle = {
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([
        [catalog.packageSpecifier, new Set([...catalog.componentNames, ...catalog.utilityNames])],
      ]),
      solidCatalogMembership: {
        packageSpecifier: catalog.packageSpecifier,
        componentNames: catalog.componentNames,
      },
    };
    const inputs = {};
    const emits = {};
    const projects = {};
    const normalizedProjects = {};
    const activationId = hashCanonicalId(
      "b3:",
      new TextEncoder().encode("solid-differential-todo:activation"),
    );
    for (const [version, source] of Object.entries(sources)) {
      const files = [{ path: FIXTURE_PATH, source }];
      const [coldProject, normalized] = await Promise.all([
        daemon.deriveProject(files, vehicle),
        nf.normalizeProjectModules(files, vehicle),
      ]);
      const project = await daemon.deriveProject(files, {
        ...vehicle,
        artifactPins: {
          programId: serverOperationProgramIdV1(coldProject),
          activationId,
        },
      });
      projects[version] = project;
      normalizedProjects[version] = normalized;
    }
    const accepted = await acceptDifferentialClientRevisions({
      sources,
      clientEcosystemBuilder: compiler.clientEcosystemBuilder,
      cache: {
        path: path.join(DIST, "accepted-project-evidence.v3.json"),
        writeProducer: String(process.pid),
        ...(process.env.KARST_DIFFERENTIAL_ACCEPTED_CACHE_PRODUCER === undefined
          ? {}
          : { readProducer: process.env.KARST_DIFFERENTIAL_ACCEPTED_CACHE_PRODUCER }),
      },
    });
    for (const version of Object.keys(sources)) {
      const { revision: input } = await admittedNativeClientInput({
        project: normalizedProjects[version],
        authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
          projects[version],
          accepted[version].sourceTarget.head,
        ),
        projectId: DIFFERENTIAL_ACCEPTED_PROJECT_ID,
        preferredModule: FIXTURE_PATH,
        admittedServerReferences: projects[version].nativeServerReferences,
        nativeSolidDataProjection: projects[version].nativeSolidDataCompileWitness,
        nativeRouterActions: projects[version].nativeRouterActions,
      });
      inputs[version] = input;
      emits[version] = await compiler.emitRevision(input);
    }
    const linkedDeltas = {};
    for (const version of Object.keys(sources))
      linkedDeltas[version] = await compiler.linkedDeltas(inputs[version], emits[version]);
    const deltasV2 = changedDeltas(inputs.v1, linkedDeltas.v1, inputs.v2, linkedDeltas.v2);
    const deltasV3 = changedDeltas(inputs.v2, linkedDeltas.v2, inputs.v3, linkedDeltas.v3);
    for (const version of Object.keys(sources)) {
      if (
        accepted[version].client.cold.hash !== emits[version].cold.hash ||
        !Buffer.from(accepted[version].client.cold.bytes).equals(
          Buffer.from(emits[version].cold.bytes),
        )
      ) {
        throw new Error(
          `accepted ${version} client differs from the direct compiler publication: ` +
            `${accepted[version].client.cold.hash} !== ${emits[version].cold.hash}`,
        );
      }
    }
    const outDir = path.join(DIST, "client");
    mkdirSync(path.join(outDir, "m"), { recursive: true });

    for (const emit of Object.values(emits)) {
      writeModule(outDir, emit.cold);
      writeModule(outDir, emit.library);
      if (emit.ecosystem !== undefined) writeModule(outDir, emit.ecosystem);
    }
    for (const output of [deltasV2, deltasV3]) {
      for (const mod of output.deltas.values()) writeModule(outDir, mod);
    }

    const manifestV1 = coldRevisionManifest(inputs.v1, emits.v1, accepted.v1);
    const manifestV2 = successorRevisionManifest(
      inputs.v2,
      emits.v2,
      deltasV2,
      manifestV1,
      accepted.v2,
    );
    const manifestV3 = successorRevisionManifest(
      inputs.v3,
      emits.v3,
      deltasV3,
      manifestV2,
      accepted.v3,
    );
    const [changedTask] = deltasV2.deltas.entries();
    if (deltasV2.deltas.size !== 1 || changedTask === undefined) {
      throw new Error(`v2 compiler emitted ${deltasV2.deltas.size} deltas, expected TaskList only`);
    }
    const baseDelta = changedTask[1];
    if (baseDelta === undefined) {
      throw new Error(`v2 TaskList delta missing: ${changedTask.slot}`);
    }

    const siteCount = [...emits.v1.sites.values()].reduce(
      (n, table) => n + Object.keys(table).length,
      0,
    );
    const importsStable = Object.values(sources).every(
      (source) => JSON.stringify(importLines(source)) === JSON.stringify(importLines(sources.v1)),
    );
    const revealRewriteFree = [baseDelta, ...deltasV3.deltas.values()].every(
      (mod) => !/\blatest\s*\(/.test(new TextDecoder().decode(mod.bytes)),
    );
    const production = await buildProductionDelivery({
      daemon,
      serverHost,
      sources,
      vehicle,
      projects,
      inputs,
      emits,
      deltasV2,
      accepted,
    });

    writeFileSync(
      path.join(outDir, "manifest.json"),
      `${JSON.stringify({ v1: manifestV1, v2: manifestV2, v3: manifestV3 }, null, 2)}\n`,
    );

    return {
      arm: "client",
      options,
      manifest: manifestV1,
      manifests: { v1: manifestV1, v2: manifestV2, v3: manifestV3 },
      emits,
      deltas: { v2: deltasV2, v3: deltasV3 },
      unclaimed: {
        manifest: manifestV2,
      },
      sites: siteCount,
      outDir,
      importsStable,
      revealRewriteFree,
      delivery: {
        compilerRoute: production.compilerRoute,
        clientRevision: {
          imageId: manifestV1.imageId,
          projectId: manifestV1.projectId,
        },
        production,
      },
    };
  } finally {
    disposeCompiler();
    process.chdir(prev);
    if (previousNodePath === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = previousNodePath;
    Module._initPaths();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const built = await buildClient();
  process.stdout.write(
    `${JSON.stringify({ entry: built.manifest.entry, cold: built.manifest.cold.url, sites: built.sites }, null, 2)}\n`,
  );
}
