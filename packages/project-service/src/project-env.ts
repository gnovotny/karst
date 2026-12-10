// The project `.env`: names and values the app
// server process gets on top of the environment it inherits. Values never leave this module in a
// message: a diagnostic names the file, the line number and a closed reason only.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES } from "@karst/app-host/project-service-child-channels";
import { KARSTBOX_SECRETS_FOLDER } from "@karst/os/browser-storage";
import { projectEnvLineMalformed, type ProjectEnvLineFault } from "./diagnostics.js";

export type { ProjectEnvLineFault } from "./diagnostics.js";

/** The name of the project's environment file. */
export const PROJECT_ENV_FILENAME = ".env";

/** Where a profile keeps the project's environment file, and how Helm Secrets replaces it. */
export interface ProjectEnvironmentFileV1 {
  /** The file the launch reads and Helm Secrets edits. */
  readonly path: string;
  /** Where a save writes its temporary file before renaming it over `path`: the same mount as `path`. */
  readonly temporaryDirectory: string;
  /** Whether the file system keeps file modes; a browser runtime storage-backed folder keeps none (chmod is ENOTSUP). */
  readonly keepsModes: boolean;
}

/**
 * The environment file of `project` under `profile`, the one decision of its location. Native:
 * `<root>/.env`, with the save's temporary file in the gitignored `.karst/` directory (a crash
 * mid-save leaves values only in an ignored file). The browser runtime: the storage-backed folder
 * `KARSTBOX_SECRETS_FOLDER`, since `/workspace` is rebuilt in memory at
 * every start; the temporary file lives in the folder itself, so the rename stays inside one mount.
 */
export function projectEnvironmentFile(
  project: { readonly root: string; readonly karstDirectory: string },
  profile: "native" | "browser-runtime",
): ProjectEnvironmentFileV1 {
  if (profile === "native") {
    return Object.freeze({
      path: join(project.root, PROJECT_ENV_FILENAME),
      temporaryDirectory: project.karstDirectory,
      keepsModes: true,
    });
  }
  const folder = join(project.root, KARSTBOX_SECRETS_FOLDER);
  return Object.freeze({
    path: join(folder, PROJECT_ENV_FILENAME),
    temporaryDirectory: folder,
    keepsModes: false,
  });
}

/**
 * One line of a `.env` file. `line` counts from 1; `text` is the line exactly as it stands
 * between `\n` separators (a CRLF file keeps its `\r`), so joining every `text` with `\n`
 * reproduces the file byte for byte (except an `invalid-utf8` line, whose bytes no text holds). A
 * file that ends in `\n` has a final empty `blank` line.
 */
export type ProjectEnvLineV1 =
  | {
      readonly kind: "entry";
      readonly line: number;
      readonly text: string;
      readonly name: string;
      readonly value: string;
    }
  | { readonly kind: "blank" | "comment"; readonly line: number; readonly text: string }
  | {
      readonly kind: "malformed";
      readonly line: number;
      readonly text: string;
      readonly reason: ProjectEnvLineFault;
    };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
/** The longest `.env` name; the Helm Secrets protocol (`@karst/helm/secrets-protocol`) bounds names alike. */
const PROJECT_ENV_NAME_MAX_LENGTH = 256;

/**
 * Why `name` cannot be a `.env` entry: `invalid-name` when it breaks `[A-Za-z_][A-Za-z0-9_]*` or is
 * longer than {@link PROJECT_ENV_NAME_MAX_LENGTH}; `reserved-name` for `DATABASE_URL` and the `PG*`
 * names, which the app server process takes from its database connection, not `.env` (a managed
 * database removes them from the environment it inherits).
 */
export function projectEnvNameFault(name: string): "invalid-name" | "reserved-name" | undefined {
  if (name.length > PROJECT_ENV_NAME_MAX_LENGTH || !NAME.test(name)) return "invalid-name";
  if (name === "DATABASE_URL" || name.startsWith("PG")) return "reserved-name";
  return undefined;
}

const RESTART_PREFIXES = Object.freeze(["KARST_", "NODE_", "LC_", "ESBUILD_"]);
const RESTART_NAMES: ReadonlySet<string> = new Set([
  "TZ",
  "LANG",
  "UV_THREADPOOL_SIZE",
  "OPENSSL_CONF",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "STORAGE_SWEEP_INTERVAL_MS",
]);

/**
 * Whether a change of `name` reaches the app only through a restart, so a Secrets save that
 * changes it applies nothing to the running app and answers `restart-required`. Every other name
 * is applied to the live app server process. The names:
 *
 * - `KARST_*`: Karst's own names. The service reads the auth credentials when it opens auth, and
 *   the app server process reads its runtime profile once when it starts.
 * - `NODE_*` except `NODE_ENV`, `TZ`, `LANG`, `LC_*`, `UV_THREADPOOL_SIZE`, `OPENSSL_CONF`,
 *   `SSL_CERT_FILE`, `SSL_CERT_DIR` and the proxy names in either case: Node reads them when the
 *   process starts, and a running process, a running Worker thread and a Worker thread started
 *   later keep the first value (`TZ` stays stale in a running Worker). Node never reads
 *   `NODE_ENV`; code that reads it gets the applied value.
 * - `ESBUILD_*` and `NODE_PG_FORCE_NATIVE`: packages of the app server process read them once
 *   when they load.
 * - `STORAGE_SWEEP_INTERVAL_MS`: the app server process reads it once when it starts.
 */
