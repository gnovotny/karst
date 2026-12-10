/**
 * npm installs Karst runs resolve only versions published at or before the release's resolution
 * cutoff: a loopback registry holds a transitive dependency at an old version and a newer one
 * published after the cutoff, and every install gets the old one; a range with no version before
 * the cutoff fails the install. pnpm installs take pnpm's own default release age, which Karst
 * does not change. Real npm and pnpm, no network.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  installDependencies,
  nodeProcessRunner,
  PROCESS_RUNNER_STDIO,
  type ProcessRunner,
} from "../src/create.js";
import {
  npmPublishTime,
  npmConfiguredBound,
  releaseResolutionEnvironment,
} from "../src/release-resolution.js";
import { startDatedRegistry, type DatedRegistry } from "./helpers/dated-registry.js";
import { npmPackArchive } from "./helpers/runtime-archive.js";

const OLD = "2026-01-01T00:00:00.000Z";
const CUTOFF = "2026-03-01T00:00:00.000Z";
const KARST_PUBLISHED = "2026-03-02T12:00:00.000Z";
const NEWER = "2026-06-01T00:00:00.000Z";
const VERSION = `0.0.0-dev.g${"a".repeat(40)}`;
const LOCAL_KARST = "file:.karst-release/karst.tgz";
// A release built minutes ago, and a version younger than pnpm's default one-day release age
// but older than that release.
const RECENT_CUTOFF = new Date(Date.now() - 10 * 60_000).toISOString();
const HOURS_OLD = new Date(Date.now() - 2 * 3_600_000).toISOString();

let registry: DatedRegistry;
let root: string;

beforeAll(async () => {
  registry = await startDatedRegistry([
    { name: "cut-leaf", version: "1.0.0", published: OLD },
    { name: "cut-leaf", version: "1.1.0", published: NEWER },
    { name: "cut-mid", version: "1.0.0", published: OLD, dependencies: { "cut-leaf": "^1.0.0" } },
    // Only a version outside the range predates the cutoff.
    { name: "cut-young", version: "0.9.0", published: OLD },
    { name: "cut-young", version: "1.1.0", published: NEWER },
    { name: "cut-mid2", version: "1.0.0", published: OLD, dependencies: { "cut-young": "^1.0.0" } },
    { name: "fresh-leaf", version: "1.0.0", published: OLD },
    { name: "fresh-leaf", version: "1.1.0", published: HOURS_OLD },
    {
      name: "fresh-mid",
      version: "1.0.0",
      published: OLD,
      dependencies: { "fresh-leaf": "^1.0.0" },
    },
    { name: "fresh-extra", version: "1.0.0", published: OLD },
    // A registry release: published after its cutoff, depending on the bounded closure.
    {
      name: "karst",
      version: VERSION,
      published: KARST_PUBLISHED,
      dependencies: { "cut-mid": "1.0.0" },
    },
  ]);
  root = await mkdtemp(join(tmpdir(), "karst-resolution-cutoff-"));
  // Each manager's caches stay in the fixture; the registry is the project's `.npmrc`'s.
  vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
  vi.stubEnv("PNPM_CONFIG_STORE_DIR", join(root, "pnpm-store"));
  vi.stubEnv("PNPM_CONFIG_CACHE_DIR", join(root, "pnpm-cache"));
  vi.stubEnv("npm_config_audit", "false");
  vi.stubEnv("npm_config_fund", "false");
  vi.stubEnv("npm_config_update_notifier", "false");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await registry?.close();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

/** A runner that keeps each child's stdout and stderr, so a test can read why an install failed. */
function capturingRunner(): ProcessRunner & { output: string } {
  const runner = {
    output: "",
    run: (command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv) =>
      new Promise<{ exitCode: number; stdout: string }>((resolveRun, rejectRun) => {
        const child = spawn(command, [...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
          runner.output += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => (runner.output += chunk.toString()));
        child.once("error", rejectRun);
        child.once("close", (code) => resolveRun({ exitCode: code ?? 1, stdout }));
      }),
  };
  return runner;
}

/**
 * A project whose `karst` is the local release archive depending exactly on `middle`, or with
 * `registryKarst` the registry's `karst@VERSION`.
 */
async function project(
  name: string,
  manager: "npm" | "pnpm",
  { middle = "cut-mid", registryKarst = false } = {},
) {
  const directory = join(root, name);
  await mkdir(join(directory, ".karst-release"), { recursive: true });
  await writeFile(
    join(directory, ".karst-release", "karst.tgz"),
    npmPackArchive({ name: "karst", version: VERSION, dependencies: { [middle]: "1.0.0" } }),
  );
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify({ name, version: "0.0.0", private: true, dependencies: { karst: registryKarst ? VERSION : LOCAL_KARST } }, null, 2)}\n`,
  );
  await writeFile(join(directory, ".npmrc"), `registry=${registry.url}\n`);
  if (manager === "pnpm")
    await writeFile(join(directory, "pnpm-workspace.yaml"), "packages:\n  - .\n");
  return directory;
}

async function configFiles(directory: string) {
  const read = (file: string) => readFile(join(directory, file), "utf8").catch(() => undefined);
  return { npmrc: await read(".npmrc"), workspace: await read("pnpm-workspace.yaml") };
}

async function leafVersion(
  manager: "npm" | "pnpm",
  directory: string,
  leaf = "cut-leaf",
): Promise<string> {
  const file =
    manager === "npm"
      ? join(directory, `node_modules/${leaf}/package.json`)
      : join(directory, `node_modules/.pnpm/node_modules/${leaf}/package.json`);
  return (JSON.parse(await readFile(file, "utf8")) as { version: string }).version;
}

describe("release resolution cutoff", () => {
  it("an npm project install takes the version published before the cutoff", async () => {
    const directory = await project("npm-project", "npm");
    const before = await configFiles(directory);
    await installDependencies(
      "npm",
      directory,
      capturingRunner(),
      await releaseResolutionEnvironment("npm", CUTOFF),
    );
    expect(await leafVersion("npm", directory)).toBe("1.0.0");
    // The cutoff reached only the child: the project's config files are as create wrote them.
    expect(await configFiles(directory)).toEqual(before);
  });

  it("an npm install fails, naming the cause, when no version predates the cutoff", async () => {
    const directory = await project("npm-missing", "npm", { middle: "cut-mid2" });
    const runner = capturingRunner();
    await expect(
      installDependencies(
        "npm",
        directory,
        runner,
        await releaseResolutionEnvironment("npm", CUTOFF),
      ),
    ).rejects.toThrow("npm install failed with exit code");
    expect(runner.output).toContain("ETARGET");
  });

  it("an npm project installs a registry karst published after its cutoff", async () => {
    const directory = await project("npm-registry", "npm", { registryKarst: true });
    const environment = await releaseResolutionEnvironment(
      "npm",
      CUTOFF,
      [{ name: "karst", version: VERSION }],
      { publishTime: npmPublishTime(capturingRunner(), directory, process.env) },
    );
    // npm cannot exempt karst: its cutoff moves to karst's publish time, still before 1.1.0.
    expect(environment).toEqual({ npm_config_before: KARST_PUBLISHED });
    await installDependencies("npm", directory, capturingRunner(), environment);
    expect(await leafVersion("npm", directory)).toBe("1.0.0");
  });

  it("keeps the release age and the before an npm project configures", async () => {
    // The child's `before` replaces both settings, so the cutoff must not move past either.
    const directory = await project("npm-configured", "npm", { middle: "fresh-mid" });
    const bound = npmConfiguredBound(capturingRunner(), directory, process.env);
    const cutoff = (npmrc: string) =>
      writeFile(join(directory, ".npmrc"), `registry=${registry.url}\n${npmrc}`).then(async () =>
        releaseResolutionEnvironment("npm", RECENT_CUTOFF, [], { configured: bound }),
      );
    const aged = await cutoff("min-release-age=1\n");
    expect(Date.parse(aged.npm_config_before!)).toBeLessThan(Date.now() - 86_000_000);
    await installDependencies("npm", directory, capturingRunner(), aged);
    expect(await leafVersion("npm", directory, "fresh-leaf")).toBe("1.0.0");
    // The earliest of the cutoff, `before` and the age's instant wins.
    expect(await cutoff("before=2026-01-02T00:00:00Z\nmin-release-age=1\n")).toEqual({
      npm_config_before: "2026-01-02T00:00:00.000Z",
    });
    // Without either npm takes the cutoff as it is.
    await writeFile(join(directory, ".npmrc"), `registry=${registry.url}\n`);
    expect(await bound()).toEqual({});
  });

  it("a pnpm project created under a recent cutoff takes the user's plain pnpm installs", async () => {
    // Karst sets nothing for pnpm: its default release age keeps the two-hour-old version out of
    // create's install, and the plain installs that follow (project-service's dependency add, the
    // user's own) accept the lockfile. A cutoff ten minutes old would have loosened that age.
    const directory = await project("pnpm-recent", "pnpm", { middle: "fresh-mid" });
    const resolution = await releaseResolutionEnvironment("pnpm", RECENT_CUTOFF, [
      { name: "karst", version: VERSION },
    ]);
    expect(resolution).toEqual({});
    await installDependencies("pnpm", directory, capturingRunner(), resolution);
    expect(await leafVersion("pnpm", directory, "fresh-leaf")).toBe("1.0.0");
    const plain = capturingRunner();
    const added = await plain.run("pnpm", ["add", "fresh-extra@1.0.0"], directory, process.env);
    expect(plain.output).not.toContain("ERR_PNPM");
    expect(added.exitCode).toBe(0);
  });

  it("names npm's cutoff and its exemptions", async () => {
    const now = Date.parse(CUTOFF) + 90 * 60_000;
    expect(await releaseResolutionEnvironment("npm", CUTOFF, [], {}, now)).toEqual({
      npm_config_before: CUTOFF,
    });
    // A configured age older than the cutoff moves it back.
    expect(
      await releaseResolutionEnvironment(
        "npm",
        CUTOFF,
        [],
        { configured: async () => ({ days: 1 }) },
        now,
      ),
    ).toEqual({ npm_config_before: new Date(now - 86_400_000).toISOString() });
    await expect(
      releaseResolutionEnvironment("npm", CUTOFF, [{ name: "karst", version: VERSION }]),
    ).rejects.toThrow(`npm cannot exempt karst@${VERSION} without its publish time`);
    expect(await releaseResolutionEnvironment("npm", undefined)).toEqual({});
  });

  it("an npm cutoff without karst's publish time fails, naming npm's cause", async () => {
    const directory = await project("npm-lookup", "npm", { registryKarst: true });
    const lookup = (cwd: string, environment: NodeJS.ProcessEnv) =>
      releaseResolutionEnvironment("npm", CUTOFF, [{ name: "karst", version: "9.9.9" }], {
        publishTime: npmPublishTime(capturingRunner(), cwd, environment),
      });
    // The lookup reads the project's own npm config: here its registry.
    await expect(lookup(directory, process.env)).rejects.toThrow(
      "npm view karst@9.9.9 time failed with exit code 1: E404 No match found for version 9.9.9",
    );
    await writeFile(join(directory, ".npmrc"), "registry=http://127.0.0.1:1/\n");
    await expect(
      lookup(directory, { ...process.env, npm_config_fetch_retries: "0" }),
    ).rejects.toThrow(/failed with exit code 1: ECONNREFUSED /u);
  });

  it("runs package managers without the terminal", async () => {
    expect(PROCESS_RUNNER_STDIO[0]).toBe("ignore");
    // The child's standard input is the null device, whatever this process's is.
    const result = await nodeProcessRunner.run(
      process.execPath,
      [
        "-e",
        'const fs = require("node:fs"); const a = fs.fstatSync(0), b = fs.statSync("/dev/null"); process.stdout.write(String(a.ino === b.ino && a.rdev === b.rdev));',
      ],
      root,
      process.env,
      { quiet: true },
    );
    expect(result.stdout).toBe("true");
  });
});
