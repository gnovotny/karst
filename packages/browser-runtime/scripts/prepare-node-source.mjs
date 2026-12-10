/** Pinned Node JavaScript source. Native builds are a separate, explicit command. */
import { sha256Hex } from "@karst/crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hash = (bytes) => sha256Hex(bytes);

function command(program, args, { cwd, input, env } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(program, args, {
      cwd,
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const stdout = [],
      stderr = [];
    child.stdout.on("data", (bytes) => stdout.push(bytes));
    child.stderr.on("data", (bytes) => stderr.push(bytes));
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0
        ? done(Buffer.concat(stdout))
        : fail(new Error(`${program} exited ${code}: ${Buffer.concat(stderr).toString().trim()}`)),
    );
    if (input !== undefined) child.stdin.end(input);
  });
}

async function sourceFiles(root, prefix = "") {
  const files = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(root, path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`Node source contains an unsupported entry: ${path}`);
  }
  return files.sort();
}

export async function nodeSourceIdentity(packageRoot = PACKAGE_ROOT) {
  const pins = JSON.parse(await readFile(join(packageRoot, "node-pins.json"), "utf8"));
  const patchRoot = join(packageRoot, "node-patches");
  const names = (await readdir(patchRoot)).filter((name) => name.endsWith(".patch")).sort();
  const patches = await Promise.all(
    names.map(async (name) => ({
      name,
      bytes: await readFile(join(patchRoot, name)),
    })),
  );
  return {
    ...pins.nodeCore,
    patches,
    key: hash(
      Buffer.from(
        JSON.stringify({
          recipe: 3,
          source: pins.nodeCore,
          patches: patches.map(({ name, bytes }) => ({ name, sha256: hash(bytes) })),
        }),
      ),
    ),
  };
}

async function withPublishLock(path, publish) {
  const deadline = Date.now() + 10_000;
  let file;
  for (;;) {
    try {
      file = await open(path, "wx");
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const pid = Number(await readFile(path, "utf8").catch(() => ""));
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
        } catch (failure) {
          if (failure.code === "ESRCH") {
            await rm(path, { force: true });
            continue;
          }
          if (failure.code !== "EPERM") throw failure;
        }
      }
      if (Date.now() >= deadline)
        throw new Error(`Node source publication lock is still held: ${path}`);
      await new Promise((done) => setTimeout(done, 25));
    }
  }
  try {
    await file.writeFile(String(process.pid));
    return await publish();
  } finally {
    await file.close();
    await rm(path, { force: true });
  }
}

async function verified(root, key) {
  try {
    const receipt = JSON.parse(await readFile(join(root, "source-receipt.json"), "utf8"));
    if (receipt.key !== key) return false;
    const files = await sourceFiles(root);
    if (
      files.join("\0") !==
      [...receipt.files.map((row) => row.path), "source-receipt.json"].sort().join("\0")
    )
      return false;
    for (const row of receipt.files)
      if (hash(await readFile(join(root, row.path))) !== row.sha256) return false;
    return true;
  } catch {
    return false;
  }
}

export async function prepareNodeSource({
  packageRoot = PACKAGE_ROOT,
  cacheRoot = process.env.BROWSER_NODE_SOURCE_CACHE ?? join(homedir(), ".cache/browser-node"),
} = {}) {
  const identity = await nodeSourceIdentity(packageRoot);
  const root = join(cacheRoot, identity.key);
  if (await verified(root, identity.key)) return root;
  await mkdir(cacheRoot, { recursive: true });
  const archive = join(cacheRoot, `node-${identity.archiveSha256}.tar.gz`);
  let bytes = await readFile(archive).catch(() => undefined);
  if (bytes === undefined || hash(bytes) !== identity.archiveSha256) {
    const response = await fetch(identity.archiveUrl);
    if (!response.ok) throw new Error(`Node source download failed: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== identity.archiveSha256)
      throw new Error("Node source archive differs from its pin");
    const partial = await mkdtemp(join(cacheRoot, ".archive-"));
    try {
      await writeFile(join(partial, "source.tar.gz"), bytes);
      await rename(join(partial, "source.tar.gz"), archive);
    } finally {
      await rm(partial, { recursive: true, force: true });
    }
  }
  const partial = await mkdtemp(join(cacheRoot, ".source-"));
  try {
    const listing = (await command("tar", ["-tzf", archive])).toString().split("\n");
    const prefix = `node-${identity.version}/`;
    // Keep Node's license and complete lib; the bundle needs only JavaScript/JSON from bundled deps.
    const inputs = listing.filter(
      (path) =>
        (path.startsWith(`${prefix}lib/`) && !path.endsWith("/")) ||
        (path.startsWith(`${prefix}deps/`) && /\.(?:js|cjs|mjs|json)$/u.test(path)) ||
        path === `${prefix}LICENSE`,
    );
    if (inputs.length === 0) throw new Error("Node source archive has no selected lib/deps files");
    await command("tar", ["-xzf", archive, "-C", partial, "--strip-components=1", "-T", "-"], {
      input: `${inputs.join("\n")}\n`,
    });
    for (const { name } of identity.patches) {
      // The source cache may live inside its caller's Git checkout. Stop discovery
      // above this standalone tree, or Git silently skips paths outside the
      // checkout subdirectory instead of applying the pinned Node patches.
      await command("git", ["apply", join(packageRoot, "node-patches", name)], {
        cwd: partial,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(partial) },
      });
    }
    const files = await Promise.all(
      (await sourceFiles(partial)).map(async (path) => ({
        path,
        sha256: hash(await readFile(join(partial, path))),
      })),
    );
    await writeFile(
      join(partial, "source-receipt.json"),
      JSON.stringify({ key: identity.key, files }),
    );
    // Serialize publication only, so a damaged-entry replacement cannot remove a peer's valid tree.
    await withPublishLock(join(cacheRoot, `${identity.key}.lock`), async () => {
      if (await verified(root, identity.key)) return;
      const damaged = await mkdtemp(join(cacheRoot, ".damaged-"));
      try {
        await rename(root, join(damaged, "source")).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        await rename(partial, root);
      } finally {
        await rm(damaged, { recursive: true, force: true });
      }
    });
    return root;
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}
