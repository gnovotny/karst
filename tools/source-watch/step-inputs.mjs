/**
 * What one generator step read, for the generator worker's skip on unchanged inputs. A step runs as a process with `step-recorder.mjs` preloaded; the
 * recorder writes the record below when the process exits, and the worker skips the step's next
 * run only while every recorded path still probes the same.
 *
 * A record: `{ unbounded, modules, paths }`.
 * - `modules`: the files the step's module loader loaded, outside `node_modules`;
 * - `paths`: every path the step read, probed, listed or wrote through `node:fs`, outside
 *   `node_modules`, with its probe when the step first touched it (a path it only wrote: the probe
 *   at exit). A loaded module is probed when it loads;
 * - `unbounded`: the step started a process or thread or loaded a native addon, whose reads the
 *   recorder does not see. tsx starts esbuild's thread to transform a module it has not cached,
 *   so a run after a module edit is no basis; the next run is.
 *
 * Installed packages are not recorded: the supervisor replaces the worker on any workspace
 * configuration change (the lockfile, a `package.json`), as it does for the worker's own modules.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

// The functions as they were before `step-recorder.mjs` wraps them: probing records nothing.
const { readFileSync, readdirSync, statSync } = fs;

/** A generator's temporary output (`.<name>.tmp-<pid>`): never another step's input. */
const TEMPORARY = /^\.[^/]+\.tmp-\d+$/u;

export const STEP_RECORD_ENV = "KARST_STEP_RECORD";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * tsx's transform cache (`<tmpdir>/tsx-<uid>/`): entries keyed by the source they were made from,
 * which the step's record holds, and written during a run, so their probes change under it.
 */
const TSX_CACHE = join(tmpdir(), "tsx-");

/** Whether a recorded path may be an input: not an installed package or tsx's cache. */
export function recordable(path) {
  return !path.split(/[\\/]/u).includes("node_modules") && !path.startsWith(TSX_CACHE);
}

/**
 * A path's state: its bytes' hash for a file, its sorted entry names for a directory (without
 * generator temporaries), null when absent.
 */
export function probe(path) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  try {
    if (stat.isFile()) return sha256(readFileSync(path));
    if (stat.isDirectory()) {
      const names = readdirSync(path, { withFileTypes: true })
        .filter((entry) => !TEMPORARY.test(entry.name))
        .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
        .sort();
      return `dir:${sha256(names.join("\0"))}`;
    }
    return `other:${String(stat.mode)}`;
  } catch (error) {
    return `error:${String(error?.code)}`;
  }
}

/**
 * The name an import resolves a module under, without its extension (`a/b.ts` and `a/b/index.ts`
 * are both `a/b`). A new file with a loaded module's stem may change what an import resolves to.
 */
export function moduleStem(path) {
  const name = basename(path, extname(path));
  return name === "index" ? dirname(path) : join(dirname(path), name);
}

/** The record a recorded step's process wrote, or undefined when it wrote none. */
export function readStepRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    return {
      unbounded: record.unbounded === true,
      modules: record.modules,
      paths: new Map(Object.entries(record.paths)),
    };
  } catch {
    return undefined;
  }
}

/**
 * The basis for skipping a step: the record of its last passing run, with each declared output
 * (`outputs`, absolute) at its probe now, as the run left it. A step reads its own output only to
 * write it on change, so the output is not one of its inputs. Undefined when the run cannot be a
 * basis: no record, or an unbounded one.
 */
export function stepBasis(record, outputs) {
  if (record === undefined || record.unbounded) return undefined;
  const paths = new Map(record.paths);
  for (const output of outputs) paths.set(output, probe(output));
  return { paths, stems: new Set(record.modules.map(moduleStem)) };
}

/**
 * Whether changed paths (absolute) may change the step's inputs beyond what its probes see: a new
 * file with a loaded module's stem. A recorded path's change is seen by its probe.
 */
export function basisTouched(basis, changed) {
  return changed.some((path) => !basis.paths.has(path) && basis.stems.has(moduleStem(path)));
}

/** The first recorded path whose probe differs now, or undefined when every one is the same. */
export function basisChange(basis) {
  for (const [path, state] of basis.paths) if (probe(path) !== state) return path;
  return undefined;
}
