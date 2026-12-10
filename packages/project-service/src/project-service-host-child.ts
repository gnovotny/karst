import { constants } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ChildChannels, ProcessIdentity, ProcessIdentityRecord } from "@karst/os";
import { createNodeChildChannels, nodeOwnedDirectory, nodeProcessIdentity } from "@karst/os/node";
import {
  runProjectServiceHostChild,
  type ProjectServiceHostChildAttachedDatabase,
  type ProjectServiceHostChildCheckpoint,
  type ProjectServiceHostChildDatabaseBinding,
  type ProjectServiceHostBootEnvelopeV3,
  type ProjectServiceHostSuccessorV1,
} from "@karst/app-host/project-service-child";
import {
  admitProjectServiceHostChild,
  PROJECT_SERVICE_HOST_CHILD_CHANNELS,
  projectServiceHostChildCheckpoint,
  writeProjectServiceHostChildReadiness,
} from "@karst/app-host/project-service-child-channels";
import {
  acceptedServerArtifactPieceSource,
  decodeAcceptedServerArtifact,
  entityContentIdsFromArtifact,
} from "@karst/app-host/publication";
import { produceModuleRuntimeGroups, validateAnonymousPerimeterConfig } from "@karst/app-host";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import { hashContentBytes } from "@karst/crypto";
import type { ProductionHostActivationInput } from "./production-host-activation.js";
import { canonicalDigest } from "./atomic-store.js";
import {
  ownBorrowedPgliteBinding,
  ownBorrowedSqliteBinding,
  ownManifestedPgliteRuntime,
  type BorrowedSqliteBrowserStoreBindingV1,
  type BorrowedSqliteFileBindingV1,
} from "./pglite-runtime-manifest.js";
import { storageStatementReadClient } from "@karst/app-host/pglite-database";
import { connectBorrowedPGlite, connectBorrowedSqliteStore } from "./pglite-transport.js";
import { localProcessChildFailure } from "./local-process-readiness-channel.js";

