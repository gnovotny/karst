/**
 * Folder write-back of `karst.records.json` (catalog records design 3.7). With history, records
 * come from the project store; the file on disk is never input. After the installer, the file is
 * rewritten from the delivered revision only when the set of records its source names changed.
 */
import { constants } from "node:fs";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import {
  CATALOG_RECORDS_FILE_NAME_V1,
  catalogRecordDigestsInTextV1,
  isCanonicalProjectModulePath,
  joinCatalogRecordsFileV1,
} from "@karst/nf-core";
import type { AcceptedProjectHistory } from "@karst/authoring/project-session";
import type { ProjectActivityEmit } from "./activity.js";

/** The delivered revision's source files: content hash by path, and the bytes of one path. */
interface CatalogRecordsFileSourcesV1 {
  readonly sources: readonly Readonly<{ path: string; contentHash: string }>[];
  sourceBytes(path: string): Uint8Array;
}

export interface CatalogRecordsFileWriteBackV1 {
  /** Called once the folder holds the delivered revision's sources; it reports, never throws. */
  delivered(sources: CatalogRecordsFileSourcesV1): Promise<void>;
  /** After the last delivery: keeps the module map current for the next start; never throws. */
  close(): Promise<void>;
}

/** What was last written: the sorted digests and the file's hash. */
interface WrittenRecordsFileV1 {
  readonly digests: readonly string[];
  readonly hash: string;
}

/** The digests one module's text names, at its content hash. */
interface NamedModuleV1 {
  readonly contentHash: string;
  readonly digests: readonly string[];
}

/**
 * `.karst/state/records-file.json`: the file last written (null for none) and the module map of
 * the last delivered revision, so neither a restart nor the first edit after it reads the records
 * file or rescans an unchanged module.
 */
interface RecordsFileStateV1 {
  readonly file: WrittenRecordsFileV1 | null;
  readonly modules: ReadonlyMap<string, NamedModuleV1>;
}

const STATE_SCHEMA = "karst.records-file-state.v1";
const decoder = new TextDecoder();
const encoder = new TextEncoder();

const errnoCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;

async function readOptional(path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/**
 * Create `root/segments...` one directory at a time, fsyncing each new directory's parent so the
 * entry survives a crash.
 */
async function makeDirectories(root: string, segments: readonly string[]): Promise<string> {
  let parent = root;
  for (const segment of segments) {
    const path = join(parent, segment);
    try {
      await mkdir(path);
      await syncDirectory(parent);
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }
    parent = path;
  }
  return parent;
}

/**
 * Write `bytes` to a temporary file in `temporaryDirectory` (`.karst/state/`, so a crash leaks
 * nothing into the project root), fsync it, rename it over `directory/name` and fsync `directory`.
 */
async function writeAtomic(
  temporaryDirectory: string,
  directory: string,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  const temporary = join(temporaryDirectory, `.${name}.${globalThis.crypto.randomUUID()}.tmp`);
  const file = await open(temporary, "wx", 0o644);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, join(directory, name));
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await syncDirectory(directory);
}

/**
 * Copy `bytes` into a new `.karst/state/records-edits/<ms>[-<n>]/` directory; a name taken in the
 * same millisecond moves to the next suffix. Returns the copy's path relative to `root`.
 */
