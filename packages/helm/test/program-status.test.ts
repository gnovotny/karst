// @vitest-environment jsdom
// The open tool's status presenter. The service's generation read and
// the mount's status are presented apart; the settled head and the running revision are separate
// fields, "streaming, unsaved" never reads as settled, an unsaved head never reads as saved,
// and a refusal is shown with its code.
import { describe, expect, test } from "vitest";

import {
  ownProgramMountStatus,
  programBadge,
  programStatusLines,
  splitStatusLines,
  type ProgramMountStatus,
  type ProgramStatusInput,
  type ProgramStatusLine,
} from "../src/panel/program-status";
import type {
  ProgramWorkspaceGenerationV1,
  ProgramWorkspaceRunV1,
} from "../src/workspace-protocol";

const REV_A = `mpr1_b3:${"a".repeat(32)}` as const;
const REV_B = `mpr1_b3:${"b".repeat(32)}` as const;
const REV_C = `mpr1_b3:${"c".repeat(32)}` as const;
const CANDIDATE = "mpc1_streamed-candidate";

function run(
  status: ProgramWorkspaceRunV1["status"],
  change: Partial<ProgramWorkspaceRunV1> = {},
): ProgramWorkspaceRunV1 {
  return {
    runId: "mgr1_1",
    origin: "application",
    status,
    submissions: 1,
    expectedHead: REV_A,
    startedAt: "2026-10-01T00:00:00.000Z",
    settledAt: status === "running" ? null : "2026-10-01T00:00:05.000Z",
    settledRevisionId: status === "settled" ? REV_B : null,
    diagnostics: [],
    ...change,
  };
}

function read(
  head: `mpr1_b3:${string}` | null,
  current: ProgramWorkspaceRunV1 | null,
  change: Partial<ProgramWorkspaceGenerationV1> = {},
): ProgramStatusInput["generation"] {
  return {
    kind: "read",
    status: {
      kind: "generation",
      programId: "orders",
      head,
      persistence: "durable",
      settledHead: head,
      savedHead: head,
      reservation: head === null ? "pending" : null,
      run: current,
      asking: false,
      ...change,
    },
  };
}

function mount(change: Partial<ProgramMountStatus> = {}): ProgramMountStatus {
  return {
    phase: "running",
    settledHead: REV_A,
    compatibility: "eligible",
    runningRevision: REV_A,
    streaming: false,
    error: null,
    resetSignals: [],
    ...change,
  };
}

function lines(input: Partial<ProgramStatusInput>): Record<string, ProgramStatusLine> {
  const all = programStatusLines({
    generation: { kind: "unread" },
    mount: null,
    refusal: null,
    ...input,
  });
  const byField: Record<string, ProgramStatusLine> = {};
  for (const line of all) {
    expect(byField[line.field], `one ${line.field} line`).toBeUndefined();
    byField[line.field] = line;
  }
  return byField;
}

const DIAGNOSTIC = (code: string, reason: string, params: Record<string, unknown> = {}) => ({
  code,
  fault: "user" as const,
  message: `${code}: ${reason}`,
  repair: { id: "repair", params: { reason, ...params } },
});

