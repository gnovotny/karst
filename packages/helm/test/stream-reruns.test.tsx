// @vitest-environment jsdom
// What a streamed delta re-runs in the real Helm (BUGS #6621), counted by the nearest component that
// owns each re-run computation. A delta changes the conversation's messages and nothing else the
// composer, the pickers, the panel's frame or the dock's host show.
import { OBSERVE } from "solid-js";
import { beforeAll, expect, test } from "vitest";

import type { PiEvent } from "@karst/chat/protocol";
import { streamedTurn } from "../../chat/test/helpers/streamed-turn";
import { mountHelmPage, ownerOf } from "./helpers/helm-page";

interface Attribution {
  readonly attribution: { enable(options: { log: boolean }): () => void; disable(): void };
}
// Through a variable: the type checker does not resolve the kernel's dev-only entry.
const ATTRIBUTION: string = "solid-js/attribution";
// Re-run records come only while attribution is on.
const { attribution } = (await import(ATTRIBUTION)) as Attribution;

/** Re-runs per streamed delta of a turn with `calls` finished calls, by owning component. */
async function rerunsPerDelta(calls: number): Promise<Map<string, number>> {
  const turn = streamedTurn({ calls, thinkingChars: 40, streamedArgsChars: 80, replyChars: 80 });
  const page = await mountHelmPage(turn.before);
  const runs = new Map<string, number>();
  const stop = OBSERVE!.records.subscribe("rerun", (_event, live) => {
    const owner = ownerOf(live) ?? "(none)";
    runs.set(owner, (runs.get(owner) ?? 0) + 1);
  });
  const deltas = turn.deltas.map((input) => (input as { event: PiEvent }).event);
  attribution.enable({ log: false });
  try {
    for (const event of deltas) await page.push(event);
  } finally {
    attribution.disable();
    stop();
    page.dispose();
  }
  return new Map([...runs].map(([owner, count]) => [owner, count / deltas.length]));
}

let few: Map<string, number>;
let many: Map<string, number>;
beforeAll(async () => {
  few = await rerunsPerDelta(4);
  many = await rerunsPerDelta(16);
  // Counted at all: the turn's live card re-runs on every delta.
  expect(per(many, "TurnView")).toBeGreaterThan(0);
}, 120_000);
const per = (runs: Map<string, number>, owner: string): number => runs.get(owner) ?? 0;

test("a streamed delta re-runs nothing in the composer, its pickers, the triggers or the chat's provider", () => {
  // Each read the whole Helm state, written per delta; now each reads the fields it shows.
  const quiet = [
    "Composer",
    "ComposerInput",
    "ChatComposer",
    "ChatCardComposer",
    "ChatModelPicker",
    "ChatRoutePicker",
    "RouteIcon",
    "ChatQueueView",
    "ChatContextMeter",
    "ChatProvider",
    "VersionsMenu",
    "PopoverTrigger",
    "TooltipTrigger",
  ];
  expect(Object.fromEntries(quiet.map((owner) => [owner, per(many, owner)]))).toEqual(
    Object.fromEntries(quiet.map((owner) => [owner, 0])),
  );
  // Its one memo of whether the chat has messages, in the panel's composer and the dock's.
  expect(per(many, "ChatInstructionSetPicker")).toBeLessThanOrEqual(2);
});

test("the panel's body and the dock's host re-run only what reads the messages", () => {
  // The conversation's rows, the workspace's tool parts, the turn count, the replay's model and
  // sent turn; the dock's turns, waiting key and lines.
  expect(per(many, "PanelBody")).toBeLessThanOrEqual(6);
  expect(per(many, "DockHost")).toBeLessThanOrEqual(8);
});

test("what a delta re-runs does not grow with the turn's finished calls", () => {
  const grown = [...many.keys()].filter((owner) => per(many, owner) > per(few, owner) + 0.25);
  expect(
    Object.fromEntries(grown.map((owner) => [owner, [per(few, owner), per(many, owner)]])),
  ).toEqual({});
});
