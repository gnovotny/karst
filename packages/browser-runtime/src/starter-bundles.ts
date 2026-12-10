// karstbox starter bundles (`docs/specs/browser-runtime.md#starter-bundles`): each offered starter's
// admitted history, compiled on the build host against one browser image and kept outside it.
import { sha256Hex } from "@karst/crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { constants as zlib, zstdCompress } from "node:zlib";
import {
  readStarter,
  starterContentHash,
  starterNames,
  starterOpeningText,
  withStarterConfiguration,
  withStarterManifest,
} from "@karst/catalog/starters";

import {
  HOST_PRODUCER,
  IMAGE_ROOT,
  imageHostDist,
  REPOSITORY_ROOT,
  run,
  runImageProducer,
  withImageLock,
  type ImageBootConfig,
} from "./image.js";

/** Offered starters: every directory here. */
export const CHECKOUT_STARTERS = join(REPOSITORY_ROOT, "packages/catalog/starters");
/** Changes whenever this builder changes what a bundle holds, so an older bundle is rebuilt. */
const BUNDLE_REVISION = 6;
const MANIFEST = "bundle.json";
const OPENING = "opening.json";
/** The project configuration: the image starter's with the starter's routing and configuration. */
const CONFIGURATION = "karst.config.json";
/**
 * The dependency files of a starter that declares packages: the image starter's manifest with them
 * added, and its lock resolved from the image starter's. The seed history records both, and the
 * launch installs that lock frozen.
 */
const PACKAGE_MANIFEST = "package.json";
const PACKAGE_LOCK = "package-lock.json";
const HISTORY = "history.sqlite.zst";
/**
 * The state a compile may leave, which the bundle drops: ecosystem candidates, which each session
 * recomputes, and a starter package's library extension build, which a session rebuilds on a miss.
 */
const DROPPED_STATE = ["state/ecosystem-material/", "state/library-extensions/"];
/** The image packs' level: the history compresses about eightfold. */
const HISTORY_ZSTD_LEVEL = 12;
const compress = promisify(zstdCompress);

export interface StarterBundle {
  readonly revision: number;
  readonly name: string;
  /** What karstbox's picker shows, from the starter's `starter.json`. */
  readonly title: string;
  readonly description: string;
  readonly contentHash: string;
  readonly imageVersion: string;
  /** Every bundle file but this manifest, in path order. */
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
}

/** Where image `version` keeps its starter bundles. */
function starterBundlesRoot(version: string, root: string = IMAGE_ROOT): string {
  return join(root, "starters", version);
}

/**
 * Returns the bundle of starter `name` for this image, building it when no intact bundle holds the
 * starter's current content: its configuration, its opening (assets included), its manifest and
 * lock when it declares packages, and its admitted history (zstd). A rebuild from the checkout's
 * starters removes the starter's bundles of other content and every other image's bundles; a build
 * from another `starters` folder (a test's variant) removes nothing, so it never takes away a bundle
 * a running server serves.
 */
