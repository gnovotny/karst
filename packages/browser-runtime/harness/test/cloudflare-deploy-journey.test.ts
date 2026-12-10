// Helm's Deploy in the browser runtime (`docs/specs/browser-runtime.md#deploy`, plan
// `cloudflare-deploy-from-helm` C7): the karstbox page with the HTTP relay on its own origin, as
// local dogfood's `--http-relay` serves it, opens T5's Cloudflare proof app (`cloudflare-proof-app.ts`)
// as its starter. Helm's Deploy runs the export, the tab build and the proof-of-work solver in the
// guest, and the deploy client's calls cross the real relay handler to a fake `api.cloudflare.com`
// that answers as the temporary-deploy and live-deploy receipts record. The journey checks the
// progress, the listed deploy's links and claim time, the list and its token surviving a reload
// (the storage-backed Secrets folder), Delete after it, and that the account's token reaches no
// Helm request or reply, URL, diagnostic, page log or service process output, and the claim URL
// only Helm's status replies and its claim link: both cross the page and the relay only inside
// the relay envelope.
//
// With KARST_CLOUDFLARE_LIVE_DEPLOY=1 the relay reaches the real `api.cloudflare.com` instead: one
// live deploy onto a temporary account, T5's requests against `workers.dev`, the claim page loaded
// (not claimed), Helm's Delete, and the Worker answering 404 after it. It prints the receipt's
// measures and never prints the token or the claim URL. Each live run needs HUMAN approval (plan
// D5); run it with an empty XDG_CONFIG_HOME, CI=1 and no CLOUDFLARE_* variables.
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { afterAll, expect, it } from "vitest";
import { chromium, type Frame, type Page } from "playwright";

import {
  cloudflareRequests,
  cloudflareSources,
  PUBLIC_FILE,
} from "../../../cli/test/helpers/cloudflare-proof-app.js";
import { ensureImage } from "../../src/image.js";
import { CHECKOUT_STARTERS, ensureStarterBundle } from "../../src/starter-bundles.js";
import { HARNESS_STARTER, openHarness, type Harness, type RouteHandler } from "../src/harness.js";
import { HTTP_RELAY_PATH, httpRelayRoute } from "../src/http-relay.js";
import { expected113 } from "./expected-headers.js";

const LIVE = process.env.KARST_CLOUDFLARE_LIVE_DEPLOY === "1";
const BOOT_MS = 300_000;
const DEPLOY_PATH = "/__karst/project/deploy";

/** The stages Helm's channel reports, in order (`PROJECT_DEPLOY_STAGES`). */
const STAGES = ["exporting", "building", "creating-account", "uploading"] as const;

/**
 * T5's app as the harness's starter: the empty starter with T5's sources over it. A starter holds
 * only source files under `src/`, and a stylesheet's local image must be a project file beside it
 * (a root path and a `data:` URL refuse), so the docs stylesheet names no image; T5's `public/`
 * file is a starter asset. The harness serves a copy: a bundle build removes the image's other
 * bundles of its starter name, so another file's harness rebuilding the checkout's `empty` would
 * delete this one while the page still starts from it (its reload below).
 */
