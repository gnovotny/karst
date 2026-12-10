import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

const run = promisify(execFile);

async function fixture(body) {
  const root = await mkdtemp(join(tmpdir(), "karst-release-build-test-"));
  const repository = join(root, "repository");
  const scripts = join(repository, "packages", "karst", "scripts");
  const bin = join(root, "bin");
  const temporary = join(root, "temporary");
  const home = join(root, "home");
  const events = join(root, "events.jsonl");
  await mkdir(scripts, { recursive: true });
  await mkdir(bin);
  await mkdir(temporary);
  await copyFile(
    new URL("../scripts/setup-local-release.mjs", import.meta.url),
    join(scripts, "setup-local-release.mjs"),
  );
  await writeFile(
    join(scripts, "assemble-release.mjs"),
    `
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
export const isSupportedNodeRuntimeVersion = () => true;
export async function assembleRelease({ staging, commit }) {
  const event = value => appendFile(process.env.RELEASE_BUILD_EVENTS, JSON.stringify(value) + "\\n");
  const busy = join(process.env.RELEASE_BUILD_ROOT, "assembly-in-progress");
  try { await mkdir(busy); }
  catch { await event({kind:"overlap",commit}); throw new Error("concurrent release assemblies"); }
  try {
    await event({kind:"build",commit});
    await new Promise(resolve => setTimeout(resolve, 200));
    if (process.env.RELEASE_BUILD_FAIL === "1") throw new Error("fixture assembly failed");
    const version = "0.0.0-dev.g" + commit;
    await mkdir(staging, {recursive:true});
    await writeFile(join(staging,"package.json"), JSON.stringify({name:"karst",version,files:["release-metadata.json"]}));
    await writeFile(join(staging,"release-metadata.json"), JSON.stringify({name:"karst",version,commit,lifecycleScripts:{bootstrap:["esbuild"]},resolutionCutoff:"2026-03-01T00:00:00.000Z"}));
    return {version};
  } finally { await rm(busy,{recursive:true}); }
}
`,
  );
  await writeFile(
    join(bin, "pnpm"),
    `#!${process.execPath}
import { appendFile } from "node:fs/promises";
if (process.argv[2] === "--version") process.stdout.write("12.0.0\\n");
else await appendFile(process.env.RELEASE_BUILD_EVENTS, JSON.stringify({kind:"install"}) + "\\n");
`,
  );
  await chmod(join(bin, "pnpm"), 0o755);
  const npm = (await run("which", ["npm"])).stdout.trim();
  // The build runs the repository's npm; the one on PATH (which locates the global install)
  // records its arguments.
  const npmStub = (event) => `#!${process.execPath}
import { appendFile } from "node:fs/promises";
import { spawn } from "node:child_process";
${event}
const child = spawn(${JSON.stringify(npm)}, process.argv.slice(2), {stdio:"inherit"});
child.on("exit", code => {process.exitCode = code ?? 1;});
`;
  const repositoryBin = join(repository, "node_modules", ".bin");
  await mkdir(repositoryBin, { recursive: true });
  await writeFile(
    join(repositoryBin, "npm"),
    npmStub(
      `if (process.argv[2] === "--version") await appendFile(process.env.RELEASE_BUILD_EVENTS, JSON.stringify({kind:"toolchain"}) + "\\n");`,
    ),
  );
  await chmod(join(repositoryBin, "npm"), 0o755);
  await writeFile(
    join(bin, "npm"),
    npmStub(
      `await appendFile(process.env.RELEASE_BUILD_EVENTS, JSON.stringify({kind:"path-npm",args:process.argv.slice(2)}) + "\\n");`,
    ),
  );
  await chmod(join(bin, "npm"), 0o755);
  await run("git", ["init", "--quiet"], { cwd: repository });
  await run("git", ["config", "user.email", "test@karst.invalid"], { cwd: repository });
  await run("git", ["config", "user.name", "Karst Test"], { cwd: repository });
  await run("git", ["add", "packages"], { cwd: repository });
  await run("git", ["commit", "--quiet", "-m", "first release"], { cwd: repository });
  const first = (await run("git", ["rev-parse", "HEAD"], { cwd: repository })).stdout.trim();
  await writeFile(join(repository, "second.txt"), "second release\n");
  await run("git", ["add", "second.txt"], { cwd: repository });
  await run("git", ["commit", "--quiet", "-m", "second release"], { cwd: repository });
  const second = (await run("git", ["rev-parse", "HEAD"], { cwd: repository })).stdout.trim();
  const setup = pathToFileURL(join(scripts, "setup-local-release.mjs")).href;
  const build = async (commit, overrides = {}) => {
    const result = await run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { buildLocalRelease } from ${JSON.stringify(setup)}; console.log(JSON.stringify(await buildLocalRelease(JSON.parse(process.argv[1]))));`,
        JSON.stringify({ home, commit }),
      ],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          TMPDIR: temporary,
          NODE_DISABLE_COMPILE_CACHE: "1",
          RELEASE_BUILD_ROOT: root,
          RELEASE_BUILD_EVENTS: events,
          ...overrides,
        },
        timeout: 20_000,
      },
    );
    return JSON.parse(result.stdout.trim());
  };
  // Fixture processes append events while callers poll, so only newline-terminated lines are complete.
  const recorded = async () =>
    (await readFile(events, "utf8"))
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line));
  try {
    await body({ root, repository, home, temporary, first, second, build, recorded });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("five concurrent same-commit release callers build once and reuse the exact archive", async () => {
  await fixture(async ({ first, temporary, build, recorded }) => {
    const attempts = await Promise.allSettled(Array.from({ length: 5 }, () => build(first)));
    assert.deepEqual(
      attempts
        .filter((attempt) => attempt.status === "rejected")
        .map((attempt) => attempt.reason.message),
      [],
    );
    const results = attempts.map((attempt) => attempt.value);
    assert.ok(results.every((result) => result.version === `0.0.0-dev.g${first}`));
    assert.ok(
      results.every(
        (result) => result.integrity === results[0].integrity && result.cache === results[0].cache,
      ),
    );
    assert.ok(
      results.every((result) => result.lifecyclePolicyArgument === "--allow-scripts=esbuild"),
    );
    // The archive's cutoff, read from the build and from the cache alike.
    assert.ok(results.every((result) => result.resolutionCutoff === "2026-03-01T00:00:00.000Z"));
    assert.equal((await build(first)).resolutionCutoff, "2026-03-01T00:00:00.000Z");
    const events = await recorded();
    assert.deepEqual(
      events.filter((event) => event.kind === "path-npm").map((event) => event.args),
      [["root", "--global"]],
    );
    assert.equal(events.filter((event) => event.kind === "overlap").length, 0);
    assert.equal(events.filter((event) => event.kind === "build").length, 1);
    assert.equal(events.filter((event) => event.kind === "install").length, 1);
    assert.deepEqual(await readdir(temporary), []);
  });
});

test("different immutable releases share the build lock and never reuse another commit", async () => {
  await fixture(async ({ first, second, temporary, build, recorded }) => {
    const attempts = await Promise.allSettled([build(first), build(second)]);
    assert.deepEqual(
      attempts
        .filter((attempt) => attempt.status === "rejected")
        .map((attempt) => attempt.reason.message),
      [],
    );
    assert.deepEqual(
      attempts.map((attempt) => attempt.value.version).sort(),
      [first, second].map((commit) => `0.0.0-dev.g${commit}`).sort(),
    );
    const events = await recorded();
    assert.equal(events.filter((event) => event.kind === "overlap").length, 0);
    assert.deepEqual(
      events
        .filter((event) => event.kind === "build")
        .map((event) => event.commit)
        .sort(),
      [first, second].sort(),
    );
    assert.deepEqual(await readdir(temporary), []);
  });
});

test("a failed build releases its lock and owned temporary directory for an exact retry", async () => {
  await fixture(async ({ first, temporary, build }) => {
    await assert.rejects(build(first, { RELEASE_BUILD_FAIL: "1" }), /fixture assembly failed/u);
    assert.deepEqual(await readdir(temporary), []);
    assert.equal((await build(first)).version, `0.0.0-dev.g${first}`);
    assert.deepEqual(await readdir(temporary), []);
  });
});

test("a waiting default-HEAD caller retains the commit selected before another commit lands", async () => {
  await fixture(async ({ repository, home, second, build, recorded }) => {
    const releases = join(home, ".local", "share", "karst", "releases");
    await mkdir(releases, { recursive: true });
    const holder = spawn(
      "flock",
      [
        "--exclusive",
        "--no-fork",
        join(releases, ".build.lock"),
        process.execPath,
        "-e",
        'process.stdout.write("locked\\n");process.stdin.resume();',
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const exited = new Promise((resolve) => holder.once("exit", resolve));
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const pending = build(undefined);
    try {
      // The toolchain check follows commit selection and precedes the held build lock.
      const deadline = Date.now() + 5_000;
      while (true) {
        try {
          if ((await recorded()).some((event) => event.kind === "toolchain")) break;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        assert.ok(Date.now() < deadline, "waiting caller did not pin its requested commit");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await writeFile(join(repository, "third.txt"), "new HEAD while caller waits\n");
      await run("git", ["add", "third.txt"], { cwd: repository });
      await run("git", ["commit", "--quiet", "-m", "third release"], { cwd: repository });
    } finally {
      holder.stdin.end();
      await exited;
      // A failed wait must not remove the fixture under a still-running caller.
      await Promise.allSettled([pending]);
    }
    assert.equal((await pending).version, `0.0.0-dev.g${second}`);
  });
});

test("cache reuse refuses corrupt bytes and a descriptor for another selected commit", async () => {
  await fixture(async ({ first, second, build, recorded }) => {
    const release = await build(first);
    const archive = join(release.cache, "karst.tgz");
    const original = await readFile(archive);
    await writeFile(archive, "corrupt archive");
    await assert.rejects(build(first), /local release cache/u);
    await writeFile(archive, original);
    const descriptorPath = join(release.cache, "release.json");
    const descriptor = JSON.parse(await readFile(descriptorPath, "utf8"));
    await writeFile(
      descriptorPath,
      JSON.stringify({ ...descriptor, version: `0.0.0-dev.g${second}` }),
    );
    await assert.rejects(build(first), /local release cache/u);
    assert.equal((await recorded()).filter((event) => event.kind === "build").length, 1);
  });
});

test("a new build keeps the ten newest releases, a reused one and the global install, and drops free locks of removed ones", async () => {
  await fixture(async ({ root, home, first, second, build }) => {
    const releases = join(home, ".local", "share", "karst", "releases");
    // Twelve older releases, oldest first; the oldest is the one installed globally.
    const old = Array.from(
      { length: 12 },
      (_, index) => `0.0.0-dev.g${index.toString(16).padStart(40, "0")}`,
    );
    for (const [index, version] of old.entries()) {
      await mkdir(join(releases, version), { recursive: true });
      const seconds = 1_000_000 + index * 60;
      await utimes(join(releases, version), seconds, seconds);
    }
    const prefix = join(root, "prefix");
    await mkdir(join(prefix, "lib", "node_modules", "karst"), { recursive: true });
    await writeFile(
      join(prefix, "lib", "node_modules", "karst", "package.json"),
      JSON.stringify({ name: "karst", version: old[0] }),
    );
    // Per-release locks (the installed-release test helper's): a removed release's free lock goes,
    // a held one and a kept release's stay.
    for (const version of [old[2], old[3], old[11]]) {
      await writeFile(join(releases, `${version}.lock`), "");
    }
    const holder = spawn(
      "flock",
      [
        "--exclusive",
        "--no-fork",
        join(releases, `${old[3]}.lock`),
        process.execPath,
        "-e",
        'process.stdout.write("locked\\n");process.stdin.resume();',
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const exited = new Promise((resolve) => holder.once("exit", resolve));
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const env = { npm_config_prefix: prefix };
    try {
      await build(first, env);
      // A reuse prunes nothing and counts the reused release as new.
      await build(first, env);
      await build(second, env);
    } finally {
      holder.stdin.end();
      await exited;
    }
    assert.deepEqual(
      (await readdir(releases)).sort(),
      [
        ".build.lock",
        old[0],
        `${old[3]}.lock`,
        ...old.slice(-8),
        `${old[11]}.lock`,
        `0.0.0-dev.g${first}`,
        `0.0.0-dev.g${second}`,
      ].sort(),
    );
  });
}, 60_000);

test("a new build keeps every release used within the last day beyond the ten newest", async () => {
  // A private install's `karst create` reads its archive here; a running live-brief run marks its
  // arms' releases at each trial start, so other builds must not remove them.
  await fixture(async ({ home, first, build }) => {
    const releases = join(home, ".local", "share", "karst", "releases");
    const now = Date.now() / 1000;
    const recent = Array.from(
      { length: 11 },
      (_, index) => `0.0.0-dev.g${index.toString(16).padStart(40, "0")}`,
    );
    // Used 23 hours ago to 13 hours ago: all eleven are older than the build and within a day.
    for (const [index, version] of recent.entries()) {
      await mkdir(join(releases, version), { recursive: true });
      const seconds = now - (23 - index) * 3600;
      await utimes(join(releases, version), seconds, seconds);
    }
    const stale = `0.0.0-dev.g${"f".repeat(40)}`;
    await mkdir(join(releases, stale));
    await utimes(join(releases, stale), now - 25 * 3600, now - 25 * 3600);
    await build(first);
    assert.deepEqual(
      (await readdir(releases)).sort(),
      [".build.lock", ...recent, `0.0.0-dev.g${first}`].sort(),
    );
  });
}, 60_000);
