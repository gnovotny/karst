// Helm's Deploy route over a fake deploy: each stage as status reports it, each failure, one
// deploy at a time, a deploy the service process no longer knows, and the list of past deploys
// in the project's host state: kept across a restart with its tokens, Delete by a stored token,
// tokens and claim links erased at expiry and on a refused token, the 20-row cap, Remove from
// list, and no reply carrying a token. Through the gateway: the project-origin check, and 404
// where the service has no Deploy.
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import {
  parseProjectDeployStatusV1,
  type ProjectDeployStateV1,
  type ProjectDeployStatusV1,
} from "@karst/helm/project-deploy-protocol";
import { parseProjectExportRefusalV1 } from "@karst/helm/project-export-protocol";

import { createAuthoringEvents } from "../src/authoring-events.js";
import {
  projectDeployPort,
  createProjectDeployRoute,
  deployRevisionV1,
  type ProjectDeployExportV1,
  type ProjectDeployPortV1,
} from "../src/cloudflare/deploy-route.js";
import {
  fileDeployRecordStore,
  projectDeployRecordsPath,
  type DeployRecordStoreV1,
} from "../src/cloudflare/deploy-records.js";
import type { DeployBuildFactsV1 } from "../src/cloudflare/build/facts.js";
import { CloudflareDeployError } from "../src/cloudflare/deploy-error.js";
import type {
  CloudflareDeploymentV1,
  CloudflareRemovalV1,
  CloudflareUpdateV1,
} from "../src/cloudflare/deploy.js";
import type { CloudflareWorkerBuildV1 } from "../src/cloudflare/worker-build.js";
import type { ProjectExportRouteV1 } from "../src/project-export-route.js";
import { streamedExportOutcome } from "../src/source-export.js";
import { collectGarbage } from "./helpers/collect-garbage.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const EXPIRES = Date.parse("2026-11-23T15:42:00.000Z");
const START = EXPIRES - 60 * 60_000;
const REVISION = `apr2_b3:${"1".repeat(32)}`;
const TOKEN = "cf-temporary-token-0123456789abcdef";
const CLAIM = "https://dash.cloudflare.com/claim/abc";
const FACTS: DeployBuildFactsV1 = {
  ssr: false,
  pages: undefined,
  serverModules: [],
  publicEnvironment: {},
  styleAssets: {},
};
const EXPORTED: ProjectDeployExportV1 = {
  tree: new Map([["package.json", bytes("{}")]]),
  facts: FACTS,
  acceptedRevisionId: REVISION,
};
const BUILD = {
  main: "server.js",
  worker: { migrations: [{ tag: "v1", newSqliteClasses: ["KarstData"] }] },
} as unknown as CloudflareWorkerBuildV1;

const temporaryRoots: string[] = [];
afterAll(async () => {
  for (const root of temporaryRoots) await rm(root, { recursive: true, force: true });
});
/** A project root whose list file the store writes as the service process does. */
async function projectRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-deploy-list-"));
  temporaryRoots.push(root);
  return root;
}
const listFile = (root: string) => readFile(projectDeployRecordsPath(root), "utf8");

/** A step the test releases: `wait` resolves when the route reaches it. */
function gate<T>() {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  let reached!: () => void;
  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return {
    run: () => {
      reached();
      return promise;
    },
    entered,
    release,
    fail,
  };
}

/** The client's result for worker `name`; its token is only in `removal`. */
function deployment(name = "my-app"): CloudflareDeploymentV1 {
  return {
    url: `https://${name}.brisk-otter.workers.dev`,
    claimUrl: CLAIM,
    expiresAt: EXPIRES,
    removal: { accountId: "acc0123", token: TOKEN, workerName: name, databaseIds: ["d1-uuid-1"] },
  };
}

/** A store in memory; while `failing` is set, each write rejects with it. */
function memoryStore(): DeployRecordStoreV1 & { text: () => string; failing: Error | null } {
  let text = "[]";
  const store = {
    failing: null as Error | null,
    read: async () => JSON.parse(text) as never,
    write: async (records: unknown) => {
      if (store.failing !== null) throw store.failing;
      text = JSON.stringify(records);
    },
    text: () => text,
  };
  return store;
}