export function projectEnvNameNeedsRestart(name: string): boolean {
  if (name === "NODE_ENV") return false;
  return (
    RESTART_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    RESTART_NAMES.has(name.toUpperCase())
  );
}

/** Whether two environments hold the same names with the same values, in any order. */
export function sameEnvironmentValues(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const names = Object.keys(a);
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => Object.hasOwn(b, name) && a[name] === b[name])
  );
}

/**
 * The project environment of an app server process: the effective value of every name, and the
 * `.env` entry names in file order (the list its interpreted `process.env` is narrowed to).
 */
export interface HostChildEnvironmentV1 {
  readonly effective: Readonly<Record<string, string>>;
  readonly names: readonly string[];
}

/**
 * The environment an app server process gets from `inherited` (this process's, as
 * `launchEnvironmentsOf` filters it) and the project `.env`: `.env` on top (its name wins), without
 * `PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES`, and with a managed database without `DATABASE_URL` and the `PG*`
 * names from either source. The one rule a fresh launch and an apply to a live process share.
 */
export function hostChildEnvironment(input: {
  readonly inherited: Readonly<Record<string, string | undefined>>;
  readonly projectEnvironment: Readonly<Record<string, string>>;
  readonly managedDatabase: boolean;
}): HostChildEnvironmentV1 {
  const launchNames: readonly string[] = PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES;
  const entries = new Map<string, string>();
  for (const source of [input.inherited, input.projectEnvironment]) {
    for (const [name, value] of Object.entries(source)) {
      if (
        value === undefined ||
        launchNames.includes(name) ||
        (input.managedDatabase && (name === "DATABASE_URL" || name.startsWith("PG")))
      )
        continue;
      entries.set(name, value);
    }
  }
  // `fromEntries` defines own properties, so a `__proto__` name is a name like any other.
  return Object.freeze({
    effective: Object.freeze(Object.fromEntries(entries)),
    names: Object.freeze(Object.keys(input.projectEnvironment)),
  });
}

/**
 * What a live app server process holds: the environment it last applied in full (its launch's,
 * then each successful apply's). `unsettled` is present after a failed apply: the names that apply
 * sent, each of which the process may hold at the old or the sent value, while its server code may
 * still run on older values. The next apply sends them again and is sent even when nothing else
 * changed.
 */
export interface AppliedHostEnvironmentV1 extends HostChildEnvironmentV1 {
  readonly unsettled?: readonly string[];
}

/** What an apply of a target environment to a live app server process does. */
export type EnvironmentApplyPlanV1 =
  /** The process holds the target and is settled: nothing is sent. */
  | { readonly kind: "unchanged" }
  /** A changed name reaches the process only through a restart: nothing is sent. */
  | { readonly kind: "restart-required" }
  | {
      readonly kind: "apply";
      /** Each changed or unsettled name with its target value, or null where the target lacks it. */
      readonly changes: readonly (readonly [name: string, value: string | null])[];
      readonly names: readonly string[];
    };

/**
 * The apply that takes a process holding `held` to `target`. A name is changed when its effective
 * value differs; a different `.env` name list alone is an apply with no changed name. The diff is
 * against what the process last applied, never against a previous file.
 */
export function planEnvironmentApply(
  held: AppliedHostEnvironmentV1,
  target: HostChildEnvironmentV1,
): EnvironmentApplyPlanV1 {
  const valueOf = (environment: Readonly<Record<string, string>>, name: string) =>
    Object.hasOwn(environment, name) ? environment[name] : undefined;
  const changed = [
    ...new Set([...Object.keys(held.effective), ...Object.keys(target.effective)]),
  ].filter((name) => valueOf(held.effective, name) !== valueOf(target.effective, name));
  if (changed.some(projectEnvNameNeedsRestart)) return Object.freeze({ kind: "restart-required" });
  const sent = [...new Set([...changed, ...(held.unsettled ?? [])])];
  if (
    sent.length === 0 &&
    held.unsettled === undefined &&
    held.names.length === target.names.length &&
    held.names.every((name, index) => name === target.names[index])
  )
    return Object.freeze({ kind: "unchanged" });
  return Object.freeze({
    kind: "apply",
    changes: Object.freeze(
      sent.map((name) => Object.freeze([name, valueOf(target.effective, name) ?? null] as const)),
    ),
    names: target.names,
  });
}

/**
 * What the process holds after the apply `plan` of `target` answered: `target` when it applied;
 * otherwise `held` with the sent names unsettled.
 */
