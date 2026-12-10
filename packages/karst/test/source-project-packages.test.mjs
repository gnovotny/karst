import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, test } from "vitest";

import { isProjectDiagnosticError } from "../../authoring-surface/src/project-diagnostic.ts";
import { RELEASE_DIRECT_PACKAGES } from "../../project-service/src/release-direct-packages.ts";
import {
  installSourceProjectPackages,
  linkSourceRuntimePackages,
} from "../scripts/source-project-packages.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/source-project-packages.mjs", import.meta.url));
const TSX = import.meta.resolve("tsx/esm");
const roots = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function directory(prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

/** An installed package directory holding only its manifest. */
async function installed(modules, name, version = "1.0.0") {
  await mkdir(join(modules, name), { recursive: true });
  await writeFile(join(modules, name, "package.json"), JSON.stringify({ name, version }));
}

/** A source runtime's authority (`<runtime>/authority`) holding `names`. */
async function authority(...names) {
  const root = join(await directory("karst-source-runtime-"), "authority");
  for (const name of names) await installed(join(root, "node_modules"), name);
  return root;
}

/** A project with its own `package.json` whose lock records `rows` (location to row). */
async function lockedProject(rows) {
  const project = await directory("karst-source-project-");
  await writeFile(join(project, "package.json"), JSON.stringify({ dependencies: {} }));
  await writeFile(
    join(project, "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...rows } }),
  );
  return project;
}

/** Asserts a KST_DEPENDENCY_NOT_INSTALLED user refusal for `reason` naming `entries`, with the lock's install command. */
function refusal(project, reason, entries) {
  return (error) => {
    assert.equal(error.code, "KST_DEPENDENCY_NOT_INSTALLED");
    assert.equal(error.fault, "user");
    assert.equal(isProjectDiagnosticError(error), true);
    assert.match(error.message, new RegExp(`: ${entries.join(", ")}; `, "u"));
    assert.deepEqual(error.repair, {
      id: "reinstall-dependencies",
      params: { manager: null, reason, command: `node --import ${TSX} ${SCRIPT} ${project}` },
    });
    return true;
  };
}

test("a start links the runtime's packages beside the project's own, re-points them to a new runtime and refuses an uninstalled lock row", async () => {
  const first = await authority("karst", "solid-js", "@solidjs/web", "three");
  const second = await authority("karst", "solid-js", "tw-animate-css");
  const project = await directory("karst-source-project-");
  // Without its own packages a project runs on the authority alone.
  assert.equal(await linkSourceRuntimePackages(project, first), false);
  await assert.rejects(lstat(join(project, "node_modules")), { code: "ENOENT" });

  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ dependencies: { three: "1.0.0" } }),
  );
  await writeFile(
    join(project, "package-lock.json"),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { three: "1.0.0" } },
        "node_modules/three": { version: "1.0.0" },
      },
    }),
  );
  const modules = join(project, "node_modules");
  // A copy without node_modules refuses the start with a user diagnostic whose repair installs it.
  await assert.rejects(
    linkSourceRuntimePackages(project, first),
    refusal(project, "not-installed", ["node_modules/three"]),
  );
  await assert.rejects(lstat(join(project, "node_modules")), { code: "ENOENT" });
  await installed(modules, "three");
  assert.equal(await linkSourceRuntimePackages(project, first), true);
  const links = async () =>
    Object.fromEntries(
      await Promise.all(
        ["karst", "solid-js", "@solidjs/web", "tw-animate-css"].map(async (name) => [
          name,
          await readlink(join(modules, name)).catch(() => null),
        ]),
      ),
    );
  assert.deepEqual(await links(), {
    karst: join(first, "node_modules/karst"),
    "solid-js": join(first, "node_modules/solid-js"),
    "@solidjs/web": join(first, "node_modules/@solidjs/web"),
    "tw-animate-css": null,
  });
  // The project's own copy of a name the runtime also holds stays.
  assert.equal((await lstat(join(modules, "three"))).isDirectory(), true);

  // A warm start on the same runtime changes no link.
  const before = (await lstat(join(modules, "karst"))).ino;
  await linkSourceRuntimePackages(project, first);
  assert.equal((await lstat(join(modules, "karst"))).ino, before);

  // A start on a new runtime re-points the links and drops one the runtime no longer holds.
  await linkSourceRuntimePackages(project, second);
  assert.deepEqual(await links(), {
    karst: join(second, "node_modules/karst"),
    "solid-js": join(second, "node_modules/solid-js"),
    "@solidjs/web": null,
    "tw-animate-css": join(second, "node_modules/tw-animate-css"),
  });
  assert.deepEqual((await readdir(modules)).sort(), [
    "@solidjs",
    "karst",
    "solid-js",
    "three",
    "tw-animate-css",
  ]);
});

