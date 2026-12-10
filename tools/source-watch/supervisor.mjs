/**
 * `karst-source start --watch`: watch the checkout, run `start` as a child with an IPC channel (`child.mjs` is its side), and
 * sort each change into a swap, a restart or nothing (`classify.mjs`).
 *
 * A swap: run the generators the change needs in the generator worker (`generator-worker.mjs`)
 * and sort the generated files that changed; build the Helm and catalog exports into an
 * overlay (`swap-build.mjs`), with the catalog declaration check and the per-session style values; the
 * UI stylesheet generator runs beside that build. An input that changed during the build
 * discards it and builds again. Then the child adopts the overlay (`swapInstalledLibraries`).
 *
 * A restart: wait until no delivery is in flight and no browser Pi turn runs (up to 30 s), run the
 * generators the change needs, stop the child, and start it again; the new child prepares the
 * runtime from the checkout. Changes that arrive before the child is started join the restart;
 * later ones are sorted once the new child is ready.
 *
 * A prompt edit: a changed `packages/authoring-surface/prompts/*.md` regenerates
 * `prompt-fragments.gen.ts` before the changes are sorted. The service loads that module, so a
 * changed output restarts once, and an edit that leaves it unchanged (a comment) restarts nothing.
 */
import { execFile, execFileSync, fork, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  watch as watchFiles,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CONSUMER_LABELS,
  GENERATED_FILES,
  GENERATED_TREES,
  UI_STYLESHEET,
  SESSION_VALUE_FILES,
  SUPERVISOR_MODULES,
  classifyChange,
  emptyInputSets,
  generatedOutput,
  generatorsFor,
  ignoredPath,
  promptSourcePath,
  workspacePath,
} from "./classify.mjs";
import { WATCH_CHILD_ENV } from "./child.mjs";
import { readUnitInputs } from "./units.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEBOUNCE_MS = 150;
const IDLE_WAIT_MS = 30_000;
const IDLE_POLL_MS = 250;
const BUSY_REPLY_MS = 2_000;
const STOP_GRACE_MS = 60_000;
/** Watch events still arriving after a generator exits are its own writes too. */
const GENERATOR_SETTLE_MS = 300;
/** A swap whose inputs keep changing under its build stops rebuilding after this many tries. */
const SWAP_BUILD_ATTEMPTS = 5;
/** Generator runs in one cycle before a generator that keeps changing its own inputs is refused. */
const GENERATOR_RUNS = 5;
/** A request the worker answers `stale` is resent to a fresh worker at most this often. */
const STALE_WORKER_RETRIES = 3;
/** Units whose inputs a swap build reads; the declaration unit only for a catalog change. */
const SWAP_SNAPSHOT_UNITS = [
  "export-karst-helm",
  "export-karst-helm-panel",
  "export-karst-catalog",
  "export-karst-catalog-graph",
];
/** Directories whose changes are never sorted, at any depth; every other directory is watched. */
const UNWATCHED = new Set(["node_modules", ".git", ".karst", ".vitest-reports", "dist"]);
const GENERATOR_LABELS = Object.freeze({
  catalog: "the catalog generators",
  ui: "the UI stylesheet generator",
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/**
 * A process's identity: its pid with its start time and command line, as Linux's `/proc` gives them
 * (null where unreadable). A pid reused by another process has another start time.
 */
export function processIdentity(pid) {
  const read = (name) => {
    try {
      return readFileSync(`/proc/${String(pid)}/${name}`, "utf8");
    } catch {
      return null;
    }
  };
  const stat = read("stat");
  // Fields after the parenthesized command name; the start time is field 22.
  const start =
    stat === null ? null : (stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null);
  return { pid, start, cmdline: read("cmdline") };
}

/** The live process a lock's contents name, or undefined when there is none (no lock, or a stale one). */
export function lockHolder(text) {
  let recorded;
  try {
    recorded = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Number.isInteger(recorded?.pid) || recorded.pid <= 1 || !alive(recorded.pid))
    return undefined;
  const current = processIdentity(recorded.pid);
  if (current.start !== null && current.start !== recorded.start) return undefined;
  if (current.cmdline !== null && current.cmdline !== recorded.cmdline) return undefined;
  return recorded;
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Take the lock at `path` for this process, or throw naming its live holder. The lock is created
 * whole: this process's identity is written to a temporary file, which is hard-linked to `path`
 * (the link fails if the lock exists), so no one reads a lock half written. A stale lock is moved
 * aside by a rename and removed only if what was moved is what was judged stale; a lock taken
 * between the judgment and the rename is put back. Returns the release, which removes the lock
 * only while it is still this one.
 */
export function acquireLock(path, identity = processIdentity(process.pid)) {
  mkdirSync(dirname(path), { recursive: true });
  const text = JSON.stringify(identity);
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text, { flag: "wx" });
  const held = (holder) =>
    new Error(
      `another \`karst-source start --watch\` (pid ${String(holder.pid)}) watches this checkout; its lock is ${path}`,
    );
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        linkSync(temporary, path);
        return () => {
          if (readText(path) === text) rmSync(path, { force: true });
        };
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      const judged = readText(path);
      if (judged === undefined) continue;
      const holder = lockHolder(judged);
      if (holder !== undefined) throw held(holder);
      const aside = `${temporary}.stale`;
      try {
        renameSync(path, aside);
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }
      const moved = readText(aside);
      if (moved !== judged) {
        // A live lock taken meanwhile: put it back unless yet another one exists.
        try {
          linkSync(aside, path);
        } catch {
          // Another lock is in place; it decides.
        }
        rmSync(aside, { force: true });
        const current = lockHolder(readText(path) ?? "");
        throw held(current ?? JSON.parse(moved ?? "{}"));
      }
      rmSync(aside, { force: true });
    }
    throw new Error(
      `the lock ${path} keeps changing; another \`karst-source start --watch\` is starting`,
    );
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Signal a detached process's whole group; a group that is gone is no error. */
function killGroup(pid, signal) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The group has no process left.
  }
}

