import { describe, expect, test } from "vitest";
import type { BrowserHistoryStatusV1 } from "@karst/authoring-surface/project-history-browser";
import { historyStatusDetails, revisionDetails } from "../src/panel/history-details";
import {
  historyRunning,
  historyStatusSummary,
  historyViewMeta,
  historyViewRows,
  nextBrowserRevision,
  revisionHandle,
  revisionTime,
  revisionTextString,
  type BrowserRevision,
  type HistoryInstallation,
} from "../src/panel/history-status";

/** Revision `n`: its hex digits start `n` then `a49aeaf`. */
const selectorOf = (seq: number) => ({
  acceptedRevisionId: `apr2_b3:${`${seq.toString(16)}a49aeaf`.padEnd(32, "0")}` as const,
  acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}` as const,
});
const running = (seq: number) => ({ selector: selectorOf(seq), sequence: seq });

/** Latest is #7; the application and the pages run `active` and `served`. */
function statusOf(
  active: number | null = 7,
  served: number | null = active,
  rest: Partial<BrowserHistoryStatusV1> = {},
): BrowserHistoryStatusV1 {
  return {
    incarnation: "inc-1",
    selection: { mode: "latest", generation: 3 },
    activation: { kind: "active" },
    latest: selectorOf(7),
    latestSequence: 7,
    shortLength: 7,
    active: active === null ? null : { ...running(active), versionId: `ver-${active}` },
    served:
      served === null
        ? null
        : {
            ...running(served),
            versionId: `ver-${served}`,
            clientImageId: `img-${served}`,
            promotionCursor: { epoch: "epoch-1", seq: served },
            availability: "active",
          },
    agentEditing: false,
    untouchedStarter: null,
    starterContent: false,
    ...rest,
  };
}
const HISTORICAL = {
  mode: "historical",
  generation: 4,
  target: selectorOf(3),
  origin: { kind: "revision" },
} as const;
const installed = (versionId: string | null, phase = "active") => ({ phase, versionId });
/** The Latest and Showing rows as the tab reads them. */
const viewTexts = (status: BrowserHistoryStatusV1, viewSequence: number | null) => {
  const rows = historyViewRows(status, viewSequence);
  return [
    `Latest: ${revisionTextString(rows.latest, status.shortLength)}`,
    `Showing: ${revisionTextString(rows.showing, status.shortLength)}`,
  ];
};
/** The rows the tab shows for what runs: Running alone, or Server and This browser. */
const runningTexts = (
  status: BrowserHistoryStatusV1,
  browser: HistoryInstallation,
  revision: BrowserRevision | null,
) => {
  const rows = historyRunning(status, browser, revision);
  return rows.together === null
    ? [`Server: ${rows.server}`, `This browser: ${rows.browser}`]
    : [`Running: ${rows.together}`];
};

describe("History Status text", () => {
  test("a handle is the sequence and the hash cut to the project's short length", () => {
    expect(revisionHandle(7, selectorOf(7).acceptedRevisionId, 7)).toBe("#7 7a49aea");
    expect(revisionHandle(7, selectorOf(7).acceptedRevisionId, 9)).toBe("#7 7a49aeaf0");
  });

  test("all agree: one Running line, from the status alone with nothing remembered", () => {
    const status = statusOf();
    expect(historyStatusSummary(status, null)).toBe("Latest · #7");
    expect(viewTexts(status, null)).toEqual(["Latest: #7 7a49aea", "Showing: Latest"]);
    // The first render after a status change has no remembered revision yet.
    expect(runningTexts(status, installed("ver-7"), null)).toEqual([
      "Running: #7 on server and this browser",
    ]);
  });

  test("no served pages: this browser on the application's build reads its #N, no reload", () => {
    expect(runningTexts(statusOf(7, null), installed("ver-7"), null)).toEqual([
      "Server: #7",
      "This browser: #7",
    ]);
  });

  test("browser behind: the build last seen at #6 keeps its #6 after the server moves to #7", () => {
    const before = statusOf(6);
    const remembered = nextBrowserRevision(null, before, installed("ver-6"));
    expect(remembered).toEqual({ versionId: "ver-6", sequence: 6 });
    const after = statusOf(7);
    const browser = nextBrowserRevision(remembered, after, installed("ver-6"));
    expect(runningTexts(after, installed("ver-6"), browser)).toEqual([
      "Server: #7",
      "This browser: #6, reload pending",
    ]);
    // A build never seen serving names no revision.
    expect(runningTexts(after, installed("ver-0"), null)).toEqual([
      "Server: #7",
      "This browser: Older build, reload pending",
    ]);
    // Pages behind the application read on the server line.
    expect(runningTexts(statusOf(7, 6), installed("ver-6"), browser)[0]).toBe(
      "Server: #7, pages #6",
    );
  });

  test("held: the summary leads with the reason", () => {
    const status = statusOf(null, null, {
      selection: HISTORICAL,
      activation: { kind: "held", reason: "unavailable", detail: "" },
    });
    expect(historyStatusSummary(status, 3)).toBe("Start held: unavailable");
    expect(runningTexts(status, installed("ver-7"), null)).toEqual([
      "Server: Not running",
      "This browser: Running",
    ]);
  });

  test("historical: the view names #N once its annotation is read, else the short hash", () => {
    const status = statusOf(3, 3, { selection: HISTORICAL });
    expect(historyStatusSummary(status, 3)).toBe("Viewing #3 · authoring paused");
    expect(historyStatusSummary(status, null)).toBe("Viewing a revision · authoring paused");
    expect(viewTexts(status, 3)).toEqual(["Latest: #7 7a49aea", "Showing: #3 3a49aea"]);
    const viaMilestone = {
      ...status,
      selection: {
        ...HISTORICAL,
        origin: { kind: "milestone", milestoneId: "m-1", milestoneTitle: "Onboarding" },
      },
    } as const;
    expect(revisionTextString(historyViewRows(viaMilestone, null).showing, 7)).toBe(
      "3a49aea, via milestone Onboarding",
    );
    // The view bar's meta: the handle, then the milestone.
    expect(historyViewMeta(viaMilestone, 3)).toEqual({
      prefix: "#3 ",
      revisionId: selectorOf(3).acceptedRevisionId,
      suffix: " · Onboarding",
    });
    expect(historyViewMeta(statusOf(), null)).toBeNull();
    const browser = nextBrowserRevision(null, status, installed("ver-3"));
    expect(runningTexts(status, installed("ver-3"), browser)).toEqual([
      "Running: #3 on server and this browser",
    ]);
  });

  test("an installing browser shows its phase", () => {
    const status = statusOf();
    expect(runningTexts(status, installed("ver-7", "installing"), null)).toEqual([
      "Server: #7",
      "This browser: installing",
    ]);
  });
});

describe("History Copy details", () => {
  test("status details carry the counters the tab leaves out", () => {
    const status = statusOf();
    const details = JSON.parse(historyStatusDetails(status, installed("ver-7"))) as {
      status: BrowserHistoryStatusV1;
      thisBrowser: unknown;
    };
    expect(details.status).toEqual(status);
    expect(details.status.selection.generation).toBe(3);
    expect(details.status.served).toMatchObject({
      versionId: "ver-7",
      clientImageId: "img-7",
      promotionCursor: { epoch: "epoch-1", seq: 7 },
    });
    expect(details.thisBrowser).toEqual({ phase: "active", versionId: "ver-7" });
  });

  test("revision details carry both ids, acceptance, the annotation version and the restore source", () => {
    const details = JSON.parse(
      revisionDetails({
        revision: 1,
        accepted: selectorOf(4),
        sequence: 4,
        acceptedAt: Date.UTC(2026, 10, 30, 13, 12, 5),
        origin: "restore",
        version: 2,
        title: "Restore the welcome copy",
        description: null,
        milestoneId: null,
        titleSource: "generated",
        titleFormatVersion: 1,
        restoreProvenance: {
          kind: "revision",
          target: selectorOf(2),
          targetSequence: 2,
          targetTitle: "Welcome screen",
        },
      }),
    ) as unknown;
    expect(details).toEqual({
      sequence: 4,
      acceptedRevisionId: selectorOf(4).acceptedRevisionId,
      acceptedRecordId: selectorOf(4).acceptedRecordId,
      acceptedAt: "2026-11-30T13:12:05.000Z",
      origin: "restore",
      annotationVersion: 2,
      titleSource: "generated",
      milestoneId: null,
      restoreProvenance: {
        kind: "revision",
        target: selectorOf(2),
        targetSequence: 2,
        targetTitle: "Welcome screen",
      },
    });
  });
});

describe("revisionTime", () => {
  // 2026-11-30 13:12:05 in Zurich (UTC+1).
  const accepted = Date.UTC(2026, 10, 30, 12, 12, 5);

  test("a revision accepted today reads as its time of day", () => {
    expect(revisionTime(accepted, Date.UTC(2026, 10, 30, 22, 0), "Europe/Zurich")).toEqual({
      text: "13:12",
      title: "2026-11-30 13:12:05",
    });
  });

  test("a revision accepted on another day reads as its date", () => {
    expect(revisionTime(accepted, Date.UTC(2026, 11, 1, 9, 0), "Europe/Zurich")).toEqual({
      text: "2026-11-30",
      title: "2026-11-30 13:12:05",
    });
  });

  test("the day is the time zone's: past its midnight is another day", () => {
    // 23:30 UTC on the 30th is 00:30 on 1 December in Zurich.
    const late = Date.UTC(2026, 10, 30, 23, 30);
    expect(revisionTime(late, late + 60_000, "Europe/Zurich").text).toBe("00:30");
    expect(revisionTime(accepted, late, "Europe/Zurich").text).toBe("2026-11-30");
    expect(revisionTime(accepted, late, "UTC").text).toBe("12:12");
  });
});
