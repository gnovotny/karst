import { describe, expect, test, vi } from "vitest";
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import {
  PROJECT_RELOAD_REPORT_KEY,
  createLocalProjectChannel,
  createKarstboxProjectChannel,
  exportFileName,
  isFreshProject,
  projectConfirmText,
  readProjectFresh,
  projectExportMenu,
  projectLifecycleNotice,
  projectReportToast,
  startFreshText,
  starterRow,
  type ProjectReport,
} from "../src/panel/project-channel";
import { settingsNote } from "../src/panel/settings-note";

const accepted = (action: "restart" | "reset") =>
  new Response(JSON.stringify({ revision: 1, outcome: "accepted", action }), { status: 202 });
const refused = (code: string, message: string, extra: object[] = []) =>
  Response.json(
    { revision: 1, outcome: "refused", diagnostics: [{ code, fault: "user", message }, ...extra] },
    { status: 409 },
  );

function local(
  respond: (url: string, body: unknown) => Response | Promise<Response>,
  stored: Record<string, string> = {},
) {
  const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const downloads: { blob: Blob; fileName: string }[] = [];
  const storage = {
    read: (key: string) => stored[key] ?? null,
    write: (key: string, value: string | null) => {
      if (value === null) delete stored[key];
      else stored[key] = value;
    },
  };
  const channel = createLocalProjectChannel({
    clientId: () => "pbc1_test",
    storage,
    download: (blob, fileName) => {
      downloads.push({ blob, fileName });
    },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body as string) as unknown;
      requests.push({ url, headers: init.headers as Record<string, string>, body });
      return respond(url, body);
    },
  });
  return { channel, requests, downloads, stored };
}

const reportsOf = (channel: {
  onReport(listener: (report: ProjectReport) => void): () => void;
}) => {
  const reports: ProjectReport[] = [];
  channel.onReport((report) => {
    reports.push(report);
  });
  return reports;
};

describe("local project channel: restart and reset", () => {
  test("posts { endRuns } to each route with the client header; 202 is accepted and recorded for the reload", async () => {
    const f = local((url) => accepted(url.endsWith("/reset") ? "reset" : "restart"));
    expect(await f.channel.restart(false)).toEqual({ kind: "accepted", action: "restart" });
    expect(f.stored[PROJECT_RELOAD_REPORT_KEY]).toBe("restart");
    expect(await f.channel.reset(true)).toEqual({ kind: "accepted", action: "reset" });
    expect(f.requests.map((r) => [r.url, r.body])).toEqual([
      ["/__karst/project/restart", { endRuns: false }],
      ["/__karst/project/reset", { endRuns: true }],
    ]);
    expect(f.requests.every((r) => r.headers[HELM_CLIENT_HEADER] === "pbc1_test")).toBe(true);
  });

  test("a joined request reports the action that runs", async () => {
    const f = local(() => accepted("reset"));
    expect(await f.channel.restart(false)).toEqual({ kind: "accepted", action: "reset" });
    expect(f.stored[PROJECT_RELOAD_REPORT_KEY]).toBe("reset");
  });

  test("404 is unavailable", async () => {
    expect(await local(() => new Response("", { status: 404 })).channel.restart(false)).toEqual({
      kind: "unavailable",
    });
  });

  test("KST_AGENT_RUNS_ACTIVE asks to confirm; with endRuns it is an ordinary refusal", async () => {
    const f = local(() => refused("KST_AGENT_RUNS_ACTIVE", "A Pi turn is running."));
    expect(await f.channel.restart(false)).toEqual({ kind: "confirm-runs", runs: "known" });
    expect(await f.channel.reset(true)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AGENT_RUNS_ACTIVE" }],
    });
    expect(f.stored[PROJECT_RELOAD_REPORT_KEY]).toBeUndefined();
  });

  test("other refusals carry their diagnostics; a malformed reply is unknown", async () => {
    const invalid = await local(() =>
      refused("KST_RESTART_CONFIGURATION_INVALID", "Invalid file.", [
        { code: "KST_CONFIGURATION_INVALID", fault: "user", message: "Bad key." },
      ]),
    ).channel.restart(false);
    expect(invalid).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_RESTART_CONFIGURATION_INVALID" },
        { code: "KST_CONFIGURATION_INVALID" },
      ],
    });
    expect(
      await local(() => new Response("{}", { status: 202 })).channel.restart(false),
    ).toMatchObject({ kind: "unknown" });
    expect(
      await local(() =>
        Response.json({ revision: 1, outcome: "accepted", action: "restart" }),
      ).channel.restart(false),
    ).toMatchObject({ kind: "unknown" });
  });

  test("the next page's channel reports the accepted action once", async () => {
    const f = local(() => accepted("restart"), { [PROJECT_RELOAD_REPORT_KEY]: "reset" });
    const reports = reportsOf(f.channel);
    reportsOf(f.channel);
    await Promise.resolve();
    expect(reports).toEqual([{ action: "reset-done", loginLost: false }]);
    expect(f.stored[PROJECT_RELOAD_REPORT_KEY]).toBeUndefined();
  });
});