export function appliedHostEnvironment(
  held: AppliedHostEnvironmentV1,
  target: HostChildEnvironmentV1,
  plan: Extract<EnvironmentApplyPlanV1, { readonly kind: "apply" }>,
  applied: boolean,
): AppliedHostEnvironmentV1 {
  if (applied) return Object.freeze({ effective: target.effective, names: target.names });
  return Object.freeze({
    effective: held.effective,
    names: held.names,
    unsettled: Object.freeze([
      ...new Set([...(held.unsettled ?? []), ...plan.changes.map(([name]) => name)]),
    ]),
  });
}

/** Whether `name` is a name `.env` can set: the one rule the parser, Secrets saves and the referenced-name scan share. */
export function isProjectEnvName(name: string): boolean {
  return projectEnvNameFault(name) === undefined;
}

/**
 * Parses `.env` text into its lines. The grammar:
 *
 * - A line that is empty or whitespace is `blank`; one whose first non-whitespace character is
 *   `#` is a `comment`. There are no trailing comments: `#` inside a value is part of it.
 * - Every other line is `NAME=value`, split at the first `=`. `NAME` (whitespace around it
 *   ignored) passes {@link isProjectEnvName}. The value is the rest of the line with surrounding
 *   whitespace removed; when it starts with `"` or `'`, it must end with the same quote, and the
 *   two quotes are removed. Nothing inside is escaped or expanded, and a value is one line.
 *
 * A line that breaks the grammar is `malformed` with its reason: `no-equals`, `invalid-name`
 * (including an `export ` prefix), `reserved-name`, `unterminated-quote`, `nul-character` (a
 * process environment cannot hold NUL), or `duplicate-name` for a later line that repeats an
 * earlier entry's name.
 */
export function parseProjectEnv(text: string): readonly ProjectEnvLineV1[] {
  return parseLines(text.split("\n"));
}

const strictDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const lossyDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Parses `.env` bytes. Each `\n`-separated line is decoded as UTF-8 on its own (a `\n` byte is never
 * inside a multi-byte sequence, so a valid file decodes as a whole would); a line that does not
 * decode is `malformed` with reason `invalid-utf8`, and its `text` is a lossy decoding that is
 * never written back. A byte order mark stays in the first line's text.
 */
export function parseProjectEnvBytes(bytes: Uint8Array): readonly ProjectEnvLineV1[] {
  const raws: (string | { readonly invalid: string })[] = [];
  for (let start = 0; ;) {
    const end = bytes.indexOf(0x0a, start);
    const line = bytes.subarray(start, end < 0 ? bytes.length : end);
    try {
      raws.push(strictDecoder.decode(line));
    } catch {
      raws.push({ invalid: lossyDecoder.decode(line) });
    }
    if (end < 0) break;
    start = end + 1;
  }
  return parseLines(raws);
}

function parseLines(
  raws: readonly (string | { readonly invalid: string })[],
): readonly ProjectEnvLineV1[] {
  const seen = new Set<string>();
  return Object.freeze(
    raws.map((raw, index): ProjectEnvLineV1 => {
      const line = index + 1;
      if (typeof raw !== "string")
        return Object.freeze({
          kind: "malformed",
          line,
          text: raw.invalid,
          reason: "invalid-utf8",
        });
      const malformed = (reason: ProjectEnvLineFault): ProjectEnvLineV1 =>
        Object.freeze({ kind: "malformed", line, text: raw, reason });
      const trimmed = raw.trim();
      if (trimmed === "") return Object.freeze({ kind: "blank", line, text: raw });
      if (trimmed.startsWith("#")) return Object.freeze({ kind: "comment", line, text: raw });
      if (raw.includes("\0")) return malformed("nul-character");
      const equals = raw.indexOf("=");
      if (equals < 0) return malformed("no-equals");
      const name = raw.slice(0, equals).trim();
      const fault = projectEnvNameFault(name);
      if (fault !== undefined) return malformed(fault);
      let value = raw.slice(equals + 1).trim();
      const quote = value[0];
      if (quote === '"' || quote === "'") {
        if (value.length < 2 || !value.endsWith(quote)) return malformed("unterminated-quote");
        value = value.slice(1, -1);
      }
      if (seen.has(name)) return malformed("duplicate-name");
      seen.add(name);
      return Object.freeze({ kind: "entry", line, text: raw, name, value });
    }),
  );
}

/**
 * The names and values of the environment file at `path` ({@link projectEnvironmentFile}), read
 * now; none when the file is absent. The first malformed line refuses with KST_ENV_FILE_LINE_INVALID naming the file
 * and line number, never the line's text.
 */
export async function readProjectEnvironment(
  path: string,
): Promise<Readonly<Record<string, string>>> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return Object.freeze({});
    }
    throw error;
  }
  const entries: [string, string][] = [];
  for (const line of parseProjectEnvBytes(bytes)) {
    if (line.kind === "malformed") throw projectEnvLineMalformed(path, line.line, line.reason);
    if (line.kind === "entry") entries.push([line.name, line.value]);
  }
  // `fromEntries` defines own properties, so a `__proto__` name is a name like any other.
  return Object.freeze(Object.fromEntries(entries));
}
