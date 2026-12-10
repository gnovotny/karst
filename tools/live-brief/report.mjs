/**
 * A run's `report.json`: what it holds before any trial, and how it is written while trials end
 * concurrently. No repository: the writer is given its write, which in a run is
 * `writeFileAtomically`.
 */
import { createHash, randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { countStatuses } from "./helpers.mjs";
import { hostFacts } from "./host.mjs";

/**
 * The report before any trial: what the run is, on which host, and how it is dispatched.
 * `manifestPath` is relative to the repository; `facts` are `run.mjs`'s git facts and `armFacts`
 * each arm's set, set hash and Pi version. Each arm records its `start` (`release` or `source`) and
 * `release`, the version its trials start with, which `run.mjs` sets once it is installed (null
 * until then and for a source start).
 */
export function newReport({
  runId,
  manifestPath,
  manifestBytes,
  manifest,
  facts,
  armFacts,
  selection,
  limits,
  parallel,
  start,
}) {
  return {
    schema: "karst-live-brief-report-v1",
    runId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    manifest: {
      path: manifestPath,
      sha256: createHash("sha256").update(manifestBytes).digest("hex"),
      commit: facts.manifestCommit,
      question: manifest.question,
      scoring: manifest.scoring,
      selection,
    },
    harness: { commit: facts.head, tree: facts.toolTree },
    host: hostFacts(),
    loadGate: { maxLoad: limits.maxLoad, minFreeBytes: limits.minFreeBytes },
    parallel,
    orderSeed: manifest.orderSeed ?? null,
    arms: Object.fromEntries(
      manifest.arms.map((arm) => [
        arm.id,
        {
          ref: arm.ref,
          commit: facts.armCommits[arm.id],
          ...armFacts[arm.id],
          start,
          release: null,
          ...(arm.promptMarker === undefined ? {} : { promptMarker: arm.promptMarker }),
        },
      ]),
    ),
    trials: [],
    summary: {},
  };
}

/**
 * Writes of `report` through `write(text)`, one at a time, each of the report as it is when the
 * write starts. `record(records)` is `dispatchSchedule`'s `onRecord`: it sets the trials and the
 * summary and queues a write. The first write that fails calls `onError(error)` and ends the
 * writing: a run that cannot record what it spends must stop spending. `error` is that failure.
 */
export function createReportWriter({ report, write, onError }) {
  let queue = Promise.resolve();
  let failure;
  const save = () => {
    queue = queue.then(async () => {
      if (failure !== undefined) return;
      try {
        await write(`${JSON.stringify(report, null, 2)}\n`);
      } catch (error) {
        failure = error;
        onError(error);
      }
    });
    return queue;
  };
  return {
    save,
    record(records) {
      report.trials = records;
      report.summary = countStatuses(records);
      void save();
    },
    get error() {
      return failure;
    },
  };
}

/**
 * Replaces `path` with `text` whole: the text goes to a temporary file beside it, which is then
 * renamed over it. Writing in place truncates first, so a run killed mid-write (run
 * `20261127T133616796Z-b33f75`) left a 0-byte report; a kill now leaves the last complete one, and
 * at most a stray `.tmp` file.
 */
export async function writeFileAtomically(path, text) {
  const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    await writeFile(temporary, text);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