describe("local project channel: export", () => {
  const zip = (headers: Record<string, string> = {}) =>
    new Response(new Uint8Array([80, 75, 3, 4]), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="demo-export.zip"',
        ...headers,
      },
    });

  test("downloads the zip under the content-disposition name and reports it", async () => {
    const f = local(() => zip());
    const reports = reportsOf(f.channel);
    await f.channel.export();
    expect(f.requests.map((r) => [r.url, r.body])).toEqual([
      ["/__karst/project/export", { kind: "export" }],
    ]);
    expect(f.downloads.map((d) => d.fileName)).toEqual(["demo-export.zip"]);
    expect(new Uint8Array(await f.downloads[0]!.blob.arrayBuffer())).toEqual(
      new Uint8Array([80, 75, 3, 4]),
    );
    expect(reports).toEqual([{ action: "export-status", outcome: "downloaded" }]);
  });

  test("asks the mode it is given, none for the project's default", async () => {
    const f = local(() => zip());
    await f.channel.export("sqlite");
    await f.channel.export("postgres");
    await f.channel.export();
    expect(f.requests.map((r) => r.body)).toEqual([
      { kind: "export", database: "sqlite" },
      { kind: "export", database: "postgres" },
      { kind: "export" },
    ]);
  });

  test("counts the program attachments the export left out", async () => {
    const excluded = JSON.stringify([
      { programId: "p1", revisionId: "r1", status: "active" },
      { programId: "p2", revisionId: "r2", status: "suspended" },
    ]);
    const f = local(() => zip({ "x-karst-excluded-attachments": excluded }));
    const reports = reportsOf(f.channel);
    await f.channel.export();
    expect(reports).toEqual([
      { action: "export-status", outcome: "downloaded", excludedAttachments: 2 },
    ]);
  });

  test("a malformed excluded-attachments header fails before any download", async () => {
    const f = local(() => zip({ "x-karst-excluded-attachments": "[]" }));
    const reports = reportsOf(f.channel);
    await f.channel.export();
    expect(f.downloads).toEqual([]);
    expect(reports).toMatchObject([{ action: "export-status", outcome: "failed" }]);
  });

  test("a refusal reports its diagnostics; 404 reports unavailable", async () => {
    const f = local(() =>
      Response.json(
        {
          revision: 1,
          outcome: "refused",
          diagnostics: [{ code: "KST_EJECT_INTEGRITY_FAILED", message: "Interpreter semantics." }],
        },
        { status: 409 },
      ),
    );
    const reports = reportsOf(f.channel);
    await f.channel.export();
    expect(reports).toEqual([
      {
        action: "export-status",
        outcome: "refused",
        diagnostics: [{ code: "KST_EJECT_INTEGRITY_FAILED", message: "Interpreter semantics." }],
      },
    ]);
    const g = local(() => new Response("", { status: 404 }));
    const missing = reportsOf(g.channel);
    await g.channel.export();
    expect(missing).toEqual([
      {
        action: "export-status",
        outcome: "failed",
        message: "Not available for this project.",
      },
    ]);
  });

  test("the probe reports the default and each mode's availability or refusal, or 404", async () => {
    const drizzle = {
      code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
      message: "src/db.ts imports drizzle-orm.",
    };
    const probed = local(() =>
      Response.json({
        revision: 2,
        default: "sqlite",
        modes: { sqlite: { available: false, diagnostic: drizzle }, postgres: { available: true } },
      }),
    );
    expect(await probed.channel.exportAvailability()).toEqual({
      default: "sqlite",
      modes: {
        sqlite: { available: false, reason: settingsNote("", [drizzle]) },
        postgres: { available: true },
      },
    });
    expect(probed.requests[0]!.body).toEqual({ kind: "probe" });
    const missing = { code: "KST_INSTALLED_PACKAGE_MISSING", message: "No release metadata." };
    const source = local(() =>
      Response.json({
        revision: 2,
        default: "postgres",
        modes: {
          sqlite: { available: false, diagnostic: missing },
          postgres: { available: false, diagnostic: missing },
        },
      }),
    );
    const reason = settingsNote("", [missing]);
    expect(await source.channel.exportAvailability()).toEqual({
      default: "postgres",
      modes: { sqlite: { available: false, reason }, postgres: { available: false, reason } },
    });
    const unavailable = settingsNote("Not available for this project.");
    expect(
      await local(() => new Response("", { status: 404 })).channel.exportAvailability(),
    ).toEqual({
      default: null,
      modes: {
        sqlite: { available: false, reason: unavailable },
        postgres: { available: false, reason: unavailable },
      },
    });
    // The previous revision's reply is not read as availability.
    expect(
      await local(() =>
        Response.json({ revision: 1, available: true }),
      ).channel.exportAvailability(),
    ).toMatchObject({
      default: null,
      modes: {
        sqlite: { available: false, reason: { text: expect.stringMatching(/unknown/u) } },
      },
    });
  });

  test("exportFileName reads the quoted filename and falls back", () => {
    expect(exportFileName('attachment; filename="my-app-export.zip"')).toBe("my-app-export.zip");
    expect(exportFileName(null)).toBe("project-export.zip");
    expect(exportFileName('attachment; filename="../x.zip"')).toBe("project-export.zip");
  });
});

