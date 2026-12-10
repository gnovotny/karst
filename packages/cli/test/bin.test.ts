import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import type { AcceptedProjectHistoryReadOnly } from "@karst/authoring/accepted-project-history";
import { acceptedProjectRevisionIdV2 } from "@karst/atlas";
import { acceptedAdmissionProofV3, acceptedProjectRevisionV3 } from "@karst/authoring";
import {
  capServiceMallocArenas,
  isDirectBinInvocation,
  renderBinFailure,
  runCli,
} from "../src/bin.js";
import {
  reportProjectError,
  type ProjectCommandDependencies,
} from "../src/project/command-common.js";
import {
  canonicalRegistryUrl,
  discoverLocalRelease,
  embeddedTemplate,
  installDependencies,
  lifecycleAllowlist,
  localReleaseDirectory,
  nodeCreateDependencies,
  probePackageManager,
  sanitizeInstallEnvironment,
  type CreateDependencies,
  type CreatePrompts,
  type ProcessRunner,
} from "../src/create.js";
import { releasePatchFiles } from "../src/create-templates.js";
import { SOLID_ECOSYSTEM as SOLID, RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { nodeProjectRootFileSystem, projectRootMissing } from "@karst/project-service";
import { RELEASE_DIRECT_PACKAGES } from "@karst/project-service/release-direct-packages";
import { readStarter, starterOpeningText, startersDirectory } from "@karst/catalog/starters";
import type { EjectCommandDependencies } from "../src/eject-command.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { UNSPLASH_KEY_ENV } from "@karst/os/photo-search";
import { RUNTIME_ARCHIVE } from "./helpers/runtime-archive.js";
import { SANS_FONT_FIXTURE } from "./helpers/sans-font.js";
import { acceptedRevisionFixture } from "./helpers/accepted-revision-fixture.js";

const tmp = () => mkdtemp(join(tmpdir(), "karst-bin-"));
const execFile = promisify(execFileCallback);

const CREATE_VERSION = `0.0.0-dev.g${"a".repeat(40)}`;
/** Test-only starters (`asset-starter`: one package, one execution setting, one PNG). */
const STARTER_FIXTURES = fileURLToPath(
  new URL("../../catalog/test/fixtures/starters/", import.meta.url),
);

function starterFile(path: string, name = "empty"): string {
  const file = readStarter(name, startersDirectory()).files.find((entry) => entry.path === path);
  if (file === undefined) throw new Error(`missing starter file ${path}`);
  return file.content;
}

const EJECT_SOURCE = "export default function App() { return <main>Two</main>; }\n";
const ejectId = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(32)}` as `${P}${string}`;

async function ejectDependencies(
  cwd: string,
  overrides: Partial<EjectCommandDependencies> = {},
): Promise<EjectCommandDependencies> {
  await writeFile(
    join(cwd, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
    }),
    "utf8",
  );
  await mkdir(join(cwd, ".karst"), { recursive: true });
  const head = {
    sessionId: "session:eject",
    walEpoch: "epoch:eject",
    seq: 0,
    projectId: ejectId("npr2_b3:", "3"),
  };
  const sourceManifestId = ejectId("sm1_b3:", "4");
  const projectAssetManifestId = ejectId("pam1_b3:", "5");
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    sourceManifestId,
    projectAssetManifestId,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    },
    normalizedProjectRevisionId: head.projectId,
    derivedManifestId: ejectId("dm2_b3:", "6"),
    derivationAuthority: {
      kind: "derivation-context",
      derivationContextId: ejectId("dc1_b3:", "7"),
    },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: ejectId("prep3_b3:", "8"),
      assessment: { kind: "admission-assessment", admissionAssessmentId: ejectId("aa2_b3:", "9") },
    }),
    authoredSites: { rosterId: ejectId("b3:", "a"), lineageWitnessIds: [] },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  });
  const history = Object.freeze({
    currentSelector: () => ({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      head: accepted.head,
    }),
    loadAcceptedRevisionMaterial: async () => ({
      accepted,
      material: {
        source: {
          revision: 1,
          files: [
            { path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(EJECT_SOURCE) },
          ],
        },
        assets: { revision: 1, assets: [] },
        // The retained normal form: eject reads its execution directives.
        get normalized() {
          return acceptedRevisionFixture([
            { path: "src/app.tsx", kind: "module", text: EJECT_SOURCE },
          ]).material.normalized;
        },
        sidecars: [],
      },
    }),
    close: () => undefined,
  } as unknown as AcceptedProjectHistoryReadOnly);
  return Object.freeze({
    cwd,
    projectFs: nodeProjectRootFileSystem,
    openHistory: async () => history,
    controlChannel: nodeDuplexChannel,
    releasePolicy: async () => ({
      allowBuilds: [],
      packages: { packages: {}, pins: [], patches: [] },
      sansFont: () => SANS_FONT_FIXTURE,
      runtimeArchive: async () => RUNTIME_ARCHIVE,
    }),
    processRunner: { run: async () => ({ exitCode: 0 }) },
    io: { out: () => undefined, error: () => undefined },
    ...overrides,
  });
}

const SUPPORTED_CREATE_ENVIRONMENT = {
  platform: "linux",
  architecture: "x64",
  libc: "glibc",
  nodeVersion: "26.8.1",
} as const;

function managerVersion(command: string): string {
  return command === "pnpm" ? "12.3.4" : "12.0.2";
}

async function createDependencies(
  cwd: string,
  overrides: Partial<CreateDependencies> = {},
): Promise<{
  readonly dependencies: CreateDependencies;
  readonly calls: { command: string; args: readonly string[]; cwd: string }[];
  readonly notes: string[];
  readonly prompts: string[];
}> {
  const calls: { command: string; args: readonly string[]; cwd: string }[] = [];
  const notes: string[] = [];
  const promptsCalled: string[] = [];
  const processRunner: ProcessRunner = {
    async run(command, args, childCwd) {
      calls.push({ command, args, cwd: childCwd });
      if (args.length === 1 && args[0] === "--version") {
        return { exitCode: 0, stdout: `${managerVersion(command)}\n` };
      }
      return { exitCode: 0 };
    },
  };
  const prompts: CreatePrompts = {
    async projectName() {
      promptsCalled.push("project-name");
      return "prompted-app";
    },
    intro() {
      promptsCalled.push("intro");
    },
    resolvedConfiguration(message) {
      notes.push(message);
    },
    async withProgress(task) {
      promptsCalled.push("progress");
      return task();
    },
    nextSteps(message) {
      notes.push(message);
    },
    cancelled(message) {
      notes.push(message);
    },
  };
  const dependencies = nodeCreateDependencies({
    cwd,
    interactive: false,
    environment: SUPPORTED_CREATE_ENVIRONMENT,
    releaseVersion: CREATE_VERSION,
    registryUrl: "http://127.0.0.1:4873/",
    lifecycleScripts: ["esbuild"],
    prompts,
    processRunner,
    warmReleaseCompileCache: async () => undefined,
    io: {
      out: (message) => notes.push(message),
      error: (message) => notes.push(`error:${message}`),
    },
    ...overrides,
  });
  return { dependencies, calls, notes, prompts: promptsCalled };
}

describe("karst eject CLI", () => {
  it("recognizes a package-manager symlink as direct invocation by real path", async () => {
    const root = await tmp();
    const target = join(root, "dist", "bin.js");
    const link = join(root, "node_modules", ".bin", "karst");
    await mkdir(join(root, "dist"), { recursive: true });
    await mkdir(join(root, "node_modules", ".bin"), { recursive: true });
    await writeFile(target, "#!/usr/bin/env node\n", { mode: 0o755 });
    await symlink(target, link);
    expect(isDirectBinInvocation(link, target)).toBe(true);
    expect(isDirectBinInvocation(join(root, "other.js"), target)).toBe(false);
  });

  it("keeps command implementations behind lazy dispatcher imports", () => {
    const source = readFileSync(new URL("../src/bin.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(
      /from ["']\.\/(?:eject-command|replay|eject-v5|write-v5|admit-v5)\.js["']/u,
    );
    expect(source).toContain('await import("./eject-command.js")');
    expect(source).toContain('await import("./accepted-history-replay.js")');
    expect(source).toContain('await import("./create.js")');
    expect(source).toContain('await import("./project/commands.js")');
    expect(source).toContain('await import("./project/agent-command.js")');
    expect(source).not.toContain("tsx/esm/api");
    expect(source).toMatch(/command === "eject"[\s\S]*?runEjectCli\(rest, runtime\.eject\)/u);
    expect(source).toMatch(
      /command === "replay"[\s\S]*?runAcceptedHistoryReplayCli\(rest\.slice\(1\)/u,
    );
  });

  it("enables the compile cache for the executable and the processes it starts", async () => {
    const root = await tmp();
    const script = [
      'import { execFileSync } from "node:child_process";',
      'import { getCompileCacheDir } from "node:module";',
      `import { enableReleaseCompileCache } from ${JSON.stringify(new URL("../src/release-compile-cache-dir.ts", import.meta.url).href)};`,
      "enableReleaseCompileCache();",
      'const child = execFileSync(process.execPath, ["-p", "require(\'node:module\').getCompileCacheDir() ?? null"], { encoding: "utf8" }).trim();',
      "console.log(JSON.stringify({ env: process.env.NODE_COMPILE_CACHE ?? null, own: getCompileCacheDir() ?? null, child }));",
    ].join("\n");
    const base = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          ![
            "NODE_COMPILE_CACHE",
            "NODE_DISABLE_COMPILE_CACHE",
            "NODE_OPTIONS",
            "KARST_RUNTIME_PROFILE",
          ].includes(name),
      ),
    );
    const observe = async (env: Record<string, string>) =>
      JSON.parse(
        (
          await execFile(process.execPath, ["--input-type=module", "-e", script], {
            env: { ...base, HOME: root, TMPDIR: root, ...env },
          })
        ).stdout,
      ) as { env: string | null; own: string | null; child: string };

    // One directory per release version under the temporary directory, which a reboot clears.
    // Its marker lists the roots that ran it and still hold it: a root that went away is dropped
    // when one is added.
    const cacheRoot = join(root, "karst-node-compile-cache");
    const release = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/u, "");
    const { version } = JSON.parse(await readFile(join(release, "package.json"), "utf8")) as {
      version: string;
    };
    const key = version.replace(/[^\w.+-]/gu, "_");
    const marker = (name: string) => readFile(join(cacheRoot, name, "release.json"), "utf8");
    await mkdir(join(cacheRoot, key), { recursive: true });
    await writeFile(
      join(cacheRoot, key, "release.json"),
      JSON.stringify({ version, roots: [join(root, "gone")] }),
    );
    const enabled = await observe({});
    expect(enabled.env).toBe(join(cacheRoot, key));
    expect(enabled.own?.startsWith(`${enabled.env}/`)).toBe(true);
    expect(enabled.child).toBe(enabled.own);
    expect(JSON.parse(await marker(key))).toEqual({ version, roots: [release] });

    // A start deletes the directory of a release no longer installed anywhere it ran, or
    // upgraded in place, and keeps one still installed at one of its roots.
    const installed = join(root, "installed");
    await mkdir(installed);
    await writeFile(join(installed, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const other = async (name: string, roots: readonly string[], otherVersion: string) => {
      await mkdir(join(cacheRoot, name, "v8"), { recursive: true });
      await writeFile(join(cacheRoot, name, "v8", "entry"), "x");
      await writeFile(
        join(cacheRoot, name, "release.json"),
        JSON.stringify({ version: otherVersion, roots }),
      );
    };
    await other("removed", [join(root, "gone")], "1.0.0");
    await other("upgraded", [installed], "0.9.0");
    await other("kept", [join(root, "gone"), installed], "1.0.0");
    await mkdir(join(cacheRoot, "unmarked"));
    expect(await observe({})).toEqual(enabled);
    expect((await readdir(cacheRoot)).sort()).toEqual([key, "kept"].sort());
    expect(await readdir(join(cacheRoot, "kept", "v8"))).toEqual(["entry"]);

    // Housekeeping never fails a command: a directory that cannot be deleted is left, and a
    // malformed marker counts as no installed release.
    await mkdir(join(cacheRoot, "locked", "v8"), { recursive: true });
    await writeFile(join(cacheRoot, "locked", "v8", "entry"), "x");
    await chmod(join(cacheRoot, "locked", "v8"), 0o555);
    for (const [name, text] of [
      ["null-marker", "null"],
      ["null-roots", JSON.stringify({ version: "1.0.0", roots: [null, 5] })],
      ["string-roots", JSON.stringify({ version: "1.0.0", roots: "x" })],
      ["torn-marker", '{"version":"1.0.0","ro'],
    ]) {
      await mkdir(join(cacheRoot, name!));
      await writeFile(join(cacheRoot, name!, "release.json"), text!);
    }
    try {
      expect(await observe({})).toEqual(enabled);
      expect((await readdir(cacheRoot)).sort()).toEqual([key, "kept", "locked"].sort());
    } finally {
      await chmod(join(cacheRoot, "locked", "v8"), 0o755);
    }
    // The marker is replaced whole: no temporary file is left beside it.
    expect(await readdir(join(cacheRoot, key))).toContain("release.json");
    expect((await readdir(join(cacheRoot, key))).filter((name) => name.includes("tmp"))).toEqual(
      [],
    );
    expect(await observe({ KARST_RUNTIME_PROFILE: "browser-runtime" })).toEqual({
      env: null,
      own: null,
      child: "null",
    });
    expect(await observe({ NODE_DISABLE_COMPILE_CACHE: "1" })).toEqual({
      env: null,
      own: null,
      child: "null",
    });
  });

  it("preserves an existing project diagnostic at the executable backstop", () => {
    const existing = renderBinFailure("start", projectRootMissing("/tmp/app"));
    expect(existing).toMatch(/^KST_PROJECT_ROOT_MISSING:/u);
    expect(existing).toContain("fault=user");
    expect(existing).toContain("repair=run-from-project-root");
    expect(renderBinFailure("inspect", new Error("unexpected"))).toMatch(
      /^KST_PROJECT_HOST_OPERATION_FAILED:/u,
    );
  });

  it("prints nothing for the browser runtime's process.exit unwind, so the command's own report stays last", () => {
    // The browser runtime's `process.exit` throws this sentinel to unwind (browser-runtime
    // `src/node/guest/exit.ts`): a failed `start` has already printed its coded line and exits.
    class ProcessExit extends Error {
      constructor(readonly code: number) {
        super(`process.exit(${code})`);
        this.name = "ProcessExit";
      }
    }
    expect(renderBinFailure("start", new ProcessExit(1))).toBeUndefined();
    // Any other error, an Error named otherwise with the same message included, still prints.
    expect(renderBinFailure("start", new Error("process.exit(1)"))).toMatch(
      /^KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: process\.exit\(1\)/u,
    );
  });

  it("reports an uncoded project failure with the neutral uncoded-failure reason", () => {
    const binFailure = renderBinFailure("inspect", new Error("install exploded"));
    expect(binFailure).toContain("install exploded");
    expect(binFailure).toContain('"reason":"uncoded-failure"');
    for (const fallback of ["host", "connection"] as const) {
      const errors: string[] = [];
      const dependencies = {
        cwd: "/tmp/app",
        io: { out: () => undefined, error: (message: string) => errors.push(message) },
      } as unknown as ProjectCommandDependencies;
      expect(reportProjectError(new Error("recovery exploded"), dependencies, fallback)).toBe(1);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(
        fallback === "host"
          ? /^KST_PROJECT_HOST_OPERATION_FAILED:/u
          : /^KST_CONTROL_CONNECTION_FAILED:/u,
      );
      expect(errors[0]).toContain("recovery exploded");
      expect(errors[0]).toContain('"reason":"uncoded-failure"');
      expect(errors[0]).not.toMatch(/control-bind-failed|read-failed/u);
    }
  });

  it("uses staged package and release metadata for a direct built create", async () => {
    const repo = fileURLToPath(new URL("../../..", import.meta.url));
    await execFile("pnpm", ["exec", "tsrs", "-p", "packages/cli/tsconfig.build.json"], {
      cwd: repo,
      timeout: 120_000,
    });
    const stage = await tmp();
    const projectRoot = await tmp();
    await cp(join(repo, "packages/cli/dist"), join(stage, "dist"), { recursive: true });
    const projectServiceStub = join(stage, "node_modules/@karst/project-service");
    await mkdir(projectServiceStub, { recursive: true });
    await writeFile(
      join(projectServiceStub, "package.json"),
      `${JSON.stringify({
        name: "@karst/project-service",
        type: "module",
        exports: {
          ".": "./index.js",
          "./release-direct-packages": "./release-direct-packages.js",
        },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(projectServiceStub, "release-direct-packages.js"),
      `export const RELEASE_DIRECT_PACKAGES = ${JSON.stringify(RELEASE_DIRECT_PACKAGES)};\n`,
      "utf8",
    );
    await writeFile(
      join(projectServiceStub, "index.js"),
      "export async function warmProjectReleaseCompileCache() {}\nexport async function recordInstalledDependencyFiles() {}\n",
      "utf8",
    );
    // Create checks each starter asset against the saved-workspace asset roster.
    const authoringStub = join(stage, "node_modules/@karst/authoring");
    await mkdir(authoringStub, { recursive: true });
    await writeFile(
      join(authoringStub, "package.json"),
      `${JSON.stringify({
        name: "@karst/authoring",
        type: "module",
        exports: { "./project-preparation-foundation": "./project-preparation-foundation.js" },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(authoringStub, "project-preparation-foundation.js"),
      "export const isSelectedSavedProjectAssetPathV2 = () => true;\n",
      "utf8",
    );
    const catalogStub = join(stage, "node_modules/@karst/catalog");
    await mkdir(catalogStub, { recursive: true });
    const empty = readStarter("empty", startersDirectory());
    // JSON carries asset bytes as an array; the stub reads them back as the Uint8Array a starter holds.
    const emptyJson = JSON.stringify({
      ...empty,
      assets: empty.assets.map((asset) => ({ path: asset.path, bytes: [...asset.bytes] })),
    });
    await writeFile(
      join(catalogStub, "starters.js"),
      `const EMPTY = ${emptyJson};\n` +
        "const STARTERS = { empty: { ...EMPTY, assets: EMPTY.assets.map((asset) => ({ path: asset.path, bytes: Uint8Array.from(asset.bytes) })) } };\n" +
        'export const DEFAULT_STARTER = "empty";\n' +
        'export const STARTER_RECORD_PATH = ".karst/starter.json";\n' +
        'export const STARTER_RECORD_SCHEMA = "karst.starter.v1";\n' +
        "export const parseStarterRecord = (text) => JSON.parse(text);\n" +
        // A built create reads the release's starters/, beside its release metadata.
        `const RELEASE_STARTERS = ${JSON.stringify(`${join(stage, "starters")}/`)};\n` +
        "const released = (root) => { if (root !== RELEASE_STARTERS) throw new Error(`create read starters from ${root}`); };\n" +
        // The release's catalog chunk sits in `dist/` beside `starters/`.
        "export const startersDirectory = () => RELEASE_STARTERS;\n" +
        "export const starterNames = (root) => { released(root); return Object.keys(STARTERS); };\n" +
        "export const readStarter = (name, root) => { released(root); return STARTERS[name]; };\n" +
        "export const withStarterDependencies = (declared, starter) => ({ ...declared.dependencies, ...starter.dependencies });\n" +
        // This create is folder-sourced, so it writes no opening file.
        'export const starterOpeningText = () => { throw new Error("folder-sourced create wrote an opening"); };\n',
      "utf8",
    );
    await writeFile(
      join(catalogStub, "package.json"),
      `${JSON.stringify({
        name: "@karst/catalog",
        type: "module",
        exports: { "./solid-ecosystem": "./solid-ecosystem.js", "./starters": "./starters.js" },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(catalogStub, "solid-ecosystem.js"),
      `export const SOLID_ECOSYSTEM = ${JSON.stringify(SOLID)};\n` +
        `export const RELEASE_PATCHES = ${JSON.stringify(RELEASE_PATCHES)};\n`,
      "utf8",
    );
    const platformStub = join(stage, "node_modules/@karst/os");
    await mkdir(platformStub, { recursive: true });
    await writeFile(
      join(platformStub, "package.json"),
      `${JSON.stringify({
        name: "@karst/os",
        type: "module",
        exports: { "./node": "./node.js", "./photo-search": "./photo-search.js" },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(platformStub, "node.js"),
      'import { homedir } from "node:os";\nexport const nodeRuntimePaths = { homeDirectory: homedir };\n',
      "utf8",
    );
    await writeFile(
      join(platformStub, "photo-search.js"),
      `export const UNSPLASH_KEY_ENV = ${JSON.stringify(UNSPLASH_KEY_ENV)};\n`,
      "utf8",
    );
    // The staged release metadata names no closure pins.
    const dependenciesStub = join(stage, "node_modules/@karst/dependencies");
    await mkdir(dependenciesStub, { recursive: true });
    await writeFile(
      join(dependenciesStub, "package.json"),
      `${JSON.stringify({
        name: "@karst/dependencies",
        type: "module",
        exports: { "./release": "./release.js", "./diagnostics": "./diagnostics.js" },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(dependenciesStub, "release.js"),
      'export const npmClosurePinOverrides = (pins) => { if (pins.length > 0) throw new Error("unexpected pins"); return {}; };\n',
      "utf8",
    );
    await writeFile(
      join(dependenciesStub, "diagnostics.js"),
      "export class DependencyRefusal extends Error {}\n",
      "utf8",
    );
    // The digest create uses, as @karst/crypto's Node entry computes it.
    const cryptoStub = join(stage, "node_modules/@karst/crypto");
    await mkdir(cryptoStub, { recursive: true });
    await writeFile(
      join(cryptoStub, "package.json"),
      `${JSON.stringify({
        name: "@karst/crypto",
        type: "module",
        exports: { ".": "./index.js" },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(cryptoStub, "index.js"),
      [
        'import { createHash } from "node:crypto";',
        'export const sha512Integrity = (data) => `sha512-${createHash("sha512").update(data).digest("base64")}`;',
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(stage, "package.json"),
      `${JSON.stringify({
        name: "karst",
        version: CREATE_VERSION,
        type: "module",
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(stage, "release-metadata.json"),
      `${JSON.stringify({
        version: CREATE_VERSION,
        lifecycleScripts: { generatedProject: ["staged-native"] },
        libraryPartition: { path: "frozen/library-partition.bin", pins: [] },
        resolutionCutoff: "2026-03-01T00:00:00.000Z",
      })}\n`,
      "utf8",
    );
    const fakeBin = join(stage, "fake-bin");
    await mkdir(fakeBin);
    await writeFile(
      join(fakeBin, "npm"),
      [
        "#!/usr/bin/env node",
        "const args = process.argv.slice(2);",
        'if (args.length === 1 && args[0] === "--version") process.stdout.write("11.18.0\\n");',
        // No configured bound, the registry's publish time of the release, then each install
        // step's cutoff.
        'else if (args[0] === "config") process.stdout.write("before=null\\nmin-release-age=null\\n");',
        `else if (args.join(" ") === "view karst@${CREATE_VERSION} time --json") process.stdout.write(${JSON.stringify(JSON.stringify({ [CREATE_VERSION]: "2026-03-01T06:00:00.000Z" }))});`,
        'else if (args.join(" ") === "install" || args.join(" ") === "ci --dry-run") process.getBuiltinModule("node:fs").appendFileSync(process.env.STAGED_BEFORE_LOG, process.env.npm_config_before + "\\n");',
        "else process.exitCode = 1;",
        "",
      ].join("\n"),
      { encoding: "utf8", mode: 0o755 },
    );

    // The registry `karst` is published after the release's cutoff, and npm cannot exempt it:
    // npm's cutoff is karst's publish time there.
    const published = "2026-03-01T06:00:00.000Z";
    const beforeLog = join(stage, "before.log");
    await execFile(
      process.execPath,
      [join(stage, "dist/bin.js"), "create", "staged-app", "--use-npm"],
      {
        cwd: projectRoot,
        timeout: 120_000,
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          npm_config_registry: "http://127.0.0.1:4873/",
          STAGED_BEFORE_LOG: beforeLog,
        },
      },
    );
    expect(await readFile(beforeLog, "utf8")).toBe(`${published}\n${published}\n`);

    const manifest = JSON.parse(
      await readFile(join(projectRoot, "staged-app/package.json"), "utf8"),
    ) as {
      dependencies: Record<string, string>;
      allowScripts: Record<string, boolean>;
    };
    expect(manifest.dependencies.karst).toBe(CREATE_VERSION);
    expect(manifest.allowScripts).toEqual({
      "staged-native": true,
      "@google/genai": false,
      workerd: false,
    });

    const localBinDirectory = join(stage, "installed", "node_modules", ".bin");
    await mkdir(localBinDirectory, { recursive: true });
    const localBin = join(localBinDirectory, "karst");
    await symlink(join(stage, "dist/bin.js"), localBin);
    const versionResult = await execFile(process.execPath, [localBin, "create", "--version"], {
      cwd: projectRoot,
      timeout: 120_000,
      env: {
        ...process.env,
        npm_config_registry: "http://127.0.0.1:4873/",
      },
    });
    expect(versionResult.stdout.trim()).toBe(CREATE_VERSION);
  }, 120_000);

  it("ejects, verifies, exits 0", async () => {
    const dir = await tmp();
    const out = join(dir, "out");
    expect(await runCli(["eject", out], { eject: await ejectDependencies(dir) })).toBe(0);
    expect(JSON.parse(await readFile(join(out, "eject.json"), "utf8"))).toMatchObject({
      kind: "portable-eject",
      revision: 3,
      accepted: { acceptedRevisionId: expect.stringMatching(/^apr2_b3:[0-9a-f]{32}$/u) },
    });
    expect(await readFile(join(out, "src/app.tsx"), "utf8")).toBe(EJECT_SOURCE);
  });

  it("usage errors exit 2", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runCli(["eject"])).toBe(2);
    expect(await runCli(["not-a-command"])).toBe(2);
    err.mockRestore();
  });

  it("dispatches start and refuses the former dev command as unknown", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runCli(["dev"])).toBe(2);
    const unknown = err.mock.calls.map((c) => String(c[0])).join("\n");
    expect(unknown).toContain(
      "usage: karst start [--port <port>] [--host <ipv4-address>] [--reset]",
    );
    err.mockClear();
    const errors: string[] = [];
    expect(
      await runCli(["start", "--bogus", "x"], {
        project: { io: { out: () => {}, error: (line: string) => errors.push(line) } } as never,
      }),
    ).toBe(2);
    expect(errors).toEqual([
      "usage: karst start [--port <port>] [--host <ipv4-address>] [--reset]",
    ]);
    err.mockRestore();
  });

  it("refuses the removed migrate command with current usage", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runCli(["migrate", "old", "out"])).toBe(2);
    const output = err.mock.calls.map((c) => String(c[0])).join("\n");
    expect(output).toContain("karst eject");
    expect(output).not.toContain("karst migrate");
    err.mockRestore();
  });

  it("refuses a project without an accepted revision", async () => {
    const dir = await tmp();
    const errors: string[] = [];
    const dependencies = await ejectDependencies(dir, {
      openHistory: async () => ({ currentSelector: () => null, close: () => undefined }) as never,
      io: { out: () => undefined, error: (message) => errors.push(message) },
    });
    expect(await runCli(["eject", join(dir, "out")], { eject: dependencies })).toBe(1);
    expect(errors.join("\n")).toContain("KST_EJECT_PROJECT_NOT_EXPORTABLE");
  });

  it("refuses an output path occupied by a regular file without replacing it", async () => {
    const dir = await tmp();
    const outFile = join(dir, "occupied");
    await writeFile(outFile, "in the way", "utf8");
    const errors: string[] = [];
    const dependencies = await ejectDependencies(dir, {
      io: { out: () => undefined, error: (message) => errors.push(message) },
    });
    expect(await runCli(["eject", outFile], { eject: dependencies })).toBe(1);
    expect(errors.join("\n")).toContain("KST_EJECT_TARGET_EXISTS");
    expect(await readFile(outFile, "utf8")).toBe("in the way");
  });
});