async function openApplicationDatabase(
  envelope: ProjectServiceHostBootEnvelopeV3,
  tenantId: string,
  activationInput: ProductionHostActivationInput,
) {
  const manifest = ownManifestedPgliteRuntime(envelope.runtimeManifest);
  if (
    manifest.manifestDigest !== envelope.manifestDigest ||
    manifest.token !== envelope.token ||
    manifest.generation !== envelope.generation ||
    manifest.acceptedVersionId !== envelope.versionId
  ) {
    throw new TypeError("project-service runtime manifest differs from authenticated launch");
  }
  if (
    (manifest.managedDatabase === undefined) !== (envelope.database === undefined) ||
    (manifest.managedDatabase !== undefined &&
      envelope.database !== undefined &&
      (manifest.managedDatabase.projectInstanceId !== envelope.database.projectInstanceId ||
        manifest.managedDatabase.resourceManifestDigest !==
          envelope.database.resourceManifestDigest ||
        manifest.managedDatabase.host !== envelope.database.host ||
        manifest.managedDatabase.port !== envelope.database.port ||
        manifest.managedDatabase.user !== envelope.database.user ||
        manifest.managedDatabase.database !== envelope.database.database))
  ) {
    throw new TypeError("project-service managed database differs from authenticated launch");
  }
  if (
    (manifest.pglite === undefined) !== (envelope.pglite === undefined) ||
    (manifest.pglite !== undefined &&
      envelope.pglite !== undefined &&
      (manifest.pglite.kind !== envelope.pglite.kind ||
        manifest.pglite.resourceManifestDigest !== envelope.pglite.resourceManifestDigest ||
        manifest.pglite.socketPath !== envelope.pglite.socketPath ||
        manifest.pglite.storeName !== envelope.pglite.storeName ||
        manifest.pglite.binding.revision !== envelope.pglite.binding.revision ||
        manifest.pglite.binding.projectInstanceId !== envelope.pglite.binding.projectInstanceId ||
        manifest.pglite.binding.incarnation !== envelope.pglite.binding.incarnation ||
        manifest.pglite.binding.token !== envelope.pglite.binding.token ||
        manifest.pglite.binding.manifestDigest !== envelope.pglite.binding.manifestDigest))
  ) {
    throw new TypeError("project-service PGlite database differs from authenticated launch");
  }
  if (canonicalDigest(manifest.sqlite ?? null) !== canonicalDigest(envelope.sqlite ?? null)) {
    throw new TypeError("project-service SQLite database differs from authenticated launch");
  }
  let priorEntities;
  if (manifest.predecessor === undefined) {
    if (envelope.priorArtifact !== undefined) {
      throw new TypeError("project-service launch carries an unmanifested prior artifact");
    }
  } else {
    const prior = envelope.priorArtifact;
    if (prior === undefined || prior.digest !== manifest.predecessor.artifactDigest) {
      throw new TypeError("project-service prior artifact differs from the runtime manifest");
    }
    const bytes = Buffer.from(prior.contentBase64, "base64");
    if ((await hashContentBytes(bytes)) !== prior.digest) {
      throw new TypeError("project-service prior artifact digest mismatch");
    }
    const artifact = decodeAcceptedServerArtifact(
      bytes,
      acceptedServerArtifactPieceSource(
        Object.entries(prior.piecesBase64).map(([id, base64]) => ({
          id,
          bytes: Buffer.from(base64, "base64"),
        })),
      ),
    );
    if (artifact.v !== manifest.predecessor.acceptedVersionId || artifact.tenantId !== tenantId) {
      throw new TypeError("project-service prior artifact version mismatch");
    }
    const expected = activationInput.expectedPriorActivation;
    if (
      expected === undefined ||
      expected.shapes === undefined ||
      expected.moduleId !== manifest.predecessor.acceptedVersionId
    ) {
      throw new TypeError("project-service prior activation differs from the runtime manifest");
    }
    const contentIds = entityContentIdsFromArtifact(artifact);
    const shapes = [...expected.shapes].sort((left, right) =>
      left.entity.localeCompare(right.entity),
    );
    if (
      contentIds.size !== shapes.length ||
      shapes.some((shape) => contentIds.get(shape.entity) !== shape.contentId)
    ) {
      throw new TypeError("project-service prior shape identities differ from the prior artifact");
    }
    priorEntities = artifact.entities ?? Object.freeze([]);
  }
  if (manifest.sqlite !== undefined) {
    const opened =
      manifest.sqlite.kind === "sqlite-browser-store"
        ? await openBrowserSqliteStore(manifest.sqlite)
        : await openSqliteFile(manifest.sqlite);
    return Object.freeze({
      port: opened.port,
      close: async () => opened.close(),
      operationJournalDatabase: opened.hostPort,
      storageDatabase: opened.hostPort,
      storageReadClient: storageStatementReadClient(opened.hostPort),
      databaseEngine: "sqlite",
      anonymousPerimeter: projectServiceAnonymousPerimeter(envelope, tenantId),
      ...(priorEntities === undefined ? {} : { priorEntities }),
    });
  }
  if (manifest.pglite === undefined) {
    if (envelope.database === undefined) {
      if (envelope.priorArtifact !== undefined || manifest.predecessor !== undefined) {
        throw new TypeError("source-only launch carries predecessor material");
      }
      return undefined;
    }
    return Object.freeze({
      close: async () => undefined,
      anonymousPerimeter: projectServiceAnonymousPerimeter(envelope, tenantId),
      ...(priorEntities === undefined ? {} : { priorEntities }),
    });
  }
  // The child runs at the project root. Retain the portable manifest spelling,
  // but pass the compact absolute address to the native Unix socket API.
  const opened = await connectBorrowedPGlite({
    ...manifest.pglite,
    socketPath: resolve(manifest.pglite.socketPath),
  });
  return Object.freeze({
    port: opened.port,
    close: opened.close,
    operationJournalDatabase: opened.hostPort,
    storageDatabase: opened.hostPort,
    storageReadClient: storageStatementReadClient(opened.hostPort),
    anonymousPerimeter: projectServiceAnonymousPerimeter(envelope, tenantId),
    ...(priorEntities === undefined ? {} : { priorEntities }),
  });
}