describe("karstbox project channel", () => {
  const bridge = () => ({
    post: vi.fn(),
    exportProject: vi.fn(),
    replay: vi.fn(),
    onReport: vi.fn(() => () => {}),
  });

  test("asks to confirm from Helm's run state before posting; endRuns posts at once", async () => {
    const b = bridge();
    const busy = createKarstboxProjectChannel({ bridge: b, turnsActive: async () => true });
    expect(await busy.restart(false)).toEqual({ kind: "confirm-runs", runs: "known" });
    expect(b.post).not.toHaveBeenCalled();
    expect(await busy.restart(true)).toEqual({ kind: "accepted", action: "restart" });
    expect(b.post).toHaveBeenCalledWith("restart");
  });

  test("an idle catalogue posts; an unreadable one asks", async () => {
    const b = bridge();
    expect(
      await createKarstboxProjectChannel({ bridge: b, turnsActive: async () => false }).reset(
        false,
      ),
    ).toEqual({ kind: "accepted", action: "reset" });
    expect(b.post).toHaveBeenCalledWith("reset");
    expect(
      await createKarstboxProjectChannel({ bridge: b, turnsActive: async () => null }).restart(
        false,
      ),
    ).toEqual({ kind: "confirm-runs", runs: "unknown" });
    expect(
      await createKarstboxProjectChannel({
        bridge: b,
        turnsActive: () => Promise.reject(new Error("x")),
      }).restart(false),
    ).toEqual({ kind: "confirm-runs", runs: "unknown" });
  });

  test("export posts to the page, which reports through the bridge", async () => {
    const b = bridge();
    const channel = createKarstboxProjectChannel({ bridge: b, turnsActive: async () => false });
    await channel.export();
    await channel.export("postgres");
    expect(b.exportProject.mock.calls).toEqual([[undefined], ["postgres"]]);
    // The page has no probe: both modes stay offered and the exporter picks the default.
    expect(await channel.exportAvailability()).toEqual({
      default: null,
      modes: { sqlite: { available: true }, postgres: { available: true } },
    });
  });

  test("Download backup stops the service as Restart does: it asks first while a Pi turn runs", async () => {
    const b = bridge();
    const busy = createKarstboxProjectChannel({ bridge: b, turnsActive: async () => true });
    expect(await busy.backup!(false)).toEqual({ kind: "confirm-runs", runs: "known" });
    expect(b.post).not.toHaveBeenCalled();
    expect(await busy.backup!(true)).toEqual({ kind: "accepted", action: "backup" });
    expect(b.post).toHaveBeenCalledWith("backup");
  });

  test("a replay load asks first while a Pi turn runs, as Reset does, then posts the replay and backup", async () => {
    const b = bridge();
    const busy = createKarstboxProjectChannel({ bridge: b, turnsActive: async () => true });
    expect(await busy.replay!("bakery", true, true, false)).toEqual({
      kind: "confirm-runs",
      runs: "known",
    });
    expect(b.replay).not.toHaveBeenCalled();
    expect(await busy.replay!("bakery", true, true, true)).toEqual({
      kind: "accepted",
      action: "replay",
    });
    expect(b.replay).toHaveBeenCalledWith("bakery", true, true);
    const idle = createKarstboxProjectChannel({ bridge: b, turnsActive: async () => false });
    expect(await idle.replay!("charts", false, false, false)).toEqual({
      kind: "accepted",
      action: "replay",
    });
    expect(b.replay).toHaveBeenLastCalledWith("charts", false, false);
    expect(b.post).not.toHaveBeenCalled();
    // A local project loads no replay (D21).
    expect(local(() => accepted("reset")).channel.replay).toBeUndefined();
  });
});

