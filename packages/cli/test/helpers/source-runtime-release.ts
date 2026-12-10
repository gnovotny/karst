/**
 * The checkout's source runtime archived as a local `karst` release, for a test that creates and
 * installs a project without a published release: `runCreate`'s and `karst upgrade`'s
 * `localRelease`, with the closure pins and release metadata a release of this runtime ships.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createGzip } from "node:zlib";

import { releasePackagesOf } from "@karst/project-service/project-dependencies";

import { decodeLibraryPartition } from "../../../client-compiler/src/compile/library-partition.js";
import {
  releaseClosurePins,
  type Manifest,
  type ReleaseClosurePin,
} from "../../../project-service/src/release-library-partition.js";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));

export type SourceRuntimeRelease = Readonly<{
  path: string;
  integrity: string;
  version: string;
  pins: readonly ReleaseClosurePin[];
  /** What a release of this runtime holds a lockfile to (`release-metadata.json`'s terms). */
  checked: ReturnType<typeof releasePackagesOf>;
  /** `release-metadata.json` `lifecycleScripts.generatedProject`, `karst create`'s script policy. */
  lifecycleScripts: readonly string[];
}>;

/**
 * The pins a release records for its partition (`release-metadata.json` `libraryPartition.pins`),
 * derived as release assembly derives them: `releaseClosurePins` over the npm layout the partition
 * was compiled from, here the runtime's authority, and the packages its compile read.
 */
async function closurePinsOf(
  authority: string,
  partition: Uint8Array,
): Promise<readonly ReleaseClosurePin[]> {
  const lock = JSON.parse(await readFile(join(authority, "package-lock.json"), "utf8")) as {
    packages: Record<string, unknown>;
  };
  const placed = new Map<string, Manifest>();
  for (const path of Object.keys(lock.packages)) {
    if (path === "") continue;
    placed.set(
      path,
      JSON.parse(await readFile(join(authority, path, "package.json"), "utf8")) as Manifest,
    );
  }
  return releaseClosurePins(placed, new Set(decodeLibraryPartition(partition).read));
}

/** Archives the prepared source runtime into `directory` as `karst-<version>.tgz`. */
export async function sourceRuntimeRelease(directory: string): Promise<SourceRuntimeRelease> {
  const { prepareSourceRuntime, SOURCE_LIBRARY_PARTITION } = (await import(
    pathToFileURL(join(REPO, "packages/karst/scripts/prepare-source-runtime.mjs")).href
  )) as {
    prepareSourceRuntime(): Promise<{ readonly root: string }>;
    SOURCE_LIBRARY_PARTITION: string;
  };
  const runtime = await prepareSourceRuntime();
  const { version } = JSON.parse(
    await readFile(join(runtime.root, "package/package.json"), "utf8"),
  ) as { version: string };
  const pins = await closurePinsOf(
    join(runtime.root, "authority"),
    await readFile(join(runtime.root, SOURCE_LIBRARY_PARTITION)),
  );
  const census = JSON.parse(
    await readFile(join(REPO, "packages/karst/release-input-census.json"), "utf8"),
  ) as { lifecycleScripts: { generatedProject: readonly string[] } };
  const metadataBytes = new TextEncoder().encode(
    JSON.stringify({ version, libraryPartition: { pins } }),
  );
  // The source runtime ships no `release-metadata.json`; `karst upgrade` reads the installed one.
  const staging = await mkdtemp(join(directory, "release-metadata-"));
  await writeFile(join(staging, "release-metadata.json"), metadataBytes);
  // `npm pack`'s layout (`package/`, no `node_modules`, links stored as files) at gzip level 1:
  // `npm pack` compresses the 58 MB package at level 9 in about 8s, which every case waits for.
  // Its `files` selection is the whole built package, so the entries are the same. The prepared
  // partition goes where a release ships one (`frozen/library-partition.bin`).
  const path = join(directory, `karst-${version}.tgz`);
  const tar = spawn(
    "tar",
    [
      "-C",
      runtime.root,
      "--exclude=package/node_modules",
      "--hard-dereference",
      "--transform",
      `s,^${SOURCE_LIBRARY_PARTITION}$,package/frozen/library-partition.bin,`,
      "--transform",
      "s,^release-metadata.json$,package/release-metadata.json,",
      "-cf",
      "-",
      "package",
      SOURCE_LIBRARY_PARTITION,
      "-C",
      staging,
      "release-metadata.json",
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = new Promise<number | null>((resolve, reject) => {
    tar.once("error", reject);
    tar.once("close", resolve);
  });
  await pipeline(tar.stdout, createGzip({ level: 1 }), createWriteStream(path));
  const code = await exited;
  await rm(staging, { recursive: true, force: true });
  if (code !== 0) throw new Error(`tar of the source runtime exited ${String(code)}`);
  const integrity = `sha512-${createHash("sha512")
    .update(await readFile(path))
    .digest("base64")}`;
  return Object.freeze({
    path,
    integrity,
    version,
    pins,
    checked: releasePackagesOf(metadataBytes),
    lifecycleScripts: census.lifecycleScripts.generatedProject,
  });
}
