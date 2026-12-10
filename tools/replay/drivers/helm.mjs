/**
 * The `helm` driver (D2, the default): the scenario's turns through the product's replay mode in a
 * headless Chrome tab on the shell (karstbox replays D20). The project holds the replay file with
 * the run's flags as options, so the service serves `karst-replay` from the replay core; Helm opens
 * the replay chat, and each prompt goes out by replay mode's Send. README.md in this folder, "The
 * helm driver", states what it does and what each row holds.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";

import { chromium, pause } from "../../work-counters/live-common.mjs";
import { readConversation } from "../finished-run.mjs";
import { startService, writeProject } from "../project.mjs";
import { writeReplayFiles } from "../../../scripts/spawn.mjs";
import { callDifferences } from "../../../packages/chat/src/replay.ts";
import {
  scriptedCallIds,
  servePlan,
  unservable,
} from "../../../packages/project-service/src/replay-responses.ts";
import { comparedScenario } from "../scenario.mjs";
import { within } from "./common.mjs";
import {
  LOOPBACK_MODEL,
  buildRows,
  deliveryBody,
  issuedCalls,
  servedTurn,
} from "./helm-report.mjs";

const START_DEADLINE_MS = 900_000;
const PAGE_DEADLINE_MS = 240_000;
const COMMAND_DEADLINE_MS = 60_000;
/** A turn's deadline: this plus twice the time its messages stream. */
const TURN_BASE_DEADLINE_MS = 600_000;
/** How often the service's CPU time and the load are sampled while a turn runs. */
const SAMPLE_MS = 10;
/** How long a `--page stall` runs before its call is released, so the stall starts first. */
const STALL_LEAD_MS = 100;
/** The replay log, project-relative (`REPLAY_LOG_PATH`, `project-service/src/replay-route.ts`). */
const REPLAY_LOG = ".karst/logs/replay.ndjson";
/** The replay control route (`PROJECT_REPLAY_PATH`, `@karst/chat/replay`). */
const REPLAY_CONTROL = "/__karst/project/replay";
/** The step a Helm stop notice names (`replayAnswerNotice`, `replayStopNotice`), if any. */
export const noticeStep = (notice) => /^Replay stopped: step (\S+) \(/u.exec(notice ?? "")?.[1];

/** How long a headed window keeps its service at most; then the watcher stops the service. */
const HEADED_KEEP_S = 86_400;

/**
 * The system Chrome (`google-chrome` on the PATH), started detached and maximized on its own
 * profile under `profile` with a DevTools port, as a person starts it: it outlives this process,
 * so its window stays open after the run. Resolves `{pid, endpoint}` once the port is written.
 */
async function launchHeadedChrome(profile) {
  const child = spawn(
    "google-chrome",
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--start-maximized",
      "about:blank",
    ],
    { detached: true, stdio: "ignore" },
  );
  let failed;
  child.once("error", (failure) => {
    failed = failure;
  });
  child.unref();
  const portFile = join(profile, "DevToolsActivePort");
  const deadline = Date.now() + COMMAND_DEADLINE_MS;
  while (!existsSync(portFile)) {
    if (failed !== undefined)
      throw new Error(`--headed: google-chrome did not start: ${String(failed.message)}`);
    if (child.exitCode !== null)
      throw new Error(`--headed: google-chrome exited (${String(child.exitCode)})`);
    if (Date.now() > deadline) throw new Error("--headed: google-chrome wrote no DevTools port");
    await pause(100);
  }
  const [port] = readFileSync(portFile, "utf8").split("\n");
  return { pid: child.pid, endpoint: `http://127.0.0.1:${port}` };
}

/**
 * A detached watcher that outlives this process: once the window's Chrome `chrome` exits, or after
 * `HEADED_KEEP_S`, it stops the kept service's process group `service` (SIGINT, then SIGKILL after
 * 30 s), as `stop()` would.
 */
function stopWhenClosed(chrome, service) {
  const script = [
    `end=$(( $(date +%s) + ${String(HEADED_KEEP_S)} ))`,
    `while kill -0 ${String(chrome)} 2>/dev/null && [ "$(date +%s)" -lt "$end" ]; do sleep 2; done`,
    `kill -INT ${String(service)} 2>/dev/null`,
    `i=0; while kill -0 ${String(service)} 2>/dev/null && [ "$i" -lt 30 ]; do sleep 1; i=$((i+1)); done`,
    `kill -KILL -- -${String(service)} 2>/dev/null`,
  ].join("\n");
  spawn("sh", ["-c", script], { detached: true, stdio: "ignore" }).unref();
}

/** Why `--page hidden` fails a run whose tab stayed visible. */
const HIDDEN_REFUSAL =
  "--page hidden: the tab stayed visible; headless Chrome keeps a background tab visible, and a really hidden tab needs Chrome started as a person starts it with the driver detached, which this tool does not do";
/** Ambient variables that could carry a provider credential; none reaches the service. */
const CREDENTIAL = /(_API_KEY|_KEY$|_TOKEN|_AUTH|^AWS_|^ANTHROPIC_|^OPENAI_|^GOOGLE_|^PI_)/u;
/**
 * The embedded panel, inside the root's fence-exempt wrapper (`helm-root.tsx`): hidden at load
 * since the dock, its attributes still carry the link and attachment of the binding the dock shares.
 */
const PANEL = "[data-helm] > [data-helm-root] > [data-helm-panel]";
/** Replay mode's composer: the first visible one (the dock's card while Studio is closed). */
const REPLAY_COMPOSER = "[data-helm-replay]:visible";

