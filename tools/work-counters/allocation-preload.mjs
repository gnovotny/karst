import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { serviceThread } from "./service-thread.mjs";

// Opt-in, the service's threads only: its main isolate and, in `worker` boundary mode, the
// authoring Worker's; each answers a request in `allocation-<id>.<thread>.json`. Unlike a
// retained-heap profile, keep allocations collected by either GC generation: these are the
// transient sites that can cause edit pauses.
// `KARST_WORK_ALLOCATION_KEEP` narrows what a window's profile keeps:
// - `survivors`: drop what a scavenge collects and run two scavenges before the stop, so the
//   profile holds the window's allocations that reached the old generation (promoted), whether a
//   mark-compact later collected them or they are still live. A mark-compact inside the window
//   also collects dead young objects, which it keeps: read windows without one.
// - `retained`: drop what any collection collects and run two full collections before the stop:
//   the window's allocations still live after it.
const keep = process.env.KARST_WORK_ALLOCATION_KEEP ?? "all";
if (!["all", "survivors", "retained"].includes(keep))
  throw new Error(`KARST_WORK_ALLOCATION_KEEP is all, survivors or retained, not ${keep}`);
const thread = serviceThread();
if (thread !== undefined) {
  const directory = process.env.KARST_WORK_OUTPUT;
  const session = new Session();
  session.connect();
  let answered = "";
  let active = false;
  const post = (method, params = {}) =>
    new Promise((resolve, reject) =>
      session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))),
    );
  const poll = async () => {
    let request;
    try {
      request = JSON.parse(readFileSync(join(directory, "allocation-request"), "utf8"));
    } catch {
      return;
    }
    if (request.id === answered) return;
    answered = request.id;
    let result;
    try {
      if (request.action === "start" && !active) {
        await post("HeapProfiler.startSampling", {
          samplingInterval: 32768,
          includeObjectsCollectedByMajorGC: keep !== "retained",
          includeObjectsCollectedByMinorGC: keep === "all",
        });
        active = true;
        result = { id: request.id, pid: process.pid, thread, started: true };
      } else if (request.action === "stop" && active) {
        if (keep !== "all") {
          setFlagsFromString("--expose-gc");
          const gc = runInNewContext("gc");
          const type = keep === "survivors" ? "minor" : "major";
          gc({ type });
          gc({ type });
        }
        const { profile } = await post("HeapProfiler.stopSampling");
        active = false;
        result = { id: request.id, pid: process.pid, thread, keep, profile };
      } else throw new Error(`invalid allocation request ${request.action} (active=${active})`);
    } catch (error) {
      result = { id: request.id, thread, error: String(error) };
    }
    const target = join(directory, `allocation-${request.id}.${thread}.json`);
    writeFileSync(`${target}.tmp`, JSON.stringify(result));
    renameSync(`${target}.tmp`, target);
  };
  setInterval(() => void poll(), 100).unref();
}
