/**
 * A karstbox backup (`karst-backup-*.zip`, `packages/browser-runtime/web/project-backup.js`) read
 * for `karst create --from-backup`: `readBrowserBackup` checks the whole archive and maps each restorable file to
 * its native path before anything is written; `placeBrowserBackup` writes them into a shell `karst
 * create` made, and the history head's dependency files into the project root, so `karst upgrade`
 * installs the running release over them and re-admits the source. The database registries are not
 * read: the single `sqlite/<store>/` directory is the app database.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync, type UnzipFileInfo } from "fflate";

import { sha256Hex } from "@karst/crypto";
import { probeSelectedAcceptedHistoryFormat } from "@karst/authoring/project-session";
import type { ProjectDependencyFileV1 } from "@karst/atlas";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";

import { openProjectAcceptedHistoryReadOnly } from "./accepted-history-read-only.js";
import { readProjectDependencyFiles, writeProjectDependencyFiles } from "./dependency-files.js";
import type { ProjectMutationLeaseRoot } from "./mutation-lease.js";
import { SQLITE_DATABASE_RELATIVE_PATH } from "./pglite-runtime-manifest.js";

export const BROWSER_BACKUP_SCHEMA = "karst.browser-backup.v1";
const MANIFEST = "karst-backup.json";
const HISTORY_FILE = "workspace/.karst/state/accepted-history/history.sqlite";
const HISTORY_DIRECTORY = ".karst/state/accepted-history";
const SQLITE_FILE = "data.sqlite";
/** Pi's settings files with a native counterpart in `.karst/state/` (`route.json` beside `classifier.json`). */
const PI_SETTINGS = new Set(["agent-provider.json", "classifier.json", "route.json"]);
/** Files written owner-only, as `project-secrets.ts` and `deploy-records.ts` write them. */
const SECRET_FILES = new Set([".env", ".karst/state/secrets/deploys.json"]);
const SECRETS_DIRECTORY = ".karst/state/secrets";
const MANIFEST_MAX_BYTES = 16 * 1024 * 1024;
/** The most the listed files may hold: the archive is unpacked in memory. */
const ARCHIVE_MAX_BYTES = 2 * 1024 ** 3;
const CONVERSATIONS = ".karst/state/conversations/";
/** The browser runtime's project root (`KARSTBOX_SECRETS_FOLDER`, `@karst/os/browser-storage`). */
const BROWSER_PROJECT_ROOT = "/workspace";

export type BrowserBackupRefusalReason =
  /** Not a zip, or its manifest is missing or malformed. */
  | "archive-unreadable"
  /** The manifest's `schema` is not `karst.browser-backup.v1`. */
  | "schema"
  /** A listed file is absent from the archive. */
  | "file-missing"
  /** A file's size (declared or unpacked) or SHA-256 differs from the manifest's. */
  | "file-digest"
  /** The listed files hold more than 2 GiB. */
  | "archive-too-large"
  /** Two files map to one native path, or one native path is both a file and a folder. */
  | "file-conflict"
  /** A `-wal` file without its store's main file. */
  | "wal-unpaired"
  /** A reset was pending: the stores may be half deleted. */
  | "reset-pending"
  /** The archive holds a file the manifest does not list. */
  | "file-unlisted"
  /** A path that would leave its folder. */
  | "file-path"
  /** No accepted history, or more than one. */
  | "history-count"
  /** More than one SQLite store. */
  | "sqlite-count"
  /** A PGlite store: its raw `opfs-ahp` files are no Postgres data directory. */
  | "pglite"
  /** The history or the database was kept raw under `unreadable/`. */
  | "unreadable-store"
  /** The history's header is not this release's format. */
  | "history-format"
  /** The manifest names no starter. */
  | "starter-missing"
  /** The manifest's starter is one this release does not offer. */
  | "starter-unknown";

/** KST_BROWSER_BACKUP_REFUSED: `karst create --from-backup` wrote nothing. */
export class BrowserBackupRefusal extends Error {
  readonly code = "KST_BROWSER_BACKUP_REFUSED";
  readonly fault = "user";
  readonly repair: {
    readonly id: "use-restorable-backup";
    readonly params: {
      readonly path: string;
      readonly reason: BrowserBackupRefusalReason;
      readonly file?: string;
      readonly sourceCommit?: string;
    };
  };

  constructor(
    path: string,
    reason: BrowserBackupRefusalReason,
    detail: string,
    extra: { readonly file?: string; readonly sourceCommit?: string } = {},
  ) {
    super(`KST_BROWSER_BACKUP_REFUSED: ${path}: ${detail}; nothing was written`);
    this.name = "BrowserBackupRefusal";
    this.repair = { id: "use-restorable-backup", params: { path, reason, ...extra } };
  }
}

