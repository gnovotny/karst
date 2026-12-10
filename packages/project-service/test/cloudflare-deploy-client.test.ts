// The deploy client against a fake Cloudflare API built from the temporary-deploy receipt's
// answers: the call order, the Worker metadata per binding, each coded failure, Delete, and the
// account's token in no output.
import { describe, expect, it } from "vitest";

import { CloudflareDeployError } from "../src/cloudflare/deploy-error.js";
import {
  CLOUDFLARE_API,
  deployToTemporaryAccount,
  removeDeployment,
  type CloudflareDeployFetch,
  type CloudflareDeployOptions,
  type CloudflareDeployStage,
} from "../src/cloudflare/deploy.js";
import type { PowChallenge } from "../src/cloudflare/pow.js";
import type { CloudflareWorkerBuildV1 } from "../src/cloudflare/worker-build.js";

const TOKEN = "cf-temporary-token-0123456789abcdef";
const ASSETS_JWT = "assets-session-jwt";
const COMPLETION_JWT = "assets-completion-jwt";
const ACCOUNT = "acc0123";
const DB_UUID = "d1-uuid-1";
const SEED = Buffer.alloc(32, 3).toString("base64url");
const bytes = (value: string) => new TextEncoder().encode(value);

const BUILD: CloudflareWorkerBuildV1 = {
  worker: {
    name: "my-app",
    compatibilityDate: "2026-11-01",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: [{ binding: "DB", databaseName: "my-app" }],
    durableObjects: [{ name: "DATA", className: "KarstData" }],
    migrations: [{ tag: "v1", newSqliteClasses: ["KarstData"] }],
  },
  main: "server.js",
  modules: [{ path: "server.js", bytes: bytes("export default { fetch() {} };") }],
  assets: [
    { path: "assets/app.js", bytes: bytes("console.log(1)") },
    { path: "assets/app.css", bytes: bytes("body{}") },
  ],
};

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

/** One call's answer; a promise that never settles is a call nobody answers. */
type Answer = Response | Error | Promise<Response>;

const ok = (result: unknown): Response =>
  Response.json({ success: true, errors: [], messages: [], result });
const refused = (status: number, code: number, message: string): Response =>
  Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  );

/**
 * The receipt's answers by call. `override` replaces one call's answer (by `METHOD path`); a list
 * answers the call's attempts in order, its last answer repeating. The uploads session asks for
 * both assets in one bucket.
 */
