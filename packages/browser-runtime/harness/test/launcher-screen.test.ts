// What the launcher shows for each lifecycle state: the cause a failure belongs to, its plain title
// and message, and its primary and secondary actions (`launcherScreen`), and the service's coded
// stderr line read back into a diagnostic (`parseCodedLine`, `diagnosticOf`). No DOM: the view
// only draws `launcherScreen`'s answer.
import { describe, expect, it } from "vitest";

import { diagnosticOf, parseCodedLine, stoppedRefusal, starterRefusal } from "../../web/codes.js";
import type { LifecycleState } from "../../web/lifecycle.js";
import { launcherScreen, startFreshConfirmation } from "../../web/page-view/launcher-screen.js";

const HISTORY_ROOT = "/workspace/.karst/history";
/** Today's live refusal: a format-10 history on a format-11 release, as `reportProjectError` prints it. */
const FORMAT_LINE =
  `KST_HISTORY_LOCATION_NOT_EMPTY: project history at ${HISTORY_ROOT} is format 10; this release ` +
  "reads format 11. Reset starts a fresh project (export it first with a release that reads " +
  "format 10). [fault=system repair=select-empty-project-history params=" +
  JSON.stringify({
    requiredSchema: "source-complete-incremental-basis+authored-sites/6",
    action: "select-absent-or-empty-location",
    reason: "user-version",
    found: 10,
    expected: 11,
  }) +
  "]";

/** The supervisor's `process-exit` refusal of a service process that exited coded. */
function exitError(code: string): Error {
  return Object.assign(
    new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor process-exit"),
    {
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "process-exit" },
      cause: { exitCode: 1, reason: "exited", code },
    },
  );
}

const failed = (diagnostic: LifecycleState["diagnostic"], repeated = false): LifecycleState => ({
  screen: "failed",
  ...(diagnostic === undefined ? {} : { diagnostic }),
  ...(repeated ? { repeated } : {}),
});

describe("parseCodedLine", () => {
  it("reads code, fault, repair and params of a reportProjectError line, which stays the message", () => {
    expect(parseCodedLine(FORMAT_LINE)).toEqual({
      code: "KST_HISTORY_LOCATION_NOT_EMPTY",
      message: FORMAT_LINE,
      fault: "system",
      repair: {
        id: "select-empty-project-history",
        params: {
          requiredSchema: "source-complete-incremental-basis+authored-sites/6",
          action: "select-absent-or-empty-location",
          reason: "user-version",
          found: 10,
          expected: 11,
        },
      },
    });
  });

  it("keeps a coded line without the repair suffix, or with params that are not JSON, as its message", () => {
    expect(parseCodedLine("KST_X_FAILED: it failed")).toEqual({
      code: "KST_X_FAILED",
      message: "KST_X_FAILED: it failed",
    });
    const broken = "KST_X_FAILED: it failed [fault=system repair=r params={not json]";
    expect(parseCodedLine(broken)).toEqual({ code: "KST_X_FAILED", message: broken });
    expect(parseCodedLine("not coded")).toBeUndefined();
  });

  it("gives diagnosticOf the service's repair for an exit on a coded line", () => {
    const diagnostic = diagnosticOf(
      exitError("KST_HISTORY_LOCATION_NOT_EMPTY"),
      `starting\n${FORMAT_LINE}\n`,
    );
    expect(diagnostic).toMatchObject({
      code: "KST_HISTORY_LOCATION_NOT_EMPTY",
      fault: "system",
      repair: { id: "select-empty-project-history", params: { found: 10, expected: 11 } },
    });
    expect(diagnostic.message).toBe(FORMAT_LINE);
  });

  it("keeps an exit's coded line that has no colon after its code as the message", () => {
    const line = "KST_PROJECT_HOST_OPERATION_FAILED project foundation failed";
    expect(diagnosticOf(exitError("KST_PROJECT_HOST_OPERATION_FAILED"), `${line}\n`)).toEqual({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      message: line,
    });
  });

  it("names a boot error's uncoded cause in diagnosticOf's message (a bare launch-failed hid it)", async () => {
    const { BrowserRuntimeBootError } = await import("../../web/runtime-boot-error.js");
    const error = new BrowserRuntimeBootError("launch-failed", new TypeError("Failed to fetch"));
    expect(diagnosticOf(error)).toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      message:
        "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor launch-failed (TypeError: Failed to fetch)",
      repair: { params: { reason: "launch-failed" } },
    });
    const bare = new BrowserRuntimeBootError("launch-failed");
    expect(diagnosticOf(bare).message).toBe(
      "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor launch-failed",
    );
  });

  it("keeps the repair of a page refusal through diagnosticOf", () => {
    expect(diagnosticOf(starterRefusal("starter-record-unreadable", "not a record"))).toMatchObject(
      {
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        repair: { params: { reason: "starter-record-unreadable" } },
      },
    );
  });
});