describe("local starter", () => {
  test("reads the recorded starter's title from the status route, null when it cannot", async () => {
    const reply = (status: number, body: unknown) => async () =>
      new Response(JSON.stringify(body), { status });
    const status = {
      revision: 3,
      appDatabase: false,
      envKeys: 0,
      conversations: "none",
      starter: "Melty Karts",
    };
    const channel = (fetch: () => Promise<Response>, clientId: string | null = "pbc1_test") =>
      createLocalProjectChannel({ clientId: () => clientId, fetch });
    expect(await channel(reply(200, status)).starter?.()).toBe("Melty Karts");
    expect(await channel(reply(200, { ...status, starter: null })).starter?.()).toBeNull();
    expect(await channel(reply(404, {})).starter?.()).toBeNull();
    expect(await channel(reply(200, { ...status, revision: 2 })).starter?.()).toBeNull();
    expect(await channel(reply(200, status), null).starter?.()).toBeNull();
  });
});

describe("fresh project (D15, R3)", () => {
  test("skips the confirmation with no conversation or only replays' and no `.env` key", () => {
    // Replays are disposable: their revisions and app rows never ask.
    for (const conversations of ["none", "replay"] as const) {
      expect(isFreshProject({ conversations, envKeys: 0 }), conversations).toBe(true);
      expect(isFreshProject({ conversations, envKeys: 1 }), conversations).toBe(false);
    }
    expect(isFreshProject({ conversations: "other", envKeys: 0 })).toBe(false);
  });

  test("reads the status, and asks when it cannot be read", async () => {
    const status = { appDatabase: true, envKeys: 0, conversations: "none", starter: null } as const;
    expect(await readProjectFresh({ status: async () => status })).toBe(true);
    for (const [conversations, skips] of [
      ["none", true],
      ["replay", true],
      ["other", false],
    ] as const)
      expect(
        await readProjectFresh({ status: async () => ({ ...status, conversations }) }),
        conversations,
      ).toBe(skips);
    expect(await readProjectFresh({ status: async () => ({ ...status, envKeys: 3 }) })).toBe(false);
    for (const unknown of [async () => null, () => Promise.reject(new Error("offline"))])
      expect(await readProjectFresh({ status: unknown })).toBe(false);
  });
});