function fixture(
  overrides: Partial<ProjectDeployPortV1> & {
    remove?: (removal: CloudflareRemovalV1) => Promise<"removed" | "token-refused">;
  } = {},
  clock = { now: START },
) {
  const exporting = gate<ProjectDeployExportV1>();
  const building = gate<CloudflareWorkerBuildV1>();
  const deploying = gate<CloudflareDeploymentV1>();
  const removals: CloudflareRemovalV1[] = [];
  const port: ProjectDeployPortV1 = {
    root: "/projects/app",
    availability: async () => ({ available: true }),
    export: exporting.run,
    build: async (exported) => {
      expect(exported).toBe(EXPORTED);
      return building.run();
    },
    deploy: async (build, onStage) => {
      expect(build).toBe(BUILD);
      onStage("creating-account");
      await Promise.resolve();
      onStage("uploading");
      return deploying.run();
    },
    update: async () => "updated",
    records: memoryStore(),
    listRepair: "clear it so",
    now: () => clock.now,
    ...overrides,
    remove: async (removal) => {
      removals.push(removal);
      return (overrides.remove ?? (async () => "removed" as const))(removal);
    },
  };
  const route = createProjectDeployRoute(port);
  /** Every reply; none may carry the token. */
  const post = async (command: unknown) => {
    const response = await route.handle(bytes(JSON.stringify(command)));
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    return { status: response.status, body: JSON.parse(text) as unknown };
  };
  const status = async (deployId?: string): Promise<ProjectDeployStatusV1> =>
    parseProjectDeployStatusV1(
      (await post({ kind: "status", ...(deployId === undefined ? {} : { deployId }) })).body,
    );
  const state = async (deployId?: string): Promise<ProjectDeployStateV1> =>
    (await status(deployId)).deploy;
  /** Starts a deploy and returns its id. */
  const start = async (): Promise<string> => {
    const { status: code, body } = await post({ kind: "deploy", acceptTerms: true });
    expect(code).toBe(202);
    const deploy = parseProjectDeployStatusV1(body).deploy;
    expect(deploy).toMatchObject({ kind: "running", stage: "exporting" });
    return (deploy as { deployId: string }).deployId;
  };
  return {
    route,
    port,
    post,
    status,
    state,
    start,
    exporting,
    building,
    deploying,
    removals,
    advance: (ms: number) => {
      clock.now += ms;
    },
  };
}

/**
 * A route that runs every deploy straight through to `deployed` with worker `name`, over `records`
 * and `clock`: one route per service process, the store shared across restarts.
 */
function serviceProcess(
  records: DeployRecordStoreV1,
  clock: { now: number },
  remove?: (removal: CloudflareRemovalV1) => Promise<"removed" | "token-refused">,
  update?: ProjectDeployPortV1["update"],
) {
  let next = 0;
  const f = fixture(
    {
      records,
      export: async () => EXPORTED,
      build: async () => BUILD,
      deploy: async () => ({
        ...deployment(`app-${String(++next)}`),
        expiresAt: clock.now + 60 * 60_000,
      }),
      ...(remove === undefined ? {} : { remove }),
      ...(update === undefined ? {} : { update }),
    },
    clock,
  );
  /** Runs one deploy to its row and returns its id. */
  const deployed = async (): Promise<string> => {
    const deployId = await f.start();
    await expect.poll(() => f.state(deployId).then((state) => state.kind)).toBe("deployed");
    return deployId;
  };
  return { ...f, deployed };
}