function fakeApi(override: Readonly<Record<string, Answer | readonly Answer[]>> = {}) {
  const calls: Recorded[] = [];
  const attempts = new Map<string, number>();
  const answers = (key: string, init: RequestInit): Answer => {
    if (key in override) {
      const given = override[key]!;
      const list: readonly Answer[] = Array.isArray(given) ? given : [given as Answer];
      const attempt = attempts.get(key) ?? 0;
      attempts.set(key, attempt + 1);
      const answer = list[Math.min(attempt, list.length - 1)]!;
      return answer instanceof Response ? answer.clone() : answer;
    }
    switch (key) {
      case "POST /provisioning/previews/challenge":
        return ok({ challengeToken: "challenge-1", seed: SEED, k: 2, g: 3 });
      case "POST /provisioning/previews":
        return ok({
          account: {
            id: ACCOUNT,
            name: "Temporary account",
            apiToken: TOKEN,
            expiresAt: "2026-11-23T15:42:00.000Z",
          },
          claim: {
            url: "https://dash.cloudflare.com/claim/abc",
            expiresAt: "2026-11-23T15:42:00.000Z",
          },
        });
      case `POST /accounts/${ACCOUNT}/d1/database`:
        return ok({ uuid: DB_UUID, name: "my-app" });
      case `POST /accounts/${ACCOUNT}/workers/scripts/my-app/assets-upload-session`: {
        const manifest = (
          JSON.parse(init.body as string) as {
            manifest: Record<string, { hash: string }>;
          }
        ).manifest;
        return ok({ jwt: ASSETS_JWT, buckets: [Object.values(manifest).map((row) => row.hash)] });
      }
      case `POST /accounts/${ACCOUNT}/workers/assets/upload?base64=true`:
        return ok({ jwt: COMPLETION_JWT });
      case `PUT /accounts/${ACCOUNT}/workers/scripts/my-app`:
        return ok({ id: "my-app" });
      case `POST /accounts/${ACCOUNT}/workers/scripts/my-app/subdomain`:
        return ok({ enabled: true });
      case `GET /accounts/${ACCOUNT}/workers/subdomain`:
        return ok({ subdomain: "brisk-otter" });
      case `DELETE /accounts/${ACCOUNT}/workers/scripts/my-app?force=true`:
      case `DELETE /accounts/${ACCOUNT}/d1/database/${DB_UUID}`:
        return ok(null);
      default:
        return refused(404, 7003, `no route for ${key}`);
    }
  };
  const fetch: CloudflareDeployFetch = async (url, init) => {
    expect(url.startsWith(CLOUDFLARE_API)).toBe(true);
    const path = url.slice(CLOUDFLARE_API.length);
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    let body: unknown = init.body;
    if (init.body instanceof FormData) {
      const parts: Record<string, unknown> = {};
      for (const [name, value] of init.body.entries())
        parts[name] =
          typeof value === "string"
            ? value
            : { name: value.name, type: value.type, text: await value.text() };
      body = parts;
    } else if (typeof init.body === "string") body = JSON.parse(init.body);
    calls.push({ method, path, authorization: headers.get("authorization"), body });
    const answer = answers(`${method} ${path}`, init);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { fetch, calls };
}

const solve = async (challenge: PowChallenge) => ({
  challengeToken: challenge.challengeToken,
  solution: { checkpoints: "c29sdmVk" },
});

/** The client's options; its waits are recorded, not slept. */
function options(
  fetch: CloudflareDeployFetch,
  stages: CloudflareDeployStage[] = [],
  waits: number[] = [],
) {
  return {
    fetch,
    relayed: true,
    solve,
    onStage: (stage) => stages.push(stage),
    sleep: async (ms) => {
      waits.push(ms);
    },
  } satisfies CloudflareDeployOptions;
}

const D1 = `POST /accounts/${ACCOUNT}/d1/database`;
const UPLOAD = `POST /accounts/${ACCOUNT}/workers/assets/upload?base64=true`;
const PUT = `PUT /accounts/${ACCOUNT}/workers/scripts/my-app`;
const ROUTE = `POST /accounts/${ACCOUNT}/workers/scripts/my-app/subdomain`;
const DELETE_SCRIPT = `DELETE /accounts/${ACCOUNT}/workers/scripts/my-app?force=true`;
const DELETE_D1 = `DELETE /accounts/${ACCOUNT}/d1/database/${DB_UUID}`;
const keys = (calls: readonly Recorded[]) => calls.map((call) => `${call.method} ${call.path}`);
const dropped = () => new TypeError("fetch failed", { cause: new Error("socket hang up") });

/** Every output of a run (result, error, its repair) must not carry the token. */
function expectNoToken(...outputs: unknown[]): void {
  for (const output of outputs) {
    const text =
      output instanceof Error
        ? `${output.message} ${JSON.stringify(output)} ${String(output.stack)}`
        : JSON.stringify(output);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(ASSETS_JWT);
  }
}

async function failure(run: Promise<unknown>): Promise<CloudflareDeployError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CloudflareDeployError);
  return error as CloudflareDeployError;
}