describe("export split button", () => {
  const items = (menu: ReturnType<typeof projectExportMenu>) =>
    menu.items.map(({ database, label, enabled, reason }) => [database, label, enabled, reason]);

  test("marks the default, and its main part exports it while that mode can", () => {
    const menu = projectExportMenu({
      default: "sqlite",
      modes: { sqlite: { available: true }, postgres: { available: true } },
    });
    expect(menu.main).toBe(true);
    expect(items(menu)).toEqual([
      ["sqlite", "SQLite (default)", true, null],
      ["postgres", "Postgres", true, null],
    ]);
    expect(menu.blocked).toBeNull();
  });

  test("a refused mode is disabled with its reason; a refused default disables the main part", () => {
    const reason = settingsNote("", [
      { code: "KST_EJECT_PROJECT_NOT_EXPORTABLE", message: "raw Drizzle." },
    ]);
    const menu = projectExportMenu({
      default: "sqlite",
      modes: { sqlite: { available: false, reason }, postgres: { available: true } },
    });
    expect(menu.main).toBe(false);
    expect(items(menu)).toEqual([
      ["sqlite", "SQLite (default)", false, reason],
      ["postgres", "Postgres", true, null],
    ]);
    expect(menu.blocked).toBeNull();
  });

  test("every mode refused blocks Export with the reasons once each; unprobed shows nothing enabled", () => {
    const missing = { code: "KST_INSTALLED_PACKAGE_MISSING", message: "No release metadata." };
    const reason = settingsNote("", [missing]);
    const blocked = projectExportMenu({
      default: "postgres",
      modes: { sqlite: { available: false, reason }, postgres: { available: false, reason } },
    });
    expect(blocked.main).toBe(false);
    expect(blocked.blocked).toEqual(reason);
    const drizzle = { code: "KST_EJECT_PROJECT_NOT_EXPORTABLE", message: "raw Drizzle." };
    const two = projectExportMenu({
      default: null,
      modes: {
        sqlite: { available: false, reason: settingsNote("", [drizzle]) },
        postgres: { available: false, reason: settingsNote("Probe failed.", [missing]) },
      },
    });
    expect(two.blocked).toEqual(settingsNote("Probe failed.", [drizzle, missing]));
    expect(two.main).toBe(false);
    const unprobed = projectExportMenu(null);
    expect(unprobed.main).toBe(false);
    expect(unprobed.items.map((item) => item.enabled)).toEqual([false, false]);
    expect(unprobed.blocked).toBeNull();
  });

  test("without a known default nothing is marked and the main part needs both modes", () => {
    const menu = projectExportMenu({
      default: null,
      modes: { sqlite: { available: true }, postgres: { available: true } },
    });
    expect(menu.main).toBe(true);
    expect(menu.items.map((item) => item.label)).toEqual(["SQLite", "Postgres"]);
  });
});