test("a start refuses a project's own copy of a runtime package or a locked package at another version", async () => {
  const runtime = await authority("karst", "solid-js");
  // A lock row for a release package or `karst`, top-level or nested, refuses before any link.
  const locked = await lockedProject({
    "node_modules/game": { version: "1.0.0" },
    "node_modules/game/node_modules/solid-js": { version: "1.0.0" },
    "node_modules/karst": { version: "0.0.1" },
  });
  await installed(join(locked, "node_modules"), "game");
  await assert.rejects(
    linkSourceRuntimePackages(locked, runtime),
    refusal(locked, "release-package", [
      "node_modules/game/node_modules/solid-js",
      "node_modules/karst",
    ]),
  );
  await assert.rejects(lstat(join(locked, "node_modules/karst")), { code: "ENOENT" });
  // The install refuses such a lock too.
  await assert.rejects(
    installSourceProjectPackages(locked, { fetch: () => assert.fail("no fetch") }),
    refusal(locked, "release-package", [
      "node_modules/game/node_modules/solid-js",
      "node_modules/karst",
    ]),
  );

  // A directory the lock does not record, at a release package's name, refuses as well.
  const unlocked = await lockedProject({});
  await installed(join(unlocked, "node_modules"), "solid-js");
  await assert.rejects(
    linkSourceRuntimePackages(unlocked, runtime),
    refusal(unlocked, "release-package", ["node_modules/solid-js"]),
  );
  assert.equal((await lstat(join(unlocked, "node_modules/solid-js"))).isDirectory(), true);

  // A locked package installed at another version than the lock records refuses.
  const stale = await lockedProject({
    "node_modules/three": { version: "1.1.0" },
    "node_modules/fsevents": { version: "2.0.0", optional: true },
  });
  await installed(join(stale, "node_modules"), "three", "1.0.0");
  await assert.rejects(
    linkSourceRuntimePackages(stale, runtime),
    refusal(stale, "not-installed", [
      "node_modules/three \\(installed 1\\.0\\.0, locked 1\\.1\\.0\\)",
    ]),
  );
  // Installed as locked, the optional row absent, the start links.
  await installed(join(stale, "node_modules"), "three", "1.1.0");
  assert.equal(await linkSourceRuntimePackages(stale, runtime), true);
});

test("a start keeps symlinks it did not make", async () => {
  const runtime = await authority("karst", "solid-js", "three");
  const project = await lockedProject({});
  const modules = join(project, "node_modules");
  const local = await directory("karst-source-local-");
  await mkdir(modules);
  // An `npm link` at a name the runtime does not hold, and one at a name it does.
  await symlink(local, join(modules, "local-lib"), "dir");
  await symlink(local, join(modules, "three"), "dir");
  assert.equal(await linkSourceRuntimePackages(project, runtime), true);
  assert.equal(await readlink(join(modules, "local-lib")), local);
  assert.equal(await readlink(join(modules, "three")), local);
  assert.equal(await readlink(join(modules, "karst")), join(runtime, "node_modules/karst"));
});