/**
 * The database a host launched without one attaches: the SQLite file, lazily (no file until the
 * first write), or the running native PGlite worker. A browser store is never attached.
 */
async function attachApplicationDatabase(
  binding: ProjectServiceHostChildDatabaseBinding,
  envelope: ProjectServiceHostBootEnvelopeV3,
  tenantId: string,
): Promise<ProjectServiceHostChildAttachedDatabase> {
  // Before anything opens: a refused perimeter leaves nothing to close.
  const anonymousPerimeter = projectServiceAnonymousPerimeter(envelope, tenantId);
  if (binding.sqlite !== undefined) {
    const sqlite = ownBorrowedSqliteBinding(binding.sqlite);
    if (sqlite.kind !== "sqlite-file")
      throw new TypeError("a browser SQLite store is not attached to a running host");
    const opened = await openSqliteFile(sqlite, true);
    return Object.freeze({
      port: opened.port,
      close: async () => opened.close(),
      operationJournalDatabase: opened.hostPort,
      storageDatabase: opened.hostPort,
      storageReadClient: storageStatementReadClient(opened.hostPort),
      databaseEngine: "sqlite",
      anonymousPerimeter,
    });
  }
  const pglite = ownBorrowedPgliteBinding(binding.pglite);
  if (pglite.storeName !== undefined)
    throw new TypeError("a browser PGlite store is not attached to a running host");
  const opened = await connectBorrowedPGlite({ ...pglite, socketPath: resolve(pglite.socketPath) });
  return Object.freeze({
    port: opened.port,
    close: opened.close,
    operationJournalDatabase: opened.hostPort,
    storageDatabase: opened.hostPort,
    storageReadClient: storageStatementReadClient(opened.hostPort),
    anonymousPerimeter,
  });
}

/** This process opens the file; `lazy`, an absent file is created only by the first write. */
async function openSqliteFile(binding: BorrowedSqliteFileBindingV1, lazy = false) {
  const { openSqliteDatabaseSource, SQLITE_BOOT_DDL } =
    await import("@karst/app-host/sqlite-database");
  return openSqliteDatabaseSource({
    path: resolve(binding.path),
    projectInstanceId: binding.projectInstanceId,
    bootDdl: SQLITE_BOOT_DDL,
    ...(lazy ? { lazy: true } : {}),
  });
}

/**
 * The store's Worker holds the only connection, so this process is a client over the frame transport.
 * The planner and physical engine still run here, and `explicit-browser` follows the profile.
 */
async function openBrowserSqliteStore(binding: BorrowedSqliteBrowserStoreBindingV1) {
  const { installBrowserSqlitePhysicalEngine } =
    await import("@karst/app-host/sqlite-browser-database");
  await installBrowserSqlitePhysicalEngine();
  return connectBorrowedSqliteStore({
    socketPath: resolve(binding.socketPath),
    binding: binding.worker,
  });
}

function projectServiceAnonymousPerimeter(
  envelope: ProjectServiceHostBootEnvelopeV3,
  tenantId: string,
) {
  const origin = `http://${envelope.host}:${envelope.port}`;
  const perimeter = validateAnonymousPerimeterConfig(
    {
      localAppId: `local-app:${tenantId}`,
      bindAddress: envelope.host,
      advertisedBaseUrl: origin,
      origin,
      cors: "none",
      zeroVehicle: "none",
    },
    { tenantId },
  );
  if ("refusal" in perimeter) throw new TypeError(perimeter.refusal.message);
  return perimeter.ok;
}

/**
 * This process's identity from the provider. Unavailable or malformed identity refuses with the
 * same text either way: the parent cannot prove a launch owner it cannot read.
 */
function launchOwnerIdentity(processIdentity: ProcessIdentity): ProcessIdentityRecord {
  let identity: ProcessIdentityRecord | null;
  try {
    identity = processIdentity.self();
  } catch (error) {
    if (error instanceof TypeError) {
      throw new TypeError("project-service child process identity is malformed", { cause: error });
    }
    throw error;
  }
  if (identity === null) throw new TypeError("project-service child process identity is malformed");
  return identity;
}

