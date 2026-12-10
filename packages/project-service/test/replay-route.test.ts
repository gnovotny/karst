/**
 * The replay route over a project's replay file (no Pi): Responses requests built by hand, as Pi
 * sends them, answered in place through karstbox's model bridge and the native listener; the
 * control's pause, `until`, `holdBefore`/`release` and ordered stop; the replay log; the control
 * route's view.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nodeHttpEndpoints } from "@karst/os/node";
import {
  REPLAY_STOPPED_ERROR_CODE,
  REPLAY_STOPPED_TEXT,
  parseReplayLoadReplyV1,
  replayCallFor,
  type ReplayLoadReplyV1,
  type ReplayViewV1,
} from "@karst/chat/replay";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startBrowserModelBridge, startReplayListener } from "../src/browser-helm-launch.js";
import {
  CONTINUATION_HEADER,
  REPLAY_STOPPED_CODE,
  STOPPED_TEXT,
  type ReplayFile,
  type ScenarioAppWrite,
} from "../src/replay-responses.js";
import {
  ANSWERS_DEADLINE_MS,
  REPLAY_FILE_PATH,
  REPLAY_KEEPALIVE_MS,
  REPLAY_LOG_PATH,
  createProjectReplay,
  createProjectReplaySlot,
  handleProjectReplay,
  openProjectReplay,
  LOAD_MAX_BYTES,
  type ProjectReplay,
  type ProjectReplayLoad,
  type ReplayLoadRequest,
  type ReplayAppOutcome,
  type ReplayLogRow,
} from "../src/replay-route.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const recorded = { status: "ok", codes: [] };
const SCENARIO: ReplayFile["scenario"] = {
  source: { model: "openai/gpt-6.1-terra" },
  start: { starter: "empty" },
  turns: [
    {
      prompt: "build a tracker",
      messages: [
        {
          text: "looking around",
          calls: [
            { id: "t1.s1", tool: "get_guidance", arguments: { topic: "data" }, recorded },
            {
              id: "t1.s2",
              tool: "source_read",
              arguments: { selections: [{ path: "src/a.ts" }] },
              recorded,
            },
          ],
        },
        { calls: [{ id: "t1.s3", tool: "source_edit", arguments: { files: [] }, recorded }] },
        { text: "done one" },
      ],
    },
    {
      prompt: "add a due date",
      messages: [
        { calls: [{ id: "t2.s1", tool: "source_edit", arguments: { files: [] }, recorded }] },
        { text: "done two" },
      ],
    },
  ],
};

async function projectRoot(file?: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-replay-route-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  if (file !== undefined) {
    await mkdir(join(root, ".karst/state"), { recursive: true });
    await writeFile(
      join(root, REPLAY_FILE_PATH),
      typeof file === "string" ? file : JSON.stringify(file),
    );
  }
  return root;
}

/** The project's replay, opened as a start opens it. */
async function opened(options: ReplayFile["options"] = {}): Promise<{
  readonly root: string;
  readonly replay: ProjectReplay;
}> {
  const root = await projectRoot({ scenario: SCENARIO, options: { chunkBytes: 64, ...options } });
  const read = await openProjectReplay(root);
  if (read === undefined || !("replay" in read))
    throw new Error(`no replay: ${JSON.stringify(read)}`);
  cleanups.push(() => read.replay.close());
  return { root, replay: read.replay };
}

// Pi's Responses input items (`openai-responses-shared.js`).
const user = (text: string) => ({ role: "user", content: [{ type: "input_text", text }] });
const called = (callId: string, name: string) => ({
  type: "function_call",
  id: callId.replace("call_", "fc_"),
  call_id: callId,
  name,
  arguments: "{}",
});
const output = (callId: string) => ({
  type: "function_call_output",
  call_id: callId,
  output: "{}",
});
const said = (text: string) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text }],
});
const body = (input: readonly unknown[]) =>
  JSON.stringify({
    model: "replay",
    stream: true,
    input: [{ role: "system", content: "s" }, ...input],
  });

/** Turn 1's history after each served message, as Pi sends it back. */
const T1_M1 = [user("build a tracker")];
const T1_M2 = [
  ...T1_M1,
  said("looking around"),
  called("call_t1_m1_c1", "get_guidance"),
  called("call_t1_m1_c2", "source_read"),
  output("call_t1_m1_c1"),
  output("call_t1_m1_c2"),
];
const T1_M3 = [...T1_M2, called("call_t1_m2_c1", "source_edit"), output("call_t1_m2_c1")];
const T2_M1 = [...T1_M3, said("done one"), user("add a due date")];
const T2_M2 = [...T2_M1, called("call_t2_m1_c1", "source_edit"), output("call_t2_m1_c1")];

interface Answer {
  readonly events: Record<string, unknown>[];
  readonly done: boolean;
}

/** Reads an SSE answer to its end: its events and whether it ended with `[DONE]`. */
async function readAnswer(response: Response): Promise<Answer> {
  const text = await response.text();
  const lines = text.split("\n\n").filter((line) => line.startsWith("data: "));
  const data = lines.map((line) => line.slice("data: ".length));
  return {
    events: data.filter((line) => line !== "[DONE]").map((line) => JSON.parse(line)),
    done: data.at(-1) === "[DONE]",
  };
}

/** What an answer served: its call ids, or its final text. */
function served(answer: Answer): { calls: string[]; text: string } {
  const done = answer.events.filter((event) => event.type === "response.output_item.done");
  const items = done.map((event) => event.item as Record<string, unknown>);
  return {
    calls: items
      .filter((item) => item.type === "function_call")
      .map((item) => String(item.call_id)),
    text: items
      .filter((item) => item.type === "message")
      .map((item) => (item.content as { text: string }[])[0]!.text)
      .join("|"),
  };
}

/** Pi's request; `conversation` is its session id, sent as `x-client-request-id`. */
const request = (input: readonly unknown[], conversation = "c1") =>
  new Request("http://127.0.0.1/p/replay/responses", {
    method: "POST",
    headers: { "x-client-request-id": conversation },
    body: body(input),
  });