describe("deploy route", () => {
  it("reports each stage, then lists the result with its revision, links and expiry", async () => {
    const f = fixture();
    expect(await f.status()).toMatchObject({ deploy: { kind: "idle" }, deploys: [] });
    const deployId = await f.start();
    await f.exporting.entered;
    expect(await f.state(deployId)).toEqual({ kind: "running", deployId, stage: "exporting" });
    f.exporting.release(EXPORTED);
    await f.building.entered;
    expect(await f.state(deployId)).toMatchObject({ stage: "building" });
    f.building.release(BUILD);
    await f.deploying.entered;
    expect(await f.state(deployId)).toMatchObject({ stage: "uploading" });
    f.advance(90_000);
    f.deploying.release(deployment());
    await expect.poll(() => f.state(deployId)).toEqual({ kind: "deployed", deployId });
    expect((await f.status()).deploys).toEqual([
      {
        deployId,
        deployedAt: START + 90_000,
        updatedAt: null,
        acceptedRevisionId: REVISION,
        url: "https://my-app.brisk-otter.workers.dev",
        expiresAt: EXPIRES,
        standing: "available",
        claimUrl: CLAIM,
      },
    ]);
  });

  it("lets the exported tree go once the build has it, while the deploy client runs", async () => {
    let tree: WeakRef<object> | undefined;
    const f = fixture({
      export: async () => {
        const exported = {
          tree: new Map([["package.json", bytes("{}")]]),
          facts: FACTS,
          acceptedRevisionId: REVISION,
        };
        tree = new WeakRef(exported.tree);
        return exported;
      },
      build: async () => BUILD,
    });
    const deployId = await f.start();
    await f.deploying.entered;
    await collectGarbage();
    expect(tree!.deref()).toBeUndefined();
    f.deploying.release(deployment());
    await expect.poll(() => f.state(deployId).then((value) => value.kind)).toBe("deployed");
  });

  it("runs one deploy at a time: a second Deploy joins the running one", async () => {
    const f = fixture();
    const first = await f.start();
    const { status, body } = await f.post({ kind: "deploy", acceptTerms: true });
    expect(status).toBe(202);
    expect(parseProjectDeployStatusV1(body).deploy).toMatchObject({
      kind: "running",
      deployId: first,
    });
  });

  it("starts one deploy when two Deploys arrive before either is answered", async () => {
    const probing = gate<{ available: true }>();
    let exports = 0;
    const exporting = gate<ProjectDeployExportV1>();
    const f = fixture({
      availability: probing.run,
      export: () => {
        exports += 1;
        return exporting.run();
      },
    });
    const first = f.post({ kind: "deploy", acceptTerms: true });
    const second = f.post({ kind: "deploy", acceptTerms: true });
    await probing.entered;
    probing.release({ available: true });
    const answers = await Promise.all([first, second]);
    expect(answers.map((answer) => answer.status)).toEqual([202, 202]);
    const [one, two] = answers.map((answer) => parseProjectDeployStatusV1(answer.body).deploy);
    expect(one).toMatchObject({ kind: "running" });
    expect(two).toEqual(one);
    await exporting.entered;
    expect(exports).toBe(1);
  });

  it("answers a running deploy's status without the export probe, and a failed probe as unavailable", async () => {
    let probes = 0;
    let probeFails = false;
    const f = fixture({
      availability: async () => {
        probes += 1;
        if (probeFails) throw new Error("export probe failed");
        return { available: true };
      },
    });
    const deployId = await f.start();
    probeFails = true;
    const before = probes;
    const polled = await f.post({ kind: "status", deployId });
    expect(polled.status).toBe(200);
    expect(parseProjectDeployStatusV1(polled.body).deploy).toMatchObject({ kind: "running" });
    expect(probes).toBe(before);
    f.exporting.fail(new Error("stop"));
    await expect.poll(() => f.state(deployId).then((state) => state.kind)).toBe("failed");
    const idle = await f.post({ kind: "status" });
    expect(idle.status).toBe(200);
    expect(parseProjectDeployStatusV1(idle.body).availability).toMatchObject({
      available: false,
      diagnostic: { code: "KST_PROJECT_HOST_OPERATION_FAILED" },
    });
  });

  it("passes an export refusal through unchanged", async () => {
    const rawDrizzle = {
      code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
      fault: "user" as const,
      message: "native-export-raw-sql-on-sqlite",
    };
    const f = fixture({ export: async () => ({ refused: [rawDrizzle] }) });
    const deployId = await f.start();
    await expect
      .poll(() => f.state(deployId))
      .toEqual({
        kind: "failed",
        deployId,
        diagnostics: [rawDrizzle],
      });
  });

  it("fails with the build's or the client's code, and with a host fault for an uncoded throw", async () => {
    for (const [thrown, code] of [
      [
        new CloudflareDeployError("KST_CLOUDFLARE_BUILD_UNSUPPORTED", "user", "no tab build", {
          id: "rewrite-for-cloudflare-build",
          params: { form: "tab-build" },
        }),
        "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
      ],
      [
        new CloudflareDeployError("KST_CLOUDFLARE_RELAY_LIMITED", "system", "relay 429", {
          id: "retry-after",
          params: { call: "POST /provisioning/previews" },
        }),
        "KST_CLOUDFLARE_RELAY_LIMITED",
      ],
      [new Error("boom"), "KST_PROJECT_HOST_OPERATION_FAILED"],
    ] as const) {
      const f = fixture();
      const deployId = await f.start();
      f.exporting.release(EXPORTED);
      f.building.fail(thrown);
      await expect.poll(() => f.state(deployId).then((state) => state.kind)).toBe("failed");
      const state = (await f.state(deployId)) as Extract<ProjectDeployStateV1, { kind: "failed" }>;
      expect(state.diagnostics[0].code).toBe(code);
    }
  });

  it("refuses Deploy while unavailable, with the availability's reason", async () => {
    const diagnostic = {
      code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE",
      fault: "system" as const,
      message: "no relay",
    };
    const f = fixture({ availability: async () => ({ available: false, diagnostic }) });
    const { status, body } = await f.post({ kind: "deploy", acceptTerms: true });
    expect(status).toBe(409);
    expect(parseProjectExportRefusalV1(body).diagnostics).toEqual([diagnostic]);
    expect(await f.state()).toEqual({ kind: "idle" });
  });

  it("answers a deploy this process does not know, and does not list, as interrupted", async () => {
    const f = fixture();
    const state = await f.state("0b7f2d1c-0000-4000-8000-000000000000");
    expect(state).toMatchObject({
      kind: "failed",
      diagnostics: [{ code: "KST_CLOUDFLARE_DEPLOY_INTERRUPTED", fault: "system" }],
    });
  });

  it("Delete removes a listed deploy once and drops its row; a refused token ends its claim and Delete", async () => {
    const clock = { now: START };
    const service = serviceProcess(memoryStore(), clock);
    const older = await service.deployed();
    const deployId = await service.deployed();
    const deleted = await service.post({ kind: "delete", deployId: older });
    expect(deleted.status).toBe(200);
    const answer = parseProjectDeployStatusV1(deleted.body);
    expect(answer.deploy).toEqual({ kind: "deleted", deployId: older });
    expect(answer.deploys.map((row) => row.deployId)).toEqual([deployId]);
    await service.post({ kind: "delete", deployId: older });
    expect(service.removals).toEqual([
      { accountId: "acc0123", token: TOKEN, workerName: "app-1", databaseIds: ["d1-uuid-1"] },
    ]);

    const claimed = serviceProcess(memoryStore(), clock, async () => "token-refused");
    const claimedId = await claimed.deployed();
    const refused = await claimed.post({ kind: "delete", deployId: claimedId });
    const [row] = parseProjectDeployStatusV1(refused.body).deploys;
    expect(row).toMatchObject({ deployId: claimedId, standing: "token-refused" });
    expect(row).not.toHaveProperty("claimUrl");
    await claimed.post({ kind: "delete", deployId: claimedId });
    expect(claimed.removals).toHaveLength(1);
  });

  it("keeps Delete after a Delete Cloudflare refused, answering its code", async () => {
    const service = serviceProcess(memoryStore(), { now: START }, async () => {
      throw new CloudflareDeployError("KST_CLOUDFLARE_API_REFUSED", "system", "HTTP 500", {
        id: "report-system-fault",
        params: { reason: "refused", call: "DELETE /d1/database/:id", status: 500 },
      });
    });
    const deployId = await service.deployed();
    const { status, body } = await service.post({ kind: "delete", deployId });
    expect(status).toBe(409);
    expect(parseProjectExportRefusalV1(body).diagnostics[0].code).toBe(
      "KST_CLOUDFLARE_API_REFUSED",
    );
    expect((await service.status()).deploys).toMatchObject([{ deployId, standing: "available" }]);
  });

  it("Update runs under its own id and keeps the row's link and expiry, with its time and revision", async () => {
    const clock = { now: START };
    const updates: CloudflareUpdateV1[] = [];
    const records = memoryStore();
    const service = serviceProcess(
      records,
      clock,
      undefined,
      async (build, update, onStage, uploaded) => {
        expect(build).toBe(BUILD);
        onStage("uploading");
        updates.push(update);
        uploaded();
        return "updated";
      },
    );
    const deployId = await service.deployed();
    const before = (await service.status()).deploys[0]!;
    clock.now += 90_000;
    const { status, body } = await service.post({ kind: "update", deployId, resetData: true });
    expect(status).toBe(202);
    const running = parseProjectDeployStatusV1(body).deploy;
    expect(running).toMatchObject({ kind: "running", updates: deployId });
    const updateId = (running as { deployId: string }).deployId;
    expect(updateId).not.toBe(deployId);
    await expect
      .poll(() => service.state(updateId))
      .toEqual({ kind: "updated", deployId: updateId, updates: deployId });
    expect((await service.status()).deploys).toEqual([{ ...before, updatedAt: START + 90_000 }]);
    expect(updates).toMatchObject([
      { migrationTag: "v1", resetData: true, migrations: [], removal: { workerName: "app-1" } },
    ]);
    // A restarted service updates it from the saved row.
    const next = serviceProcess(records, clock, undefined, async (_build, update) => {
      updates.push(update);
      return "updated";
    });
    await next.post({ kind: "update", deployId });
    await expect.poll(() => updates.length).toBe(2);
    expect(updates[1]).toMatchObject({ migrationTag: "v1", resetData: false });
    expect(updates[1]!.removal).toEqual(updates[0]!.removal);
  });

  it("an update holds Deploy's slot and its row's Delete; another row's Delete leaves it running", async () => {
    let release!: (outcome: "updated") => void;
    const service = serviceProcess(
      memoryStore(),
      { now: START },
      undefined,
      () => new Promise((resolve) => (release = resolve)),
    );
    const other = await service.deployed();
    const deployId = await service.deployed();
    const started = await service.post({ kind: "update", deployId });
    const updateId = (parseProjectDeployStatusV1(started.body).deploy as { deployId: string })
      .deployId;
    await expect.poll(() => service.state(updateId)).toMatchObject({ stage: "building" });
    const joined = await service.post({ kind: "deploy", acceptTerms: true });
    expect(parseProjectDeployStatusV1(joined.body).deploy).toMatchObject({ deployId: updateId });
    expect((await service.post({ kind: "delete", deployId })).status).toBe(409);
    expect((await service.post({ kind: "delete", deployId: other })).status).toBe(200);
    expect(service.removals.map((removal) => removal.workerName)).toEqual(["app-1"]);
    expect(await service.state(updateId)).toMatchObject({ kind: "running" });
    release("updated");
    await expect.poll(() => service.state(updateId)).toMatchObject({ kind: "updated" });
    expect((await service.post({ kind: "delete", deployId })).status).toBe(200);
  });

  it("a version that went up names its revision though its database failed, and a Delete does not hide an update's outcome", async () => {
    const next = `apr2_b3:${"2".repeat(32)}`;
    let exported = EXPORTED;
    const f = fixture({
      export: async () => exported,
      build: async () => BUILD,
      deploy: async () => deployment(),
      update: async (_build, _update, _stage, uploaded) => {
        uploaded();
        throw new CloudflareDeployError("KST_CLOUDFLARE_UPDATE_RESET_FAILED", "system", "no", {
          id: "retry-after",
          params: {},
        });
      },
    });
    const ids: string[] = [];
    for (let at = 0; at < 2; at++) {
      const id = await f.start();
      await expect.poll(() => f.state(id).then((state) => state.kind)).toBe("deployed");
      ids.push(id);
    }
    exported = { ...EXPORTED, acceptedRevisionId: next };
    f.advance(90_000);
    const { body } = await f.post({ kind: "update", deployId: ids[1] });
    const updateId = (parseProjectDeployStatusV1(body).deploy as { deployId: string }).deployId;
    await expect.poll(() => f.state(updateId).then((state) => state.kind)).toBe("failed");
    expect((await f.status()).deploys).toMatchObject([
      { deployId: ids[1], acceptedRevisionId: next, updatedAt: START + 90_000 },
      { deployId: ids[0], acceptedRevisionId: REVISION, updatedAt: null },
    ]);
    await f.post({ kind: "delete", deployId: ids[0] });
    expect(await f.state(updateId)).toMatchObject({
      updates: ids[1],
      diagnostics: [{ code: "KST_CLOUDFLARE_UPDATE_RESET_FAILED" }],
    });
  });

  it("a failed update keeps the row; a refused token ends it; an ended or unknown deploy is not updated", async () => {
    let outcome: () => Promise<"updated" | "token-refused"> = async () => {
      throw new CloudflareDeployError("KST_CLOUDFLARE_UPDATE_RESETS_DATA", "user", "changed", {
        id: "confirm-data-reset",
        params: { uploaded: false },
      });
    };
    const records = memoryStore();
    const service = serviceProcess(records, { now: START }, undefined, () => outcome());
    const deployId = await service.deployed();
    const settled = async () => {
      const { body } = await service.post({ kind: "update", deployId });
      const id = (parseProjectDeployStatusV1(body).deploy as { deployId: string }).deployId;
      await expect.poll(() => service.state(id).then((state) => state.kind)).toBe("failed");
      return service.state(id);
    };
    expect(await settled()).toMatchObject({
      updates: deployId,
      diagnostics: [{ code: "KST_CLOUDFLARE_UPDATE_RESETS_DATA", fault: "user" }],
    });
    expect((await service.status()).deploys).toMatchObject([
      { deployId, standing: "available", updatedAt: null },
    ]);
    outcome = async () => "token-refused";
    expect(await settled()).toMatchObject({
      diagnostics: [{ code: "KST_CLOUDFLARE_UPDATE_UNAVAILABLE" }],
    });
    expect((await service.status()).deploys).toMatchObject([{ standing: "token-refused" }]);
    expect(records.text()).not.toContain(TOKEN);
    for (const id of [deployId, "0b7f2d1c-0000-4000-8000-000000000000"])
      expect((await service.post({ kind: "update", deployId: id })).status).toBe(200);
    expect((await service.status()).deploy).toMatchObject({ kind: "failed" });
  });

  it("refuses an Update while the deploy's Delete runs", async () => {
    let release!: (outcome: "removed") => void;
    const service = serviceProcess(
      memoryStore(),
      { now: START },
      () => new Promise((resolve) => (release = resolve)),
    );
    const deployId = await service.deployed();
    const deleting = service.post({ kind: "delete", deployId });
    await expect.poll(() => service.removals.length).toBe(1);
    expect((await service.post({ kind: "update", deployId })).status).toBe(409);
    release("removed");
    expect((await deleting).status).toBe(200);
    expect((await service.status()).deploy).toEqual({ kind: "deleted", deployId });
  });

  it("refuses a body that is not a command", async () => {
    const f = fixture();
    expect((await f.route.handle(null)).status).toBe(415);
    expect((await f.route.handle(new Uint8Array(2048))).status).toBe(413);
    for (const command of [
      { kind: "deploy" },
      { kind: "deploy", acceptTerms: false },
      { kind: "delete" },
      { kind: "status", deployId: "not an id!" },
      { kind: "status", extra: 1 },
    ])
      expect((await f.post(command)).status, JSON.stringify(command)).toBe(400);
  });
});

