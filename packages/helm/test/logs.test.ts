// The Logs tab below the DOM: ANSI parsing, the bounded view, its filter, the channel, and where
// the tab shows.
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import { describe, expect, test, vi } from "vitest";
import { HELM_TABS, helmTabsFor } from "../src/panel/helm-shell";
import { ANSI_RESET, ansiSpanClass, parseAnsi } from "../src/panel/logs-ansi";
import { createLogsChannel, readLogsResponse } from "../src/panel/logs-channel";
import {
  filterLogRows,
  INITIAL_LOGS_VIEW,
  LOGS_MAX_CHARS,
  LOGS_MAX_ROWS,
  logLineLevel,
  logsAfterReply,
  logsFilterStatus,
  NO_LOGS_FILTER,
  type LogRow,
  type LogsFilter,
  type LogsView,
} from "../src/panel/logs-model";
import { PROJECT_LOGS_PATH, type ProjectLogsReadV1 } from "../src/project-logs-protocol";

const ESC = "\x1b";
const read = (
  lines: readonly string[],
  cursor: number,
  truncated = false,
): { readonly kind: "served"; readonly value: ProjectLogsReadV1 } => ({
  kind: "served",
  value: { revision: 1, lines, cursor, truncated },
});
const texts = (view: LogsView) =>
  view.rows.map((row) => row.spans.map((span) => span.text).join(""));

describe("parseAnsi", () => {
  test("leaves plain text alone", () => {
    expect(parseAnsi("revision 3 serving")).toEqual({
      spans: [{ text: "revision 3 serving" }],
      style: ANSI_RESET,
    });
  });

  test("styles text and resets it", () => {
    const { spans, style } = parseAnsi(`a${ESC}[1;31mb${ESC}[0mc`);
    expect(spans).toEqual([
      { text: "a" },
      { text: "b", bold: true, colorClass: "text-(--ansi-red)" },
      { text: "c" },
    ]);
    expect(style).toEqual({});
    expect(ansiSpanClass(spans[1]!)).toBe("text-(--ansi-red) font-bold");
  });

  test("carries the style across lines", () => {
    const first = parseAnsi(`${ESC}[32mstarted`);
    const second = parseAnsi(`still green${ESC}[39m done`, first.style);
    expect(second.spans).toEqual([
      { text: "still green", colorClass: "text-(--ansi-green)" },
      { text: " done" },
    ]);
  });

  test("turns attributes off one at a time", () => {
    const { spans } = parseAnsi(`${ESC}[1;2;3;4ma${ESC}[22mb${ESC}[23mc${ESC}[24md`);
    expect(spans.map((span) => ansiSpanClass(span))).toEqual([
      "font-bold opacity-60 italic underline",
      "italic underline",
      "underline",
      "",
    ]);
  });

  test("maps 256 colours, and true colour through a computed value", () => {
    const named = parseAnsi(`${ESC}[38;5;9ma`).spans[0]!;
    expect(named.colorClass).toBe("text-(--ansi-bright-red)");
    expect(parseAnsi(`${ESC}[38;5;196ma`).spans[0]).toEqual({
      text: "a",
      colorCss: "rgb(255,0,0)",
    });
    expect(parseAnsi(`${ESC}[38;5;232ma`).spans[0]!.colorCss).toBe("rgb(8,8,8)");
    expect(parseAnsi(`${ESC}[38;2;1;2;3ma`).spans[0]!.colorCss).toBe("rgb(1,2,3)");
  });

  test("consumes extended colour arguments, so they never read as codes of their own", () => {
    // Upstream read this background's 31 as red and the true colour's 2 as dim.
    expect(parseAnsi(`${ESC}[48;5;31ma`).spans[0]).toEqual({ text: "a" });
    expect(parseAnsi(`${ESC}[48;2;4;31;1ma`).spans[0]).toEqual({ text: "a" });
    expect(parseAnsi(`${ESC}[38;5;999ma`).spans[0]).toEqual({ text: "a" });
  });

  test("escapes any other control character and keeps tabs", () => {
    expect(parseAnsi(`a\tb${ESC}[2Kc\u0007`).spans).toEqual([{ text: "a\tb\\x1b[2Kc\\x07" }]);
  });

  test("keeps markup as text", () => {
    expect(parseAnsi("<img src=x onerror=alert(1)>").spans[0]!.text).toBe(
      "<img src=x onerror=alert(1)>",
    );
  });
});