/** The replay log's rows: request rows and hold rows, in order. */
async function logRows(root: string): Promise<(ReplayLogRow & { held?: unknown })[]> {
  return (await readFile(join(root, REPLAY_LOG_PATH), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ReplayLogRow);
}

/** Lets the event loop run `ms`. */
/** A control command to `replay`, derived from its current view (`loadId`). */
const command = (replay: ProjectReplay, input: Readonly<Record<string, unknown>>) =>
  replay.command({ loadId: replay.view().loadId, ...input });
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** A response's events as they arrive, each with its arrival time. */
function streamed(response: Response) {
  const events: { at: number; event: Record<string, unknown> }[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  const ended = (async () => {
    const reader = response.body!.getReader();
    for (;;) {
      const part = await reader.read();
      if (part.done) return;
      buffer += decoder.decode(part.value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const line = buffer.slice("data: ".length, end);
        buffer = buffer.slice(end + 2);
        if (line !== "[DONE]") events.push({ at: Date.now(), event: JSON.parse(line) });
      }
    }
  })();
  return { events, ended };
}

const types = (events: readonly { event: Record<string, unknown> }[]) =>
  events.map(({ event }) => event.type);

describe("the replay route", () => {
  it("answers a two-turn scenario's requests in place on the bridge and logs each", async () => {
    const { root, replay } = await opened({ onDivergence: "continue" });
    const bridge = await startBrowserModelBridge({
      port: 0,
      replay: createProjectReplaySlot(root, { replay }),
      log: () => undefined,
    });
    cleanups.push(() => bridge.close());
    const post = async (input: readonly unknown[]) => {
      const response = await fetch(`${bridge.origin}/p/replay/responses`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-request-id": "c1" },
        body: body(input),
      });
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      const answer = await readAnswer(response);
      expect(answer.done).toBe(true);
      return served(answer);
    };
    expect(await post(T1_M1)).toEqual({
      calls: ["call_t1_m1_c1", "call_t1_m1_c2"],
      text: "looking around",
    });
    expect(await post(T1_M2)).toEqual({ calls: ["call_t1_m2_c1"], text: "" });
    expect(await post(T1_M3)).toEqual({ calls: [], text: "done one" });
    expect(await post(T2_M1)).toEqual({ calls: ["call_t2_m1_c1"], text: "" });
    expect(await post(T2_M2)).toEqual({ calls: [], text: "done two" });
    // A request the scenario has no message for: answered, not refused, and logged as such.
    expect((await post([user("something else")])).text).toMatch(/^Replay: /u);

    await replay.flushed();
    const rows = (await readFile(join(root, REPLAY_LOG_PATH), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as ReplayLogRow);
    expect(rows.map((row) => [row.kind, row.turn, row.position, row.message])).toEqual([
      ["scripted", 1, 0, 1],
      ["scripted", 1, 2, 2],
      ["scripted", 1, 3, 3],
      ["scripted", 2, 0, 1],
      ["scripted", 2, 1, 2],
      ["unplaced", undefined, undefined, undefined],
    ]);
    // Each served call's stream start and arguments-done time.
    for (const stream of rows.flatMap((row) => row.calls ?? [])) {
      expect(stream.streamStartAt).toBeTypeOf("number");
      expect(stream.argumentsDoneAt).toBeGreaterThanOrEqual(stream.streamStartAt!);
    }
    expect(rows[0]!.calls!.map((stream) => stream.id)).toEqual(["t1.s1", "t1.s2"]);
  });

  it("refuses with a coded diagnostic when the project holds no replay file, and 404s other paths", async () => {
    const logged: string[] = [];
    const bridge = await startBrowserModelBridge({ port: 0, log: (line) => logged.push(line) });
    cleanups.push(() => bridge.close());
    const refused = await fetch(`${bridge.origin}/p/replay/responses`, {
      method: "POST",
      body: body(T1_M1),
    });
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({
      error: {
        code: "KST_MODEL_ROUTE_NOT_FOUND",
        reason: "no-replay",
        repair: { id: "choose-supported-model-provider", params: { reason: "no-replay" } },
      },
    });
    for (const [method, path] of [
      ["POST", "/p/replay/chat/completions"],
      ["GET", "/p/replay/responses"],
      ["POST", "/p/replay"],
    ] as const) {
      const other = await fetch(`${bridge.origin}${path}`, {
        method,
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(other.status, path).toBe(404);
      expect(await other.json(), path).toMatchObject({
        error: { code: "KST_MODEL_ROUTE_NOT_FOUND", reason: "unknown-route" },
      });
    }
    expect(logged.length).toBe(4);

    // A file that is no replay file: the same refusal, naming its fault.
    const faultyRoot = await projectRoot({ scenario: SCENARIO, options: { until: "t9.s9" } });
    const faulty = await openProjectReplay(faultyRoot);
    expect(faulty).toEqual({
      fault: `${REPLAY_FILE_PATH}: options name "t9.s9", no call of the scenario`,
    });
    // `until` and `holdBefore` must name a call the replay serves: a dropped one never is.
    for (const options of [
      { dropped: ["t1.s2"], until: "t1.s2" },
      { dropped: ["t1.s2"], holdBefore: ["t1.s2"] },
    ])
      expect(await openProjectReplay(await projectRoot({ scenario: SCENARIO, options }))).toEqual({
        fault: `${REPLAY_FILE_PATH}: options name "t1.s2", a call the replay does not serve`,
      });
    const listener = await startReplayListener(createProjectReplaySlot(faultyRoot, faulty), {
      log: () => undefined,
    });
    cleanups.push(() => listener.close());
    const answer = await fetch(`${listener.baseUrl}/responses`, { method: "POST", body: "{}" });
    expect(await answer.json()).toMatchObject({
      error: { reason: "no-replay", message: expect.stringContaining('"t9.s9"') },
    });
    expect(await openProjectReplay(await projectRoot())).toBeUndefined();
    expect(await openProjectReplay(await projectRoot("{"))).toMatchObject({
      fault: expect.stringContaining(REPLAY_FILE_PATH),
    });
  });

  it("serves the native listener on 127.0.0.1 only, at the base URL karst-replay names", async () => {
    const { root, replay } = await opened({ onDivergence: "continue" });
    const hosts: (string | undefined)[] = [];
    const listener = await startReplayListener(createProjectReplaySlot(root, { replay }), {
      endpoints: {
        ...nodeHttpEndpoints,
        serve: (endpoint, handler, serveOptions) => {
          hosts.push(endpoint.host);
          return nodeHttpEndpoints.serve(endpoint, handler, serveOptions);
        },
      },
    });
    cleanups.push(() => listener.close());
    expect(hosts).toEqual(["127.0.0.1"]);
    expect(listener.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/replay$/u);
    const answer = await readAnswer(
      await fetch(`${listener.baseUrl}/responses`, {
        method: "POST",
        headers: { "x-client-request-id": "c1" },
        body: body(T1_M1),
      }),
    );
    expect(served(answer).calls).toEqual(["call_t1_m1_c1", "call_t1_m1_c2"]);
  });
});

describe("continuation and stopped turns (R2, R3)", () => {
  // Two continuations with the same note, as a plan chain's notes can be.
  const NOTE = `${CONTINUATION_HEADER} Your plan still has open steps.`;
  const details = (count: number) => ({ v: 1, kind: "plan", triggerTurn: true, count, limit: 3 });
  const scenario: ReplayFile["scenario"] = {
    start: { starter: "empty" },
    turns: [
      { prompt: "one", messages: [{ text: "first" }] },
      { kind: "continuation", prompt: NOTE, details: details(1), messages: [{ text: "went on" }] },
      { kind: "continuation", prompt: NOTE, details: details(2), messages: [{ text: "and on" }] },
      {
        prompt: "two",
        stopped: true,
        messages: [{ calls: [{ id: "t4.s1", tool: "source_read", arguments: {} }] }],
      },
    ],
  };
  const T1 = [user("one")];
  const T2 = [...T1, said("first"), user(NOTE)];
  const T3 = [...T2, said("went on"), user(NOTE)];
  const T4 = [...T3, said("and on"), user("two")];
  const T4_END = [...T4, called("call_t4_m1_c1", "source_read"), output("call_t4_m1_c1")];
  const logged: string[] = [];
  const fresh = async (played: ReplayFile["scenario"] = scenario) => {
    const root = await projectRoot();
    const replay = createProjectReplay(
      { scenario: played, options: { chunkBytes: 64, speed: 16, onDivergence: "continue" } },
      join(root, REPLAY_LOG_PATH),
      (line) => void logged.push(line),
    );
    cleanups.push(() => replay.close());
    return { root, replay };
  };
  const handed = (next: ReturnType<ProjectReplay["continuation"]>) =>
    next === undefined
      ? undefined
      : { content: next.content, details: next.details, total: next.total };

  it("lists prompt turns as prompts and every turn's kind", async () => {
    const { replay } = await fresh();
    expect(replay.view().prompts).toEqual(["one", "two"]);
    expect(replay.view().turns).toEqual([
      { kind: "prompt" },
      { kind: "continuation" },
      { kind: "continuation" },
      { kind: "prompt", stopped: true },
    ]);
  });

  it("hands out each recorded continuation after its turn's last message, once, placed by its note", async () => {
    const { root, replay } = await fresh();
    await readAnswer(await replay.respond(request(T1)));
    expect(replay.continuation("other", "finished")).toBeUndefined();
    expect(handed(replay.continuation("c1", "finished"))).toEqual({
      content: NOTE,
      details: details(1),
      total: 1,
    });
    expect(replay.continuation("c1", "finished")).toBeUndefined();
    // The note the service sent places each request in its own turn by its text, in order.
    expect(served(await readAnswer(await replay.respond(request(T2)))).text).toBe("went on");
    expect(handed(replay.continuation("c1", "finished"))).toEqual({
      content: NOTE,
      details: details(2),
      total: 2,
    });
    expect(served(await readAnswer(await replay.respond(request(T3)))).text).toBe("and on");
    await replay.flushed();
    expect((await logRows(root)).map(({ kind, turn }) => [kind, turn])).toEqual([
      ["scripted", 1],
      ["scripted", 2],
      ["scripted", 3],
    ]);
    // After turn 3 the next turn is a prompt: no continuation, no stop.
    expect(replay.continuation("c1", "finished")).toBeUndefined();
    expect(replay.view().state.stopped).toBe(false);
    // Nor with a refusal: no continuation is due, so none is refused.
    expect(replay.continuation("c1", "finished", "a message waits")).toBeUndefined();
    expect(replay.view().state.stopped).toBe(false);
  });

  it("stops the replay when the turn before a continuation did not end as recorded", async () => {
    const { replay } = await fresh();
    await readAnswer(await replay.respond(request(T1)));
    expect(replay.continuation("c1", null)).toBeUndefined();
    expect(replay.view().state.stopped).toBe(true);
  });

  it("stops the replay when the service could not start a continuation it handed out", async () => {
    const { replay } = await fresh();
    logged.length = 0;
    await readAnswer(await replay.respond(request(T1)));
    const next = replay.continuation("c1", "finished")!;
    expect(replay.view().state.stopped).toBe(false);
    next.notStarted("no-auth");
    expect(replay.view().state.stopped).toBe(true);
    expect(logged).toContain(
      "replay: the continuation of turn 1 (turn 2) did not start: no-auth; the replay stops",
    );
  });

  it("names the service's refusal when it stops the replay", async () => {
    const { replay } = await fresh();
    logged.length = 0;
    await readAnswer(await replay.respond(request(T1)));
    expect(replay.continuation("c1", "finished", "another turn is active")).toBeUndefined();
    expect(replay.view().state.stopped).toBe(true);
    expect(logged).toEqual([
      "replay: turn 1's continuation (turn 2) cannot start: another turn is active; the replay stops",
    ]);
  });

  it("names a divergence before a refusal", async () => {
    const { replay } = await fresh();
    logged.length = 0;
    await readAnswer(await replay.respond(request(T1)));
    expect(replay.continuation("c1", null, "a message waits")).toBeUndefined();
    expect(logged).toEqual([
      "replay: turn 1 did not end as recorded, so its continuation (turn 2) is not sent; the replay stops",
    ]);
    const second = await fresh();
    logged.length = 0;
    await readAnswer(await second.replay.respond(request(T1)));
    expect(second.replay.continuation("c1", "guarded", "a message waits")).toBeUndefined();
    expect(logged).toEqual([
      "replay: an argument guard stopped turn 1, which the recording did not (its continuation, turn 2, is plan); the replay stops",
    ]);
  });

  it("follows a guard's abort only with a recorded stopped-call continuation, and only that after one", async () => {
    const guardScenario: ReplayFile["scenario"] = {
      ...scenario,
      turns: scenario.turns.map((turn, index) =>
        index === 1 ? { ...turn, details: { ...details(1), kind: "stopped-call" } } : turn,
      ),
    };
    const aborted = async (settled: "finished" | "guarded", played = guardScenario) => {
      const { replay } = await fresh(played);
      const gone = new AbortController();
      const answer = await replay.respond(
        new Request("http://127.0.0.1/p/replay/responses", {
          method: "POST",
          headers: { "x-client-request-id": "c1" },
          body: body(T1),
          signal: gone.signal,
        }),
      );
      gone.abort();
      await answer.text().catch(() => undefined);
      await replay.flushed();
      return replay.continuation("c1", settled) !== undefined;
    };
    expect(await aborted("guarded")).toBe(true);
    // The aborted request is not a finished turn's end.
    expect(await aborted("finished")).toBe(false);
    // A guard's stop the recording did not have: its continuation is a plan one.
    logged.length = 0;
    expect(await aborted("guarded", scenario)).toBe(false);
    expect(logged).toEqual([
      "replay: an argument guard stopped turn 1, which the recording did not (its continuation, turn 2, is plan); the replay stops",
    ]);
    // A finished turn whose recorded continuation is a guard's.
    const { replay } = await fresh(guardScenario);
    logged.length = 0;
    await readAnswer(await replay.respond(request(T1)));
    expect(replay.continuation("c1", "finished")).toBeUndefined();
    expect(logged).toEqual([
      "replay: turn 1 ended without the argument guard's stop its recorded continuation (turn 2, stopped-call) follows; the replay stops",
    ]);
  });

  it("holds the request past a stopped turn's end until the client goes", async () => {
    const { root, replay } = await fresh();
    const gone = new AbortController();
    const held = await replay.respond(
      new Request("http://127.0.0.1/p/replay/responses", {
        method: "POST",
        headers: { "x-client-request-id": "c1" },
        body: body(T4_END),
        signal: gone.signal,
      }),
    );
    await settle();
    expect(replay.view().state.held).toEqual([{ kind: "stop", turn: 4 }]);
    gone.abort();
    expect((await readAnswer(held)).events).toEqual([]);
    await replay.flushed();
    const row = (await logRows(root)).find((entry) => entry.held === undefined)!;
    expect(row).toMatchObject({ kind: "stop", turn: 4, position: 1, aborted: true });
    expect(row.holds?.[0]).toMatchObject({ kind: "stop", turn: 4 });
    expect(replay.view().state.held).toEqual([]);
    expect(replay.view().state.stopped).toBe(false);
  });
});

describe("the replay control", () => {
  it("answers with the stop line Helm hides by its text (`REPLAY_STOPPED_TEXT`)", () => {
    expect(STOPPED_TEXT).toBe(REPLAY_STOPPED_TEXT);
    expect(REPLAY_STOPPED_CODE).toBe(REPLAY_STOPPED_ERROR_CODE);
  });

  it("starts at 2x unless the file names a speed (D10)", async () => {
    expect((await opened()).replay.view().state.speed).toBe(2);
    expect((await opened({ speed: 1 })).replay.view().state.speed).toBe(1);
    // The file takes any speed (the replay tool's `--speed`); a command at most 16.
    const { replay } = await opened({ speed: 40 });
    expect(replay.view().state.speed).toBe(40);
    expect(() => command(replay, { speed: 40 })).toThrow(/at most 16/u);
  });

  it("pauses between deltas, and the text after a pause keeps its pace", async () => {
    const text = "x".repeat(60);
    const root = await projectRoot({
      scenario: { start: { starter: "empty" }, turns: [{ prompt: "p", messages: [{ text }] }] },
      options: { chunkBytes: 4, speed: 1 },
    });
    const read = (await openProjectReplay(root)) as { replay: ProjectReplay };
    const { replay } = read;
    cleanups.push(() => replay.close());
    // 15 deltas of 4 characters at 300 a second: one each 13.3 ms.
    const gap = (4 * 1000) / 300;
    const answer = streamed(await replay.respond(request([user("p")])));
    const deltas = () =>
      answer.events.filter(({ event }) => event.type === "response.output_text.delta");
    while (deltas().length < 3) await settle(5);
    command(replay, { paused: true });
    expect(replay.view().state.paused).toBe(true);
    await settle(200);
    const held = deltas().length;
    expect(held).toBeLessThan(6);
    await settle(100);
    expect(deltas().length).toBe(held);
    const resumed = Date.now();
    command(replay, { paused: false });
    await answer.ended;
    const after = deltas().filter(({ at }) => at >= resumed);
    // No burst: the deltas after the pause take their pace from the resume, not from before it.
    expect(after.at(-1)!.at - resumed).toBeGreaterThanOrEqual((after.length - 2) * gap * 0.7);
    expect(types(answer.events).at(-1)).toBe("response.completed");
  });

  it("serves the call `until` names last, then answers the stop line", async () => {
    const { replay } = await opened({ until: "t1.s1", onDivergence: "continue" });
    expect(served(await readAnswer(await replay.respond(request(T1_M1))))).toEqual({
      calls: ["call_t1_m1_c1"],
      text: "looking around",
    });
    const history = [...T1_M1, called("call_t1_m1_c1", "get_guidance"), output("call_t1_m1_c1")];
    expect(served(await readAnswer(await replay.respond(request(history)))).text).toBe(
      STOPPED_TEXT,
    );
    expect(replay.view().state.stopped).toBe(true);
  });

  it("stops only past the `until` call: never sooner, never for a foreign or unplaced request", async () => {
    // `b` is the second call of a three-call message: its served index is 1.
    const scenario: ReplayFile["scenario"] = {
      start: { starter: "empty" },
      turns: [
        {
          prompt: "one",
          messages: [
            {
              calls: ["a", "b", "c"].map((id) => ({
                id,
                tool: "source_read",
                arguments: { selections: [] },
              })),
            },
            { text: "done" },
          ],
        },
        { prompt: "two", messages: [{ text: "ok" }] },
      ],
    };
    const outputs = (count: number) =>
      [1, 2, 3]
        .slice(0, count)
        .flatMap((c) => [
          called(`call_t1_m1_c${String(c)}`, "source_read"),
          output(`call_t1_m1_c${String(c)}`),
        ]);
    /** A fresh replay's placement of `input` and whether it stopped the replay. */
    const answered = async (input: readonly unknown[]) => {
      const root = await projectRoot();
      const replay = createProjectReplay(
        { scenario, options: { until: "b", onDivergence: "continue" } },
        join(root, REPLAY_LOG_PATH),
      );
      cleanups.push(() => replay.close());
      await readAnswer(await replay.respond(request(input)));
      await replay.flushed();
      const [row] = await logRows(root);
      return [row!.kind, row!.turn, row!.position, replay.view().state.stopped];
    };
    const prompt = user("one");
    expect(await answered([prompt])).toEqual(["scripted", 1, 0, false]);
    // One output is inside the message, at or before b's index: no stop yet.
    expect(await answered([prompt, ...outputs(1)])).toEqual(["unplaced", 1, 1, false]);
    // b's result: the message was served only up to b, so c's place is past it.
    expect(await answered([prompt, ...outputs(2)])).toEqual(["unplaced", 1, 2, true]);
    expect(
      await answered([prompt, ...outputs(2), user(`${CONTINUATION_HEADER}\nKeep going.`)]),
    ).toEqual(["continuation", 1, undefined, true]);
    expect(await answered([prompt, ...outputs(2), said("x"), user("two")])).toEqual([
      "scripted",
      2,
      0,
      true,
    ]);
    // A foreign user item in b's turn, and a request no prompt places, never stop.
    expect((await answered([prompt, user("more")]))[3]).toBe(false);
    expect(await answered([user("nothing")])).toEqual(["unplaced", undefined, undefined, false]);
  });

  it("keeps a held answer alive with a comment line while it sends nothing", async () => {
    const root = await projectRoot();
    const replay = createProjectReplay(
      {
        scenario: {
          start: { starter: "empty" },
          turns: [{ prompt: "p", messages: [{ text: "x".repeat(60) }] }],
        },
        options: { chunkBytes: 4, speed: 1 },
      },
      join(root, REPLAY_LOG_PATH),
      () => undefined,
      20,
    );
    cleanups.push(() => replay.close());
    command(replay, { paused: true });
    const response = await replay.respond(request([user("p")]));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const ended = (async () => {
      for (;;) {
        const part = await reader.read();
        if (part.done) return;
        text += decoder.decode(part.value, { stream: true });
      }
    })();
    await settle(150);
    // Paused before the first delta: only keepalive comments, more than one.
    const comments = text.split("\n\n").filter((block) => block === ": keepalive");
    expect(comments.length).toBeGreaterThan(1);
    expect(text).not.toContain("output_text.delta");
    command(replay, { paused: false });
    await ended;
    expect(text).toContain('"type":"response.completed"');
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("holds a holdBefore call before its first event until its release, and logs the hold", async () => {
    const { root, replay } = await opened({ holdBefore: ["t1.s2"], onDivergence: "continue" });
    const answer = streamed(await replay.respond(request(T1_M1)));
    while (replay.view().state.held.length === 0) await settle(5);
    expect(replay.view().state.held).toEqual([{ kind: "call", id: "t1.s2" }]);
    await settle(50);
    const added = answer.events
      .filter(({ event }) => event.type === "response.output_item.added")
      .map(({ event }) => (event.item as { call_id?: string }).call_id);
    expect(added).toEqual([undefined, "call_t1_m1_c1"]);
    expect(() => command(replay, { release: "t1.s1" })).toThrow(/holdBefore/u);
    command(replay, { release: "t1.s2" });
    await answer.ended;
    expect(types(answer.events).at(-1)).toBe("response.completed");
    expect(replay.view().state.held).toEqual([]);
    await replay.flushed();
    // The hold's own row as it started, then the request's row once answered.
    const [hold, row] = await logRows(root);
    expect(hold).toEqual({
      number: 1,
      kind: "scripted",
      turn: 1,
      position: 0,
      held: { kind: "call", id: "t1.s2", at: expect.any(Number) },
    });
    expect(row!.holds).toEqual([
      { kind: "call", id: "t1.s2", at: expect.any(Number), releasedAt: expect.any(Number) },
    ]);
  });

  it("under stop, holds a request carrying an unacknowledged result until it is checked", async () => {
    const { replay } = await opened();
    // The first request carries no result: it is served at once.
    expect(served(await readAnswer(await replay.respond(request(T1_M1)))).calls).toHaveLength(2);
    const answer = streamed(await replay.respond(request(T1_M2)));
    await settle(50);
    expect(answer.events).toEqual([]);
    expect(replay.view().state.held).toEqual([{ kind: "results", turn: 1, through: "t1.s2" }]);
    // Acknowledging only the first result keeps it held.
    command(replay, { checkedThrough: "t1.s1" });
    await settle(50);
    expect(answer.events).toEqual([]);
    command(replay, { checkedThrough: "t1.s2" });
    await answer.ended;
    expect(types(answer.events)).toContain("response.function_call_arguments.done");
    expect(replay.view().state).toMatchObject({ checkedThrough: "t1.s2", held: [] });
    // An earlier id never moves the acknowledgement back.
    command(replay, { checkedThrough: "t1.s1" });
    expect(replay.view().state.checkedThrough).toBe("t1.s2");
  });

  it("unchecks a turn played again (D27): its results are held for their checks anew", async () => {
    const { replay } = await opened();
    expect(served(await readAnswer(await replay.respond(request(T1_M1)))).calls).toHaveLength(2);
    command(replay, { checkedThrough: "t1.s2" });
    // Helm rewound turn 1: the acknowledgement goes back before its first call.
    expect(command(replay, { uncheck: "t1.s1" }).state.checkedThrough).toBeNull();
    // An uncheck after what was acknowledged changes nothing.
    command(replay, { checkedThrough: "t1.s1" });
    expect(command(replay, { uncheck: "t1.s2" }).state.checkedThrough).toBe("t1.s1");
    // Turn 1 played again: its results wait for their checks again.
    const answer = streamed(await replay.respond(request(T1_M2)));
    await settle(50);
    expect(answer.events).toEqual([]);
    command(replay, { checkedThrough: "t1.s2" });
    await answer.ended;
    expect(types(answer.events)).toContain("response.completed");
    expect(() => command(replay, { uncheck: "t9.s9" })).toThrow(/uncheck must name/u);
  });

  it("plays in the first conversation that posts; another one's requests get the stop line, unheld", async () => {
    const { root, replay } = await opened();
    expect(replay.view().state.conversation).toBeNull();
    expect(served(await readAnswer(await replay.respond(request(T1_M1)))).calls).toHaveLength(2);
    command(replay, { checkedThrough: "t1.s2" });
    expect(replay.view().state.conversation).toBe("c1");
    // A second chat replaying turn 1: its results pass `checkedThrough` (c1's checks), so it would
    // be served at once; it gets the stop line instead, and the replay goes on in c1.
    expect(served(await readAnswer(await replay.respond(request(T1_M1, "c2"))))).toEqual({
      calls: [],
      text: STOPPED_TEXT,
    });
    expect(served(await readAnswer(await replay.respond(request(T1_M2, "c2")))).text).toBe(
      STOPPED_TEXT,
    );
    expect(replay.view().state).toMatchObject({ stopped: false, conversation: "c1", held: [] });
    expect(served(await readAnswer(await replay.respond(request(T1_M2)))).calls).toHaveLength(1);
    await replay.flushed();
    const rows = await logRows(root);
    // A foreign stop line is not the replay's stop: no `stopped`, a mismatch naming it.
    expect(rows[1]).toMatchObject({ mismatch: [expect.stringMatching(/"c2"/u)] });
    expect(rows[1]).not.toHaveProperty("stopped");
    expect(rows[3]).not.toHaveProperty("stopped");
    // A request naming no conversation is foreign too, and binds nothing.
    const { replay: fresh } = await opened();
    const unnamed = new Request("http://127.0.0.1/p/replay/responses", {
      method: "POST",
      body: body(T1_M1),
    });
    expect(served(await readAnswer(await fresh.respond(unnamed))).text).toBe(STOPPED_TEXT);
    expect(fresh.view().state).toMatchObject({ conversation: null, stopped: false });
    expect(served(await readAnswer(await fresh.respond(request(T1_M1)))).calls).toHaveLength(2);
  });

  it("under stop, logs a hold as it starts, so a held replay shows in the log", async () => {
    const { root, replay } = await opened();
    const answer = streamed(await replay.respond(request(T1_M2)));
    while (replay.view().state.held.length === 0) await settle(5);
    await replay.flushed();
    expect(await logRows(root)).toEqual([
      {
        number: 1,
        kind: "scripted",
        turn: 1,
        position: 2,
        held: { kind: "results", turn: 1, through: "t1.s2", at: expect.any(Number) },
      },
    ]);
    command(replay, { checkedThrough: "t1.s2" });
    await answer.ended;
    await replay.flushed();
    const rows = await logRows(root);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ number: 1, kind: "scripted", finishedAt: expect.any(Number) });
  });

  it("under stop, holds a later turn's request for the earlier turn's results", async () => {
    const { replay } = await opened();
    // Turn 2's first request carries turn 1's results; the newest is t1.s3's.
    const answer = streamed(await replay.respond(request(T2_M1)));
    while (replay.view().state.held.length === 0) await settle(5);
    expect(replay.view().state.held).toEqual([{ kind: "results", turn: 2, through: "t1.s3" }]);
    command(replay, { checkedThrough: "t1.s2" });
    await settle(50);
    expect(answer.events).toEqual([]);
    command(replay, { checkedThrough: "t1.s3" });
    await answer.ended;
    const done = answer.events
      .filter(({ event }) => event.type === "response.output_item.done")
      .map(({ event }) => (event.item as { call_id?: string }).call_id);
    expect(done).toEqual(["call_t2_m1_c1"]);
    // Turn 2's next request carries t2.s1's result, which is not acknowledged yet.
    const next = streamed(await replay.respond(request(T2_M2)));
    while (replay.view().state.held.length === 0) await settle(5);
    expect(replay.view().state.held).toEqual([{ kind: "results", turn: 2, through: "t2.s1" }]);
    command(replay, { checkedThrough: "t2.s1" });
    await next.ended;
    expect(types(next.events).at(-1)).toBe("response.completed");
  });

  it("under stop, answers a held request with the stop line once a stop arrives", async () => {
    const { root, replay } = await opened();
    const answer = streamed(await replay.respond(request(T1_M2)));
    while (replay.view().state.held.length === 0) await settle(5);
    command(replay, { stop: true });
    await answer.ended;
    const text = answer.events
      .filter(({ event }) => event.type === "response.output_text.delta")
      .map(({ event }) => event.delta)
      .join("");
    expect(text).toBe(STOPPED_TEXT);
    expect(replay.view().state).toMatchObject({ stopped: true, held: [] });
    // The row keeps its placement and says it was stopped.
    await replay.flushed();
    expect((await logRows(root)).at(-1)).toMatchObject({
      number: 1,
      kind: "scripted",
      turn: 1,
      position: 2,
      stopped: true,
    });
  });

  it("ends a holdBefore hold on stop with the stop line, and the held call never goes out", async () => {
    const { root, replay } = await opened({ holdBefore: ["t1.s2"], onDivergence: "continue" });
    const answer = streamed(await replay.respond(request(T1_M1)));
    while (replay.view().state.held.length === 0) await settle(5);
    command(replay, { stop: true });
    await answer.ended;
    expect(replay.view().state.held).toEqual([]);
    const items = answer.events
      .filter(({ event }) => event.type === "response.output_item.done")
      .map(
        ({ event }) =>
          event.item as { type: string; call_id?: string; content?: { text: string }[] },
      );
    expect(items.map((item) => item.call_id ?? item.content?.[0]?.text)).toEqual([
      "looking around",
      "call_t1_m1_c1",
      STOPPED_TEXT,
    ]);
    expect(types(answer.events).at(-1)).toBe("response.completed");
    await replay.flushed();
    const row = (await logRows(root)).at(-1)!;
    expect(row).toMatchObject({ kind: "scripted", stopped: true });
    expect(row.calls!.map(({ id }) => id)).toEqual(["t1.s1"]);
  });

  it("under continue, never holds a request for its results", async () => {
    const { replay } = await opened({ onDivergence: "continue" });
    expect(served(await readAnswer(await replay.respond(request(T1_M2))))).toEqual({
      calls: ["call_t1_m2_c1"],
      text: "",
    });
  });

  it("fails a paused answer when the replay closes: nothing more of it goes out", async () => {
    const { root, replay } = await opened({ onDivergence: "continue", chunkBytes: 4 });
    command(replay, { paused: true });
    const answer = streamed(await replay.respond(request(T1_M2)));
    while (!types(answer.events).includes("response.output_item.added")) await settle(5);
    await settle(30);
    replay.close();
    await answer.ended;
    expect(types(answer.events)).toEqual([
      "response.created",
      "response.output_item.added",
      "response.failed",
    ]);
    expect(answer.events.at(-1)!.event).toMatchObject({
      response: { error: { code: REPLAY_STOPPED_CODE, message: STOPPED_TEXT } },
    });
    await replay.flushed();
    expect((await logRows(root)).at(-1)).toMatchObject({ number: 1, stopped: true });
  });

  it("lets a held request go when its client leaves", async () => {
    const { replay } = await opened();
    const gone = new AbortController();
    const response = await replay.respond(
      new Request("http://127.0.0.1/p/replay/responses", {
        method: "POST",
        headers: { "x-client-request-id": "c1" },
        body: body(T1_M2),
        signal: gone.signal,
      }),
    );
    while (replay.view().state.held.length === 0) await settle(5);
    gone.abort();
    await response.body!.cancel();
    while (replay.view().state.held.length > 0) await settle(5);
    expect(replay.view().state.held).toEqual([]);
  });
});

/** SCENARIO with `answer` on t1.s3, its first `source_edit`. */
function answering(answer: unknown): ReplayFile["scenario"] {
  const scenario = structuredClone(SCENARIO) as unknown as {
    turns: { messages: { calls?: Record<string, unknown>[] }[] }[];
  };
  scenario.turns[0]!.messages[1]!.calls![0]!.answer = answer;
  return scenario as unknown as ReplayFile["scenario"];
}

async function openedOn(
  scenario: ReplayFile["scenario"],
  options: ReplayFile["options"] = {},
  log?: (line: string) => void,
): Promise<{ readonly root: string; readonly replay: ProjectReplay }> {
  const root = await projectRoot({ scenario, options: { chunkBytes: 64, ...options } });
  const read = await openProjectReplay(root, log);
  if (read === undefined || !("replay" in read))
    throw new Error(`no replay: ${JSON.stringify(read)}`);
  cleanups.push(() => read.replay.close());
  return { root, replay: read.replay };
}

/** Whether the answer's stream sent a call's `function_call_arguments.done`. */
const argumentsDone = (events: readonly { event: Record<string, unknown> }[]) =>
  events.some(({ event }) => event.type === "response.function_call_arguments.done");

describe("the person's app writes (design 4.6)", () => {
  const write = (after: string, n: number): ScenarioAppWrite => ({
    after,
    invocationId: `inv:recorded-${String(n)}`,
    callableId: "app/deals.tsx#save",
    version: "v1",
    args: "karst.server-operation.v1/tuple\n[]",
    meaning: `Save ${String(n)}`,
    recorded: { terminalKind: "succeeded" },
  });
  /** A replay of SCENARIO with `app`, whose writes wait until a case answers them. */
  async function withWrites(app: readonly ScenarioAppWrite[], options: ReplayFile["options"] = {}) {
    const root = await projectRoot();
    const sent: string[] = [];
    const pending: ((outcome: ReplayAppOutcome) => void)[] = [];
    const replay = createProjectReplay(
      { scenario: { ...SCENARIO, app }, options: { chunkBytes: 64, ...options } },
      join(root, REPLAY_LOG_PATH),
      () => {},
      undefined,
      undefined,
      (entry) => {
        sent.push(entry.invocationId);
        return new Promise((resolve) => pending.push(resolve));
      },
    );
    cleanups.push(() => replay.close());
    /** Answers the oldest write still waiting. */
    const answer = async (outcome: ReplayAppOutcome = { terminalKind: "succeeded" }) => {
      while (pending.length === 0) await settle(5);
      pending.shift()!(outcome);
      await settle(5);
    };
    return { root, replay, sent, answer };
  }

  it("run in order once their place is reached; a request after one waits until it ran", async () => {
    const { root, replay, sent, answer } = await withWrites([
      write("start", 0),
      write("t1.s2", 1),
      write("t1.s2", 2),
      write("t2", 3),
    ]);
    // Turn 1's first request: the write before the turn runs first.
    const first = streamed(await replay.respond(request(T1_M1)));
    while (replay.view().state.held.length === 0) await settle(5);
    expect(replay.view().state.held).toEqual([{ kind: "app", after: "start" }]);
    expect(sent).toEqual(["inv:recorded-0"]);
    await answer();
    await first.ended;
    expect(served({ events: first.events.map(({ event }) => event), done: true }).calls).toEqual([
      "call_t1_m1_c1",
      "call_t1_m1_c2",
    ]);
    // The request carrying t1.s2's result waits for its check, then for the two writes after it.
    const second = streamed(await replay.respond(request(T1_M2)));
    command(replay, { checkedThrough: "t1.s2" });
    while (!replay.view().state.held.some((hold) => hold.kind === "app")) await settle(5);
    expect(sent).toEqual(["inv:recorded-0", "inv:recorded-1"]);
    await answer();
    expect(sent).toEqual(["inv:recorded-0", "inv:recorded-1", "inv:recorded-2"]);
    expect(second.events).toEqual([]);
    await answer();
    await second.ended;
    expect(argumentsDone(second.events)).toBe(true);
    // Turn 2's write waits for a request of turn 2.
    expect(sent).toHaveLength(3);
    command(replay, { checkedThrough: "t1.s3" });
    const third = streamed(await replay.respond(request(T2_M1)));
    while (sent.length < 4) await settle(5);
    await answer();
    await third.ended;
    await replay.flushed();
    const apps = (await logRows(root)).filter((row) => "app" in row);
    expect(apps).toEqual(
      [0, 1, 2, 3].map((n) => ({
        app: `Save ${String(n)}`,
        after: write(["start", "t1.s2", "t1.s2", "t2"][n]!, n).after,
        invocationId: `inv:recorded-${String(n)}`,
        at: expect.any(Number),
        recorded: { terminalKind: "succeeded" },
        outcome: { terminalKind: "succeeded" },
      })),
    );
  });

  it("after a call the replay never serves, run once a later request reaches past it", async () => {
    // t1.s3, turn 1's last call, is dropped: no check ever reaches it, yet turn 2 goes on.
    const { replay, sent, answer } = await withWrites([write("t1.s3", 1)], {
      dropped: ["t1.s3"],
    });
    expect(served(await readAnswer(await replay.respond(request(T1_M1)))).calls).toHaveLength(2);
    command(replay, { checkedThrough: "t1.s2" });
    await readAnswer(await replay.respond(request(T1_M2)));
    expect(sent).toEqual([]);
    const next = streamed(
      await replay.respond(request([...T1_M2, said("done one"), user("add a due date")])),
    );
    while (sent.length === 0) await settle(5);
    expect(replay.view().state.held).toEqual([{ kind: "app", after: "t1.s3" }]);
    await answer();
    await next.ended;
    expect(served({ events: next.events.map(({ event }) => event), done: true }).calls).toEqual([
      "call_t2_m1_c1",
    ]);
  });

  it("stop the replay on a refusal or another terminal kind, logged as a divergence", async () => {
    for (const outcome of [
      { refused: "KST_SERVER_OPERATION_IDENTITY_REFUSED" },
      { terminalKind: "rejected", code: "KST_REFERENCE_CONSTRAINT_VIOLATED" },
    ] satisfies ReplayAppOutcome[]) {
      const { root, replay, answer } = await withWrites([write("t1.s2", 1)]);
      expect(served(await readAnswer(await replay.respond(request(T1_M1)))).calls).toHaveLength(2);
      const held = streamed(await replay.respond(request(T1_M2)));
      command(replay, { checkedThrough: "t1.s2" });
      await answer(outcome);
      await held.ended;
      expect(replay.view().state.stopped).toBe(true);
      expect(argumentsDone(held.events)).toBe(false);
      await replay.flushed();
      expect((await logRows(root)).find((row) => "app" in row)).toMatchObject({
        app: "Save 1",
        outcome,
        divergence: true,
      });
    }
  });
});

describe("a save's preview answers (D25)", () => {
  const MISFIT = "enum/t/f/x";
  const PREVIEW = { preview: { choices: { [MISFIT]: { action: "map-value", to: "y" } } } };
  const asked = (question: string) => ({ asked: { call: "t1.s3", question } });
  const answered = (question: string, choices?: readonly string[]) => ({
    answered: { call: "t1.s3", question, ...(choices === undefined ? {} : { choices }) },
  });
  const heldOn = async (replay: ProjectReplay) => {
    while (replay.view().state.held.length === 0) await settle(5);
    expect(replay.view().state.held).toEqual([{ kind: "answers", id: "t1.s3" }]);
  };

  it("holds the save's last argument delta until no question Helm posted for it is unanswered", async () => {
    const { root, replay } = await openedOn(answering(PREVIEW), { onDivergence: "continue" });
    const answer = streamed(await replay.respond(request(T1_M2)));
    await heldOn(replay);
    // Every argument delta went out; the done that lets Pi run the save did not.
    expect(types(answer.events)).toContain("response.function_call_arguments.delta");
    expect(argumentsDone(answer.events)).toBe(false);
    // Two questions open; the first answer covers the recorded pool, but q2 is still open.
    command(replay, asked("q1"));
    command(replay, asked("q2"));
    command(replay, answered("q1", [MISFIT]));
    await settle(30);
    expect(replay.view().state.held).toHaveLength(1);
    expect(argumentsDone(answer.events)).toBe(false);
    command(replay, answered("q2", [MISFIT]));
    await answer.ended;
    expect(argumentsDone(answer.events)).toBe(true);
    await replay.flushed();
    const row = (await logRows(root)).at(-1)!;
    expect(row.holds).toEqual([
      { kind: "answers", id: "t1.s3", at: expect.any(Number), releasedAt: expect.any(Number) },
    ]);
  });

  it("waits until the answers give the recorded preview: a replaced question gives none", async () => {
    const { replay } = await openedOn(answering(PREVIEW), { onDivergence: "continue" });
    const answer = streamed(await replay.respond(request(T1_M2)));
    await heldOn(replay);
    command(replay, asked("q1"));
    // A newer question replaced q1: settled, but the recorded misfit is still unanswered.
    command(replay, answered("q1"));
    await settle(30);
    expect(replay.view().state.held).toHaveLength(1);
    command(replay, asked("q2"));
    command(replay, answered("q2", [MISFIT]));
    await answer.ended;
    expect(argumentsDone(answer.events)).toBe(true);
  });

  it("does not hold once answered, nor a call with no preview answer", async () => {
    const { replay } = await openedOn(answering(PREVIEW), { onDivergence: "continue" });
    command(replay, asked("q1"));
    command(replay, answered("q1", [MISFIT]));
    expect(served(await readAnswer(await replay.respond(request(T1_M2)))).calls).toEqual([
      "call_t1_m2_c1",
    ]);
    // Turn 2's save has no answer: it never waits.
    expect(served(await readAnswer(await replay.respond(request(T2_M1)))).calls).toEqual([
      "call_t2_m1_c1",
    ]);
    // Only a question of a call with preview answers, in its fields.
    expect(() => command(replay, { answered: { call: "t2.s1", question: "q" } })).toThrow(
      /answered must name a question of a call/u,
    );
    expect(() => command(replay, { asked: { call: "t1.s3", question: "q", choices: [] } })).toThrow(
      /asked must name a question/u,
    );
    expect(() => command(replay, { answered: "t1.s3" })).toThrow(/answered must name a question/u);
  });

  it("goes on after the deadline of play, whatever the speed, a pause not counted, and logs it", async () => {
    const root = await projectRoot();
    const lines: string[] = [];
    const replay = createProjectReplay(
      {
        scenario: answering(PREVIEW),
        options: { chunkBytes: 64, onDivergence: "continue", speed: 16 },
      },
      join(root, REPLAY_LOG_PATH),
      (line) => lines.push(line),
      REPLAY_KEEPALIVE_MS,
      150,
    );
    cleanups.push(() => replay.close());
    const answer = streamed(await replay.respond(request(T1_M2)));
    await heldOn(replay);
    const heldAt = Date.now();
    command(replay, { paused: true });
    await settle(250);
    // Paused: the deadline's clock stood still.
    expect(argumentsDone(answer.events)).toBe(false);
    command(replay, { paused: false });
    await answer.ended;
    expect(argumentsDone(answer.events)).toBe(true);
    expect(Date.now() - heldAt).toBeGreaterThanOrEqual(250 + 150 - 20);
    expect(lines).toEqual([
      "replay: t1.s3's preview questions were not answered within 150 ms of play; its save goes on",
    ]);
    await replay.flushed();
    expect((await logRows(root)).at(-1)!.holds).toEqual([
      expect.objectContaining({ kind: "answers", id: "t1.s3", expired: true }),
    ]);
    expect(ANSWERS_DEADLINE_MS).toBe(10_000);
  });

  it("fails the answer on a stop while held, naming the stop, the save never finished", async () => {
    const { replay } = await openedOn(answering(PREVIEW), { onDivergence: "continue" });
    const answer = streamed(await replay.respond(request(T1_M2)));
    await heldOn(replay);
    command(replay, { stop: true });
    await answer.ended;
    expect(replay.view().state.held).toEqual([]);
    expect(argumentsDone(answer.events)).toBe(false);
    expect(types(answer.events).at(-1)).toBe("response.failed");
    expect(answer.events.at(-1)!.event.response).toMatchObject({
      status: "failed",
      error: { code: REPLAY_STOPPED_CODE, message: STOPPED_TEXT },
    });
  });

  it("never finishes a previewed save a stop came during before its hold began", async () => {
    const { replay } = await openedOn(answering(PREVIEW), {
      onDivergence: "continue",
      chunkBytes: 4,
    });
    command(replay, { paused: true });
    const answer = streamed(await replay.respond(request(T1_M2)));
    // Held by the pause at the save's first delta, before its answers' hold.
    while (!types(answer.events).includes("response.output_item.added")) await settle(5);
    command(replay, { stop: true });
    command(replay, { paused: false });
    await answer.ended;
    expect(argumentsDone(answer.events)).toBe(false);
    expect(types(answer.events).at(-1)).toBe("response.failed");
  });

  it("fails a save held for its answers when the replay closes, the save never finished", async () => {
    const { replay } = await openedOn(answering(PREVIEW), { onDivergence: "continue" });
    const answer = streamed(await replay.respond(request(T1_M2)));
    await heldOn(replay);
    replay.close();
    await answer.ended;
    expect(argumentsDone(answer.events)).toBe(false);
    expect(answer.events.at(-1)!.event).toMatchObject({
      type: "response.failed",
      response: { error: { code: REPLAY_STOPPED_CODE, message: STOPPED_TEXT } },
    });
  });

  it("finishes a call a stop came during, when its arguments were not held", async () => {
    const { replay } = await openedOn(SCENARIO, { onDivergence: "continue", chunkBytes: 4 });
    command(replay, { paused: true });
    const answer = streamed(await replay.respond(request(T1_M2)));
    // Held by the pause at the call's first delta, past its start.
    while (!types(answer.events).includes("response.output_item.added")) await settle(5);
    command(replay, { stop: true });
    command(replay, { paused: false });
    await answer.ended;
    expect(argumentsDone(answer.events)).toBe(true);
    expect(types(answer.events).at(-1)).toBe("response.completed");
  });
});

describe("a held call's answer", () => {
  it("is found by the tool call id the provider issued, a dropped call shifting no id", async () => {
    const { replay } = await openedOn(answering({ preview: { consent: true } }), {
      dropped: ["t1.s1"],
      onDivergence: "continue",
    });
    // With t1.s1 dropped, the first message serves only t1.s2, still as `call_t1_m1_c2`.
    const first = served(await readAnswer(await replay.respond(request(T1_M1))));
    expect(first.calls).toEqual(["call_t1_m1_c2"]);
    const view = replay.view();
    expect(replayCallFor(view, "call_t1_m1_c2|fc_t1_m1_c2")?.id).toBe("t1.s2");
    expect(replayCallFor(view, "call_t1_m2_c1|fc_t1_m2_c1")).toMatchObject({
      id: "t1.s3",
      answer: { preview: { consent: true } },
    });
  });
});

describe("the control route", () => {
  it("answers Helm's view on GET, and applies a POST command", async () => {
    const { replay } = await opened({ holdBefore: ["t1.s3"], speed: 2 });
    const get = await handleProjectReplay(
      new Request("http://127.0.0.1/__karst/project/replay"),
      replay,
    );
    expect(get.status).toBe(200);
    const view = (await get.json()) as ReplayViewV1;
    expect(view).toEqual({
      revision: 4,
      loadId: replay.view().loadId,
      prompts: ["build a tracker", "add a due date"],
      turns: [{ kind: "prompt" }, { kind: "prompt" }],
      calls: [
        { id: "t1.s1", callId: "call_t1_m1_c1", turn: 1, tool: "get_guidance", recorded },
        { id: "t1.s2", callId: "call_t1_m1_c2", turn: 1, tool: "source_read", recorded },
        { id: "t1.s3", callId: "call_t1_m2_c1", turn: 1, tool: "source_edit", recorded },
        { id: "t2.s1", callId: "call_t2_m1_c1", turn: 2, tool: "source_edit", recorded },
      ],
      model: "openai/gpt-6.1-terra",
      name: null,
      onDivergence: "stop",
      holdBefore: ["t1.s3"],
      state: {
        speed: 2,
        paused: false,
        stopped: false,
        checkedThrough: null,
        held: [],
        conversation: null,
      },
    } satisfies ReplayViewV1);

    const post = (value: unknown, type = "application/json") =>
      handleProjectReplay(
        new Request("http://127.0.0.1/__karst/project/replay", {
          method: "POST",
          headers: { "content-type": type },
          body: typeof value === "string" ? value : JSON.stringify(value),
        }),
        replay,
      );
    const { loadId } = view;
    expect(loadId).toMatch(/^[0-9a-f-]{36}$/u);
    const posted = await post({ loadId, speed: 4, paused: true, checkedThrough: "t1.s2" });
    expect(((await posted.json()) as ReplayViewV1).state).toEqual({
      speed: 4,
      paused: true,
      stopped: false,
      checkedThrough: "t1.s2",
      held: [],
      conversation: null,
    });
    for (const value of [
      { loadId, speed: 0 },
      { loadId, speed: 4, faster: true },
      { loadId, stop: false },
      { loadId, checkedThrough: "t9.s9" },
      { loadId, release: "t1.s1" },
      // Every command names the load it was derived from.
      { speed: 1 },
      { loadId: 7, speed: 1 },
      [],
      "{",
    ]) {
      const refused = await post(value);
      expect(refused.status, JSON.stringify(value)).toBe(400);
      expect(await refused.text()).toMatch(/^project-replay-invalid: /u);
    }
    expect((await post({}, "text/plain")).status).toBe(415);
    expect(
      (await handleProjectReplay(new Request("http://x/", { method: "PUT" }), replay)).status,
    ).toBe(405);
    // A refused command changed nothing.
    expect(replay.view().state.speed).toBe(4);
  });
});

describe("the load command", () => {
  const post = (body: string, load?: ProjectReplayLoad, replay?: ProjectReplay) =>
    handleProjectReplay(
      new Request("http://127.0.0.1/__karst/project/replay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      replay,
      load,
    );
  const loadBody = (file: unknown, confirmed: unknown = false, extra = {}) =>
    JSON.stringify({ load: { file, confirmed }, ...extra });

  it("runs with no replay served and answers its reply as JSON: 200 loaded, 409 refused, 500 failed", async () => {
    const asked: ReplayLoadRequest[] = [];
    const replies: ReplayLoadReplyV1[] = [
      { revision: 1, outcome: "loaded" },
      {
        revision: 1,
        outcome: "refused",
        code: "KST_REPLAY_IN_PLACE_REFUSED",
        reason: "edited",
        message: "m",
      },
      {
        revision: 1,
        outcome: "failed",
        code: "KST_REPLAY_IN_PLACE_FAILED",
        step: "restore",
        message: "m",
      },
    ];
    const load: ProjectReplayLoad = async (request) => {
      asked.push(request);
      return replies[asked.length - 1]!;
    };
    for (const [status, reply] of [200, 409, 500].map((code, at) => [code, replies[at]] as const)) {
      const answered = await post(loadBody({ scenario: SCENARIO, options: {} }, true), load);
      expect(answered.status).toBe(status);
      expect(answered.headers.get("content-type")).toBe("application/json");
      expect(answered.headers.get("cache-control")).toBe("private, no-store");
      expect(parseReplayLoadReplyV1(await answered.json())).toEqual(reply);
    }
    expect(asked[0]).toEqual({ file: { scenario: SCENARIO, options: {} }, confirmed: true });
    // Where the service has no load (natively), a load is 404 as a command without a replay is.
    const none = await post(loadBody({ scenario: SCENARIO }));
    expect(none.status).toBe(404);
    expect(await none.text()).toBe("project-replay-unavailable");
  });

  it("takes a load up to 1 MiB, refuses one above it 413, and keeps 4 KiB for every other command", async () => {
    const load = vi.fn<ProjectReplayLoad>(async () => ({ revision: 1, outcome: "loaded" }));
    // A file well above the commands' 4 KiB: its prompt pads it.
    const file = (bytes: number) => ({
      scenario: {
        ...SCENARIO,
        turns: [{ ...SCENARIO.turns[0]!, prompt: "x".repeat(bytes) }, ...SCENARIO.turns.slice(1)],
      },
    });
    const near = loadBody(file(LOAD_MAX_BYTES - 2_000));
    expect(new TextEncoder().encode(near).byteLength).toBeLessThanOrEqual(LOAD_MAX_BYTES);
    expect((await post(near, load)).status).toBe(200);
    const over = loadBody(file(LOAD_MAX_BYTES));
    expect((await post(over, load)).status).toBe(413);
    expect(load).toHaveBeenCalledTimes(1);
    const { replay } = await opened();
    const big = JSON.stringify({ loadId: replay.view().loadId, speed: 4, pad: "x".repeat(4_096) });
    const refused = await post(big, load, replay);
    expect(refused.status).toBe(413);
    expect(replay.view().state.speed).toBe(2);
  });

  it("refuses 400 a load with another field, a malformed file or a non-boolean confirmed, and loads nothing", async () => {
    const load = vi.fn<ProjectReplayLoad>(async () => ({ revision: 1, outcome: "loaded" }));
    for (const body of [
      loadBody({ scenario: SCENARIO }, false, { speed: 4 }),
      JSON.stringify({ load: "x" }),
      JSON.stringify({ load: { file: { scenario: SCENARIO }, confirmed: false, now: true } }),
      loadBody({ scenario: SCENARIO }, "yes"),
      JSON.stringify({ load: { file: { scenario: SCENARIO } } }),
      loadBody({ scenario: { start: {}, turns: "none" } }),
      loadBody({ scenario: SCENARIO, options: { until: "t9.s9" } }),
    ]) {
      const refused = await post(body, load);
      expect(refused.status, body.slice(0, 120)).toBe(400);
      expect(await refused.text()).toMatch(/^project-replay-invalid: /u);
    }
    expect(load).not.toHaveBeenCalled();
  });
});

describe("the replay slot", () => {
  /** The bridge's answer to Pi's first request of turn 1 from `conversation`. */
  const postTo = async (origin: string, conversation = "c1") =>
    fetch(`${origin}/p/replay/responses`, {
      method: "POST",
      headers: { "x-client-request-id": conversation },
      body: body(T1_M1),
    });

  it("empty, refuses the bridge route `no-replay`; after a load the next request is served from it", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, await openProjectReplay(root));
    cleanups.push(() => slot.close());
    const bridge = await startBrowserModelBridge({ port: 0, replay: slot, log: () => undefined });
    cleanups.push(() => bridge.close());
    expect(slot.current()).toBeUndefined();
    const refused = await postTo(bridge.origin);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({
      error: { code: "KST_MODEL_ROUTE_NOT_FOUND", reason: "no-replay" },
    });

    const file = { scenario: SCENARIO, options: { chunkBytes: 64, onDivergence: "continue" } };
    const loaded = await slot.load(file as ReplayFile);
    expect("replay" in loaded && loaded.replay).toBe(slot.current());
    // The file is written, so a later start serves the same replay.
    expect(JSON.parse(await readFile(join(root, REPLAY_FILE_PATH), "utf8"))).toEqual(file);
    expect(await openProjectReplay(root)).toHaveProperty("replay");
    expect(served(await readAnswer(await postTo(bridge.origin))).calls).toEqual([
      "call_t1_m1_c1",
      "call_t1_m1_c2",
    ]);
    expect(slot.current()!.view().state.conversation).toBe("c1");
  });

  it("serves a loaded file that fails its check as the same fault a start reports", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    const bridge = await startBrowserModelBridge({ port: 0, replay: slot, log: () => undefined });
    cleanups.push(() => bridge.close());
    const fault = `${REPLAY_FILE_PATH}: options name "t9.s9", no call of the scenario`;
    expect(await slot.load({ scenario: SCENARIO, options: { until: "t9.s9" } })).toEqual({ fault });
    expect(slot.current()).toBeUndefined();
    expect(slot.opened()).toEqual({ fault });
    expect(await openProjectReplay(root)).toEqual({ fault });
    const refused = await postTo(bridge.origin);
    expect(await refused.json()).toMatchObject({
      error: { reason: "no-replay", message: expect.stringContaining('"t9.s9"') },
    });
  });

  it("replaces the whole served replay on a load: unbound, unchecked, not stopped, the old one stopped", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    const file = { scenario: SCENARIO, options: { chunkBytes: 64, holdBefore: ["t1.s3"] } };
    const fresh = {
      speed: 2,
      paused: false,
      stopped: false,
      checkedThrough: null,
      held: [],
      conversation: null,
    };
    await slot.load(file);
    const first = slot.current()!;
    expect(served(await readAnswer(await first.respond(request(T1_M1)))).calls).toHaveLength(2);
    command(first, { checkedThrough: "t1.s2", speed: 4, stop: true });
    expect(first.view().state).toMatchObject({ conversation: "c1", checkedThrough: "t1.s2" });

    await slot.load(file);
    const second = slot.current()!;
    expect(second).not.toBe(first);
    expect(second.view().state).toEqual(fresh);
    // Another conversation is served by the new replay and binds it; the old one's state stays its own.
    expect(served(await readAnswer(await second.respond(request(T1_M1, "c2")))).calls).toHaveLength(
      2,
    );
    expect(second.view().state.conversation).toBe("c2");
    command(second, { checkedThrough: "t1.s2" });
    // c2's next request holds before t1.s3 until a release, a stop or the replay's close.
    const held = streamed(await second.respond(request(T1_M2, "c2")));
    while (second.view().state.held.length === 0) await settle(5);

    await slot.load(file);
    // Closing the replaced replay stopped it: its held request gets the stop line, never t1.s3.
    await held.ended;
    expect(served({ events: held.events.map(({ event }) => event), done: true })).toEqual({
      calls: [],
      text: STOPPED_TEXT,
    });
    expect(second.view().state).toMatchObject({ stopped: true, held: [] });
    expect(slot.current()!.view().state).toEqual(fresh);
  });

  it("answers the stop line to a request that read the replay before a load and is answered after it", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({ scenario: SCENARIO, options: { chunkBytes: 64 } });
    // What the bridge reads as Pi's request arrives; the load lands before it is answered.
    const read = slot.opened();
    const old = "replay" in read! ? read.replay : undefined;
    await slot.load({ scenario: SCENARIO, options: { chunkBytes: 64 } });
    // Turn 1's first request, and one carrying results no check passed under `stop`: neither is
    // held nor served.
    for (const input of [T1_M1, T1_M2])
      expect(served(await readAnswer(await old!.respond(request(input))))).toEqual({
        calls: [],
        text: STOPPED_TEXT,
      });
    expect(old!.view().state).toMatchObject({ stopped: true, held: [] });
  });

  it("refuses a control command to a replaced replay 409, changing nothing", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({ scenario: SCENARIO });
    const old = slot.current()!;
    await slot.load({ scenario: SCENARIO });
    const refused = await handleProjectReplay(
      new Request("http://127.0.0.1/__karst/project/replay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ loadId: old.view().loadId, speed: 4 }),
      }),
      old,
    );
    expect(refused.status).toBe(409);
    expect(await refused.text()).toBe("project-replay-closed");
    expect(old.view().state.speed).toBe(2);
  });

  it("refuses 409 a command derived from the replay a load replaced, which reaches the new one and changes nothing", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({ scenario: SCENARIO });
    const before = slot.current()!.view().loadId;
    // Two opens of the same file are two loads.
    await slot.load({ scenario: SCENARIO });
    const now = slot.current()!;
    expect(now.view().loadId).not.toBe(before);
    // The gateway serves `slot.current()` per request: a retried post lands on the new replay.
    const retried = await handleProjectReplay(
      new Request("http://127.0.0.1/__karst/project/replay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ loadId: before, checkedThrough: "t1.s2" }),
      }),
      now,
    );
    expect(retried.status).toBe(409);
    expect(await retried.text()).toBe("project-replay-closed");
    expect(now.view().state.checkedThrough).toBeNull();
  });

  it("applies overlapping loads in order: the file and the slot end on the last", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    const scenario = (prompt: string): ReplayFile["scenario"] => ({
      start: { starter: "empty" },
      turns: [{ prompt, messages: [{ text: "done" }] }],
    });
    // The first file's write takes longer than the second's.
    const big = "x".repeat(8_000_000);
    const loads = [slot.load({ scenario: scenario(big) }), slot.load({ scenario: scenario("b") })];
    await Promise.all(loads);
    // Compared by length, so a failure does not print the big prompt.
    expect(
      slot
        .current()!
        .view()
        .prompts.map(({ length }) => length),
    ).toEqual([1]);
    const written = JSON.parse(await readFile(join(root, REPLAY_FILE_PATH), "utf8")) as ReplayFile;
    expect(written.scenario.turns[0]!.prompt.length).toBe(1);
  });
});

