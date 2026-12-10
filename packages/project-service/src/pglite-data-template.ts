/**
 * Fresh PGlite data directories restored from a verified per-user template (HUMAN ruling
 * 2026-10-09, option C).
 *
 * Problem: PGlite creates a missing database by running initdb in a second in-memory instance and
 * writing the result into the data directory. That is about 1.05 s of a 1.3 s fresh worker open,
 * paid by every new project. Restarting an existing directory takes about 0.2 s.
 *
 * Solution: PGlite itself creates one database per exact runtime in a template directory, the
 * worker's boot DDL is applied to it, it is closed cleanly, and every file's path and size are
 * recorded in a manifest. A fresh project copies that directory with `copyFile`, checking each copied
 * file's size against the manifest, and then starts through PGlite's ordinary resume path. The template is the
 * state a project's own directory has after its first worker stops, so a restored database is one
 * PGlite has already proved it can resume, and the worker finds its boot DDL recorded.
 *
 * The template key is the SHA-256 of every runtime file PGlite loads to create and open a database
 * (which pins the exact runtime without reading package metadata from the installed tree), Karst' initialization options (the start settings it appends to PGlite's
 * defaults) and the boot DDL digest. A missing or invalid template, a failed creation and any size mismatch fall back to
 * PGlite's own creation; a template that failed verification is discarded so the next fresh project
 * rebuilds it.
 *
 * A copy writes the restore marker first, `PG_VERSION` last and removes the marker after it. A data
 * directory that still holds the marker was written only by an unfinished restore, before PGlite
 * ever opened it, so the next start clears it and restores again.
 *
 * Clusters copied from one template share PostgreSQL's system identifier; only physical replication
 * compares it, and a project database never replicates.
 *
 * The file contents are not hashed. The template is written by this module and published by one
 * rename after PGlite closed it and the manifest was written, so a published template is complete;
 * the key covers runtime drift; the size check catches truncation. Corruption after publication has
 * the same exposure as the project's own data directory, which PGlite resumes without a content
 * check. Nor is any check an authenticity check: a process that can rewrite the template runs as
 * this user and could rewrite the project's database directly (security finding triage: FILE/COMMENT for
 * disposable local dogfood).
 *
 * Each template is about 39 MB and the key changes with every boot DDL change. Creating a template
 * therefore removes, best effort, every other key's template and every `.staging-<pid>-*` or
 * `.discard-<pid>-*` folder whose process is gone or that is older than `STALE_AFTER_MS`. A process
 * still restoring from a removed template fails its copy and falls back to PGlite's creation.
 */
