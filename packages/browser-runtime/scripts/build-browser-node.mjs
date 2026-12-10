/** Builds browser-node's Worker bundle and its notices. */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { browserNodeBuildOptions } from "./browser-node-build-options.mjs";
import { nodeSourceIdentity, prepareNodeSource } from "./prepare-node-source.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The files a build writes into its output directory. */
export const BROWSER_NODE_OUTPUTS = Object.freeze([
  "index.js",
  "node.js",
  "THIRD_PARTY_NOTICES.md",
]);
const LICENSE_FILE = /^(?:licen[cs]e|notice|copying)(?:[._-].*)?$/iu;

async function walk(root) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`browser-node build input is not a regular file: ${path}`);
  }
  return files.sort();
}

/**
 * Every source and recipe file a build reads, as absolute paths in a fixed order. `src/node`
 * imports nothing outside itself, so the rest of the package is not an input; npm inputs are
 * fixed by the root lockfile, which a caller keys separately.
 */
export async function browserNodeInputs(packageRoot = PACKAGE_ROOT) {
  return [
    join(packageRoot, "tsconfig.json"),
    join(packageRoot, "node-pins.json"),
    ...["build-browser-node.mjs", "browser-node-build-options.mjs", "prepare-node-source.mjs"].map(
      (name) => join(packageRoot, "scripts", name),
    ),
    ...(await walk(join(packageRoot, "src/node"))),
    ...(await walk(join(packageRoot, "node-patches"))),
  ];
}

/** The installed package directory a bundled module path lies in: the part through its last `node_modules/<name>`. */
function packageRootOf(path) {
  const at = path.lastIndexOf("/node_modules/") + "/node_modules/".length;
  const rest = path.slice(at).split("/");
  return path.slice(0, at) + (rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]);
}

/**
 * The notices for what the bundle carries: browser-node's own license, the pinned Node source's
 * license, and every license file of each npm package with code in the bundle.
 */
export async function browserNodeNotices(packageRoot, nodeRoot, nodeVersion, bundledModules) {
  const sections = [
    `# packages/browser-runtime/src/node/LICENSE\n\n${(await readFile(join(packageRoot, "src/node/LICENSE"), "utf8")).trim()}\n`,
    `# Node ${nodeVersion}\n\n${(await readFile(join(nodeRoot, "LICENSE"), "utf8")).trim()}\n`,
  ];
  const packages = new Map();
  for (const root of new Set(bundledModules.map(packageRootOf))) {
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    packages.set(`${manifest.name}@${manifest.version}`, root);
  }
  for (const [key, root] of [...packages].sort(([left], [right]) => (left < right ? -1 : 1))) {
    for (const file of (await readdir(root)).filter((name) => LICENSE_FILE.test(name)).sort()) {
      sections.push(`# ${key} — ${file}\n\n${(await readFile(join(root, file), "utf8")).trim()}\n`);
    }
  }
  return `${sections.join("\n")}\n`;
}

/** Builds `BROWSER_NODE_OUTPUTS` into `output`; `sourceCache` keeps the extracted Node source. */
export async function buildBrowserNode({
  packageRoot = PACKAGE_ROOT,
  output = join(packageRoot, "dist/browser-node"),
  sourceCache,
} = {}) {
  const identity = await nodeSourceIdentity(packageRoot);
  const nodeRoot = await prepareNodeSource({ packageRoot, cacheRoot: sourceCache });
  const files = {};
  const bundledModules = new Set();
  const names = ["node.js", "index.js"];
  const options = browserNodeBuildOptions({ packageRoot, nodeSourceRoot: nodeRoot });
  for (let index = 0; index < options.length; index += 1) {
    const { output: generateOptions, ...inputOptions } = options[index];
    const bundle = await rolldown(inputOptions);
    try {
      const generated = await bundle.generate(generateOptions);
      if (
        generated.output.length !== 1 ||
        generated.output[0].type !== "chunk" ||
        generated.output[0].imports.length !== 0 ||
        generated.output[0].dynamicImports.length !== 0
      )
        throw new Error(`browser-node ${names[index]} has an unexpected output or external import`);
      const chunk = generated.output[0];
      files[names[index]] = chunk.code;
      for (const [id, module] of Object.entries(chunk.modules)) {
        if (module.renderedLength === 0) continue;
        const source = id.split("?")[0];
        if (isAbsolute(source) && source.includes("/node_modules/")) bundledModules.add(source);
      }
    } finally {
      await bundle.close();
    }
  }
  files["THIRD_PARTY_NOTICES.md"] = await browserNodeNotices(
    packageRoot,
    nodeRoot,
    identity.version,
    [...bundledModules],
  );
  await mkdir(output, { recursive: true });
  for (const name of BROWSER_NODE_OUTPUTS) await writeFile(join(output, name), files[name]);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildBrowserNode({ output: process.argv[2] ?? join(PACKAGE_ROOT, "dist/browser-node") });
}
