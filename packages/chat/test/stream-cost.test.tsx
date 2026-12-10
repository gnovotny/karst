// @vitest-environment jsdom
// What a streamed delta costs the transcript (BUGS #6621): a long turn streams its last message in
// 4-character deltas, each published and flushed alone, as the conversation stream delivers them.
// A delta re-runs what it changed: the computations it re-runs do not grow with the turn's
// finished rows. The measurement case runs only under KARST_RECORD_MEASUREMENTS=1 and prints.
import { writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";

import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";

import { turnActivity, type ActivityTurn } from "../src/activity-model";
import { createSnapshotSignal } from "../src/snapshot-signal";
import { reduceHelm, type HelmState } from "../src/state";
import { Transcript } from "../src/transcript";
import { streamedTurn, type StreamedTurn } from "./helpers/streamed-turn";

const RECORD = process.env.KARST_RECORD_MEASUREMENTS === "1";

/**
 * The kernel's re-run attribution (dev builds). Imported by a computed specifier: its source reads
 * the kernel's build globals, which this package's typecheck does not declare.
 */
interface Attribution {
  readonly attribution: { enable(options: { log: boolean }): () => void; disable(): void };
  readonly costs: () => { readonly scopes: readonly { readonly runs: number }[] };
}
const ATTRIBUTION: string = "solid-js/attribution";
const { attribution, costs } = (await import(ATTRIBUTION)) as Attribution;

const mounted = new Set<() => void>();
afterEach(() => {
  for (const dispose of mounted) dispose();
  mounted.clear();
  attribution.disable();
  vi.useRealTimers();
});

/** The states the open message's deltas make from `before`, one per delta. */
function statesOf(turn: StreamedTurn, before: HelmState = turn.before): HelmState[] {
  const states: HelmState[] = [];
  let state = before;
  for (const delta of turn.deltas) states.push((state = reduceHelm(state, delta)));
  return states;
}

/**
 * `state` with each finished message's parts read through a proxy that counts every property read:
 * what a delta reads of the turn's finished parts. The open message is the last.
 */
function countingReads(state: HelmState): { state: HelmState; reads: () => number } {
  let reads = 0;
  const counted = <T extends object>(part: T): T =>
    new Proxy(
      { ...part },
      {
        get(target, name, receiver) {
          reads += 1;
          return Reflect.get(target, name, receiver) as unknown;
        },
      },
    );
  const messages = state.messages.map((message, index) =>
    index === state.messages.length - 1 || !("parts" in message)
      ? message
      : { ...message, parts: message.parts.map(counted) },
  ) as HelmState["messages"];
  return { state: { ...state, messages }, reads: () => reads };
}

/** The transcript of `before`, mounted and settled; `write` publishes a later state. */
async function mount(before: HelmState) {
  const [read, write] = createSnapshotSignal(before);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <Transcript
        messages={read().messages}
        openQuestions={read().openQuestions}
        classifierWaiting={read().classifierWaiting}
        classifierTurn={read().classifierTurn}
        running={read().connection === "running"}
      />
    ),
    host,
  );
  mounted.add(() => {
    dispose();
    host.remove();
  });
  flush();
  // The answer's Markdown loads before the list commits.
  for (let wait = 0; wait < 100 && host.querySelector("[data-activity-turn]") === null; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    flush();
  }
  expect(host.querySelector("[data-activity-turn]")).not.toBeNull();
  return { host, write };
}

/**
 * What publishing a turn's streamed deltas costs, past the first two (they open the message's
 * parts): the transcript's re-run computations, and the reads of the turn's finished parts by the
 * activity model alone and by the transcript.
 */
async function streamWork(
  calls: number,
): Promise<{ runs: number; modelReads: number; transcriptReads: number }> {
  // A turn's elapsed time is read from the clock: a second passing mid-stream re-renders it.
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  const turn = streamedTurn({
    calls,
    thinkingChars: 40,
    streamedArgsChars: 80,
    replyChars: 40,
  });
  const { state: before, reads } = countingReads(turn.before);

  // The model alone, on states of its own: one build is shared per messages array.
  const model = statesOf(turn, before);
  let turns = turnActivity({ ...input(before), openQuestions: [] });
  for (const state of model.slice(0, 2))
    turns = turnActivity({ ...input(state), openQuestions: [] }, turns);
  let start = reads();
  for (const state of model.slice(2))
    turns = turnActivity({ ...input(state), openQuestions: [] }, turns);
  const modelReads = reads() - start;

  const { write } = await mount(before);
  const states = statesOf(turn, before);
  for (const state of states.slice(0, 2)) {
    write(state);
    flush();
  }
  attribution.enable({ log: false });
  start = reads();
  for (const state of states.slice(2)) {
    write(state);
    flush();
  }
  const transcriptReads = reads() - start;
  const runs = costs().scopes.reduce((sum, scope) => sum + scope.runs, 0);
  attribution.disable();
  return { runs, modelReads, transcriptReads };
}

test("a streamed delta's work does not grow with the turn's length", async () => {
  // Every delta re-created the live turn, and each finished row read the new turn object through
  // its props, so a delta re-ran every row's computations. And the activity model finished the
  // live turn again on every delta, walking each of its messages and rows (BUGS #6621). Both are
  // work in the turn's length per delta.
  const short = await streamWork(20);
  const long = await streamWork(160);
  expect(long).toEqual(short);
});

test.skipIf(!RECORD)(
  "per-delta cost of a long streamed turn",
  async () => {
    const calls = Number(process.env.STREAM_COST_CALLS ?? "40");
    const turn = streamedTurn({ calls, streamedArgsChars: 4000 });
    const states = statesOf(turn);
    const n = states.length;

    const { write } = await mount(turn.before);
    const session = new Session();
    const profile = process.env.STREAM_COST_PROFILE;
    if (profile !== undefined) {
      session.connect();
      await session.post("Profiler.enable");
      await session.post("Profiler.setSamplingInterval", { interval: 100 });
      await session.post("Profiler.start");
    }
    // STREAM_COST_BATCH states per flush: the deltas one read of the stream delivers together.
    const batch = Number(process.env.STREAM_COST_BATCH ?? "1");
    let start = performance.now();
    for (const [index, next] of states.entries()) {
      write(next);
      if ((index + 1) % batch === 0 || index === n - 1) flush();
    }
    const rendered = (performance.now() - start) / n;
    if (profile !== undefined) {
      const { profile: result } = await session.post("Profiler.stop");
      writeFileSync(profile, JSON.stringify(result));
      session.disconnect();
    }
    // The model alone, as the view that builds first calls it: a fresh input misses the build
    // the transcript left for the view that builds second.
    let turns: readonly ActivityTurn[] = turnActivity({ ...input(turn.before), openQuestions: [] });
    start = performance.now();
    for (const next of states) turns = turnActivity({ ...input(next), openQuestions: [] }, turns);
    const model = (performance.now() - start) / n;
    console.log(
      `stream-cost calls=${String(calls)} batch=${String(batch)} deltas=${String(n)} model=${model.toFixed(3)} ms/delta transcript=${rendered.toFixed(3)} ms/delta`,
    );
  },
  600_000,
);

function input(state: HelmState) {
  return {
    messages: state.messages,
    openQuestions: state.openQuestions,
    classifierWaiting: state.classifierWaiting,
    classifierTurn: state.classifierTurn,
    running: state.connection === "running",
  };
}