describe("karst create CLI", () => {
  it("records PGlite's exact optional ws edge in the npm lock without changing resolved packages", async () => {
    const root = await tmp();
    const template = embeddedTemplate("app", CREATE_VERSION, "npm", "12.0.2", undefined, []);
    const script = template.files.find((entry) => entry.path === "patches/apply.mjs")!;
    await mkdir(join(root, "patches"));
    await writeFile(join(root, script.path), script.content);
    const pgliteLocation = "node_modules/@electric-sql/pglite";
    const wsLocation = "node_modules/ws";
    for (const [location, name, version] of [
      [pgliteLocation, "@electric-sql/pglite", "0.5.13"],
      [wsLocation, "ws", "8.22.0"],
    ]) {
      await mkdir(join(root, location), { recursive: true });
      await writeFile(join(root, location, "package.json"), JSON.stringify({ name, version }));
    }
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { name: "app", version: "0.0.0", dependencies: {} },
        [pgliteLocation]: { version: "0.5.13", integrity: "sha512-pglite" },
        [wsLocation]: { version: "8.22.0", integrity: "sha512-ws" },
      },
    };
    const lockPath = join(root, "package-lock.json");
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    await execFile(process.execPath, [script.path], { cwd: root });
    const repairedBytes = await readFile(lockPath, "utf8");
    const repaired = JSON.parse(repairedBytes);
    expect(repaired.packages[pgliteLocation]).toEqual({
      ...lock.packages[pgliteLocation],
      optionalDependencies: { ws: "8.22.0" },
    });
    expect(repaired.packages[wsLocation]).toEqual(lock.packages[wsLocation]);
    await execFile(process.execPath, [script.path], { cwd: root });
    expect(await readFile(lockPath, "utf8")).toBe(repairedBytes);

    await writeFile(
      join(root, wsLocation, "package.json"),
      JSON.stringify({ name: "ws", version: "8.21.0" }),
    );
    await expect(execFile(process.execPath, [script.path], { cwd: root })).rejects.toThrow(
      /ws.*8\.22\.0/u,
    );
    expect(await readFile(lockPath, "utf8")).toBe(repairedBytes);
  });

  it("patches every installed copy of a patched version, nested ones included, and no other", async () => {
    const root = await tmp();
    const patch = {
      name: "demo",
      version: "1.0.0",
      path: "patches/demo@1.0.0.patch",
      content:
        "diff --git a/index.js b/index.js\n--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n",
    };
    for (const entry of releasePatchFiles("npm", [patch])) {
      await mkdir(dirname(join(root, entry.path)), { recursive: true });
      await writeFile(join(root, entry.path), entry.content);
    }
    // A top-level copy of another version, as a portable export's own TypeScript 7 holds the
    // top level while the patched 6.0.3 sits nested under the package that requires it.
    const copies = [
      ["node_modules/demo", "2.0.0"],
      ["node_modules/a/node_modules/demo", "1.0.0"],
      ["node_modules/b/node_modules/demo", "1.0.0"],
    ] as const;
    const lock = {
      lockfileVersion: 3,
      packages: { "": { name: "app", version: "0.0.0" } } as Record<string, unknown>,
    };
    for (const [location, version] of copies) {
      await mkdir(join(root, location), { recursive: true });
      await writeFile(
        join(root, location, "package.json"),
        JSON.stringify({ name: "demo", version }),
      );
      await writeFile(join(root, location, "index.js"), "old");
      lock.packages[location] = { version };
    }
    await writeFile(join(root, "package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
    await execFile(process.execPath, ["patches/apply.mjs"], { cwd: root });
    const text = (location: string) => readFile(join(root, location, "index.js"), "utf8");
    expect(await Promise.all(copies.map(([location]) => text(location)))).toEqual([
      "old",
      "new",
      "new",
    ]);
    // A second install's postinstall finds every copy patched already.
    await execFile(process.execPath, ["patches/apply.mjs"], { cwd: root });
    expect(await text(copies[1][0])).toBe("new");
  });

  it("ships the workspace's Pi patch to created pnpm and npm projects with the repository's bytes", async () => {
    const { parse } = await import("yaml");
    const repo = fileURLToPath(new URL("../../..", import.meta.url));
    const workspace = parse(readFileSync(join(repo, "pnpm-workspace.yaml"), "utf8")) as {
      readonly patchedDependencies: Readonly<Record<string, string>>;
    };
    const [key, path] = Object.entries(workspace.patchedDependencies).find(([name]) =>
      name.startsWith("@earendil-works/pi-agent-core@"),
    )!;
    const bytes = readFileSync(join(repo, path));
    for (const manager of ["pnpm", "npm"] as const) {
      const root = await tmp();
      const fixture = await createDependencies(root);
      expect(
        await runCli(["create", "pi-patch", `--use-${manager}`], { create: fixture.dependencies }),
      ).toBe(0);
      const project = join(root, "pi-patch");
      expect(await readFile(join(project, path)), manager).toEqual(bytes);
      if (manager === "pnpm") {
        const policy = parse(await readFile(join(project, "pnpm-workspace.yaml"), "utf8")) as {
          readonly patchedDependencies: Readonly<Record<string, string>>;
        };
        expect(policy.patchedDependencies[key]).toBe(path);
      } else {
        const at = key.lastIndexOf("@");
        expect(await readFile(join(project, "patches/apply.mjs"), "utf8")).toContain(
          JSON.stringify({ name: key.slice(0, at), version: key.slice(at + 1), path }, null, 2)
            .split("\n")
            .join("\n  "),
        );
      }
    }
  });

  it("normalizes one package-name lifecycle policy and rejects malformed or repeated names", () => {
    expect(lifecycleAllowlist(["esbuild", "@scope/native"])).toEqual(["@scope/native", "esbuild"]);
    expect(() => lifecycleAllowlist(["esbuild", "esbuild"])).toThrow(/repeats esbuild/u);
    expect(() => lifecycleAllowlist(["esbuild@0.28.1"])).toThrow(/entry is invalid/u);
    expect(() => lifecycleAllowlist(["@scope"])).toThrow(/entry is invalid/u);
  });

  it("carries reviewed Pi lifecycle approvals and explicit GenAI denial into both managers", async () => {
    for (const manager of ["npm", "pnpm"] as const) {
      const root = await tmp();
      const fixture = await createDependencies(root, {
        lifecycleScripts: ["bufferutil", "esbuild", "protobufjs", "utf-8-validate"],
      });
      expect(
        await runCli(["create", "pi-project", `--use-${manager}`], {
          create: fixture.dependencies,
        }),
      ).toBe(0);
      const project = join(root, "pi-project");
      if (manager === "npm") {
        expect(
          JSON.parse(await readFile(join(project, "package.json"), "utf8")).allowScripts,
        ).toEqual({
          bufferutil: true,
          esbuild: true,
          protobufjs: true,
          "utf-8-validate": true,
          "@google/genai": false,
          workerd: false,
        });
      } else {
        const policy = await readFile(join(project, "pnpm-workspace.yaml"), "utf8");
        expect(policy).toContain("  protobufjs: true\n");
        expect(policy).toContain("  '@google/genai': false\n  'workerd': false\n");
        expect(policy).toContain(
          "packageExtensions:\n  '@electric-sql/pglite@0.5.13':\n    optionalDependencies:\n      ws: 8.22.0\n",
        );
        expect(policy).not.toContain("dangerouslyAllowAllBuilds");
      }
    }
  });

  it("dispatches to the embedded default starter and runs pnpm's install and frozen lockfile check", async () => {
    const root = await tmp();
    const warmed: string[] = [];
    const fixture = await createDependencies(root, {
      warmReleaseCompileCache: async (projectRoot) => {
        warmed.push(projectRoot);
      },
    });

    expect(await runCli(["create", "my-app"], { create: fixture.dependencies })).toBe(0);
    expect(fixture.calls).toEqual([
      { command: "pnpm", args: ["--version"], cwd: root },
      { command: "pnpm", args: ["install"], cwd: join(root, "my-app") },
      {
        command: "pnpm",
        args: ["install", "--frozen-lockfile", "--lockfile-only"],
        cwd: join(root, "my-app"),
      },
    ]);
    expect(fixture.prompts).toEqual(["intro", "progress"]);
    expect(warmed).toEqual([join(root, "my-app")]);
    const manifest = JSON.parse(await readFile(join(root, "my-app/package.json"), "utf8")) as {
      name: string;
      engines: { node: string; pnpm: string };
      karst: { createdWith: { packageManager: string } };
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-app");
    expect(manifest.engines).toEqual({ node: ">=24.15.0 <25 || 26.x", pnpm: "11.x || 12.x" });
    expect(manifest.karst.createdWith.packageManager).toBe("pnpm@12.3.4");
    expect(manifest.dependencies).toEqual({
      "@lucide/solid": SOLID["@lucide/solid"],
      "@solidjs/meta": SOLID["@solidjs/meta"],
      "@solidjs/router": SOLID["@solidjs/router"],
      "@solidjs/signals": SOLID["@solidjs/signals"],
      "@solidjs/web": SOLID["@solidjs/web"],
      "solid-js": SOLID["solid-js"],
      "drizzle-orm": "1.0.0-rc.5",
      karst: CREATE_VERSION,
    });
    expect(manifest.devDependencies).toEqual({
      "@solidjs/babel-plugin": SOLID["@solidjs/babel-plugin"],
      "@solidjs/compiler": SOLID["@solidjs/compiler"],
      "@solidjs/vite-plugin": SOLID["@solidjs/vite-plugin"],
      "@tailwindcss/vite": "4.3.2",
      "@types/node": "24.13.2",
      "filesystem-routing": "0.5.0",
      tailwindcss: "4.3.2",
      vite: "8.1.7",
    });
    expect(await readFile(join(root, "my-app/.npmrc"), "utf8")).toBe(
      "registry=http://127.0.0.1:4873/\n",
    );
    const appCss = await readFile(join(root, "my-app/src/app.css"), "utf8");
    expect(appCss).toBe(starterFile("src/app.css"));
    expect(appCss).toContain('@import "karst/catalog/theme.css";');
    expect(appCss).not.toContain("@theme default");
    expect(await readFile(join(root, "my-app/src/app.tsx"), "utf8")).toBe(
      starterFile("src/app.tsx"),
    );
    expect(JSON.parse(await readFile(join(root, "my-app/karst.config.json"), "utf8"))).toEqual({
      data: { database: { kind: "sqlite" } },
      agent: {
        protocols: ["bash", "patch", "source-edit"],
      },
      authoring: { nativeFilesystem: true },
      routing: { directory: "src/routes", pages: "files" },
    });
    expect(fixture.notes.at(-1)).toContain("pnpm start");
  });

  it("creates a history-sourced project with --no-native-filesystem", async () => {
    const folderOnlyScripts = ["dev:native", "types", "build"];
    const root = await tmp();
    const fixture = await createDependencies(root);
    const args = ["create", "history-app", "--use-pnpm", "--no-native-filesystem"];
    expect(await runCli(args, { create: fixture.dependencies })).toBe(0);
    const app = join(root, "history-app");
    const files = (await readdir(app, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(app.length + 1))
      .sort();
    expect(files).toEqual(
      [
        ".env.example",
        ".gitignore",
        ".npmrc",
        ".karst/opening.json",
        ".karst/starter.json",
        "package.json",
        ...RELEASE_PATCHES.map((patch) => patch.path),
        "pnpm-workspace.yaml",
        "karst.config.json",
        "tsconfig.json",
      ].sort(),
    );
    expect(await readFile(join(app, ".karst/opening.json"), "utf8")).toBe(
      starterOpeningText(readStarter("empty", startersDirectory())),
    );
    // Reset writes this starter again.
    expect(JSON.parse(await readFile(join(app, ".karst/starter.json"), "utf8"))).toEqual({
      schema: "karst.starter.v1",
      starter: "empty",
      nativeFilesystem: false,
    });
    expect(await readFile(join(app, "karst.config.json"), "utf8")).toBe(
      '{\n  "data": {\n    "database": {\n      "kind": "sqlite"\n    }\n  },\n  "agent": {\n    "protocols": ["bash", "patch", "source-edit"]\n  },\n  "authoring": {\n    "nativeFilesystem": false\n  },\n  "routing": {\n    "directory": "src/routes",\n    "pages": "files"\n  }\n}\n',
    );
    expect(JSON.parse(await readFile(join(app, "karst.config.json"), "utf8"))).toEqual({
      data: { database: { kind: "sqlite" } },
      agent: {
        protocols: ["bash", "patch", "source-edit"],
      },
      authoring: { nativeFilesystem: false },
      routing: { directory: "src/routes", pages: "files" },
    });
    const manifest = JSON.parse(await readFile(join(app, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    for (const script of folderOnlyScripts) expect(manifest.scripts).not.toHaveProperty(script);
    expect(manifest.scripts).toMatchObject({ start: "karst start", agent: "karst agent" });
    const message = fixture.notes.at(-1)!;
    expect(message).toContain("pnpm start");
    expect(message).toContain("sources exist only in .karst/");
    expect(message).toContain("pnpm exec karst eject <outDir>");
    expect(message).toContain("git does not track");
  });

  it("creates the UI Demo starter with --example ui-demo and refuses an unknown example", async () => {
    const root = await tmp();
    const fixture = await createDependencies(root);
    expect(
      await runCli(["create", "demo-app", "--example", "ui-demo"], {
        create: fixture.dependencies,
      }),
    ).toBe(0);
    const starter = readStarter("ui-demo", startersDirectory());
    expect(starter.files.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        "src/app-config.ts",
        "src/app.css",
        "src/app.tsx",
        "src/icons.tsx",
        "src/authentication/index.tsx",
        "src/cards/index.tsx",
        "src/dashboard/index.tsx",
        "src/mail/index.tsx",
        "src/tasks/index.tsx",
      ]),
    );
    for (const file of starter.files) {
      expect(await readFile(join(root, "demo-app", file.path), "utf8")).toBe(file.content);
    }
    // Both starters compile the same theme: the catalog's, with nothing copied from solid-ui.
    expect(starterFile("src/app.css", "ui-demo")).toBe(starterFile("src/app.css"));
    expect(fixture.notes.some((note) => note.includes("starter: ui-demo"))).toBe(true);

    const historyRoot = await tmp();
    const history = await createDependencies(historyRoot);
    expect(
      await runCli(["create", "demo-app", "--example", "ui-demo", "--no-native-filesystem"], {
        create: history.dependencies,
      }),
    ).toBe(0);
    expect(await readFile(join(historyRoot, "demo-app/.karst/opening.json"), "utf8")).toBe(
      starterOpeningText(readStarter("ui-demo", startersDirectory())),
    );

    const refused = await createDependencies(await tmp());
    expect(
      await runCli(["create", "bad-app", "--example", "blog"], { create: refused.dependencies }),
    ).toBe(2);
    expect(
      refused.notes.some((note) =>
        note.includes('unknown example "blog"; available examples: empty, melty-karts, ui-demo'),
      ),
    ).toBe(true);
  });

  it("admits a starter package create names only outside the dependency groups", async () => {
    // `ws` is in the release's overrides and `esbuild` in npm's `allowScripts`, never in a
    // dependency group, so a starter may declare either.
    for (const manager of ["pnpm", "npm"] as const) {
      const root = await tmp();
      const starters = join(root, "starters");
      await cp(join(STARTER_FIXTURES, "asset-starter"), join(starters, "asset-starter"), {
        recursive: true,
      });
      await writeFile(
        join(starters, "asset-starter/starter.json"),
        JSON.stringify({ dependencies: { "p-limit": "7.3.2", ws: "8.22.0" } }),
      );
      const fixture = await createDependencies(root, { starters });
      const args = ["create", "app", "--example", "asset-starter"];
      if (manager === "npm") args.push("--use-npm");
      expect(await runCli(args, { create: fixture.dependencies })).toBe(0);
      const manifest = JSON.parse(await readFile(join(root, "app/package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      expect(manifest.dependencies.ws).toBe("8.22.0");
    }
  });

  it("creates a starter's packages, configuration and assets in both source modes", async () => {
    const starter = readStarter("asset-starter", STARTER_FIXTURES);
    const png = starter.assets[0]!.bytes;
    for (const nativeFilesystem of [true, false]) {
      const root = await tmp();
      const fixture = await createDependencies(root, { starters: STARTER_FIXTURES });
      const args = ["create", "app", "--example", "asset-starter"];
      if (!nativeFilesystem) args.push("--no-native-filesystem");
      expect(await runCli(args, { create: fixture.dependencies })).toBe(0);
      const app = join(root, "app");
      // The install runs over the manifest that declares the starter's package; it writes the lock.
      expect(fixture.calls).toContainEqual({ command: "pnpm", args: ["install"], cwd: app });
      const manifest = JSON.parse(await readFile(join(app, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      expect(manifest.dependencies).toEqual({
        ...RELEASE_DIRECT_PACKAGES,
        karst: CREATE_VERSION,
        "p-limit": "7.3.2",
      });
      expect(JSON.parse(await readFile(join(app, "karst.config.json"), "utf8"))).toEqual({
        data: { database: { kind: "sqlite" } },
        agent: { protocols: ["bash", "patch", "source-edit"] },
        authoring: { nativeFilesystem },
        execution: { defaultExecutor: "esm" },
      });
      if (nativeFilesystem) {
        expect(new Uint8Array(await readFile(join(app, "public/logo.png")))).toEqual(png);
        expect(await readFile(join(app, "src/app.tsx"), "utf8")).toBe(starter.files[0]!.content);
      } else {
        await expect(readdir(join(app, "public"))).rejects.toMatchObject({ code: "ENOENT" });
        expect(await readFile(join(app, ".karst/opening.json"), "utf8")).toBe(
          starterOpeningText(starter),
        );
      }
    }
  });

  it("refuses a starter that declares a package create writes, in either source mode", async () => {
    // `vite` is a build tool create declares; `filesystem-routing` only folder-sourced create
    // writes, so a history-sourced create refuses it too: a starter holds in both modes or neither.
    for (const [declared, version] of [
      ["vite", "8.1.7"],
      ["filesystem-routing", "0.5.0"],
      ["solid-js", "2.0.0"],
    ] as const) {
      const root = await tmp();
      const starters = join(root, "starters");
      await cp(join(STARTER_FIXTURES, "asset-starter"), join(starters, "asset-starter"), {
        recursive: true,
      });
      await writeFile(
        join(starters, "asset-starter/starter.json"),
        JSON.stringify({ dependencies: { "p-limit": "7.3.2", [declared]: version } }),
      );
      const fixture = await createDependencies(root, { starters });
      expect(
        await runCli(["create", "app", "--example", "asset-starter", "--no-native-filesystem"], {
          create: fixture.dependencies,
        }),
      ).toBe(1);
      expect(fixture.notes.join("\n")).toContain(`starter asset-starter redeclares ${declared}`);
      expect(fixture.calls.some(({ args }) => args[0] === "install")).toBe(false);
      await expect(readdir(join(root, "app"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("refuses a starter asset a folder capture would not take, in either source mode", async () => {
    for (const nativeFilesystem of [true, false]) {
      const root = await tmp();
      const starters = join(root, "starters");
      await cp(join(STARTER_FIXTURES, "asset-starter"), join(starters, "asset-starter"), {
        recursive: true,
      });
      await writeFile(join(starters, "asset-starter/public/notes.xyz"), "notes\n");
      const fixture = await createDependencies(root, { starters });
      const args = ["create", "app", "--example", "asset-starter"];
      if (!nativeFilesystem) args.push("--no-native-filesystem");
      expect(await runCli(args, { create: fixture.dependencies })).toBe(1);
      expect(fixture.notes.join("\n")).toContain(
        "starter asset-starter: public/notes.xyz is not a project asset",
      );
      await expect(readdir(join(root, "app"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("configures file pages for the empty starter and no routing for ui-demo", async () => {
    const created = async (example: string, nativeFilesystem: boolean) => {
      const root = await tmp();
      const fixture = await createDependencies(root);
      const args = ["create", "app", "--example", example];
      if (!nativeFilesystem) args.push("--no-native-filesystem");
      expect(await runCli(args, { create: fixture.dependencies })).toBe(0);
      const read = (path: string) => readFile(join(root, "app", path), "utf8");
      const configuration = JSON.parse(await read("karst.config.json")) as { routing?: unknown };
      const tsconfig = JSON.parse(await read("tsconfig.json")) as {
        compilerOptions: { types: string[] };
      };
      const manifest = JSON.parse(await read("package.json")) as {
        devDependencies: Record<string, string>;
      };
      return {
        devDependencies: manifest.devDependencies,
        routing: configuration.routing,
        types: tsconfig.compilerOptions.types,
        vite: nativeFilesystem ? await read("vite.config.ts") : undefined,
        opening: nativeFilesystem
          ? undefined
          : (JSON.parse(await read(".karst/opening.json")) as { routing: unknown }).routing,
      };
    };
    const filePages = { directory: "src/routes", pages: "files" };
    for (const example of ["empty"]) {
      const folder = await created(example, true);
      expect(folder.routing).toEqual(filePages);
      expect(folder.types).toEqual(["vite/client", "filesystem-routing/types"]);
      expect(folder.devDependencies["filesystem-routing"]).toBe("0.5.0");
      expect(folder.vite).toContain('import { fileRoutes } from "filesystem-routing/vite";');
      expect(folder.vite).toContain(
        'plugins: [solid({ start: true, diagnostics: true, extensions: [".tsx"] }), fileRoutes({ codeSplitting: false }), tailwindcss()],',
      );
      const history = await created(example, false);
      expect(history.routing).toEqual(filePages);
      expect(history.opening).toEqual(filePages);
      // No `dev:native` reads the folder, so no plugin or its types are installed.
      expect(history.types).toEqual(["vite/client"]);
      expect(history.devDependencies).not.toHaveProperty("filesystem-routing");
    }
    const demo = await created("ui-demo", true);
    expect(demo.routing).toBeUndefined();
    expect(demo.types).toEqual(["vite/client"]);
    expect(demo.vite).not.toContain("fileRoutes");
    expect(demo.vite).toContain(
      "plugins: [solid({ start: true, diagnostics: true }), tailwindcss()],",
    );
    const demoHistory = await created("ui-demo", false);
    expect(demoHistory.routing).toBeUndefined();
    expect(demoHistory.opening).toBeNull();
  });

  it("writes SQLite for a created project and for the browser image", () => {
    const kindIn = (template: ReturnType<typeof embeddedTemplate>) =>
      (
        JSON.parse(template.files.find((file) => file.path === "karst.config.json")!.content) as {
          data: { database: { kind: string } };
        }
      ).data.database.kind;
    expect(kindIn(embeddedTemplate("app", CREATE_VERSION, "npm", "12.3.4", undefined, []))).toBe(
      "sqlite",
    );
    expect(
      kindIn(embeddedTemplate("app", CREATE_VERSION, "npm", "12.3.4", undefined, [], false, null)),
    ).toBe("sqlite");
  });

  it("keeps the default create structure consistent with the folder-sourced template", async () => {
    const folder = embeddedTemplate("app", CREATE_VERSION, "pnpm", "12.3.4", undefined, [
      "esbuild",
    ]);
    const explicit = embeddedTemplate(
      "app",
      CREATE_VERSION,
      "pnpm",
      "12.3.4",
      undefined,
      ["esbuild"],
      true,
    );
    expect(explicit).toEqual(folder);
    const paths = folder.files.map((entry) => entry.path);
    expect(paths.slice(0, 7)).toEqual([
      ".env.example",
      ".gitignore",
      "TYPES.md",
      "public/.gitkeep",
      "karst.config.json",
      "tsconfig.json",
      "vite.config.ts",
    ]);
    expect(paths).not.toContain(".karst/opening.json");
    expect(
      JSON.parse(folder.files.find((entry) => entry.path === ".karst/starter.json")!.content),
    ).toEqual({
      schema: "karst.starter.v1",
      starter: "empty",
      nativeFilesystem: true,
    });
    const manifest = JSON.parse(
      folder.files.find((entry) => entry.path === "package.json")!.content,
    ) as {
      scripts: Record<string, string>;
    };
    expect(Object.keys(manifest.scripts)).toEqual([
      "start",
      "dev:native",
      "agent",
      "karst:inspect",
      "types",
      "build",
    ]);
  });

  it("writes no starter file for the browser image's starter-free history-sourced tree", () => {
    const paths = embeddedTemplate(
      "starter",
      CREATE_VERSION,
      "pnpm",
      "12.3.4",
      undefined,
      [],
      false,
      null,
    ).files.map((entry) => entry.path);
    expect(paths).toContain("package.json");
    expect(paths.filter((path) => path.startsWith("src/") || path.startsWith(".karst/"))).toEqual(
      [],
    );
    // The selected starter bundle carries its routing (`starter-bundles.ts`).
    const configuration = embeddedTemplate(
      "starter",
      CREATE_VERSION,
      "pnpm",
      "12.3.4",
      undefined,
      [],
      false,
      null,
    ).files.find((entry) => entry.path === "karst.config.json")!;
    expect(JSON.parse(configuration.content)).not.toHaveProperty("routing");
  });

  it("writes the release's closure pins as pnpm parent-scoped and npm top-level overrides", () => {
    const pins = [
      {
        parent: "@kobalte/core",
        parentVersion: "2.0.0-alpha.2",
        dependency: "@floating-ui/dom",
        version: "1.7.6",
      },
      {
        parent: "@solid-primitives/focus",
        parentVersion: "1.0.0-next.4",
        dependency: "@solid-primitives/event-listener",
        version: "3.0.0-next.3",
      },
      {
        parent: "@kobalte/core",
        parentVersion: "2.0.0-alpha.2",
        dependency: "@internationalized/number",
        version: "3.6.8",
      },
      {
        parent: "cmdk-solid",
        parentVersion: "2.0.0-rc.0",
        dependency: "@kobalte/core",
        version: "2.0.0-alpha.2",
      },
    ];
    const content = (manager: "npm" | "pnpm", path: string) =>
      embeddedTemplate(
        "app",
        CREATE_VERSION,
        manager,
        "12.3.4",
        undefined,
        [],
        true,
        "empty",
        pins,
      ).files.find((entry) => entry.path === path)!.content;
    const workspace = content("pnpm", "pnpm-workspace.yaml");
    expect(workspace).toContain("  '@kobalte/core@2.0.0-alpha.2>@floating-ui/dom': 1.7.6\n");
    expect(workspace).toContain(
      "  '@solid-primitives/focus@1.0.0-next.4>@solid-primitives/event-listener': 3.0.0-next.3\n",
    );
    expect(workspace).toContain(`  'solid-js>@solidjs/signals': ${SOLID["@solidjs/signals"]}\n`);
    // In key order: npm takes the first rule a key matches, so the pin rules come first.
    expect(
      Object.entries(
        (JSON.parse(content("npm", "package.json")) as { overrides: object }).overrides,
      ),
    ).toEqual([
      ["@floating-ui/dom@^1.7.6", "1.7.6"],
      ["@solid-primitives/event-listener@^3.0.0-next.3", "3.0.0-next.3"],
      ["@internationalized/number@^3.6.8", "3.6.8"],
      ["@kobalte/core@^2.0.0-alpha.2", "2.0.0-alpha.2"],
      ["@solidjs/signals", SOLID["@solidjs/signals"]],
      ["ws", "8.22.0"],
    ]);
    const twoVersions = [pins[0]!, { ...pins[0]!, version: "1.8.0" }];
    const create = (manager: "npm" | "pnpm") => () =>
      embeddedTemplate("app", CREATE_VERSION, manager, "12.3.4", undefined, [], true, "empty", [
        ...twoVersions,
      ]);
    expect(create("pnpm")).toThrow(/conflicts/u);
    expect(create("npm")).toThrow(/KST_RELEASE_PIN_CONFLICT/u);
  });

  it("validates --no-native-filesystem like the other boolean flags", async () => {
    for (const args of [
      ["create", "bad-app", "--no-native-filesystem=true"],
      ["create", "bad-app", "--no-native-filesystem", "--no-native-filesystem"],
    ]) {
      const root = await tmp();
      const errors: string[] = [];
      const fixture = await createDependencies(root, {
        io: { out: () => undefined, error: (message) => errors.push(message) },
      });
      expect(await runCli(args, { create: fixture.dependencies })).toBe(2);
      expect(errors.join("\n")).toMatch(/no-native-filesystem/u);
      await expect(lstat(join(root, "bad-app"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("creates from a cached local release without registry configuration", async () => {
    const root = await tmp();
    const archive = join(root, "cached-karst.tgz");
    const archiveBytes = Buffer.from("local release archive\n");
    await writeFile(archive, archiveBytes);
    const fixture = await createDependencies(root, {
      registryUrl: "",
      localRelease: {
        path: archive,
        version: CREATE_VERSION,
        integrity: `sha512-${createHash("sha512").update(archiveBytes).digest("base64")}`,
      },
    });

    expect(await runCli(["create", "local-app"], { create: fixture.dependencies })).toBe(0);
    const project = join(root, "local-app");
    const manifest = JSON.parse(await readFile(join(project, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(manifest.dependencies.karst).toBe("file:.karst-release/karst.tgz");
    expect(await readFile(join(project, ".karst-release/karst.tgz"))).toEqual(archiveBytes);
    expect(await readFile(join(project, ".npmrc"), "utf8")).toBe("");
    expect(await readFile(join(project, ".gitignore"), "utf8")).toContain(".karst-release/\n");
  });

  it("discovers only an integrity-matching local release for the running version", async () => {
    const home = await tmp();
    const directory = localReleaseDirectory(CREATE_VERSION, home);
    const archive = Buffer.from("cached exact release\n");
    const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "karst.tgz"), archive);
    await writeFile(
      join(directory, "release.json"),
      `${JSON.stringify({
        schema: "karst.local-release.v1",
        version: CREATE_VERSION,
        integrity,
      })}\n`,
    );

    expect(discoverLocalRelease(CREATE_VERSION, home)).toEqual({
      path: join(directory, "karst.tgz"),
      integrity,
      version: CREATE_VERSION,
    });
    await writeFile(join(directory, "karst.tgz"), "tampered\n");
    expect(() => discoverLocalRelease(CREATE_VERSION, home)).toThrow(/integrity/u);
  });

  it("sanitizes bootstrap-only manager configuration before child installs", async () => {
    const root = await tmp();
    const inherited = {
      NODE_OPTIONS: "--import=/tmp/bootstrap-loader.mjs",
      npm_config_allow_scripts: "esbuild@0.28.1",
      NPM_CONFIG_ALLOW_SCRIPTS: "esbuild@0.28.1",
      pnpm_config_allow_build: "esbuild",
      pnpm_config_strict_dep_builds: "false",
      PNPM_CONFIG_STRICT_DEP_BUILDS: "false",
      npm_config_strict_allow_scripts: "false",
      NPM_CONFIG_STRICT_ALLOW_SCRIPTS: "false",
      npm_config_user_agent: "npm/11.18.0 node/v24.16.0",
      npm_config_global: "true",
      npm_config_local_prefix: "/tmp/bootstrap-project",
      npm_config_node_gyp: "/tmp/bootstrap-node-gyp.mjs",
      npm_config_npm_version: "11.18.0",
      npm_execpath: "/tmp/bootstrap-npm-cli.js",
      NPM_CONFIG_PREFIX: "/tmp/bootstrap-prefix",
      // The host's photo search key, which no package script may read.
      UNSPLASH_ACCESS_KEY: "host-only",
    };
    const sanitized = sanitizeInstallEnvironment({
      ...inherited,
      npm_config_registry: "http://127.0.0.1:4873/",
    });
    for (const key of Object.keys(inherited)) expect(sanitized[key]).toBeUndefined();
    expect(sanitized.npm_config_registry).toBe("http://127.0.0.1:4873/");

    const previous = new Map(Object.keys(inherited).map((key) => [key, process.env[key]]));
    Object.assign(process.env, inherited);
    try {
      for (const manager of ["npm", "pnpm"] as const) {
        const environments: NodeJS.ProcessEnv[] = [];
        const runner: ProcessRunner = {
          async run(_command, _args, _cwd, environment = process.env) {
            environments.push({ ...environment });
            return { exitCode: 0, stdout: "12.0.0\n" };
          },
        };
        await probePackageManager(manager, root, runner);
        await installDependencies(manager, root, runner, {});
        expect(environments).toHaveLength(3);
        for (const environment of environments) {
          for (const key of Object.keys(inherited)) expect(environment[key]).toBeUndefined();
        }
      }
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("detects pnpm from the bootstrap user-agent and accepts an explicit npm override without prompting", async () => {
    const root = await tmp();
    const fixture = await createDependencies(root);
    expect(await runCli(["create", "pnpm-app"], { create: fixture.dependencies })).toBe(0);
    expect(fixture.calls).toEqual([
      { command: "pnpm", args: ["--version"], cwd: root },
      { command: "pnpm", args: ["install"], cwd: join(root, "pnpm-app") },
      {
        command: "pnpm",
        args: ["install", "--frozen-lockfile", "--lockfile-only"],
        cwd: join(root, "pnpm-app"),
      },
    ]);
    expect(await readFile(join(root, "pnpm-app/pnpm-workspace.yaml"), "utf8")).toBe(
      `packages:\n  - .\noverrides:\n  'solid-js>@solidjs/signals': ${SOLID["@solidjs/signals"]}\n` +
        "packageExtensions:\n  '@electric-sql/pglite@0.5.13':\n    optionalDependencies:\n      ws: 8.22.0\n" +
        "allowBuilds:\n  esbuild: true\n  '@google/genai': false\n  'workerd': false\n" +
        (RELEASE_PATCHES.length === 0 ? "" : "patchedDependencies:\n") +
        RELEASE_PATCHES.map((patch) => {
          const key = `${patch.name}@${patch.version}`;
          return `  ${key.startsWith("@") ? `'${key}'` : key}: ${patch.path}\n`;
        }).join(""),
    );
    for (const patch of RELEASE_PATCHES) {
      expect(await readFile(join(root, "pnpm-app", patch.path), "utf8")).toBe(patch.content);
    }
    expect(await readFile(join(root, "pnpm-app/.npmrc"), "utf8")).toBe(
      "registry=http://127.0.0.1:4873/\n",
    );

    const npmRoot = await tmp();
    const npmFixture = await createDependencies(npmRoot);
    expect(
      await runCli(["create", "npm-app", "--use-npm"], { create: npmFixture.dependencies }),
    ).toBe(0);
    expect(npmFixture.calls.map(({ command, args }) => [command, ...args])).toEqual([
      ["npm", "--version"],
      ["npm", "install"],
      ["npm", "ci", "--dry-run"],
    ]);
    const npmManifest = JSON.parse(
      await readFile(join(npmRoot, "npm-app/package.json"), "utf8"),
    ) as { dependencies: Record<string, string>; overrides: Record<string, unknown> };
    expect(npmManifest.dependencies["@solidjs/signals"]).toBe(SOLID["@solidjs/signals"]);
    expect(npmManifest.overrides).toEqual({
      "@solidjs/signals": SOLID["@solidjs/signals"],
      ws: "8.22.0",
    });
    expect(npmFixture.prompts).toEqual(["intro", "progress"]);
  });

  it("rejects a credentialed or non-loopback registry before creating a target", async () => {
    const root = await tmp();
    const output: string[] = [];
    const fixture = await createDependencies(root, {
      registryUrl: "http://user:secret@127.0.0.1:4873/",
      io: { out: (message) => output.push(message), error: (message) => output.push(message) },
    });
    expect(await runCli(["create", "credentialed"], { create: fixture.dependencies })).toBe(2);
    await expect(lstat(join(root, "credentialed"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(output.join("\n")).not.toContain("secret");
  });

  it("accepts only the root path of a canonical loopback registry", () => {
    expect(canonicalRegistryUrl("http://127.0.0.1:4873")).toBe("http://127.0.0.1:4873/");
    for (const value of [
      "http://127.0.0.1:4873/packages",
      "http://127.0.0.1:4873/packages/",
      "http://127.0.0.1:4873/%2e%2e/",
    ]) {
      expect(() => canonicalRegistryUrl(value)).toThrow(/registry/u);
    }
  });

  it.each([
    ["platform", { ...SUPPORTED_CREATE_ENVIRONMENT, platform: "win32" }],
    ["architecture", { ...SUPPORTED_CREATE_ENVIRONMENT, architecture: "ia32" }],
    [
      "macOS architecture",
      { ...SUPPORTED_CREATE_ENVIRONMENT, platform: "darwin", architecture: "ia32" },
    ],
    ["libc", { ...SUPPORTED_CREATE_ENVIRONMENT, libc: "musl" }],
    ["node 24 below sqlite floor", { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion: "24.14.1" }],
    ["node 24 prerelease", { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion: "24.15.0-beta.1" }],
    ["node 26 prerelease", { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion: "26.0.0-beta.1" }],
    ["node major below range", { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion: "23.16.0" }],
    ["node major between ranges", { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion: "25.1.0" }],
    ["node major above range", { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion: "27.0.0" }],
  ])(
    "rejects unsupported create environment (%s) before target mutation",
    async (_name, environment) => {
      const root = await tmp();
      const fixture = await createDependencies(root, { environment });
      expect(await runCli(["create", "unsupported"], { create: fixture.dependencies })).toBe(2);
      expect(fixture.calls).toEqual([]);
      await expect(lstat(join(root, "unsupported"))).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it.each([
    ["a Linux arm64 glibc", { ...SUPPORTED_CREATE_ENVIRONMENT, architecture: "arm64" }],
    [
      "a macOS arm64",
      {
        ...SUPPORTED_CREATE_ENVIRONMENT,
        platform: "darwin",
        architecture: "arm64",
        libc: "unknown",
      },
    ],
    [
      "a macOS x64",
      { ...SUPPORTED_CREATE_ENVIRONMENT, platform: "darwin", architecture: "x64", libc: "unknown" },
    ],
  ])("accepts %s host", async (_name, environment) => {
    const root = await tmp();
    const fixture = await createDependencies(root, { environment });
    expect(await runCli(["create", "other-host"], { create: fixture.dependencies })).toBe(0);
  });

  it("refuses a project path with whitespace on macOS, before target mutation, and allows it on Linux", async () => {
    const parent = join(await tmp(), "My Apps");
    await mkdir(parent);
    const darwin = await createDependencies(parent, {
      environment: { ...SUPPORTED_CREATE_ENVIRONMENT, platform: "darwin", libc: "unknown" },
    });
    expect(await runCli(["create", "spaced"], { create: darwin.dependencies })).toBe(2);
    expect(darwin.calls).toEqual([]);
    expect(darwin.notes).toContain(
      `error:on macOS a Karst project path cannot contain whitespace; move the project to a path without spaces: ${join(parent, "spaced")}`,
    );
    await expect(lstat(join(parent, "spaced"))).rejects.toMatchObject({ code: "ENOENT" });
    const linux = await createDependencies(parent);
    expect(await runCli(["create", "spaced"], { create: linux.dependencies })).toBe(0);
  });

  it("start refuses a project path with whitespace on macOS before the lease or the service", async () => {
    const root = join(await tmp(), "My App");
    await mkdir(root);
    const run = async (platform: NodeJS.Platform): Promise<string[]> => {
      const errors: string[] = [];
      await runCli(["start"], {
        project: {
          cwd: root,
          projectFs: nodeProjectRootFileSystem,
          controlChannel: nodeDuplexChannel,
          waitForShutdown: () => ({ wait: Promise.resolve(), cancel: () => undefined }),
          startProjectService: () => Promise.reject(new Error("the service must not start")),
          io: { out: () => undefined, error: (message) => errors.push(message) },
          platform,
        },
      });
      return errors;
    };
    const darwin = (await run("darwin")).join("\n");
    expect(darwin).toMatch(/^KST_PROJECT_PATH_UNSUPPORTED:/mu);
    expect(darwin).toContain("repair=move-project-path");
    expect(darwin).toContain('"reason":"whitespace-on-macos"');
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
    // Linux admits the path and refuses only what it would refuse anyway: no karst.config.json.
    expect((await run("linux")).join("\n")).toMatch(/^KST_PROJECT_ROOT_MISSING:/mu);
  });

  describe.skipIf(process.env["KARST_TOOLCHAIN_COMPATIBILITY"] !== "1")(
    "toolchain compatibility",
    () => {
      it.each([
        ["pnpm", "24.16.0", "11.9.4"],
        ["pnpm", "24.16.0", "12.3.4"],
        ["pnpm", "26.8.1", "11.9.4"],
        ["pnpm", "26.8.1", "12.3.4"],
        ["npm", "24.16.0", "11.18.0"],
        ["npm", "24.16.0", "12.0.2"],
        ["npm", "26.8.1", "11.18.0"],
        ["npm", "26.8.1", "12.0.2"],
      ] as const)(
        "accepts %s on Node %s at version %s",
        async (manager, nodeVersion, observedVersion) => {
          const root = await tmp();
          const fixtureCalls: { command: string; args: readonly string[]; cwd: string }[] = [];
          const fixture = await createDependencies(root, {
            environment: { ...SUPPORTED_CREATE_ENVIRONMENT, nodeVersion },
            processRunner: {
              async run(command, args, cwd) {
                fixtureCalls.push({ command, args, cwd });
                return args[0] === "--version"
                  ? { exitCode: 0, stdout: `${observedVersion}\n` }
                  : { exitCode: 0 };
              },
            },
          });
          const managerFlag = manager === "npm" ? ["--use-npm"] : [];
          expect(
            await runCli(["create", "supported-manager", ...managerFlag], {
              create: fixture.dependencies,
            }),
          ).toBe(0);
          expect(fixtureCalls).toHaveLength(3);
          expect(fixtureCalls[0]).toMatchObject({
            command: manager,
            args: ["--version"],
            cwd: root,
          });
          const manifest = JSON.parse(
            await readFile(join(root, "supported-manager/package.json"), "utf8"),
          ) as {
            engines: Record<string, string>;
            karst: { createdWith: { packageManager: string } };
          };
          expect(manifest.engines).toEqual({
            node: ">=24.15.0 <25 || 26.x",
            [manager]: "11.x || 12.x",
          });
          expect(manifest.karst.createdWith.packageManager).toBe(`${manager}@${observedVersion}`);
        },
      );
    },
  );

  it.each([
    ["pnpm", "10.9.4"],
    ["pnpm", "13.0.0"],
    ["pnpm", "11.9.4\nextra output"],
    ["npm", "10.9.4"],
    ["npm", "13.0.0"],
  ] as const)(
    "rejects unsupported or malformed %s output %j before target mutation",
    async (manager, reportedVersion) => {
      const root = await tmp();
      const fixture = await createDependencies(root, {
        processRunner: {
          async run(_command, args) {
            return args[0] === "--version"
              ? { exitCode: 0, stdout: `${reportedVersion}\n` }
              : { exitCode: 0 };
          },
        },
      });
      expect(
        await runCli(["create", "wrong-manager", `--use-${manager}`], {
          create: fixture.dependencies,
        }),
      ).toBe(2);
      await expect(lstat(join(root, "wrong-manager"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(fixture.notes.some((message) => /(?:npm|pnpm) start/u.test(message))).toBe(false);
    },
  );

  it("keeps target materialization transactional and preserves occupied bytes", async () => {
    const root = await tmp();
    const occupied = join(root, "occupied");
    await writeFile(occupied, "keep this file\n");
    const fixture = await createDependencies(root);
    expect(await runCli(["create", "occupied"], { create: fixture.dependencies })).toBe(2);
    expect(await readFile(occupied, "utf8")).toBe("keep this file\n");

    const raced = join(root, "raced");
    await mkdir(raced);
    const racedFixture = await createDependencies(root, {
      materializeHooks: {
        beforePublish: async (target) => writeFile(join(target, "foreign.txt"), "foreign\n"),
      },
    });
    expect(await runCli(["create", "raced"], { create: racedFixture.dependencies })).toBe(2);
    expect(await readFile(join(raced, "foreign.txt"), "utf8")).toBe("foreign\n");
  });

  it("treats a target holding only Finder's .DS_Store as empty and keeps it", async () => {
    const root = await tmp();
    const finder = join(root, "finder");
    await mkdir(finder);
    await writeFile(join(finder, ".DS_Store"), "made with the folder\n");
    const fixture = await createDependencies(root, {
      materializeHooks: {
        // Finder writes into a folder it shows, also while create writes.
        beforePublish: (target) => writeFile(join(target, ".DS_Store"), "before publish\n"),
        targetReady: ({ path }) => writeFileSync(join(path, ".DS_Store"), "while writing\n"),
      },
    });
    expect(await runCli(["create", "finder"], { create: fixture.dependencies })).toBe(0);
    expect(await readFile(join(finder, ".DS_Store"), "utf8")).toBe("while writing\n");
    expect(await readFile(join(finder, "package.json"), "utf8")).toContain(CREATE_VERSION);

    const occupied = join(root, "occupied");
    await mkdir(occupied);
    await writeFile(join(occupied, ".DS_Store"), "finder\n");
    await writeFile(join(occupied, "notes.txt"), "keep\n");
    const refused = await createDependencies(root);
    expect(await runCli(["create", "occupied"], { create: refused.dependencies })).toBe(2);
    expect(refused.notes).toContain(`error:target is not empty: ${occupied}`);
    expect((await readdir(occupied)).sort()).toEqual([".DS_Store", "notes.txt"]);
  });

  it.each([
    ["npm", "--use-npm", "initial"],
    ["npm", "--use-npm", "frozen"],
    ["pnpm", "--use-pnpm", "initial"],
    ["pnpm", "--use-pnpm", "frozen"],
  ])("does not report success after %s %s failure", async (manager, flag, failureStage) => {
    const root = await tmp();
    const calls: { command: string; args: readonly string[]; cwd: string }[] = [];
    const fixture = await createDependencies(root, {
      processRunner: {
        async run(command, args, cwd) {
          calls.push({ command, args, cwd });
          if (args[0] === "--version") {
            return { exitCode: 0, stdout: `${managerVersion(command)}\n` };
          }
          const frozen = args.includes("--dry-run") || args.includes("--frozen-lockfile");
          if (
            (failureStage === "initial" && args[0] === "install" && !frozen) ||
            (failureStage === "frozen" && frozen)
          ) {
            return { exitCode: 7 };
          }
          return { exitCode: 0 };
        },
      },
    });
    const targetName = `${manager}-${failureStage}`;
    expect(await runCli(["create", targetName, flag], { create: fixture.dependencies })).toBe(1);
    expect(calls[0]).toMatchObject({ command: manager, args: ["--version"], cwd: root });
    expect(fixture.notes.some((message) => /(?:npm|pnpm) start/u.test(message))).toBe(false);
    expect(fixture.notes.some((message) => message.includes("exit code 7"))).toBe(true);
    expect(calls.map(({ args }) => args[0])).toEqual(
      failureStage === "initial"
        ? ["--version", "install"]
        : ["--version", "install", manager === "npm" ? "ci" : "install"],
    );
    if (failureStage === "frozen") {
      expect(calls.at(-1)?.args).toEqual(
        manager === "npm"
          ? ["ci", "--dry-run"]
          : ["install", "--frozen-lockfile", "--lockfile-only"],
      );
    }
    expect(await readFile(join(root, targetName, "package.json"), "utf8")).toContain(
      CREATE_VERSION,
    );
  });

  it("keeps the template deterministic and free of workspace imports", async () => {
    const firstRoot = await tmp();
    const secondRoot = await tmp();
    const first = await createDependencies(firstRoot);
    const second = await createDependencies(secondRoot);
    expect(
      await runCli(["create", "default-app", "--use-pnpm"], { create: first.dependencies }),
    ).toBe(0);
    expect(
      await runCli(["create", "default-app", "--use-pnpm"], { create: second.dependencies }),
    ).toBe(0);
    const firstFiles = [
      ".env.example",
      ".gitignore",
      ".npmrc",
      ".karst/starter.json",
      "package.json",
      ...RELEASE_PATCHES.map((patch) => patch.path),
      "pnpm-workspace.yaml",
      "public/.gitkeep",
      "src/app-config.ts",
      "src/app.css",
      "src/app.tsx",
      "karst.config.json",
      "tsconfig.json",
      "vite.config.ts",
    ];
    for (const file of firstFiles) {
      const firstPath = join(firstRoot, "default-app", file);
      const secondPath = join(secondRoot, "default-app", file);
      const firstValue = await readFile(firstPath);
      const secondValue = await readFile(secondPath);
      expect(firstValue).toEqual(secondValue);
      expect(firstValue.toString("utf8")).not.toContain("workspace:");
      expect(firstValue.toString("utf8")).not.toContain("@karst/");
    }
    const generatedTsconfig = JSON.parse(
      (await readFile(join(firstRoot, "default-app/tsconfig.json"))).toString("utf8"),
    ) as { compilerOptions?: { allowImportingTsExtensions?: unknown } };
    expect(generatedTsconfig.compilerOptions?.allowImportingTsExtensions).toBe(true);
    const generatedConfiguration = JSON.parse(
      (await readFile(join(firstRoot, "default-app/karst.config.json"))).toString("utf8"),
    ) as { data?: { database?: { kind?: unknown } } };
    expect(generatedConfiguration.data?.database?.kind).toBe("sqlite");
    const app = await readFile(join(firstRoot, "default-app/src/app.tsx"), "utf8");
    expect(app).toBe(starterFile("src/app.tsx"));
    // The entry's one catalog import records the app's metadata and renders ErrorState, the root
    // Errored's fallback for a failed page.
    expect(app.match(/^import .* from "karst\/catalog";$/gmu)).toEqual([
      'import { ErrorState, provideApp } from "karst/catalog";',
    ]);
    expect(await readFile(join(firstRoot, "default-app/src/app.css"), "utf8")).toBe(
      starterFile("src/app.css"),
    );
  });

  it("keeps the default empty starter's home page themed without catalog components", () => {
    const selectedPaths = [
      "src/app-config.ts",
      "src/app.css",
      "src/app.tsx",
      "src/router.ts",
      "src/routes/index.tsx",
    ] as const;
    const defaultCss = starterFile("src/app.css");
    const defaultHome = starterFile("src/routes/index.tsx");

    const source = readStarter("empty", startersDirectory());
    expect(source.files.map((file) => file.path)).toEqual([...selectedPaths]);

    expect(defaultHome).toContain('<main class="min-h-screen" />');
    expect(defaultHome).not.toMatch(/karst\/catalog/);

    const template = embeddedTemplate("app", CREATE_VERSION, "pnpm", "11.3.0", undefined, []);
    for (const file of source.files) {
      const embedded = template.files.find((entry) => entry.path === file.path);
      expect(embedded?.content).toBe(file.content);
    }
    // The starter carries no theme material: no notice, and `tw-animate-css` arrives with `karst`.
    expect(template.files.some((file) => file.path === "THIRD-PARTY-NOTICES.md")).toBe(false);
    const manifest = JSON.parse(
      template.files.find((file) => file.path === "package.json")?.content ?? "{}",
    ) as {
      readonly dependencies?: Record<string, string>;
      readonly devDependencies?: Record<string, string>;
    };
    expect(Object.hasOwn(manifest.dependencies ?? {}, "tw-animate-css")).toBe(false);
    expect(Object.hasOwn(manifest.devDependencies ?? {}, "tw-animate-css")).toBe(false);

    // The starter imports the catalog theme; the theme itself is the catalog's `theme.css` export.
    expect(defaultCss).toBe('@import "tailwindcss";\n@import "karst/catalog/theme.css";\n');
    const themeCss = readFileSync(new URL("../../catalog/src/theme.css", import.meta.url), "utf8");
    expect(themeCss).not.toContain('@import "tailwindcss"');
    expect(themeCss).toContain('@import "tw-animate-css";');
    expect(themeCss).toContain(
      "@custom-variant dark (&:where(.dark, .dark *, [data-kb-theme=dark], [data-kb-theme=dark] *));",
    );
    expect(themeCss).toContain(".dark,");
    expect(themeCss).toContain('[data-kb-theme="dark"]');
    expect(themeCss).toContain("--primary: oklch(0.24 0.008 264);");
    expect(themeCss).toContain("--background: oklch(0.965 0.003 264);");
    expect(themeCss).toContain("--color-primary: var(--primary);");
    expect(themeCss).toContain("--radius: 0.5rem;");
    expect(themeCss).toContain("--radius-xs: calc(var(--radius) - 4px);");
    expect(themeCss).toContain("--radius-sm: calc(var(--radius) - 2px);");
    expect(themeCss).toContain("--radius-md: var(--radius);");
    expect(themeCss).toContain("--radius-lg: calc(var(--radius) + 4px);");
    expect(themeCss).toContain("--radius-xl: calc(var(--radius) + 6px);");
    expect(themeCss).toContain(
      "--animate-kb-collapsible-down: kb-collapsible-down 0.2s cubic-bezier(0.25, 1, 0.3, 1);",
    );
    expect(themeCss).toContain(
      "--animate-kb-collapsible-up: kb-collapsible-up 0.2s cubic-bezier(0.25, 1, 0.3, 1) forwards;",
    );
    expect(themeCss).toContain("@keyframes accordion-down");
    expect(themeCss).toContain("@keyframes accordion-up");
    expect(themeCss).toContain("@keyframes kb-collapsible-down");
    expect(themeCss).toContain("@keyframes kb-collapsible-up");
    expect(themeCss).toContain("height: var(--kb-accordion-content-height);");
    expect(themeCss).toContain("@apply border-border outline-ring/50;");
    expect(themeCss).toContain("@apply bg-background text-foreground;");
    expect(themeCss).not.toContain("@plugin");
    expect(themeCss).not.toContain("@kobalte/tailwindcss");
    expect(themeCss).not.toContain("Geist");
    expect(themeCss).not.toContain("@font-face");
    // The base layer thins every scroller.
    expect(themeCss).toContain("scrollbar-width: thin;");
    expect(themeCss).not.toContain("corvu");
    expect(themeCss).not.toContain("@utility container");
    expect(themeCss).not.toContain("@utility step");
    // The theme names DM Sans; its faces are the project shell's assets and an export's karst/fonts/.
    expect(themeCss).toContain('--font-sans:\n    "DM Sans Variable", ui-sans-serif,');
    // The menus and the navigation menu enter through tw-animate; the theme's own content keys are gone.
    expect(themeCss).not.toContain("--animate-content-show");

    // The theme's attribution travels with the theme: the catalog notice, which release assembly
    // copies into the release `THIRD_PARTY_NOTICES.md`.
    const notice = readFileSync(
      new URL("../../catalog/src/solid/NOTICE.md", import.meta.url),
      "utf8",
    );
    expect(notice).toContain(
      "`packages/catalog/src/theme.css` is adapted from `apps/docs/src/styles/app.css`",
    );
    expect(notice).toContain("21ba4fa59b775a8bf9ee8249883de34aba1cf807");
    expect(notice).toContain("MIT License");
    expect(notice).toContain("Copyright (c) 2023 shadcn");
    expect(notice).toContain("Copyright (c) 2023 Stefan E-K");
    expect(notice).toContain(
      "The above copyright notice and this permission notice shall be included",
    );
    expect(source.files.some((file) => file.path === "THIRD-PARTY-NOTICES.md")).toBe(false);
  });
});

describe("capServiceMallocArenas", () => {
  const host = (env: NodeJS.ProcessEnv, channel?: object) => {
    const execve = vi.fn();
    return { execve, current: { platform: "linux" as const, env, channel, execve } as never };
  };

  it("re-executes a service-hosting command once with two malloc arenas and FFI where Node has it", () => {
    const ffi = process.allowedNodeEnvironmentFlags.has("--experimental-ffi")
      ? ["--experimental-ffi"]
      : [];
    for (const command of ["start", "agent"]) {
      const { execve, current } = host({ PATH: "/bin" });
      capServiceMallocArenas([command], current);
      expect(execve).toHaveBeenCalledWith(
        process.execPath,
        [process.execPath, ...process.execArgv, ...ffi, ...process.argv.slice(1)],
        { PATH: "/bin", MALLOC_ARENA_MAX: "2" },
      );
    }
  });

  it("keeps a set limit, an IPC channel and other commands as they are", () => {
    for (const [argv, env, channel] of [
      [["start"], { MALLOC_ARENA_MAX: "8" }, undefined],
      [["start"], {}, {}],
      [["inspect"], {}, undefined],
    ] as const) {
      const { execve, current } = host(env, channel);
      capServiceMallocArenas(argv, current);
      expect(execve).not.toHaveBeenCalled();
    }
  });
});
