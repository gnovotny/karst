// The footer status's text: link states only. A running turn shows in its card and live line, so
// the status never adds a second "Thinking…" (EmDash Build `test/build-details-ui.test.tsx:2525`).
import { describe, expect, test } from "vitest";
import { initialHelmState, type HelmState } from "@karst/chat/state";
import {
  createLinkLinePacer,
  linkFailureText,
  linkStatusText,
  MIN_STATUS_MS,
  type LinkLine,
} from "../src/panel/link-status";

const state = (fields: Partial<HelmState> = {}): HelmState => ({ ...initialHelmState, ...fields });

describe("linkStatusText", () => {
  test("names each link state, and Starting while the session starts", () => {
    expect(linkStatusText({ link: "idle", state: state() })).toBeNull();
    expect(linkStatusText({ link: "connecting", state: state() })).toBe("Connecting…");
    expect(linkStatusText({ link: "retrying", state: state() })).toBe("Reconnecting…");
    expect(linkStatusText({ link: "closed", state: state() })).toBe("Disconnected");
    expect(linkStatusText({ link: "open", state: state({ connection: "starting" }) })).toBe(
      "Starting…",
    );
  });

  test("a running turn and a classifier turn add nothing to the status", () => {
    expect(linkStatusText({ link: "open", state: state({ connection: "running" }) })).toBeNull();
    expect(
      linkStatusText({
        link: "open",
        state: state({ classifierTurn: { turnId: "ct1", mode: "chat", stage: "running" } }),
      }),
    ).toBeNull();
  });

  test("a retry's cause reads in plain words and keeps the raw cause", () => {
    expect(linkFailureText("stream mux ended")).toBe(
      "The connection to the service failed (stream mux ended).",
    );
  });
});

describe("createLinkLinePacer", () => {
  const line = (text: string, closed = false): LinkLine => ({ text, closed, failure: null });
  const clock = () => {
    let now = 0;
    const timers: { at: number; run: () => void }[] = [];
    return {
      clock: {
        now: () => now,
        setTimeout: (run: () => void, ms: number) => {
          const timer = { at: now + ms, run };
          timers.push(timer);
          return timer;
        },
        clearTimeout: (handle: unknown) => {
          timers.splice(timers.indexOf(handle as (typeof timers)[number]), 1);
        },
      },
      advance(ms: number) {
        now += ms;
        for (const timer of timers.filter((t) => t.at <= now)) {
          timers.splice(timers.indexOf(timer), 1);
          timer.run();
        }
      },
    };
  };

  test("a busy line shows at least MIN_STATUS_MS before the next busy line; the latest pending wins", () => {
    const time = clock();
    const shown: (string | null)[] = [];
    const pacer = createLinkLinePacer(null, (l) => shown.push(l?.text ?? null), time.clock);
    pacer.update(line("Connecting…"));
    time.advance(100);
    pacer.update(line("Starting…"));
    pacer.update(line("Reconnecting…"));
    expect(shown).toEqual(["Connecting…"]);
    time.advance(MIN_STATUS_MS - 100);
    expect(shown).toEqual(["Connecting…", "Reconnecting…"]);
  });

  test("an empty status or Disconnected shows at once and drops a waiting line", () => {
    const time = clock();
    const shown: (string | null)[] = [];
    const pacer = createLinkLinePacer(null, (l) => shown.push(l?.text ?? null), time.clock);
    pacer.update(line("Connecting…"));
    pacer.update(line("Starting…"));
    pacer.update(null);
    time.advance(MIN_STATUS_MS);
    expect(shown).toEqual(["Connecting…", null]);
    pacer.update(line("Reconnecting…"));
    pacer.update(line("Disconnected", true));
    expect(shown).toEqual(["Connecting…", null, "Reconnecting…", "Disconnected"]);
  });
});
