// The composer's context ring, below the DOM: whether it shows, its used share, the compaction
// point, its tone, its text and when Compact now waits.
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";

import {
  compactHeldBy,
  compactionRunning,
  contextWords,
  createContextReading,
  readContext,
  ringLevel,
  type ContextReading,
} from "../src/context-usage";
import type { HelmContextUsageV1, HelmNotice } from "../src/protocol";
import { initialHelmState, type HelmState } from "../src/state";

const WINDOW = 200_000;
/** Pi's default: the window less its 16,384-token reserve. */
const PI_DEFAULT_AT = WINDOW - 16_384;

function stateWith(
  contextUsage: HelmContextUsageV1 | null,
  rest: Partial<HelmState> = {},
): HelmState {
  return { ...initialHelmState, contextUsage, ...rest };
}

function view(tokens: number, autoCompactAt: ContextReading["autoCompactAt"]): ContextReading {
  return {
    usedTokens: tokens,
    windowTokens: WINDOW,
    share: Math.min(1, tokens / WINDOW),
    autoCompactAt,
    compacting: false,
  };
}

const started: HelmNotice = { kind: "compaction", reason: "manual", outcome: "started" };
const completed: HelmNotice = {
  kind: "compaction",
  reason: "manual",
  outcome: "completed",
  tokensBefore: 180_000,
};

describe("the context ring", () => {
  it("shows only a count Pi reported, and not for a classifier-only chat", () => {
    const usage = { tokens: 41_200, contextWindow: WINDOW, autoCompactAt: PI_DEFAULT_AT };
    expect(readContext(stateWith(usage))).toStrictEqual({
      usedTokens: 41_200,
      windowTokens: WINDOW,
      share: 41_200 / WINDOW,
      autoCompactAt: PI_DEFAULT_AT / WINDOW,
      compacting: false,
    });
    // No Pi yet, no model, or right after a compaction: nothing to show, and nothing estimated.
    expect(readContext(stateWith(null))).toBeUndefined();
    expect(
      readContext(
        stateWith(usage, { route: { requested: "classifier-only", effective: "classifier" } }),
      ),
    ).toBeUndefined();
    // `requested` is the route the chat follows: its own override, else the project route, which
    // the service republishes when it changes; before a turn nothing is in effect.
    expect(
      readContext(stateWith(usage, { route: { requested: "classifier-only", effective: null } })),
    ).toBeUndefined();
    expect(
      readContext(stateWith(usage, { route: { requested: "agent", effective: "agent" } })),
    ).toBeDefined();
    expect(readContext(stateWith({ ...usage, autoCompactAt: "off" }))?.autoCompactAt).toBe("off");
  });

  it("reads a compaction as running from Pi's last compaction notice while Pi is up", () => {
    expect(compactionRunning(stateWith(null, { notices: [started] }))).toBe(true);
    expect(compactionRunning(stateWith(null, { notices: [started, completed] }))).toBe(false);
    const notify: HelmNotice = { kind: "notify", level: "info", message: "later" };
    expect(compactionRunning(stateWith(null, { notices: [completed, started, notify] }))).toBe(
      true,
    );
    expect(compactionRunning(stateWith(null, { notices: [started], connection: "ended" }))).toBe(
      false,
    );
    expect(compactionRunning(initialHelmState)).toBe(false);
    // Pi died in a compaction and a new Pi runs: the old start says nothing of it.
    const ended: HelmNotice = { kind: "session-ended", exitCode: 1, signal: null };
    expect(
      compactionRunning(stateWith(null, { notices: [started, ended], connection: "running" })),
    ).toBe(false);
    // The new Pi compacts in its turn.
    expect(
      compactionRunning(
        stateWith(null, { notices: [started, ended, started], connection: "running" }),
      ),
    ).toBe(true);
  });

  it("clamps the used share to the window", () => {
    const share = (tokens: number, contextWindow: number) =>
      readContext(stateWith({ tokens, contextWindow, autoCompactAt: "off" }))?.share;
    expect(share(50_000, WINDOW)).toBe(0.25);
    expect(share(250_000, WINDOW)).toBe(1);
    expect(share(1, 0)).toBe(0);
  });

  it("stays quiet below 45%, warns 8 points before the compaction point, and is danger only when nothing compacts", () => {
    const at = PI_DEFAULT_AT / WINDOW; // 91.8%
    expect(ringLevel(view(89_000, at))).toBe("quiet");
    expect(ringLevel(view(91_000, at))).toBe("normal");
    expect(ringLevel(view(167_000, at))).toBe("normal");
    expect(ringLevel(view(168_000, at))).toBe("warning");
    expect(ringLevel(view(200_000, at))).toBe("warning");
    // An early compaction point warns before the quiet share ends.
    expect(ringLevel(view(70_000, 0.4))).toBe("warning");
    // Nothing compacts: warning from 84%, danger from 92%.
    expect(ringLevel(view(167_000, "off"))).toBe("normal");
    expect(ringLevel(view(169_000, "off"))).toBe("warning");
    expect(ringLevel(view(183_000, "off"))).toBe("warning");
    expect(ringLevel(view(185_000, "off"))).toBe("danger");
    // Unknown settings: warning from 84%, never danger.
    expect(ringLevel(view(169_000, "unknown"))).toBe("warning");
    expect(ringLevel(view(199_000, "unknown"))).toBe("warning");
  });

  it("puts each exact boundary on the louder side", () => {
    // 45%: quiet ends.
    expect(ringLevel(view(89_999, "off"))).toBe("quiet");
    expect(ringLevel(view(90_000, "off"))).toBe("normal");
    // 84% with no known compaction point: 0.92 - 0.84 is not exactly 0.08 in floating point.
    expect(ringLevel(view(167_999, "off"))).toBe("normal");
    expect(ringLevel(view(168_000, "off"))).toBe("warning");
    expect(ringLevel(view(167_999, "unknown"))).toBe("normal");
    expect(ringLevel(view(168_000, "unknown"))).toBe("warning");
    // 8 points before a real compaction point: 183,616 - 16,000 tokens.
    const at = PI_DEFAULT_AT / WINDOW;
    expect(ringLevel(view(167_615, at))).toBe("normal");
    expect(ringLevel(view(167_616, at))).toBe("warning");
    expect(ringLevel(view(161_999, 0.89))).toBe("normal");
    expect(ringLevel(view(162_000, 0.89))).toBe("warning");
    // 92% with nothing compacting: danger starts.
    expect(ringLevel(view(183_999, "off"))).toBe("warning");
    expect(ringLevel(view(184_000, "off"))).toBe("danger");
  });

  it("writes the name, the percent, the compact token counts and the compaction note", () => {
    const words = contextWords(view(41_200, PI_DEFAULT_AT / WINDOW));
    expect(words.percent).toBe("21%");
    expect(words.name).toBe("Context 21% full");
    expect(words.tokens).toBe("41.2K / 200K tokens");
    expect(contextWords({ ...view(812, "off"), windowTokens: 1_048_576 }).tokens).toBe(
      "812 / 1M tokens",
    );
    expect(words.note).toBe("Pi compacts this chat automatically at 92%.");
    expect(contextWords({ ...view(1, "off"), compacting: true }).name).toBe("Compacting context");
    expect(contextWords(view(1, "off")).note).toBe("Nothing compacts this chat automatically.");
    expect(contextWords(view(1, "unknown")).note).toMatch(/could not be read/);
  });

  it("holds Compact now while Pi compacts or a turn runs, since Pi's compact aborts the turn", () => {
    const idle = view(150_000, "off");
    expect(compactHeldBy(initialHelmState, idle)).toBeNull();
    expect(compactHeldBy(initialHelmState, { ...idle, compacting: true })).toMatch(/compacting/);
    expect(compactHeldBy(stateWith(null, { connection: "running" }), idle)).toMatch(/running turn/);
    expect(
      compactHeldBy(
        stateWith(null, { classifierTurn: { turnId: "c1", mode: "chat", stage: "running" } }),
        idle,
      ),
    ).toMatch(/running turn/);
  });
});