describe("the view", () => {
  test("appends reads, keeps row identity and moves the cursor", () => {
    const one = logsAfterReply(INITIAL_LOGS_VIEW, read(["a"], 2));
    const two = logsAfterReply(one, read(["b"], 4));
    expect(texts(two)).toEqual(["a", "b"]);
    expect(two.rows[0]).toBe(one.rows[0]);
    expect(two.cursor).toBe(4);
  });

  test("carries colour across reads, and drops it at a gap", () => {
    const open = logsAfterReply(INITIAL_LOGS_VIEW, read([`${ESC}[31ma`], 3));
    expect(logsAfterReply(open, read(["b"], 5)).rows[1]!.spans[0]!.colorClass).toBe(
      "text-(--ansi-red)",
    );
    const gapped = logsAfterReply(open, read(["b"], 500, true));
    expect(texts(gapped)).toEqual(["a", "Earlier lines are not shown.", "b"]);
    expect(gapped.rows[1]!.skipped).toBe(true);
    expect(gapped.rows[2]!.spans[0]).toEqual({ text: "b" });
  });

  test("shows one note for consecutive skips", () => {
    const first = logsAfterReply(INITIAL_LOGS_VIEW, read([], 8, true));
    expect(logsAfterReply(first, read([], 16, true)).rows).toHaveLength(1);
  });

  test("bounds rows, oldest first", () => {
    const lines = Array.from({ length: LOGS_MAX_ROWS + 5 }, (_, index) => `line ${index}`);
    const view = logsAfterReply(INITIAL_LOGS_VIEW, read(lines, 1));
    expect(view.rows).toHaveLength(LOGS_MAX_ROWS);
    expect(texts(view)[0]).toBe("line 5");
  });

  test("bounds characters, oldest first, and keeps the newest row", () => {
    const line = "x".repeat(LOGS_MAX_CHARS / 2);
    const view = logsAfterReply(INITIAL_LOGS_VIEW, read([`first${line}`, line, line], 1));
    expect(view.rows).toHaveLength(2);
    expect(view.chars).toBe(LOGS_MAX_CHARS);
    const huge = logsAfterReply(INITIAL_LOGS_VIEW, read(["x".repeat(LOGS_MAX_CHARS + 1)], 1));
    expect(huge.rows).toHaveLength(1);
  });

  test("keeps rows through a failure; a refusal stops reading and a transient failure does not", () => {
    const view = logsAfterReply(INITIAL_LOGS_VIEW, read(["a"], 2));
    const refused = logsAfterReply(view, {
      kind: "refused",
      refusal: {
        code: "KST_ROLE_REQUIRED",
        fault: "user",
        message: "This route needs the author role.",
      },
    });
    expect(texts(refused)).toEqual(["a"]);
    expect(refused).toMatchObject({
      stopped: true,
      problem: "KST_ROLE_REQUIRED This route needs the author role.",
    });
    expect(logsAfterReply(view, { kind: "unavailable" }).stopped).toBe(true);
    const failed = logsAfterReply(view, { kind: "unknown", message: "offline" });
    expect(failed).toMatchObject({ stopped: false, problem: "offline", cursor: 2 });
    expect(logsAfterReply(failed, read([], 2))).toMatchObject({
      problem: undefined,
      stopped: false,
    });
  });
});