/** Publishes `launch-owner.json` next to the pid record. Exported for the byte-format proof. */
export async function publishLaunchOwner(
  argv: readonly string[],
  processIdentity: ProcessIdentity = nodeProcessIdentity,
): Promise<string> {
  const [marker, payloadPath, pidPath, token, manifestDigest, versionId, generationText] = argv;
  if (
    marker !== "--project-service-child" ||
    payloadPath === undefined ||
    pidPath === undefined ||
    token === undefined ||
    manifestDigest === undefined ||
    versionId === undefined ||
    !Number.isSafeInteger(Number(generationText))
  ) {
    throw new TypeError("project-service child launch identity is invalid");
  }
  const identity = launchOwnerIdentity(processIdentity);
  const launchOwnerPath = join(dirname(pidPath), "launch-owner.json");
  const directory = await nodeOwnedDirectory.openPath(
    dirname(launchOwnerPath),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(launchOwnerPath),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(
        `${JSON.stringify({
          revision: 1,
          token,
          manifestDigest,
          versionId,
          generation: Number(generationText),
          processId: identity.processId,
          startTime: identity.startTime,
          executable: {
            path: identity.executable.path,
            identity: {
              dev: identity.executable.identity.dev,
              ino: identity.executable.identity.ino,
              mode: identity.executable.identity.mode,
            },
          },
        })}\n`,
      );
      await file.sync();
    } finally {
      await file.close();
    }
    await directory.sync();
  } finally {
    await directory.close();
  }
  return token;
}

async function passLaunchFence(
  argv: readonly string[],
  dependencies: ProjectServiceHostChildDependencies,
): Promise<() => void> {
  const token = await publishLaunchOwner(argv, dependencies.processIdentity);
  return admitProjectServiceHostChild(dependencies.channels, token, dependencies.terminateSelf);
}

function lifecycleCheckpoint(
  argv: readonly string[],
  channels: ChildChannels,
  processId: number,
): (
  point: ProjectServiceHostChildCheckpoint,
  envelope: ProjectServiceHostBootEnvelopeV3 | ProjectServiceHostSuccessorV1,
) => Promise<void> {
  const [, , , launchToken] = argv;
  return async (point, envelope) => {
    if (envelope.token !== launchToken) {
      throw new TypeError("project-service checkpoint crosses the authenticated host token");
    }
    projectServiceHostChildCheckpoint(channels, {
      point,
      token: envelope.token,
      manifestDigest: envelope.manifestDigest,
      versionId: envelope.versionId,
      generation: envelope.generation,
      processId,
    });
  };
}

function childLaunchIdentity(argv: readonly string[], processId: number) {
  const [, , , token, manifestDigest, versionId, generationText] = argv;
  const generation = Number(generationText);
  if (
    token === undefined ||
    manifestDigest === undefined ||
    versionId === undefined ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    throw new TypeError("project-service child launch identity is invalid");
  }
  return Object.freeze({
    token,
    processId,
    generation,
    manifestDigest,
    versionId,
  });
}

export interface ProjectServiceHostChildDependencies {
  readonly processIdentity: ProcessIdentity;
  readonly channels: ChildChannels;
  /** Selected child runtime's self-termination action after parent loss. */
  readonly terminateSelf: () => void;
}

