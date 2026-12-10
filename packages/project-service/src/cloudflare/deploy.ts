/**
 * The deploy client: a Worker build onto a fresh temporary Cloudflare account, through Cloudflare's
 * REST API as wrangler@4.158.0 calls it (`createTemporaryPreviewAccount`, D1 provisioning,
 * `syncAssets`, `createWorkerUploadForm`, the `workers.dev` route). In the browser runtime the
 * guest's `fetch` sends `api.cloudflare.com` over the page's relay, which Cloudflare's API needs
 * since it sends no CORS headers.
 *
 * Calls run one at a time, each with a deadline. The account's token leaves this module only in a
 * deployment's `removal`, which the deploy route keeps in the project's host state for Delete; no
 * error or message carries it.
 */
import { sha256Hex } from "@karst/crypto/sha2";
import { CLOUDFLARE_TERMS_URLS } from "@karst/helm/project-deploy-protocol";
import { CloudflareDeployError } from "./deploy-error.js";
import {
  keepsDatabase,
  MIGRATIONS_TABLE,
  resetSql,
  type ExportedMigration,
} from "./deploy-schema.js";
import { supportedChallenge, type PowChallenge, type PowSolution } from "./pow.js";
import type { CloudflareBuildFileV1, CloudflareWorkerBuildV1 } from "./worker-build.js";

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

export type CloudflareDeployFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The client's own stages; the route reports export and build before them. */
export type CloudflareDeployStage = "creating-account" | "uploading";

export interface CloudflareDeployOptions {
  readonly fetch: CloudflareDeployFetch;
  /** The calls go over the browser runtime page's relay; natively they go straight out. */
  readonly relayed: boolean;
  /** Solves the account challenge (`solveChallengeOffThread`). */
  readonly solve: (challenge: PowChallenge) => Promise<PowSolution>;
  readonly onStage?: (stage: CloudflareDeployStage) => void;
  /** Waits before a retry; tests pass one that records. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** One call's deadline, its body included; past it the call has no answer. */
  readonly timeoutMs?: number;
}

/** A call's default deadline: long enough for a large Worker upload over the relay. */
const CALL_TIMEOUT_MS = 120_000;

export interface CloudflareDeploymentV1 {
  /** `https://<worker>.<subdomain>.workers.dev`. */
  readonly url: string;
  readonly claimUrl: string;
  /** When Cloudflare deletes the account unless claimed, ms since the epoch. */
  readonly expiresAt: number;
  readonly removal: CloudflareRemovalV1;
}

/**
 * What Delete needs (`removeDeployment`): the account, its token, the Worker and its D1 databases.
 * It holds the token, so it goes into no reply, diagnostic, URL or log.
 */
export interface CloudflareRemovalV1 {
  readonly accountId: string;
  readonly token: string;
  readonly workerName: string;
  readonly databaseIds: readonly string[];
}

/** Cloudflare's `errors`, kept to their code and a bounded message. */
type CloudflareErrors = readonly { readonly code: number | null; readonly message: string }[];

type Refusal = "refused" | "malformed-response" | "unsupported-challenge" | "no-answer";

function apiRefused(
  call: string,
  reason: Refusal,
  detail: string,
  extra: Readonly<{ status?: number; errors?: CloudflareErrors }> = {},
): CloudflareDeployError {
  return new CloudflareDeployError(
    "KST_CLOUDFLARE_API_REFUSED",
    "system",
    `Cloudflare's API ${reason === "no-answer" ? "did not answer" : "refused"} ${call}: ${detail}`,
    { id: "report-system-fault", params: { reason, call, ...extra } },
  );
}

/**
 * The guest cannot reach Cloudflare's API (`call`: the call that found out): the page has no relay,
 * or (`reason: "worker-relay"`) its relay runs inside a Cloudflare Worker, which Cloudflare refuses
 * temporary-account creation (error 1017).
 */