describe("deploy list in the project's host state", () => {
  it("survives a restart with its token: the deploy is still deployed and Delete works", async () => {
    const root = await projectRoot();
    const clock = { now: START };
    const first = serviceProcess(fileDeployRecordStore(projectDeployRecordsPath(root)), clock);
    const deployId = await first.deployed();
    // The file holds the token, so Delete works after a restart.
    expect(await listFile(root)).toContain(TOKEN);

    const second = serviceProcess(fileDeployRecordStore(projectDeployRecordsPath(root)), clock);
    expect(await second.state(deployId)).toEqual({ kind: "deployed", deployId });
    expect(await second.status()).toMatchObject({
      deploy: { kind: "idle" },
      deploys: [{ deployId, standing: "available", claimUrl: CLAIM }],
    });
    const deleted = parseProjectDeployStatusV1(
      (await second.post({ kind: "delete", deployId })).body,
    );
    expect(deleted.deploys).toEqual([]);
    expect(second.removals).toEqual([
      { accountId: "acc0123", token: TOKEN, workerName: "app-1", databaseIds: ["d1-uuid-1"] },
    ]);
    expect(await listFile(root)).not.toContain(TOKEN);
  });

  it("erases the token and the claim link at expiry, after a restart too; the row and app link stay", async () => {
    const root = await projectRoot();
    const clock = { now: START };
    const first = serviceProcess(fileDeployRecordStore(projectDeployRecordsPath(root)), clock);
    const deployId = await first.deployed();
    clock.now = EXPIRES;
    const second = serviceProcess(fileDeployRecordStore(projectDeployRecordsPath(root)), clock);
    const [row] = (await second.status()).deploys;
    expect(row).toEqual({
      deployId,
      deployedAt: START,
      updatedAt: null,
      acceptedRevisionId: REVISION,
      url: "https://app-1.brisk-otter.workers.dev",
      expiresAt: EXPIRES,
      standing: "expired",
    });
    const text = await listFile(root);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(CLAIM);
    await second.post({ kind: "delete", deployId });
    expect(second.removals).toEqual([]);
  });

  it("erases the token Cloudflare refused, in the file too", async () => {
    const root = await projectRoot();
    const service = serviceProcess(
      fileDeployRecordStore(projectDeployRecordsPath(root)),
      { now: START },
      async () => "token-refused",
    );
    const deployId = await service.deployed();
    await service.post({ kind: "delete", deployId });
    const text = await listFile(root);
    expect(text).toContain(deployId);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(CLAIM);
  });

  it("never evicts a live row: past 20 rows a new deploy evicts the oldest ended one", async () => {
    const root = await projectRoot();
    const path = projectDeployRecordsPath(root);
    const clock = { now: START };
    let service = serviceProcess(fileDeployRecordStore(path), clock);
    const ids: string[] = [];
    for (let deploy = 0; deploy < 21; deploy++) {
      ids.push(await service.deployed());
      clock.now += 1000;
    }
    // 21 live deploys within the hour: all kept, newest first, also after a restart.
    service = serviceProcess(fileDeployRecordStore(path), clock);
    expect((await service.status()).deploys.map((row) => row.deployId)).toEqual([...ids].reverse());
    // Once they have ended, the next deploy evicts the two oldest, down to 20 rows.
    clock.now += 60 * 60_000;
    const newest = await service.deployed();
    const { deploys } = await service.status();
    expect(deploys.map((row) => row.deployId)).toEqual([newest, ...ids.slice(2).reverse()]);
    expect(deploys.slice(1).every((row) => row.standing === "expired")).toBe(true);
    const text = await listFile(root);
    expect(text).not.toContain(ids[0]);
    expect(text).not.toContain(ids[1]);
  });

  it("Remove from list drops an ended row without calling Cloudflare, and refuses a live one", async () => {
    const root = await projectRoot();
    const clock = { now: START };
    const service = serviceProcess(fileDeployRecordStore(projectDeployRecordsPath(root)), clock);
    const forgotten = await service.deployed();
    clock.now += 60 * 60_000;
    const live = await service.deployed();
    const refused = await service.post({ kind: "forget", deployId: live });
    expect(refused.status).toBe(409);
    expect(parseProjectExportRefusalV1(refused.body).diagnostics).toMatchObject([
      {
        code: "KST_HISTORY_REQUEST_INVALID",
        repair: { params: { reason: "unsupported-operation", field: "deployId" } },
      },
    ]);
    const answer = await service.post({ kind: "forget", deployId: forgotten });
    expect(answer.status).toBe(200);
    expect(parseProjectDeployStatusV1(answer.body).deploys.map((row) => row.deployId)).toEqual([
      live,
    ]);
    expect(service.removals).toEqual([]);
    expect(await listFile(root)).not.toContain(forgotten);
  });

  it("loses no row when a deploy adds its row while a Remove from list is being written", async () => {
    const records = memoryStore();
    const clock = { now: START };
    const service = serviceProcess(records, clock);
    const forgotten = await service.deployed();
    clock.now += 60 * 60_000;
    await service.status();
    // The first write after this is held until the deploy below has settled.
    const held = gate<void>();
    const write = records.write;
    let holding = true;
    records.write = async (rows) => {
      if (holding) {
        holding = false;
        await held.run();
      }
      return write(rows);
    };
    const forgetting = service.post({ kind: "forget", deployId: forgotten });
    await held.entered;
    const kept = await service.start();
    await expect
      .poll(() => service.status().then((status) => status.deploys.map((row) => row.deployId)))
      .toEqual([kept]);
    held.release();
    await forgetting;
    await expect
      .poll(() => (JSON.parse(records.text()) as { deployId: string }[]).map((row) => row.deployId))
      .toEqual([kept]);
  });

  it("keeps a deploy whose row could not be saved, reports it, and saves it on a later status read", async () => {
    const records = memoryStore();
    const service = serviceProcess(records, { now: START });
    records.failing = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    const deployId = await service.deployed();
    const unsaved = await service.status();
    expect(unsaved.deploys.map((row) => row.deployId)).toEqual([deployId]);
    expect(unsaved.unsaved).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      message: expect.stringContaining("could not be saved: ENOSPC"),
    });
    expect(records.text()).toBe("[]");
    records.failing = null;
    const saved = await service.status();
    expect(saved.unsaved).toBeUndefined();
    expect(records.text()).toContain(deployId);
  });

  it("reports a list that could not be saved after a Delete, not a failed Delete; a second Delete after a reload removes", async () => {
    const records = memoryStore();
    const clock = { now: START };
    const service = serviceProcess(records, clock);
    const deployId = await service.deployed();
    records.failing = new Error("I/O error");
    const deleted = await service.post({ kind: "delete", deployId });
    expect(deleted.status).toBe(200);
    const answer = parseProjectDeployStatusV1(deleted.body);
    expect(answer).toMatchObject({ deploy: { kind: "deleted", deployId }, deploys: [] });
    expect(answer.unsaved?.message).toContain("could not be saved");
    records.failing = null;
    // A reload before the save: the row comes back, and Delete finds nothing left to remove.
    const reloaded = serviceProcess(records, clock);
    expect((await reloaded.status()).deploys.map((row) => row.deployId)).toEqual([deployId]);
    const again = parseProjectDeployStatusV1(
      (await reloaded.post({ kind: "delete", deployId })).body,
    );
    expect(again).toMatchObject({ deploy: { kind: "deleted" }, deploys: [] });
    expect(again.unsaved).toBeUndefined();
  });

  it("erases a token past its expiry as soon as the list is loaded, whatever the command", async () => {
    const root = await projectRoot();
    const clock = { now: START };
    const path = projectDeployRecordsPath(root);
    await serviceProcess(fileDeployRecordStore(path), clock).deployed();
    clock.now = EXPIRES;
    const next = serviceProcess(fileDeployRecordStore(path), clock);
    // A Remove from list of a deploy the list does not hold changes nothing else.
    await next.post({ kind: "forget", deployId: "0b7f2d1c-0000-4000-8000-000000000000" });
    const text = await listFile(root);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(CLAIM);
  });

  it("refuses status and Deploy when the list cannot be read, with the port's repair and naming none of it", async () => {
    const root = await projectRoot();
    const path = projectDeployRecordsPath(root);
    const service = serviceProcess(fileDeployRecordStore(path), { now: START });
    await service.deployed();
    const text = await listFile(root);
    await writeFile(path, text.replace('"available"', '"claimed"'));
    const broken = serviceProcess(fileDeployRecordStore(path), { now: START });
    for (const command of [{ kind: "status" }, { kind: "deploy", acceptTerms: true }]) {
      const { status, body } = await broken.post(command);
      expect(status).toBe(500);
      const [diagnostic] = parseProjectExportRefusalV1(body).diagnostics;
      expect(diagnostic).toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED" });
      expect(diagnostic!.message).not.toContain("deploy failed");
      expect(diagnostic!.message).toMatch(/deploys\.json is unreadable .*clear it so/u);
      expect(JSON.stringify(diagnostic)).not.toContain(CLAIM);
    }
  });
});