export async function run(
  argv: readonly string[],
  dependencies: ProjectServiceHostChildDependencies = {
    processIdentity: nodeProcessIdentity,
    channels: createNodeChildChannels(PROJECT_SERVICE_HOST_CHILD_CHANNELS),
    terminateSelf: () => process.kill(process.pid, "SIGTERM"),
  },
): Promise<void> {
  const launchIdentity = childLaunchIdentity(
    argv,
    launchOwnerIdentity(dependencies.processIdentity).processId,
  );
  const closeLifeline = await passLaunchFence(argv, dependencies);
  try {
    return await runProjectServiceHostChild(argv, {
      channels: dependencies.channels,
      processIdentity: dependencies.processIdentity,
      openApplicationDatabase,
      attachApplicationDatabase,
      checkpoint: lifecycleCheckpoint(argv, dependencies.channels, launchIdentity.processId),
    });
  } catch (error) {
    try {
      writeProjectServiceHostChildReadiness(
        dependencies.channels,
        localProcessChildFailure(launchIdentity, error),
      );
    } catch {
      // The parent may already have closed the channel. Stderr remains the
      // fallback for failures that cannot be authenticated on the readiness channel.
    }
    // A failed boot has no server signal handler left to own this descriptor.
    // Closing it removes the last event-loop resource after the child
    // composition has closed any database/server resources it opened.
    closeLifeline();
    throw error;
  }
}

/**
 * The runtime producer mode of release assembly, source-runtime preparation, the project-service
 * test fixture and the browser image build (browser-runtime `image.ts`):
 * `--project-service-child --produce-module-runtime <root>`. The leading marker keeps the bundled
 * app-host entry from starting a standalone host; a launched child's next argument is a path.
 */
export const MODULE_RUNTIME_PRODUCER_FLAG = "--produce-module-runtime";

/**
 * Write the module executor's runtime groups under `root` as this release's host would build them,
 * so a host copies them instead of building them per generation: with a selected browser profile,
 * on the image's own bundler in the browser host's context mode; otherwise on native esbuild in the
 * Node host's.
 */
export async function produceModuleRuntime(root: string | undefined): Promise<void> {
  if (root === undefined) throw new TypeError("module runtime production requires an output root");
  const profile = readValidatedBrowserRuntimeProfile();
  if (profile === undefined) {
    const { build } = await import("esbuild");
    await produceModuleRuntimeGroups(build, root, "node-async-local");
    return;
  }
  const { createBrowserBundlerProvider } = await import("@karst/browser-runtime/providers");
  const bundler = await createBrowserBundlerProvider(profile);
  try {
    await produceModuleRuntimeGroups(bundler.bundlerProvider.build, root, "explicit-browser");
  } finally {
    bundler.close();
  }
}

/**
 * The release library producer of the browser image build (browser-runtime `image.ts`):
 * `--project-service-child --produce-release-library <karst package root> <out>`.
 */
export const RELEASE_LIBRARY_PRODUCER_FLAG = "--produce-release-library";

/**
 * Write every module this release serves under `RELEASE_MODULE_PREFIX` as `<out>/b3-<hex>.js`: the
 * base library (`frozen/client-library.json`) and every module of the shipped partition, through
 * the release's own decode, so the lazy resolver, the Router bundle and the generated Lucide modules
 * are included. Each module's bytes are hashed against its URL: decoding hashes nothing, and a host
 * serves these files as immutable.
 *
 * Beside them it writes `BROWSER_PAGE_VIEW_BINDINGS_FILE`, what the launcher view binds to
 * (browser-runtime `page-view-build.ts`, which removes the file): the base library's URL, the
 * `karst/catalog` root's URL, and the frozen shell manifest's UI stylesheet and shell stylesheet
 * paths.
 */
