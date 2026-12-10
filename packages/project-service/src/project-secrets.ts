// Helm's Secrets section over the project's environment file. Names leave this module, and
// values only of `PUBLIC_` names; every other value only enters it. A refusal names a change by its
// index, never by its value.
import type { Stats } from "node:fs";
import { join } from "node:path";

import { randomToken, sha256Hex } from "@karst/crypto";
import {
  isPublicSecretName,
  type SecretChangeV1,
  type SecretsAppliedV1,
  type SecretsCommandV1,
  type SecretsStatusV1,
} from "@karst/helm/secrets-protocol";

import { errnoCode } from "@karst/authoring-surface/project-diagnostic";
import {
  projectEnvChanged,
  projectEnvLineMalformed,
  projectSecretChangeRefused,
} from "./diagnostics.js";
import {
  parseProjectEnv,
  parseProjectEnvBytes,
  projectEnvNameFault,
  projectEnvNameNeedsRestart,
  PROJECT_ENV_FILENAME,
  type ProjectEnvironmentFileV1,
  type ProjectEnvLineV1,
} from "./project-env.js";

/** The port behind `POST /__karst/secrets/commands`. `referenced`: the names the served release's code reads, in every profile. */
export interface ProjectSecretsCommandsV1 {
  run(command: SecretsCommandV1, referenced: readonly string[]): Promise<SecretsStatusV1>;
}

/**
 * Applies the saved environment to the running app: `environment` is every entry of the file as
 * the save left it, in file order. It answers how the change reached the app and never rejects
 * for a failed apply; the file is saved whatever it answers.
 */
export type ProjectSecretsApplyV1 = (
  environment: Readonly<Record<string, string>>,
) => Promise<SecretsAppliedV1>;

/**
 * The apply of a saved environment ({@link ProjectSecretsApplyV1}) over the service's ports. It
 * applies the file to the live app server process, then brings open pages to that process's
 * `PUBLIC_` values: whenever the process holds values the served record does not, the record is
 * promoted again. That is decided from the two snapshots, not from this apply's own change, so a
 * save after one whose promotion was held promotes too. `Served` is the record open pages are
 * served from.
 *
 * A promotion that does not become active answers `failed` with its diagnostic code and
 * `pages-not-updated` (the server runs on the new values and open pages were not told), unless
 * the apply itself failed. Any thrown error answers `failed` KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `apply-failed`: an error
 * may name the environment, and the answer is a code and a reason token only.
 */
export function savedEnvironmentApply<Served>(ports: {
  /** The served record; `null` when none is, or the service is closing. */
  readonly served: () => Served | null;
  readonly apply: (
    environment: Readonly<Record<string, string>>,
    served: Served | null,
  ) => Promise<SecretsAppliedV1>;
  /** The live process running `served` holds `PUBLIC_` values or a server-side value its record does not; false when that process is gone. */
  readonly pagesStale: (served: Served) => boolean;
  /** Promotes `served` again under a new cursor; resolves the diagnostic code of one that did not become active. */
  readonly promote: (
    served: Served,
  ) => Promise<{ readonly active: true } | { readonly active: false; readonly code: string }>;
}): ProjectSecretsApplyV1 {
  const failed = (code: string, reason: string): SecretsAppliedV1 =>
    Object.freeze({ outcome: "failed", code, reason });
  return async (environment) => {
    try {
      const prior = ports.served();
      const applied = await ports.apply(environment, prior);
      // A process the record does not name (a recovered host) is promoted by its own reactivation.
      if (prior === null || ports.served() !== prior || !ports.pagesStale(prior)) return applied;
      const promoted = await ports.promote(prior);
      if (promoted.active || applied.outcome === "failed") return applied;
      return failed(
        /^KST_[A-Z0-9_]+$/u.test(promoted.code)
          ? promoted.code
          : "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        "pages-not-updated",
      );
    } catch {
      return failed("KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", "apply-failed");
    }
  };
}

