/**
 * The agent bash runner: one just-bash script over one source observation (plan
 * `agent-bash-protocol` B02, design `agent-source-shell` §§3.3–3.6). It knows no tool, target
 * or coordinator; the `bash` tool observes, runs this, and submits the write set through the
 * `source-edit` adapter.
 *
 * Mounts (one `MountableFs` per run, discarded after it):
 * - `/project` (cwd): the observed view's files. Writable only when `writable`, and then only for
 *   files `allowsWrite` admits; any other mutation throws `EACCES`. Directories are not source:
 *   `mkdir` and removing an empty directory are allowed when writable. Links refuse `EACCES`.
 *   Writing a file over a directory refuses `EISDIR` on every mount.
 * - `/accepted`: the same observation's accepted files.
 * - `/app/application.json`: the application graph as indented JSON, present only with a graph
 *   provider. Lazy: the provider runs once, on the first read or stat of the file.
 * - `/guidance/<topic>.md` and `/guidance/<topic>/<section>.md`: each advertised topic body and
 *   section, lazy per file (a stat reads the file too).
 * - `/attachments/<id>/<name>`: the text files the user attached to the conversation's messages,
 *   at the paths their `<karst-attachments>` blocks list. Lazy as a whole: the provider runs once,
 *   on the first access of anything under the mount; no provider is an empty mount.
 * - `/tmp`: empty scratch; links refuse `EACCES`, so no write reaches another mount through one.
 * `/accepted`, `/app`, `/guidance` and `/attachments` throw `EROFS` on every mutating method; so does the rest of
 * the root outside `/dev` and the mounts, so a write to a mistaken absolute path fails instead of
 * vanishing. A lazy file that cannot serve fails the read with `<code>: <message>`; it is never an
 * empty file.
 *
 * Guidance names map to file names per `/`-separated segment: a run of characters outside
 * `[A-Za-z0-9._-]` becomes one `-`, leading and trailing `-` are dropped, and an empty, `.` or
 * `..` segment becomes `_` ("Actions & optimistic" -> `Actions-optimistic.md`,
 * "family/dialog" -> `family/dialog.md`). Files are claimed over the whole mount: topics in
 * code-unit order, each topic's body before its sections in code-unit order. A name whose file is
 * taken, is a directory of an earlier file, or lies under an earlier file adds `~2`, `~3`, ...
 * before `.md` (topic `a` section `b/c` takes `a/b/c.md`; topic `a/b` section `c` then takes
 * `a/b/c~2.md`).
 *
 * just-bash facts the runner depends on (3.6.1):
 * - Execution limits do not throw: a fatal limit ends the script with exit 126 and a last stderr
 *   line `bash: <message>` naming what was exceeded, and the time limit with exit 124 and
 *   `exceeded execution deadline`. The runner reads those as KST_BASH_LIMIT_EXCEEDED; `limit` is the message.
 * - Cancellation also returns, with exit 124 and `bash: execution aborted`; the runner reads the
 *   signal, not the text.
 * - A filesystem failure inside a redirection (`echo x > /accepted/a`, `wc -l < /app/application.json`)
 *   or a test builtin (`[ -f /app/application.json ]`, `test -s`, which stat a lazy file) rejects
 *   `exec` instead of failing the command. The runner turns its own refusal or lazy-mount failure
 *   into exit 1 with the message on stderr; the script's earlier output is lost with it.
 * - Some commands print any failed write or read as "No such file or directory" (`sed -i`, `tee`,
 *   `cat`). Every refusal and lazy-mount failure a command did not print is appended to stderr.
 * - `printf '\xff'` and `echo -e` byte escapes are re-encoded as UTF-8 text when written, so
 *   KST_BASH_WROTE_NON_UTF8 is reachable only from commands that write raw bytes (`base64 -d`, `gunzip`, `tar -x`).
 */
// just-bash is loaded by the first run, never at import: the browser runtime's service process evaluates it only when
// a `bash` call runs (plan `agent-bash-protocol` P01).
import type { BashOptions, CommandName, IFileSystem, InMemoryFs, SecureFetch } from "just-bash";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { TargetSourceFileV1 } from "./source-target-contract.js";
import type { SourceEditFileV1 } from "./source-edit-v1.js";

