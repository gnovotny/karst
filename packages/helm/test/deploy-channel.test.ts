// Deploy in Helm below the DOM: the channel's replies, what the row and the list of past deploys
// show for each state (an available, expired and claimed-or-refused deploy included), and the
// controller's confirmations, following a deploy, deleting and removing rows.
import { describe, expect, it } from "vitest";
import type {
  ProjectDeployRecordV1,
  ProjectDeployStateV1,
  ProjectDeployStatusV1,
} from "../src/project-deploy-protocol";
import {
  createDeployChannel,
  createDeployController,
  DEPLOY_POLL_FAILURES,
  deployView,
  TURN_DEPLOY_UPDATE_MIN_LEFT_MS,
  turnDeployChoice,
  type DeployChannel,
  type DeployReply,
  type DeployStatusReply,
  type DeployToast,
} from "../src/panel/deploy-channel";

const ID = "0b7f2d1c-0000-4000-8000-000000000000";
const EXPIRES = Date.parse("2026-11-23T15:42:00.000Z");
const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const dateTime = (ms: number) => new Date(ms).toISOString().slice(5, 16).replace("T", " ");
const status = (
  deploy: ProjectDeployStateV1,
  availability: ProjectDeployStatusV1["availability"] = { available: true },
  deploys: readonly ProjectDeployRecordV1[] = [],
): DeployStatusReply => ({
  kind: "status",
  status: { revision: 3, outcome: "deploy-status", availability, deploy, deploys },
});
const RECORD: Extract<ProjectDeployRecordV1, { standing: "available" }> = {
  deployId: ID,
  deployedAt: EXPIRES - 60 * 60_000,
  updatedAt: null,
  acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
  url: "https://my-app.brisk-otter.workers.dev",
  expiresAt: EXPIRES,
  standing: "available",
  claimUrl: "https://dash.cloudflare.com/claim/abc",
};
const { claimUrl: _claim, ...ENDED_BASE } = RECORD;
const EXPIRED: ProjectDeployRecordV1 = { ...ENDED_BASE, standing: "expired" };
const DEPLOYED = status({ kind: "deployed", deployId: ID }, { available: true }, [RECORD]);