/** The secrets route's reads of the environment file and its atomic replacement through a temporary file. */
export interface ProjectSecretsFileSystem {
  lstat(path: string): Promise<Stats>;
  readFile(path: string): Promise<Uint8Array>;
  mkdir(
    path: string,
    options: { readonly recursive: true; readonly mode: number },
  ): Promise<unknown>;
  writeFile(
    path: string,
    data: string,
    options: { readonly flag: "wx"; readonly mode: number },
  ): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

interface EnvFile {
  /** SHA-256 of the file's bytes; an absent file reads as no bytes, and a `set` creates it. */
  readonly digest: string;
  readonly lines: readonly ProjectEnvLineV1[];
  /** The mode a replacement keeps; `null` when the file is absent (a new file is 0600). */
  readonly mode: number | null;
  readonly regular: boolean;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The line that holds `value` for `name`, or `undefined` when no line can. Written bare when the
 * parser reads it back unchanged (no surrounding whitespace, no leading quote), else in double
 * quotes, which the parser strips without looking inside. A line break, CR or NUL fits neither,
 * and text that does not survive UTF-8 (a lone surrogate) cannot be written as it is.
 */
function projectEnvEntryLine(name: string, value: string): string | undefined {
  if (/[\n\r\0]/u.test(value) || decoder.decode(encoder.encode(value)) !== value) return undefined;
  const bare = value === value.trim() && !value.startsWith('"') && !value.startsWith("'");
  return `${name}=${bare ? value : `"${value}"`}`;
}

/**
 * `.env` text with `changes` applied: a set entry's line is replaced where it stands (keeping a
 * CRLF line's `\r`), a new name is appended before the final newline (the result ends with one), a
 * removal drops the line. Every other line stays byte for byte. Throws KST_SECRET_CHANGE_INVALID for a change it
 * cannot apply; the caller has refused a file with malformed lines.
 */
function applyProjectEnvChanges(
  path: string,
  lines: readonly ProjectEnvLineV1[],
  changes: readonly SecretChangeV1[],
): string {
  const byName = new Map<string, { readonly index: number; readonly change: SecretChangeV1 }>();
  changes.forEach((change, index) => {
    const fault = projectEnvNameFault(change.name);
    if (fault !== undefined) throw projectSecretChangeRefused(path, fault, index);
    if (byName.has(change.name)) throw projectSecretChangeRefused(path, "duplicate-name", index);
    byName.set(change.name, { index, change });
  });
  const entryOf = (index: number, change: SecretChangeV1 & { readonly value: string }): string => {
    const line = projectEnvEntryLine(change.name, change.value);
    if (line === undefined) throw projectSecretChangeRefused(path, "unrepresentable-value", index);
    return line;
  };
  const present = new Set<string>();
  const kept: string[] = [];
  for (const line of lines) {
    const named = line.kind === "entry" ? byName.get(line.name) : undefined;
    if (line.kind === "entry") present.add(line.name);
    if (named === undefined) {
      kept.push(line.text);
      continue;
    }
    if ("remove" in named.change) continue;
    kept.push(entryOf(named.index, named.change) + (line.text.endsWith("\r") ? "\r" : ""));
  }
  const appended: string[] = [];
  for (const { index, change } of byName.values()) {
    if (present.has(change.name)) continue;
    if ("remove" in change) throw projectSecretChangeRefused(path, "unknown-name", index);
    appended.push(entryOf(index, change));
  }
  if (appended.length === 0) return kept.join("\n");
  // `split("\n")` of text ending in a newline ends with an empty line; empty text is one empty line.
  if (kept.at(-1) === "") kept.pop();
  return [...kept, ...appended, ""].join("\n");
}

/** The names and values `text` holds, in file order. */
const entriesOf = (lines: readonly ProjectEnvLineV1[]): readonly (readonly [string, string])[] =>
  lines.flatMap((line) => (line.kind === "entry" ? [[line.name, line.value] as const] : []));

/**
 * `status` reads the environment file `input.file` ({@link projectEnvironmentFile}) and answers its
 * names, the values of its `PUBLIC_` names, the referenced names it lacks and its malformed lines.
 * `set` refuses a stale basis (KST_ENV_FILE_CHANGED_ON_DISK), a malformed file (KST_ENV_FILE_LINE_INVALID) and a change it cannot apply
 * (KST_SECRET_CHANGE_INVALID), checks that the new text reads back as exactly the intended entries, then replaces
 * the file through a temporary file in `file.temporaryDirectory` (on the file's own file system, so
 * the rename is atomic) and a rename. With `apply`, the save then applies the file's entries to the
 * running app and its reply carries the outcome (`applied`); a failed apply is an outcome, not a
 * refused save. A save and its apply run one at a time, so two saves on one basis cannot both pass
 * the basis check and each apply sees its own save's file. A file that is a directory refuses both
 * commands with KST_SECRET_CHANGE_INVALID `not-regular-file`.
 */
export function createProjectSecretsCommands(input: {
  readonly file: ProjectEnvironmentFileV1;
  readonly fileSystem: ProjectSecretsFileSystem;
  readonly apply?: ProjectSecretsApplyV1;
}): ProjectSecretsCommandsV1 {
  const { fileSystem, file: location } = input;
  const { path } = location;
  let writes: Promise<unknown> = Promise.resolve();

  async function read(): Promise<EnvFile> {
    let regular = true;
    let mode: number | null = null;
    let bytes: Uint8Array = new Uint8Array();
    try {
      const stats = await fileSystem.lstat(path);
      regular = stats.isFile();
      mode = stats.mode & 0o777;
      // The launcher reads through a symbolic link; so does the status.
      bytes = await fileSystem.readFile(path);
    } catch (error) {
      if (errnoCode(error) === "EISDIR") throw projectSecretChangeRefused(path, "not-regular-file");
      if (errnoCode(error) !== "ENOENT") throw error;
    }
    return Object.freeze({
      digest: sha256Hex(bytes),
      lines: parseProjectEnvBytes(bytes),
      mode,
      regular,
    });
  }

  function statusOf(file: EnvFile, referenced: readonly string[]): SecretsStatusV1 {
    const entries = entriesOf(file.lines);
    const names = entries.map(([name]) => name);
    return Object.freeze({
      revision: 1,
      outcome: "status",
      digest: file.digest,
      names: Object.freeze(names),
      values: Object.freeze(
        entries.flatMap(([name, value]) =>
          isPublicSecretName(name) ? [Object.freeze({ name, value })] : [],
        ),
      ),
      missing: missingEnvironmentNames(referenced, names),
      malformed: Object.freeze(
        file.lines.flatMap((line) =>
          line.kind === "malformed"
            ? [Object.freeze({ line: line.line, reason: line.reason })]
            : [],
        ),
      ),
    });
  }

  /**
   * Replaces the file and answers its entries, in file order, with whether the save changed
   * (added, changed or removed) a name only a restart applies (`projectEnvNameNeedsRestart`).
   */
  async function set(
    basis: string,
    changes: readonly SecretChangeV1[],
  ): Promise<{
    readonly entries: readonly (readonly [string, string])[];
    readonly restartOnlyChange: boolean;
  }> {
    const file = await read();
    if (file.digest !== basis) throw projectEnvChanged(path);
    const malformed = file.lines.find((line) => line.kind === "malformed");
    if (malformed !== undefined)
      throw projectEnvLineMalformed(path, malformed.line, malformed.reason, "save");
    if (!file.regular) throw projectSecretChangeRefused(path, "not-regular-file");
    const text = applyProjectEnvChanges(path, file.lines, changes);
    // The bytes about to be written must read back as the intended entries and nothing else.
    const before = new Map(entriesOf(file.lines));
    const intended = new Map(before);
    for (const change of changes) {
      if ("remove" in change) intended.delete(change.name);
      else intended.set(change.name, change.value);
    }
    const written = parseProjectEnv(text);
    const readBack = entriesOf(written);
    if (
      written.some((line) => line.kind === "malformed") ||
      readBack.length !== intended.size ||
      readBack.some(([name, value]) => intended.get(name) !== value)
    ) {
      throw projectSecretChangeRefused(path, "unrepresentable-value");
    }
    const temporary = join(
      location.temporaryDirectory,
      `${PROJECT_ENV_FILENAME}.${randomToken(8, "hex")}.tmp`,
    );
    const mode = file.mode ?? 0o600;
    await fileSystem.mkdir(location.temporaryDirectory, { recursive: true, mode: 0o700 });
    try {
      await fileSystem.writeFile(temporary, text, { flag: "wx", mode });
      // The umask filters the create mode; the replacement keeps the exact mode.
      if (location.keepsModes) await fileSystem.chmod(temporary, mode);
      await fileSystem.rename(temporary, path);
    } catch (error) {
      // A write can fail after creating the temporary file; only an exclusive-create clash is not ours.
      if (errnoCode(error) !== "EEXIST") await fileSystem.unlink(temporary).catch(() => undefined);
      throw error;
    }
    return {
      entries: readBack,
      restartOnlyChange: changes.some(
        ({ name }) => projectEnvNameNeedsRestart(name) && before.get(name) !== intended.get(name),
      ),
    };
  }

  return Object.freeze({
    async run(command: SecretsCommandV1, referenced: readonly string[]): Promise<SecretsStatusV1> {
      if (command.kind === "status") return statusOf(await read(), referenced);
      const done = writes.then(async () => {
        const { entries, restartOnlyChange } = await set(command.basis, command.changes);
        // `fromEntries` defines own properties, so a `__proto__` name is a name like any other.
        const applied = await input.apply?.(Object.freeze(Object.fromEntries(entries)));
        // With no app server process, a later launch reads the file, but the service read a
        // restart-only name at its own start (auth opens once) and a launch does not read it again.
        return applied?.outcome === "not-running" && restartOnlyChange
          ? Object.freeze({ outcome: "restart-required" } as const)
          : applied;
      });
      writes = done.catch(() => undefined);
      const applied = await done;
      const status = statusOf(await read(), referenced);
      return applied === undefined ? status : Object.freeze({ ...status, applied });
    },
  });
}

/** Sorted `referenced` names absent from `present` (the `.env` names). */
export function missingEnvironmentNames(
  referenced: readonly string[],
  present: Iterable<string>,
): readonly string[] {
  const set = new Set(present);
  return Object.freeze(referenced.filter((name) => !set.has(name)));
}
