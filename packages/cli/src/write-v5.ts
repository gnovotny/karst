import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";

import {
  diag3857,
  diag3858,
  diag5004,
  ejectIntegrityFault,
  type EjectDiagnostic,
  type EjectV5Diagnostic,
} from "./diagnostics.js";
import {
  decodePortableEjectManifestV2,
  EJECT_RELEASE_ARCHIVE_PATH,
  portableEjectOwnedPathsV2,
  PORTABLE_EJECT_MANIFEST_PATH,
  type EjectFileBodyV5,
} from "./eject-v5.js";

type WriteRefusal = EjectDiagnostic | EjectV5Diagnostic;

export interface WriteEjectOptionsV5 {
  /** The release archive, written at `.karst-release/karst.tgz` outside the manifest. */
  readonly releaseArchive?: Uint8Array;
  /**
   * Runs in the complete staged tree before it is published; refusals discard the stage. The
   * native export records its server packages in the lockfile here. Afterwards the stage must
   * still hold exactly the files its `eject.json` lists (plus the release archive).
   */
  readonly prepare?: (stage: string) => Promise<readonly WriteRefusal[]>;
}

function bytes(body: EjectFileBodyV5): Uint8Array {
  return typeof body === "string" ? new TextEncoder().encode(body) : Uint8Array.from(body);
}

function staysInside(outDir: string, rel: string): boolean {
  const root = resolve(outDir);
  const abs = resolve(root, rel);
  return abs !== root && abs.startsWith(`${root}${sep}`);
}

function classifyTargets(files: ReadonlyMap<string, EjectFileBodyV5>): EjectV5Diagnostic[] {
  const diagnostics: EjectV5Diagnostic[] = [];
  const seen = new Map<string, string>();
  for (const rel of files.keys()) {
    if (
      !isPortableLogicalPath(rel) ||
      isAbsolute(rel) ||
      rel.includes("\0") ||
      !staysInside("/root", rel)
    ) {
      diagnostics.push(diag3857(rel));
      continue;
    }
    const folded = rel.toLowerCase();
    const previous = seen.get(folded);
    if (previous !== undefined && previous !== rel) diagnostics.push(diag3858([previous, rel]));
    else seen.set(folded, rel);
  }
  return diagnostics;
}

function verifyOutputRoster(files: ReadonlyMap<string, EjectFileBodyV5>): void {
  const body = files.get(PORTABLE_EJECT_MANIFEST_PATH);
  if (typeof body !== "string") throw new TypeError("portable eject output omits its manifest");
  const expected = portableEjectOwnedPathsV2(decodePortableEjectManifestV2(body));
  const actual = [...files.keys()].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new TypeError("portable eject output roster differs from its manifest");
  }
}

/** Paths the staged tree and its `eject.json` disagree on, after `prepare` ran. */
async function stagedUnlisted(
  stage: string,
  options: WriteEjectOptionsV5,
): Promise<readonly string[]> {
  const listed = new Set(
    portableEjectOwnedPathsV2(
      decodePortableEjectManifestV2(
        await readFile(join(stage, PORTABLE_EJECT_MANIFEST_PATH), "utf8"),
      ),
    ),
  );
  if (options.releaseArchive !== undefined) listed.add(EJECT_RELEASE_ARCHIVE_PATH);
  const present = (await readdir(stage, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(stage, join(entry.parentPath, entry.name)).split(sep).join("/"));
  const presentSet = new Set(present);
  return [
    ...present.filter((path) => !listed.has(path)),
    ...[...listed].filter((path) => !presentSet.has(path)),
  ].sort();
}

async function stageTree(
  parent: string,
  files: ReadonlyMap<string, EjectFileBodyV5>,
  options: WriteEjectOptionsV5,
): Promise<string | readonly WriteRefusal[]> {
  const stage = await mkdtemp(join(parent, ".karst-eject-stage-"));
  try {
    const all =
      options.releaseArchive === undefined
        ? files
        : new Map([...files, [EJECT_RELEASE_ARCHIVE_PATH, options.releaseArchive]]);
    for (const [path, body] of all) {
      const target = join(stage, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes(body));
    }
    const refused = options.prepare === undefined ? [] : await options.prepare(stage);
    const unlisted =
      refused.length > 0 || options.prepare === undefined
        ? []
        : await stagedUnlisted(stage, options);
    if (refused.length > 0 || unlisted.length > 0) {
      await rm(stage, { recursive: true, force: true });
      return refused.length > 0
        ? refused
        : [
            {
              ...ejectIntegrityFault("dependency-manager"),
              message:
                `the staged tree differs from ${PORTABLE_EJECT_MANIFEST_PATH} after its manager run: ` +
                `${unlisted.join(", ")}; nothing was written`,
            },
          ];
    }
    return stage;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Write one new eject tree. Existing destinations are never replaced. A final
 * empty-directory reservation closes the absent-target race before rename.
 */
export async function writeEjectV5(
  files: ReadonlyMap<string, EjectFileBodyV5>,
  outDir: string,
  options: WriteEjectOptionsV5 = {},
): Promise<{ ok: true } | { ok: false; diagnostics: readonly WriteRefusal[] }> {
  const archiveCollision =
    options.releaseArchive === undefined
      ? undefined
      : [...files.keys()].find((path) => path.toLowerCase() === EJECT_RELEASE_ARCHIVE_PATH);
  if (archiveCollision !== undefined) {
    return { ok: false, diagnostics: [diag3858([archiveCollision, EJECT_RELEASE_ARCHIVE_PATH])] };
  }
  const classified = classifyTargets(files);
  if (classified.length > 0) return { ok: false, diagnostics: classified };
  try {
    verifyOutputRoster(files);
  } catch {
    return { ok: false, diagnostics: [ejectIntegrityFault("output-roster")] };
  }
  const target = resolve(outDir);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const stage = await stageTree(parent, files, options);
  if (typeof stage !== "string") return { ok: false, diagnostics: stage };
  try {
    await mkdir(target);
  } catch {
    await rm(stage, { recursive: true, force: true });
    return { ok: false, diagnostics: [diag5004(outDir)] };
  }
  try {
    await rename(stage, target);
    return { ok: true };
  } catch {
    // Remove only our still-empty reservation. If another writer populated it,
    // rmdir refuses and preserves those bytes.
    await rmdir(target).catch(() => undefined);
    await rm(stage, { recursive: true, force: true });
    return { ok: false, diagnostics: [diag5004(outDir)] };
  }
}
