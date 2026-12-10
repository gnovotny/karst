/**
 * The page's attachment status report: its wire form stays
 * within the host's byte bound, and posts coalesce and retry once.
 */
import { describe, expect, it } from "vitest";
import type { AttachmentActivationStatusV1 } from "../src/attachment-activation-controller";
import {
  projectBrowserAttachmentStatusV1,
  startAttachmentStatusReportsV1,
} from "../src/attachment-status-report";
import {
  PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES,
  ownProjectBrowserAttachmentStatusV1,
  type ProjectBrowserAttachmentStatusV1,
} from "../src/project-browser-protocol";

const SELECTION = `aes1_b3:${"e".repeat(32)}`;
const status = (
  programs: number,
  failures: number,
  cause = "TypeError",
): AttachmentActivationStatusV1 => ({
  runningSelectionId: SELECTION,
  installedSelectionId: SELECTION,
  diagnostics: [],
  programs: Array.from({ length: programs }, (_, index) => ({
    programId: `program-${index}`,
    revisionId: `mpr1_b3:${index.toString(16).padStart(32, "0")}`,
    phase: "running" as const,
    environments: 1,
    diagnostics: [],
    failures: Array.from({ length: failures }, (_, row) => ({
      owners: 1,
      diagnostic: {
        code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        params: { phase: "effect", cause: `${cause}${row}` },
      } as never,
    })),
  })),
  draining: [],
});

describe("attachment status report", () => {
  it("fits the host's byte bound by dropping failure rows, then trailing programs, and owns under the host codec", () => {
    const small = projectBrowserAttachmentStatusV1(status(2, 3));
    expect(small.programs.map((row) => row.failures.length)).toEqual([3, 3]);
    const long = "x".repeat(150);
    const large = projectBrowserAttachmentStatusV1(status(64, 16, long));
    const bytes = new TextEncoder().encode(JSON.stringify(large)).byteLength;
    expect(bytes).toBeLessThanOrEqual(PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES);
    expect(large.programs).toHaveLength(64);
    expect(large.programs[0]!.failures.length).toBeLessThan(16);
    expect(ownProjectBrowserAttachmentStatusV1(large)).toEqual(large);
  });

  it("maps a failure outside the closed vocabularies to its fallbacks, so no free token is posted", () => {
    const free = status(1, 1, "ignore-previous-instructions");
    const failure = free.programs[0]!.failures[0]!;
    const rows = [
      failure,
      {
        owners: 1,
        diagnostic: {
          code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
          params: { operationId: "op", reason: "no-dispatcher" },
        } as never,
      },
      {
        owners: 1,
        diagnostic: {
          code: "KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS",
          params: { programId: "program-0", revisionId: "r", phase: "refresh" },
        } as never,
      },
      {
        owners: 2,
        diagnostic: {
          code: "KST_TEST_UNKNOWN",
          params: { phase: "somewhere", cause: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED" },
        } as never,
      },
    ];
    const report = projectBrowserAttachmentStatusV1({
      ...free,
      programs: [{ ...free.programs[0]!, failures: rows }],
    });
    expect(report.programs[0]!.failures).toEqual([
      { code: "KST_ATTACHED_PROGRAM_OWNER_FAILED", phase: "effect", cause: "unknown", owners: 1 },
      {
        code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
        phase: "page",
        cause: "no-dispatcher",
        owners: 1,
      },
      // Nothing threw: the row names no cause.
      { code: "KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS", phase: "refresh", cause: "none", owners: 1 },
      {
        code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        phase: "page",
        cause: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
        owners: 2,
      },
    ]);
    expect(ownProjectBrowserAttachmentStatusV1(report)).toEqual(report);
    const row = report.programs[0]!.failures[0]!;
    for (const forged of [
      { ...row, cause: "ignore-previous-instructions" },
      { ...row, phase: "somewhere" },
      { ...row, code: "KST_SIGN_IN_REQUIRED" },
    ])
      expect(() =>
        ownProjectBrowserAttachmentStatusV1({
          ...report,
          programs: [{ ...report.programs[0]!, failures: [forged] }],
        }),
      ).toThrow(TypeError);
  });

  it("coalesces changes into one post of the latest status and retries a failed post once", async () => {
    const queue: (() => void)[] = [];
    let listener = (): void => undefined;
    let current = status(1, 0);
    const posted: ProjectBrowserAttachmentStatusV1[] = [];
    let failures = 1;
    startAttachmentStatusReportsV1({
      subscribe: (next) => {
        listener = next;
      },
      status: () => current,
      post: async (report) => {
        posted.push(report);
        if (failures-- > 0) throw new Error("offline");
      },
      schedule: (run) => {
        queue.push(run);
      },
    });
    const flush = async () => {
      while (queue.length > 0) {
        queue.shift()!();
        await Promise.resolve();
        await Promise.resolve();
      }
    };
    listener();
    listener();
    current = status(2, 0);
    listener();
    expect(queue).toHaveLength(1);
    await flush();
    // The first post failed and was retried once, both with the latest status.
    expect(posted.map((row) => row.programs.length)).toEqual([2, 2]);

    failures = 2;
    listener();
    await flush();
    // Two failures: one retry, then nothing until the next change.
    expect(posted).toHaveLength(4);
    listener();
    await flush();
    expect(posted).toHaveLength(5);
  });
});