/** The runner's `fetch` for a host that enforces the network itself (the browser runtime's service process). */
import { agentBashPrivateRangesDeniedFetchV1 } from "./agent-bash-fetch.js";
export { agentBashFetchV1, type AgentBashHostFetchV1 } from "./agent-bash-fetch.js";

/**
 * `off`: `curl` exits non-zero naming it. `full`: any URL and method. `allowlist`: GET and HEAD to
 * URLs under a prefix. `denyPrivateRanges`: whatever the mode admits, private and loopback addresses
 * are refused.
 */
export type AgentBashNetworkV1 = (
  | { readonly mode: "off" }
  | { readonly mode: "full" }
  | { readonly mode: "allowlist"; readonly prefixes: readonly string[] }
) & { readonly denyPrivateRanges?: true };
/** A coded reason a lazy mount cannot serve its file. */
export interface AgentBashRefusalV1 {
  readonly code: string;
  readonly message: string;
}
/**
 * The application graph for `/app/application.json`, called at most once per run and only when
 * the file is read. Refuse (rather than read) whenever the graph does not belong to the run's
 * observation: a dirty draft (KST_WORKING_DRAFT_PENDING), or a basis other than the observation's.
 */
export type AgentBashGraphProviderV1 = () => Promise<
  | { readonly kind: "read"; readonly graph: unknown }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly [AgentBashRefusalV1, ...AgentBashRefusalV1[]];
    }
>;
/** Guidance as `GuidanceServing` serves it: the advertised roster, and one body or section per call. */
export interface AgentBashGuidanceV1 {
  readonly topics: readonly { readonly topic: string; readonly sections: readonly string[] }[];
  serve(
    topic: string,
    section?: string,
  ): { readonly text: string } | { readonly diagnostic: AgentBashRefusalV1 };
}
/** One attached text file: `name` is the one path segment its message's block lists. */
export interface AgentBashAttachedFileV1 {
  readonly id: string;
  readonly name: string;
  readonly text: string;
}
/**
 * `/attachments`: the conversation's attached text files, called at most once per run and only
 * when something under the mount is accessed.
 */
export type AgentBashAttachmentsV1 = () => Promise<
  | { readonly kind: "read"; readonly files: readonly AgentBashAttachedFileV1[] }
  | { readonly kind: "refused"; readonly diagnostic: AgentBashRefusalV1 }
>;
export interface AgentBashRunInputV1 {
  readonly script: string;
  /** The observed view's files, at `/project`. */
  readonly files: readonly TargetSourceFileV1[];
  /** The same observation's accepted files, at `/accepted`. */
  readonly acceptedFiles: readonly TargetSourceFileV1[];
  /** The draft view: `/project` files `allowsWrite` admits are writable. Otherwise every `/project` mutation throws `EACCES`. */
  readonly writable: boolean;
  /** Write membership over target paths (`src/app.tsx`, no leading slash). */
  readonly allowsWrite: (path: string) => boolean;
  /** Absent: no `/app` mount. */
  readonly applicationGraph?: AgentBashGraphProviderV1;
  /** Absent: no `/guidance` mount. */
  readonly guidance?: AgentBashGuidanceV1;
  /** Absent: `/attachments` is empty. */
  readonly attachments?: AgentBashAttachmentsV1;
  readonly network: AgentBashNetworkV1;
  /**
   * Replaces just-bash's own network layer under `full` and `allowlist` and must enforce the mode
   * itself (the browser runtime's guest fetch). Never called under `off`.
   */
  readonly fetch?: SecureFetch;
  /** The tool call's cancellation, passed to `exec`. */
  readonly signal?: AbortSignal;
}
/** The script's own result, untruncated. */
export interface AgentBashRunFieldsV1 {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}
/** One `source-edit` request entry; the write set is exactly a `source-edit` request's `files`. */
export type AgentBashWriteV1 = Extract<SourceEditFileV1, { readonly kind: "write" | "delete" }>;
/**
 * - `submit`: exit 0 with changes; `request` is the `source-edit` request to submit once.
 * - `unchanged`: exit 0 with no `/project` change.
 * - `failed`: a non-zero exit, an ordinary result; nothing is submitted.
 * - `refused`: KST_BASH_LIMIT_EXCEEDED (execution limit) or KST_BASH_WROTE_NON_UTF8 (a changed file is not UTF-8); nothing is submitted.
 * - `cancelled`: the signal aborted the run; nothing is submitted. The caller surfaces the tool call's cancellation.
 * `discardedPaths` lists the `/project` paths the script changed, sorted.
 */