describe("the ring's reading as state updates", () => {
  it("keeps its reading across an update that changes no figure, and follows one that does", () => {
    const usage = { tokens: 41_200, contextWindow: WINDOW, autoCompactAt: PI_DEFAULT_AT };
    const [state, setState] = createSignal<HelmState>(stateWith(usage));
    const seen: (ContextReading | undefined)[] = [];
    const dispose = createRoot((dispose) => {
      const reading = createContextReading(state);
      createEffect(reading, (value) => {
        seen.push(value);
      });
      return dispose;
    });
    flush();
    expect(seen).toHaveLength(1);
    // A streamed delta: a new state object whose usage and notices are as they were.
    setState(stateWith(usage, { connection: "running" }));
    flush();
    expect(seen).toHaveLength(1);
    // Warm = cold: each figure change gives the reading a fresh read gives.
    const grown = { ...usage, tokens: 52_000 };
    setState(stateWith(grown, { connection: "running" }));
    flush();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toStrictEqual(readContext(state()));
    setState(stateWith(grown, { connection: "running", notices: [started] }));
    flush();
    expect(seen).toHaveLength(3);
    expect(seen[2]).toStrictEqual(readContext(state()));
    expect(seen[2]?.compacting).toBe(true);
    setState(stateWith(null));
    flush();
    expect(seen).toHaveLength(4);
    expect(seen[3]).toBeUndefined();
    dispose();
  });
});