describe("a photo call's recorded result", () => {
  const found = {
    revision: 1,
    outcome: "ok",
    photos: [{ id: "p1", description: "bread", width: 3, height: 2, photographer: "A" }],
    diagnostics: [],
  } as const;
  const refused = {
    revision: 1,
    outcome: "refused",
    photos: [],
    diagnostics: [{ code: "KST_PHOTO_SEARCH_UNAVAILABLE" }],
  } as const;
  const PHOTOS: ReplayFile["scenario"] = {
    start: { starter: "empty" },
    turns: [
      {
        prompt: "a bakery",
        messages: [
          {
            calls: [
              { id: "t1.s1", tool: "photo_search", arguments: {}, recorded, result: found },
              { id: "t1.s2", tool: "photo_use", arguments: { ids: ["p1"] }, result: refused },
            ],
          },
          { calls: [{ id: "t1.s3", tool: "photo_search", arguments: {}, recorded }] },
          { text: "done" },
        ],
      },
    ],
  };
  const PHOTO_T1_M1 = [user("a bakery")];
  /** The route's answer to Pi's post for tool call `callId` of `conversation`. */
  const resultOf = async (origin: string, callId: string, tool: string, conversation = "c1") => {
    const response = await fetch(`${origin}/p/replay/result`, {
      method: "POST",
      body: JSON.stringify({ conversation, callId, tool }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const noRecord = (message: string) => ({
    status: 404,
    body: {
      error: {
        code: "KST_MODEL_ROUTE_NOT_FOUND",
        reason: "no-replay-result",
        message: expect.stringContaining(message),
      },
    },
  });

  it("answers the replay's own scripted call with its recorded result, a refusal as recorded, in both hosts", async () => {
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({ scenario: PHOTOS, options: { onDivergence: "continue" } });
    const bridge = await startBrowserModelBridge({ port: 0, replay: slot, log: () => undefined });
    cleanups.push(() => bridge.close());
    const listener = await startReplayListener(slot, { log: () => undefined });
    cleanups.push(() => listener.close());
    const native = listener.baseUrl.slice(0, -"/p/replay".length);
    // Unbound: no conversation's call is the replay's yet.
    expect(await resultOf(bridge.origin, "call_t1_m1_c1", "photo_search")).toMatchObject(
      noRecord("another conversation"),
    );
    expect(
      served(await readAnswer(await slot.current()!.respond(request(PHOTO_T1_M1)))).calls,
    ).toEqual(["call_t1_m1_c1", "call_t1_m1_c2"]);
    for (const origin of [bridge.origin, native]) {
      // Pi names a call `<call id>|<item id>`.
      expect(await resultOf(origin, "call_t1_m1_c1|fc_t1_m1_c1", "photo_search")).toEqual({
        status: 200,
        body: found,
      });
      expect(await resultOf(origin, "call_t1_m1_c2|fc_t1_m1_c2", "photo_use")).toEqual({
        status: 200,
        body: refused,
      });
    }
    // Another conversation, another tool, an unknown call, a call not served yet, then served
    // with no recorded result, and a body over the cap, in both hosts.
    expect(await resultOf(bridge.origin, "call_t1_m1_c1", "photo_search", "c2")).toMatchObject(
      noRecord("another conversation"),
    );
    expect(await resultOf(bridge.origin, "call_t1_m1_c1", "photo_use")).toMatchObject(
      noRecord("no recorded photo_use result for call_t1_m1_c1"),
    );
    expect(await resultOf(bridge.origin, "call_x", "photo_search")).toMatchObject(
      noRecord("the replay has not served call_x"),
    );
    expect(await resultOf(bridge.origin, "call_t1_m2_c1", "photo_search")).toMatchObject(
      noRecord("the replay has not served call_t1_m2_c1"),
    );
    const PHOTO_T1_M2 = [
      ...PHOTO_T1_M1,
      called("call_t1_m1_c1", "photo_search"),
      called("call_t1_m1_c2", "photo_use"),
      output("call_t1_m1_c1"),
      output("call_t1_m1_c2"),
    ];
    expect(
      served(await readAnswer(await slot.current()!.respond(request(PHOTO_T1_M2)))).calls,
    ).toEqual(["call_t1_m2_c1"]);
    expect(await resultOf(bridge.origin, "call_t1_m2_c1", "photo_search")).toMatchObject(
      noRecord("no recorded photo_search result for call_t1_m2_c1"),
    );
    for (const origin of [bridge.origin, native]) {
      const large = await fetch(`${origin}/p/replay/result`, {
        method: "POST",
        body: JSON.stringify({
          conversation: "c1",
          callId: "call_t1_m1_c1",
          tool: "photo_search",
          pad: "x".repeat(4_096),
        }),
      });
      expect({ status: large.status, body: await large.json() }).toMatchObject(
        noRecord("over 4096 bytes"),
      );
    }
    // A stop leaves a call issued before it answered; a load closes the replay, and the next one
    // is unbound until its own conversation posts.
    command(slot.current()!, { stop: true });
    expect((await resultOf(bridge.origin, "call_t1_m1_c1", "photo_search")).status).toBe(200);
    const closed = slot.current()!;
    await slot.load({ scenario: PHOTOS });
    expect(
      closed.result({ conversation: "c1", callId: "call_t1_m1_c1", tool: "photo_search" }),
    ).toEqual({ fault: "the replay was closed" });
    expect(await resultOf(bridge.origin, "call_t1_m1_c1", "photo_search")).toMatchObject(
      noRecord("another conversation"),
    );
    await readAnswer(await slot.current()!.respond(request(PHOTO_T1_M1, "c3")));
    expect(await resultOf(bridge.origin, "call_t1_m1_c1", "photo_search", "c3")).toEqual({
      status: 200,
      body: found,
    });
  });

  it("answers a served data_create with its recorded ids, or null when it recorded none", async () => {
    const ids = ["713c0d3d-7516-8f92-9839-4f02682160e5"];
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({
      scenario: {
        start: { starter: "empty" },
        turns: [
          {
            prompt: "a bakery",
            messages: [
              {
                calls: [
                  {
                    id: "t1.s1",
                    tool: "data_create",
                    arguments: { collection: "cakes", data: [{ name: "a" }] },
                    result: { ids },
                  },
                  {
                    id: "t1.s2",
                    tool: "data_create",
                    arguments: { collection: "cakes", data: [] },
                  },
                ],
              },
              { text: "done" },
            ],
          },
        ],
      },
    });
    const listener = await startReplayListener(slot, { log: () => undefined });
    cleanups.push(() => listener.close());
    const native = listener.baseUrl.slice(0, -"/p/replay".length);
    await readAnswer(await slot.current()!.respond(request(PHOTO_T1_M1)));
    expect(await resultOf(native, "call_t1_m1_c1|fc_t1_m1_c1", "data_create")).toEqual({
      status: 200,
      body: { ids },
    });
    expect(await resultOf(native, "call_t1_m1_c2", "data_create")).toEqual({
      status: 200,
      body: null,
    });
    // Asked as another tool, the recorded ids are no answer.
    expect(await resultOf(native, "call_t1_m1_c1", "photo_search")).toMatchObject(
      noRecord("no recorded photo_search result for call_t1_m1_c1"),
    );
  });

  it("answers a served app_act with its recorded step results, or null when it recorded none", async () => {
    const steps = [{ kind: "click", outcome: "target-covered", detail: "covered by html.dark" }];
    // No snapshot id: an untranslated one would leave the call unserved.
    const act = { intent: "Restore the deal", steps: [{ kind: "click", t: 1 }] };
    const root = await projectRoot();
    const slot = createProjectReplaySlot(root, undefined);
    cleanups.push(() => slot.close());
    await slot.load({
      scenario: {
        start: { starter: "empty" },
        turns: [
          {
            prompt: "a bakery",
            messages: [
              {
                calls: [
                  { id: "t1.s1", tool: "app_act", arguments: act, result: { steps } },
                  { id: "t1.s2", tool: "app_act", arguments: act },
                ],
              },
              { text: "done" },
            ],
          },
        ],
      },
    });
    const listener = await startReplayListener(slot, { log: () => undefined });
    cleanups.push(() => listener.close());
    const native = listener.baseUrl.slice(0, -"/p/replay".length);
    await readAnswer(await slot.current()!.respond(request(PHOTO_T1_M1)));
    expect(await resultOf(native, "call_t1_m1_c1|fc_t1_m1_c1", "app_act")).toEqual({
      status: 200,
      body: { steps },
    });
    expect(await resultOf(native, "call_t1_m1_c2", "app_act")).toEqual({ status: 200, body: null });
  });
});

describe("recorded codes Karst no longer defines", () => {
  it("marks them retired in the view, so Helm's check reads no divergence there", async () => {
    // Recorded when `source_read` still returned the template read notice, since removed.
    const old = { status: "read", codes: ["KST_READ_INSIDE_TEMPLATE_INSTANCE", "KST_TYPE_ERROR"] };
    const [first] = SCENARIO.turns;
    const [message, ...rest] = first!.messages;
    const [guidance, read] = message!.calls!;
    const scenario: ReplayFile["scenario"] = {
      ...SCENARIO,
      turns: [
        {
          ...first!,
          messages: [{ ...message!, calls: [guidance!, { ...read!, recorded: old }] }, ...rest],
        },
        ...SCENARIO.turns.slice(1),
      ],
    };
    const replayOpened = await openProjectReplay(await projectRoot({ scenario }));
    if (replayOpened === undefined || !("replay" in replayOpened)) throw new Error("no replay");
    cleanups.push(() => replayOpened.replay.close());
    const calls = replayOpened.replay.view().calls;
    expect(calls.find((call) => call.id === "t1.s2")!.recorded).toEqual({
      ...old,
      retired: ["KST_READ_INSIDE_TEMPLATE_INSTANCE"],
    });
    expect(calls.find((call) => call.id === "t1.s1")!.recorded).toEqual(recorded);
  });
});