/**
 * Throws, before anything starts, for a scenario this driver cannot serve (`unservable`): a
 * `fixedBytes` call, a `$result` reference, or a `$text` reference to a call of its own message or
 * a dropped one, in a call not in `dropped`; the `agent` driver takes the first two.
 */
export function check(scenario, dropped = new Set()) {
  const refused = unservable(scenario, dropped);
  if (refused.length > 0)
    throw new Error(
      `the helm driver cannot serve ${refused.map(({ id, reason }) => `${id} (${reason})`).join(", ")}; run it with --driver agent`,
    );
}

/**
 * CPU time (ms) of a process and its descendants, from /proc: each live process's user and system
 * time and its waited-for children's (`cutime`, `cstime`), so a child that exited still counts.
 */
function cpuTreeMs(rootPid) {
  const ticks = 100;
  let total = 0;
  const seen = new Set();
  const visit = (pid) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    try {
      const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
      // After the command's closing parenthesis: field 3 (state) is index 0.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const own = [11, 12, 13, 14].reduce((sum, index) => sum + Number(fields[index]), 0);
      total += (own * 1000) / ticks;
      for (const child of readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, "utf8")
        .trim()
        .split(" ")
        .filter(Boolean))
        visit(Number(child));
    } catch {
      // The process exited.
    }
  };
  visit(rootPid);
  return Math.round(total);
}

/**
 * The page's init script: it wraps the conversation stream's fetch (the shell's stream carrier,
 * `PAGE_STREAM_FETCH` of `@karst/chat`, and `fetch` for a page without one), reads a copy of each
 * `/__karst/conversations/events` response, and hands `__replayStream` one row per record the
 * driver waits on: `agent_start` and `agent_settled` events, `continuation` and `ended` actions,
 * snapshots, and each history status's served revision. The page reads its own copy unchanged.
 * It also reports each preview paint as `preview-applied` with the page's route and its mount's
 * text: the browser shell sets the mount's `data-source-status` to `streaming/unsaved` after
 * every applied preview (`preview-controller.ts`). Times are `Date.now()`, the clock the driver
 * stamps the page's requests with.
 */
export const STREAM_INIT = `(() => {
  const report = (row) => { try { globalThis.__replayStream({ ...row, atMs: Date.now() }); } catch {} };
  const describe = (event, frame) => {
    if (event === "history") {
      const status = frame.status ?? frame;
      const served = status?.served;
      return served ? { kind: "history", record: served.selector?.acceptedRecordId, cursor: served.promotionCursor } : null;
    }
    const base = { kind: frame.kind, conversationId: frame.conversationId, key: frame.conversationId + "|" + frame.incarnation + "|" + frame.seq };
    if (frame.kind === "snapshot") return { ...base, connection: frame.state?.connection };
    if (frame.kind === "event" && (frame.event?.type === "agent_start" || frame.event?.type === "agent_settled"))
      return { ...base, type: frame.event.type };
    if (frame.kind === "action" && (frame.action?.type === "continuation" || frame.action?.type === "ended"))
      return { ...base, type: frame.action.type, outcome: frame.action.outcome };
    return null;
  };
  const watch = (response) => {
    if (!response.body) return response;
    const [mine, theirs] = response.body.tee();
    (async () => {
      const reader = mine.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffered += value;
        for (let end = buffered.indexOf("\\n\\n"); end !== -1; end = buffered.indexOf("\\n\\n")) {
          const lines = buffered.slice(0, end).split("\\n");
          buffered = buffered.slice(end + 2);
          const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
          const data = lines.find((line) => line.startsWith("data: "))?.slice(6);
          if (data === undefined) continue;
          try { const row = describe(event, JSON.parse(data)); if (row) report(row); } catch {}
        }
      }
    })().catch(() => {});
    return new Response(theirs, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  const isEvents = (input) => String(input instanceof Request ? input.url : input).includes("/__karst/conversations/events");
  const wrap = (fetcher) => async function (input, init) {
    const response = await fetcher.apply(this, arguments);
    return isEvents(input) ? watch(response) : response;
  };
  globalThis.fetch = wrap(globalThis.fetch);
  const key = Symbol.for("karst.page-stream-fetch.v1");
  let carrier;
  Object.defineProperty(globalThis, key, {
    configurable: true,
    get: () => carrier,
    set: (value) => { carrier = typeof value === "function" ? wrap(value) : value; },
  });
  new MutationObserver((records) => {
    for (const { target } of records)
      if (target.getAttribute("data-source-status") === "streaming/unsaved")
        report({ kind: "preview-applied", route: location.pathname, text: (target.textContent ?? "").replace(/\\s+/g, " ").trim().slice(0, 600) });
  }).observe(document, { subtree: true, attributeFilter: ["data-source-status"] });
})();`;

/**
 * The page's seeded `Math.random`, an init script for seed `seed` (an unsigned 32-bit integer):
 * mulberry32, installed in every document before any of its scripts run, so an app that draws
 * random numbers draws the same ones in every run. Each document (a reload, a navigation, a frame)
 * starts again from `seed`: when a reload comes depends on timing, so a sequence continued across
 * documents would hand the new document draws that depend on how many the old one made. Workers
 * keep the native one (init scripts reach documents only), as does `crypto`.
 */
export const seededRandomInit = (seed) => `(() => {
  let state = ${String(seed >>> 0)} | 0;
  Math.random = function random() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();`;