export type AgentBashRunResultV1 = AgentBashRunFieldsV1 &
  (
    | {
        readonly outcome: "submit";
        readonly request: { readonly files: readonly [AgentBashWriteV1, ...AgentBashWriteV1[]] };
      }
    | { readonly outcome: "unchanged" }
    | { readonly outcome: "failed"; readonly discardedPaths: readonly string[] }
    | {
        readonly outcome: "refused";
        readonly diagnostic: GateDiagnostic;
        readonly discardedPaths: readonly string[];
      }
    | { readonly outcome: "cancelled"; readonly discardedPaths: readonly string[] }
  );

/** Every built-in except `sqlite3`; `python3`, `python`, `js-exec` and `node` stay unregistered. */
export const AGENT_BASH_COMMANDS_V1 = Object.freeze([
  "alias",
  "awk",
  "base64",
  "basename",
  "bash",
  "cat",
  "chmod",
  "clear",
  "column",
  "comm",
  "cp",
  "cut",
  "date",
  "diff",
  "dirname",
  "du",
  "echo",
  "egrep",
  "env",
  "expand",
  "expr",
  "false",
  "fgrep",
  "file",
  "find",
  "fold",
  "grep",
  "gunzip",
  "gzip",
  "head",
  "help",
  "history",
  "hostname",
  "html-to-markdown",
  "jq",
  "join",
  "ln",
  "ls",
  "md5sum",
  "mkdir",
  "mktemp",
  "mv",
  "nl",
  "od",
  "paste",
  "printenv",
  "printf",
  "pwd",
  "readlink",
  "rev",
  "rg",
  "rm",
  "rmdir",
  "sed",
  "seq",
  "sh",
  "sha1sum",
  "sha256sum",
  "sleep",
  "sort",
  "split",
  "stat",
  "strings",
  "tac",
  "tail",
  "tar",
  "tee",
  "time",
  "timeout",
  "touch",
  "tr",
  "tree",
  "true",
  "unalias",
  "unexpand",
  "uniq",
  "wc",
  "which",
  "whoami",
  "xan",
  "xargs",
  "yes",
  "yq",
  "zcat",
] as const satisfies readonly CommandName[]);

/**
 * just-bash did not load (a chunk the release lacks or could not deliver): KST_INTERNAL_FAULT
 * `bash-interpreter-unavailable`, a system fault, thrown before any script runs. The next run
 * attempts the import again, which fails again where the module loader keeps the failure (an
 * evaluation error always is kept), until the process restarts.
 */