describe("deploy client", () => {
  it("creates the account, then provisions, uploads and routes the Worker, one call at a time", async () => {
    const api = fakeApi();
    const stages: CloudflareDeployStage[] = [];
    const deployment = await deployToTemporaryAccount(BUILD, options(api.fetch, stages));
    expect(stages).toEqual(["creating-account", "uploading"]);
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /provisioning/previews/challenge",
      "POST /provisioning/previews",
      `POST /accounts/${ACCOUNT}/d1/database`,
      `POST /accounts/${ACCOUNT}/workers/scripts/my-app/assets-upload-session`,
      `POST /accounts/${ACCOUNT}/workers/assets/upload?base64=true`,
      `PUT /accounts/${ACCOUNT}/workers/scripts/my-app`,
      `POST /accounts/${ACCOUNT}/workers/scripts/my-app/subdomain`,
      `GET /accounts/${ACCOUNT}/workers/subdomain`,
    ]);
    // The account calls carry no token; the account's calls carry it, and uploads the session JWT.
    expect(api.calls.slice(0, 2).map((call) => call.authorization)).toEqual([null, null]);
    expect(api.calls[1]!.body).toEqual({
      termsOfService: "https://www.cloudflare.com/terms/",
      privacyPolicy: "https://www.cloudflare.com/privacypolicy/",
      acceptTermsOfService: "yes",
      challengeToken: "challenge-1",
      solution: { checkpoints: "c29sdmVk" },
    });
    expect(api.calls[2]!.authorization).toBe(`Bearer ${TOKEN}`);
    expect(api.calls[4]!.authorization).toBe(`Bearer ${ASSETS_JWT}`);
    expect(deployment).toEqual({
      url: "https://my-app.brisk-otter.workers.dev",
      claimUrl: "https://dash.cloudflare.com/claim/abc",
      expiresAt: Date.parse("2026-11-23T15:42:00.000Z"),
      // Delete's inputs: the only place the token leaves the client.
      removal: { accountId: ACCOUNT, token: TOKEN, workerName: "my-app", databaseIds: [DB_UUID] },
    });
    expectNoToken({ ...deployment, removal: null }, stages);
  });

  it("lists each asset by hash and size, and uploads each bucket's files base64 with their type", async () => {
    const api = fakeApi();
    await deployToTemporaryAccount(BUILD, options(api.fetch));
    const manifest = (
      api.calls[3]!.body as { manifest: Record<string, { hash: string; size: number }> }
    ).manifest;
    expect(Object.keys(manifest)).toEqual(["/assets/app.js", "/assets/app.css"]);
    expect(manifest["/assets/app.js"]).toEqual({
      hash: expect.stringMatching(/^[0-9a-f]{32}$/u),
      size: 14,
    });
    const upload = api.calls[4]!.body as Record<string, { type: string; text: string }>;
    expect(upload[manifest["/assets/app.js"]!.hash]).toMatchObject({
      type: "application/javascript",
      text: Buffer.from("console.log(1)").toString("base64"),
    });
    expect(upload[manifest["/assets/app.css"]!.hash]!.type).toBe("text/css");
  });

  it("sends a D1 build's metadata with the created database, the object, its migrations and the assets", async () => {
    const api = fakeApi();
    await deployToTemporaryAccount(BUILD, options(api.fetch));
    const put = api.calls[5]!.body as Record<string, { type: string; text: string } | string>;
    const metadata = put.metadata as { type: string; text: string };
    expect(JSON.parse(metadata.text)).toEqual({
      main_module: "server.js",
      bindings: [
        { name: "DB", type: "d1", id: DB_UUID },
        { name: "DATA", type: "durable_object_namespace", class_name: "KarstData" },
      ],
      compatibility_date: "2026-11-01",
      compatibility_flags: ["nodejs_compat"],
      migrations: { new_tag: "v1", steps: [{ new_sqlite_classes: ["KarstData"] }] },
      assets: { jwt: COMPLETION_JWT, config: {} },
    });
    expect(put["server.js"]).toMatchObject({
      type: "application/javascript+module",
      text: "export default { fetch() {} };",
    });
  });

  it("sends a Durable Object build's metadata without a database, and skips assets it has none of", async () => {
    const api = fakeApi();
    await deployToTemporaryAccount(
      { ...BUILD, worker: { ...BUILD.worker, d1Databases: [] }, assets: [] },
      options(api.fetch),
    );
    expect(api.calls.map((call) => call.path)).not.toContain(`/accounts/${ACCOUNT}/d1/database`);
    expect(api.calls.some((call) => call.path.includes("assets"))).toBe(false);
    const put = api.calls.find((call) => call.method === "PUT")!.body as Record<
      string,
      { text: string }
    >;
    const metadata = JSON.parse(put.metadata!.text) as Record<string, unknown>;
    expect(metadata.bindings).toEqual([
      { name: "DATA", type: "durable_object_namespace", class_name: "KarstData" },
    ]);
    expect(metadata).not.toHaveProperty("assets");
  });

  it("stops at a refused call with Cloudflare's codes, and never calls past it", async () => {
    const api = fakeApi({
      [`POST /accounts/${ACCOUNT}/d1/database`]: refused(
        400,
        7406,
        "System limit reached: databases per account (1)",
      ),
    });
    const error = await failure(deployToTemporaryAccount(BUILD, options(api.fetch)));
    expect(error).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          reason: "refused",
          call: "POST /d1/database",
          status: 400,
          errors: [{ code: 7406, message: "System limit reached: databases per account (1)" }],
        },
      },
    });
    expect(error.message).toContain("7406");
    expect(api.calls).toHaveLength(3);
    expectNoToken(error);
  });

  it("refuses a challenge outside the solver's bound and an account missing its token", async () => {
    const tooHard = fakeApi({
      "POST /provisioning/previews/challenge": ok({
        challengeToken: "c",
        seed: SEED,
        k: 64_000,
        g: 2000,
      }),
    });
    expect(await failure(deployToTemporaryAccount(BUILD, options(tooHard.fetch)))).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      repair: { params: { reason: "unsupported-challenge" } },
    });
    const noToken = fakeApi({
      "POST /provisioning/previews": ok({
        account: { id: ACCOUNT, expiresAt: "2026-11-23T15:42:00.000Z" },
        claim: { url: "https://dash.cloudflare.com/claim/abc" },
      }),
    });
    expect(await failure(deployToTemporaryAccount(BUILD, options(noToken.fetch)))).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      repair: { params: { reason: "malformed-response", call: "POST /provisioning/previews" } },
    });
  });

  it("natively names no relay for an unreachable network, and retries an upload it dropped", async () => {
    const down = new TypeError("fetch failed", {
      cause: Object.assign(new AggregateError([]), { code: "ENETUNREACH" }),
    });
    const native = (api: ReturnType<typeof fakeApi>) => ({ ...options(api.fetch), relayed: false });
    const unreachable = fakeApi({ "POST /provisioning/previews/challenge": down });
    const failed = await failure(deployToTemporaryAccount(BUILD, native(unreachable)));
    expect(failed).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      repair: { params: { reason: "no-answer" } },
    });
    expect(failed.message).toMatch(/: ENETUNREACH$/u);
    // The challenge is sent once; an upload is sent again.
    expect(unreachable.calls).toHaveLength(1);
    const once = fakeApi({ [UPLOAD]: [down, ok({ jwt: COMPLETION_JWT })] });
    await deployToTemporaryAccount(BUILD, native(once));
    expect(keys(once.calls).filter((key) => key === UPLOAD)).toHaveLength(2);
  });

  it("names a page without a relay, and a relay that is rate limited", async () => {
    const noRelay = Object.assign(new Error("connect ENETUNREACH api.cloudflare.com"), {
      code: "ENETUNREACH",
    });
    const unreachable = fakeApi({
      "POST /provisioning/previews/challenge": new TypeError("fetch failed", { cause: noRelay }),
    });
    expect(
      await failure(deployToTemporaryAccount(BUILD, options(unreachable.fetch))),
    ).toMatchObject({
      code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE",
      repair: {
        id: "open-with-network-relay",
        params: { call: "POST /provisioning/previews/challenge" },
      },
    });
    const limited = fakeApi({
      [`POST /accounts/${ACCOUNT}/workers/scripts/my-app/assets-upload-session`]: new TypeError(
        "fetch failed",
        { cause: Object.assign(new Error("refused"), { code: "relay-rate-limited" }) },
      ),
    });
    const error = await failure(deployToTemporaryAccount(BUILD, options(limited.fetch)));
    expect(error).toMatchObject({ code: "KST_CLOUDFLARE_RELAY_LIMITED", fault: "system" });
    expectNoToken(error);
  });

  // Live on karstbox 2026-11-23: through a Cloudflare Worker relay the challenge answers, but the
  // account creation answers 403 with Cloudflare's 1017 before checking the proof of work.
  it("names a relay inside Cloudflare, which may not create temporary accounts", async () => {
    const api = fakeApi({
      "POST /provisioning/previews": refused(403, 1017, "worker_subrequest_blocked"),
    });
    expect(await failure(deployToTemporaryAccount(BUILD, options(api.fetch)))).toMatchObject({
      code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE",
      repair: {
        id: "open-with-network-relay",
        params: { call: "POST /provisioning/previews", reason: "worker-relay" },
      },
    });
  });

  it("fails an upload the network keeps dropping after wrangler's three attempts, and removes what it made", async () => {
    const api = fakeApi({ [PUT]: dropped() });
    const waits: number[] = [];
    const error = await failure(deployToTemporaryAccount(BUILD, options(api.fetch, [], waits)));
    expect(error).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      repair: { params: { reason: "no-answer", call: "PUT /workers/scripts/:script" } },
    });
    expect(keys(api.calls).filter((key) => key === PUT)).toHaveLength(3);
    expect(waits).toEqual([0, 1000]);
    expect(keys(api.calls).slice(-2)).toEqual([DELETE_SCRIPT, DELETE_D1]);
    expect(api.calls.at(-1)!.authorization).toBe(`Bearer ${TOKEN}`);
    expectNoToken(error);
  });

  it("retries the Worker upload and its route after a dropped or 5xx answer, as wrangler does", async () => {
    const api = fakeApi({
      [PUT]: [dropped(), refused(502, 0, "Bad gateway"), ok({ id: "my-app" })],
      [ROUTE]: [refused(503, 0, "Unavailable"), ok({ enabled: true })],
    });
    const waits: number[] = [];
    const deployment = await deployToTemporaryAccount(BUILD, options(api.fetch, [], waits));
    expect(deployment.url).toBe("https://my-app.brisk-otter.workers.dev");
    expect(keys(api.calls).filter((key) => key === PUT)).toHaveLength(3);
    expect(keys(api.calls).filter((key) => key === ROUTE)).toHaveLength(2);
    expect(waits).toEqual([0, 1000, 0]);
  });

  it("retries an asset bucket up to five attempts with wrangler's backoff, and no more", async () => {
    const flaky = fakeApi({ [UPLOAD]: [dropped(), dropped(), ok({ jwt: COMPLETION_JWT })] });
    const waits: number[] = [];
    await deployToTemporaryAccount(BUILD, options(flaky.fetch, [], waits));
    expect(keys(flaky.calls).filter((key) => key === UPLOAD)).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);

    const down = fakeApi({ [UPLOAD]: refused(500, 0, "Internal error") });
    const downWaits: number[] = [];
    const error = await failure(
      deployToTemporaryAccount(BUILD, options(down.fetch, [], downWaits)),
    );
    expect(error.repair.params).toMatchObject({ call: "POST /workers/assets/upload", status: 500 });
    expect(keys(down.calls).filter((key) => key === UPLOAD)).toHaveLength(5);
    expect(downWaits).toEqual([1000, 2000, 4000, 8000]);
    // Nothing was routed: the Worker was never sent, so only the database is removed.
    expect(keys(down.calls).at(-1)).toBe(DELETE_D1);
    expect(keys(down.calls)).not.toContain(DELETE_SCRIPT);
  });

  it("waits out a fresh account's token refused at D1 (10000), up to about 90 s", async () => {
    const notReady = refused(403, 10000, "Authentication error");
    const ready = fakeApi({ [D1]: [notReady, notReady, ok({ uuid: DB_UUID, name: "my-app" })] });
    const waits: number[] = [];
    await deployToTemporaryAccount(BUILD, options(ready.fetch, [], waits));
    expect(keys(ready.calls).filter((key) => key === D1)).toHaveLength(3);
    expect(waits).toEqual([2000, 4000]);

    const never = fakeApi({ [D1]: notReady });
    const neverWaits: number[] = [];
    const error = await failure(
      deployToTemporaryAccount(BUILD, options(never.fetch, [], neverWaits)),
    );
    expect(error.repair.params).toMatchObject({
      call: "POST /d1/database",
      errors: [{ code: 10000, message: "Authentication error" }],
    });
    const waited = neverWaits.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(80_000);
    expect(waited).toBeLessThanOrEqual(100_000);
    expectNoToken(error);
  });

  it("gives up on a call nobody answers, as no answer", async () => {
    const api = fakeApi({
      "POST /provisioning/previews/challenge": new Promise<Response>(() => {}),
    });
    const error = await failure(
      deployToTemporaryAccount(BUILD, { ...options(api.fetch), timeoutMs: 20 }),
    );
    expect(error).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      repair: { params: { reason: "no-answer", call: "POST /provisioning/previews/challenge" } },
    });
  });

  it("removes the Worker it sent when routing it fails, so no live Worker is left without Delete", async () => {
    const api = fakeApi({ [ROUTE]: refused(400, 10021, "Bad route") });
    const error = await failure(deployToTemporaryAccount(BUILD, options(api.fetch)));
    expect(error.repair.params).toMatchObject({ call: "POST /workers/scripts/:script/subdomain" });
    expect(keys(api.calls).slice(-2)).toEqual([DELETE_SCRIPT, DELETE_D1]);
    expectNoToken(error);
  });

  it("Delete removes the Worker and its database; a gone one is removed already", async () => {
    const api = fakeApi({
      [`DELETE /accounts/${ACCOUNT}/workers/scripts/my-app?force=true`]: refused(
        404,
        10007,
        "This Worker does not exist on your account.",
      ),
    });
    const deployment = await deployToTemporaryAccount(BUILD, options(api.fetch));
    await expect(removeDeployment(deployment.removal, options(api.fetch))).resolves.toBe("removed");
    const deletes = api.calls.filter((call) => call.method === "DELETE");
    expect(deletes.map((call) => call.path)).toEqual([
      `/accounts/${ACCOUNT}/workers/scripts/my-app?force=true`,
      `/accounts/${ACCOUNT}/d1/database/${DB_UUID}`,
    ]);
    expect(deletes.every((call) => call.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("Delete reports a refused token (a claimed or expired account), and throws any other refusal", async () => {
    const claimed = fakeApi({
      [`DELETE /accounts/${ACCOUNT}/workers/scripts/my-app?force=true`]: refused(
        403,
        10000,
        "Authentication error",
      ),
    });
    const deployment = await deployToTemporaryAccount(BUILD, options(claimed.fetch));
    await expect(removeDeployment(deployment.removal, options(claimed.fetch))).resolves.toBe(
      "token-refused",
    );
    const failing = fakeApi({
      [`DELETE /accounts/${ACCOUNT}/d1/database/${DB_UUID}`]: refused(500, 7500, "Internal error"),
    });
    const second = await deployToTemporaryAccount(BUILD, options(failing.fetch));
    const error = await failure(removeDeployment(second.removal, options(failing.fetch)));
    expect(error).toMatchObject({
      code: "KST_CLOUDFLARE_API_REFUSED",
      repair: { params: { status: 500 } },
    });
    expectNoToken(error);
  });
});
