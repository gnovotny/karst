#!/usr/bin/env node
// First: under `start --watch` this module's load hook must see every module the service loads.
import { reportPrepared, reportReady, watchChild, watchPiTurns } from "./source-watch/child.mjs";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { register } from "tsx/esm/api";

/** Exports `linkSourceRuntimePackages`, which a source start loads under its lease. */
const SOURCE_PACKAGES_MODULE = new URL(
  "../packages/karst/scripts/source-project-packages.mjs",
  import.meta.url,
).href;

// V8 code caches of the modules tsx transforms, as `enableReleaseCompileCache` (packages/cli/src/
// bin.ts) keeps them for the release: exported, it covers the re-exec below, the host child and
// Workers, which read `NODE_COMPILE_CACHE` at startup.
const compileCache = enableCompileCache();
if (
  compileCache.status === constants.compileCacheStatus.ENABLED &&
  compileCache.directory !== undefined
) {
  process.env.NODE_COMPILE_CACHE = compileCache.directory;
}

const checkoutRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const projectRuntime = process.argv[2] === "--project-runtime";
const cliArguments = process.argv.slice(projectRuntime ? 3 : 2);
// `start --watch`: this process supervises a `start` child.
const watch = cliArguments[0] === "start" && cliArguments.includes("--watch");
if (watch && projectRuntime) {
  process.stderr.write(
    "source: start --watch runs on the checkout's runtime; it is refused with --project-runtime\n",
  );
  process.exit(2);
}
// `start` and `agent` host the service here: two glibc malloc arenas keep far less freed memory
// resident, and FFI lets the idle service trim it (`capServiceMallocArenas` in
// packages/cli/src/bin.ts). Read at start, so re-exec once.
if (
  process.platform === "linux" &&
  process.env.MALLOC_ARENA_MAX === undefined &&
  process.channel === undefined &&
  (cliArguments[0] === "start" || cliArguments[0] === "agent")
) {
  const ffi =
    process.allowedNodeEnvironmentFlags.has("--experimental-ffi") &&
    !process.execArgv.includes("--experimental-ffi")
      ? ["--experimental-ffi"]
      : [];
  process.execve(
    process.execPath,
    [process.execPath, ...process.execArgv, ...ffi, ...process.argv.slice(1)],
    {
      ...process.env,
      MALLOC_ARENA_MAX: "2",
    },
  );
}
// The supervisor starts `start` again with the same arguments on every restart; each would reset.
if (watch && cliArguments.includes("--reset")) {
  process.stderr.write("source: start --reset runs without --watch\n");
  process.exit(2);
}
if (watch) {
  const { runSupervisor } = await import("./source-watch/supervisor.mjs");
  process.exitCode = await runSupervisor(
    checkoutRoot,
    cliArguments.slice(1).filter((argument) => argument !== "--watch"),
  );
} else {
  await main();
}