describe("the filter", () => {
  const LINES = [
    "==== karst start started pid=1 version=0.0.0 ====",
    "2026-11-16 13:15:27 ○ revision 3 accepted",
    `2026-11-16 13:15:27 ✓ revision 3 serving ${ESC}[32m(12ms)${ESC}[0m`,
    "2026-11-16 13:15:28 ⚠ delivery: retrying",
    "2026-11-16 13:15:29 ⨯ workspace save held: KST_TEST_WORKSPACE_INVALID src/app.tsx",
    "2026-11-16 13:15:30 revision 4 accepted",
  ];
  const view = logsAfterReply(INITIAL_LOGS_VIEW, read(LINES, 9));

  test("reads a line's level from the symbol after its stamp", () => {
    expect(LINES.map(logLineLevel)).toEqual([
      undefined,
      "info",
      "info",
      "warn",
      "error",
      undefined,
    ]);
    // A symbol elsewhere in the text names nothing.
    expect(logLineLevel("2026-11-16 13:15:27 note ⨯ quoted")).toBeUndefined();
    expect(logLineLevel("2026-11-16 13:15:27 ✗ another symbol")).toBeUndefined();
    expect(view.rows.map((row) => row.level)).toEqual(LINES.map(logLineLevel));
  });

  test("filters nothing by default, and keeps the rows' identity", () => {
    expect(filterLogRows(view.rows, NO_LOGS_FILTER)).toBe(view.rows);
    expect(filterLogRows(view.rows, { text: "  ", levels: [] })).toBe(view.rows);
    expect(filterLogRows(view.rows, { text: "revision", levels: [] })[0]).toBe(view.rows[1]);
  });

  test("matches text without case, across colour spans", () => {
    const shown = (text: string) =>
      texts({ ...view, rows: filterLogRows(view.rows, { text, levels: [] }) });
    expect(shown("SERVING (12")).toEqual(["2026-11-16 13:15:27 ✓ revision 3 serving (12ms)"]);
    expect(shown("kst_test_workspace_invalid")).toHaveLength(1);
    expect(shown("nothing like this")).toEqual([]);
  });

  test("shows the chosen levels, and lines without a level under any", () => {
    const levels = (...chosen: ("error" | "warn" | "info")[]) =>
      filterLogRows(view.rows, { text: "", levels: chosen }).map((row) => view.rows.indexOf(row));
    expect(levels("error")).toEqual([0, 4, 5]);
    expect(levels("error", "warn")).toEqual([0, 3, 4, 5]);
    expect(levels("info")).toEqual([0, 1, 2, 5]);
    expect(
      filterLogRows(view.rows, { text: "revision", levels: ["error"] }).map((row) => row.level),
    ).toEqual([undefined]);
  });

  test("keeps the skipped row under every filter", () => {
    const gapped = logsAfterReply(view, read(["2026-11-16 13:16:00 ⨯ later"], 900, true));
    expect(
      texts({ ...gapped, rows: filterLogRows(gapped.rows, { text: "later", levels: ["warn"] }) }),
    ).toEqual(["Earlier lines are not shown."]);
  });

  test("says how many lines a filter shows, not counting the skipped row; nothing unfiltered", () => {
    const gapped = logsAfterReply(view, read(["2026-11-16 13:16:00 ⨯ later"], 900, true));
    const status = (rows: readonly LogRow[], filter: LogsFilter) =>
      logsFilterStatus(rows, filterLogRows(rows, filter));
    expect(status(gapped.rows, NO_LOGS_FILTER)).toBe("");
    expect(status(gapped.rows, { text: "", levels: ["error"] })).toBe("4 lines match");
    expect(status(gapped.rows, { text: "later", levels: [] })).toBe("1 line matches");
    expect(status(gapped.rows, { text: "nothing like this", levels: [] })).toBe("No lines match");
    // A read that adds only lines the filter hides leaves the text as it was: nothing announced.
    const busier = logsAfterReply(gapped, read(["2026-11-16 13:16:01 ✓ more"], 901));
    expect(status(busier.rows, { text: "", levels: ["error"] })).toBe("4 lines match");
  });

  test("matches a row's text again after its lower case was kept", () => {
    const filter = { text: "RETRYING", levels: [] };
    const first = filterLogRows(view.rows, filter);
    expect(filterLogRows(view.rows, { text: "retry", levels: [] })).toEqual(first);
    expect(first.map((row) => row.level)).toEqual(["warn"]);
  });
});

describe("the channel", () => {
  test("reads the status first", () => {
    const body = JSON.stringify({ revision: 1, lines: ["a"], cursor: 2, truncated: false });
    expect(readLogsResponse(200, body).kind).toBe("served");
    expect(readLogsResponse(404, "project-logs-unavailable")).toEqual({ kind: "unavailable" });
    for (const [status, code] of [
      [401, "KST_SIGN_IN_REQUIRED"],
      [403, "KST_ROLE_REQUIRED"],
      [503, "KST_ACCOUNT_STORE_UNAVAILABLE"],
      [500, "KST_PROJECT_HOST_OPERATION_FAILED"],
    ] as const) {
      expect(
        readLogsResponse(status, JSON.stringify({ code, fault: "user", message: "no" })),
      ).toEqual({ kind: "refused", refusal: { code, fault: "user", message: "no" } });
    }
  });

  test("calls a body that is neither unknown", () => {
    expect(readLogsResponse(200, JSON.stringify({ code: "KST_ROLE_REQUIRED" })).kind).toBe(
      "unknown",
    );
    expect(readLogsResponse(403, "project-client-refused").kind).toBe("unknown");
    expect(readLogsResponse(200, " ".repeat(2 * 1024 * 1024 + 1)).kind).toBe("unknown");
  });

  test("sends the client id and the cursor, and no request without a client id", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: 1, lines: [], cursor: 0, truncated: false })),
    );
    const channel = createLogsChannel({ fetch, clientId: () => "client-1" });
    await channel.read(undefined);
    await channel.read(42);
    expect(fetch.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual([
      PROJECT_LOGS_PATH,
      `${PROJECT_LOGS_PATH}?after=42`,
    ]);
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({
      [HELM_CLIENT_HEADER]: "client-1",
    });
    const none = createLogsChannel({ fetch, clientId: () => null });
    fetch.mockClear();
    expect(await none.read(undefined)).toEqual({ kind: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("reports a failed request as unknown", async () => {
    const channel = createLogsChannel({
      fetch: () => Promise.reject(new Error("offline")),
      clientId: () => "client-1",
    });
    expect(await channel.read(undefined)).toEqual({
      kind: "unknown",
      message: "Could not read the logs: offline",
    });
  });
});

describe("the tabs a document offers", () => {
  test("offers every tab natively and all but Logs in the browser runtime", () => {
    expect(helmTabsFor(false)).toEqual(HELM_TABS);
    expect(helmTabsFor(true)).toEqual(HELM_TABS.filter((tab) => tab !== "logs"));
    expect([helmTabsFor(false).length, helmTabsFor(true).length]).toEqual([8, 7]);
  });
});
