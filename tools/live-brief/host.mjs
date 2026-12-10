/**
 * What a run records about its host and each arm's checkout, the load gate, and the dispatch of
 * the schedule under it. The gate, the dispatch, the variant hash and the lockfile reader take
 * their readings and trials as inputs, so a test needs no sleep and no repository.
 */
import { createHash } from "node:crypto";
import { availableParallelism, cpus, freemem, hostname, loadavg, totalmem } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
/** The variant files of an instruction set, relative to a checkout. */
export const variantDirectory = (id) => `packages/authoring-surface/prompts/variants/${id}/`;

/** The host a run's times belong to: they are compared only within one run on one host. */
export function hostFacts() {
  return {
    node: process.version,
    platform: process.platform,
    hostname: hostname(),
    cpuModel: cpus()[0]?.model ?? null,
    cpuThreads: availableParallelism(),
    totalMemoryBytes: totalmem(),
  };
}

/** Pi's version in a checkout's `pnpm-lock.yaml`: its `packages` key, or null. */
export function piVersionOf(lockText) {
  const escaped = PI_PACKAGE.replace(/[/.]/gu, "\\$&");
  return new RegExp(`^ {2}'?${escaped}@([^'(:\\s]+)'?:`, "mu").exec(lockText)?.[1] ?? null;
}

/**
 * The sha256 of an instruction set's files, `[{path, bytes}]` (path relative to the set's
 * directory): each file in path order as its path, its byte length and its bytes. Null for no files
 * (`default`, which has none).
 */
export function variantHash(files) {
  if (files.length === 0) return null;
  const hash = createHash("sha256");
  for (const { path, bytes } of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    hash.update(`${path}\0${String(bytes.length)}\0`).update(bytes);
  }
  return hash.digest("hex");
}

/** The machine's 1-minute load and available memory now. */
export function readLoad() {
  return { at: Date.now(), load1: loadavg()[0], availableBytes: freemem() };
}

/** Readings every `intervalMs`, the first at once, until `signal` aborts. */
export async function* pollLoad(intervalMs, signal, read = readLoad) {
  while (!signal?.aborted) {
    yield read();
    await sleep(intervalMs, undefined, { signal }).catch(() => {});
  }
}

/**
 * The load gate before a trial, over `readings` (`{at, load1, availableBytes}`, sync or async):
 * the first reading with load below `maxLoad` and at least `minFreeBytes` available admits it.
 * A reading at or past `deadline` that does not gives up. `{admitted, reading}`, the last reading
 * read.
 */
export async function loadGate(readings, { maxLoad, minFreeBytes }, deadline) {
  let reading;
  for await (reading of readings) {
    if (reading.load1 < maxLoad && reading.availableBytes >= minFreeBytes) {
      return { admitted: true, reading };
    }
    if (reading.at >= deadline) break;
  }
  return { admitted: false, reading };
}

/** The most trials one block of `schedule` holds: the arms each block runs. */
function blockWidth(schedule) {
  const counts = new Map();
  for (const { block } of schedule) counts.set(block, (counts.get(block) ?? 0) + 1);
  return Math.max(...counts.values());
}

/**
 * Why `--parallel <parallel>` cannot run `schedule`, or `undefined`. A block's trials start
 * together, so it is 1 or a positive multiple of the arms per block.
 */
export function parallelProblem(schedule, parallel) {
  if (!Number.isSafeInteger(parallel) || parallel < 1) {
    return "--parallel must be a positive integer";
  }
  const width = blockWidth(schedule);
  return parallel === 1 || parallel % width === 0
    ? undefined
    : `--parallel must be 1 or a multiple of the ${String(width)} arms per block`;
}

/** The trials that start together: each trial alone at 1, else each block. */
function dispatchUnits(schedule, parallel) {
  if (parallel === 1) return schedule.map((trial) => [trial]);
  const units = [];
  for (const trial of schedule) {
    const last = units.at(-1);
    if (last?.[0].block === trial.block) last.push(trial);
    else units.push([trial]);
  }
  return units;
}

/** A record with no result: the trial's schedule fields and its arm's id and ref. */
const scheduledRecord = ({ arm, ...rest }) => ({ ...rest, arm: { id: arm.id, ref: arm.ref } });

/** The records of `trials` that never started, each with `reason`. */
export const notRunRecords = (trials, reason) =>
  trials.map((trial) => ({ ...scheduledRecord(trial), status: "not-run", reason }));

/**
 * Runs `schedule` in its order, at most `parallel` trials at once (`parallelProblem` admits it).
 * At 1 each trial is a unit; above it each block is one and its trials start together, with
 * `parallel` / (arms per block) blocks running at once. Before each unit `admit()`, the load gate,
 * resolves `{admitted: true, reading}`, the reading the unit's trials start on, or
 * `{admitted: false, reason}`: then nothing more starts, and the unit and every later trial are
 * `not-run` with `reason`. Once `signal` aborts nothing more starts: at once, without waiting for
 * the running trials, every trial not started is `not-run` with `stopped: <the abort's reason>`.
 *
 * `run(trial, reading)` resolves the trial's record. One that throws records its trial
 * `inconclusive` with the error and ends no other trial. `onRecord(records)` gets every record so
 * far, in schedule order, after each change. Resolves `{records, gaveUp, threw}` once every started
 * trial has ended; `threw` says a `run` threw.
 */
export async function dispatchSchedule({
  schedule,
  parallel,
  admit,
  run,
  onRecord = () => {},
  signal,
}) {
  const slots = parallel === 1 ? 1 : parallel / blockWidth(schedule);
  const records = schedule.map(() => undefined);
  const kept = () => records.filter((record) => record !== undefined);
  const units = dispatchUnits(schedule, parallel);
  const running = new Set();
  let gaveUp = false;
  let threw = false;
  let next = 0;
  const aborted = new Promise((done) => {
    if (signal?.aborted) done();
    else signal?.addEventListener("abort", () => done(), { once: true });
  });
  const stopAt = (index, reason) => {
    records.splice(next, Infinity, ...notRunRecords(units.slice(index).flat(), reason));
    onRecord(kept());
  };
  const stopReason = () =>
    `stopped: ${signal.reason instanceof Error ? signal.reason.message : String(signal.reason)}`;
  for (const [index, unit] of units.entries()) {
    while (running.size >= slots && !signal?.aborted) await Promise.race([...running, aborted]);
    if (signal?.aborted) {
      stopAt(index, stopReason());
      break;
    }
    const gate = await admit();
    if (signal?.aborted) {
      stopAt(index, stopReason());
      break;
    }
    if (!gate.admitted) {
      gaveUp = true;
      stopAt(index, gate.reason);
      break;
    }
    const first = next;
    next += unit.length;
    const ended = Promise.all(
      unit.map(async (trial, offset) => {
        try {
          records[first + offset] = await run(trial, gate.reading);
        } catch (error) {
          threw = true;
          records[first + offset] = {
            ...scheduledRecord(trial),
            status: "inconclusive",
            reason: error instanceof Error ? error.message : String(error),
          };
        }
        onRecord(kept());
      }),
    );
    const tracked = ended.then(() => {
      running.delete(tracked);
    });
    running.add(tracked);
  }
  await Promise.all(running);
  return { records: kept(), gaveUp, threw };
}