import { createSha256Stream, sha256Hex } from "@karst/crypto";
import { constants, createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import {
  applyPGliteBootDdl,
  PGLITE_START_SETTINGS,
  pgliteBootDdlMarker,
  pgliteOpenOptions,
} from "./pglite-transport.js";

const TEMPLATE_FORMAT = 2;
const MANIFEST = "manifest.json";
const DATA = "data";
/** Present in a data directory only while a restore is incomplete. */
export const PGLITE_TEMPLATE_RESTORE_MARKER = ".karst-template-restore";
/** The files PGlite 0.5.x loads to run initdb and open a database, relative to its `dist/`. */
const RUNTIME_FILES = Object.freeze([
  "index.js",
  "pglite.wasm",
  "pglite.data",
  "initdb.js",
  "initdb.wasm",
]);
/**
 * What the worker's `new PGlite` adds to PGlite's defaults (`pgliteOpenOptions`); any option added
 * there belongs here. The defaults themselves are pinned by the runtime file digests.
 */
const INITIALIZATION_OPTIONS = Object.freeze({ startSettings: PGLITE_START_SETTINGS });
const COPY_CONCURRENCY = 8;
const KEY = /^[0-9a-f]{64}$/u;
/** Work folders name their creating process: `.staging-<pid>-<uuid>`, `.discard-<pid>-<uuid>`. */
const WORK_FOLDER = /^\.(?:staging|discard)-(\d+)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
/** A creation takes seconds; a work folder this old outlived its process even if its pid was reused. */
export const STALE_AFTER_MS = 10 * 60_000;

export type PGliteDataTemplateOutcome =
  /** The data directory now holds a verified template copy. */
  | "restored"
  /** The data directory already holds a database; PGlite resumes it. */
  | "existing"
  /** The data directory is absent, or holds files no restore wrote; PGlite decides as before. */
  | "unrecognized"
  /** The template was unavailable or failed verification; the data directory is empty again. */
  | "fallback";

interface PGliteDataTemplateManifest {
  readonly format: 2;
  readonly kind: "pglite-data-template";
  readonly key: string;
  readonly directories: readonly string[];
  readonly files: readonly Readonly<{ readonly path: string; readonly size: number }>[];
}

export interface PGliteDataTemplateOptions {
  readonly dataDirectory: string;
  /** Per-user directory holding one subdirectory per template key. */
  readonly templateDirectory: string;
  /** Default: the installed `@electric-sql/pglite` that this module resolves. */
  readonly pgliteDistDirectory?: string;
}

class TemplateMismatch extends Error {}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

/** The `dist/` directory of the PGlite package the worker imports. */
function pgliteDistDirectory(): string {
  return dirname(createRequire(import.meta.url).resolve("@electric-sql/pglite"));
}

/** Streamed, so the worker never holds a whole runtime file (9 MB `pglite.wasm`) in one Buffer. */
async function fileSha256Hex(path: string): Promise<string> {
  const hash = createSha256Stream();
  hash.init();
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest();
}

/** The exact-runtime template key: loaded runtime file digests, options and boot DDL. */
export async function pgliteDataTemplateKey(
  distDirectory = pgliteDistDirectory(),
): Promise<string> {
  const files = await Promise.all(
    RUNTIME_FILES.map(
      async (name) => [name, await fileSha256Hex(join(distDirectory, name))] as const,
    ),
  );
  return sha256Hex(
    JSON.stringify({
      format: TEMPLATE_FORMAT,
      runtimeFiles: Object.fromEntries(files),
      initialization: INITIALIZATION_OPTIONS,
      bootDdl: pgliteBootDdlMarker(),
    }),
  );
}

function relativePath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.startsWith("/") ||
    value.split("/").some((part) => part === "" || part === "." || part === "..") ||
    value === PGLITE_TEMPLATE_RESTORE_MARKER
  ) {
    throw new TemplateMismatch("PGlite template path is invalid");
  }
  return value;
}

function ownManifest(value: unknown, key: string): PGliteDataTemplateManifest {
  const row = value as Partial<Record<keyof PGliteDataTemplateManifest, unknown>> | null;
  if (
    row === null ||
    typeof row !== "object" ||
    Array.isArray(row) ||
    Object.keys(row).sort().join() !== "directories,files,format,key,kind" ||
    row.format !== TEMPLATE_FORMAT ||
    row.kind !== "pglite-data-template" ||
    row.key !== key ||
    !Array.isArray(row.directories) ||
    !Array.isArray(row.files)
  ) {
    throw new TemplateMismatch("PGlite template manifest differs from its key");
  }
  const directories = row.directories.map(relativePath);
  const files = row.files.map((entry: unknown) => {
    const file = entry as Record<string, unknown> | null;
    if (
      file === null ||
      typeof file !== "object" ||
      Object.keys(file).sort().join() !== "path,size" ||
      !Number.isSafeInteger(file.size) ||
      (file.size as number) < 0
    ) {
      throw new TemplateMismatch("PGlite template manifest file is invalid");
    }
    return Object.freeze({ path: relativePath(file.path), size: file.size as number });
  });
  const known = new Set(directories);
  for (const path of [...directories, ...files.map((file) => file.path)]) {
    const parent = dirname(path);
    if (parent !== "." && !known.has(parent))
      throw new TemplateMismatch("PGlite template parent is unlisted");
  }
  if (
    new Set([...directories, ...files.map((file) => file.path)]).size !==
      directories.length + files.length ||
    !files.some((file) => file.path === "PG_VERSION")
  ) {
    throw new TemplateMismatch("PGlite template manifest is incomplete");
  }
  return Object.freeze({
    format: 2,
    kind: "pglite-data-template",
    key,
    directories: Object.freeze(directories),
    files: Object.freeze(files),
  });
}