/** Run one helper process and resolve with the JSON on its last stdout line. */
function jsonProcess(command, args, { cwd, input, track }) {
  return new Promise((resolve, reject) => {
    const helper = spawn(command, args, {
      cwd,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
      detached: true,
    });
    track?.add(helper);
    const chunks = [];
    helper.stdout.on("data", (chunk) => chunks.push(chunk));
    helper.once("error", reject);
    helper.once("close", (code) => {
      track?.delete(helper);
      const last = Buffer.concat(chunks).toString("utf8").trimEnd().split("\n").at(-1) ?? "";
      try {
        resolve(JSON.parse(last));
      } catch {
        reject(new Error(`${args[0]} exited with code ${String(code)} and no result`));
      }
    });
    if (input !== undefined) {
      // A helper that exits before reading its input is reported by its exit, not by EPIPE.
      helper.stdin.on("error", () => {});
      helper.stdin.end(input);
    }
  });
}

/**
 * The generator worker: started on first use, kept between requests, and replaced when a module it
 * loaded or the workspace configuration changes, or when it answers `stale` or `retire`. Each
 * worker settles only its own requests: a request it exits without answering failed.
 * `script` and `execArgv` choose the worker process (the test runs a fake one).
 */
export function generatorWorker(
  checkout,
  out,
  { script = join(HERE, "generator-worker.mjs"), execArgv = ["--import", "tsx"] } = {},
) {
  let worker;
  let busy = false;
  /** Shut down: no worker starts again. */
  let closed = false;
  /** A change while a request ran made the worker stale: replace it once the request ends. */
  let replace = false;
  let nextId = 0;
  /** Workers started so far. */
  let starts = 0;
  const start = () => {
    starts += 1;
    const process_ = fork(script, [checkout], {
      cwd: checkout,
      execArgv,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      detached: true,
    });
    const started = { process: process_, modules: new Set(), replies: new Map() };
    worker = started;
    process_.on("message", (message) => {
      if (message?.type === "loaded") for (const path of message.files) started.modules.add(path);
      else if (message?.type === "done") started.replies.get(message.id)?.(message);
    });
    process_.on("error", (error) => out(`generator worker: ${error.message}`));
    // `close` follows the last message on the channel: a reply sent before the exit is read first.
    process_.once("close", () => {
      if (worker === started) worker = undefined;
      killGroup(process_.pid, "SIGKILL");
      for (const reply of [...started.replies.values()]) reply({ code: 1, lost: true });
    });
    return started;
  };
  const stop = () => {
    const stopped = worker;
    worker = undefined;
    if (stopped !== undefined) killGroup(stopped.process.pid, "SIGTERM");
  };
  const request = (kind, dirty) =>
    new Promise((resolve) => {
      if (closed) return resolve({ code: 1, lost: true });
      const target = worker ?? start();
      const id = ++nextId;
      target.replies.set(id, (reply) => {
        target.replies.delete(id);
        resolve(reply);
      });
      try {
        target.process.send({ type: "run", id, kind, dirty }, (error) => {
          if (error !== null && error !== undefined)
            target.replies.get(id)?.({ code: 1, lost: true });
        });
      } catch {
        target.replies.get(id)?.({ code: 1, lost: true });
      }
    });
  return {
    start() {
      if (worker === undefined && !closed) start();
    },
    async run(kind, dirty) {
      busy = true;
      try {
        for (let attempt = 0; ; attempt += 1) {
          const reply = await request(kind, attempt === 0 ? dirty : []);
          if (reply.lost) {
            if (!closed) out("the generator worker exited without an answer");
            stop();
            return { code: 1, skipped: false };
          }
          if (reply.retire) stop();
          // `unchanged`: the catalog steps the worker skipped as unchanged.
          if (!reply.stale) {
            return {
              code: reply.code,
              skipped: reply.skipped === true,
              ...(reply.unchanged === undefined ? {} : { unchanged: reply.unchanged }),
            };
          }
          if (attempt === STALE_WORKER_RETRIES) return { code: 1, skipped: false };
          out("the generator worker's modules changed; running the request in a fresh worker");
          stop();
        }
      } finally {
        busy = false;
        if (replace) {
          replace = false;
          stop();
        }
        // Warm again for the next request.
        if (worker === undefined && !closed) start();
      }
    },
    /**
     * Changes to a module the worker loaded, or to the workspace configuration (its installed
     * modules and compiler options): an idle worker is replaced now, a busy one once its request ends.
     * Ignored paths are neither: the catalog typecheck step rewrites `tsconfig*.tsbuildinfo` each run.
     */
    noteChanges(paths) {
      if (worker === undefined || closed) return;
      if (
        !paths.some(
          (path) => !ignoredPath(path) && (worker.modules.has(path) || workspacePath(path)),
        )
      )
        return;
      if (busy) {
        replace = true;
        return;
      }
      stop();
      start();
    },
    /** How many workers this client started. */
    starts: () => starts,
    /** Shut the worker down for good. */
    stop() {
      closed = true;
      stop();
    },
  };
}

/** Run one generator chain in fresh processes, as `scripts/catalog.mjs` does (restarts). */
function freshGenerator(checkout, kind, track) {
  const [command, args] =
    kind === "catalog"
      ? [process.execPath, ["scripts/catalog.mjs"]]
      : [join(checkout, "node_modules/.bin/tsx"), ["scripts/gen-ui-style.mts"]];
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: checkout,
      stdio: ["ignore", "inherit", "inherit"],
      detached: true,
    });
    track.add(child);
    child.once("error", () => {});
    child.once("close", (code) => {
      track.delete(child);
      killGroup(child.pid, "SIGKILL");
      resolve({ code: code ?? 1, skipped: false });
    });
  });
}