export async function ensureStarterBundle(
  image: { readonly dir: string; readonly boot: ImageBootConfig },
  name: string,
  starters: string = CHECKOUT_STARTERS,
): Promise<{ readonly dir: string; readonly bundle: StarterBundle; readonly built: boolean }> {
  // The image root holds the tree, its host dist and its bundles.
  const root = dirname(image.dir);
  const starter = readStarter(name, starters);
  const { title, description } = starter;
  if (title === undefined || description === undefined)
    throw new Error(`starter ${name}: its starter.json has no title and description`);
  const contentHash = starterContentHash(starter);
  const version = image.boot.version;
  const parent = starterBundlesRoot(version, root);
  const dir = join(parent, `${name}-${contentHash.slice("sha256:".length)}`);
  return withImageLock(root, async () => {
    const existing = await intactBundle(dir);
    if (
      existing?.revision === BUNDLE_REVISION &&
      existing.name === name &&
      existing.title === title &&
      existing.description === description &&
      existing.contentHash === contentHash &&
      existing.imageVersion === version
    ) {
      return { dir, bundle: existing, built: false };
    }
    const current = JSON.parse(
      await readFile(join(image.dir, "boot.json"), "utf8"),
    ) as ImageBootConfig;
    if (current.version !== version)
      throw new Error(`browser image ${version} was replaced by ${current.version}`);
    const work = await mkdtemp(join(root, "starter-bundle-"));
    try {
      // The compiler reads the image's starter and writes only its `.karst`, a copy bound over
      // the image's; any other write fails on the read-only mount.
      const karst = join(work, ".karst");
      await cp(join(image.dir, "starter/.karst"), karst, { recursive: true });
      await writeFile(join(karst, OPENING), starterOpeningText(starter));
      // The history is compiled under the configuration karstbox writes for this starter.
      const configuration = join(work, CONFIGURATION);
      await writeFile(
        configuration,
        withStarterConfiguration(
          await readFile(join(image.dir, "starter", CONFIGURATION), "utf8"),
          starter,
        ),
      );
      const boot = join(work, "boot.json");
      // As the service process sees the image, but without packs: the producer reads the unpacked tree.
      await writeFile(boot, JSON.stringify({ ...image.boot, packs: [] }));
      const runtime = [
        "--ro-bind",
        image.dir,
        "/runtime",
        "--ro-bind",
        boot,
        "/runtime/boot.json",
        "--ro-bind",
        imageHostDist(version, root),
        "/runtime/karst/dist",
      ];
      // A starter with packages compiles in a hard-linked copy of the image's starter that holds
      // them: the release resolves its manifest over the image's lock and installs only the
      // entries that lock lacks. The history then records the files the browser runtime installs.
      const packages = Object.keys(starter.dependencies).length > 0;
      const workspace = packages ? join(work, "workspace") : join(image.dir, "starter");
      if (packages) {
        await run("cp", ["-al", join(image.dir, "starter"), workspace]);
        const manifest = join(workspace, PACKAGE_MANIFEST);
        const text = withStarterManifest(await readFile(manifest, "utf8"), starter);
        await rm(manifest);
        await writeFile(manifest, text);
        await runImageProducer(
          version,
          [...runtime, "--bind", workspace, "/workspace"],
          "/runtime/karst",
          [
            `/runtime/karst/dist/${HOST_PRODUCER}`,
            "--install-packages",
            "--project-root",
            "/workspace",
          ],
          true,
        );
      }
      const before = await fileHashes(karst);
      const history = join(work, "history");
      await mkdir(history);
      await runImageProducer(
        version,
        [
          ...runtime,
          "--ro-bind",
          workspace,
          "/workspace",
          "--ro-bind",
          configuration,
          `/workspace/${CONFIGURATION}`,
          "--bind",
          karst,
          "/workspace/.karst",
          "--bind",
          history,
          "/starter-history",
        ],
        "/runtime/karst",
        [
          `/runtime/karst/dist/${HOST_PRODUCER}`,
          "--project-root",
          "/workspace",
          "--history-root",
          "/starter-history",
          "--image-version",
          version,
        ],
      );
      // The history must be all the service process needs; any other state it leaves is dropped.
      const after = await fileHashes(karst);
      for (const [path, sha256] of after) {
        if (before.get(path) === sha256) continue;
        if (before.has(path) || !DROPPED_STATE.some((prefix) => path.startsWith(prefix))) {
          throw new Error(`starter ${name}: the compiler wrote .karst/${path}`);
        }
      }
      if ([...before.keys()].some((path) => !after.has(path)))
        throw new Error(`starter ${name}: the compiler removed state`);

      await mkdir(parent, { recursive: true });
      const staging = await mkdtemp(join(parent, `.${name}-`));
      await writeFile(join(staging, OPENING), await readFile(join(karst, OPENING)));
      await writeFile(join(staging, CONFIGURATION), await readFile(configuration));
      if (packages) {
        for (const file of [PACKAGE_MANIFEST, PACKAGE_LOCK])
          await writeFile(join(staging, file), await readFile(join(workspace, file)));
      }
      await writeFile(
        join(staging, HISTORY),
        await compress(await readFile(join(history, "history.sqlite")), {
          params: { [zlib.ZSTD_c_compressionLevel]: HISTORY_ZSTD_LEVEL },
        }),
      );
      const bundle: StarterBundle = {
        revision: BUNDLE_REVISION,
        name,
        title,
        description,
        contentHash,
        imageVersion: version,
        files: [...(await fileHashes(staging))].map(([path, sha256]) => ({ path, sha256 })),
      };
      await writeFile(join(staging, MANIFEST), `${JSON.stringify(bundle)}\n`);
      if (starters === CHECKOUT_STARTERS) {
        for (const entry of await readdir(join(root, "starters"))) {
          if (entry !== version)
            await rm(join(root, "starters", entry), { recursive: true, force: true });
        }
        for (const entry of await readdir(parent)) {
          if (
            entry.length === name.length + 65 &&
            entry.startsWith(`${name}-`) &&
            /^[0-9a-f]{64}$/u.test(entry.slice(-64))
          ) {
            await rm(join(parent, entry), { recursive: true, force: true });
          }
        }
      } else {
        // Only a bundle of this content that is not intact gives way to the new one.
        await rm(dir, { recursive: true, force: true });
      }
      await rename(staging, dir);
      return { dir, bundle, built: true };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
}

/** The bundle of every offered starter, in name order. */
export async function ensureStarterBundles(image: {
  readonly dir: string;
  readonly boot: ImageBootConfig;
}): Promise<
  readonly { readonly dir: string; readonly bundle: StarterBundle; readonly built: boolean }[]
> {
  // One starter's failure neither hides which starter failed nor stops the others' builds.
  const bundles = [];
  const failed: string[] = [];
  for (const name of starterNames(CHECKOUT_STARTERS)) {
    try {
      bundles.push(await ensureStarterBundle(image, name));
    } catch (error) {
      failed.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed.length > 0) throw new Error(`starter bundles failed:\n${failed.join("\n")}`);
  return bundles;
}

/** The bundle's manifest when every file it lists has its recorded bytes, else undefined. */
async function intactBundle(dir: string): Promise<StarterBundle | undefined> {
  try {
    const bundle = JSON.parse(await readFile(join(dir, MANIFEST), "utf8")) as StarterBundle;
    const files = await fileHashes(dir);
    files.delete(MANIFEST);
    if (
      files.size !== bundle.files.length ||
      bundle.files.some((file) => files.get(file.path) !== file.sha256)
    ) {
      return undefined;
    }
    return bundle;
  } catch {
    return undefined;
  }
}

/** Every file under `root` by its POSIX path, in path order, with its SHA-256. */
async function fileHashes(root: string): Promise<Map<string, string>> {
  const found: [string, string][] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        found.push([relative(root, path).split(sep).join("/"), sha256Hex(await readFile(path))]);
      } else throw new Error(`starter bundle entry is neither file nor directory: ${path}`);
    }
  };
  await walk(root);
  return new Map(found.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}