/**
 * The init scripts every document of the run's browser context gets, in order: the seeded
 * `Math.random` unless `options.randomSeed` is null (`--random-seed off`), then `STREAM_INIT`.
 */
export const pageInitScripts = (options) => [
  ...(typeof options.randomSeed === "number" ? [seededRandomInit(options.randomSeed)] : []),
  STREAM_INIT,
];

/** Blocks the page's main thread for `ms`; returns when it started and ended, epoch ms. */
const STALL = (ms) => {
  const startMs = Date.now();
  const end = performance.now() + ms;
  while (performance.now() < end);
  return { startMs, endMs: Date.now() };
};

/** Each scenario call by id, with its place and the ids the provider issues for it. */
export function placesOf(scenario) {
  const places = new Map();
  scenario.turns.forEach((turn, turnIndex) =>
    turn.messages.forEach((message, messageIndex) =>
      (message.calls ?? []).forEach((call, callIndex) =>
        places.set(call.id, {
          call,
          turn: turnIndex + 1,
          message: messageIndex + 1,
          ...scriptedCallIds(turnIndex + 1, messageIndex + 1, callIndex + 1),
        }),
      ),
    ),
  );
  return places;
}

/** The continuation turns that follow scenario turn `index` (0-based), which the service sends. */
export function scriptedContinuations(scenario, index) {
  const found = [];
  for (const turn of scenario.turns.slice(index + 1)) {
    if (turn.kind !== "continuation") break;
    found.push(turn);
  }
  return found;
}

/**
 * The replay core's last stop reason in the service's log `text`: its `replay: <why>; the replay
 * stops` line without the prefix, or undefined.
 */
export function replayStopLine(text) {
  const lines = text.split("\n").filter((line) => line.includes("; the replay stops"));
  const last = lines.at(-1);
  if (last === undefined) return undefined;
  const at = last.indexOf("replay: ");
  return at === -1 ? last.trim() : last.slice(at + "replay: ".length).trim();
}

/** How long a turn that an idle snapshot settled waits for a continuation decision. */
export const SNAPSHOT_QUIET_MS = 2_000;

/**
 * Whether a turn has settled as Helm settles it, from `rows`, the conversation's typed stream rows
 * (`agent_start`, `agent_settled`, `continuation`, `ended`, and snapshots with their `connection`),
 * read from index `from` (the first row after the prompt). Rows before the turn's own `agent_start`
 * are not the turn's. Then the turn needs its `agent_settled` and the `continuation` decision Helm
 * publishes behind every settle; a `starting` decision runs a continuation, which ends at its own
 * settle and decision or at a `not-started` one. A continuation counts once it starts. A page that reloads mid-turn gets a snapshot in
 * place of the records it missed: `running` is a started turn (after a settle, a continuation),
 * `idle` after a start is a settle whose decision may be lost, so the turn settles once
 * `SNAPSHOT_QUIET_MS` pass after it (by `now`) with no later row. Returns `{continuations}` once
 * settled, undefined before; throws when Pi exited (`ended`, or a snapshot's `connection`).
 */
export function turnSettled(rows, from, now = Date.now()) {
  let state = "start";
  let continuations = 0;
  let quietSince;
  for (const row of rows.slice(from)) {
    if (row.type === "ended" || (row.kind === "snapshot" && row.connection === "ended"))
      throw new Error("Pi exited during the turn");
    quietSince = undefined;
    // A continuation counts at its start: `starting` then `not-started` (a refused or failed
    // round) is none.
    const after = state === "decide" || state === "quiet" || state === "starting";
    if (row.kind === "snapshot") {
      if (row.connection === "running") {
        if (after) continuations += 1;
        state = "settle";
      } else if (row.connection === "idle" && state !== "start") {
        state = "quiet";
        quietSince = row.atMs;
      }
    } else if (state === "start") {
      if (row.type === "agent_start") state = "settle";
    } else if (row.type === "agent_start") {
      // The started continuation, or a start after a settle whose decision the reload lost.
      if (after) {
        continuations += 1;
        state = "settle";
      }
    } else if (row.type === "agent_settled") {
      if (state === "settle") state = "decide";
    } else if (row.type === "continuation") {
      if (state === "starting") {
        if (row.outcome === "not-started") return { continuations };
      } else if (state === "decide" || state === "quiet") {
        if (row.outcome === "starting") state = "starting";
        else return { continuations };
      }
    }
  }
  if (state === "quiet" && quietSince !== undefined && now - quietSince >= SNAPSHOT_QUIET_MS)
    return { continuations };
  return undefined;
}

/**
 * The first call, in scenario order, whose result in the replay's conversation differs from the
 * recording (`callDifferences`), as Helm's replay mode finds it (`replayResults`): where a `--stop-on-divergence` run
 * stopped. `results` is `issuedCalls` of the conversation file; undefined when none differs.
 */
export function firstDiffering(places, results) {
  for (const [id, { call, callId }] of places) {
    const result = results.get(callId)?.result;
    if (
      result !== undefined &&
      callDifferences(call, result.recorded, result.structured).length > 0
    )
      return id;
  }
  return undefined;
}

export { servedTurn };

/**
 * The replay log of `project` (`REPLAY_LOG`): `requests`, the core's row per answered request in
 * request order, `holds`, a row as each hold started, and `apps`, a row per app write as it ran.
 * A line still being written is skipped.
 */