/** Production processes, files and clock; the test replaces them. */
function nodeSupervisorDependencies(checkout) {
  const out = (line) => process.stderr.write(`source: ${line}\n`);
  const helpers = new Set();
  const generators = generatorWorker(checkout, out);
  return {
    lock: () => acquireLock(join(checkout, ".karst/source-watch.lock")),
    startChild(devArgs) {
      // Its own process group: a terminal interrupt reaches only the supervisor, which stops the
      // child with one SIGTERM (a second one during `start`'s shutdown would cut it short).
      return fork(join(checkout, "tools/karst-source.mjs"), ["start", ...devArgs], {
        cwd: process.cwd(),
        env: { ...process.env, [WATCH_CHILD_ENV]: "1" },
        execArgv: [...process.execArgv, "--import", pathToFileURL(join(HERE, "child.mjs")).href],
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        detached: true,
      });
    },
    killGroup: (child, signal) => killGroup(child.pid, signal),
    readInputSets: (runtimeRoot) =>
      jsonProcess(process.execPath, [join(HERE, "input-sets.mjs"), runtimeRoot], {
        cwd: checkout,
        track: helpers,
      }),
    readUnits: () => readUnitInputs(checkout),
    startGenerators: () => generators.start(),
    /** In the worker (a swap), or in fresh processes (`fresh`: a restart). */
    runGenerator: (kind, dirty, { fresh = false } = {}) =>
      fresh ? freshGenerator(checkout, kind, helpers) : generators.run(kind, dirty),
    noteChanges: (paths) => generators.noteChanges(paths),
    /**
     * Regenerate the prompt fragments module in a fresh process: its checkout path when written,
     * null when it was current or a prompt file is malformed (reported).
     */
    generatePrompts: () =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          [join(checkout, "scripts/gen-prompt-fragments.mjs")],
          { cwd: checkout, encoding: "utf8" },
          (error, stdout, stderr) => {
            if (error !== null) {
              out(
                `prompts: ${stderr.trim() || error.message}; the running service keeps its prompt`,
              );
              resolve(null);
              return;
            }
            resolve(/^gen-prompt-fragments: wrote (\S+)$/mu.exec(stdout)?.[1] ?? null);
          },
        );
      }),
    /** The generators' outputs on disk, so a run can tell its own writes from other changes. */
    generatedFiles() {
      const listed = execFileSync(
        "git",
        [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
          "--",
          "*.gen.*",
          ...GENERATED_TREES,
        ],
        { cwd: checkout, encoding: "utf8" },
      );
      return new Set([...listed.split("\0").filter(Boolean), ...GENERATED_FILES]);
    },
    buildSwap: (request) =>
      jsonProcess(process.execPath, [join(HERE, "swap-build.mjs")], {
        cwd: checkout,
        input: JSON.stringify(request),
        track: helpers,
      }),
    copyUiStylesheet: (overlayRoot) =>
      copyFile(join(checkout, UI_STYLESHEET), join(overlayRoot, "ui-style.gen.css")),
    /** Stop the generator worker and the running helper processes, with their children. */
    stopProcesses() {
      generators.stop();
      for (const helper of helpers) killGroup(helper.pid, "SIGTERM");
    },
    overlays: nodeOverlays(join(checkout, ".karst/source-overlays")),
    watch: (onPath) => watchDirectories(checkout, onPath, (line) => out(`watch: ${line}`)),
    async hash(path) {
      try {
        return sha256(await readFile(join(checkout, path)));
      } catch {
        return null;
      }
    },
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    out,
  };
}

/**
 * Watch every checkout directory but `UNWATCHED` ones, one watch per directory. Node's recursive
 * watch on Linux watches files, and loses a file once it is replaced by a rename (an editor's
 * atomic save, a generator's temporary file): later writes to it go unseen. A directory's watch
 * names every entry written, created or renamed in it. A directory removed and created again, or
 * replaced by a rename, is a new inode (or the same number born again): its old watch sees nothing
 * more, so it is watched again and its files are reported. `onProblem` hears of a directory that cannot be watched.
 */
export function watchDirectories(checkout, onPath, onProblem = () => {}) {
  /** Directory to `{ watcher, ino }`. */
  const watched = new Map();
  // The inode number with its birth time: a directory created again at once may get its number back.
  const inode = (path) => {
    try {
      const stat = statSync(join(checkout, path), { bigint: true });
      return stat.isDirectory() ? `${String(stat.ino)}:${String(stat.birthtimeNs)}` : undefined;
    } catch {
      return undefined;
    }
  };
  /** Stop watching `directory` and everything under it. */
  const drop = (directory) => {
    for (const [path, row] of [...watched]) {
      if (path === directory || path.startsWith(`${directory}/`)) {
        row.watcher.close();
        watched.delete(path);
      }
    }
  };
  const problem = (directory, error) =>
    onProblem(
      `${directory === "" ? "the checkout root" : directory} is not watched ` +
        `(${error?.code ?? (error instanceof Error ? error.message : String(error))}); its changes go unseen until \`start --watch\` restarts`,
    );
  // `report`: a directory that appeared after the start; files already in it are changes too.
  const add = (directory, report) => {
    const ino = inode(directory);
    if (ino === undefined) return;
    const known = watched.get(directory);
    if (known !== undefined) {
      if (known.ino === ino) return;
      drop(directory);
    }
    let watcher;
    try {
      watcher = watchFiles(join(checkout, directory), (event, name) => {
        if (name === null || UNWATCHED.has(name)) return;
        const path = directory === "" ? name : `${directory}/${name}`;
        onPath(path);
        if (event !== "rename") return;
        if (inode(path) === undefined) drop(path);
        else add(path, true);
      });
    } catch (error) {
      problem(directory, error);
      return;
    }
    const row = { watcher, ino };
    watcher.on("error", (error) => {
      watcher.close();
      if (watched.get(directory) !== row) return;
      watched.delete(directory);
      // A directory that is gone is reported by its parent's watch.
      if (inode(directory) !== undefined) problem(directory, error);
    });
    watched.set(directory, row);
    let entries = [];
    try {
      entries = readdirSync(join(checkout, directory), { withFileTypes: true });
    } catch {
      // Removed meanwhile; its parent's watch reports that.
    }
    for (const entry of entries) {
      if (UNWATCHED.has(entry.name)) continue;
      const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
      if (entry.isDirectory()) add(path, report);
      else if (report) onPath(path);
    }
  };
  add("", false);
  return {
    close() {
      for (const row of watched.values()) row.watcher.close();
    },
  };
}