/** Lists a cleanly closed data directory. Anything but directories and regular files refuses. */
async function manifestOf(data: string, key: string): Promise<PGliteDataTemplateManifest> {
  const directories: string[] = [];
  const files: { path: string; size: number }[] = [];
  const walk = async (relative: string): Promise<void> => {
    const entries = await readdir(relative === "" ? data : join(data, relative), {
      withFileTypes: true,
    });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        directories.push(path);
        await walk(path);
      } else if (entry.isFile()) {
        files.push({ path, size: (await stat(join(data, path))).size });
      } else {
        throw new TypeError(`PGlite template entry ${path} is not a file or directory`);
      }
    }
  };
  await walk("");
  return ownManifest(
    { format: TEMPLATE_FORMAT, kind: "pglite-data-template", key, directories, files },
    key,
  );
}

function workFolder(kind: "staging" | "discard"): string {
  return `.${kind}-${String(process.pid)}-${globalThis.crypto.randomUUID()}`;
}

function processAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

/**
 * Best effort and never fatal: removes other keys' templates and work folders that no live
 * process is using. Runs after a template for `key` is published.
 */
export async function prunePGliteDataTemplates(
  templateDirectory: string,
  key: string,
  now = Date.now(),
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(templateDirectory);
  } catch {
    return;
  }
  for (const entry of entries) {
    try {
      if (entry === key) continue;
      if (KEY.test(entry)) {
        await discard(templateDirectory, entry);
        continue;
      }
      const work = WORK_FOLDER.exec(entry);
      if (work === null) continue;
      const live = processAlive(Number(work[1]));
      const old = now - (await stat(join(templateDirectory, entry))).mtimeMs > STALE_AFTER_MS;
      if (!live || old) await rm(join(templateDirectory, entry), { recursive: true, force: true });
    } catch {
      // A concurrent creation or discard may own the entry; the next creation retries.
    }
  }
}

