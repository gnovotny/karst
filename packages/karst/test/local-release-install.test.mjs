import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";

const run = promisify(execFile);
const setup = new URL("../scripts/setup-local-release.mjs", import.meta.url).href;
const version = (digit) => `0.0.0-dev.g${digit.repeat(40)}`;

async function fixture(body) {
  const root = await mkdtemp(join(tmpdir(), "karst-global-install-test-"));
  const bin = join(root, "bin");
  const globalRoot = join(root, "prefix", "lib", "node_modules");
  const globalCommand = join(bin, "karst");
  const events = join(root, "events.jsonl");
  await mkdir(bin);
  await mkdir(globalRoot, { recursive: true });
  const npm = join(bin, "npm");
  await writeFile(
    npm,
    `#!${process.execPath}
import { appendFile, chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
const root = process.env.RELEASE_TEST_GLOBAL_ROOT;
const event = (value) => appendFile(process.env.RELEASE_TEST_EVENTS, JSON.stringify(value) + "\\n");
const args = process.argv.slice(2);
if (args[0] === "root" && args[1] === "--global") {
  process.stdout.write(root + "\\n");
} else if (args[0] === "install" && args[1] === "--global") {
  const selected = JSON.parse(await readFile(args.at(-1), "utf8"));
  if (process.env.RELEASE_TEST_WRONG_VERSION === "1") selected.version = ${JSON.stringify(version("3"))};
  const busy = join(root, "installation-in-progress");
  try {
    await mkdir(busy);
  } catch {
    await event({ kind: "overlap", version: selected.version });
    process.stderr.write("ENOTEMPTY: concurrent npm global install\\n");
    process.exit(1);
  }
  try {
    await event({ kind: "install", version: selected.version, args });
    // Hold npm's shared replacement directory while peer processes reach install.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const packageRoot = join(root, "karst");
    await rm(packageRoot, { recursive: true, force: true });
    await rm(process.env.RELEASE_TEST_GLOBAL_COMMAND, { force: true });
    await mkdir(join(packageRoot, "dist"), { recursive: true });
    await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "karst", version: selected.version, bin: { karst: "./dist/bin.js" } }));
    if (process.env.RELEASE_TEST_FAIL === "1") {
      process.stderr.write("fixture npm install failed\\n");
      process.exitCode = 1;
    } else {
      const executable = join(packageRoot, "dist", "bin.js");
      await writeFile(executable, '#!' + process.execPath + '\\nprocess.stdout.write(' + JSON.stringify(selected.version + "\\n") + ');');
      await chmod(executable, 0o755);
      await symlink(executable, process.env.RELEASE_TEST_GLOBAL_COMMAND);
    }
  } finally {
    await rm(busy, { recursive: true });
  }
} else {
  process.stderr.write("unexpected fixture npm arguments " + JSON.stringify(args));
  process.exitCode = 1;
}
`,
    "utf8",
  );
  await chmod(npm, 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:/usr/bin:/bin`,
    RELEASE_TEST_GLOBAL_ROOT: globalRoot,
    RELEASE_TEST_GLOBAL_COMMAND: globalCommand,
    RELEASE_TEST_EVENTS: events,
  };
  const release = async (selected) => {
    const cache = join(root, selected);
    await mkdir(cache);
    await writeFile(join(cache, "karst.tgz"), JSON.stringify({ version: selected }));
    return {
      version: selected,
      cache,
      lifecyclePolicyArgument: "--allow-scripts=esbuild",
      resolutionCutoff: "2026-03-01T00:00:00.000Z",
    };
  };
  const install = (selected, overrides = {}) =>
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { installLocalRelease } from ${JSON.stringify(setup)}; await installLocalRelease(JSON.parse(process.argv[1]));`,
        JSON.stringify(selected),
      ],
      { env: { ...env, ...overrides }, timeout: 15_000 },
    );
  const recorded = async () =>
    (await readFile(events, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  try {
    await body({ globalRoot, globalCommand, release, install, recorded });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("five concurrent setup processes install the same global release once", async () => {
  await fixture(async ({ globalRoot, release, install, recorded }) => {
    const selected = await release(version("1"));
    const attempts = await Promise.allSettled(Array.from({ length: 5 }, () => install(selected)));
    assert.equal(
      attempts.filter((attempt) => attempt.status === "rejected").length,
      0,
      attempts
        .filter((attempt) => attempt.status === "rejected")
        .map((attempt) => attempt.reason.message)
        .join("\n"),
    );
    const events = await recorded();
    assert.equal(events.filter((event) => event.kind === "overlap").length, 0);
    assert.equal(events.filter((event) => event.kind === "install").length, 1);
    assert.equal(
      JSON.parse(await readFile(join(globalRoot, "karst", "package.json"), "utf8")).version,
      selected.version,
    );
    // npm resolves only versions published at or before the release's cutoff.
    assert.deepEqual(events[0].args, [
      "install",
      "--global",
      selected.lifecyclePolicyArgument,
      "--before",
      selected.resolutionCutoff,
      join(selected.cache, "karst.tgz"),
    ]);
  });
});

test("different immutable releases serialize in the same global namespace", async () => {
  await fixture(async ({ globalRoot, release, install, recorded }) => {
    const releases = await Promise.all([release(version("1")), release(version("2"))]);
    const attempts = await Promise.allSettled(releases.map((selected) => install(selected)));
    assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 0);
    const events = await recorded();
    assert.equal(events.filter((event) => event.kind === "overlap").length, 0);
    assert.deepEqual(
      events.map((event) => event.version).sort(),
      releases.map((selected) => selected.version).sort(),
    );
    assert.equal(
      JSON.parse(await readFile(join(globalRoot, "karst", "package.json"), "utf8")).version,
      events.at(-1).version,
    );
  });
});

test("failed partial installs and missing public command links are repaired despite matching manifests", async () => {
  await fixture(async ({ globalCommand, release, install, recorded }) => {
    const selected = await release(version("1"));
    await assert.rejects(
      install(selected, { RELEASE_TEST_FAIL: "1" }),
      /fixture npm install failed/u,
    );
    await install(selected);
    await install(selected);
    assert.equal((await recorded()).filter((event) => event.kind === "install").length, 2);
    await rm(globalCommand);
    await install(selected);
    await install(selected);
    assert.equal((await recorded()).filter((event) => event.kind === "install").length, 3);
  });
});

test("a successful npm command cannot claim installation of a different release", async () => {
  await fixture(async ({ release, install }) => {
    const selected = await release(version("1"));
    await assert.rejects(
      install(selected, { RELEASE_TEST_WRONG_VERSION: "1" }),
      /global Karst installation does not match/u,
    );
    await install(selected);
  });
});

test("a host without flock installs unlocked and says so", async () => {
  await fixture(async ({ release, install, recorded }) => {
    const selected = await release(version("1"));
    const bin = join(selected.cache, "..", "bin");
    const { stderr } = await install(selected, { PATH: bin });
    assert.match(stderr, /global Karst install runs without a lock: flock is unavailable/u);
    assert.equal((await recorded()).filter((event) => event.kind === "install").length, 1);
  });
});

test("Karst's global install arguments take the dependency published before the release's cutoff", async () => {
  const { npmGlobalReleaseInstallArguments } = await import(setup);
  const { startDatedRegistry } = await import("../../cli/test/helpers/dated-registry.ts");
  const { npmPackArchive } = await import("../../cli/test/helpers/runtime-archive.ts");
  const registry = await startDatedRegistry([
    { name: "cut-leaf", version: "1.0.0", published: "2026-01-01T00:00:00.000Z" },
    { name: "cut-leaf", version: "1.1.0", published: "2026-06-01T00:00:00.000Z" },
  ]);
  const root = await mkdtemp(join(tmpdir(), "karst-global-cutoff-test-"));
  try {
    const cache = join(root, "cache");
    await mkdir(cache);
    await writeFile(
      join(cache, "karst.tgz"),
      npmPackArchive({
        name: "karst",
        version: version("4"),
        dependencies: { "cut-leaf": "^1.0.0" },
      }),
    );
    const prefix = join(root, "prefix");
    const args = npmGlobalReleaseInstallArguments({
      cache,
      lifecyclePolicyArgument: "--allow-scripts=esbuild",
      resolutionCutoff: "2026-03-01T00:00:00.000Z",
    });
    await run("npm", [...args, "--prefix", prefix, "--registry", registry.url], {
      env: {
        ...process.env,
        npm_config_cache: join(root, "npm-cache"),
        npm_config_audit: "false",
        npm_config_fund: "false",
        npm_config_update_notifier: "false",
      },
    });
    const leaf = join(prefix, "lib/node_modules/karst/node_modules/cut-leaf/package.json");
    assert.equal(JSON.parse(await readFile(leaf, "utf8")).version, "1.0.0");
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
});