async function main() {
  // The service reads the agent prompt Markdown through its generated module: bring the module up
  // to date before anything loads it, so a prompts/*.md edit reaches this start.
  const { generatePromptFragments, PromptFragmentError, PROMPT_FRAGMENTS_MODULE } =
    await import("../scripts/gen-prompt-fragments.mjs");
  try {
    if (generatePromptFragments())
      process.stderr.write(`source: wrote ${PROMPT_FRAGMENTS_MODULE}\n`);
  } catch (error) {
    if (!(error instanceof PromptFragmentError)) throw error;
    process.stderr.write(`source: prompt fragments: ${error.message}\n`);
    process.exit(1);
  }
  register();
  const { runCli, renderBinFailure } = await import("../packages/cli/src/bin.ts");
  const needsRuntime = cliArguments[0] === "start" || cliArguments[0] === "agent";
  // Every other command loads only its own modules, through `runCli`.
  const [
    { startNodeProjectService },
    { nodeAgentCommandDependencies },
    { nodeProjectCommandDependencies, releaseExportModule },
    { projectIpcPaths },
    { ssrForConfiguration },
    { nodePiWorkerSpawn },
  ] = needsRuntime
    ? await Promise.all([
        import("../packages/project-service/src/node-project-service.ts"),
        import("../packages/cli/src/project/agent-command.ts"),
        // Export refuses KST_INSTALLED_PACKAGE_MISSING here: a checkout has no release metadata.
        import("../packages/cli/src/project/command-common.ts"),
        import("../packages/project-service/src/project-ipc-paths.ts"),
        import("../packages/project-service/src/definition.ts"),
        import("../packages/project-service/src/pi-worker-host.ts"),
      ])
    : [{}, {}, {}, {}, {}, {}];

  /**
   * The Pi extension and MCP proxy entries in a packed `dist/`. Both launchers use the extension;
   * only `karst agent` uses the proxy, since Helm's Pi runs it in process. The project-service
   * defaults resolve beside its own module, which only a packed release provides.
   */
  function piLaunchEntries(distDirectory) {
    return Object.freeze({
      agentMcpProxyLaunch: () =>
        Object.freeze({
          command: process.execPath,
          args: Object.freeze([join(distDirectory, "agent-mcp-proxy-main.js")]),
        }),
      piExtensionPath: () => join(distDirectory, "karst-mcp.js"),
    });
  }

  /** `hostService(projectRoot)` records this process as the host of that project's service. */
  function sourceRuntimeDependencies(selection, hostService) {
    const authorityRoot = join(selection.runtimeRoot, "authority");
    const runtimePackage = join(selection.runtimeRoot, "package");
    const base = nodeProjectCommandDependencies();
    const project = Object.freeze({
      ...base,
      startProjectService: async (root, input) => {
        await hostService(realpathSync(root.root));
        // The authority's package.json, lockfile and node_modules are the dependency state; a
        // project with its own packages is the dependency root, with the authority's linked in
        // under the start's lease.
        const ownPackages = existsSync(join(root.root, "package.json"));
        const running = await startNodeProjectService(root, input, {
          installedAuthorityRoot: ownPackages ? root.root : authorityRoot,
          ...(ownPackages
            ? {
                sourceRuntime: {
                  // The launcher reads the runtime's lock; the shipped reader takes its bytes.
                  lockBytes: readFileSync(join(authorityRoot, "package-lock.json")),
                  // A module URL: a `worker` mode Worker takes data, not a function.
                  linkModule: SOURCE_PACKAGES_MODULE,
                  authorityRoot,
                },
              }
            : {}),
          installedRuntimePackageRoot: runtimePackage,
          installedLibraryPartitionPath: join(
            selection.runtimeRoot,
            sourcePreparation.SOURCE_LIBRARY_PARTITION,
          ),
          serverHostChildEntryPath: join(runtimePackage, "dist/project-service-host-child.js"),
          pgliteWorkerEntryPath: join(runtimePackage, "dist/pglite-worker.js"),
          exporterModule: releaseExportModule(),
          // Under the watch supervisor, Helm's default spawn (a Pi Worker session) runs with a tap
          // that counts its turns, so a restart can wait for them.
          helmLaunch: {
            ...piLaunchEntries(join(runtimePackage, "dist")),
            ...(watchChild
              ? { spawn: (command, env) => watchPiTurns(nodePiWorkerSpawn(command, env)) }
              : {}),
          },
        });
        if (watchChild) reportReady(running, ssrForConfiguration(root.configuration));
        return running;
      },
    });
    const agent = Object.freeze({
      ...nodeAgentCommandDependencies(),
      ...project,
      ...piLaunchEntries(join(runtimePackage, "dist")),
    });
    return Object.freeze({ project, agent });
  }

  function installedProjectRuntimeDependencies(projectRoot) {
    const packageRoot = realpathSync(join(projectRoot, "node_modules/karst"));
    const base = nodeProjectCommandDependencies();
    const project = Object.freeze({
      ...base,
      startProjectService: (root, input) =>
        startNodeProjectService(root, input, {
          // The project's own install: dependency-file changes are installed and adopted.
          observeDependencyChanges: true,
          installedAuthorityRoot: projectRoot,
          installedRuntimePackageRoot: packageRoot,
          serverHostChildEntryPath: join(packageRoot, "dist/project-service-host-child.js"),
          pgliteWorkerEntryPath: join(packageRoot, "dist/pglite-worker.js"),
          exporterModule: releaseExportModule(),
          localProcessReadinessTimeoutMs: 90_000,
          helmLaunch: piLaunchEntries(join(packageRoot, "dist")),
        }),
    });
    const agent = Object.freeze({
      ...nodeAgentCommandDependencies(),
      ...project,
      ...piLaunchEntries(join(packageRoot, "dist")),
    });
    return Object.freeze({ project, agent });
  }

  /** Whether the project in the working directory has a service listening on its control socket. */
  function projectServiceRunning() {
    const root = realpathSync(process.cwd());
    try {
      return statSync(
        projectIpcPaths({ root, karstDirectory: join(root, ".karst") }).controlSocketPath,
      ).isSocket();
    } catch {
      return false;
    }
  }

  let sourcePreparation;
  let prepared;
  let projectSourceDigest;
  if (needsRuntime) {
    sourcePreparation = await import(
      new URL("../packages/karst/scripts/prepare-source-runtime.mjs", import.meta.url)
    );
    if (projectRuntime) projectSourceDigest = await sourcePreparation.sourceDigest();
    else {
      // `agent` joins a running service on the runtime that service started from, whatever the
      // checkout holds now: its Pi extension and MCP proxy then match the service they talk to.
      const joined =
        cliArguments[0] === "agent" && projectServiceRunning()
          ? await sourcePreparation.serviceSourceRuntime(realpathSync(process.cwd()))
          : undefined;
      prepared =
        joined ??
        // Only `start --watch` builds from untracked files: a new file need not be staged to be tried.
        (await sourcePreparation.prepareStoredSourceRuntimeInChild((digest) => {
          process.stderr.write(
            `source: building the runtime for ${digest}; unchanged parts are reused\n`,
          );
        }, watchChild));
      if (!prepared.kept) {
        process.stderr.write(
          "source: the checkout changed during the build; this runtime is not kept for reuse\n",
        );
      }
      if (watchChild) reportPrepared(prepared);
    }
  }

  try {
    let runtime = {};
    if (needsRuntime) {
      if (projectRuntime) {
        runtime = installedProjectRuntimeDependencies(resolve(process.cwd()));
        process.stderr.write(
          `source: checkout=${checkoutRoot} source=${projectSourceDigest} children=project-installed\n`,
        );
      } else {
        const selection = {
          checkoutRoot,
          runtimeRoot: prepared.root,
          sourceDigest: prepared.sourceDigest,
        };
        runtime = sourceRuntimeDependencies(selection, (projectRoot) =>
          sourcePreparation.hostServiceOnSourceRuntime(prepared, projectRoot),
        );
        process.stderr.write(`source: checkout=${checkoutRoot} source=${prepared.sourceDigest}\n`);
      }
    }
    process.exitCode = await runCli(cliArguments, runtime);
  } catch (error) {
    process.stderr.write(`${renderBinFailure(cliArguments[0], error)}\n`);
    process.exitCode = 1;
  }
}