describe("deploy port", () => {
  const SELECTOR = {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
  } as const;
  const revision =
    (
      transactions: readonly { file: string; name: string | null }[] = [],
      servedPublicEnvironment: Readonly<Record<string, string>> | null = { PUBLIC_TITLE: "Notes" },
    ) =>
    async () => ({
      selector: SELECTOR,
      facts: (publicEnvironment: Readonly<Record<string, string>>) => ({
        ...FACTS,
        publicEnvironment,
      }),
      transactions,
      servedPublicEnvironment,
    });
  const exportRoute = (sqlite: { available: true } | { available: false; diagnostic: never }) =>
    ({
      root: "/projects/app",
      name: "app",
      availability: async () => ({ default: "sqlite", modes: { sqlite, postgres: sqlite } }),
      export: async (database, selector) => {
        expect(database).toBe("sqlite");
        expect(selector).toBe(SELECTOR);
        return streamedExportOutcome({
          outcome: "exported",
          acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
          files: [{ path: "package.json", bytes: bytes("{}") }],
        });
      },
    }) satisfies ProjectExportRouteV1;

  it("names Reset as an unreadable list's repair in the browser runtime, and its file natively", () => {
    const repair = (browserRuntime: boolean) =>
      projectDeployPort({
        browserRuntime,
        exportRoute: exportRoute({ available: true }),
        nodeEgress: true,
        fetch: () => Promise.reject(new Error("unused")),
        revision: revision(),
        build: () => Promise.reject(new Error("unused")),
      }).listRepair;
    expect(repair(true)).toMatch(/^Reset clears it/u);
    expect(repair(false)).toContain(projectDeployRecordsPath("/projects/app"));
    expect(repair(false)).not.toContain("Reset");
  });

  it("is unavailable without a relay, and with the SQLite export's refusal", async () => {
    const fetch = () => Promise.reject(new Error("unused"));
    const noRelay = projectDeployPort({
      browserRuntime: true,
      exportRoute: exportRoute({ available: true }),
      nodeEgress: false,
      fetch,
      revision: revision(),
      build: () => Promise.reject(new Error("unused")),
    });
    expect(await noRelay.availability()).toMatchObject({
      available: false,
      diagnostic: { code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE" },
    });
    const diagnostic = { code: "KST_INSTALLED_PACKAGE_MISSING", message: "no release" } as never;
    const refused = projectDeployPort({
      browserRuntime: true,
      exportRoute: exportRoute({ available: false, diagnostic }),
      nodeEgress: true,
      fetch,
      revision: revision(),
      build: () => Promise.reject(new Error("unused")),
    });
    expect(await refused.availability()).toEqual({ available: false, diagnostic });
    // A "use transaction" function of the accepted revision refuses before any export or build.
    const transaction = projectDeployPort({
      browserRuntime: true,
      exportRoute: exportRoute({ available: true }),
      nodeEgress: true,
      fetch,
      revision: revision([{ file: "src/notes.ts", name: "save" }]),
      build: () => Promise.reject(new Error("unused")),
    });
    expect(await transaction.availability()).toMatchObject({
      available: false,
      diagnostic: {
        code: "KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE",
        message: expect.stringContaining("save in src/notes.ts"),
      },
    });
    // The preview serves no release of the accepted revision: no public values to build with.
    const exported: unknown[] = [];
    const unserved = projectDeployPort({
      browserRuntime: true,
      exportRoute: {
        ...exportRoute({ available: true }),
        export: async (database) => {
          exported.push(database);
          throw new Error("unused");
        },
      },
      nodeEgress: true,
      fetch,
      revision: revision([], null),
      build: () => Promise.reject(new Error("unused")),
    });
    expect(await unserved.availability()).toMatchObject({
      available: false,
      diagnostic: { code: "KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED" },
    });
    expect(await unserved.export()).toMatchObject({
      refused: [{ code: "KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED" }],
    });
    expect(exported).toEqual([]);
  });

  it("exports the accepted revision it reads the facts from, and builds the tree with them", async () => {
    const built: ProjectDeployExportV1[] = [];
    const port = projectDeployPort({
      browserRuntime: true,
      exportRoute: exportRoute({ available: true }),
      nodeEgress: true,
      fetch: () => Promise.reject(new Error("unused")),
      revision: revision(),
      build: (exported) => {
        built.push(exported);
        return Promise.reject(
          new CloudflareDeployError("KST_CLOUDFLARE_BUILD_UNSUPPORTED", "user", "unsupported", {
            id: "rewrite-for-cloudflare-build",
            params: { form: "import x", file: "src/a.ts" },
          }),
        );
      },
    });
    const exported = (await port.export()) as ProjectDeployExportV1;
    expect(exported.tree).toBeInstanceOf(Map);
    expect(exported.facts).toEqual({ ...FACTS, publicEnvironment: { PUBLIC_TITLE: "Notes" } });
    expect(exported.acceptedRevisionId).toBe(SELECTOR.acceptedRevisionId);
    await expect(port.build(exported)).rejects.toMatchObject({
      code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
    });
    expect(built).toEqual([exported]);
  });
});

describe("Deploy's accepted revision", () => {
  const selector = {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
  } as const;
  // A revision without modules or assets: its facts are empty.
  const loaded = {
    accepted: { admissionConfiguration: { ssr: false } },
    material: { normalized: { material: [], nodes: [] }, assets: { assets: [] } },
  };
  const reader = (current: typeof selector | null) => ({
    currentSelector: () => current as never,
    loadAcceptedRevisionMaterial: async (asked: unknown) => {
      expect(asked).toEqual(selector);
      return loaded as never;
    },
  });
  const served = (
    revision: typeof selector,
    publicEnvironment?: Readonly<Record<string, string>>,
  ) => ({ ...revision, ...(publicEnvironment === undefined ? {} : { publicEnvironment }) });

  it("takes the served release's public values only when it is the accepted revision's and knows them", async () => {
    const env = { PUBLIC_TITLE: "Notes" };
    const at = (record: Parameters<typeof deployRevisionV1>[2]) =>
      deployRevisionV1("/projects/app", reader(selector), record);
    const own = await at(served(selector, env));
    expect(own.selector).toEqual(selector);
    expect(own.servedPublicEnvironment).toEqual(env);
    expect(own.transactions).toEqual([]);
    expect(own.facts(env)).toMatchObject({ ssr: false, publicEnvironment: env });
    expect((await at(served(selector, {}))).servedPublicEnvironment).toEqual({});
    // Another revision's release, a release whose values are unknown, and none: no values.
    const other = { ...selector, acceptedRecordId: `aprr3_b3:${"3".repeat(32)}` } as const;
    expect((await at(served(other, env))).servedPublicEnvironment).toBeNull();
    expect((await at(served(selector))).servedPublicEnvironment).toBeNull();
    expect((await at(null)).servedPublicEnvironment).toBeNull();
  });

  it("refuses without an accepted revision", async () => {
    await expect(
      deployRevisionV1("/projects/app", reader(null), served(selector, {})),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: { params: { reason: "session-state-failed" } },
    });
  });
});