async function discard(templateDirectory: string, key: string): Promise<void> {
  const trash = join(templateDirectory, workFolder("discard"));
  try {
    await rename(join(templateDirectory, key), trash);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  await rm(trash, { recursive: true, force: true });
}

/** The verified manifest of `<templateDirectory>/<key>`, or null when it is absent. */
async function openTemplate(
  templateDirectory: string,
  key: string,
): Promise<PGliteDataTemplateManifest | null> {
  const root = join(templateDirectory, key);
  let observed;
  try {
    observed = await lstat(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (
    !observed.isDirectory() ||
    observed.isSymbolicLink() ||
    (process.getuid !== undefined && observed.uid !== process.getuid())
  ) {
    throw new TemplateMismatch("PGlite template directory is not owned by this user");
  }
  return ownManifest(JSON.parse(await readFile(join(root, MANIFEST), "utf8")) as unknown, key);
}

/** PGlite creates one database with the boot DDL and closes it; the first template for a key wins. */
async function createTemplate(templateDirectory: string, key: string): Promise<void> {
  await mkdir(templateDirectory, { recursive: true, mode: 0o700 });
  const staging = join(templateDirectory, workFolder("staging"));
  await mkdir(staging, { mode: 0o700 });
  try {
    const data = join(staging, DATA);
    await mkdir(data, { mode: 0o700 });
    const { PGlite } = await import("@electric-sql/pglite");
    const database = new PGlite(data, pgliteOpenOptions(PGlite.defaultStartParams));
    try {
      await database.waitReady;
      await applyPGliteBootDdl(database);
    } finally {
      await database.close();
    }
    await writeFile(join(staging, MANIFEST), `${JSON.stringify(await manifestOf(data, key))}\n`, {
      flag: "wx",
    });
    try {
      await rename(staging, join(templateDirectory, key));
    } catch (error) {
      if (errorCode(error) !== "ENOTEMPTY" && errorCode(error) !== "EEXIST") throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await prunePGliteDataTemplates(templateDirectory, key);
}

/** Empties a data directory a restore owns: `PG_VERSION` first and the marker last. */
async function clearRestore(dataDirectory: string): Promise<void> {
  await rm(join(dataDirectory, "PG_VERSION"), { force: true });
  for (const entry of await readdir(dataDirectory)) {
    if (entry !== PGLITE_TEMPLATE_RESTORE_MARKER) {
      await rm(join(dataDirectory, entry), { recursive: true, force: true });
    }
  }
  await rm(join(dataDirectory, PGLITE_TEMPLATE_RESTORE_MARKER), { force: true });
}

async function copyChecked(
  manifest: PGliteDataTemplateManifest,
  source: string,
  dataDirectory: string,
): Promise<void> {
  // The kernel copies the bytes, so the template's 39 MB never pass through the worker's malloc heap.
  const copy = async (file: PGliteDataTemplateManifest["files"][number]): Promise<void> => {
    const target = join(dataDirectory, file.path);
    await copyFile(join(source, file.path), target, constants.COPYFILE_EXCL);
    if ((await stat(target)).size !== file.size) {
      throw new TemplateMismatch(
        `PGlite template file ${file.path} differs from its manifest size`,
      );
    }
  };
  for (const directory of manifest.directories) await mkdir(join(dataDirectory, directory));
  const queue = manifest.files.filter((file) => file.path !== "PG_VERSION");
  let next = 0;
  let failure: { readonly error: unknown } | undefined;
  // Every copier settles before a failure propagates, so clearing never races a late write.
  await Promise.all(
    Array.from({ length: COPY_CONCURRENCY }, async () => {
      while (failure === undefined && next < queue.length) {
        try {
          await copy(queue[next++]!);
        } catch (error) {
          failure ??= { error };
        }
      }
    }),
  );
  if (failure !== undefined) throw failure.error;
  await copy(manifest.files.find((file) => file.path === "PG_VERSION")!);
}

/**
 * Restores an empty PGlite data directory from the template of the installed PGlite runtime,
 * creating that template first when it is absent. Runs after the worker's launch gate.
 */
export async function restorePGliteDataTemplate(
  options: PGliteDataTemplateOptions,
): Promise<PGliteDataTemplateOutcome> {
  const { dataDirectory, templateDirectory } = options;
  let entries: string[];
  try {
    entries = await readdir(dataDirectory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "unrecognized";
    throw error;
  }
  if (entries.includes(PGLITE_TEMPLATE_RESTORE_MARKER)) {
    await clearRestore(dataDirectory);
  } else if (entries.includes("PG_VERSION")) {
    return "existing";
  } else if (entries.length > 0) {
    return "unrecognized";
  }
  let key: string;
  let manifest: PGliteDataTemplateManifest;
  try {
    key = await pgliteDataTemplateKey(options.pgliteDistDirectory);
    let opened = await openTemplate(templateDirectory, key).catch(async (error: unknown) => {
      if (error instanceof TemplateMismatch || error instanceof SyntaxError)
        await discard(templateDirectory, key);
      throw error;
    });
    if (opened === null) {
      await createTemplate(templateDirectory, key);
      opened = await openTemplate(templateDirectory, key);
      if (opened === null) throw new Error("PGlite template creation did not publish a template");
    }
    manifest = opened;
  } catch {
    return "fallback";
  }
  await writeFile(join(dataDirectory, PGLITE_TEMPLATE_RESTORE_MARKER), `${key}\n`, { flag: "wx" });
  try {
    await copyChecked(manifest, join(templateDirectory, key, DATA), dataDirectory);
  } catch (error) {
    await clearRestore(dataDirectory);
    if (error instanceof TemplateMismatch || errorCode(error) === "ENOENT") {
      await discard(templateDirectory, key).catch(() => undefined);
    }
    return "fallback";
  }
  await rm(join(dataDirectory, PGLITE_TEMPLATE_RESTORE_MARKER));
  return "restored";
}