/**
 * `<root>/<pid>/<n>/`: this process's swap overlays, and `<root>/<pid>/declaration-check/` its
 * incremental declaration state. Nothing in them outlives the process.
 */
function nodeOverlays(root) {
  const own = join(root, String(process.pid));
  let count = 0;
  return {
    declarationState: join(own, "declaration-check"),
    async create() {
      const path = join(own, String(++count));
      await mkdir(path, { recursive: true });
      return path;
    },
    remove: (path) => rm(path, { recursive: true, force: true }),
    removeAll: () => rm(own, { recursive: true, force: true }),
    /** Remove the overlays of processes that are gone. */
    async sweep() {
      for (const name of await readdir(root).catch(() => [])) {
        if (/^\d+$/u.test(name) && !alive(Number(name)))
          await rm(join(root, name), { recursive: true, force: true });
      }
    },
  };
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * Input sets from the helper's lists and the current child's loaded files. `loaded` itself is the
 * set: what the child reports loading later joins it.
 */
function inputSets(lists, loaded, ssr) {
  for (const path of lists.service) loaded.add(path);
  return {
    known: true,
    loaded,
    units: new Map(Object.entries(lists.units).map(([unit, inputs]) => [unit, new Set(inputs)])),
    shell: new Set(lists.shell),
    tooling: new Set(lists.tooling),
    generators: {
      catalog: new Set(lists.generators.catalog),
      ui: new Set(lists.generators.ui),
    },
    ssr,
  };
}

export class Supervisor {
  #deps;
  #devArgs;
  #watcher;
  #unlock;
  /** Changed paths not yet sorted. */
  #pending = new Set();
  #debounce;
  /** The running restart or swap; changes wait for it. */
  #cycle;
  /** Changes whose generators failed: they join the next swap or restart. */
  #carry = new Set();
  /**
   * Generator outputs a generator wrote (null: deleted), with their bytes' hash, until other bytes
   * are seen: seen with those bytes, an event is the generator's own, not a change.
   */
  #ownWrites = new Map();
  #generatorTouched;
  /** Paths changed since the generator worker's last request. */
  #workerDirty = new Set();
  #child;
  /** The current child's prepared runtime directory (`prepared`). */
  #runtimeRoot;
  /** When the oldest change not yet taken was seen. */
  #firstPendingAt;
  /** The per-session style files changed since the service last took them. */
  #valuesStale = false;
  /** A catalog change since the last passing declaration check. */
  #declarationsStale = false;
  /** Overlays created and not yet removed. */
  #overlays = new Set();
  /** The overlay of a deferred swap: the service may still adopt it. */
  #deferredOverlay;
  #swapId = 0;
  #swapReplies = new Map();
  #sets = emptyInputSets();
  #ssr = false;
  #stopping = false;
  #exitCode = 0;
  #busyId = 0;
  #busyReplies = new Map();
  /** Resolves when the supervisor has stopped, with the exit code for the process. */
  stopped;
  #resolveStopped;

  constructor({ devArgs, deps }) {
    this.#devArgs = devArgs;
    this.#deps = deps;
    this.stopped = new Promise((resolve) => {
      this.#resolveStopped = resolve;
    });
  }

  get inputSets() {
    return this.#sets;
  }
  /** Generated outputs recorded as own writes. */
  get ownWritesAwaited() {
    return this.#ownWrites.size;
  }

  async start() {
    this.#unlock = this.#deps.lock();
    await this.#deps.overlays.sweep();
    this.#watcher = this.#deps.watch((path) => this.#changed(path));
    this.#deps.out("watching the checkout");
    void this.#run(async () => {
      await this.#startChild();
      // Loaded once `start` is up, so the two do not compete at start.
      if (!this.#stopping) this.#deps.startGenerators();
    });
  }

  /** Stop watching, the running cycle and the child; `stopped` resolves with the exit code. */
  async stop() {
    if (this.#stopping) return;
    this.#stopping = true;
    clearTimeout(this.#debounce);
    this.#watcher?.close();
    this.#deps.stopProcesses();
    await this.#stopChild();
    await this.#cycle;
    await this.#stopChild();
    await this.#deps.overlays.removeAll();
    this.#unlock?.();
    this.#resolveStopped(this.#exitCode);
  }

  #changed(path) {
    if (this.#stopping) return;
    this.#pending.add(path);
    if (!ignoredPath(path)) this.#workerDirty.add(path);
    this.#firstPendingAt ??= this.#deps.now();
    this.#generatorTouched?.add(path);
    clearTimeout(this.#debounce);
    this.#debounce = setTimeout(() => this.#sort(), DEBOUNCE_MS);
  }

  /** Run one restart or swap at a time; sort what arrived meanwhile once it ends. */
  #run(work) {
    this.#cycle = (async () => {
      try {
        await work();
      } catch (error) {
        this.#deps.out(
          `watch: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
      } finally {
        this.#cycle = undefined;
      }
      if (!this.#stopping && this.#pending.size > 0) void this.#sort();
    })();
    return this.#cycle;
  }

  /**
   * The pending changes, without a generator's own writes. The generator worker hears of each
   * (`noteChanges`), so a change taken during a cycle (a workspace change, a module it loaded)
   * replaces it before its next request.
   */
  async #take() {
    const taken = [...this.#pending];
    this.#pending.clear();
    this.#firstPendingAt = undefined;
    const changes = [];
    for (const path of taken) {
      // An own write stays recorded while its bytes are unchanged, so a repeated watch event for
      // it is not a change; the table holds at most one entry per generated output.
      if (this.#ownWrites.has(path)) {
        if ((await this.#deps.hash(path)) === this.#ownWrites.get(path)) continue;
        this.#ownWrites.delete(path);
      }
      changes.push(path);
    }
    this.#deps.noteChanges(changes);
    return changes;
  }

  #classified(paths) {
    return [...paths].map((path) => ({ path, ...classifyChange(path, this.#sets) }));
  }

  /** The first change among `paths` that needs a restart. */
  #restartCause(paths) {
    return this.#classified(paths).find((change) => change.outcome === "restart");
  }

  #sort() {
    if (this.#cycle !== undefined || this.#stopping) return this.#cycle;
    return this.#run(async () => {
      const savedAt = this.#firstPendingAt ?? this.#deps.now();
      const paths = await this.#take();
      // The service loads prompt Markdown through its generated module: regenerate that, and sort
      // its write with these changes; its own watch event then finds it unchanged.
      if (paths.some(promptSourcePath)) {
        const written = await this.#deps.generatePrompts();
        if (written !== null) {
          this.#ownWrites.set(written, await this.#deps.hash(written));
          if (!paths.includes(written)) paths.push(written);
        }
      }
      for (const path of paths.filter((path) => SUPERVISOR_MODULES.has(path))) {
        this.#deps.out(
          `${path} is the watcher's own code; restart \`karst-source start --watch\` by hand to run it`,
        );
      }
      // Without a running service, or without its input sets, any change may be the one it needs.
      const blind =
        this.#child === undefined ? "not-running" : this.#sets.known ? undefined : "unknown";
      if (blind !== undefined) {
        const cause = paths.find((path) => !ignoredPath(path));
        if (cause !== undefined) await this.#restart(paths, { path: cause, consumer: blind });
        return;
      }
      const changes = this.#classified(paths);
      const restart = changes.find((change) => change.outcome === "restart");
      const swaps = changes.filter((change) => change.outcome === "swap");
      if (restart !== undefined) await this.#restart(paths, restart);
      else if (swaps.length > 0)
        await this.#swap(
          swaps.map((change) => change.path),
          savedAt,
        );
    });
  }

  /**
   * Swap the changed Helm and catalog exports into the running service. A change the swap
   * cannot carry (a regenerated file the service loads, a changed declaration) restarts instead.
   */
  async #swap(paths, savedAt) {
    const batch = new Set([...this.#carry, ...paths]);
    this.#carry.clear();
    // Changes whose generators have not run.
    let fresh = new Set(batch);
    /** The build's inputs' hashes, taken before the generators that read them ran. */
    const hashes = new Map();
    for (let attempt = 1; ; attempt += 1) {
      const kind = generatorsFor(fresh, this.#sets);
      const known = new Set(batch);
      await this.#hashInputs(batch, hashes);
      let regenerated;
      let overlayRoot;
      let built;
      if (kind === "ui") {
        // The export build does not read the UI stylesheet: the two run side by side.
        overlayRoot = await this.#createOverlay();
        [regenerated, built] = await Promise.all([
          this.#regenerate(fresh, batch, { hashes }),
          this.#build(overlayRoot, batch, hashes),
        ]);
      } else {
        regenerated = await this.#regenerate(fresh, batch, { hashes });
      }
      fresh = new Set();
      if (this.#stopping || regenerated === undefined) {
        if (overlayRoot !== undefined) await this.#removeOverlay(overlayRoot);
        return;
      }
      // A regenerated file the service loads (other than the per-session style values), or a change that arrived
      // while the generators ran, may need a restart.
      const generatedRestart = this.#restartCause(regenerated);
      const restart =
        generatedRestart === undefined
          ? this.#restartCause(batch)
          : { ...generatedRestart, note: "regenerated" };
      if (restart !== undefined) {
        await this.#removeOverlay(overlayRoot);
        await this.#restart([...batch], restart, { regenerated: true });
        return;
      }
      // Changes made while a UI stylesheet build ran beside the generator may predate the build's reads.
      if (kind === "ui" && [...batch].some((path) => !known.has(path))) {
        await this.#removeOverlay(overlayRoot);
        continue;
      }
      if (built === undefined) {
        overlayRoot = await this.#createOverlay();
        built = await this.#build(overlayRoot, new Set([...batch, ...regenerated]), hashes);
        if (this.#stopping) {
          await this.#removeOverlay(overlayRoot);
          return;
        }
      }
      if (!built.ok) {
        await this.#removeOverlay(overlayRoot);
        this.#buildFailed(built.phase, built.path ?? paths[0], built.message);
        return;
      }
      // The build rebuilt units: their recorded inputs may differ, whatever the service does next.
      await this.#refreshUnits();
      if (built.inputsChanged.length > 0) {
        await this.#removeOverlay(overlayRoot);
        if (attempt === SWAP_BUILD_ATTEMPTS) {
          this.#buildFailed(
            "export",
            built.inputsChanged[0],
            `inputs kept changing during ${String(attempt)} builds`,
          );
          return;
        }
        this.#deps.out(`${built.inputsChanged[0]} changed during the swap build; rebuilding`);
        fresh = new Set([...(await this.#take()), ...built.inputsChanged]);
        for (const path of fresh) batch.add(path);
        continue;
      }
      if (built.declarationsChanged.length > 0) {
        await this.#removeOverlay(overlayRoot);
        await this.#restart(
          [...batch],
          {
            path: built.declarationsChanged[0],
            consumer: "declarations",
            note: "a karst/catalog declaration changed",
          },
          { regenerated: true },
        );
        return;
      }
      if (built.declarationsChecked) this.#declarationsStale = false;
      await this.#deps.copyUiStylesheet(overlayRoot);
      if (this.#child === undefined || !this.#child.connected) {
        await this.#removeOverlay(overlayRoot);
        await this.#restart(
          [...batch],
          { path: paths[0], consumer: "not-running" },
          { regenerated: true },
        );
        return;
      }
      await this.#adopt(overlayRoot, built.catalogValues, savedAt);
      return;
    }
  }

  async #createOverlay() {
    const overlayRoot = await this.#deps.overlays.create();
    this.#overlays.add(overlayRoot);
    return overlayRoot;
  }

  /**
   * Build the exports from the checkout into `overlayRoot`. `touched` decides the declaration check
   * and the per-session style values, which stay due until a build checks them or the service takes them.
   */
  async #build(overlayRoot, touched, hashes) {
    if ([...touched].some((path) => SESSION_VALUE_FILES.has(path))) this.#valuesStale = true;
    // A catalog change may change the `karst/catalog` declarations.
    const declarationCause = [...touched].find((path) => {
      const change = classifyChange(path, this.#sets);
      return (
        change.outcome !== "ignore" &&
        (path.startsWith("packages/catalog/") ||
          ["catalog", "session-value"].includes(change.consumer))
      );
    });
    if (declarationCause !== undefined) this.#declarationsStale = true;
    const declarations = this.#declarationsStale;
    const snapshot = new Set(touched);
    for (const unit of [...SWAP_SNAPSHOT_UNITS, ...(declarations ? ["declarations"] : [])]) {
      for (const path of this.#sets.units.get(unit) ?? []) snapshot.add(path);
    }
    snapshot.delete(UI_STYLESHEET);
    const snapshotHashes = {};
    for (const path of [...snapshot].sort())
      snapshotHashes[path] = hashes.has(path) ? hashes.get(path) : await this.#deps.hash(path);
    this.#deps.out(
      `building the swap${declarations ? ` with the catalog declaration check${declarationCause === undefined ? "" : ` (${declarationCause})`}` : ""}`,
    );
    const started = this.#deps.now();
    const built = await this.#deps
      .buildSwap({
        overlayRoot,
        runtimeRoot: this.#runtimeRoot,
        snapshot: snapshotHashes,
        declarations,
        declarationState: this.#deps.overlays.declarationState,
        values: this.#valuesStale,
      })
      .catch((error) => ({
        ok: false,
        phase: "export",
        message: error instanceof Error ? error.message : String(error),
      }));
    if (built.ok) this.#deps.out(`swap built in ${seconds(this.#deps.now() - started)}`);
    return { ...built, declarationsChecked: declarations };
  }

  /**
   * KST_SWAP_BUILD_FAILED: the swap build failed; the service keeps serving. `consequence` says what happens
   * instead when that is not so.
   */
  #buildFailed(phase, path, message, consequence) {
    consequence ??=
      this.#child === undefined
        ? "start is not running, and the next change starts it"
        : "start keeps serving the previous libraries";
    this.#deps.out(
      `KST_SWAP_BUILD_FAILED swap build failed (${phase}): ${path}: ${String(message).split("\n")[0].slice(0, 400)}; ` +
        `repair fix-build; ${consequence}`,
    );
  }

  /**
   * Hash the swap build's possible inputs (the changes and the swap and declaration units'
   * inputs) into `hashes`. Taken before a generator runs, so a change it did not read fails the
   * build's input check (`swap-build.mjs`) instead of passing with mixed inputs.
   */
  async #hashInputs(paths, hashes) {
    const inputs = new Set(paths);
    for (const unit of [...SWAP_SNAPSHOT_UNITS, "declarations"]) {
      for (const path of this.#sets.units.get(unit) ?? []) inputs.add(path);
    }
    inputs.delete(UI_STYLESHEET);
    await Promise.all(
      [...inputs].map(async (path) => hashes.set(path, await this.#deps.hash(path))),
    );
  }

  async #removeOverlay(path) {
    if (path === undefined) return;
    this.#overlays.delete(path);
    await this.#deps.overlays.remove(path);
  }

  /**
   * Send the overlay to the child and report the outcome. The service names the overlay it serves
   * from (`servingOverlayRoot`) in every result; a deferred swap's overlay is kept too, until a later
   * result replaces it. Every other overlay is removed. Without a result nothing is removed, since
   * what the service reads is unknown.
   */
  async #adopt(overlayRoot, catalogValues, savedAt) {
    const child = this.#child;
    const id = ++this.#swapId;
    let exited;
    const reply = await new Promise((resolve) => {
      exited = () => resolve({ error: "start exited during the swap" });
      this.#swapReplies.set(id, resolve);
      child.once("exit", exited);
      this.#send(child, {
        type: "swap",
        id,
        overlayRoot,
        ...(catalogValues === undefined ? {} : { catalogValues }),
      });
    });
    this.#swapReplies.delete(id);
    child.off("exit", exited);
    const result = reply.result;
    const took = seconds(this.#deps.now() - savedAt);
    if (result === undefined) {
      this.#deps.out(
        `swap failed in the service after ${took}: ${String(reply.error).split("\n")[0]}`,
      );
      return;
    }
    this.#deferredOverlay = result.outcome === "deferred" ? overlayRoot : undefined;
    for (const path of [...this.#overlays]) {
      if (path !== result.servingOverlayRoot && path !== this.#deferredOverlay)
        await this.#removeOverlay(path);
    }
    if (result.outcome === "refused") {
      this.#deps.out(`swap refused after ${took}; start keeps serving the previous libraries`);
      for (const diagnostic of result.diagnostics) {
        this.#deps.out(
          `${diagnostic.code} ${diagnostic.message}${diagnostic.repair === undefined ? "" : `; repair ${diagnostic.repair.id}`}`,
        );
      }
      return;
    }
    // A deferred swap's values reach the service only if it runs; the next swap sends them again.
    if (catalogValues !== undefined && result.outcome !== "deferred") this.#valuesStale = false;
    this.#deps.out(
      result.outcome === "accepted"
        ? `swap accepted in ${took}: revision ${result.acceptedRevisionId} (${result.libraries.join(", ")})`
        : result.outcome === "shell-replaced"
          ? `swap served the new UI stylesheet in ${took} (no revision)`
          : result.outcome === "unchanged"
            ? `swap: the libraries are unchanged (${took})`
            : `swap deferred after ${took}: a historical view is selected; it runs on return to latest`,
    );
  }

  /**
   * Run the generators the `fresh` changes need, adding changes that arrive meanwhile to `batch`
   * (their generators run next), until none needs more. Returns the generated files that changed,
   * or undefined when a generator failed (KST_SWAP_BUILD_FAILED, saying `consequence` when given; `batch` is
   * carried) or the supervisor stops. `hashes`: the build's input hashes, kept as taken before the
   * first run, except for the generators' own writes and changes taken after a run.
   */
  async #regenerate(fresh, batch, { hashes, freshProcess = false, consequence } = {}) {
    const generated = new Set();
    for (let kind, runs = 1; (kind = generatorsFor(fresh, this.#sets)) !== undefined; runs += 1) {
      if (runs > GENERATOR_RUNS) {
        for (const path of batch) this.#carry.add(path);
        this.#buildFailed(
          "generator",
          [...fresh][0],
          `${GENERATOR_LABELS[kind]} kept changing its inputs for ${String(GENERATOR_RUNS)} runs`,
          consequence,
        );
        return undefined;
      }
      const outputs = this.#deps.generatedFiles();
      const before = new Map(
        await Promise.all([...outputs].map(async (path) => [path, await this.#deps.hash(path)])),
      );
      const { passed, touched } = await this.#runGenerator(kind, outputs, freshProcess);
      if (this.#stopping) return undefined;
      if (!passed) {
        for (const path of batch) this.#carry.add(path);
        const cause =
          [...fresh].find((path) => generatorsFor([path], this.#sets) === kind) ?? [...fresh][0];
        this.#buildFailed("generator", cause, `${GENERATOR_LABELS[kind]} failed`, consequence);
        return undefined;
      }
      for (const path of touched) {
        if (!this.#ownWrites.has(path) || this.#ownWrites.get(path) === (before.get(path) ?? null))
          continue;
        generated.add(path);
        hashes?.set(path, this.#ownWrites.get(path));
      }
      // Changes made while the generators ran join this batch; rerun them if those need it. A path
      // the generator touched outside its outputs is such a change. Their hashes are their bytes
      // now: a generator that read the older bytes runs again for them, and the build reads these.
      // A change not seen yet keeps its earlier hash, so the build's input check catches it.
      const late = await this.#take();
      for (const path of late) batch.add(path);
      if (hashes !== undefined)
        await Promise.all(late.map(async (path) => hashes.set(path, await this.#deps.hash(path))));
      fresh = new Set(late);
    }
    return generated;
  }

  /**
   * `regenerated`: the generators already ran for `changes`; only changes taken later need them.
   */
  async #restart(changes, cause, { regenerated = false } = {}) {
    const others = changes.filter((path) => path !== cause.path);
    const shown = others.slice(0, 3).join(", ");
    this.#deps.out(
      `KST_RESTART_STARTED restart started: ${cause.path} (${CONSUMER_LABELS[cause.consumer]}` +
        `${cause.note === undefined ? "" : `; ${cause.note}`})${
          others.length > 0
            ? ` and ${String(others.length)} more change${others.length === 1 ? "" : "s"}` +
              ` (${shown}${others.length > 3 ? ", ..." : ""})`
            : ""
        }`,
    );
    const batch = new Set([...this.#carry, ...changes]);
    this.#carry.clear();
    const fresh = new Set(regenerated ? [] : batch);
    if (this.#child !== undefined) await this.#waitIdle();
    for (const path of await this.#take()) {
      batch.add(path);
      fresh.add(path);
    }
    if ((await this.#regenerate(fresh, batch, { freshProcess: true })) === undefined) {
      if (!this.#stopping) {
        this.#deps.out(
          this.#child === undefined
            ? "restart skipped; start is not running, and the next change retries"
            : "restart skipped; start keeps running, and the next change retries",
        );
      }
      return;
    }
    if (this.#child !== undefined) {
      this.#deps.out(
        "a running `karst-source agent` loses its service now; restart it after start is ready",
      );
      await this.#stopChild();
    }
    if (this.#stopping) return;
    // Changes made until now reach the new runtime, after the generators they need; the old
    // service is gone, so a generator failure here starts it anyway and carries the change.
    const late = await this.#take();
    for (const path of late) batch.add(path);
    await this.#regenerate(new Set(late), batch, {
      freshProcess: true,
      consequence: "start starts again without this regeneration, and the next change retries it",
    });
    if (this.#stopping) return;
    // The stopped service read the overlays; the next one reads the runtime alone.
    for (const overlay of [...this.#overlays]) await this.#removeOverlay(overlay);
    this.#deferredOverlay = undefined;
    this.#valuesStale = false;
    this.#declarationsStale = false;
    await this.#startChild();
  }

  /** Wait up to 30 s for no delivery in flight and no browser Pi turn, saying what it waits for. */
  async #waitIdle() {
    const deadline = this.#deps.now() + IDLE_WAIT_MS;
    let waitingFor;
    for (;;) {
      const busy = await this.#busy();
      const reasons = [
        ...(busy?.delivery === true ? ["a delivery in flight"] : []),
        ...(busy?.piTurns > 0
          ? [`${String(busy.piTurns)} browser Pi turn${busy.piTurns === 1 ? "" : "s"}`]
          : []),
      ];
      if (reasons.length === 0) {
        if (waitingFor !== undefined) this.#deps.out("idle; restarting");
        return;
      }
      const text = reasons.join(" and ");
      if (this.#deps.now() >= deadline) {
        this.#deps.out(
          `still waiting for ${text} after ${String(IDLE_WAIT_MS / 1000)} s; restarting anyway`,
        );
        return;
      }
      if (text !== waitingFor)
        this.#deps.out(
          `waiting up to ${String(IDLE_WAIT_MS / 1000)} s for ${text} before restarting`,
        );
      waitingFor = text;
      await this.#deps.sleep(IDLE_POLL_MS);
    }
  }

  /** Send to the child unless its channel closed; a send that fails is the same as a lost reply. */
  #send(child, message) {
    if (!child.connected) return;
    try {
      child.send(message, () => {});
    } catch {
      // The channel closed in between; the child's exit settles what waits for an answer.
    }
  }

  /** The child's busy answer; undefined when it cannot answer (not running, or no reply). */
  #busy() {
    const child = this.#child;
    if (child === undefined || !child.connected) return Promise.resolve(undefined);
    const id = ++this.#busyId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#busyReplies.delete(id);
        resolve(undefined);
      }, BUSY_REPLY_MS);
      this.#busyReplies.set(id, (reply) => {
        this.#busyReplies.delete(id);
        clearTimeout(timer);
        resolve(reply);
      });
      this.#send(child, { type: "busy?", id });
    });
  }

  /**
   * Run one generator chain, in the worker or (`fresh`) in fresh processes. A generator output
   * changed while it runs (written, created or deleted) is recorded as its own write, by the bytes it
   * holds afterwards (null: absent); any other path changed meanwhile stays a change. Returns whether
   * it passed and the files changed while it ran.
   */
  async #runGenerator(kind, outputs, fresh) {
    this.#deps.out(`running ${GENERATOR_LABELS[kind]}${fresh ? " in fresh processes" : ""}`);
    const started = this.#deps.now();
    const touched = (this.#generatorTouched = new Set());
    // The worker learns what changed since its last request; a fresh run leaves that to the next one.
    const dirty = [...this.#workerDirty];
    if (!fresh) this.#workerDirty.clear();
    const { code, skipped, unchanged } = await this.#deps.runGenerator(kind, dirty, { fresh });
    await this.#deps.sleep(GENERATOR_SETTLE_MS);
    this.#generatorTouched = undefined;
    for (const path of touched) {
      // A generator's temporary files are ignored changes; only its outputs await their event.
      if (!ignoredPath(path) && (outputs.has(path) || generatedOutput(path)))
        this.#ownWrites.set(path, await this.#deps.hash(path));
    }
    const took = seconds(this.#deps.now() - started);
    this.#deps.out(
      code !== 0
        ? `generators failed (exit ${String(code)}) after ${took}`
        : skipped
          ? `${GENERATOR_LABELS[kind]} skipped: the panel files keep their classes and catalog imports`
          : `generators done in ${took}${unchanged === undefined ? "" : ` (unchanged, not run: ${unchanged.join(", ")})`}`,
    );
    return { passed: code === 0, touched };
  }

  /** Start `start` and wait until its service is ready and the input sets are read, or it exits. */
  async #startChild() {
    const child = this.#deps.startChild(this.#devArgs);
    this.#child = child;
    const loaded = new Set();
    let ready;
    const readyOrExit = new Promise((resolve) => {
      ready = resolve;
    });
    child.on("message", (message) => {
      if (message?.type === "loaded") for (const path of message.files) loaded.add(path);
      else if (message?.type === "ready") {
        this.#ssr = message.ssr === true;
        ready(true);
      } else if (message?.type === "prepared") this.#runtimeRoot = message.root;
      else if (message?.type === "busy") this.#busyReplies.get(message.id)?.(message);
      else if (message?.type === "swapped") this.#swapReplies.get(message.id)?.(message);
    });
    child.on("error", (error) => this.#deps.out(`start: ${error.message}`));
    child.once("exit", (code, signal) => {
      if (this.#child === child) this.#child = undefined;
      // What `start` started and left behind is in its process group.
      this.#deps.killGroup(child, "SIGKILL");
      this.#exitCode = code ?? (signal === null ? 1 : 128);
      ready(false);
      if (!this.#stopping && !child.stopRequested) {
        this.#deps.out(
          `start exited (${signal ?? `code ${String(code)}`}); the next change restarts it`,
        );
      }
    });
    if (!(await readyOrExit)) return;
    try {
      const lists = await this.#deps.readInputSets(this.#runtimeRoot);
      this.#reportMissing(lists.missing);
      this.#sets = inputSets(lists, loaded, this.#ssr);
    } catch (error) {
      this.#deps.out(
        `watch: the input sets could not be read (${error instanceof Error ? error.message : String(error)}); every change restarts start`,
      );
      this.#sets = emptyInputSets();
    }
  }

  #reportMissing(missing) {
    if (missing.length > 0)
      this.#deps.out(
        `watch: the build cache has no record of ${missing.join(", ")}; their inputs are not watched`,
      );
  }

  /** A swap rebuilt units: read their recorded inputs again. */
  async #refreshUnits() {
    try {
      const units = await this.#deps.readUnits();
      this.#sets = {
        ...this.#sets,
        units: new Map(Object.entries(units).map(([unit, inputs]) => [unit, new Set(inputs)])),
      };
    } catch (error) {
      this.#deps.out(
        `watch: the build cache records could not be read (${error instanceof Error ? error.message : String(error)}); keeping the previous ones`,
      );
    }
  }

  async #stopChild() {
    const child = this.#child;
    if (child === undefined) return;
    child.stopRequested = true;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      this.#deps.out(`start did not stop within ${String(STOP_GRACE_MS / 1000)} s; killing it`);
      this.#deps.killGroup(child, "SIGKILL");
    }, STOP_GRACE_MS);
    await exited;
    clearTimeout(timer);
  }
}

/** Run the supervisor until SIGINT, SIGTERM or SIGHUP; resolves with the exit code. */
export async function runSupervisor(checkout, devArgs) {
  const supervisor = new Supervisor({ devArgs, deps: nodeSupervisorDependencies(checkout) });
  try {
    await supervisor.start();
  } catch (error) {
    process.stderr.write(`source: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const stop = () => void supervisor.stop();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // A closed terminal: the same cleanup, or the child and the lock would outlive it.
  process.on("SIGHUP", stop);
  return supervisor.stopped;
}