describe("launcherScreen", () => {
  it("offers Download backup first and Start fresh, not Restart, for a history this release cannot open (today's trace)", () => {
    const screen = launcherScreen(
      failed(diagnosticOf(exitError("KST_HISTORY_LOCATION_NOT_EMPTY"), FORMAT_LINE)),
    );
    expect(screen).toMatchObject({
      cause: "stored-data",
      title: "This version of Karst can't open your project",
      primary: "backup",
      secondary: ["reset"],
      details: true,
    });
    expect(screen.message).toContain("reads project history format 11; yours is format 10");
    expect([screen.primary, ...screen.secondary]).not.toContain("restart");
  });

  it.each([
    ["KST_SQLITE_FILE_REFUSED", undefined],
    ["KST_HISTORY_INTEGRITY_FAILED", undefined],
    ["KST_BROWSER_RUNTIME_SUPERVISOR_FAILED", "starter-unoffered"],
    ["KST_BROWSER_RUNTIME_SUPERVISOR_FAILED", "starter-record-unreadable"],
    // A folder whose journal cannot be read: every start refuses it again.
    ["KST_STORAGE_FOLDER_UNAVAILABLE", "unavailable"],
  ])("classes %s %s as stored data", (code, reason) => {
    const screen = launcherScreen(
      failed({
        code,
        message: `${code}: refused`,
        ...(reason === undefined
          ? {}
          : { repair: { id: "report-system-fault", params: { reason } } }),
      }),
    );
    expect(screen).toMatchObject({ cause: "stored-data", primary: "backup", secondary: ["reset"] });
    expect(screen.message).toBe(
      "This browser still holds your project, but this version of Karst can't open it. Download a backup to keep it before you start fresh.",
    );
  });

  it.each([
    ["KST_BROWSER_STORAGE_QUOTA_EXCEEDED", "storage-full"],
    ["KST_BROWSER_RUNTIME_DATABASE_LOCKED", "busy"],
    ["KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT", "busy"],
    ["KST_MUTATION_LEASE_UNAVAILABLE", "busy"],
    ["KST_PROJECT_HOST_OPERATION_FAILED", "unknown"],
    ["KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID", "unknown"],
  ])("tries %s again first (%s)", (code, cause) => {
    expect(launcherScreen(failed({ code, message: `${code}: refused` }))).toMatchObject({
      cause,
      primary: "restart",
      secondary: ["backup", "reset"],
    });
  });

  it.each([
    ["held", "busy"],
    ["commit-failed", "unknown"],
  ])("tries KST_STORAGE_FOLDER_UNAVAILABLE %s again first (%s)", (reason, cause) => {
    const code = "KST_STORAGE_FOLDER_UNAVAILABLE";
    expect(
      launcherScreen(
        failed({
          code,
          message: `${code}: refused`,
          repair: { id: "restore-storage-folder", params: { reason } },
        }),
      ),
    ).toMatchObject({ cause, primary: "restart" });
  });

  it("makes Start fresh primary once Try again ended on the same code", () => {
    const screen = launcherScreen(
      failed({ code: "KST_PROJECT_HOST_OPERATION_FAILED", message: "refused" }, true),
    );
    expect(screen).toMatchObject({
      cause: "unknown",
      primary: "reset",
      secondary: ["restart", "backup"],
    });
    expect(screen.message).toMatch(/This happened again\.$/u);
  });

  it("classes a stopped runtime by its reason, and a failed restart by its cause", () => {
    const stopped = (reason: Parameters<typeof stoppedRefusal>[0], cause?: string) =>
      launcherScreen({
        screen: "stopped",
        diagnostic: stoppedRefusal(reason),
        ...(cause === undefined ? {} : { cause: { code: cause, message: `${cause}: x` } }),
      });
    // The stop's own coded line stays out of Details; its cause, when it has one, goes there.
    expect(stopped("site-updated")).toMatchObject({
      cause: "site-updated",
      primary: "reload",
      secondary: [],
      details: false,
    });
    expect(stopped("teardown-failed")).toMatchObject({
      cause: "stuck",
      primary: "reload",
      secondary: [],
    });
    expect(stopped("repeated-exit")).toMatchObject({
      cause: "crashing",
      primary: "restart",
      secondary: ["backup", "reset"],
    });
    expect(stopped("restart-failed", "KST_HISTORY_LOCATION_NOT_EMPTY")).toMatchObject({
      cause: "stored-data",
      primary: "backup",
    });
    expect(stopped("restart-failed", "KST_PROJECT_HOST_OPERATION_FAILED")).toMatchObject({
      cause: "unknown",
      title: "The project stopped",
      message: "The project stopped unexpectedly. Details names the cause.",
      primary: "restart",
    });
  });

  it("finishes an incomplete Reset first and offers a backup of what is left", () => {
    expect(
      launcherScreen({
        screen: "reset-failed",
        diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED", message: "reset-failed" },
      }),
    ).toMatchObject({
      primary: "reset",
      secondary: ["backup"],
      details: true,
      labels: { reset: "Finish reset" },
    });
  });

  it("asks before Start fresh, and before finishing a Reset, that the deleted data cannot be recovered", () => {
    expect(startFreshConfirmation({ screen: "failed" })).toEqual({
      title: "Start fresh?",
      message:
        "This replaces your project with a fresh starter. Your current project is deleted and cannot be recovered. To keep a copy, use Download full backup first.",
      confirm: "Start fresh",
    });
    expect(startFreshConfirmation({ screen: "reset-failed" })).toEqual({
      title: "Finish the reset?",
      message:
        "This deletes what is left of the project and starts it fresh. The deleted data cannot be recovered. To keep a copy, use Download full backup first.",
      confirm: "Finish reset",
    });
  });

  it("asks to switch to a ?starter= starter, warning that Switch deletes the project", () => {
    const starter = { name: "chat", title: "Chat", description: "A chat app." };
    expect(launcherScreen({ screen: "switching", starter })).toEqual({
      title: "Switch to Chat?",
      message: "A chat app.",
      note: "This deletes your current project. Download a backup to keep it.",
      primary: "switch",
      secondary: ["keep", "backup"],
      details: false,
    });
  });

  it("gives screens without a failure no cause and no data action", () => {
    for (const screen of ["starting", "choosing", "resetting", "waiting", "backing-up"] as const)
      expect(launcherScreen({ screen })).toMatchObject({ primary: undefined, secondary: [] });
    expect(launcherScreen({ screen: "other-tab" })).toMatchObject({
      primary: "use-here",
      secondary: [],
    });
    expect(launcherScreen({ screen: "failed" }).cause).toBe("unknown");
    expect(launcherScreen({ screen: "backing-up" }).message).toBe("Backing up");
  });
});
