/**
 * Preloaded (`--import`) into a recorded generator step's process by the generator worker: records
 * what the step loads and touches through `node:fs`, and writes the record (`step-inputs.mjs`) to
 * the file `KARST_STEP_RECORD` names when the process exits. A process the step starts does not
 * write one (the variable is removed here); starting it makes the record unbounded.
 */
import childProcess from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import workerThreads from "node:worker_threads";

import { STEP_RECORD_ENV, probe, recordable } from "./step-inputs.mjs";

const output = process.env[STEP_RECORD_ENV];
delete process.env[STEP_RECORD_ENV];
const { writeFileSync } = fs;

const modules = new Set();
/** Path to its probe when first touched. */
const paths = new Map();
const written = new Set();
let unbounded = false;

function pathOf(argument) {
  if (typeof argument === "string") return resolve(argument);
  if (argument instanceof URL)
    return argument.protocol === "file:" ? fileURLToPath(argument) : undefined;
  if (Buffer.isBuffer(argument)) return resolve(argument.toString());
  return undefined;
}

/** Probing reads through `node:fs` too (`readFileSync` opens through the wrapped `openSync`). */
let probing = false;

function probed(path) {
  probing = true;
  try {
    return probe(path);
  } finally {
    probing = false;
  }
}

function touch(argument) {
  if (probing) return;
  const path = pathOf(argument);
  if (path !== undefined && recordable(path) && !paths.has(path)) paths.set(path, probed(path));
}

function write(argument) {
  if (probing) return;
  const path = pathOf(argument);
  if (path !== undefined && recordable(path)) written.add(path);
}

const READS = [
  "readFile",
  "stat",
  "lstat",
  "readdir",
  "access",
  "open",
  "opendir",
  "realpath",
  "readlink",
];
const WRITES = ["writeFile", "appendFile", "unlink", "rm", "truncate"];
const MOVES = ["rename", "copyFile", "cp"];

function wrap(target, name, before) {
  const original = target[name];
  if (typeof original !== "function") return;
  const wrapped = function (...args) {
    before(args);
    return original.apply(this, args);
  };
  for (const key of [...Object.keys(original), ...Object.getOwnPropertySymbols(original)])
    wrapped[key] = original[key];
  if (typeof original.native === "function") {
    const native = original.native;
    wrapped.native = function (...args) {
      before(args);
      return native.apply(this, args);
    };
  }
  target[name] = wrapped;
}

/** A recursive listing reads directories below the one recorded, which `probe` does not hash. */
const recursive = (options) =>
  typeof options === "object" && options !== null && options.recursive === true;
for (const name of READS) {
  for (const [target, key] of [
    [fs, `${name}Sync`],
    [fs, name],
    [fs.promises, name],
  ]) {
    wrap(target, key, (args) => {
      if ((name === "readdir" || name === "opendir") && recursive(args[1])) unbounded = true;
      touch(args[0]);
    });
  }
}
for (const name of ["existsSync", "exists", "createReadStream"])
  wrap(fs, name, (args) => touch(args[0]));
for (const name of WRITES) {
  for (const [target, key] of [
    [fs, `${name}Sync`],
    [fs, name],
    [fs.promises, name],
  ])
    wrap(target, key, (args) => write(args[0]));
}
wrap(fs, "createWriteStream", (args) => write(args[0]));
for (const name of MOVES) {
  for (const [target, key] of [
    [fs, `${name}Sync`],
    [fs, name],
    [fs.promises, name],
  ]) {
    wrap(target, key, (args) => {
      write(args[0]);
      write(args[1]);
    });
  }
}
const bound = () => {
  unbounded = true;
};
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"])
  wrap(childProcess, name, bound);
const { Worker } = workerThreads;
workerThreads.Worker = class extends Worker {
  constructor(...args) {
    unbounded = true;
    super(...args);
  }
};
wrap(process, "dlopen", bound);
syncBuiltinESMExports();

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) {
      const path = fileURLToPath(url.replace(/\?.*$/u, ""));
      if (path.endsWith(".node")) unbounded = true;
      if (recordable(path)) {
        modules.add(path);
        if (!paths.has(path)) paths.set(path, probed(path));
      }
    }
    return nextLoad(url, context);
  },
});

process.on("exit", () => {
  if (output === undefined) return;
  for (const path of written) if (!paths.has(path)) paths.set(path, probed(path));
  writeFileSync(
    output,
    JSON.stringify({ unbounded, modules: [...modules], paths: Object.fromEntries(paths) }),
  );
});