export class AgentBashUnavailableError extends Error {
  readonly code = "KST_INTERNAL_FAULT";
  readonly fault = "system";
  readonly repair = Object.freeze({
    id: "report-system-fault",
    params: Object.freeze({ reason: "bash-interpreter-unavailable" }),
  });
  constructor(cause: unknown) {
    super(
      `The bash interpreter could not be loaded, so the script did not run: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "AgentBashUnavailableError";
  }
}
async function loadJustBash(): Promise<typeof import("just-bash")> {
  try {
    return await import("just-bash");
  } catch (error) {
    throw new AgentBashUnavailableError(error);
  }
}

const UTF8 = new TextEncoder();
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PROJECT = "/project";
const OFF: SecureFetch = async (url) => {
  const { NetworkAccessDeniedError } = await import("just-bash");
  throw new NetworkAccessDeniedError(url, "network access is off for this script");
};
type InMemoryFsClass = typeof InMemoryFs;

/**
 * just-bash network options for a network value. `denyPrivateRanges` is always stated: just-bash
 * would otherwise turn it on whenever `NODE_ENV` is `production`. An injected `fetch` enforces the
 * mode, not the denial, so the denial wraps it.
 */
export function agentBashNetworkOptionsV1(
  network: AgentBashNetworkV1,
  fetch?: SecureFetch,
): Pick<BashOptions, "network" | "fetch"> {
  if (network.mode === "off") return { fetch: OFF };
  const denyPrivateRanges = network.denyPrivateRanges === true;
  if (fetch !== undefined)
    return { fetch: denyPrivateRanges ? agentBashPrivateRangesDeniedFetchV1(fetch) : fetch };
  return network.mode === "full"
    ? { network: { dangerouslyAllowFullInternetAccess: true, denyPrivateRanges } }
    : {
        network: {
          allowedUrlPrefixes: [...network.prefixes],
          allowedMethods: ["GET", "HEAD"],
          denyPrivateRanges,
        },
      };
}

/** A refusal this runner raised inside the filesystem; `exec` may reject with it (a redirection). */
class AgentBashFsError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "AgentBashFsError";
  }
}
type Denial = "EROFS" | "EACCES" | "EISDIR" | undefined;
interface WritePolicy {
  /** Shown before mount-relative paths in messages. */
  readonly mount: string;
  file(path: string): Denial;
  directory(path: string): Denial;
  link(path: string): Denial;
}
const DENIAL_TEXT = {
  EROFS: "read-only file system",
  EACCES: "permission denied",
  EISDIR: "illegal operation on a directory",
} as const;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const shown = (mount: string, path: string) =>
  mount === "" ? path : path === "/" ? mount : `${mount}${path}`;

type Fs = IFileSystem;
/** What `GuardedFs` delegates to: an `InMemoryFs`, or a {@link LazyFs} over one. */
type GuardedInner = Pick<InMemoryFs, keyof IFileSystem | "mkdirSync" | "writeFileSync">;
/** Delegates every method; refuses mutations the policy denies, naming the first denied entry. */
class GuardedFs implements IFileSystem {
  constructor(
    private readonly inner: GuardedInner,
    private readonly policy: WritePolicy,
    private readonly refusals: string[],
  ) {}
  private deny(denial: Denial, operation: string, path: string): void {
    if (denial === undefined) return;
    const message = `${denial}: ${DENIAL_TEXT[denial]}, ${operation} '${shown(this.policy.mount, path)}'`;
    this.refusals.push(message);
    throw new AgentBashFsError(message, denial);
  }
  /** The entry at `path` and, for a directory, every entry beneath it; empty when absent. */
  private async entries(
    path: string,
  ): Promise<readonly { readonly path: string; readonly directory: boolean }[]> {
    if (!(await this.inner.exists(path))) return [];
    if (!(await this.inner.lstat(path)).isDirectory) return [{ path, directory: false }];
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const below = this.inner
      .getAllPaths()
      .filter((entry) => entry.startsWith(prefix) && entry !== prefix)
      .sort(compare);
    return [
      { path, directory: true },
      ...(await Promise.all(
        below.map(async (entry) => ({
          path: entry,
          directory: (await this.inner.lstat(entry)).isDirectory,
        })),
      )),
    ];
  }
  private async check(
    operation: string,
    entries: readonly { readonly path: string; readonly directory: boolean }[],
  ): Promise<void> {
    for (const entry of entries)
      this.deny(
        entry.directory ? this.policy.directory(entry.path) : this.policy.file(entry.path),
        operation,
        entry.path,
      );
  }
  /**
   * A file written over a directory: `InMemoryFs` would replace the directory entry and keep its
   * children in the path map, hidden from listings and from the write set.
   */
  private async file(operation: string, path: string): Promise<void> {
    this.deny(this.policy.file(path), operation, path);
    this.deny(
      (await this.inner.exists(path)) && (await this.inner.lstat(path)).isDirectory
        ? "EISDIR"
        : undefined,
      operation,
      path,
    );
  }
  private async moved(
    operation: string,
    src: string,
    dest: string,
    removes: boolean,
  ): Promise<void> {
    const from = await this.entries(src);
    if (removes) await this.check(operation, from);
    for (const entry of from) {
      const target = `${dest}${entry.path.slice(src.length)}`;
      if (entry.directory) this.deny(this.policy.directory(target), operation, target);
      else await this.file(operation, target);
    }
  }
  readFile: Fs["readFile"] = (path, options) => this.inner.readFile(path, options);
  readFileBytes: NonNullable<Fs["readFileBytes"]> = (path) => this.inner.readFileBytes(path);
  readFileBuffer: Fs["readFileBuffer"] = (path) => this.inner.readFileBuffer(path);
  writeFile: Fs["writeFile"] = async (path, content, options) => {
    await this.file("write", path);
    return this.inner.writeFile(path, content, options);
  };
  appendFile: Fs["appendFile"] = async (path, content, options) => {
    await this.file("append", path);
    return this.inner.appendFile(path, content, options);
  };
  exists: Fs["exists"] = (path) => this.inner.exists(path);
  stat: Fs["stat"] = (path) => this.inner.stat(path);
  lstat: Fs["lstat"] = (path) => this.inner.lstat(path);
  mkdir: Fs["mkdir"] = async (path, options) => {
    this.deny(this.policy.directory(path), "mkdir", path);
    return this.inner.mkdir(path, options);
  };
  createExclusive: NonNullable<Fs["createExclusive"]> = async (path, options) => {
    if (options.directory === true) this.deny(this.policy.directory(path), "create", path);
    else await this.file("create", path);
    return this.inner.createExclusive(path, options);
  };
  /** MountableFs routes the constructor's synchronous layout writes here. */
  mkdirSync(path: string, options?: Parameters<InMemoryFs["mkdirSync"]>[1]): void {
    this.deny(this.policy.directory(path), "mkdir", path);
    this.inner.mkdirSync(path, options);
  }
  writeFileSync(path: string, content: string | Uint8Array): void {
    this.deny(this.policy.file(path), "write", path);
    this.inner.writeFileSync(path, content);
  }
  readdir: Fs["readdir"] = (path) => this.inner.readdir(path);
  readdirWithFileTypes: NonNullable<Fs["readdirWithFileTypes"]> = (path) =>
    this.inner.readdirWithFileTypes(path);
  rm: Fs["rm"] = async (path, options) => {
    await this.check("rm", await this.entries(path));
    return this.inner.rm(path, options);
  };
  cp: Fs["cp"] = async (src, dest, options) => {
    await this.moved("cp", src, dest, false);
    return this.inner.cp(src, dest, options);
  };
  mv: Fs["mv"] = async (src, dest) => {
    await this.moved("mv", src, dest, true);
    return this.inner.mv(src, dest);
  };
  resolvePath: Fs["resolvePath"] = (base, path) => this.inner.resolvePath(base, path);
  getAllPaths: Fs["getAllPaths"] = () => this.inner.getAllPaths();
  chmod: Fs["chmod"] = async (path, mode) => {
    await this.check("chmod", (await this.entries(path)).slice(0, 1));
    return this.inner.chmod(path, mode);
  };
  symlink: Fs["symlink"] = async (target, linkPath) => {
    this.deny(this.policy.link(linkPath), "symlink", linkPath);
    return this.inner.symlink(target, linkPath);
  };
  link: Fs["link"] = async (existing, newPath) => {
    this.deny(this.policy.link(newPath), "link", newPath);
    return this.inner.link(existing, newPath);
  };
  readlink: Fs["readlink"] = (path) => this.inner.readlink(path);
  realpath: Fs["realpath"] = (path) => this.inner.realpath(path);
  utimes: Fs["utimes"] = async (path, atime, mtime) => {
    await this.check("utimes", (await this.entries(path)).slice(0, 1));
    return this.inner.utimes(path, atime, mtime);
  };
}
const readOnly = (mount: string): WritePolicy => ({
  mount,
  file: () => "EROFS",
  directory: () => "EROFS",
  link: () => "EROFS",
});

/** Per segment: runs outside `[A-Za-z0-9._-]` become `-`, edges trimmed, an empty or dot segment `_`. */
function safeSegments(name: string): string {
  return name
    .split("/")
    .map((segment) => {
      const safe = segment.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");
      return safe === "" || safe === "." || safe === ".." ? "_" : safe;
    })
    .join("/");
}
/**
 * Claims mount-relative guidance files: a path taken by an earlier file, used as a directory by
 * one, or under an earlier file takes `~2`, `~3`, ... before `.md`.
 */
function guidanceClaims(): (base: string) => string {
  const files = new Set<string>();
  const directories = new Set<string>();
  const ancestors = (file: string) =>
    file
      .split("/")
      .slice(0, -1)
      .map((_, index, parts) => parts.slice(0, index + 1).join("/"));
  const free = (file: string) =>
    !files.has(file) &&
    !directories.has(file) &&
    !ancestors(file).some((directory) => files.has(directory));
  return (base) => {
    let file = `${base}.md`;
    for (let n = 2; !free(file); n += 1) file = `${base}~${n}.md`;
    files.add(file);
    for (const directory of ancestors(file)) directories.add(directory);
    return file;
  };
}
function lazyFailure(
  path: string,
  refusal: AgentBashRefusalV1,
  failures: string[],
): AgentBashFsError {
  const message = `${refusal.code}: ${refusal.message}, read '${path}'`;
  failures.push(message);
  return new AgentBashFsError(message, refusal.code);
}
function guidanceMount(
  MemoryFs: InMemoryFsClass,
  guidance: AgentBashGuidanceV1,
  failures: string[],
): InMemoryFs {
  const files: Record<string, () => string> = {};
  const served = (path: string, topic: string, section?: string) => () => {
    const result = guidance.serve(topic, section);
    if ("diagnostic" in result) throw lazyFailure(`/guidance/${path}`, result.diagnostic, failures);
    return result.text;
  };
  const claim = guidanceClaims();
  const sorted = (names: readonly string[]) => [...new Set(names)].sort(compare);
  for (const row of [...guidance.topics].sort((a, b) => compare(a.topic, b.topic))) {
    const topicFile = claim(safeSegments(row.topic));
    files[`/${topicFile}`] = served(topicFile, row.topic);
    const directory = topicFile.slice(0, -".md".length);
    for (const section of sorted(row.sections)) {
      const file = claim(`${directory}/${safeSegments(section)}`);
      files[`/${file}`] = served(file, row.topic, section);
    }
  }
  return new MemoryFs(files);
}
/**
 * An `InMemoryFs` built by `load` on the first call of any asynchronous method; every call waits
 * for it, and a failed load fails every call. Before then the synchronous reads answer as an
 * empty file system. Mounted read-only, so the synchronous writes are never reached.
 */
class LazyFs implements GuardedInner {
  private loaded: InMemoryFs | undefined;
  private loading: Promise<InMemoryFs> | undefined;
  constructor(
    private readonly empty: InMemoryFs,
    private readonly load: () => Promise<InMemoryFs>,
  ) {}
  private fs(): Promise<InMemoryFs> {
    return (this.loading ??= this.load().then((fs) => (this.loaded = fs)));
  }
  private get current(): InMemoryFs {
    return this.loaded ?? this.empty;
  }
  readFile: InMemoryFs["readFile"] = async (path, options) =>
    (await this.fs()).readFile(path, options);
  readFileBytes: InMemoryFs["readFileBytes"] = async (path) =>
    (await this.fs()).readFileBytes(path);
  readFileBuffer: InMemoryFs["readFileBuffer"] = async (path) =>
    (await this.fs()).readFileBuffer(path);
  writeFile: InMemoryFs["writeFile"] = async (path, content, options) =>
    (await this.fs()).writeFile(path, content, options);
  appendFile: InMemoryFs["appendFile"] = async (path, content, options) =>
    (await this.fs()).appendFile(path, content, options);
  exists: InMemoryFs["exists"] = async (path) => (await this.fs()).exists(path);
  stat: InMemoryFs["stat"] = async (path) => (await this.fs()).stat(path);
  lstat: InMemoryFs["lstat"] = async (path) => (await this.fs()).lstat(path);
  mkdir: InMemoryFs["mkdir"] = async (path, options) => (await this.fs()).mkdir(path, options);
  createExclusive: InMemoryFs["createExclusive"] = async (path, options) =>
    (await this.fs()).createExclusive(path, options);
  readdir: InMemoryFs["readdir"] = async (path) => (await this.fs()).readdir(path);
  readdirWithFileTypes: InMemoryFs["readdirWithFileTypes"] = async (path) =>
    (await this.fs()).readdirWithFileTypes(path);
  rm: InMemoryFs["rm"] = async (path, options) => (await this.fs()).rm(path, options);
  cp: InMemoryFs["cp"] = async (src, dest, options) => (await this.fs()).cp(src, dest, options);
  mv: InMemoryFs["mv"] = async (src, dest) => (await this.fs()).mv(src, dest);
  resolvePath: InMemoryFs["resolvePath"] = (base, path) => this.current.resolvePath(base, path);
  getAllPaths: InMemoryFs["getAllPaths"] = () => this.current.getAllPaths();
  chmod: InMemoryFs["chmod"] = async (path, mode) => (await this.fs()).chmod(path, mode);
  symlink: InMemoryFs["symlink"] = async (target, linkPath) =>
    (await this.fs()).symlink(target, linkPath);
  link: InMemoryFs["link"] = async (existing, newPath) => (await this.fs()).link(existing, newPath);
  readlink: InMemoryFs["readlink"] = async (path) => (await this.fs()).readlink(path);
  realpath: InMemoryFs["realpath"] = async (path) => (await this.fs()).realpath(path);
  utimes: InMemoryFs["utimes"] = async (path, atime, mtime) =>
    (await this.fs()).utimes(path, atime, mtime);
  mkdirSync: InMemoryFs["mkdirSync"] = (path, options) => this.current.mkdirSync(path, options);
  writeFileSync: InMemoryFs["writeFileSync"] = (path, content) =>
    this.current.writeFileSync(path, content);
}
/** A file as `/attachments` holds it: an id as minted and a name that is one path segment. */
const ATTACHED_ID = /^[0-9a-f]{12}$/u;
const attachedName = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !/[/\\\0]/u.test(name);
function attachmentsMount(
  MemoryFs: InMemoryFsClass,
  provider: AgentBashAttachmentsV1 | undefined,
  failures: string[],
): LazyFs {
  return new LazyFs(new MemoryFs(), async () => {
    if (provider === undefined) return new MemoryFs();
    const result = await provider();
    if (result.kind === "refused") throw lazyFailure("/attachments", result.diagnostic, failures);
    return new MemoryFs(
      Object.fromEntries(
        result.files
          .filter((file) => ATTACHED_ID.test(file.id) && attachedName(file.name))
          .map((file) => [`/${file.id}/${file.name}`, file.text]),
      ),
    );
  });
}
function graphMount(
  MemoryFs: InMemoryFsClass,
  provider: AgentBashGraphProviderV1,
  failures: string[],
): InMemoryFs {
  let read: ReturnType<AgentBashGraphProviderV1> | undefined;
  return new MemoryFs({
    "/application.json": async () => {
      const result = await (read ??= provider());
      if (result.kind === "refused")
        throw lazyFailure("/app/application.json", result.diagnostics[0], failures);
      return `${JSON.stringify(result.graph, null, 2)}\n`;
    },
  });
}

/** The fatal limit message of a finished run, or undefined. */
function executionLimit(stderr: string, exitCode: number): string | undefined {
  if (exitCode !== 126 && exitCode !== 124) return undefined;
  const message = /^bash: (.+)$/u.exec(stderr.trimEnd().split("\n").at(-1) ?? "")?.[1];
  if (message === undefined) return undefined;
  return (exitCode === 126 ? /exceeded|too many/u : /exceeded (?:its )?execution deadline/u).test(
    message,
  )
    ? message
    : undefined;
}
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);

/**
 * Runs one script; see the module comment for mounts, refusals and the landing rule. Rejects with
 * {@link AgentBashUnavailableError} when just-bash does not load.
 */
export async function runAgentBashV1(input: AgentBashRunInputV1): Promise<AgentBashRunResultV1> {
  const { Bash, InMemoryFs, MountableFs } = await loadJustBash();
  const refusals: string[] = [];
  const original = new Map(input.files.map((file) => [file.path, UTF8.encode(file.source)]));
  const project = new InMemoryFs(
    Object.fromEntries(input.files.map((file) => [`/${file.path}`, file.source])),
  );
  const denied: Denial = input.writable ? undefined : "EACCES";
  // The constructor writes the root's default layout; after it, the root outside /dev refuses.
  let sealed = false;
  const fs = new MountableFs({
    base: new GuardedFs(
      new InMemoryFs(),
      {
        mount: "",
        file: (path) => (sealed && !/^\/dev(?:\/|$)/u.test(path) ? "EROFS" : undefined),
        directory: (path) => (sealed && !/^\/dev(?:\/|$)/u.test(path) ? "EROFS" : undefined),
        link: () => (sealed ? "EROFS" : undefined),
      },
      refusals,
    ),
  });
  fs.mount(
    PROJECT,
    new GuardedFs(
      project,
      {
        mount: PROJECT,
        file: (path) => denied ?? (input.allowsWrite(path.slice(1)) ? undefined : "EACCES"),
        directory: () => denied,
        link: () => "EACCES",
      },
      refusals,
    ),
  );
  fs.mount(
    "/accepted",
    new GuardedFs(
      new InMemoryFs(
        Object.fromEntries(input.acceptedFiles.map((file) => [`/${file.path}`, file.source])),
      ),
      readOnly("/accepted"),
      refusals,
    ),
  );
  if (input.applicationGraph !== undefined)
    fs.mount(
      "/app",
      new GuardedFs(
        graphMount(InMemoryFs, input.applicationGraph, refusals),
        readOnly("/app"),
        refusals,
      ),
    );
  if (input.guidance !== undefined)
    fs.mount(
      "/guidance",
      new GuardedFs(
        guidanceMount(InMemoryFs, input.guidance, refusals),
        readOnly("/guidance"),
        refusals,
      ),
    );
  fs.mount(
    "/attachments",
    new GuardedFs(
      attachmentsMount(InMemoryFs, input.attachments, refusals),
      readOnly("/attachments"),
      refusals,
    ),
  );
  fs.mount(
    "/tmp",
    new GuardedFs(
      new InMemoryFs(),
      { mount: "/tmp", file: () => undefined, directory: () => undefined, link: () => "EACCES" },
      refusals,
    ),
  );
  const bash = new Bash({
    fs,
    cwd: PROJECT,
    env: { HOME: PROJECT, PWD: PROJECT },
    executionLimitProfile: "hardened",
    commands: [...AGENT_BASH_COMMANDS_V1],
    python: false,
    javascript: false,
    defenseInDepth: false,
    ...agentBashNetworkOptionsV1(input.network, input.fetch),
  });
  // The constructor's layout writes may touch a refusing mount (the cwd of a read-only /project); the script made none of them.
  sealed = true;
  refusals.length = 0;

  let run: AgentBashRunFieldsV1;
  if (input.signal?.aborted === true) run = { stdout: "", stderr: "", exitCode: 124 };
  else {
    try {
      const result = await bash.exec(input.script, {
        rawScript: true,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      run = { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    } catch (error) {
      if (!(error instanceof AgentBashFsError)) throw error;
      run = { stdout: "", stderr: `bash: ${error.message}\n`, exitCode: 1 };
    }
  }
  const limit = executionLimit(run.stderr, run.exitCode);
  const unprinted = [...new Set(refusals)].filter((message) => !run.stderr.includes(message));
  if (unprinted.length > 0)
    run = { ...run, stderr: `${run.stderr}${unprinted.map((message) => `${message}\n`).join("")}` };

  const current = new Map<string, Uint8Array>();
  for (const path of project.getAllPaths()) {
    if (path !== "/" && (await project.lstat(path)).isFile)
      current.set(path.slice(1), await project.readFileBuffer(path));
  }
  const changed = [...new Set([...original.keys(), ...current.keys()])]
    .filter((path) => {
      const before = original.get(path);
      const after = current.get(path);
      return before === undefined || after === undefined || !sameBytes(before, after);
    })
    .sort(compare);
  const discardedPaths = Object.freeze(changed);
  if (input.signal?.aborted === true)
    return Object.freeze({ ...run, outcome: "cancelled", discardedPaths });
  if (limit !== undefined) {
    return Object.freeze({
      ...run,
      outcome: "refused",
      discardedPaths,
      diagnostic: Object.freeze({
        code: "KST_BASH_LIMIT_EXCEEDED",
        fault: "user",
        message: `The bash script hit an execution limit (${limit}); nothing was submitted`,
        repair: Object.freeze({
          id: "narrow-bash-script",
          params: Object.freeze({ limit, discardedPaths }),
        }),
      }),
    });
  }
  if (run.exitCode !== 0) return Object.freeze({ ...run, outcome: "failed", discardedPaths });
  if (changed.length === 0) return Object.freeze({ ...run, outcome: "unchanged" });
  const files: AgentBashWriteV1[] = [];
  for (const path of changed) {
    const bytes = current.get(path);
    if (bytes === undefined) {
      files.push(Object.freeze({ kind: "delete", path }));
      continue;
    }
    let source: string;
    try {
      source = STRICT_UTF8.decode(bytes);
    } catch {
      return Object.freeze({
        ...run,
        outcome: "refused",
        discardedPaths,
        diagnostic: Object.freeze({
          code: "KST_BASH_WROTE_NON_UTF8",
          fault: "user",
          message: `${PROJECT}/${path} is not valid UTF-8 text; source is text, so nothing was submitted`,
          repair: Object.freeze({
            id: "write-utf8-source",
            params: Object.freeze({ path, discardedPaths }),
          }),
        }),
      });
    }
    files.push(Object.freeze({ kind: "write", path, source }));
  }
  return Object.freeze({
    ...run,
    outcome: "submit",
    request: Object.freeze({
      files: Object.freeze(files) as unknown as readonly [AgentBashWriteV1, ...AgentBashWriteV1[]],
    }),
  });
}