describe("deploy channel", () => {
  const channel = (answer: Response | Error, sent: unknown[] = []) =>
    createDeployChannel({
      clientId: () => "pbc1_client",
      fetch: async (url, init) => {
        expect(url).toBe("/__karst/project/deploy");
        expect(new Headers(init.headers).get("x-karst-project-client")).toBe("pbc1_client");
        sent.push(JSON.parse(init.body as string));
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });

  it("sends each command and reads the status, a 404, a refusal and a failure", async () => {
    const sent: unknown[] = [];
    const body = {
      revision: 3,
      outcome: "deploy-status",
      availability: { available: true },
      deploy: { kind: "idle" },
      deploys: [],
    };
    const answered = channel(Response.json(body, { status: 202 }), sent);
    await expect(answered.deploy()).resolves.toMatchObject({ kind: "status" });
    await answered.status(ID);
    await answered.update(ID, false);
    await answered.update(ID, true);
    await answered.remove(ID);
    await answered.forget(ID);
    expect(sent).toEqual([
      { kind: "deploy", acceptTerms: true },
      { kind: "status", deployId: ID },
      { kind: "update", deployId: ID },
      { kind: "update", deployId: ID, resetData: true },
      { kind: "delete", deployId: ID },
      { kind: "forget", deployId: ID },
    ]);
    await expect(channel(new Response("", { status: 404 })).status()).resolves.toEqual({
      kind: "unavailable",
    });
    const diagnostics = [{ code: "KST_CLOUDFLARE_API_REFUSED", message: "HTTP 500" }];
    await expect(
      channel(
        Response.json({ revision: 1, outcome: "refused", diagnostics }, { status: 409 }),
      ).remove(ID),
    ).resolves.toEqual({ kind: "refused", diagnostics });
    await expect(channel(new TypeError("Failed to fetch")).status()).resolves.toEqual({
      kind: "unknown",
      message: "Failed to fetch",
    });
  });
});

describe("deploy view", () => {
  const now = EXPIRES - 30 * 60_000;

  it("hides the row without a Deploy route and before the first status; disables Deploy with the reason otherwise", () => {
    expect(deployView({ kind: "unavailable" }, now)).toMatchObject({
      shown: false,
      enabled: false,
      reason: null,
    });
    expect(deployView(null, now)).toMatchObject({ shown: false });
    expect(deployView({ kind: "unknown", message: "Failed to fetch" }, now)).toMatchObject({
      shown: true,
      enabled: false,
      reason: { text: "Status unknown: Failed to fetch", diagnostics: [] },
    });
    const view = deployView(
      status(
        { kind: "idle" },
        {
          available: false,
          diagnostic: { code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE", message: "no relay" },
        },
      ),
      now,
    );
    expect(view).toMatchObject({
      shown: true,
      enabled: false,
      reason: {
        text: "",
        diagnostics: [{ code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE", message: "no relay" }],
      },
    });
    expect(deployView(status({ kind: "idle" }), now)).toMatchObject({
      shown: true,
      enabled: true,
      reason: null,
    });
  });

  it("shows each stage while running, and a failure as its diagnostics", () => {
    for (const [stage, text] of [
      ["exporting", "Exporting the project with SQLite…"],
      ["building", "Building the Worker…"],
      ["creating-account", "Creating a temporary Cloudflare account…"],
      ["uploading", "Uploading the Worker and its assets…"],
    ] as const)
      expect(deployView(status({ kind: "running", deployId: ID, stage }), now)).toMatchObject({
        enabled: false,
        running: true,
        progress: text,
      });
    const failed = deployView(
      status({
        kind: "failed",
        deployId: ID,
        diagnostics: [{ code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED", message: "no tab build" }],
      }),
      now,
    );
    expect(failed).toMatchObject({
      enabled: true,
      failure: {
        text: "",
        diagnostics: [{ code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED", message: "no tab build" }],
      },
    });
  });

  it("lists each past deploy: its time, revision, app link, claim link until the expiry, then Delete or Remove from list", () => {
    const older: ProjectDeployRecordV1 = {
      ...EXPIRED,
      deployId: "1c2d3e4f-0000-4000-8000-000000000000",
      deployedAt: EXPIRES - 26 * 60 * 60_000,
      expiresAt: EXPIRES - 25 * 60 * 60_000,
      acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
      url: "https://old-app.brisk-otter.workers.dev",
    };
    const view = deployView(
      status({ kind: "idle" }, { available: true }, [RECORD, older]),
      now,
      time,
      dateTime,
    );
    expect(view.rows).toEqual([
      {
        deployId: ID,
        deployed: "Deployed 11-23 14:42",
        revision: "Revision apr2_b3:111111111111…",
        url: "https://my-app.brisk-otter.workers.dev",
        host: "my-app.brisk-otter.workers.dev",
        claimUrl: "https://dash.cloudflare.com/claim/abc",
        standing: "Claim by 15:42",
        updating: false,
        canDelete: true,
        settling: false,
      },
      {
        deployId: older.deployId,
        deployed: "Deployed 11-22 13:42",
        revision: "Revision apr2_b3:222222222222…",
        url: "https://old-app.brisk-otter.workers.dev",
        host: "old-app.brisk-otter.workers.dev",
        claimUrl: null,
        standing: "Expired or claimed",
        updating: false,
        canDelete: false,
        settling: false,
      },
    ]);
  });

  it("drops the claim link and Delete once Helm's clock passes the expiry, before the service says so", () => {
    const [row] = deployView(
      status({ kind: "idle" }, { available: true }, [RECORD]),
      EXPIRES,
      time,
      dateTime,
    ).rows;
    expect(row).toMatchObject({
      claimUrl: null,
      standing: "Expired or claimed",
      canDelete: false,
      url: RECORD.url,
    });
  });

  it("says a live deploy's link may not work yet for its first minute", () => {
    const settling = (at: number, record: ProjectDeployRecordV1 = RECORD) =>
      deployView(status({ kind: "idle" }, { available: true }, [record]), at).rows[0]!.settling;
    expect(settling(RECORD.deployedAt)).toBe(true);
    expect(settling(RECORD.deployedAt + 59_999)).toBe(true);
    expect(settling(RECORD.deployedAt + 60_000)).toBe(false);
    expect(settling(RECORD.deployedAt, EXPIRED)).toBe(false);
  });

  it("says a claimed or refused account is expired or claimed, and keeps its app link", () => {
    const [row] = deployView(
      status({ kind: "idle" }, { available: true }, [{ ...ENDED_BASE, standing: "token-refused" }]),
      now,
      time,
      dateTime,
    ).rows;
    expect(row).toMatchObject({
      claimUrl: null,
      standing: "Expired or claimed",
      canDelete: false,
      url: RECORD.url,
    });
  });

  it("shows a running deploy above the list and a Delete's outcome", () => {
    const running = deployView(
      status(
        { kind: "running", deployId: "9a8b7c6d-0000-4000-8000-000000000000", stage: "building" },
        { available: true },
        [RECORD],
      ),
      now,
    );
    expect(running).toMatchObject({ progress: "Building the Worker…", deleted: false });
    expect(running.rows).toHaveLength(1);
    expect(deployView(status({ kind: "deleted", deployId: ID }), now)).toMatchObject({
      deleted: true,
      rows: [],
    });
  });

  it("says when the list's latest change is not saved, with the storage error", () => {
    const reply = DEPLOYED as Extract<DeployStatusReply, { kind: "status" }>;
    const unsaved = deployView(
      {
        ...reply,
        status: {
          ...reply.status,
          unsaved: { code: "KST_PROJECT_HOST_OPERATION_FAILED", message: "ENOSPC" },
        },
      },
      now,
    );
    expect(unsaved.unsaved).toEqual({
      text: "List not saved yet.",
      diagnostics: [{ code: "KST_PROJECT_HOST_OPERATION_FAILED", message: "ENOSPC" }],
    });
    expect(deployView(DEPLOYED, now).unsaved).toBeNull();
  });
});

describe("deploy controller", () => {
  /** A channel answering from queues, and a scheduler the test runs by hand. */
  function harness(replies: {
    status?: DeployReply[];
    deploy?: DeployReply;
    update?: DeployReply[];
    remove?: DeployReply;
    forget?: DeployReply;
  }) {
    const calls: string[] = [];
    const toasts: DeployToast[] = [];
    const timers: (() => void)[] = [];
    const statuses = [...(replies.status ?? [])];
    const updates = [...(replies.update ?? [])];
    const channel: DeployChannel = {
      status: async (deployId) => {
        calls.push(`status ${deployId ?? ""}`.trim());
        return statuses.shift() ?? status({ kind: "idle" });
      },
      deploy: async () => {
        calls.push("deploy");
        return replies.deploy!;
      },
      update: async (deployId, resetData) => {
        calls.push(`update ${deployId}${resetData ? " reset" : ""}`);
        return updates.shift()!;
      },
      remove: async (deployId) => {
        calls.push(`delete ${deployId}`);
        return replies.remove!;
      },
      forget: async (deployId) => {
        calls.push(`forget ${deployId}`);
        return replies.forget!;
      },
    };
    const controller = createDeployController(channel, {
      changed: () => {},
      toast: (toast) => toasts.push(toast),
      schedule: (run) => {
        timers.push(run);
        return () => {};
      },
    });
    /** Runs the next scheduled poll and lets its answer land. */
    const tick = async () => {
      timers.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { controller, calls, toasts, timers, tick, settle };
  }

  it("keeps the newest status read when two answer out of order", async () => {
    const answers: ((reply: DeployReply) => void)[] = [];
    const channel = {
      status: () => new Promise<DeployReply>((resolve) => answers.push(resolve)),
    } as unknown as DeployChannel;
    const controller = createDeployController(channel, { changed: () => {}, toast: () => {} });
    controller.refresh();
    controller.refresh();
    const unavailable = status(
      { kind: "idle" },
      {
        available: false,
        diagnostic: { code: "KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED", message: "" },
      },
    );
    answers[1]!(DEPLOYED);
    answers[0]!(unavailable);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state().reply).toBe(DEPLOYED);
  });

  it("asks for the terms, deploys, follows each stage and announces the result", async () => {
    const h = harness({
      deploy: status({ kind: "running", deployId: ID, stage: "exporting" }),
      status: [status({ kind: "running", deployId: ID, stage: "uploading" }), DEPLOYED],
    });
    h.controller.ask();
    expect(h.controller.state().confirm).toEqual({ kind: "deploy" });
    h.controller.confirm();
    expect(h.controller.state()).toMatchObject({ confirm: null, sending: true });
    await h.settle();
    expect(h.controller.state().sending).toBe(false);
    await h.tick();
    expect(deployView(h.controller.state().reply, 0).progress).toBe(
      "Uploading the Worker and its assets…",
    );
    await h.tick();
    expect(h.calls).toEqual(["deploy", `status ${ID}`, `status ${ID}`]);
    expect(h.timers).toHaveLength(0);
    expect(h.toasts).toEqual([
      {
        title: "Deployed",
        description: `${RECORD.url} may answer 404 for a minute.`,
        variant: "success",
      },
    ]);
  });

  it("keeps following a deploy through a refused status read", async () => {
    const h = harness({
      deploy: status({ kind: "running", deployId: ID, stage: "uploading" }),
      status: [
        {
          kind: "refused",
          diagnostics: [{ code: "KST_PROJECT_HOST_OPERATION_FAILED", message: "probe failed" }],
        },
        DEPLOYED,
      ],
    });
    h.controller.ask();
    h.controller.confirm();
    await h.settle();
    await h.tick();
    expect(h.timers).toHaveLength(1);
    await h.tick();
    expect(h.toasts.map((toast) => toast.title)).toEqual(["Deployed"]);
    expect(h.controller.state().notice).toBeNull();
  });

  it("keeps a running deploy through unanswered reads, then shows the interrupted deploy", async () => {
    const unknown: DeployReply = { kind: "unknown", message: "Failed to fetch" };
    const interrupted = status({
      kind: "failed",
      deployId: ID,
      diagnostics: [{ code: "KST_CLOUDFLARE_DEPLOY_INTERRUPTED", message: "Deploy again." }],
    });
    const h = harness({
      deploy: status({ kind: "running", deployId: ID, stage: "building" }),
      status: [unknown, unknown, interrupted],
    });
    h.controller.ask();
    h.controller.confirm();
    await h.settle();
    await h.tick();
    await h.tick();
    expect(deployView(h.controller.state().reply, 0).running).toBe(true);
    await h.tick();
    expect(h.toasts).toEqual([
      {
        title: "Deploy failed",
        diagnostics: [{ code: "KST_CLOUDFLARE_DEPLOY_INTERRUPTED", message: "Deploy again." }],
        variant: "error",
      },
    ]);
  });

  it("stops following after too many unanswered reads and says the outcome is unknown", async () => {
    const h = harness({
      deploy: status({ kind: "running", deployId: ID, stage: "building" }),
      status: Array.from({ length: DEPLOY_POLL_FAILURES }, () => ({
        kind: "unknown" as const,
        message: "Failed to fetch",
      })),
    });
    h.controller.ask();
    h.controller.confirm();
    await h.settle();
    for (let poll = 0; poll < DEPLOY_POLL_FAILURES; poll++) await h.tick();
    expect(h.timers).toHaveLength(0);
    expect(h.controller.state().notice).toEqual({
      text: "Outcome unknown: Failed to fetch",
      diagnostics: [],
    });
  });

  it("deletes a listed app after its confirmation, and shows a refused Delete beside the kept row", async () => {
    const h = harness({
      status: [DEPLOYED],
      remove: {
        kind: "refused",
        diagnostics: [{ code: "KST_CLOUDFLARE_API_REFUSED", message: "HTTP 500" }],
      },
    });
    h.controller.refresh();
    await h.settle();
    h.controller.askRemove(ID);
    expect(h.controller.state().confirm).toEqual({ kind: "delete", deployId: ID });
    h.controller.cancel();
    h.controller.confirm();
    expect(h.calls).toEqual(["status"]);
    h.controller.askRemove(ID);
    h.controller.confirm();
    expect(h.controller.state()).toMatchObject({ confirm: null, changing: ID });
    await h.settle();
    expect(h.calls).toEqual(["status", `delete ${ID}`]);
    expect(h.controller.state()).toMatchObject({
      changing: null,
      notice: {
        text: "",
        diagnostics: [{ code: "KST_CLOUDFLARE_API_REFUSED", message: "HTTP 500" }],
      },
    });
    expect(deployView(h.controller.state().reply, 0).rows[0]?.canDelete).toBe(true);
  });

  it("updates a live app, asking before a changed schema empties its database", async () => {
    const UPDATE = "9a8b7c6d-0000-4000-8000-000000000000";
    const running = status(
      { kind: "running", deployId: UPDATE, stage: "exporting", updates: ID },
      { available: true },
      [RECORD],
    );
    const failed = (code: string) =>
      status(
        { kind: "failed", deployId: UPDATE, updates: ID, diagnostics: [{ code, message: "no" }] },
        { available: true },
        [RECORD],
      );
    const updated = status(
      { kind: "updated", deployId: UPDATE, updates: ID },
      { available: true },
      [{ ...RECORD, updatedAt: RECORD.deployedAt + 120_000 }],
    );
    const h = harness({
      update: [running, running, running],
      status: [
        failed("KST_CLOUDFLARE_UPDATE_RESETS_DATA"),
        updated,
        failed("KST_CLOUDFLARE_API_REFUSED"),
      ],
    });
    h.controller.update(ID);
    await h.settle();
    expect(deployView(h.controller.state().reply, 0).rows[0]).toMatchObject({ updating: true });
    await h.tick();
    expect(h.controller.state().confirm).toEqual({ kind: "reset", deployId: ID });
    expect(h.toasts).toEqual([]);
    h.controller.confirm();
    await h.settle();
    await h.tick();
    expect(h.calls).toEqual([
      `update ${ID}`,
      `status ${UPDATE}`,
      `update ${ID} reset`,
      `status ${UPDATE}`,
    ]);
    expect(deployView(h.controller.state().reply, 0, time, dateTime).rows[0]).toMatchObject({
      deployed: "Updated 11-23 14:44",
      updating: false,
    });
    h.controller.update(ID);
    await h.settle();
    await h.tick();
    expect(h.controller.state().confirm).toBeNull();
    expect(h.toasts.map((toast) => toast.title)).toEqual(["Updated", "Update failed"]);
  });

  it("asks to empty only the app whose Update it sent, and says when that Update did not start", async () => {
    const OTHER = "1c2d3e4f-0000-4000-8000-000000000000";
    const running = status({ kind: "running", deployId: "u", stage: "exporting", updates: OTHER });
    const failed = status({
      kind: "failed",
      deployId: "u",
      updates: OTHER,
      diagnostics: [{ code: "KST_CLOUDFLARE_UPDATE_RESETS_DATA", message: "changed" }],
    });
    const found = harness({ status: [running, failed] });
    found.controller.refresh();
    await found.settle();
    await found.tick();
    expect(found.controller.state().confirm).toBeNull();
    const joined = harness({ update: [running], status: [failed] });
    joined.controller.update(ID);
    await joined.settle();
    expect(joined.controller.state().notice?.text).toContain("did not start");
    await joined.tick();
    expect(joined.controller.state()).toMatchObject({ confirm: null, notice: null });
    expect(joined.calls).toEqual([`update ${ID}`, "status u"]);
  });

  it("keeps a refused Delete's reason when a followed run settles", async () => {
    const run = { deployId: "u", updates: ID };
    const h = harness({
      update: [status({ kind: "running", stage: "uploading", ...run })],
      remove: {
        kind: "refused",
        diagnostics: [{ code: "KST_CLOUDFLARE_API_REFUSED", message: "no" }],
      },
      status: [status({ kind: "updated", ...run })],
    });
    h.controller.update(ID);
    await h.settle();
    h.controller.askRemove("other");
    h.controller.confirm();
    await h.settle();
    await h.tick();
    expect(h.toasts.map((toast) => toast.title)).toEqual(["Updated"]);
    expect(h.controller.state().notice?.diagnostics).toHaveLength(1);
  });

  it("follows an Update whose reply was lost", async () => {
    const h = harness({
      update: [{ kind: "unknown", message: "Failed to fetch" }],
      status: [
        status({ kind: "running", deployId: "u", stage: "building", updates: ID }),
        status({ kind: "updated", deployId: "u", updates: ID }),
      ],
    });
    h.controller.update(ID);
    expect(h.controller.state()).toMatchObject({ updating: ID, changing: null });
    await h.settle();
    expect(h.controller.state().notice?.text).toBe("Outcome unknown: Failed to fetch");
    await h.tick();
    expect(h.controller.state().notice).toBeNull();
    expect(h.toasts.map((toast) => toast.title)).toEqual(["Updated"]);
  });

  it("removes a row from the list without Delete", async () => {
    const h = harness({
      status: [DEPLOYED],
      forget: status({ kind: "idle" }),
    });
    h.controller.refresh();
    await h.settle();
    h.controller.forget(ID);
    await h.settle();
    expect(h.calls).toEqual(["status", `forget ${ID}`]);
    expect(deployView(h.controller.state().reply, 0).rows).toEqual([]);
  });
});

describe("a turn card's Deploy", () => {
  const SAVED = `apr2_b3:${"2".repeat(32)}`;
  const OTHER = {
    ...RECORD,
    deployId: "0b7f2d1c-0000-4000-8000-000000000001",
    deployedAt: RECORD.deployedAt - 10 * 60_000,
    expiresAt: EXPIRES - 10 * 60_000,
    url: "https://old-app.brisk-otter.workers.dev",
  };
  const idle = (
    deploys: readonly ProjectDeployRecordV1[],
    availability: ProjectDeployStatusV1["availability"] = { available: true },
  ) => status({ kind: "idle" }, availability, deploys);
  const early = EXPIRES - 30 * 60_000;
  const choose = (reply: DeployStatusReply | null, now = early) =>
    turnDeployChoice(reply, SAVED, now, time);

  it("offers Deploy alone with no live app, and nothing before a status", () => {
    expect(choose(null)).toBeNull();
    expect(choose({ kind: "unavailable" })).toBeNull();
    expect(choose(idle([EXPIRED]))).toEqual({
      primary: { kind: "deploy" },
      menu: [],
      running: false,
      progress: null,
    });
    // Past its expiry by Helm's clock a row the service still lists as available is not live.
    expect(choose(idle([RECORD]), EXPIRES)?.primary).toEqual({ kind: "deploy" });
  });

  it("leads with the newest live app's Update, New deploy and older Updates in the menu", () => {
    expect(choose(idle([RECORD, OTHER]))).toEqual({
      primary: {
        kind: "update",
        deployId: ID,
        host: "my-app.brisk-otter.workers.dev",
        expires: "Expires 15:42",
      },
      menu: [
        { kind: "deploy" },
        {
          kind: "update",
          deployId: OTHER.deployId,
          host: "old-app.brisk-otter.workers.dev",
          expires: "Expires 15:32",
        },
      ],
      running: false,
      progress: null,
    });
  });

  it("leads with New deploy once the newest live app expires within five minutes", () => {
    const late = EXPIRES - TURN_DEPLOY_UPDATE_MIN_LEFT_MS + 1;
    const choice = choose(idle([RECORD]), late);
    expect(choice?.primary).toEqual({ kind: "deploy" });
    expect(choice?.menu).toEqual([
      {
        kind: "update",
        deployId: ID,
        host: "my-app.brisk-otter.workers.dev",
        expires: "Expires 15:42",
      },
    ]);
    expect(choose(idle([RECORD]), late - 1)?.primary.kind).toBe("update");
  });

  it("opens a live app already built from the revision, with New deploy in the menu", () => {
    const built = { ...OTHER, acceptedRevisionId: SAVED };
    expect(choose(idle([RECORD, built]))).toEqual({
      primary: { kind: "open", url: built.url, host: "old-app.brisk-otter.workers.dev" },
      menu: [{ kind: "deploy" }],
      running: false,
      progress: null,
    });
  });

  it("shows only Open while Deploy is unavailable", () => {
    const unavailable = {
      available: false as const,
      diagnostic: { code: "KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED", message: "not served" },
    };
    expect(choose(idle([RECORD], unavailable))).toBeNull();
    const built = { ...RECORD, acceptedRevisionId: SAVED };
    expect(choose(idle([built], unavailable))).toEqual({
      primary: { kind: "open", url: built.url, host: "my-app.brisk-otter.workers.dev" },
      menu: [],
      running: false,
      progress: null,
    });
  });

  it("names a running deploy's stage", () => {
    const choice = choose(
      status(
        { kind: "running", deployId: "next", stage: "building", updates: ID },
        { available: true },
        [RECORD],
      ),
    );
    expect(choice?.running).toBe(true);
    expect(choice?.progress).toBe("Building the Worker…");
    expect(choice?.primary.kind).toBe("update");
  });
});