/** One file `placeBrowserBackup` writes, at its project-relative native path. */
export interface BrowserBackupFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  /** Its path in the archive. */
  readonly from: string;
}

/** Archive files of one kind that restore leaves out, named in its output. */
export interface BrowserBackupLeftOut {
  readonly part: string;
  readonly paths: readonly string[];
}

export interface BrowserBackupPlan {
  readonly starter: string;
  readonly sourceCommit?: string;
  readonly files: readonly BrowserBackupFile[];
  readonly leftOut: readonly BrowserBackupLeftOut[];
}

interface ListedFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listedFiles(value: unknown): readonly ListedFile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const files: ListedFile[] = [];
  for (const row of value) {
    if (
      !record(row) ||
      typeof row.path !== "string" ||
      typeof row.bytes !== "number" ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0 ||
      typeof row.sha256 !== "string"
    )
      return undefined;
    files.push({ path: row.path, bytes: row.bytes, sha256: row.sha256 });
  }
  return files;
}

function safeRelative(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * Checks `archive` (the bytes of the file at `path`) and maps each restorable file to its native
 * path. Every check runs before anything is written; each failure is one
 * {@link BrowserBackupRefusal} naming the file and the reason.
 */
export async function readBrowserBackup(
  archive: Uint8Array,
  path: string,
): Promise<BrowserBackupPlan> {
  let manifest: unknown;
  try {
    const bytes = unzipSync(archive, {
      filter: (file) => {
        if (file.name !== MANIFEST) return false;
        if (file.originalSize > MANIFEST_MAX_BYTES)
          throw new Error(`${MANIFEST} declares ${String(file.originalSize)} bytes`);
        return true;
      },
    })[MANIFEST];
    if (bytes === undefined) throw new Error(`${MANIFEST} is missing`);
    manifest = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new BrowserBackupRefusal(
      path,
      "archive-unreadable",
      `not a karstbox backup: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const files = record(manifest) ? listedFiles(manifest.files) : undefined;
  if (!record(manifest) || files === undefined)
    throw new BrowserBackupRefusal(path, "archive-unreadable", `${MANIFEST} is malformed`);
  if (manifest.schema !== BROWSER_BACKUP_SCHEMA)
    throw new BrowserBackupRefusal(
      path,
      "schema",
      `${MANIFEST} has schema ${JSON.stringify(manifest.schema)}, not ${BROWSER_BACKUP_SCHEMA}`,
    );
  if (manifest.resetPending === true)
    throw new BrowserBackupRefusal(
      path,
      "reset-pending",
      "the browser's Reset had not finished, so its stores may be half deleted",
    );
  const sourceCommit =
    typeof manifest.sourceCommit === "string" ? manifest.sourceCommit : undefined;
  const listedBytes = new Map<string, number>();
  let total = 0;
  for (const file of files) {
    if (!safeRelative(file.path))
      throw new BrowserBackupRefusal(path, "file-path", `${file.path} is not a relative path`, {
        file: file.path,
      });
    if (listedBytes.has(file.path))
      throw new BrowserBackupRefusal(path, "file-conflict", `${file.path} is listed twice`, {
        file: file.path,
      });
    listedBytes.set(file.path, file.bytes);
    total += file.bytes;
  }
  if (total > ARCHIVE_MAX_BYTES)
    throw new BrowserBackupRefusal(
      path,
      "archive-too-large",
      `the listed files hold ${String(total)} bytes, more than ${String(ARCHIVE_MAX_BYTES)}`,
    );
  // Only listed files are unpacked, each no larger than listed.
  const admit = (file: UnzipFileInfo): boolean => {
    if (file.name === MANIFEST || file.name.endsWith("/")) return false;
    const bytes = listedBytes.get(file.name);
    if (bytes === undefined)
      throw new BrowserBackupRefusal(path, "file-unlisted", `${file.name} is not in ${MANIFEST}`, {
        file: file.name,
      });
    if (file.originalSize > bytes)
      throw new BrowserBackupRefusal(
        path,
        "file-digest",
        `${file.name} declares ${String(file.originalSize)} bytes, more than the ${String(bytes)} listed`,
        { file: file.name },
      );
    return true;
  };
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(archive, { filter: admit });
  } catch (error) {
    if (error instanceof BrowserBackupRefusal) throw error;
    throw new BrowserBackupRefusal(
      path,
      "archive-unreadable",
      `not a karstbox backup: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const listed = new Set<string>();
  for (const file of files) {
    const bytes = entries[file.path];
    if (bytes === undefined)
      throw new BrowserBackupRefusal(path, "file-missing", `${file.path} is listed but absent`, {
        file: file.path,
      });
    if (bytes.byteLength !== file.bytes || sha256Hex(bytes) !== file.sha256)
      throw new BrowserBackupRefusal(
        path,
        "file-digest",
        `${file.path} differs from its size or SHA-256 in ${MANIFEST}`,
        { file: file.path },
      );
    listed.add(file.path);
  }

  const placed: BrowserBackupFile[] = [];
  const leftOut = new Map<string, string[]>();
  const leave = (part: string, file: string) =>
    leftOut.set(part, [...(leftOut.get(part) ?? []), file]);
  const histories = new Set<string>();
  const databases = new Set<string>();
  const place = (target: string, file: string) =>
    placed.push({ path: target, bytes: entries[file]!, from: file });
  for (const { path: file } of files) {
    const [top, store, ...rest] = file.split("/");
    const inStore = rest.join("/");
    if (top === "pglite")
      throw new BrowserBackupRefusal(
        path,
        "pglite",
        "a PGlite store is not restorable: its files are no Postgres data directory",
        { file },
      );
    if (top === "unreadable" && (store === "history" || store === "sqlite"))
      throw new BrowserBackupRefusal(
        path,
        "unreadable-store",
        `${file} was kept raw because the browser could not read it`,
        { file },
      );
    if (top === "history" && (inStore === HISTORY_FILE || inStore === `${HISTORY_FILE}-wal`)) {
      if (inStore === HISTORY_FILE) histories.add(store!);
      place(`${HISTORY_DIRECTORY}/${inStore.slice(inStore.lastIndexOf("/") + 1)}`, file);
    } else if (top === "sqlite" && (inStore === SQLITE_FILE || inStore === `${SQLITE_FILE}-wal`)) {
      if (inStore === SQLITE_FILE) databases.add(store!);
      place(`${SQLITE_DATABASE_RELATIVE_PATH}${inStore.slice(SQLITE_FILE.length)}`, file);
    } else if (top === "folders" && store === "conversations" && rest.length > 0) {
      place(`${CONVERSATIONS}${inStore}`, file);
    } else if (top === "folders" && store === "outcomes" && rest.length > 0) {
      place(`.karst/outcomes/${inStore}`, file);
    } else if (top === "folders" && store === "secrets" && inStore === ".env") {
      place(".env", file);
    } else if (top === "folders" && store === "secrets" && inStore === "deploys.json") {
      place(".karst/state/secrets/deploys.json", file);
    } else if (
      top === "folders" &&
      store === "pi" &&
      rest.length === 2 &&
      rest[0] === "host-karstbox" &&
      PI_SETTINGS.has(rest[1]!)
    ) {
      place(`.karst/state/${rest[1]!}`, file);
    } else if (top === "project.json" && store === undefined) {
      // karstbox's project record: its starter is the manifest's, which the shell takes.
    } else if (top === "accounts") leave("accounts (the browser's account store)", file);
    else if (top === "folders" && store === "pi") leave("Pi's own files", file);
    else if (top === "folders" && store === "library-extensions")
      leave("library extension builds (rebuilt on demand)", file);
    else if (top === "unreadable") leave("files the browser could not read", file);
    else leave("other files", file);
  }
  // A withheld folder is listed as unreadable without bytes.
  const unreadable = Array.isArray(manifest.unreadable) ? manifest.unreadable : [];
  for (const row of unreadable)
    if (record(row) && typeof row.path === "string" && !listed.has(row.path))
      leave("files the browser could not read", row.path);
  if (histories.size !== 1)
    throw new BrowserBackupRefusal(
      path,
      "history-count",
      `the backup holds ${String(histories.size)} accepted histories, not one`,
    );
  if (databases.size > 1)
    throw new BrowserBackupRefusal(
      path,
      "sqlite-count",
      `the backup holds ${String(databases.size)} SQLite stores, not at most one`,
    );
  // A WAL belongs to the main file of its own store.
  for (const { from } of placed)
    if (from.endsWith("-wal") && !listed.has(from.slice(0, -"-wal".length)))
      throw new BrowserBackupRefusal(
        path,
        "wal-unpaired",
        `${from} has no ${from.slice(from.lastIndexOf("/") + 1, -"-wal".length)} beside it`,
        { file: from },
      );
  const targets = new Map(placed.map((file) => [file.path, file.from]));
  for (const file of placed) {
    const other = targets.get(file.path);
    if (other !== file.from)
      throw new BrowserBackupRefusal(
        path,
        "file-conflict",
        `${file.from} and ${other!} both restore to ${file.path}`,
        { file: file.from },
      );
    for (let at = file.path.indexOf("/"); at !== -1; at = file.path.indexOf("/", at + 1)) {
      const folder = targets.get(file.path.slice(0, at));
      if (folder !== undefined)
        throw new BrowserBackupRefusal(
          path,
          "file-conflict",
          `${folder} restores to a file where ${file.from} needs a folder`,
          { file: file.from },
        );
    }
  }
  const history = placed.find((file) => file.path === `${HISTORY_DIRECTORY}/history.sqlite`)!;
  const probeRoot = await mkdtemp(join(tmpdir(), "karst-restore-probe-"));
  let probe: ReturnType<typeof probeSelectedAcceptedHistoryFormat>;
  try {
    await writeFile(join(probeRoot, "history.sqlite"), history.bytes);
    probe = probeSelectedAcceptedHistoryFormat(probeRoot);
  } finally {
    await rm(probeRoot, { recursive: true, force: true });
  }
  if (!probe.ok)
    throw new BrowserBackupRefusal(
      path,
      "history-format",
      `the accepted history is not this release's format (${probe.reason}${
        "found" in probe
          ? `: ${String(probe.found)}, this release reads ${String(probe.expected)}`
          : ""
      }); run \`karst create --from-backup\` of the Karst release built from ${sourceCommit ?? "the backup's source commit"}`,
      {
        file: `history/${[...histories][0]!}/${HISTORY_FILE}`,
        ...(sourceCommit === undefined ? {} : { sourceCommit }),
      },
    );
  if (typeof manifest.starter !== "string")
    throw new BrowserBackupRefusal(path, "starter-missing", `${MANIFEST} names no starter`);
  return {
    starter: manifest.starter,
    ...(sourceCommit === undefined ? {} : { sourceCommit }),
    files: placed,
    leftOut: [...leftOut].map(([part, paths]) => ({ part, paths })),
  };
}

/**
 * Writes `plan`'s files into the shell `karst create` made at `project` (each must be absent;
 * `.env`, the secrets folder and `deploys.json` owner-only), deletes its `.karst/opening.json`,
 * and writes the restored history head's dependency files into the root for `karst upgrade` to
 * install over: `package.json` as {@link nativeManifest} makes it, the others as recorded (upgrade
 * replaces the lockfile's browser build of `karst`).
 */
export async function placeBrowserBackup(
  project: ProjectMutationLeaseRoot,
  plan: BrowserBackupPlan,
): Promise<void> {
  const shell = (await readProjectDependencyFiles(project.root)).find(
    (file) => file.path === "package.json",
  );
  if (shell === undefined) throw new TypeError("the created project has no package.json");
  await mkdir(join(project.root, dirname(SECRETS_DIRECTORY)), { recursive: true });
  await mkdir(join(project.root, SECRETS_DIRECTORY), { recursive: true, mode: 0o700 });
  await chmod(join(project.root, SECRETS_DIRECTORY), 0o700);
  for (const file of plan.files) {
    const target = join(project.root, ...file.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    const bytes =
      file.path.startsWith(CONVERSATIONS) && file.path.endsWith(".jsonl")
        ? nativeSessionBytes(file.bytes, project.root)
        : file.bytes;
    await writeFile(target, bytes, {
      flag: "wx",
      ...(SECRET_FILES.has(file.path) ? { mode: 0o600 } : {}),
    });
  }
  await rm(join(project.karstDirectory, "opening.json"), { force: true });
  const reader = await openProjectAcceptedHistoryReadOnly(project);
  let head: readonly ProjectDependencyFileV1[] | undefined;
  let starter: readonly ProjectDependencyFileV1[] | undefined;
  try {
    const selector = reader.currentSelector();
    if (selector === null) throw new TypeError("the restored history holds no accepted revision");
    head = (await reader.loadAcceptedRevisionMaterial(selector)).material.source.dependencies;
    // The starter revision: its dependency files are the ones the browser's release created.
    let cursor: { readonly observationVersion: number; readonly beforeSequence: number } | null;
    let first: AcceptedProjectRevisionSelectorV2 | undefined;
    let page = await reader.readHistoryPage({ limit: 100 });
    for (;;) {
      const oldest = page.entries.at(-1);
      if (oldest?.sequence === 0) first = oldest.annotation.accepted;
      cursor = page.nextCursor;
      if (cursor === null || first !== undefined) break;
      page = await reader.readHistoryPage({ limit: 100, cursor });
    }
    if (first === undefined) throw new TypeError("the restored history holds no starter revision");
    starter = (await reader.loadAcceptedRevisionMaterial(first)).material.source.dependencies;
  } finally {
    await reader.close();
  }
  if (head === undefined) return;
  const starterManifest = starter?.find((file) => file.path === "package.json")?.bytes;
  await writeProjectDependencyFiles(
    project.root,
    head.map((file) =>
      file.path === "package.json"
        ? { ...file, bytes: nativeManifest(file.bytes, starterManifest, shell.bytes) }
        : file,
    ),
  );
}

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

/**
 * A Pi session file with its header line's browser paths (`cwd`, `parentSession`) moved to
 * `root`: the browser runtime's project is `/workspace`, and a native listing keeps only the
 * sessions whose `cwd` is the project root. Only the header's bytes change (a BOM and a `\r`
 * are kept); a file whose first line is no UTF-8 JSON session header is unchanged.
 */
export function nativeSessionBytes(bytes: Uint8Array, root: string): Uint8Array {
  const newline = bytes.indexOf(0x0a);
  const lineEnd = newline === -1 ? bytes.length : newline;
  const bom = UTF8_BOM.every((byte, at) => bytes[at] === byte) ? UTF8_BOM.length : 0;
  const crlf = lineEnd > bom && bytes[lineEnd - 1] === 0x0d ? 1 : 0;
  let header: unknown;
  try {
    header = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(bom, lineEnd - crlf),
      ),
    );
  } catch {
    return bytes;
  }
  if (!record(header) || header.type !== "session") return bytes;
  const moved = (value: unknown) =>
    typeof value === "string" &&
    (value === BROWSER_PROJECT_ROOT || value.startsWith(`${BROWSER_PROJECT_ROOT}/`))
      ? `${root}${value.slice(BROWSER_PROJECT_ROOT.length)}`
      : value;
  const native: Record<string, unknown> = { ...header, cwd: moved(header.cwd) };
  if (header.parentSession !== undefined) native.parentSession = moved(header.parentSession);
  const line = new TextEncoder().encode(JSON.stringify(native));
  const result = new Uint8Array(bom + line.length + bytes.length - (lineEnd - crlf));
  result.set(bytes.subarray(0, bom));
  result.set(line, bom);
  result.set(bytes.subarray(lineEnd - crlf), bom + line.length);
  return result;
}

/**
 * The restored `package.json`: the history head's, with `karst` at the shell's specifier and npm
 * `overrides` the shell's release writes in place of the ones the browser's release wrote. Those
 * are exactly the starter revision's (`starter`) overrides the head still holds with the same
 * value, so the browser release's closure pins go and an override the project added or changed
 * stays; the shell's own come first, as npm takes the first rule a key matches. A starter revision
 * without a `package.json` (`starter` undefined) throws: nothing would tell the two apart.
 */
export function nativeManifest(
  head: Uint8Array,
  starter: Uint8Array | undefined,
  shell: Uint8Array,
): Uint8Array {
  const parse = (bytes: Uint8Array): Record<string, unknown> => {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!record(value)) throw new TypeError("package.json is not an object");
    return value;
  };
  const manifest = parse(head);
  const native = parse(shell);
  const overridesOf = (value: Record<string, unknown>) =>
    record(value.overrides) ? value.overrides : {};
  if (starter === undefined)
    throw new TypeError(
      "the history's starter revision records no package.json, so the browser release's overrides cannot be told from the project's",
    );
  const created = overridesOf(parse(starter));
  const own = Object.entries(overridesOf(manifest)).filter(
    ([key, value]) =>
      !Object.hasOwn(created, key) || JSON.stringify(created[key]) !== JSON.stringify(value),
  );
  const overrides = { ...overridesOf(native), ...Object.fromEntries(own) };
  const karst = record(native.dependencies) ? native.dependencies.karst : undefined;
  const changed: Record<string, unknown> = {
    ...manifest,
    dependencies: { ...(record(manifest.dependencies) ? manifest.dependencies : {}), karst },
  };
  if (Object.keys(overrides).length > 0) changed.overrides = overrides;
  else delete changed.overrides;
  return new TextEncoder().encode(`${JSON.stringify(changed, null, 2)}\n`);
}

/** The accepted head's sequence number of the project's history: the revision a start serves. */
export async function acceptedHeadSequence(project: ProjectMutationLeaseRoot): Promise<number> {
  const reader = await openProjectAcceptedHistoryReadOnly(project);
  try {
    const head = reader.currentSelector();
    if (head === null) throw new TypeError("the restored history holds no accepted revision");
    return head.head.seq;
  } finally {
    await reader.close();
  }
}