export async function produceReleaseLibrary(
  packageRoot: string | undefined,
  out: string | undefined,
): Promise<void> {
  if (packageRoot === undefined || out === undefined)
    throw new TypeError("release library production requires a package root and an output root");
  const [
    { decodeLibraryPartition, libraryPartitionSpecifierUrls },
    { SHIPPED_LIBRARY_PARTITION_PATH },
    fs,
    atlas,
    crypto,
    { PROJECT_SHELL_ASSET_MANIFEST_FILE, ownProjectShellAssetManifestV5 },
    { BROWSER_PAGE_VIEW_BINDINGS_FILE },
  ] = await Promise.all([
    import("@karst/client-compiler/library-partition"),
    import("./library-partition-store.js"),
    import("node:fs/promises"),
    import("@karst/atlas"),
    import("@karst/crypto"),
    import("@karst/browser-shell/project-browser-protocol"),
    import("@karst/os/browser-layout"),
  ]);
  const partition = decodeLibraryPartition(
    await fs.readFile(join(packageRoot, SHIPPED_LIBRARY_PARTITION_PATH)),
  );
  const library = JSON.parse(
    await fs.readFile(join(packageRoot, "frozen/client-library.json"), "utf8"),
  ) as { url: string; hash: string; bytesBase64: string };
  if (library.url !== partition.library.url || library.hash !== partition.library.hash)
    throw new TypeError("the shipped library partition links a different base library");
  const modules: { url: string; hash: string; bytes: Uint8Array }[] = [
    { url: library.url, hash: library.hash, bytes: Buffer.from(library.bytesBase64, "base64") },
    partition.resolver,
    ...(partition.router === undefined ? [] : [partition.router]),
    ...partition.modules.values(),
  ];
  await fs.mkdir(out, { recursive: true });
  for (const module of modules) {
    if (
      module.url !== atlas.releaseModuleUrl(module.hash) ||
      crypto.hashCanonicalId("b3:", module.bytes) !== module.hash
    )
      throw new TypeError(`release library module ${module.url} differs from its content identity`);
    await fs.writeFile(
      join(out, module.url.slice(atlas.RELEASE_MODULE_PREFIX.length)),
      module.bytes,
    );
  }
  const catalog = libraryPartitionSpecifierUrls(partition).get("karst/catalog");
  if (catalog === undefined)
    throw new TypeError("the shipped library partition has no karst/catalog root");
  const shell = ownProjectShellAssetManifestV5(
    JSON.parse(
      await fs.readFile(
        join(packageRoot, "frozen/project-browser", PROJECT_SHELL_ASSET_MANIFEST_FILE),
        "utf8",
      ),
    ),
  );
  await fs.writeFile(
    join(out, BROWSER_PAGE_VIEW_BINDINGS_FILE),
    JSON.stringify({
      base: library.url,
      catalog,
      stylesheets: [shell.uiStylesheet.path, shell.stylesheet.path],
    }),
  );
}

/**
 * The shell asset producer of the browser image build (browser-runtime `image.ts`):
 * `--project-service-child --produce-shell-assets <karst package root> <out>`.
 */
export const SHELL_ASSET_PRODUCER_FLAG = "--produce-shell-assets";

/**
 * Write every member of this release's frozen shell asset manifest as `<out>/<file>`, the manifest's
 * own file name (`project.<hex>.<extension>`). Each file's bytes are hashed against its content id: a
 * host serves these files as immutable at the member's `path`.
 */
export async function produceShellAssets(
  packageRoot: string | undefined,
  out: string | undefined,
): Promise<void> {
  if (packageRoot === undefined || out === undefined)
    throw new TypeError("shell asset production requires a package root and an output root");
  const [{ PROJECT_SHELL_ASSET_MANIFEST_FILE }, { projectShellAssetsFromBytes }, fs] =
    await Promise.all([
      import("@karst/browser-shell/project-browser-protocol"),
      import("@karst/browser-shell/project-shell-assets"),
      import("node:fs/promises"),
    ]);
  const frozen = join(packageRoot, "frozen/project-browser");
  // The shell hashes every member against its manifest entry.
  const shell = await projectShellAssetsFromBytes(
    await fs.readFile(join(frozen, PROJECT_SHELL_ASSET_MANIFEST_FILE)),
    (file) => fs.readFile(join(frozen, file)),
  );
  const { revision: _, ...members } = shell.manifest;
  await fs.mkdir(out, { recursive: true });
  for (const asset of Object.values(members))
    await fs.writeFile(join(out, asset.file), shell.read(asset.path)!.bytes);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  (argv[1] === MODULE_RUNTIME_PRODUCER_FLAG
    ? produceModuleRuntime(argv[2])
    : argv[1] === RELEASE_LIBRARY_PRODUCER_FLAG
      ? produceReleaseLibrary(argv[2], argv[3])
      : argv[1] === SHELL_ASSET_PRODUCER_FLAG
        ? produceShellAssets(argv[2], argv[3])
        : run(argv)
  ).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "project-service host child refused");
    process.exitCode = 1;
  });
}