const bundleCopies: string[] = [];
afterAll(async () => {
  for (const dir of bundleCopies.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function t5StarterBundle(image: Awaited<ReturnType<typeof ensureImage>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-cloudflare-starter-"));
  try {
    const dir = join(root, HARNESS_STARTER);
    await cp(join(CHECKOUT_STARTERS, HARNESS_STARTER), dir, { recursive: true });
    const sources = { ...cloudflareSources("src/routes") };
    sources["src/docs.css"] = sources["src/docs.css"]!.replace(
      '  background-image: url("./mark.png");\n',
      "",
    );
    for (const [path, text] of Object.entries(sources)) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    await mkdir(join(dir, "public"), { recursive: true });
    await writeFile(join(dir, PUBLIC_FILE.path), PUBLIC_FILE.text);
    const built = (await ensureStarterBundle(image, HARNESS_STARTER, root)).dir;
    const copy = await mkdtemp(join(tmpdir(), "karst-cloudflare-bundle-"));
    bundleCopies.push(copy);
    await cp(built, copy, { recursive: true });
    return copy;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** One upstream call the relay made, by `METHOD path`, at ms since the deploy was confirmed. */
interface UpstreamCall {
  readonly key: string;
  readonly authorization: string | null;
  readonly body: unknown;
  readonly status: number;
  readonly startMs: number;
  readonly endMs: number;
}

/** What the deploy's account answered, read at the relay: the secrets the scan looks for. */
interface Secrets {
  token?: string;
  claimUrl?: string;
}

const now = (() => {
  let origin = performance.now();
  return Object.assign(() => performance.now() - origin, {
    reset: () => {
      origin = performance.now();
    },
  });
})();

/** A request's body as the upstream sees it: JSON, a multipart form's parts, or nothing. */
async function bodyOf(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (request.method === "GET" || request.method === "DELETE") return null;
  if (type.startsWith("multipart/form-data")) {
    const parts: Record<string, { name: string; type: string; bytes: Uint8Array } | string> = {};
    for (const [name, value] of (await request.formData()).entries())
      parts[name] =
        typeof value === "string"
          ? value
          : {
              name: value.name,
              type: value.type,
              bytes: new Uint8Array(await value.arrayBuffer()),
            };
    return parts;
  }
  const text = await request.text();
  return text === "" ? null : (JSON.parse(text) as unknown);
}

/**
 * Wraps `upstream` (the fake API, or Node's `fetch` for a live run): each call is recorded with
 * its timing and body, and the account's answer gives the secrets.
 */
function recording(upstream: (request: Request) => Promise<Response>) {
  const calls: UpstreamCall[] = [];
  const secrets: Secrets = {};
  const fetchUpstream = async (request: Request): Promise<Response> => {
    const startMs = now();
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname.replace(/^\/client\/v4/u, "")}${url.search}`;
    const body = await bodyOf(request.clone());
    const answer = await upstream(request);
    const text = await answer.clone().text();
    if (key === "POST /provisioning/previews" && answer.ok) {
      const result = (JSON.parse(text) as { result?: Record<string, any> }).result;
      secrets.token = result?.account?.apiToken;
      secrets.claimUrl = result?.claim?.url;
    }
    calls.push({
      key,
      authorization: request.headers.get("authorization"),
      body,
      status: answer.status,
      startMs,
      endMs: now(),
    });
    return answer;
  };
  return { calls, secrets, fetchUpstream };
}

const ok = (result: unknown): Response =>
  Response.json({ success: true, errors: [], messages: [], result });

/** The fake's fixed answers. The token and claim URL are distinctive so a scan finds any copy. */
const FAKE = {
  account: "f00dfeed0123456789abcdef01234567",
  token: "fake-temporary-token-7f3c9a1e5b2d4c68",
  claimUrl: "https://dash.cloudflare.com/claim-preview?claimToken=fake-claim-token-91c2d7e04a",
  claimToken: "fake-claim-token-91c2d7e04a",
  challengeToken: "fake-challenge-token-3b8e",
  database: "0d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6",
  sessionJwt: "fake-assets-session-jwt-5e1a",
  completionJwt: "fake-assets-completion-jwt-c47d",
  subdomain: "brisk-otter",
  /** Cloudflare's live difficulty: one chain of 2,000,000 hashes. */
  k: 1000,
  g: 2000,
} as const;
const SEED = createHash("sha256").update("karst-c7-seed").digest().toString("base64url");

/** wrangler's checkpoints on `node:crypto`: the answer the fake accepts. */
function expectedCheckpoints(): string {
  const checkpoints: Buffer[] = [];
  let h = createHash("sha256").update(Buffer.from(SEED, "base64url")).digest();
  checkpoints.push(h);
  for (let j = 0; j < FAKE.k; j++) {
    for (let i = 0; i < FAKE.g; i++) h = createHash("sha256").update(h).digest();
    checkpoints.push(h);
  }
  return Buffer.concat(checkpoints).toString("base64");
}

/**
 * `api.cloudflare.com` as the temporary-deploy receipt records its answers: the challenge, the
 * account (refused unless the terms are accepted and the solution checks), D1, the assets session
 * asking for every file in one bucket, the bucket upload (base64, each file's hash checked), the
 * Worker, its route, the subdomain, and the deletes. A call it does not know answers 404 as
 * Cloudflare does.
 */
function fakeCloudflare() {
  let checkpoints: string | undefined;
  let manifest: Record<string, { hash: string; size: number }> = {};
  let workerName: string | undefined;
  const base = `/accounts/${FAKE.account}`;
  const refused = (status: number, code: number, message: string) =>
    Response.json(
      { success: false, errors: [{ code, message }], messages: [], result: null },
      { status },
    );
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/client\/v4/u, "");
    const bearer = request.headers.get("authorization");
    const body = await bodyOf(request);
    const key = `${request.method} ${path}`;
    if (key === "POST /provisioning/previews/challenge")
      return ok({ challengeToken: FAKE.challengeToken, seed: SEED, k: FAKE.k, g: FAKE.g });
    if (key === "POST /provisioning/previews") {
      const sent = body as Record<string, any>;
      checkpoints ??= expectedCheckpoints();
      if (
        sent.acceptTermsOfService !== "yes" ||
        sent.termsOfService !== "https://www.cloudflare.com/terms/" ||
        sent.privacyPolicy !== "https://www.cloudflare.com/privacypolicy/" ||
        sent.challengeToken !== FAKE.challengeToken ||
        sent.solution?.checkpoints !== checkpoints
      )
        return refused(400, 1001, "Invalid challenge solution");
      const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
      return ok({
        account: { id: FAKE.account, name: "Temporary account", apiToken: FAKE.token, expiresAt },
        claim: { url: FAKE.claimUrl, expiresAt },
      });
    }
    if (!path.startsWith(`${base}/`)) return refused(404, 7003, "Could not route to " + path);
    const local = path.slice(base.length);
    const script = /^\/workers\/scripts\/([^/]+)(\/.*)?$/u.exec(local);
    if (key === `POST ${base}/workers/assets/upload`) {
      if (bearer !== `Bearer ${FAKE.sessionJwt}` || url.search !== "?base64=true")
        return refused(401, 10001, "Unauthorized");
      const parts = body as Record<string, { bytes: Uint8Array }>;
      const known = new Set(Object.values(manifest).map((row) => row.hash));
      for (const [hash, part] of Object.entries(parts)) {
        const bytes = Buffer.from(new TextDecoder().decode(part.bytes), "base64");
        if (
          !known.has(hash) ||
          createHash("sha256").update(bytes).digest("hex").slice(0, 32) !== hash
        )
          return refused(400, 10005, `asset ${hash} does not match its hash`);
      }
      return ok({ jwt: FAKE.completionJwt });
    }
    if (bearer !== `Bearer ${FAKE.token}`) return refused(403, 10000, "Authentication error");
    if (key === `POST ${base}/d1/database`)
      return ok({
        uuid: FAKE.database,
        name: (body as { name: string }).name,
        version: "production",
      });
    if (key === `DELETE ${base}/d1/database/${FAKE.database}`) return ok(null);
    if (key === `GET ${base}/workers/subdomain`) return ok({ subdomain: FAKE.subdomain });
    if (script !== null) {
      const [, name, rest = ""] = script;
      workerName ??= name;
      if (name !== workerName)
        return refused(404, 10007, "This Worker does not exist on your account.");
      if (request.method === "POST" && rest === "/assets-upload-session") {
        manifest = (body as { manifest: typeof manifest }).manifest;
        return ok({
          jwt: FAKE.sessionJwt,
          buckets: [Object.values(manifest).map((row) => row.hash)],
        });
      }
      if (request.method === "PUT" && rest === "")
        return ok({ id: name, etag: "e", handlers: ["fetch"], compatibility_date: "2026-11-01" });
      if (request.method === "POST" && rest === "/subdomain")
        return ok({ enabled: true, previews_enabled: false });
      if (request.method === "DELETE" && rest === "" && url.search === "?force=true")
        return ok(null);
    }
    return refused(404, 7003, `No route for that URI: ${key}`);
  };
}

/** Resident memory of the Chrome processes started after `before`: their sum and the largest. */
async function chromeMemory(
  before: ReadonlySet<number>,
): Promise<{ total: number; largest: number }> {
  let total = 0;
  let largest = 0;
  for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/u.test(name))) {
    if (before.has(Number(pid))) continue;
    try {
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      if (!/^Name:\s*chrom/imu.test(status)) continue;
      const rss = Number(/^VmRSS:\s*(\d+)/mu.exec(status)?.[1] ?? 0) * 1024;
      total += rss;
      largest = Math.max(largest, rss);
    } catch {
      // The process ended.
    }
  }
  return { total, largest };
}

async function chromePids(): Promise<Set<number>> {
  const pids = new Set<number>();
  for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/u.test(name)))
    try {
      if (/^Name:\s*chrom/imu.test(await readFile(`/proc/${pid}/status`, "utf8")))
        pids.add(Number(pid));
    } catch {
      // The process ended.
    }
  return pids;
}

/** Waits for the karstbox page's running screen and returns the editor frame. */
/** Helm starts closed in a fresh tab: opens it from the dock's Studio button or the launcher. */
async function openStudio(frame: Frame | Page): Promise<void> {
  if (await frame.locator('[data-helm-tab="settings"]').isVisible()) return;
  await frame
    .locator(
      '[data-helm-dock-place]:not([data-helm-standalone]) [data-helm-dock-action="studio"], [data-helm-shell-action="open"]',
    )
    .first()
    .click();
}

async function running(page: Page): Promise<Frame> {
  await page.waitForFunction(
    () => {
      const shown = document.documentElement.dataset.pageScreen;
      if (shown === "running") return true;
      if (
        shown !== undefined &&
        ["failed", "stopped", "unsupported", "unconfigured"].includes(shown)
      )
        throw new Error(
          `karstbox screen ${shown}: ${document.getElementById("page-code")?.textContent}`,
        );
      return false;
    },
    undefined,
    { timeout: BOOT_MS },
  );
  const handle = await page.waitForSelector("iframe#host-page-preview", { timeout: BOOT_MS });
  const frame = await handle.contentFrame();
  if (!frame) throw new Error("preview frame is absent");
  await frame.waitForSelector("html[data-project-client]", { state: "attached", timeout: 180_000 });
  return frame;
}

/** `POST /__karst/project/deploy` from the editor, as Helm's channel sends it. */
async function deployCommand(frame: Frame, command: Record<string, unknown>): Promise<any> {
  return await frame.evaluate(
    async ({ path, command }) => {
      const response = await fetch(path, {
        method: "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          "x-karst-project-client":
            document.documentElement.getAttribute("data-project-client") ?? "",
        },
        body: JSON.stringify(command),
      });
      return (await response.json()) as unknown;
    },
    { path: DEPLOY_PATH, command },
  );
}

/**
 * Every text that leaves the service process or the page outside the relay envelope: request URLs,
 * request bodies and headers, and the bodies of the service's replies, except `POST /relay`;
 * the deploy route's replies apart, since one of them carries the claim URL by design.
 */
function watchTraffic(harness: Harness) {
  const relay = `${harness.origins.sandbox}${HTTP_RELAY_PATH}`;
  const texts: string[] = [];
  /** The relay envelopes' headers: where the token may go, and does (the scan's control). */
  const envelopes: string[] = [];
  const deployReplies: unknown[] = [];
  const pending: Promise<void>[] = [];
  const context = harness.page.context();
  context.on("request", (request) => {
    const url = request.url();
    texts.push(`URL ${url}`);
    if (url === relay) {
      envelopes.push(JSON.stringify(request.headers()));
      return;
    }
    texts.push(`HEADERS ${url} ${JSON.stringify(request.headers())}`);
    const body = request.postDataBuffer();
    if (body !== null) texts.push(`BODY ${url} ${body.toString("latin1")}`);
  });
  context.on("response", (response) => {
    const url = new URL(response.url());
    if (response.url() === relay || !url.pathname.startsWith("/__karst/")) return;
    if (url.pathname.startsWith("/__karst/mux")) return;
    pending.push(
      Promise.race([
        response.body().then(
          (bytes) => {
            const text = bytes.toString("latin1");
            if (url.pathname === DEPLOY_PATH) deployReplies.push(JSON.parse(text) as unknown);
            else texts.push(`REPLY ${response.url()} ${text}`);
          },
          () => undefined,
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]),
    );
  });
  return {
    texts,
    envelopes,
    deployReplies,
    settled: async () => {
      await Promise.all(pending);
    },
  };
}

/** The service process's output, read while the deploy runs (`karstPage.output()` keeps its tail). */
async function processOutput(page: Page): Promise<string> {
  const output = (await page.evaluate(() =>
    (
      window as unknown as { karstPage: { output(): { stdout: string; stderr: string } } }
    ).karstPage.output(),
  )) as { stdout: string; stderr: string };
  return `${output.stdout}\n${output.stderr}`;
}

/** Replaces `secrets` in `text`, so a failure message never prints them. */
function redact(text: string, secrets: Secrets): string {
  let out = text;
  for (const secret of [secrets.token, secrets.claimUrl])
    if (secret !== undefined && secret !== "") out = out.split(secret).join("<redacted>");
  return out;
}

/** Fails, naming where, when `secret` occurs in any of `texts`; never prints the secret. */
function expectAbsent(texts: readonly string[], secret: string, what: string): void {
  const found = texts.filter((text) => text.includes(secret));
  expect(
    found.map((text) => text.slice(0, 120).split(secret).join("<redacted>")),
    `${what} reached a sink outside the relay envelope`,
  ).toEqual([]);
}

interface JourneyResult {
  readonly harness: Harness;
  readonly frame: Frame;
  readonly calls: UpstreamCall[];
  readonly secrets: Secrets;
  readonly relayRequests: () => number;
  readonly url: string;
  readonly claimUrl: string;
  readonly measures: Record<string, number | string>;
  readonly traffic: ReturnType<typeof watchTraffic>;
  readonly outputs: string[];
}

/**
 * Opens T5's app on the karstbox page with the HTTP relay to `upstream`, and runs Helm's Deploy to
 * its result row, measuring each stage. The caller closes the harness.
 */
async function deployFromHelm(
  upstream: (request: Request) => Promise<Response>,
): Promise<JourneyResult> {
  const image = await ensureImage();
  const bundle = await t5StarterBundle(image);
  const recorder = recording(upstream);
  let relayRequests = 0;
  const relayRoute = httpRelayRoute(recorder.fetchUpstream);
  const counted: RouteHandler = async (request, response, origins) => {
    if ((request.url ?? "").split("?")[0] === HTTP_RELAY_PATH) relayRequests += 1;
    return await relayRoute(request, response, origins);
  };
  const before = await chromePids();
  const harness = await openHarness({
    originMode: "single",
    embedding: false,
    expected: (origins) => expected113(origins),
    imageOverride: image,
    starterBundles: new Map([[HARNESS_STARTER, bundle]]),
    routes: { sandbox: counted },
    karstbox: (origins) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      originMode: "single",
      network: { http: HTTP_RELAY_PATH },
      debug: true,
    }),
  });
  const traffic = watchTraffic(harness);
  const outputs: string[] = [];
  let editor: Frame | undefined;
  try {
    const { page } = harness;
    await page.goto(`${harness.origins.sandbox}/`);
    const frame = await running(page);
    editor = frame;
    await openStudio(frame);
    await frame.locator('[data-helm-tab="settings"]').click();
    await frame.waitForSelector('[data-settings-panel][data-state="open"]');
    const deploy = frame.locator('[data-page-action="deploy"]');
    await expect
      .poll(
        async () =>
          (await deploy.isEnabled()) ||
          (await frame
            .locator("[data-project-deploy-blocked]")
            .textContent()
            .catch(() => null)),
        {
          timeout: 120_000,
        },
      )
      .toBe(true);
    await deploy.click();
    await frame.waitForSelector("[data-project-deploy-confirm]");
    expect(await frame.locator("[data-project-deploy-confirm]").textContent()).toContain(
      "The app is public, starts with an empty database, and is deleted after 60 minutes unless claimed.",
    );
    const idle = await chromeMemory(before);
    let peak = idle;
    const sampler = setInterval(() => {
      void chromeMemory(before).then((memory) => {
        peak = {
          total: Math.max(peak.total, memory.total),
          largest: Math.max(peak.largest, memory.largest),
        };
      });
    }, 250);
    // Each stage's first sight: the route's status read every 100 ms, and Helm's own row.
    const stageAt = new Map<string, number>();
    const shown: string[] = [];
    const relayAtStart = relayRequests;
    now.reset();
    await frame.locator('[data-page-action="confirm-deploy"]').click();
    let settled: any;
    try {
      for (let polls = 0; ; polls++) {
        if (now() > 600_000) throw new Error("the deploy did not settle in 10 minutes");
        const status = await deployCommand(frame, { kind: "status" });
        const deployState = status.deploy as { kind: string; stage?: string };
        if (deployState.kind === "running" && !stageAt.has(deployState.stage!))
          stageAt.set(deployState.stage!, now());
        if (deployState.kind === "deployed" || deployState.kind === "failed") {
          settled = status;
          break;
        }
        const progress = await frame
          .locator("[data-project-deploy-progress]")
          .textContent({ timeout: 50 })
          .catch(() => null);
        if (progress !== null && shown.at(-1) !== progress) shown.push(progress);
        if (polls % 5 === 0) outputs.push(await processOutput(page));
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      clearInterval(sampler);
    }
    const totalMs = now();
    outputs.push(await processOutput(page));
    expect(settled.deploy.kind, redact(JSON.stringify(settled.deploy), recorder.secrets)).toBe(
      "deployed",
    );
    // Helm's row: the stage text while it ran, then the links and the expiry.
    expect(shown.length).toBeGreaterThan(0);
    for (const text of shown)
      expect([
        "Exporting the project with SQLite…",
        "Building the Worker…",
        "Creating a temporary Cloudflare account…",
        "Uploading the Worker and its assets…",
      ]).toContain(text);
    const listed = (settled.deploys as any[]).find(
      (row) => row.deployId === settled.deploy.deployId,
    );
    const { url, claimUrl } = await listedRow(frame);
    expect(url).toBe(listed.url);
    expect(url).toMatch(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/u);
    expect(claimUrl === listed.claimUrl, "the claim link is the status reply's").toBe(true);

    // Stage order, and the walls: export to the build, the build to the challenge, the solve
    // between the challenge's answer and the account request, the upload from the account's answer
    // to the subdomain's.
    const seen = STAGES.filter((stage) => stageAt.has(stage));
    expect(seen.slice(0, 3)).toEqual(["exporting", "building", "creating-account"]);
    expect([...stageAt.keys()]).toEqual(seen);
    const call = (key: string) => recorder.calls.find((entry) => entry.key === key)!;
    const challenge = call("POST /provisioning/previews/challenge");
    const previews = call("POST /provisioning/previews");
    const subdomain = [...recorder.calls]
      .reverse()
      .find((entry) => entry.key.endsWith("/workers/subdomain"))!;
    const put = recorder.calls.find((entry) => entry.key.startsWith("PUT "))!;
    const parts = put.body as Record<string, { bytes: Uint8Array } | string>;
    const main = JSON.parse(
      new TextDecoder().decode((parts.metadata as { bytes: Uint8Array }).bytes),
    ).main_module as string;
    const server = (parts[main] as { bytes: Uint8Array }).bytes;
    const measures = {
      exportMs: Math.round(stageAt.get("building")! - stageAt.get("exporting")!),
      buildMs: Math.round(challenge.startMs - stageAt.get("building")!),
      solveMs: Math.round(previews.startMs - challenge.endMs),
      uploadMs: Math.round(subdomain.endMs - previews.endMs),
      totalMs: Math.round(totalMs),
      relayRequests: relayRequests - relayAtStart,
      serverJsBytes: server.byteLength,
      serverJsGzipBytes: gzipSync(server).byteLength,
      chromeRssIdleMB: Math.round(idle.total / 2 ** 20),
      chromeRssPeakMB: Math.round(peak.total / 2 ** 20),
      largestProcessPeakMB: Math.round(peak.largest / 2 ** 20),
    };
    return {
      harness,
      frame,
      calls: recorder.calls,
      secrets: recorder.secrets,
      relayRequests: () => relayRequests,
      url,
      claimUrl,
      measures,
      traffic,
      outputs,
    };
  } catch (error) {
    // A deploy that reached its result is deleted before the harness closes.
    const remove = editor?.locator('[data-page-action="delete-deploy"]');
    if (remove !== undefined && (await remove.count().catch(() => 0)) > 0) {
      await remove.click({ timeout: 10_000 }).catch(() => undefined);
      await editor!
        .locator('[data-page-action="confirm-delete-deploy"]')
        .click({ timeout: 10_000 })
        .catch(() => undefined);
      await editor!
        .getByText("Deleted the Worker and its database.", { exact: true })
        .waitFor({ timeout: 120_000 })
        .catch(() => undefined);
    }
    const output = await processOutput(harness.page).catch(() => "");
    const log = harness.log
      .filter((line) => /KST_|pageerror|deploy|cloudflare/iu.test(line))
      .slice(-40);
    console.error(
      "DEPLOY_JOURNEY_FAILURE",
      redact(
        JSON.stringify({
          calls: recorder.calls.map(({ key, status }) => ({ key, status })),
          log,
          output: output.slice(-8_000),
        }),
        recorder.secrets,
      ),
    );
    await harness.close();
    throw error;
  }
}

/**
 * The one listed deploy's row in Helm: its app link, its claim link "Claim by HH:MM", each in a new
 * tab, the revision it was built from, and Delete.
 */
async function listedRow(frame: Frame): Promise<{ url: string; claimUrl: string }> {
  const row = frame.locator("[data-project-deploy-result]");
  await row.waitFor({ timeout: 60_000 });
  expect(await row.count()).toBe(1);
  const app = row.locator('[data-deploy-link="app"]');
  const claim = row.locator('[data-deploy-link="claim"]');
  const url = (await app.getAttribute("href"))!;
  expect(await app.textContent()).toBe(url);
  for (const link of [app, claim]) {
    expect(await link.getAttribute("target")).toBe("_blank");
    expect(await link.getAttribute("rel")).toContain("noopener");
  }
  expect(await claim.textContent()).toMatch(/^Claim by .+$/u);
  expect(await row.textContent()).toMatch(/Deployed .+ · Revision apr2_b3:/u);
  await row.locator('[data-page-action="delete-deploy"]').waitFor();
  return { url, claimUrl: (await claim.getAttribute("href"))! };
}

/**
 * The token reaches no sink outside the relay envelope; the claim URL only the deploy route's
 * status replies (each listed row's `claimUrl`) and Helm's claim link.
 */
async function expectSecretsContained(run: JourneyResult, linked = true): Promise<void> {
  const { token, claimUrl } = run.secrets;
  expect(token, "the account's token was read at the relay").toBeTruthy();
  expect(claimUrl, "the claim URL was read at the relay").toBeTruthy();
  await run.traffic.settled();
  const dom = await run.frame.evaluate(() => document.documentElement.outerHTML);
  const launcher = await run.harness.page.evaluate(() => document.documentElement.outerHTML);
  const sinks = [
    ...run.traffic.texts,
    ...run.outputs,
    ...run.harness.log,
    launcher,
    `DEPLOY_REPLIES ${JSON.stringify(run.traffic.deployReplies)}`,
    dom,
  ];
  // The capture sees the token where it may go: the relay envelope's headers.
  expect(run.traffic.envelopes.some((text) => text.includes(token!))).toBe(true);
  expect(JSON.stringify(run.traffic.deployReplies).includes(claimUrl!)).toBe(true);
  expectAbsent(sinks, token!, "the token");
  // The claim URL's only copies: each status reply's `claimUrl` and the claim link's `href`.
  const replies = JSON.stringify(
    run.traffic.deployReplies.map((reply: any) => ({
      ...reply,
      deploys: (reply?.deploys ?? []).map((row: any) =>
        row?.claimUrl === claimUrl ? { ...row, claimUrl: null } : row,
      ),
    })),
  );
  const links = dom.split(`href="${claimUrl!.replaceAll("&", "&amp;")}"`);
  expect(links.length - 1, "claim links").toBe(linked ? 1 : 0);
  expectAbsent(
    [...run.traffic.texts, ...run.outputs, ...run.harness.log, launcher, replies, links.join("")],
    claimUrl!,
    "the claim URL",
  );
  expect(run.traffic.deployReplies.length).toBeGreaterThan(0);
}

/** A GET's status, or the failure's message when it has none (a name not resolving yet). */
async function answerStatus(url: string): Promise<number | string> {
  try {
    const response = await fetch(url);
    await response.arrayBuffer();
    return response.status;
  } catch (error) {
    return String((error as { cause?: { code?: string } }).cause?.code ?? error);
  }
}

/** Helm's Delete, confirmed in its dialog; the row then says so. */
async function deleteFromHelm(frame: Frame): Promise<void> {
  await frame.locator('[data-page-action="delete-deploy"]').click();
  await frame.locator('[data-page-action="confirm-delete-deploy"]').click();
  await frame
    .getByText("Deleted the Worker and its database.", { exact: true })
    .waitFor({ timeout: 120_000 });
  expect(await frame.locator("[data-project-deploy-result]").count()).toBe(0);
}

it.skipIf(LIVE)(
  "deploys T5's app from Helm through the relay to a fake Cloudflare API, shows its links, deletes it, and keeps the token inside the relay envelope",
  async () => {
    const run = await deployFromHelm(fakeCloudflare());
    try {
      const name = run.url.slice("https://".length, run.url.indexOf("."));
      expect(run.url).toBe(`https://${name}.${FAKE.subdomain}.workers.dev`);
      expect(run.claimUrl).toBe(FAKE.claimUrl);
      expect(run.secrets).toEqual({ token: FAKE.token, claimUrl: FAKE.claimUrl });
      const base = `/accounts/${FAKE.account}`;
      const script = `${base}/workers/scripts/${name}`;
      const keys = () => run.calls.map((entry) => entry.key);
      expect(keys()).toEqual([
        "POST /provisioning/previews/challenge",
        "POST /provisioning/previews",
        `POST ${base}/d1/database`,
        `POST ${script}/assets-upload-session`,
        `POST ${base}/workers/assets/upload?base64=true`,
        `PUT ${script}`,
        `POST ${script}/subdomain`,
        `GET ${base}/workers/subdomain`,
      ]);
      expect(run.calls.every((entry) => entry.status === 200)).toBe(true);
      // The account calls carry no token; the bucket goes with the session's JWT; the rest with the token.
      expect(run.calls.map((entry) => entry.authorization)).toEqual([
        null,
        null,
        `Bearer ${FAKE.token}`,
        `Bearer ${FAKE.token}`,
        `Bearer ${FAKE.sessionJwt}`,
        `Bearer ${FAKE.token}`,
        `Bearer ${FAKE.token}`,
        `Bearer ${FAKE.token}`,
      ]);
      const session = run.calls[3]!.body as {
        manifest: Record<string, { hash: string; size: number }>;
      };
      // The tab build's assets: the client entry, the accepted stylesheet and T5's public files.
      expect(Object.keys(session.manifest)).toEqual(expect.arrayContaining(["/karst-public.txt"]));
      expect(
        Object.keys(session.manifest).some((path) => /^\/assets\/accepted-\w+\.css$/u.test(path)),
      ).toBe(true);
      const parts = run.calls[5]!.body as Record<
        string,
        { type: string; bytes: Uint8Array } | string
      >;
      const metadata = JSON.parse(
        new TextDecoder().decode((parts.metadata as { bytes: Uint8Array }).bytes),
      );
      expect(metadata).toMatchObject({
        main_module: "server.js",
        compatibility_flags: ["nodejs_compat"],
        // The export's `wrangler.jsonc` binds D1 and declares the Durable Object it can switch to.
        bindings: [
          { name: "DB", type: "d1", id: FAKE.database },
          { name: "DATA", type: "durable_object_namespace", class_name: "KarstData" },
        ],
        migrations: { steps: [{ new_sqlite_classes: ["KarstData"] }] },
        assets: { jwt: FAKE.completionJwt },
      });
      expect(Object.keys(parts).sort()).toEqual(["metadata", "server.js"]);
      expect((parts["server.js"] as { type: string }).type).toBe("application/javascript+module");
      console.log(`DEPLOY_JOURNEY_MEASURES ${JSON.stringify(run.measures)}`);

      await expectSecretsContained(run);
      // A reload starts a new service process: the list, with the token, comes back from the
      // storage-backed folder, and Delete works with it.
      await run.harness.page.reload();
      const frame = await running(run.harness.page);
      await openStudio(frame);
      await frame.locator('[data-helm-tab="settings"]').click();
      await frame.waitForSelector('[data-settings-panel][data-state="open"]');
      expect(await listedRow(frame)).toEqual({ url: run.url, claimUrl: run.claimUrl });
      expect(keys()).toHaveLength(8);
      await deleteFromHelm(frame);
      expect(keys().slice(8)).toEqual([
        `DELETE ${script}?force=true`,
        `DELETE ${base}/d1/database/${FAKE.database}`,
      ]);
      expect(run.calls.slice(8).map((entry) => [entry.authorization, entry.status])).toEqual([
        [`Bearer ${FAKE.token}`, 200],
        [`Bearer ${FAKE.token}`, 200],
      ]);
      expect(await deployCommand(frame, { kind: "status" })).toMatchObject({
        deploy: { kind: "deleted" },
        deploys: [],
      });
      // The reload's and Delete's traffic and output too.
      run.outputs.push(await processOutput(run.harness.page));
      await expectSecretsContained({ ...run, frame }, false);
    } finally {
      await run.harness.close();
    }
  },
  1_200_000,
);

it.runIf(LIVE)(
  "deploys T5's app from Helm onto a temporary Cloudflare account, serves T5's requests on workers.dev, and deletes it",
  async () => {
    const run = await deployFromHelm((request) => fetch(request));
    const { secrets } = run;
    console.log(`DEPLOY_LIVE_MEASURES ${redact(JSON.stringify(run.measures), secrets)}`);
    let deleted = false;
    try {
      const log = () => "";
      // workers.dev answers 404 (1042) for up to about a minute after a deploy.
      const published = performance.now();
      let firstOk = Number.NaN;
      const waiting: (number | string)[] = [];
      for (;;) {
        const status = await answerStatus(`${run.url}/`);
        if (status === 200) {
          firstOk = performance.now() - published;
          break;
        }
        if (waiting.at(-1) !== status) waiting.push(status);
        if (performance.now() - published > 300_000)
          throw new Error(`workers.dev still answers ${status}`);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      const t5Started = performance.now();
      const observed = await cloudflareRequests(run.url, log, false, false);
      const t5Ms = performance.now() - t5Started;

      // The claim page loads, in a browser of its own so the scan sees only Karst's traffic; it is
      // not claimed (plan D6).
      // Headless Chrome names itself in its user agent, which Cloudflare's bot check challenges
      // ("Just a moment...", 403): the page goes as Chrome's ordinary agent, and the challenge gets
      // 30 s to pass. What it shows is recorded, not asserted: it is Cloudflare's page.
      const browser = await chromium.launch({ channel: "chrome", headless: true });
      let claim: { status: number | null; title: string; host: string; challenged: boolean };
      try {
        const userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;
        const claimPage = await (await browser.newContext({ userAgent })).newPage();
        const response = await claimPage
          .goto(run.claimUrl, { waitUntil: "load", timeout: 60_000 })
          .catch((error: unknown) => {
            // Playwright's message names the URL.
            throw new Error(redact(String(error), secrets));
          });
        const challenge = () => claimPage.title().then((title) => /just a moment/iu.test(title));
        for (let waited = 0; waited < 30_000 && (await challenge()); waited += 1_000)
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        await claimPage.waitForLoadState("load").catch(() => undefined);
        claim = {
          status: response?.status() ?? null,
          title: await claimPage.title(),
          host: new URL(claimPage.url()).host,
          challenged: await challenge(),
        };
      } finally {
        await browser.close();
      }
      console.log(`DEPLOY_LIVE_CLAIM ${redact(JSON.stringify(claim), secrets)}`);

      const deletesFrom = run.calls.length;
      await deleteFromHelm(run.frame);
      deleted = true;
      run.outputs.push(await processOutput(run.harness.page));
      await expectSecretsContained(run, false);
      const deletes = run.calls.slice(deletesFrom).map(({ key, status }) => ({
        key: key
          .replace(/\/accounts\/[^/]+/u, "/accounts/:account")
          .replace(/database\/[^/?]+/u, "database/:id"),
        status,
      }));
      const goneAfter = performance.now();
      let gone: { status: number; ms: number } | undefined;
      for (;;) {
        const status = await answerStatus(`${run.url}/api/notes`);
        if (status === 404) {
          gone = { status: 404, ms: Math.round(performance.now() - goneAfter) };
          break;
        }
        if (performance.now() - goneAfter > 300_000)
          throw new Error(`the deleted Worker still answers ${status}`);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      const workerName = run.url.slice("https://".length, run.url.indexOf("."));
      console.log(
        `DEPLOY_LIVE_RECEIPT ${redact(
          JSON.stringify({
            ...run.measures,
            workerName,
            calls: run.calls.map(({ key, status, startMs, endMs }) => ({
              key: key
                .replace(/\/accounts\/[^/]+/u, "/accounts/:account")
                .replace(/database\/[^/?]+/u, "database/:id"),
              status,
              ms: Math.round(endMs - startMs),
            })),
            firstOkAfterDeployMs: Math.round(firstOk),
            answersBeforeFirstOk: waiting,
            t5RequestsMs: Math.round(t5Ms),
            stylesheets: observed.stylesheets.map((sheet) => [sheet.href, sheet.text.length]),
            claim,
            deletes,
            gone,
          }),
          secrets,
        )}`,
      );
    } finally {
      try {
        if (!deleted) await deleteFromHelm(run.frame);
      } finally {
        await run.harness.close();
      }
    }
  },
  1_800_000,
);