// A registry answered in memory: abbreviated metadata and gzipped tar archives.
const REGISTRY = "https://registry.npmjs.org/";

function tar(files) {
  const blocks = [];
  for (const [path, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(`package/${path}`, 0);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

function registry(definitions) {
  const archives = new Map();
  const packuments = new Map();
  for (const definition of definitions) {
    const { name, version } = definition;
    const archive = tar({ "package.json": JSON.stringify(definition) });
    const tarball = `${REGISTRY}${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
    archives.set(tarball, archive);
    const packument = packuments.get(name) ?? {
      name,
      "dist-tags": { latest: version },
      versions: {},
    };
    packument.versions[version] = {
      ...definition,
      dist: {
        tarball,
        integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
      },
    };
    packuments.set(name, packument);
  }
  return async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (archives.has(url)) return new Response(archives.get(url));
    const packument = packuments.get(decodeURIComponent(url.slice(REGISTRY.length)));
    return packument === undefined
      ? new Response("not found", { status: 404 })
      : Response.json(packument);
  };
}

const SOLID = RELEASE_DIRECT_PACKAGES["solid-js"];

test("a source project installs its own packages; release packages and what only they reach stay the runtime's", async () => {
  const fetch = registry([
    {
      name: "game",
      version: "1.0.0",
      dependencies: { helper: "^1.0.0" },
      peerDependencies: { "solid-js": "^1.9.3" },
    },
    { name: "helper", version: "1.2.0" },
    { name: "solid-js", version: SOLID, dependencies: { seroval: "^1.0.0" } },
    { name: "seroval", version: "1.3.0" },
    { name: "stale", version: "1.0.0", dependencies: { "solid-js": "1.0.0" } },
    { name: "solid-js", version: "1.0.0" },
  ]);
  const project = await directory("karst-source-install-");
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ name: "p", version: "0.0.0", dependencies: { game: "1.0.0" } }),
  );
  const warnings = await installSourceProjectPackages(project, { fetch });
  // The release copy stands for the peer outside its range, as in the browser runtime.
  assert.deepEqual(
    warnings.map((warning) => [warning.code, warning.params.peer]),
    [["KST_PEER_EXCLUDES_RELEASE_VERSION", "solid-js"]],
  );
  const lock = JSON.parse(await readFile(join(project, "package-lock.json"), "utf8"));
  assert.deepEqual(Object.keys(lock.packages).sort(), [
    "",
    "node_modules/game",
    "node_modules/helper",
  ]);
  assert.deepEqual(
    (await readdir(join(project, "node_modules"))).filter((name) => !name.startsWith(".")).sort(),
    ["game", "helper"],
  );

  // A copy without node_modules installs its lock as it is: nothing is resolved again.
  const lockBytes = await readFile(join(project, "package-lock.json"), "utf8");
  await rm(join(project, "node_modules"), { recursive: true });
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({
      name: "p",
      version: "0.0.0",
      dependencies: { game: "1.0.0", helper: "1.2.0" },
    }),
  );
  assert.deepEqual(await installSourceProjectPackages(project, { fetch }), []);
  assert.equal(await readFile(join(project, "package-lock.json"), "utf8"), lockBytes);
  assert.deepEqual(
    (await readdir(join(project, "node_modules"))).filter((name) => !name.startsWith(".")).sort(),
    ["game", "helper"],
  );

  // A release package reached at another version than the runtime's refuses.
  const other = await directory("karst-source-install-");
  await writeFile(
    join(other, "package.json"),
    JSON.stringify({ name: "p", version: "0.0.0", dependencies: { stale: "1.0.0" } }),
  );
  await assert.rejects(
    installSourceProjectPackages(other, { fetch }),
    new RegExp(
      `node_modules/solid-js is solid-js@1\\.0\\.0, not the runtime's ${SOLID.replaceAll(".", "\\.")}`,
      "u",
    ),
  );
});