export function deployNetworkUnavailable(
  params: Readonly<{ call?: string; reason?: "worker-relay" }> = {},
): CloudflareDeployError {
  return new CloudflareDeployError(
    "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE",
    "system",
    params.reason === "worker-relay"
      ? "Cloudflare refuses to create temporary accounts through a relay running inside a Cloudflare Worker, and this page relays Cloudflare's API that way. Deploy needs a relay outside Cloudflare for api.cloudflare.com."
      : "Deploy needs the page's network relay to reach Cloudflare's API, and this page has none. Open Karst where it has a relay (karstbox, or local dogfood with --http-relay).",
    { id: "open-with-network-relay", params },
  );
}

/** The thrown error's chain, outermost first. */
function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let at = error; at !== undefined && at !== null && chain.length < 8;) {
    chain.push(at);
    at = (at as { cause?: unknown }).cause;
  }
  return chain;
}

/**
 * A `fetch` that threw: no answer, which the asset uploads and the Worker's calls after them retry
 * (`transient`). In the browser runtime a page without a relay refuses `ENETUNREACH`
 * (`guest-network-unavailable`), and its HTTP relay answering 429 (its rate rule) rejects with code
 * `relay-rate-limited` (`http-relay.ts`).
 */
function unreached(call: string, error: unknown, relayed: boolean): CloudflareDeployError {
  const codes = causes(error).map((at) => (at as { code?: unknown } | null)?.code);
  if (
    relayed &&
    codes.some((code) => code === "ENETUNREACH" || code === "guest-network-unavailable")
  )
    return deployNetworkUnavailable({ call });
  if (codes.includes("relay-rate-limited"))
    return new CloudflareDeployError(
      "KST_CLOUDFLARE_RELAY_LIMITED",
      "system",
      `The network relay is rate limited and refused ${call}. Wait a few seconds, then deploy again.`,
      { id: "retry-after", params: { call } },
    );
  const last = causes(error).at(-1);
  // Node's error for a host whose every address failed has a code and an empty message.
  const code = codes.find((at): at is string => typeof at === "string");
  const detail = last instanceof Error ? last.message || code || last.name : String(last);
  return apiRefused(call, "no-answer", detail);
}

function cloudflareErrors(body: unknown): CloudflareErrors {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.slice(0, 8).map((error: unknown) => {
    const row = (error ?? {}) as { code?: unknown; message?: unknown };
    return {
      code: typeof row.code === "number" ? row.code : null,
      message: typeof row.message === "string" ? row.message.slice(0, 512) : "",
    };
  });
}

/**
 * One API call's answer: Cloudflare's `result`, or a coded refusal. Past its deadline the call is
 * aborted and has no answer, whether or not the `fetch` honours the signal.
 */
