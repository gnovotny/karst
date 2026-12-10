import { writeFileSync } from "node:fs";
import { Session } from "node:inspector";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { join } from "node:path";
import { BroadcastChannel, isMainThread } from "node:worker_threads";
import { subscribe } from "node:diagnostics_channel";

import { serviceThread } from "./work-counters/service-thread.mjs";

// NODE_OPTIONS reaches workers and children too. Profile only the source service's threads: its
// main isolate and, in `worker` boundary mode, the authoring Worker's, each labelled `thread`. The
// main thread talks to the harness over IPC; a Worker has no IPC, so it posts on a BroadcastChannel
// that the main thread relays, and hears the harness's requests the same way.
const thread = serviceThread();
if (thread !== undefined) {
  const output = process.env.KARST_SOURCE_EDIT_PROFILE_OUTPUT;
  if (output === undefined) throw new Error("source edit profile output is missing");
  const channel = new BroadcastChannel("karst-profile-source-edit");
  channel.unref();
  const send = (message) => {
    const stamped = { ...message, thread, observedAtNs: process.hrtime.bigint().toString() };
    if (isMainThread) process.send?.(stamped);
    else channel.postMessage(stamped);
  };
  const session = new Session();
  const delayHistogram = monitorEventLoopDelay({ resolution: 20 });
  let profileState = "idle";
  let interval;
  let utilizationStart;

  subscribe("karst.installed.measurement.v1", (event) => {
    if (event?.kind === "project-delivery-milestone") send({ kind: "milestone", event });
  });

  const handle = (message) => {
    if (message?.kind === "profile-start" && profileState === "idle") {
      profileState = "starting";
      session.connect();
      session.post("Profiler.enable", (enableError) => {
        if (enableError) return send({ kind: "profile-error", error: String(enableError) });
        session.post("Profiler.setSamplingInterval", { interval: 500 }, (intervalError) => {
          if (intervalError) return send({ kind: "profile-error", error: String(intervalError) });
          session.post("Profiler.start", (startError) => {
            if (startError) return send({ kind: "profile-error", error: String(startError) });
            delayHistogram.enable();
            utilizationStart = performance.eventLoopUtilization();
            let expected = process.hrtime.bigint() + 20_000_000n;
            interval = setInterval(() => {
              const observed = process.hrtime.bigint();
              const delayNs = observed - expected;
              if (delayNs > 100_000_000n) {
                send({
                  kind: "loop-delay",
                  expectedAtNs: expected.toString(),
                  delayMs: Number(delayNs) / 1e6,
                });
              }
              expected = observed + 20_000_000n;
            }, 20);
            interval.unref();
            profileState = "recording";
            send({ kind: "profile-started" });
          });
        });
      });
    } else if (message?.kind === "profile-stop" && profileState === "recording") {
      profileState = "stopping";
      clearInterval(interval);
      delayHistogram.disable();
      const utilization = performance.eventLoopUtilization(utilizationStart);
      const loop = {
        maxMs: delayHistogram.max / 1e6,
        p99Ms: delayHistogram.percentile(99) / 1e6,
        meanMs: delayHistogram.mean / 1e6,
        utilization,
      };
      session.post("Profiler.stop", (error, result) => {
        if (error || result?.profile === undefined) {
          send({ kind: "profile-error", error: String(error ?? "CPU profile is absent") });
          return;
        }
        const file = join(output, `edit.${thread}.cpuprofile`);
        writeFileSync(file, JSON.stringify(result.profile));
        session.disconnect();
        profileState = "stopped";
        send({
          kind: "profile-stopped",
          file,
          loop,
          profileStartTimeUs: result.profile.startTime,
          profileEndTimeUs: result.profile.endTime,
        });
      });
    }
  };

  if (isMainThread) {
    // A Worker's messages reach the harness through this thread; the harness's reach every Worker.
    channel.onmessage = ({ data }) => process.send?.(data);
    process.on("message", (message) => {
      channel.postMessage(message);
      handle(message);
    });
  } else channel.onmessage = ({ data }) => handle(data);

  send({ kind: "profile-ready", pid: process.pid });
}