describe("deploy path on the gateway", () => {
  const origin = "http://127.0.0.1:3000";
  const clientId = `pbc1_${"a".repeat(32)}` as const;
  const shell = new ProjectShellAssets({
    javascript: bytes("shell js"),
    stylesheet: bytes("shell css"),
    uiStylesheet: bytes("panel css"),
    graphJavascript: bytes("export class Graph {}"),
    highlighterJavascript: bytes("highlight js"),
    sansFontLatin: new Uint8Array([1]),
    sansFontLatinExt: new Uint8Array([2]),
    programRuntimeJavascript: bytes("program runtime js"),
  });
  const send = async (deploy: boolean, from: string) => {
    const gateway = createAuthoringGateway({
      events: createAuthoringEvents(() => undefined),
      browserOrigin: `${origin}/`,
      shell,
      mintClientId: () => clientId,
      ...(deploy ? { projectDeploy: fixture().route } : {}),
    });
    await gateway.handle(
      new Request(`${origin}/`, {
        headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
      }),
    );
    return gateway.handle(
      new Request(`${origin}/__karst/project/deploy`, {
        method: "POST",
        body: JSON.stringify({ kind: "status" }),
        headers: {
          host: "127.0.0.1:3000",
          origin: from,
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
        },
      }),
    );
  };

  it("serves the route to the project's origin, refuses another, and is 404 without Deploy", async () => {
    const served = await send(true, origin);
    expect(served.status).toBe(200);
    expect(parseProjectDeployStatusV1(await served.json()).deploy).toEqual({ kind: "idle" });
    expect((await send(true, "http://evil.example")).status).toBe(403);
    expect((await send(false, origin)).status).toBe(404);
  });
});