async function call(
  options: Pick<CloudflareDeployOptions, "fetch" | "relayed" | "timeoutMs">,
  name: string,
  url: string,
  init: RequestInit,
): Promise<{ readonly status: number; readonly result: unknown }> {
  const ms = options.timeoutMs ?? CALL_TIMEOUT_MS;
  const signal = AbortSignal.timeout(ms);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(apiRefused(name, "no-answer", `no answer within ${String(ms / 1000)} s`)),
      ms,
    );
  });
  try {
    return await Promise.race([answer(options, name, url, { ...init, signal }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function answer(
  { fetch, relayed }: Pick<CloudflareDeployOptions, "fetch" | "relayed">,
  name: string,
  url: string,
  init: RequestInit,
): Promise<{ readonly status: number; readonly result: unknown }> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw unreached(name, error, relayed);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw apiRefused(
      name,
      response.ok ? "malformed-response" : "refused",
      `HTTP ${String(response.status)} without a JSON body`,
      { status: response.status },
    );
  }
  if (!response.ok || (body as { success?: unknown } | null)?.success === false) {
    const errors = cloudflareErrors(body);
    if (relayed && response.status === 403 && errors.some((error) => error.code === 1017))
      throw deployNetworkUnavailable({ call: name, reason: "worker-relay" });
    const detail =
      errors.length === 0
        ? `HTTP ${String(response.status)}`
        : `HTTP ${String(response.status)}: ${errors.map((e) => `${String(e.code ?? "")} ${e.message}`.trim()).join("; ")}`;
    throw apiRefused(name, "refused", detail, { status: response.status, errors });
  }
  return { status: response.status, result: (body as { result?: unknown } | null)?.result };
}

const sleeping = (options: CloudflareDeployOptions) =>
  options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** A failure worth another attempt: no answer, or Cloudflare's 429 or 5xx. */
function transient(error: unknown): boolean {
  if (!(error instanceof CloudflareDeployError) || error.code !== "KST_CLOUDFLARE_API_REFUSED")
    return false;
  const { reason, status } = error.repair.params as { reason?: unknown; status?: unknown };
  return (
    reason === "no-answer" ||
    (reason === "refused" && typeof status === "number" && (status === 429 || status >= 500))
  );
}

/**
 * Runs `action` up to `attempts` times while `retry` takes its failure, waiting `wait(n)` before
 * the n-th retry (from 0).
 */
async function attempt<T>(
  options: CloudflareDeployOptions,
  attempts: number,
  retry: (error: unknown) => boolean,
  wait: (retry: number) => number,
  action: () => Promise<T>,
): Promise<T> {
  for (let tried = 0; ; tried++) {
    try {
      return await action();
    } catch (error) {
      if (tried + 1 >= attempts || !retry(error)) throw error;
      await sleeping(options)(wait(tried));
    }
  }
}

/** wrangler's `retryOnAPIFailure`: three attempts, waiting 0 s, then 1 s more each time. */
const apiRetry = <T>(options: CloudflareDeployOptions, action: () => Promise<T>) =>
  attempt(options, 3, transient, (retry) => retry * 1000, action);

/** wrangler's asset bucket upload: five attempts, waiting 1, 2, 4, then 8 s. */
const uploadRetry = <T>(options: CloudflareDeployOptions, action: () => Promise<T>) =>
  attempt(options, 5, transient, (retry) => 2 ** retry * 1000, action);

/**
 * A fresh account's token is refused at D1 (10000, "Authentication error") for up to about a minute
 * after it is created; nothing was created, so the create is sent again: waits of 2, 4, 8, 16, 30 and
 * 30 s, 90 s in all.
 */
const TOKEN_NOT_READY_WAITS = [2000, 4000, 8000, 16_000, 30_000, 30_000];
const tokenNotReady = (error: unknown): boolean =>
  error instanceof CloudflareDeployError &&
  error.code === "KST_CLOUDFLARE_API_REFUSED" &&
  ((error.repair.params as { errors?: CloudflareErrors }).errors ?? []).some(
    (row) => row.code === 10000,
  );

const tokenRetry = <T>(options: CloudflareDeployOptions, action: () => Promise<T>) =>
  attempt(
    options,
    TOKEN_NOT_READY_WAITS.length + 1,
    tokenNotReady,
    (retry) => TOKEN_NOT_READY_WAITS[retry]!,
    action,
  );

const json = (method: string, body: unknown, token?: string): RequestInit => ({
  method,
  headers: {
    "Content-Type": "application/json",
    ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
  },
  body: JSON.stringify(body),
});

function field<T>(value: unknown, check: (value: unknown) => value is T): T | undefined {
  return check(value) ? value : undefined;
}
const isString = (value: unknown): value is string => typeof value === "string" && value !== "";
const isNumber = (value: unknown): value is number => typeof value === "number";
const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (node, key) =>
      node !== null && typeof node === "object"
        ? (node as Record<string, unknown>)[key]
        : undefined,
    value,
  );

/** The account wrangler's `createTemporaryPreviewAccount` creates, terms accepted. */
async function createTemporaryAccount(options: CloudflareDeployOptions) {
  const challengeCall = "POST /provisioning/previews/challenge";
  const { result: challengeResult } = await call(
    options,
    challengeCall,
    `${CLOUDFLARE_API}/provisioning/previews/challenge`,
    json("POST", {}),
  );
  const challenge = {
    challengeToken: field(at(challengeResult, "challengeToken"), isString),
    seed: field(at(challengeResult, "seed"), isString),
    k: field(at(challengeResult, "k"), isNumber),
    g: field(at(challengeResult, "g"), isNumber),
  };
  if (
    challenge.challengeToken === undefined ||
    challenge.seed === undefined ||
    challenge.k === undefined ||
    challenge.g === undefined
  )
    throw apiRefused(challengeCall, "malformed-response", "the challenge is missing a field");
  const complete = challenge as PowChallenge;
  if (!supportedChallenge(complete))
    throw apiRefused(
      challengeCall,
      "unsupported-challenge",
      `the challenge (k ${String(complete.k)}, g ${String(complete.g)}) is outside what this solver takes`,
    );
  const pow = await options.solve(complete);
  const previewsCall = "POST /provisioning/previews";
  const { result } = await call(
    options,
    previewsCall,
    `${CLOUDFLARE_API}/provisioning/previews`,
    json("POST", {
      termsOfService: CLOUDFLARE_TERMS_URLS.termsOfService,
      privacyPolicy: CLOUDFLARE_TERMS_URLS.privacyPolicy,
      acceptTermsOfService: "yes",
      challengeToken: pow.challengeToken,
      solution: pow.solution,
    }),
  );
  const id = field(at(result, "account", "id"), isString);
  const token = field(at(result, "account", "apiToken"), isString);
  const expires = Date.parse(field(at(result, "account", "expiresAt"), isString) ?? "");
  const claimUrl = field(at(result, "claim", "url"), isString);
  if (
    id === undefined ||
    token === undefined ||
    Number.isNaN(expires) ||
    claimUrl === undefined ||
    !claimUrl.startsWith("https://")
  )
    throw apiRefused(previewsCall, "malformed-response", "the account is missing a field");
  return { id, token, expiresAt: expires, claimUrl };
}

/**
 * A static asset's upload type by suffix, as wrangler's `getContentType`: what the build emits and
 * the web types a project's `public/` commonly holds. `application/null` asks Cloudflare to send
 * none.
 */
const ASSET_TYPES: Readonly<Record<string, string>> = {
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/vnd.microsoft.icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};
function assetType(path: string): string {
  const dot = path.lastIndexOf(".");
  const suffix = dot <= path.lastIndexOf("/") ? "" : path.slice(dot).toLowerCase();
  return ASSET_TYPES[suffix] ?? "application/null";
}

/** An asset's manifest hash: 32 hex characters, as wrangler's; Cloudflare accepts any. */
const assetHash = (bytes: Uint8Array): string => sha256Hex(bytes).slice(0, 32);

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

/** `syncAssets`: the upload session, then each bucket it asks for; the completion JWT. */
async function uploadAssets(
  options: CloudflareDeployOptions,
  base: string,
  token: string,
  script: string,
  assets: readonly CloudflareBuildFileV1[],
): Promise<string> {
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, CloudflareBuildFileV1>();
  for (const asset of assets) {
    const hash = assetHash(asset.bytes);
    manifest[`/${asset.path}`] = { hash, size: asset.bytes.byteLength };
    byHash.set(hash, asset);
  }
  const sessionCall = "POST /workers/scripts/:script/assets-upload-session";
  const { result: session } = await call(
    options,
    sessionCall,
    `${base}/workers/scripts/${script}/assets-upload-session`,
    json("POST", { manifest }, token),
  );
  const sessionJwt = field(at(session, "jwt"), isString);
  const buckets = at(session, "buckets") ?? [];
  if (sessionJwt === undefined || !Array.isArray(buckets))
    throw apiRefused(sessionCall, "malformed-response", "the session has no JWT or buckets");
  let completion = buckets.length === 0 ? sessionJwt : undefined;
  const uploadCall = "POST /workers/assets/upload";
  for (const bucket of buckets as unknown[]) {
    if (!Array.isArray(bucket))
      throw apiRefused(sessionCall, "malformed-response", "a bucket is not a list");
    const form = new FormData();
    for (const hash of bucket) {
      const asset = typeof hash === "string" ? byHash.get(hash) : undefined;
      if (asset === undefined)
        throw apiRefused(sessionCall, "malformed-response", "a bucket names a file not uploaded");
      form.set(
        hash as string,
        new File([base64(asset.bytes)], hash as string, { type: assetType(asset.path) }),
        hash as string,
      );
    }
    const { result } = await uploadRetry(options, () =>
      call(options, uploadCall, `${base}/workers/assets/upload?base64=true`, {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionJwt}` },
        body: form,
      }),
    );
    completion = field(at(result, "jwt"), isString) ?? completion;
  }
  if (completion === undefined)
    throw apiRefused(uploadCall, "malformed-response", "no upload completed the session");
  return completion;
}

/**
 * Deletes the Worker (when `script` is set) and `databaseIds` with the account's token, the Worker
 * first. `token-refused`: Cloudflare refused the token (the account was claimed, or is gone); a
 * resource already gone counts as removed.
 */
async function removeAll(
  options: Pick<CloudflareDeployOptions, "fetch" | "relayed" | "timeoutMs">,
  base: string,
  token: string,
  script: string | null,
  databaseIds: readonly string[],
): Promise<"removed" | "token-refused"> {
  const removals: [string, string][] = [
    ...(script === null
      ? []
      : [
          ["DELETE /workers/scripts/:script", `${base}/workers/scripts/${script}?force=true`] as [
            string,
            string,
          ],
        ]),
    ...databaseIds.map((id): [string, string] => [
      "DELETE /d1/database/:id",
      `${base}/d1/database/${id}`,
    ]),
  ];
  for (const [name, url] of removals) {
    try {
      await call(options, name, url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (error) {
      const status = (error as CloudflareDeployError).repair?.params.status;
      // A refused token: claimed into another account, or expired with its account.
      if (status === 401 || status === 403) return "token-refused";
      if (status !== 404) throw error;
    }
  }
  return "removed";
}

/**
 * Delete: removes a deployment's Worker and its D1 databases with its account's token.
 * `token-refused`: Cloudflare refused the token (the account was claimed, or is gone).
 */
export function removeDeployment(
  removal: CloudflareRemovalV1,
  options: Pick<CloudflareDeployOptions, "fetch" | "relayed" | "timeoutMs">,
): Promise<"removed" | "token-refused"> {
  return removeAll(
    options,
    `${CLOUDFLARE_API}/accounts/${removal.accountId}`,
    removal.token,
    encodeURIComponent(removal.workerName),
    removal.databaseIds,
  );
}

/**
 * The Worker upload's form: the assets go first, then the metadata that binds `databases`. Only a
 * first upload sends the Durable Object migrations; Cloudflare refuses them again (10079).
 */
async function workerForm(
  options: CloudflareDeployOptions,
  base: string,
  token: string,
  script: string,
  build: CloudflareWorkerBuildV1,
  databases: readonly { readonly binding: string; readonly id: string }[],
  upload: "first" | "update",
): Promise<FormData> {
  const { worker } = build;
  const assetsJwt =
    build.assets.length === 0
      ? undefined
      : await uploadAssets(options, base, token, script, build.assets);
  const metadata = {
    main_module: build.main,
    bindings: [
      ...databases.map(({ binding, id }) => ({ name: binding, type: "d1", id })),
      ...worker.durableObjects.map(({ name, className }) => ({
        name,
        type: "durable_object_namespace",
        class_name: className,
      })),
    ],
    compatibility_date: worker.compatibilityDate,
    compatibility_flags: worker.compatibilityFlags,
    // A new script takes every migration (`getMigrationsToUpload`).
    ...(upload === "update" || worker.migrations.length === 0
      ? {}
      : {
          migrations: {
            new_tag: worker.migrations.at(-1)!.tag,
            steps: worker.migrations.map(({ newSqliteClasses }) => ({
              new_sqlite_classes: newSqliteClasses,
            })),
          },
        }),
    ...(assetsJwt === undefined ? {} : { assets: { jwt: assetsJwt, config: {} } }),
  };
  const form = new FormData();
  form.set("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  for (const module of build.modules)
    form.set(
      module.path,
      new File([new Uint8Array(module.bytes)], module.path, {
        type: "application/javascript+module",
      }),
    );
  return form;
}

const putWorker = (
  options: CloudflareDeployOptions,
  base: string,
  token: string,
  script: string,
  form: FormData,
) =>
  apiRetry(options, () =>
    call(options, "PUT /workers/scripts/:script", `${base}/workers/scripts/${script}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }),
  );

/** The last Durable Object migration tag a build's Worker carries. */
export const migrationTagOf = (build: CloudflareWorkerBuildV1): string | null =>
  build.worker.migrations.at(-1)?.tag ?? null;

/** What an update of a listed deploy needs besides the build. */
export interface CloudflareUpdateV1 {
  readonly removal: CloudflareRemovalV1;
  /** The last Durable Object migration the deployed Worker took. */
  readonly migrationTag: string | null;
  /** The exported tree's database migrations. */
  readonly migrations: readonly ExportedMigration[];
  /** The person accepted that a changed schema empties the database. */
  readonly resetData: boolean;
}

/** The deploy cannot be updated in place; a fresh one can be made. */
export const updateUnavailable = (reason: string): CloudflareDeployError =>
  new CloudflareDeployError(
    "KST_CLOUDFLARE_UPDATE_UNAVAILABLE",
    "user",
    `This deploy cannot be updated: ${reason}. Deploy again for a new link.`,
    { id: "deploy-new-app", params: {} },
  );

const updateResetsData = (uploaded: boolean): CloudflareDeployError =>
  new CloudflareDeployError(
    "KST_CLOUDFLARE_UPDATE_RESETS_DATA",
    "user",
    uploaded
      ? "The new version is up, but the deployed database took the old schema meanwhile. Updating again empties it."
      : "The schema changed since this deploy. Updating empties the deployed database; nothing was changed.",
    { id: "confirm-data-reset", params: { uploaded } },
  );

/** What the deployed database holds: its own tables and views, and its recorded migrations. */
async function deployedSchema(
  options: CloudflareDeployOptions,
  base: string,
  token: string,
  databaseId: string,
) {
  const objects = (
    await queryD1(
      options,
      base,
      token,
      databaseId,
      "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name",
    )
  ).flatMap((row) => {
    const { type, name } = row as { type?: unknown; name?: unknown };
    return typeof type === "string" &&
      typeof name === "string" &&
      !name.startsWith("_cf_") &&
      !name.startsWith("sqlite_")
      ? [{ type, name }]
      : [];
  });
  const recorded = objects.some(({ name }) => name === MIGRATIONS_TABLE)
    ? (
        await queryD1(
          options,
          base,
          token,
          databaseId,
          `SELECT name, hash FROM "${MIGRATIONS_TABLE}"`,
        )
      ).map((row) => {
        const { name, hash } = row as { name?: unknown; hash?: unknown };
        return { name: String(name as string), hash: String(hash as string) };
      })
    : [];
  return { objects, recorded };
}

/** One D1 query call's rows, of its first statement. */
async function queryD1(
  options: CloudflareDeployOptions,
  base: string,
  token: string,
  databaseId: string,
  sql: string,
): Promise<readonly unknown[]> {
  const name = "POST /d1/database/:id/query";
  const { result } = await call(
    options,
    name,
    `${base}/d1/database/${databaseId}/query`,
    json("POST", { sql }, token),
  );
  const rows = Array.isArray(result) ? at(result[0], "results") : undefined;
  if (!Array.isArray(rows)) throw apiRefused(name, "malformed-response", "no query result");
  return rows;
}

/** Cloudflare's own error answer refusing the token; a proxy's 403 page carries no `errors`. */
const refusedToken = (error: unknown): boolean => {
  const { status, errors } = ((error as CloudflareDeployError).repair?.params ?? {}) as {
    status?: unknown;
    errors?: CloudflareErrors;
  };
  return (status === 401 || status === 403) && (errors ?? []).length > 0;
};

/**
 * Replaces a live deployment's Worker and assets in place, keeping its link. The database stays when
 * its recorded migrations are the build's; otherwise `resetData` empties it after the upload, and
 * without it nothing is changed. A failure removes nothing. `uploaded` runs once the new version is
 * up, before its database is settled. `token-refused`: Cloudflare kept refusing the token before
 * anything was changed (the account was claimed, or is gone).
 */
export async function updateDeployment(
  build: CloudflareWorkerBuildV1,
  update: CloudflareUpdateV1,
  options: CloudflareDeployOptions,
  uploaded: () => void = () => undefined,
): Promise<"updated" | "token-refused"> {
  const { removal, migrations } = update;
  const [databaseId] = removal.databaseIds;
  const [database] = build.worker.d1Databases;
  if (
    databaseId === undefined ||
    database === undefined ||
    removal.databaseIds.length !== 1 ||
    build.worker.d1Databases.length !== 1
  )
    throw updateUnavailable("its database differs from this version's");
  if (migrationTagOf(build) !== update.migrationTag)
    throw updateUnavailable("its Durable Object differs from this version's");
  const base = `${CLOUDFLARE_API}/accounts/${removal.accountId}`;
  const { token } = removal;
  const script = encodeURIComponent(removal.workerName);
  const schema = () => apiRetry(options, () => deployedSchema(options, base, token, databaseId));
  options.onStage?.("uploading");
  let before: Awaited<ReturnType<typeof schema>>;
  try {
    before = await tokenRetry(options, schema);
  } catch (error) {
    if (refusedToken(error)) return "token-refused";
    throw error;
  }
  if (!keepsDatabase(migrations, before.recorded) && !update.resetData)
    throw updateResetsData(false);
  const form = await workerForm(
    options,
    base,
    token,
    script,
    build,
    [{ binding: database.binding, id: databaseId }],
    "update",
  );
  // An attempt that threw may have landed, whatever a later one answered.
  let unanswered = false;
  const fetch: CloudflareDeployFetch = (url, init) =>
    options.fetch(url, init).catch((error: unknown) => {
      unanswered = true;
      throw error;
    });
  try {
    await putWorker({ ...options, fetch }, base, token, script, form);
  } catch (error) {
    const { code, fault, message, repair } = error as CloudflareDeployError;
    if (!unanswered && repair?.params.reason !== "no-answer") throw error;
    throw new CloudflareDeployError(
      code,
      fault,
      `${message}. The new version may be up; update again.`,
      repair,
    );
  }
  uploaded();
  await settleDatabase(schema, update, (sql) => queryD1(options, base, token, databaseId, sql));
  return "updated";
}

/**
 * After the upload: gives the database the new version's schema. A recorded schema that differs is
 * emptied only with `resetData`. An unused database is set up here rather than by the new Worker, so
 * an old one still answering for a few seconds finds the migration recorded and cannot apply its own.
 */
async function settleDatabase(
  schema: () => ReturnType<typeof deployedSchema>,
  { migrations, resetData }: CloudflareUpdateV1,
  query: (sql: string) => Promise<unknown>,
): Promise<void> {
  try {
    const { objects, recorded } = await schema();
    const keeps = keepsDatabase(migrations, recorded);
    if (migrations.length === 0 || (keeps && recorded.length > 0)) return;
    if (!keeps && !resetData) throw updateResetsData(true);
    try {
      await query(resetSql(keeps ? [] : objects, migrations, new Date()));
    } catch (error) {
      // A call with no answer may have landed, and a Worker may have set up an unused database
      // first: the record says.
      const after = (await schema()).recorded;
      if (after.length > 0 && keepsDatabase(migrations, after)) return;
      if (after.length > 0 && !resetData) throw updateResetsData(true);
      throw error;
    }
  } catch (error) {
    if ((error as { code?: unknown }).code === "KST_CLOUDFLARE_UPDATE_RESETS_DATA") throw error;
    throw new CloudflareDeployError(
      "KST_CLOUDFLARE_UPDATE_RESET_FAILED",
      "system",
      `The new version is up, but its database could not be checked or set up, so it may fail until Update runs again: ${error instanceof Error ? error.message : String(error)}`,
      { id: "retry-after", params: {} },
    );
  }
}

/**
 * Deploys `build` onto a fresh temporary account and enables its `workers.dev` route. A failure
 * after the account exists removes what this deploy made, best effort, so nothing it leaves
 * running outlives the token that could delete it.
 */
export async function deployToTemporaryAccount(
  build: CloudflareWorkerBuildV1,
  options: CloudflareDeployOptions,
): Promise<CloudflareDeploymentV1> {
  const { worker } = build;
  options.onStage?.("creating-account");
  const account = await createTemporaryAccount(options);
  const base = `${CLOUDFLARE_API}/accounts/${account.id}`;
  const { token } = account;
  const script = encodeURIComponent(worker.name);
  options.onStage?.("uploading");
  const databases: { binding: string; id: string }[] = [];
  let sent = false;
  try {
    const subdomain = await upload(build);
    return Object.freeze({
      url: `https://${worker.name}.${subdomain}.workers.dev`,
      claimUrl: account.claimUrl,
      expiresAt: account.expiresAt,
      removal: Object.freeze({
        accountId: account.id,
        token,
        workerName: worker.name,
        databaseIds: Object.freeze(databases.map(({ id }) => id)),
      }),
    });
  } catch (error) {
    await removeAll(
      options,
      base,
      token,
      sent ? script : null,
      databases.map(({ id }) => id),
    ).catch(() => undefined);
    throw error;
  }

  /**
   * The databases, the assets, the Worker and its route; the account's subdomain.
   */
  async function upload(build: CloudflareWorkerBuildV1): Promise<string> {
    for (const database of worker.d1Databases) {
      const d1Call = "POST /d1/database";
      const { result } = await tokenRetry(options, () =>
        call(
          options,
          d1Call,
          `${base}/d1/database`,
          json("POST", { name: database.databaseName }, token),
        ),
      );
      const id = field(at(result, "uuid"), isString);
      if (id === undefined) throw apiRefused(d1Call, "malformed-response", "no database uuid");
      databases.push({ binding: database.binding, id });
    }
    const form = await workerForm(options, base, token, script, build, databases, "first");
    // From here a Worker may exist, even when its upload has no answer.
    sent = true;
    await putWorker(options, base, token, script, form);
    await apiRetry(options, () =>
      call(
        options,
        "POST /workers/scripts/:script/subdomain",
        `${base}/workers/scripts/${script}/subdomain`,
        json("POST", { enabled: true, previews_enabled: false }, token),
      ),
    );
    const subdomainCall = "GET /workers/subdomain";
    const { result: subdomainResult } = await apiRetry(options, () =>
      call(options, subdomainCall, `${base}/workers/subdomain`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    const subdomain = field(at(subdomainResult, "subdomain"), isString);
    if (subdomain === undefined || !/^[a-z0-9-]+$/u.test(subdomain))
      throw apiRefused(subdomainCall, "malformed-response", "no workers.dev subdomain");
    return subdomain;
  }
}
