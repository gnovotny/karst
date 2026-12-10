// @vitest-environment jsdom
// What a streamed delta costs the dock's pane card (BUGS #6621): each delta gives the card a new
// turn and its host a new `replay`; a delta that leaves what the card says alone re-applies no
// button's props (a catalog Button's spread re-reads every prop getter).
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { expect, test } from "vitest";

import { turnActivity, type ActivityTurn } from "@karst/chat/activity-model";
import { reduceHelm, type HelmState } from "@karst/chat/state";
import { streamedTurn } from "../../chat/test/helpers/streamed-turn";
import { DockTurnCard } from "../src/panel/dock-turn-card";

interface Attribution {
  readonly attribution: { enable(options: { log: boolean }): () => void; disable(): void };
  readonly costs: () => {
    readonly scopes: readonly { readonly name: string; readonly runs: number }[];
  };
}
// Through a variable: the type checker does not resolve the kernel's dev-only entry.
const ATTRIBUTION: string = "solid-js/attribution";
const { attribution, costs } = (await import(ATTRIBUTION)) as Attribution;

/** The last turn after each of a streamed turn's deltas. */
function streamedTurns(): ActivityTurn[] {
  const turn = streamedTurn({ calls: 6, thinkingChars: 40, streamedArgsChars: 80, replyChars: 40 });
  const input = (state: HelmState) => ({
    messages: state.messages,
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    running: state.connection === "running",
  });
  let state = turn.before;
  let turns = turnActivity(input(state));
  return turn.deltas.map((delta) => {
    state = reduceHelm(state, delta);
    turns = turnActivity(input(state), turns);
    return turns.at(-1)!;
  });
}

test("a streamed delta re-applies none of the pane card's button props", () => {
  const lasts = streamedTurns();
  const [current, setCurrent] = createSignal(lasts[0]!);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <DockTurnCard
        turn={current()}
        onCompose={() => undefined}
        stoppable
        onStop={() => undefined}
        onOpen={() => undefined}
        // A new object on every delta, as the dock host's.
        replay={current().live ? { paused: false, onPause: () => undefined } : undefined}
      />
    ),
    host,
  );
  flush();
  attribution.enable({ log: false });
  for (const next of lasts.slice(1).filter((turn) => turn.live)) {
    setCurrent(next);
    flush();
  }
  const spreads = costs()
    .scopes.filter((scope) => scope.name.endsWith(".spread"))
    .reduce((sum, scope) => sum + scope.runs, 0);
  attribution.disable();
  dispose();
  host.remove();
  expect(spreads).toBe(0);
});

test("the pause button follows the replay through new replay objects", () => {
  const turn = streamedTurns().find((each) => each.live)!;
  const [paused, setPaused] = createSignal(false);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <DockTurnCard
        turn={turn}
        onCompose={() => undefined}
        stoppable
        onStop={() => undefined}
        onOpen={() => undefined}
        // A new object on each read, as the dock host's.
        replay={{ paused: paused(), onPause: () => setPaused(!paused()) }}
      />
    ),
    host,
  );
  flush();
  const pause = host.querySelector<HTMLButtonElement>('[data-helm-dock-card-action="pause"]')!;
  const state = () => [pause.getAttribute("aria-label"), pause.querySelector("path") !== null];
  expect(state()).toEqual(["Pause replay", false]);
  pause.click();
  flush();
  expect(state()).toEqual(["Resume replay", true]);
  pause.click();
  flush();
  expect(state()).toEqual(["Pause replay", false]);
  dispose();
  host.remove();
});
