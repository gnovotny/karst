import { describe, expect, it } from "vitest";

import {
  latestTerminalPiSession,
  TerminalPiSessionSelectionError,
} from "../src/project/terminal-pi-session.js";

const session = (id: string, modified: string) => ({
  id,
  path: `/trusted/pi/${id}.jsonl`,
  preview: id,
  created: modified,
  modified,
});

describe("terminal Pi exact session selection", () => {
  it("chooses the unique latest project catalogue entry for --continue", () => {
    expect(
      latestTerminalPiSession([
        session("older", "2026-09-01T00:00:00.000Z"),
        session("newer", "2026-09-02T00:00:00.000Z"),
      ]),
    ).toEqual(session("newer", "2026-09-02T00:00:00.000Z"));
  });

  it("refuses an empty or ambiguous latest target before Pi can create a fallback", () => {
    expect(() => latestTerminalPiSession([])).toThrow(TerminalPiSessionSelectionError);
    expect(() =>
      latestTerminalPiSession([
        session("a", "2026-09-02T00:00:00.000Z"),
        session("b", "2026-09-02T00:00:00.000Z"),
      ]),
    ).toThrowError(/ambiguous/u);
  });
});