export function readReplayLog(project) {
  const requests = [];
  const holds = [];
  const apps = [];
  let text = "";
  try {
    text = readFileSync(join(project, REPLAY_LOG), "utf8");
  } catch {
    // No request yet.
  }
  for (const line of text.split("\n")) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    (row.app !== undefined ? apps : row.held === undefined ? requests : holds).push(row);
  }
  requests.sort((a, b) => a.number - b.number);
  return { requests, holds, apps };
}

/**
 * The service's CPU time at `at` from `samples` (`{at, cpu, load}` in time order), linear between
 * the samples around it, and the load of the last sample at or before it; the nearest end sample
 * outside them. Undefined with no sample.
 */
export function sampledAt(samples, at) {
  const after = samples.findIndex((sample) => sample.at > at);
  if (after === 0) return samples[0];
  if (after === -1) return samples.at(-1);
  const [from, to] = [samples[after - 1], samples[after]];
  const cpu = from.cpu + ((to.cpu - from.cpu) * (at - from.at)) / (to.at - from.at);
  return { at, cpu: Math.round(cpu), load: from.load };
}

/**
 * Where `--stop-on-divergence` stops for a call left out as unreplayable (`plan.omitted`), as Pi
 * would have run it: `{id}`, the first omitted call in scenario order, and `before`, the last served
 * call before it, which the replay serves last (`until`). Undefined when nothing is omitted or the
 * `--until` call `untilId` comes first; `before` is undefined when no call is served before it.
 */
export function omittedStop(places, plan, untilId) {
  const omitted = new Set(plan.omitted.map(({ id }) => id));
  const served = new Set(
    plan.turns.flatMap((turn) =>
      turn.messages.flatMap((message) => message.calls.map(({ id }) => id)),
    ),
  );
  let before;
  for (const id of places.keys()) {
    if (id === untilId) return undefined;
    if (omitted.has(id)) return { id, ...(before === undefined ? {} : { before }) };
    if (served.has(id)) before = id;
  }
  return undefined;
}

/**
 * The replay file's options for a run's flags (karstbox replays D20): `--drop` as `dropped`, so no
 * call id shifts; `until` (`--until`, or where `omittedStop` stops); a `--page stall` call as
 * `holdBefore`; `--stop-on-divergence` as `onDivergence: stop`, else `continue` (D22); the pace
 * flags, the speed always (default 1).
 */
export function replayOptions(options, until = options.untilId) {
  const dropped = [...(options.dropped ?? [])];
  const stall = options.page?.stall;
  return {
    onDivergence: options.stopOnDivergence === true ? "stop" : "continue",
    ...(dropped.length === 0 ? {} : { dropped }),
    ...(until === undefined ? {} : { until }),
    ...(stall === undefined ? {} : { holdBefore: [stall.id] }),
    ...(options.chunkBytes === undefined ? {} : { chunkBytes: options.chunkBytes }),
    ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
    speed: options.speed ?? 1,
  };
}

/** The page's project client id, once the shell consumed its bootstrap (`HELM_CLIENT_ATTRIBUTE`). */
const READ_CLIENT = () => document.documentElement.getAttribute("data-project-client");

/**
 * Runs the scenario in `output` (an empty folder) and resolves with `{rows, measured, stopped?,
 * error?, head}`: one row per scenario call (README, "The helm driver"), each call's text blocks or
 * null in `measured`, and `head`, the report's helm fields (`conversation`, `pace`, `randomSeed`,
 * `turns`, `provider`, `journal`, `console`, `page`, `notice` when Helm showed a stop, `until` when
 * reached, `kept`). A failure after the start (a timeout, a lost page) ends the run with `error` and
 * what it reached, as does a message of any model but the replay one in the replay's conversation.
 */