describe("program status presenter", () => {
  test("before any read: the read is pending and nothing is mounted; no settled or running revision is claimed", () => {
    const shown = lines({});
    expect(shown.generation).toMatchObject({ state: "unread" });
    expect(shown.head).toBeUndefined();
    expect(shown.running).toMatchObject({
      state: "not-mounted",
      text: "Running: not mounted in this panel",
    });
  });

  test("generating while the mount streams: the running field reads streaming, unsaved and never a saved revision", () => {
    const shown = lines({
      generation: read(REV_A, run("running", { origin: "helm-repair", submissions: 2 })),
      mount: mount({ streaming: true, runningRevision: CANDIDATE }),
    });
    expect(shown.generation).toMatchObject({
      state: "running",
      tone: "progress",
      text: "Generating (Studio repair run): submission 2 of 3",
    });
    expect(shown.head).toMatchObject({ state: "saved", text: `Saved revision: ${REV_A}` });
    expect(shown.running).toMatchObject({
      state: "streaming",
      text: "Running: streaming, unsaved",
    });
    for (const line of Object.values(shown)) expect(line.text).not.toContain(CANDIDATE);
    expect(shown.running!.text.toLowerCase()).not.toMatch(/\bsaved\b/u);
  });

  test("a settled run reports the settled revision only; the mount's running revision is its own field", () => {
    const shown = lines({
      generation: read(REV_B, run("settled")),
      mount: mount({ settledHead: REV_B, runningRevision: REV_A }),
    });
    expect(shown.generation).toMatchObject({
      state: "settled",
      text: `Last generation run saved revision ${REV_B}`,
    });
    expect(shown.head!.text).toBe(`Saved revision: ${REV_B}`);
    expect(shown.running).toMatchObject({
      state: "behind",
      text: `Running revision: ${REV_A} (updating to the settled revision)`,
    });
    // A settlement with nothing mounted never claims that it runs.
    const unmounted = lines({ generation: read(REV_B, run("settled")) });
    expect(unmounted.running!.state).toBe("not-mounted");
  });

  test("an unsaved program's head and settled run never read as saved", () => {
    const shown = lines({
      generation: read(REV_B, run("settled"), { persistence: "ephemeral", savedHead: null }),
    });
    expect(shown.head).toMatchObject({
      state: "unsaved",
      text: `Unsaved revision: ${REV_B} (Save keeps it; Discard, a restart or 10 minutes with no page open ends it)`,
    });
    expect(shown.generation).toMatchObject({
      state: "settled",
      text: `Last generation run settled unsaved revision ${REV_B}`,
    });
    for (const line of Object.values(shown)) expect(line.text).not.toMatch(/\bsaved revision\b/iu);
    // An ended program's read carries its KST_PROGRAM_ENDED; the mount's last head is only "settled".
    const ended = lines({
      generation: read(null, null, {
        persistence: "ephemeral",
        savedHead: null,
        reservation: null,
        generationUnavailable: DIAGNOSTIC("KST_PROGRAM_ENDED", "discarded"),
      }),
      mount: mount({
        phase: "stopped",
        runningRevision: null,
        error: [DIAGNOSTIC("KST_PROGRAM_ENDED", "discarded")],
      }),
    });
    expect(ended.generation).toMatchObject({
      state: "unavailable",
      text: "KST_PROGRAM_ENDED: discarded",
    });
    expect(ended.head).toMatchObject({ state: "settled", text: `Settled revision: ${REV_A}` });
  });

  test("exhausted, failed, cancelled and interrupted runs show their outcome and codes", () => {
    const exhausted = lines({
      generation: read(
        REV_A,
        run("exhausted", {
          submissions: 3,
          diagnostics: [
            { code: "KST_PROGRAM_SERVER_BINDING_REFUSED" },
            { code: "KST_PROGRAM_PACKAGE_NOT_PROVIDED", reason: "missing-dependency" },
          ],
        }),
      ),
    });
    expect(exhausted.generation).toMatchObject({
      state: "exhausted",
      tone: "error",
      text: "Last generation run used all 3 submissions without settling a revision (KST_PROGRAM_SERVER_BINDING_REFUSED, KST_PROGRAM_PACKAGE_NOT_PROVIDED missing-dependency)",
    });
    expect(
      lines({
        generation: read(
          REV_A,
          run("failed", {
            diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "pi-exited" }],
          }),
        ),
      }).generation,
    ).toMatchObject({
      state: "failed",
      text: "Last generation run failed (KST_PROGRAM_GENERATION_UNSAVED pi-exited)",
    });
    expect(
      lines({
        generation: read(
          REV_A,
          run("cancelled", {
            diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "cancelled" }],
          }),
        ),
      }).generation,
    ).toMatchObject({
      state: "cancelled",
      text: "Last generation run was cancelled without settling a revision (KST_PROGRAM_GENERATION_UNSAVED cancelled)",
    });
    expect(
      lines({
        generation: read(
          REV_A,
          run("interrupted", {
            diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "interrupted" }],
          }),
        ),
      }).generation,
    ).toMatchObject({
      state: "interrupted",
      tone: "error",
      text: "Last generation run was interrupted without settling a revision (KST_PROGRAM_GENERATION_UNSAVED interrupted)",
    });
  });

  test("no head yet: a pending reservation says the first run has not settled one", () => {
    const shown = lines({ generation: read(null, run("running", { expectedHead: null })) });
    expect(shown.head).toMatchObject({
      state: "none",
      text: "Revision: none yet (the first generation run has not settled one)",
    });
    expect(lines({ generation: read(null, null, { reservation: "unfulfilled" }) }).head!.text).toBe(
      "Revision: none",
    );
  });

  test("an unavailable generation record or a failed read is shown as such, and the mount's settled head stays apart", () => {
    const unavailable = lines({
      generation: read(null, null, {
        reservation: null,
        generationUnavailable: DIAGNOSTIC(
          "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
          "read-failed",
        ),
      }),
      mount: mount(),
    });
    expect(unavailable.generation).toMatchObject({
      state: "unavailable",
      tone: "error",
      text: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE: read-failed",
    });
    expect(unavailable.head!.text).toBe(`Settled revision: ${REV_A}`);
    expect(lines({ generation: { kind: "failed", message: "HTTP 503" } }).generation).toMatchObject(
      { state: "unavailable", text: "Generation status unavailable: HTTP 503" },
    );
  });

  test("a stopped mount shows its codes and a suspension; a waiting start is not a stop", () => {
    const stopped = lines({
      mount: mount({
        phase: "stopped",
        compatibility: "suspended",
        runningRevision: null,
        error: [DIAGNOSTIC("KST_PROGRAM_SUSPENDED", "suspended")],
      }),
    });
    expect(stopped.running).toMatchObject({ state: "stopped", text: "Running: stopped" });
    expect(stopped.error).toMatchObject({
      state: "stopped",
      tone: "error",
      text: "Stopped: KST_PROGRAM_SUSPENDED: suspended",
    });
    expect(stopped.compatibility).toMatchObject({ state: "suspended" });
    const waiting = lines({
      mount: mount({
        phase: "starting",
        runningRevision: null,
        compatibility: "pending",
        error: [DIAGNOSTIC("KST_PROGRAM_ACTIVATION_NOT_READY", "compatibility-pending")],
      }),
    });
    expect(waiting.running).toMatchObject({ state: "starting" });
    expect(waiting.error).toMatchObject({
      state: "waiting",
      tone: "plain",
      text: "Waiting: KST_PROGRAM_ACTIVATION_NOT_READY: compatibility-pending",
    });
    expect(waiting.compatibility).toMatchObject({ state: "pending" });
  });

  test("a reverted update's error shows while the instance still runs its revision; reset signals are listed", () => {
    const shown = lines({
      mount: mount({
        settledHead: REV_B,
        runningRevision: REV_A,
        error: [DIAGNOSTIC("KST_PROGRAM_CLIENT_UPDATE_FAILED", "component-failed")],
        resetSignals: ["Main.tsx#Main:count", "Main.tsx#Main:#1"],
      }),
    });
    // The controller does not retry that update, so the running field never claims it is updating.
    expect(shown.running).toMatchObject({ state: "running", text: `Running revision: ${REV_A}` });
    expect(shown.error).toMatchObject({
      state: "update-failed",
      text: `Update not applied; still running ${REV_A}: KST_PROGRAM_CLIENT_UPDATE_FAILED: component-failed`,
    });
    expect(shown.reset).toMatchObject({
      text: "The last update reset: Main.tsx#Main:count, Main.tsx#Main:#1",
    });
  });

  test("a stale-head refusal shows the current head; a busy refusal names the run holding the program", () => {
    const stale = lines({
      refusal: {
        diagnostics: [
          DIAGNOSTIC("KST_PROGRAM_HEAD_CONFLICT", "stale-head", { currentHead: REV_C }),
        ],
        run: null,
      },
    });
    expect(stale.refusal).toMatchObject({
      state: "KST_PROGRAM_HEAD_CONFLICT:stale-head",
      tone: "error",
      text: `KST_PROGRAM_HEAD_CONFLICT: stale-head. Current head: ${REV_C}`,
    });
    const restore = lines({
      refusal: {
        diagnostics: [DIAGNOSTIC("KST_PROGRAM_HEAD_CONFLICT", "stale-head")],
        run: null,
        currentHead: REV_B,
      },
    });
    expect(restore.refusal!.text).toBe(
      `KST_PROGRAM_HEAD_CONFLICT: stale-head. Current head: ${REV_B}`,
    );
    const busy = lines({
      refusal: {
        diagnostics: [DIAGNOSTIC("KST_PROGRAM_GENERATION_REFUSED", "busy")],
        run: run("running", { runId: "mgr1_7" }),
      },
    });
    expect(busy.refusal).toMatchObject({
      state: "KST_PROGRAM_GENERATION_REFUSED:busy",
      text: "KST_PROGRAM_GENERATION_REFUSED: busy. Run mgr1_7 is running",
    });
  });

  test("accepts only a closed mount status from the provider callback", () => {
    expect(ownProgramMountStatus({ phase: "running" })).toBeNull();
    expect(ownProgramMountStatus({ ...mount(), phase: "rendered" })).toBeNull();
    expect(
      ownProgramMountStatus(
        mount({ error: [{ code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED", message: "x" }] }),
      )?.error,
    ).toEqual([{ code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED", message: "x" }]);
  });
});

describe("Programs tab badges and status split", () => {
  test("a program shows its most pressing state; a saved, settled one shows none", () => {
    const saved = { head: REV_A, persistence: "durable", runStatus: "settled" } as const;
    expect(programBadge(saved)).toBeNull();
    expect(programBadge({ ...saved, runStatus: null })).toBeNull();
    expect(programBadge({ ...saved, runStatus: "cancelled" })).toBeNull();
    expect(programBadge({ ...saved, runStatus: "failed" })?.state).toBe("failed");
    expect(programBadge({ ...saved, runStatus: "exhausted" })?.state).toBe("failed");
    expect(programBadge({ ...saved, persistence: "ephemeral", runStatus: "failed" })?.state).toBe(
      "unsaved",
    );
    expect(programBadge({ ...saved, head: null, persistence: "ephemeral" })?.state).toBe("unbuilt");
    expect(programBadge({ ...saved, head: null, runStatus: "running" })?.state).toBe("generating");
  });

  test("progress and errors are alerts; the generation line joins them while Retry is offered", () => {
    const lines = programStatusLines({
      generation: read(REV_A, run("cancelled")),
      mount: null,
      refusal: null,
    });
    const fields = (split: ReturnType<typeof splitStatusLines>) => ({
      alerts: split.alerts.map((line) => line.field),
      details: split.details.map((line) => line.field),
    });
    expect(fields(splitStatusLines(lines, false))).toEqual({
      alerts: [],
      details: ["generation", "head", "running"],
    });
    expect(fields(splitStatusLines(lines, true))).toEqual({
      alerts: ["generation"],
      details: ["head", "running"],
    });
  });
});