async function keepAside(root: string, bytes: Uint8Array): Promise<string> {
  const edits = await makeDirectories(root, [".karst", "state", "records-edits"]);
  const stamp = String(Date.now());
  for (let suffix = 0; ; suffix += 1) {
    const name = suffix === 0 ? stamp : `${stamp}-${String(suffix)}`;
    const directory = join(edits, name);
    try {
      await mkdir(directory);
    } catch (error) {
      if (errnoCode(error) === "EEXIST") continue;
      throw error;
    }
    const copy = await open(join(directory, CATALOG_RECORDS_FILE_NAME_V1), "wx", 0o644);
    try {
      await copy.writeFile(bytes);
      await copy.sync();
    } finally {
      await copy.close();
    }
    await syncDirectory(directory);
    await syncDirectory(edits);
    return `.karst/state/records-edits/${name}/${CATALOG_RECORDS_FILE_NAME_V1}`;
  }
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function decodeState(bytes: Uint8Array | undefined): RecordsFileStateV1 | null {
  if (bytes === undefined) return null;
  try {
    const value = JSON.parse(decoder.decode(bytes)) as Record<string, unknown>;
    const file = value.file as Record<string, unknown> | null;
    const modules = value.modules as Record<string, Record<string, unknown>>;
    if (
      value.schema !== STATE_SCHEMA ||
      (file !== null && (typeof file?.hash !== "string" || !isStrings(file.digests))) ||
      typeof modules !== "object" ||
      modules === null
    )
      return null;
    const map = new Map<string, NamedModuleV1>();
    for (const [path, row] of Object.entries(modules)) {
      const digests = row.digests ?? [];
      if (typeof row.contentHash !== "string" || !isStrings(digests)) return null;
      map.set(path, { contentHash: row.contentHash, digests });
    }
    return {
      file: file === null ? null : { digests: file.digests as string[], hash: file.hash as string },
      modules: map,
    };
  } catch {
    // A damaged state reads as none: every module is scanned once, and the file on disk is kept
    // aside before any overwrite.
    return null;
  }
}

function encodeState(state: RecordsFileStateV1): Uint8Array {
  const modules: Record<string, { contentHash: string; digests?: readonly string[] }> = {};
  for (const [path, row] of state.modules)
    modules[path] =
      row.digests.length === 0
        ? { contentHash: row.contentHash }
        : { contentHash: row.contentHash, digests: row.digests };
  return encoder.encode(`${JSON.stringify({ file: state.file, modules, schema: STATE_SCHEMA })}\n`);
}

const sameDigests = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((digest, index) => digest === right[index]);

export function createCatalogRecordsFileWriteBackV1(input: {
  readonly root: string;
  readonly history: Pick<AcceptedProjectHistory, "readCatalogRecords">;
  readonly emit?: ProjectActivityEmit;
}): CatalogRecordsFileWriteBackV1 {
  const stateDirectory = join(input.root, ".karst", "state");
  const statePath = join(stateDirectory, "records-file.json");
  const filePath = join(input.root, CATALOG_RECORDS_FILE_NAME_V1);
  /** The digests each module of the last delivered revision names, by path. */
  let named = new Map<string, NamedModuleV1>();
  /** The file last written; null for none. */
  let written: WrittenRecordsFileV1 | null = null;
  /** The state is read once per process, by the first delivery that checks records. */
  let loaded = false;
  /** `named` differs from the persisted module map. */
  let dirty = false;
  let queue: Promise<void> = Promise.resolve();

  const note = (level: "warn" | "error", message: string, detail: unknown): void => {
    try {
      input.emit?.({ kind: "note", component: "records-file", level, message, detail });
    } catch {
      // Observation only.
    }
  };

  /** The sorted digests the sources name. Only a module whose content hash changed is scanned. */
  const namedDigests = (sources: CatalogRecordsFileSourcesV1): readonly string[] => {
    const next = new Map<string, NamedModuleV1>();
    const digests = new Set<string>();
    let changed = false;
    for (const { path, contentHash } of sources.sources) {
      if (!isCanonicalProjectModulePath(path)) continue;
      let row = named.get(path);
      if (row?.contentHash !== contentHash) {
        row = {
          contentHash,
          digests: catalogRecordDigestsInTextV1(decoder.decode(sources.sourceBytes(path))),
        };
        changed = true;
      }
      next.set(path, row);
      for (const digest of row.digests) digests.add(digest);
    }
    if (changed || next.size !== named.size) dirty = true;
    named = next;
    return [...digests].sort();
  };

  /** `.karst/state/` exists (created with fsynced parents once per process). */
  let stateReady = false;
  const ensureState = async (): Promise<void> => {
    if (stateReady) return;
    await makeDirectories(input.root, [".karst", "state"]);
    stateReady = true;
  };

  const persist = async (): Promise<void> => {
    await ensureState();
    await writeAtomic(
      stateDirectory,
      stateDirectory,
      "records-file.json",
      encodeState({ file: written, modules: named }),
    );
    dirty = false;
  };

  const writeBack = async (sources: CatalogRecordsFileSourcesV1): Promise<void> => {
    if (!loaded) {
      // Without a usable state every module is scanned once; with one, only changed modules.
      const state = decodeState(await readOptional(statePath));
      written = state?.file ?? null;
      if (named.size === 0 && state !== null) named = new Map(state.modules);
      loaded = true;
    }
    const wanted = namedDigests(sources);
    const previous = written?.digests ?? [];
    if (sameDigests(wanted, previous)) return;
    // Every digest a real marker names is stored before the text names it; a digest the store
    // lacks is marker-shaped text that is not a marker (a string literal), and the file omits it.
    const records = input.history.readCatalogRecords(wanted);
    const digests = wanted.filter((digest) => records.has(digest));
    if (sameDigests(digests, previous)) return;
    const bytes = encoder.encode(
      joinCatalogRecordsFileV1(digests.map((digest) => records.get(digest)!)),
    );
    const hash = hashCanonicalId("b3:", bytes);
    const current = await readOptional(filePath);
    const currentHash = current === undefined ? undefined : hashCanonicalId("b3:", current);
    if (current === undefined || currentHash !== hash) {
      let kept: string | undefined;
      if (current !== undefined && (written === null || currentHash !== written.hash)) {
        // An edit out of band (or a crash after a commit and before its write): keep it aside.
        try {
          kept = await keepAside(input.root, current);
        } catch (error) {
          note(
            "error",
            `${CATALOG_RECORDS_FILE_NAME_V1} was edited outside Karst and could not be kept aside; it is left as it is`,
            { path: CATALOG_RECORDS_FILE_NAME_V1, error: String(error) },
          );
          return;
        }
      }
      await ensureState();
      await writeAtomic(stateDirectory, input.root, CATALOG_RECORDS_FILE_NAME_V1, bytes);
      if (kept !== undefined)
        note(
          "warn",
          `${CATALOG_RECORDS_FILE_NAME_V1} was edited outside Karst; the edit is kept in ${kept} and the file is rewritten from the project's records`,
          { path: CATALOG_RECORDS_FILE_NAME_V1, kept },
        );
    }
    written = { digests, hash };
    await persist();
  };

  return Object.freeze({
    delivered(sources: CatalogRecordsFileSourcesV1): Promise<void> {
      const run = queue.then(() =>
        writeBack(sources).catch((error: unknown) => {
          note("error", `${CATALOG_RECORDS_FILE_NAME_V1} could not be written`, {
            path: CATALOG_RECORDS_FILE_NAME_V1,
            error: String(error),
          });
        }),
      );
      queue = run;
      return run;
    },
    async close(): Promise<void> {
      await queue;
      if (!dirty) return;
      await persist().catch((error: unknown) => {
        note("error", "the records file state could not be saved", { error: String(error) });
      });
    },
  });
}