export async function drive({ scenario, output, options }) {
  const dropped = options.dropped ?? new Set();
  const conditions = options.page ?? {};
  const project = join(output, "project");
  const agentDir = join(output, "pi-agent");
  const shots = (name) => join(output, `${name}.png`);
  const log = (text) =>
    process.stderr.write(`[${new Date().toISOString().slice(11, 23)}] replay: ${text}\n`);

  // What the run observes, kept raw under `output`.
  const frames = [];
  const requests = [];
  // Reads of failed `/_server` bodies, settled before `requests.jsonl` is written.
  const serverBodies = [];
  const consoleLines = [];
  const turns = [];
  /** The service's CPU time and the 1-minute load, every `SAMPLE_MS` while a turn runs. */
  const samples = [];
  let sampler;
  let service;
  let browser;
  let page;
  let conversationId;
  let notice;
  let error;
  let finalCpu;
  let kept;
  /** The page's CDP session while `--cpu-profile` profiles the page. */
  let pageProfiler;
  let running = true;
  /** The headed window's Chrome: `{pid, endpoint}`, started detached so it outlives the run. */
  let headed;
  /** The page condition as the report records it; a stall gains its times when it runs. */
  const pageState = {
    ...(conditions.cpu === undefined ? {} : { cpu: conditions.cpu }),
    ...(conditions.stall === undefined ? {} : { stall: { ...conditions.stall } }),
  };
  /** The stall in progress; the run awaits it before closing the page. */
  let stalling = Promise.resolve();
  /** The stall's watch on the replay log; the run awaits it before closing the page. */
  let watching = Promise.resolve();
  // Compared with retired codes marked, as Helm's view marks them; the replay file keeps `scenario`.
  const compared = await comparedScenario(scenario);
  const places = placesOf(compared);
  const plan = servePlan(scenario, dropped);
  const omitted = options.stopOnDivergence ? omittedStop(places, plan, options.untilId) : undefined;
  /** Whether a turn runs: the sampler samples only then. */
  let inTurn = false;

  /** Polls `predicate` until it holds; past `deadline` saves a screenshot and throws naming `what`. */
  async function until(what, predicate, deadline) {
    for (;;) {
      const value = await predicate();
      if (value) return value;
      if (Date.now() > deadline) {
        const shot = shots(`timeout-${what.replaceAll(/[^a-z0-9]+/giu, "-").slice(0, 60)}`);
        await page?.screenshot({ path: shot }).catch(() => undefined);
        throw new Error(`timed out waiting for ${what}; screenshot ${shot}`);
      }
      await pause(50);
    }
  }

  const ours = () => frames.filter((frame) => frame.conversationId === conversationId);
  const typed = () => ours().filter((row) => row.type !== undefined || row.kind === "snapshot");

  /**
   * A control command from this process for the page's client (`REPLAY_CONTROL`), for the replay
   * served now (the view's `loadId`).
   */
  async function control(clientId, command) {
    const origin = `http://127.0.0.1:${String(service.port)}`;
    const headers = { "x-karst-project-client": clientId, origin };
    const view = await fetch(`${origin}${REPLAY_CONTROL}`, { headers });
    if (view.status !== 200)
      throw new Error(`the replay control answered ${String(view.status)} ${await view.text()}`);
    const { loadId } = await view.json();
    const response = await fetch(`${origin}${REPLAY_CONTROL}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ ...command, loadId }),
    });
    if (response.status !== 200)
      throw new Error(
        `the replay control refused ${JSON.stringify(command)}: ${String(response.status)} ${await response.text()}`,
      );
  }

  /**
   * Opens `route` on the shell and waits until Helm is linked and replay mode's composer shows. A
   * service with no replay (its control answers 404) fails at once.
   */
  async function openPage(route) {
    await page.goto(`http://127.0.0.1:${String(service.port)}${route}`, {
      timeout: PAGE_DEADLINE_MS,
    });
    await page.waitForFunction(
      (at) => document.querySelector(at)?.getAttribute("data-link") === "open",
      PANEL,
      { timeout: PAGE_DEADLINE_MS },
    );
    const clientId = await page.evaluate(READ_CLIENT);
    const answer = await page.evaluate(
      async ({ path, id }) => {
        const response = await fetch(path, { headers: { "x-karst-project-client": id } });
        return { status: response.status, text: (await response.text()).slice(0, 200) };
      },
      { path: REPLAY_CONTROL, id: clientId },
    );
    if (answer.status !== 200)
      throw Object.assign(
        new Error(
          `the service serves no replay: its control answered ${String(answer.status)} ${answer.text}. The service refused the replay file (its fault is in service.log once Pi posts to the replay route), or it is a release from before the replay product path`,
        ),
        { line: true },
      );
    await page.locator(REPLAY_COMPOSER).first().waitFor({ timeout: PAGE_DEADLINE_MS });
  }

  /** Waits until Helm's page selection is `conversationId`, attached to this page. */
  async function attached() {
    await page.waitForFunction(
      ({ at, id }) =>
        document.querySelector(at)?.getAttribute("data-attachment") === "browser" &&
        globalThis[Symbol.for("karst.helm.page-selection.v1")]?.current() === id,
      { at: PANEL, id: conversationId },
      { timeout: PAGE_DEADLINE_MS },
    );
  }

  /**
   * Replay mode's Play, once it shows `prompt` as the next one, with Autoplay turned off. An
   * expanded dock card (a question that waited expands it, and a later turn keeps it) rests the
   * composer with its Autoplay row off screen: the dock collapses first, as a person's Collapse.
   */
  async function sendPrompt(prompt, number) {
    const collapse = page.locator('[data-helm-dock-action="collapse"]:visible');
    if ((await collapse.count()) > 0)
      await collapse.first().click({ timeout: COMMAND_DEADLINE_MS });
    const composer = page.locator(REPLAY_COMPOSER).first();
    await composer
      .locator('[data-helm-action="replay-autoplay"] input')
      .setChecked(false, { force: true, timeout: COMMAND_DEADLINE_MS });
    const shown = await composer
      .locator("[data-helm-replay-prompt]")
      .textContent({ timeout: COMMAND_DEADLINE_MS });
    if (shown !== prompt)
      throw new Error(
        `replay mode shows ${JSON.stringify(shown)} as the next prompt, not turn ${String(number)}'s`,
      );
    await composer
      .locator('[data-helm-action="replay-play"]')
      .click({ timeout: COMMAND_DEADLINE_MS });
  }

  /**
   * With Autoplay off (`sendPrompt`) replay mode holds at each question a turn opens; during the
   * turn, Play answers a held one from its recording, as a person would press it.
   */
  async function watchHolds() {
    while (running && inTurn) {
      const composer = page.locator(`${REPLAY_COMPOSER}[data-helm-replay-held]`).first();
      if ((await composer.count().catch(() => 0)) > 0) {
        log("Play: the replay holds at a question");
        await composer
          .locator('[data-helm-action="replay-play"]')
          .click({ timeout: COMMAND_DEADLINE_MS })
          .catch(() => undefined);
        await pause(500);
        continue;
      }
      await pause(100);
    }
  }

  /**
   * `--page stall`: once the replay log shows the stall call held (`holdBefore`), blocks the page's
   * main thread for its ms and, `STALL_LEAD_MS` into the stall, releases the call, so its arguments
   * stream while the page is stalled.
   */
  async function watchStall(stall) {
    while (running) {
      if (
        readReplayLog(project).holds.some(
          ({ held }) => held.kind === "call" && held.id === stall.id,
        )
      ) {
        const clientId = await page.evaluate(READ_CLIENT);
        stall.requestedAt = Date.now();
        log(`stalling the page for ${String(stall.ms)} ms at ${stall.id}`);
        stalling = page
          .evaluate(STALL, stall.ms)
          .then((times) => Object.assign(stall, times))
          .catch((failure) => {
            stall.error = String(failure?.message ?? failure);
          });
        await pause(STALL_LEAD_MS);
        await control(clientId, { release: stall.id });
        return;
      }
      await pause(50);
    }
  }

  const streamMs = (turn) =>
    turn.messages.reduce((sum, message) => {
      if (options.intervalMs === undefined) return sum + (message.ms ?? 0) / (options.speed ?? 1);
      const bytes = (message.calls ?? []).reduce(
        (total, call) => total + JSON.stringify(call.arguments ?? {}).length,
        0,
      );
      return sum + Math.ceil(bytes / options.chunkBytes) * options.intervalMs;
    }, 0);

  try {
    // An empty Pi directory: no saved credential or model of this machine reaches the service.
    await fs.mkdir(agentDir);
    await writeProject(project, scenario.start, options);
    await writeReplayFiles(
      project,
      scenario,
      replayOptions(options, omitted?.before ?? options.untilId),
    );
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !CREDENTIAL.test(name))),
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
    };
    service = await startService(project, {
      logPath: join(output, "service.log"),
      env,
      service: options.service,
      watch: options.watch,
      ...(options.profile === undefined ? {} : { profile: { ...options.profile, output } }),
    });
    sampler = setInterval(() => {
      if (inTurn)
        samples.push({
          at: Date.now(),
          cpu: cpuTreeMs(service.pid),
          load: Number(loadavg()[0].toFixed(2)),
        });
    }, SAMPLE_MS);
    await service.served(START_DEADLINE_MS);
    log(`served on port ${String(service.port)}`);

    let context;
    if (options.headed === true) {
      headed = await launchHeadedChrome(join(output, "chrome-profile"));
      browser = await chromium.connectOverCDP(headed.endpoint);
      // The default context: it outlives the connection, and its page takes the window's size.
      context = browser.contexts()[0];
    } else {
      browser = await chromium.launch({
        channel: "chrome",
        headless: true,
        args: ["--no-sandbox"],
      });
      context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
    }
    const keys = new Set();
    await context.exposeBinding("__replayStream", (_source, row) => {
      if (row.key !== undefined && row.kind !== "snapshot") {
        if (keys.has(row.key)) return;
        keys.add(row.key);
      }
      frames.push(row);
    });
    for (const content of pageInitScripts(options)) await context.addInitScript({ content });
    const blank = context.pages();
    page = await context.newPage();
    for (const other of blank) await other.close().catch(() => undefined);
    const cdp = await context.newCDPSession(page);
    if (conditions.cpu !== undefined)
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: conditions.cpu });
    if (options.profile?.cpu === true) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
      await cdp.send("Profiler.start");
      pageProfiler = cdp;
      // The page's scripts beside its profile, so a minified frame can be read back to its source.
      await fs.mkdir(join(output, "cpu", "scripts"), { recursive: true });
      page.on("response", (response) => {
        if (response.request().resourceType() !== "script") return;
        const name = new URL(response.url()).pathname.replace(/^\/+/u, "").replaceAll("/", "_");
        void response
          .body()
          .then((body) => fs.writeFile(join(output, "cpu", "scripts", name), body))
          .catch(() => undefined);
      });
    }
    const started = new Map();
    page.on("request", (request) => {
      const url = new URL(request.url());
      const row = {
        method: request.method(),
        path: `${url.pathname}${url.search}`.slice(0, 200),
        atMs: Date.now(),
        type: request.resourceType(),
      };
      // The whole body is parsed; only the fields the delivery times read are kept.
      if (request.method() === "POST" && /client-state|render-report/u.test(url.pathname)) {
        const body = deliveryBody(request.postData() ?? "");
        if (body !== undefined) row.body = body;
      }
      started.set(request, row);
      requests.push(row);
    });
    const finish = (request, failed) => {
      const row = started.get(request);
      if (row === undefined) return;
      started.delete(request);
      row.endMs = Date.now();
      if (failed) row.failed = request.failure()?.errorText ?? "failed";
    };
    page.on("requestfinished", (request) => finish(request, false));
    page.on("requestfailed", (request) => finish(request, true));
    page.on("response", (response) => {
      const row = started.get(response.request());
      if (row === undefined) return;
      row.status = response.status();
      // A failed `/_server` answer's codes: a native query writes no journal row, so its refusal
      // shows only here (`no-journal`).
      if (row.status >= 400 && row.path.startsWith("/_server"))
        serverBodies.push(
          response.text().then(
            (text) => {
              const codes = [...new Set(text.match(/KST_[A-Z0-9_]+/gu) ?? [])];
              if (codes.length > 0) row.codes = codes;
            },
            () => undefined,
          ),
        );
    });
    page.on("console", (message) =>
      consoleLines.push({
        atMs: Date.now(),
        type: message.type(),
        text: message.text().slice(0, 600),
      }),
    );
    page.on("pageerror", (failure) =>
      consoleLines.push({
        atMs: Date.now(),
        type: "pageerror",
        text: String(failure.message).slice(0, 600),
      }),
    );

    await openPage(scenario.turns[0].route ?? "/");
    // Helm opens the replay chat itself (replay mode): created, started and on `karst-replay`.
    conversationId = await within(
      page
        .waitForFunction(
          () => globalThis[Symbol.for("karst.helm.page-selection.v1")]?.current() ?? null,
          undefined,
          { timeout: COMMAND_DEADLINE_MS },
        )
        .then((handle) => handle.jsonValue()),
      COMMAND_DEADLINE_MS,
      "Helm opening the replay chat",
    );
    await attached();
    await until(
      "the page's conversation stream (its snapshot)",
      () => ours().some((row) => row.kind === "snapshot"),
      Date.now() + COMMAND_DEADLINE_MS,
    );
    log(`conversation ${conversationId} started`);
    if (pageState.stall !== undefined)
      watching = watchStall(pageState.stall).catch((failure) => {
        pageState.stall.error = String(failure?.message ?? failure);
      });
    if (conditions.hidden) {
      // A second tab in front; Playwright emulates focus on every page, which keeps it visible.
      pageState.hidden = await within(
        (async () => {
          await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
          const other = await context.newPage();
          await other.goto("about:blank");
          await other.bringToFront();
          await pause(300);
          return page.evaluate(() => document.visibilityState);
        })(),
        COMMAND_DEADLINE_MS,
        "hiding the page",
      );
      log(`page hidden: visibilityState ${pageState.hidden}`);
      // The run reports no condition it did not create.
      if (pageState.hidden !== "hidden")
        throw Object.assign(new Error(HIDDEN_REFUSAL), { line: true });
    }

    // An unreplayable call before any served one (`omittedStop`): the run stops before it starts.
    // The person's turns only: the service sends each scripted continuation turn after its turn.
    const turnsToSend = omitted !== undefined && omitted.before === undefined ? [] : scenario.turns;
    for (const [index, turn] of turnsToSend.entries()) {
      if (turn.kind === "continuation") continue;
      const number = index + 1;
      const continued = scriptedContinuations(scenario, index);
      if (turn.route !== undefined && new URL(page.url()).pathname !== turn.route) {
        await openPage(turn.route);
        await attached();
      }
      const deadline =
        Date.now() +
        TURN_BASE_DEADLINE_MS * (1 + continued.length) +
        2 * [turn, ...continued].reduce((sum, each) => sum + streamMs(each), 0);
      const from = typed().length;
      const row = {
        turn: number,
        prompt: turn.prompt,
        ...(turn.route === undefined ? {} : { route: turn.route }),
        sentAt: Date.now(),
        load: Number(loadavg()[0].toFixed(2)),
        cpuAtStart: cpuTreeMs(service.pid),
      };
      turns.push(row);
      samples.push({ at: row.sentAt, cpu: row.cpuAtStart, load: row.load });
      inTurn = true;
      log(`turn ${String(number)}: sending (load ${String(row.load)})`);
      await sendPrompt(turn.prompt, number);
      const holds = watchHolds();
      await until(
        `turn ${String(number)}'s agent_start after Send`,
        () =>
          typed()
            .slice(from)
            .some((frame) => frame.type === "agent_start"),
        Date.now() + COMMAND_DEADLINE_MS * 2,
      );
      const settled = await until(
        `turn ${String(number)} to settle (agent_start, agent_settled, Helm's continuation decision)`,
        () => turnSettled(typed(), from),
        deadline,
      );
      row.continuations = settled.continuations;
      row.settledAt = Date.now();
      row.cpuAtEnd = cpuTreeMs(service.pid);
      inTurn = false;
      await holds;
      samples.push({
        at: row.settledAt,
        cpu: row.cpuAtEnd,
        load: Number(loadavg()[0].toFixed(2)),
      });
      log(`turn ${String(number)}: settled after ${String(row.settledAt - row.sentAt)} ms`);
      await page.screenshot({ path: shots(`after-turn-${String(number)}`) }).catch(() => undefined);
      // A stopped replay (Helm's stop at a divergence, `--until`) sends no later prompt.
      const shown = page.locator("[data-helm-replay-stopped]:visible").first();
      if ((await shown.count()) > 0) {
        notice = (await shown.textContent())?.trim();
        log(`Helm shows: ${String(notice)}`);
      }
      if (
        notice !== undefined ||
        readReplayLog(project).requests.some((request) => request.stopped)
      )
        break;
      // A scripted continuation that did not come: the turn before it did not end as recorded, or
      // the service could not start it. The replay core logs why it stopped to the service's log.
      if (settled.continuations < continued.length) {
        const why = replayStopLine(
          await fs.readFile(join(output, "service.log"), "utf8").catch(() => ""),
        );
        throw Object.assign(
          new Error(
            `turn ${String(number)} settled after ${String(settled.continuations)} of its ${String(continued.length)} scripted continuation turns: ${why ?? "Karst sent no more, and the replay core logged no reason (service.log)"}`,
          ),
          { line: true },
        );
      }
    }
  } catch (failure) {
    error = failure?.line === true ? failure.message : String(failure?.stack ?? failure);
    log(`FAILED ${error}`);
  } finally {
    running = false;
    clearInterval(sampler);
    if (service !== undefined) finalCpu = cpuTreeMs(service.pid);
    await within(
      watching.then(() => stalling),
      COMMAND_DEADLINE_MS + (pageState.stall?.ms ?? 0),
      "the page stall",
    ).catch((failure) => log(`the stall did not end: ${String(failure?.message ?? failure)}`));
    if (pageProfiler !== undefined)
      await within(pageProfiler.send("Profiler.stop"), COMMAND_DEADLINE_MS, "the page profile")
        .then(async ({ profile }) => {
          await fs.mkdir(join(output, "cpu"), { recursive: true });
          await fs.writeFile(join(output, "cpu", "page.cpuprofile"), JSON.stringify(profile));
        })
        .catch((failure) => log(`no page profile: ${String(failure?.message ?? failure)}`));
    // Closing a CDP connection leaves the headed window open; launched Chrome closes.
    await within(
      browser?.close() ?? Promise.resolve(),
      COMMAND_DEADLINE_MS,
      "closing Chrome",
    ).catch((failure) => log(`Chrome did not close: ${String(failure?.message ?? failure)}`));
    if (headed !== undefined && service !== undefined && !service.exited()) {
      // The window keeps its service until it closes; then the watcher stops the service.
      service.keep();
      stopWhenClosed(headed.pid, service.pid);
      kept = {
        url: `http://127.0.0.1:${String(service.port)}/`,
        pid: service.pid,
        window: headed.pid,
      };
    } else if (options.keep && service !== undefined) {
      service.keep();
      kept = { url: `http://127.0.0.1:${String(service.port)}/`, pid: service.pid };
    } else await service?.stop();
  }

  await Promise.all(serverBodies);
  // The replay log as the provider's: each request's CPU time and each call's load, sampled.
  const replayLog = readReplayLog(project);
  for (const request of replayLog.requests) {
    request.cpu = sampledAt(samples, request.at)?.cpu;
    for (const stream of request.calls ?? [])
      if (stream.argumentsDoneAt !== undefined)
        stream.load = sampledAt(samples, stream.argumentsDoneAt)?.load;
  }
  const jsonl = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
  await fs.writeFile(
    join(output, "provider.json"),
    `${JSON.stringify({ omitted: plan.omitted, log: replayLog.requests, holds: replayLog.holds, apps: replayLog.apps }, null, 1)}\n`,
  );
  await fs.writeFile(join(output, "stream.jsonl"), jsonl(frames));
  await fs.writeFile(join(output, "requests.jsonl"), jsonl(requests));
  await fs.writeFile(join(output, "console.jsonl"), jsonl(consoleLines));

  const stoppedRequest = replayLog.requests.some((request) => request.stopped === true);
  /** Helm's stop at the first difference, under `--stop-on-divergence`. */
  let stoppedAt;
  if (omitted !== undefined && omitted.before === undefined) stoppedAt = omitted.id;
  else if (options.stopOnDivergence && stoppedRequest) {
    let results = new Map();
    try {
      results = issuedCalls(readConversation(project));
    } catch {
      // No conversation file: nothing differs.
    }
    // Helm stops at a differing result; else the replay stopped before an omitted call.
    stoppedAt = firstDiffering(places, results) ?? omitted?.id;
  }
  // Helm's own stop at a question no recorded answer answers names its step.
  stoppedAt ??= noticeStep(notice);
  const untilAt =
    stoppedAt === undefined && stoppedRequest && options.untilId !== undefined
      ? options.untilId
      : undefined;
  // `--until` was reached only when its call's arguments reached Pi whole.
  const untilReached =
    untilAt !== undefined &&
    replayLog.requests.some((request) =>
      (request.calls ?? []).some(
        (stream) =>
          stream.id === untilAt && stream.argumentsDoneAt !== undefined && stream.aborted !== true,
      ),
    );
  const built = buildRows({
    scenario: compared,
    project,
    places,
    provider: { log: replayLog.requests, plan },
    frames,
    requests,
    consoleLines,
    turns,
    finalCpu,
    stoppedAt: stoppedAt ?? untilAt,
    dropped,
    error,
    apps: replayLog.apps,
  });
  // The tripwire: a message of any other model means a model call left the loopback.
  if (built.offMachine.length > 0) {
    const tripped = `the replay's conversation holds messages of ${built.offMachine.join(", ")}, not only ${LOOPBACK_MODEL}`;
    log(`FAILED ${tripped}`);
    error = error === undefined ? tripped : `${tripped}\n${error}`;
  }
  const textsDirectory = join(output, "texts");
  await fs.mkdir(textsDirectory, { recursive: true });
  for (const [id, text] of built.texts) await fs.writeFile(join(textsDirectory, `${id}.txt`), text);
  return {
    rows: built.rows,
    measured: built.measured,
    ...(stoppedAt === undefined ? {} : { stopped: stoppedAt }),
    ...(error === undefined ? {} : { error }),
    head: {
      ...(built.conversation === undefined ? {} : { conversation: built.conversation }),
      pace: {
        chunkBytes: options.chunkBytes,
        ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
        speed: options.speed ?? 1,
      },
      randomSeed: typeof options.randomSeed === "number" ? options.randomSeed : "off",
      turns: built.turns,
      provider: built.provider,
      journal: built.journal,
      console: built.console,
      ...(Object.keys(conditions).length === 0 ? {} : { page: pageState }),
      ...(notice === undefined ? {} : { notice }),
      ...(untilReached ? { until: untilAt } : {}),
      ...(kept === undefined ? {} : { kept }),
    },
  };
}