describe("project section notices", () => {
  test("lifecycle answers become a status line", () => {
    expect(projectLifecycleNotice("restart", { kind: "accepted", action: "restart" })).toEqual({
      error: false,
      note: settingsNote("Restarting…"),
    });
    // A request that joined a Reset says the Reset runs.
    expect(projectLifecycleNotice("restart", { kind: "accepted", action: "reset" })).toMatchObject({
      note: { text: "Resetting…" },
    });
    expect(projectLifecycleNotice("backup", { kind: "accepted", action: "backup" })).toEqual({
      error: false,
      note: settingsNote("Backing up; the project restarts after."),
    });
    expect(projectLifecycleNotice("replay", { kind: "accepted", action: "replay" })).toEqual({
      error: false,
      note: settingsNote("Loading the replay…"),
    });
    const invalid = {
      code: "KST_RESTART_CONFIGURATION_INVALID",
      fault: "user" as const,
      message: "Invalid.",
    };
    expect(projectLifecycleNotice("restart", { kind: "refused", diagnostics: [invalid] })).toEqual({
      error: true,
      note: settingsNote("Fix karst.config.json in Configuration, Edit file.", [invalid]),
    });
    const unusable = {
      code: "KST_STARTER_RECORD_UNUSABLE",
      fault: "user" as const,
      message: "No starter.",
    };
    expect(projectLifecycleNotice("reset", { kind: "refused", diagnostics: [unusable] })).toEqual({
      error: true,
      note: settingsNote("", [unusable]),
    });
    expect(projectLifecycleNotice("backup", { kind: "unavailable" })).toMatchObject({
      error: true,
      note: { text: "Download full backup is not available for this project." },
    });
  });

  test("Reset's dialog says what is deleted; the running-turn dialog names the action it resends", () => {
    expect(projectConfirmText({ kind: "reset" }, "local")).toEqual({
      title: "Reset the project?",
      description: "Deletes everything, then starts fresh.",
      action: "Reset",
      destructive: true,
      mark: "confirm-reset",
    });
    expect(projectConfirmText({ kind: "reset" }, "karstbox", "Chat").description).toBe(
      startFreshText("Chat"),
    );
    expect(projectConfirmText({ kind: "runs", action: "restart", runs: "known" }, "local")).toEqual(
      {
        title: "End the running turn?",
        description: "A Pi turn is running; restarting ends it.",
        action: "End the turn and restart",
        destructive: false,
        mark: "confirm-runs",
      },
    );
    expect(
      projectConfirmText({ kind: "runs", action: "reset", runs: "unknown" }, "karstbox"),
    ).toMatchObject({
      title: "End any running turn?",
      description:
        "Studio could not tell whether a Pi turn is running; resetting ends any running turn.",
      action: "End the turn and reset",
      destructive: true,
    });
    expect(
      projectConfirmText({ kind: "runs", action: "backup", runs: "known" }, "karstbox").action,
    ).toBe("End the turn and back up");
  });

  test("reports become karstbox's toasts; excluded attachments are named", () => {
    expect(projectReportToast({ action: "restarted", crashed: false })).toEqual({
      title: "Restarted.",
    });
    expect(projectReportToast({ action: "restarted", crashed: true })).toEqual({
      title: "Restarted after a crash.",
    });
    expect(
      projectReportToast({
        action: "export-status",
        outcome: "downloaded",
        excludedAttachments: 1,
      }),
    ).toMatchObject({
      title: "App downloaded",
      description: "1 program attachment left out.",
    });
    const refused = [{ code: "KST_EJECT_INTEGRITY_FAILED", message: "Interpreter semantics." }];
    expect(
      projectReportToast({ action: "export-status", outcome: "refused", diagnostics: refused }),
    ).toEqual({ title: "Download app failed", diagnostics: refused, variant: "error" });
    expect(
      projectReportToast({
        action: "export-status",
        outcome: "failed",
        message: "KST_PROJECT_HOST_OPERATION_FAILED: x",
      }),
    ).toEqual({
      title: "Download app failed",
      description: "KST_PROJECT_HOST_OPERATION_FAILED: x",
      variant: "error",
    });
    expect(projectReportToast({ action: "backup-status", outcome: "downloaded" })).toEqual({
      title: "Backup downloaded",
      variant: "success",
    });
    expect(
      projectReportToast({ action: "backup-status", outcome: "failed", message: "KST_X: y" }),
    ).toEqual({ title: "Download full backup failed", description: "KST_X: y", variant: "error" });
    expect(
      projectReportToast({ action: "replay-status", outcome: "failed", message: "KST_X: z" }),
    ).toEqual({ title: "Replay did not load", description: "KST_X: z", variant: "error" });
    expect(
      projectReportToast({ action: "replay-status", outcome: "loaded", replay: "todo" }),
    ).toEqual({ title: "Replay loaded." });
    // The replays screen asks instead.
    expect(
      projectReportToast({ action: "replay-status", outcome: "refused", reason: "edited" }),
    ).toBeNull();
  });

  test("a karstbox Reset's toast says that a lost login needs signing in", () => {
    expect(projectReportToast({ action: "reset-done", loginLost: false })).toEqual({
      title: "The project was reset.",
    });
    expect(projectReportToast({ action: "reset-done", loginLost: true })).toEqual({
      title: "The project was reset.",
      description: "The login was lost; sign in again.",
      variant: "warning",
    });
    expect(projectReportToast({ action: "reset-done", loginLost: false, replay: "todo" })).toEqual({
      title: "Replay loaded.",
    });
  });

  test("Start fresh says the project is deleted for good and Download backup keeps a copy", () => {
    expect(startFreshText("Chat")).toBe(
      "Deletes this project for good and starts a fresh Chat starter. Download a backup first to keep a copy.",
    );
    expect(startFreshText(undefined)).toBe(
      "Deletes this project for good and starts a fresh starter. Download a backup first to keep a copy.",
    );
  });
});

describe("starter switch", () => {
  const chat = { name: "chat", title: "Chat", description: "A chat." };
  const empty = { name: "empty", title: "Empty", description: "Nothing yet." };
  const uiDemo = { name: "ui-demo", title: "UI demo", description: "The catalog." };
  const starters = { offered: [chat, empty, uiDemo], starter: "empty" };

  test("the row shows the recorded starter and the others in the page's order", () => {
    expect(starterRow(starters)).toEqual({ current: empty, others: [chat, uiDemo] });
    // A forced starter: the page offers only the recorded one.
    expect(starterRow({ offered: [chat], starter: "chat" })).toEqual({
      current: chat,
      others: [],
    });
  });
});
