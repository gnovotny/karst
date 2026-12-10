import type { PgClient } from "../src/write-stage.js";
// Serve-time ingress e2e. In-process HTTP, injected write/record
// stubs (no Postgres). The HTTP drain and pin-policy routing/provenance family
// lives in pinned-serving.test.ts.

import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { EntityStatement } from "@karst/nf-core";
import type { Signature } from "@karst/nf-effects";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { ServerHost, wireRepairOf, type HostConfig } from "../src/host.js";
import { acceptProductionHostChannelSuccessor } from "../src/production-host-boot.js";
import { TEST_PRODUCTION_HOST_LAUNCH } from "./production-host-boot-fixture.js";
import { isAdmittedSelectedArtifact } from "../src/index.js";
import {
  encodeIssuedServerSuccessor,
  InterpretedUnitStore,
  issuedServerRecordOf,
  retainIssuedServerRecord,
  type IssuedServerRecord,
} from "../src/interpreted-install.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { REQUEST_RECORD_COLUMNS } from "../src/record.js";
import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import type { PostgresTestDatabase } from "./fixtures/postgres-test-database.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { interpretedRouteOf, issuedUnitValuesOf, nfArtifact } from "./fixtures/nf.js";

const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

const TENANT = "acme";
const TOKEN = "shared-bearer-secret";
const TRANSPORT_BODY_LIMIT = 8 * 1024 * 1024;
const BODY_TOO_LARGE_RESPONSE = {
  ok: false,
  code: "KST_REQUEST_BODY_TOO_LARGE",
  fault: "user",
  message: "KST_REQUEST_BODY_TOO_LARGE: request body exceeds the 8 MiB transport ceiling",
  repair: { id: "reduce-request-size" },
};

describe("ordinary host typed repair parser", () => {
  const exact = {
    code: "KST_WRITE_TARGET_STALE",
    fault: "user",
    repair: {
      id: "refresh-row-and-retry",
      params: { op: "update", entity: "Task", id: "task-1" },
    },
  };

  it("preserves exact KST_WRITE_TARGET_STALE refresh-row-and-retry metadata", () => {
    expect(wireRepairOf(exact)).toEqual(exact.repair);
  });

  const hiddenExtraParams = { ...exact.repair.params };
  Object.defineProperty(hiddenExtraParams, "secret", { value: "x", enumerable: false });
  const symbolExtraParams = {
    ...exact.repair.params,
    [Symbol("secret")]: "x",
  };

  it.each([
    { ...exact, repair: { ...exact.repair, params: { ...exact.repair.params, op: "insert" } } },
    { ...exact, repair: { ...exact.repair, params: { ...exact.repair.params, extra: "x" } } },
    { ...exact, repair: { ...exact.repair, params: { ...exact.repair.params, entity: "" } } },
    { ...exact, repair: { ...exact.repair, params: hiddenExtraParams } },
    { ...exact, repair: { ...exact.repair, params: symbolExtraParams } },
  ])("rejects non-exact KST_WRITE_TARGET_STALE repair metadata", (candidate) => {
    expect(wireRepairOf(candidate)).toBeUndefined();
  });

  it("carries grant refusal repairs with their closed reason only", () => {
    expect(
      wireRepairOf({ repair: { id: "correct-storage-request", params: { reason: "accept" } } }),
    ).toEqual({ id: "correct-storage-request", params: { reason: "accept" } });
    expect(
      wireRepairOf({ repair: { id: "correct-storage-request", params: { reason: "other" } } }),
    ).toBeUndefined();
  });
});

function isRequestRecordStatement(text: string): boolean {
  return text.includes("karst.request_records") || /"karst"\."request_records"/i.test(text);
}

// ── native server-module fixtures ──
// Route tables that name the full v1 surface require every export to exist as a
// function at load time. `served` is the only version-visible difference on the wire.
function serverModule(served: string): string {
  return `export function readFn(args) { return { echo: args.n, served: ${JSON.stringify(served)} }; }
export async function drainFn(args) {
  const hold = args && typeof args.holdMs === "number" ? args.holdMs : 0;
  if (hold > 0) await new Promise((resolve) => setTimeout(resolve, hold));
  return { served: ${JSON.stringify(served)}, drained: true };
}
export function crashFn() { throw new Error("secret-detail"); }`;
}

const MODULE_V1 = serverModule("v1");
const MODULE_V2 = serverModule("v2");

const sig = (name: string, effects: Signature["effects"] = []): Signature => ({ name, effects });
/** An asset whose contentId disagrees with its bytes: preview admission refuses it as KST_PREVIEW_ARTIFACT_INVALID. */
const BAD_ASSET = {
  path: "index.html",
  contentType: "text/html" as const,
  bytesBase64: "",
  contentId: `b3:${"0".repeat(32)}` as const,
};

function routeV1(): RouteEntry[] {
  return [
    {
      path: "readFn",
      handler: { kind: "module", module: "module.js", export: "readFn", id: "readFn" },
      envelope: sig("readFn"),
      ...nativeModuleProjection(["args"]),
    },
    {
      path: "drainFn",
      handler: { kind: "module", module: "module.js", export: "drainFn", id: "drainFn" },
      envelope: sig("drainFn"),
      ...nativeModuleProjection(["args"]),
    },
    // uncoded module crash — its raw message must never reach the response body
    {
      path: "crashFn",
      handler: { kind: "module", module: "module.js", export: "crashFn", id: "crashFn" },
      envelope: sig("crashFn"),
      ...nativeModuleProjection(),
    },
  ];
}

function artifact(
  v: string,
  routes: RouteEntry[],
  moduleSource: string,
  entities?: readonly EntityStatement[],
): VersionArtifact {
  return {
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes,
    ...nativeModuleFields(
      moduleSource,
      routes.flatMap((route) => (route.handler.kind === "module" ? [route.handler.export] : [])),
      "module.js",
      entities ?? [],
    ),
    nfProto: new Uint8Array([1, 2, 3]),
    ...(entities !== undefined ? { entities } : {}),
  };
}

interface Harness {
  host: ServerHost;
  port: number;
  writes: Array<{ entity: string; op: string; values: Record<string, unknown> }>;
  recorded: Array<{ text: string; values: readonly unknown[] }>;
  releaseGate: () => void;
}

let root: string;
let store: FsArtifactStore;
const openHosts: ServerHost[] = [];
const openDatabases: PostgresTestDatabase[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "svh-e2e-"));
  store = new FsArtifactStore(root);
});

afterEach(async () => {
  for (const h of openHosts.splice(0)) await h.close();
  for (const database of openDatabases.splice(0)) await database.close();
  await rm(root, { recursive: true, force: true });
});

async function makeHost(
  overrides: Partial<HostConfig> & { readonly testPgClient?: PgClient } = {},
): Promise<Harness> {
  const harness = await createHost(overrides);
  openHosts.push(harness.host);
  return harness;
}

/** A listening host the caller owns; `artifactRoot` defaults to this case's root. */
async function createHost(
  overrides: Partial<HostConfig> & { readonly testPgClient?: PgClient } = {},
): Promise<Harness> {
  const writes: Harness["writes"] = [];
  const recorded: Harness["recorded"] = [];
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((r) => (releaseGate = r));

  const pgClient: PgClient = {
    async query(text, values) {
      recorded.push({ text, values: values ?? [] });
      return { rows: [] };
    },
  };
  const { testPgClient, ...hostOverrides } = overrides;
  const effectivePgClient = testPgClient ?? pgClient;

  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: TOKEN,
    budgets: { allocPerRequest: 0, residueDeadlineMs: 2000 },
    runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    applicationDatabasePort:
      hostOverrides.applicationDatabasePort ?? applicationDatabasePortForClient(effectivePgClient),
    ctxCaps: { gate: () => gate },
    ...hostOverrides,
  });
  try {
    await host.listen();
  } catch (error) {
    await host.close();
    throw error;
  }
  return { host, port: host.port(), writes, recorded, releaseGate };
}

interface Resp {
  status: number;
  body: any;
}

async function post(
  port: number,
  path: string,
  args: unknown,
  token: string | null = TOKEN,
): Promise<Resp> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
}

async function postRaw(
  port: number,
  path: string,
  body: string | Uint8Array,
  token: string | null = TOKEN,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<Resp> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...extraHeaders,
  };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers,
    body: body as never,
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
}

describe("ServerHost ingress e2e", () => {
  // Read-only requests against the unchanged v1 surface share one host and Worker.
  describe("read-only v1 surface (one shared host)", () => {
    let sharedRoot: string;
    let shared: Harness;
    beforeAll(async () => {
      sharedRoot = await mkdtemp(join(tmpdir(), "svh-e2e-shared-"));
      await new FsArtifactStore(sharedRoot).publish(artifact("v1", routeV1(), MODULE_V1));
      shared = await createHost({ artifactRoot: sharedRoot });
      await shared.host.activate("v1");
    });
    afterAll(async () => {
      await shared?.host.close();
      if (sharedRoot !== undefined) await rm(sharedRoot, { recursive: true, force: true });
    });

    it("serves a JSON request at the exact 8 MiB transport limit", async () => {
      const h = shared;
      const prefix = JSON.stringify({ n: 42 });
      const body = prefix + " ".repeat(TRANSPORT_BODY_LIMIT - Buffer.byteLength(prefix));

      const r = await postRaw(h.port, "/readFn", body);

      expect(Buffer.byteLength(body)).toBe(TRANSPORT_BODY_LIMIT);
      expect(r).toEqual({ status: 200, body: { ok: true, value: { echo: 42, served: "v1" } } });
    });

    it("rejects an HTTP JSON request over 8 MiB as 413 KST_REQUEST_BODY_TOO_LARGE with its typed repair", async () => {
      const h = shared;
      const body = JSON.stringify({ n: 42, padding: "x".repeat(TRANSPORT_BODY_LIMIT) });

      const r = await postRaw(h.port, "/readFn", body);

      expect(Buffer.byteLength(body)).toBeGreaterThan(TRANSPORT_BODY_LIMIT);
      expect(r.status).toBe(413);
      expect(r.body).toMatchObject({
        ok: false,
        code: "KST_REQUEST_BODY_TOO_LARGE",
        fault: "user",
        repair: { id: "reduce-request-size" },
      });
    });

    it("keeps malformed HTTP JSON on 400 KST_SERVER_ARGUMENTS_INVALID", async () => {
      const h = shared;

      const r = await postRaw(h.port, "/readFn", "{not-json");

      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({
        ok: false,
        code: "KST_SERVER_ARGUMENTS_INVALID",
        fault: "user",
        repair: { id: "fix-args", params: { issues: ["body: malformed JSON"] } },
      });
    });

    // `JSON.parse` admits both; the transport codec, which the request fingerprint hashes, does not.
    it.each([
      ["-0", '{"n":-0}'],
      ["an overflow to Infinity", '{"n":1e999}'],
    ])(
      "refuses a JSON body holding %s as 400 KST_SERVER_ARGUMENTS_INVALID user fault",
      async (_label, body) => {
        const r = await postRaw(shared.port, "/readFn", body);
        expect(r.status).toBe(400);
        expect(r.body).toMatchObject({
          ok: false,
          code: "KST_SERVER_ARGUMENTS_INVALID",
          fault: "user",
          repair: {
            id: "fix-args",
            params: { issues: [expect.stringMatching(/^body: args are not a transport value/u)] },
          },
        });
      },
    );

    it("unknown route → 404 + KST_SERVER_OPERATION_ROUTE_NOT_FOUND", async () => {
      const h = shared;

      const r = await post(h.port, "/nope", {});
      expect(r.status).toBe(404);
      expect(r.body).toMatchObject({
        ok: false,
        code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
        fault: "user",
        repair: {
          id: "fix-route",
          params: { available: expect.arrayContaining(["readFn", "drainFn"]) },
        },
      });
    });

    it("bad bearer → 401", async () => {
      const h = shared;

      const r = await post(h.port, "/readFn", { n: 1 }, "wrong-token");
      expect(r.status).toBe(401);
      expect(r.body.ok).toBe(false);
    });

    it("missing bearer → 401", async () => {
      const h = shared;

      const r = await post(h.port, "/readFn", { n: 1 }, null);
      expect(r.status).toBe(401);
    });

    it("read-path record carries a host-stamped requestId (record ⇄ request correlation)", async () => {
      const h = shared;

      const recordedBefore = h.recorded.length;
      const r = await post(h.port, "/readFn", { n: 1 });
      expect(r.status).toBe(200);

      const recordRow = h.recorded
        .slice(recordedBefore)
        .find((rec) => isRequestRecordStatement(rec.text));
      expect(recordRow).toBeDefined();
      const rid = recordRow!.values[REQUEST_RECORD_COLUMNS.indexOf("requestId")];
      expect(typeof rid).toBe("string");
      expect(rid).not.toBe("");
      expect(recordRow!.values[REQUEST_RECORD_COLUMNS.indexOf("route")]).toBe("readFn");
    });

    it("uncoded module crash → 500 + KST_UNCODED_INTERNAL_ERROR with a GENERIC message (no handler error text)", async () => {
      const h = shared;

      const recordedBefore = h.recorded.length;
      const r = await post(h.port, "/crashFn", {});
      expect(r.status).toBe(500);
      // KST_UNCODED_INTERNAL_ERROR = uncoded internal fault (migrated 2026-07-06 off the KST_VERSION_NOT_FOUND borrow).
      expect(r.body).toMatchObject({
        ok: false,
        code: "KST_UNCODED_INTERNAL_ERROR",
        fault: "system",
      });
      expect(JSON.stringify(r.body)).not.toContain("secret-detail");
      // crash is still recorded, as an abort
      const abortRow = h.recorded
        .slice(recordedBefore)
        .find((rec) => rec.values.includes("aborted:KST_UNCODED_INTERNAL_ERROR"));
      expect(abortRow).toBeDefined();
    });
  });

  it("interpreted: the record's route invokes the admitted worker entry", async () => {
    const h = await makeHost();
    const linked = await nfArtifact({
      v: "linked-host",
      tenantId: TENANT,
      source: `"use server";
export function dark(args) { return args.value + 1; }
`,
    });
    const route = interpretedRouteOf(linked, "dark");
    const releaseImageId = await store.publish(linked);
    const activation = vi.spyOn(ModuleExecutor.prototype, "prepareVersion");
    const invoke = vi.spyOn(ModuleExecutor.prototype, "invokeLinked");
    try {
      await h.host.activate(linked.v);

      const call = activation.mock.calls.find((args) => args[4] === linked.v);
      expect(call?.[0]).toBe(releaseImageId);
      expect(call?.[5]?.recordId).toBe(linked.serverRecordId);
      const selected = call?.[6];
      expect(isAdmittedSelectedArtifact(selected)).toBe(true);
      if (!isAdmittedSelectedArtifact(selected)) {
        throw new Error("host did not pass the admitted selected image");
      }
      expect(selected.releaseImageId).toBe(releaseImageId);
      expect(selected.artifact.serverRecordId).toBe(linked.serverRecordId);
      const current = h.host.currentVersionArtifact();
      expect(current?.serverRecordId).toBe(linked.serverRecordId);
      expect(current?.routes).toContainEqual(route);
      const routed = await post(h.port, "/app/linked.tsx/dark", { value: 1 });
      expect(routed).toEqual({ status: 200, body: { ok: true, value: 2 } });
      expect(invoke.mock.calls.some((args) => args[1] === route.handler.id)).toBe(true);
      const record = h.recorded.find((entry) => entry.values[7] === "ok");
      expect(record).toBeDefined();
      const meters = JSON.parse(record!.values[5] as string) as {
        fuelUsed: number;
        allocUnits: number;
      };
      expect(meters.fuelUsed).toBeGreaterThan(0);
      expect(meters.allocUnits).toBeGreaterThanOrEqual(0);
    } finally {
      activation.mockRestore();
      invoke.mockRestore();
    }
  });

  it("interpreted: a server successor whose basis is not the running record refuses KST_SERVER_SUCCESSOR_BASIS_MISMATCH", async () => {
    const dark = (increment: number) => `"use server";
export function dark(args) { return args.value + ${increment}; }
`;
    const first = await nfArtifact({ v: "successor-a", tenantId: TENANT, source: dark(1) });
    const second = await nfArtifact({ v: "successor-b", tenantId: TENANT, source: dark(2) });
    const firstRecord = first.serverRecordId!;
    const secondRecord = second.serverRecordId!;
    expect(secondRecord).not.toBe(firstRecord);
    await store.publish(first);
    await store.publish(second);
    const prepared = await store.getImage(TENANT, second.v);
    const successor = (basis: string | null): Uint8Array =>
      encodeIssuedServerSuccessor({
        recordId: secondRecord,
        basis,
        binding: {
          kind: "server",
          sourceReleaseImageId: prepared.releaseImageId,
          acceptedSelector: {
            acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            acceptedRecordId: `aprr3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          },
        },
      });

    // No image is running: the host's record is null.
    const idle = await makeHost();
    await expect(
      idle.host.activate(second.v, prepared, successor(firstRecord)),
    ).rejects.toMatchObject({
      code: "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
      reason: "application",
      repair: { params: { reason: "application", basis: firstRecord, runningRecordId: null } },
    });
    expect(idle.host.currentVersionArtifact()).toBeNull();

    const h = await makeHost();
    await h.host.activate(first.v);
    const runningImage = h.host.currentVersionArtifact();
    for (const basis of [null, secondRecord]) {
      await expect(h.host.activate(second.v, prepared, successor(basis))).rejects.toMatchObject({
        code: "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
        reason: "application",
        repair: { params: { reason: "application", basis, runningRecordId: firstRecord } },
      });
      expect(h.host.currentVersionArtifact()).toBe(runningImage);
      expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
        status: 200,
        body: { ok: true, value: 2 },
      });
    }

    // The running record as basis admits the same successor.
    await h.host.activate(second.v, prepared, successor(firstRecord));
    expect(h.host.currentVersionArtifact()?.serverRecordId).toBe(secondRecord);
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 3 },
    });
  });

  it("interpreted: a server successor naming another image, binding or record refuses KST_EXECUTION_UNIT_UNDECODABLE before anything is held", async () => {
    const dark = (increment: number) => `"use server";
export function dark(args) { return args.value + ${increment}; }
`;
    const first = await nfArtifact({ v: "binding-a", tenantId: TENANT, source: dark(1) });
    const second = await nfArtifact({ v: "binding-b", tenantId: TENANT, source: dark(2) });
    const firstRecord = first.serverRecordId!;
    const secondRecord = second.serverRecordId!;
    await store.publish(first);
    await store.publish(second);
    const firstImage = await store.getImage(TENANT, first.v);
    const prepared = await store.getImage(TENANT, second.v);
    const selector = {
      acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      acceptedRecordId: `aprr3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    };
    type Binding = Parameters<typeof encodeIssuedServerSuccessor>[0]["binding"];
    const successor = (recordId: string, binding: Partial<Binding> = {}): Uint8Array =>
      encodeIssuedServerSuccessor({
        recordId,
        basis: firstRecord,
        binding: {
          kind: "server",
          sourceReleaseImageId: prepared.releaseImageId,
          acceptedSelector: selector,
          ...binding,
        },
      });
    const h = await makeHost();
    await h.host.activate(first.v);
    const runningImage = h.host.currentVersionArtifact();
    const put = vi.spyOn(InterpretedUnitStore.prototype, "put");
    try {
      const refusals: readonly (readonly [Uint8Array, string])[] = [
        [
          successor(secondRecord, { sourceReleaseImageId: firstImage.releaseImageId }),
          "binding.sourceReleaseImageId",
        ],
        [
          successor(secondRecord, {
            program: {
              programRevisionId: `mpr1_b3:${"3".repeat(32)}`,
              activationId: "00000000-0000-4000-8000-000000000000",
              querySources: [],
            },
          }),
          "binding.program",
        ],
        [successor(firstRecord), "record.id"],
      ];
      for (const [bytes, field] of refusals) {
        await expect(h.host.activate(second.v, prepared, bytes)).rejects.toMatchObject({
          code: "KST_EXECUTION_UNIT_UNDECODABLE",
          fault: "system",
          reason: "malformed",
          field,
          repair: { id: "report-system-fault", params: { reason: "malformed", field } },
        });
        expect(h.host.currentVersionArtifact()).toBe(runningImage);
      }
      // The comparison precedes the basis check: a message for another image with a wrong basis
      // is refused for its binding, not as a predecessor mismatch.
      const misplaced = encodeIssuedServerSuccessor({
        recordId: secondRecord,
        basis: null,
        binding: {
          kind: "server",
          sourceReleaseImageId: firstImage.releaseImageId,
          acceptedSelector: selector,
        },
      });
      await expect(h.host.activate(second.v, prepared, misplaced)).rejects.toMatchObject({
        code: "KST_EXECUTION_UNIT_UNDECODABLE",
        field: "binding.sourceReleaseImageId",
      });
      expect(put).not.toHaveBeenCalled();
    } finally {
      put.mockRestore();
    }
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 2 },
    });
    await h.host.activate(second.v, prepared, successor(secondRecord));
    expect(h.host.currentVersionArtifact()?.serverRecordId).toBe(secondRecord);
  });

  it("interpreted: an activation updates the running interpreter instance in place and its receipt says so", async () => {
    // The result is base + calls * 10 + value: allocation-free under the host's request ceiling.
    const dark = (base: number) => `"use server";
let calls = 0;
export function dark(args) { calls += 1; return ${base} + calls * 10 + args.value; }
`;
    const first = await nfArtifact({ v: "in-place-a", tenantId: TENANT, source: dark(100) });
    const second = await nfArtifact({ v: "in-place-b", tenantId: TENANT, source: dark(200) });
    await store.publish(first);
    await store.publish(second);
    const h = await makeHost();
    const opened = await h.host.activate(first.v);
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 111 },
    });
    const receipt = await h.host.activate(second.v);
    if (opened.execution.kind === "none") throw new Error("no interpreted generation");
    expect(receipt.execution).toMatchObject({
      kind: "updated",
      instanceId: opened.execution.instanceId,
      interpreterInstanceId: opened.execution.interpreterInstanceId,
    });
    expect(receipt.execution).not.toHaveProperty("stateReset");
    // The entry's declaration changed and re-evaluated; `calls` kept its cell and value.
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 2 })).toEqual({
      status: 200,
      body: { ok: true, value: 222 },
    });
  });

  it("interpreted: warming a changed record never mutates the running instance; its activation reports the reset", async () => {
    // The result is base + calls * 10 + value: allocation-free under the host's request ceiling.
    const dark = (base: number) => `"use server";
let calls = 0;
export function dark(args) { calls += 1; return ${base} + calls * 10 + args.value; }
`;
    const first = await nfArtifact({ v: "warm-a", tenantId: TENANT, source: dark(100) });
    const second = await nfArtifact({ v: "warm-b", tenantId: TENANT, source: dark(200) });
    await store.publish(first);
    await store.publish(second);
    const h = await makeHost();
    await h.host.activate(first.v);
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 111 },
    });
    await h.host.warmVersion(second.v);
    // Preparing a candidate never mutates the running instance.
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 2 })).toEqual({
      status: 200,
      body: { ok: true, value: 122 },
    });
    const receipt = await h.host.activate(second.v);
    expect(receipt.execution).toMatchObject({
      kind: "created",
      stateReset: {
        code: "KST_SERVER_STATE_RESET",
        reason: "warmed-generation",
        repair: { id: "accept-server-state-reset", params: { reason: "warmed-generation" } },
      },
    });
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 3 })).toEqual({
      status: 200,
      body: { ok: true, value: 213 },
    });
  });

  it("interpreted: an image whose record is neither held nor issued refuses KST_HISTORY_INTEGRITY_FAILED missing-closure", async () => {
    const linked = await nfArtifact({
      v: "unissued",
      tenantId: TENANT,
      source: `"use server";
export function dark(args) { return args.value + 1; }
`,
    });
    const issued = linked.serverRecordId!;
    const unissued = `${issued.slice(0, -1)}${issued.endsWith("0") ? "1" : "0"}`;
    expect(issuedServerRecordOf(unissued)).toBeUndefined();
    await store.publish({ ...linked, serverRecordId: unissued });
    const h = await makeHost();

    await expect(h.host.activate(linked.v)).rejects.toMatchObject({
      code: "KST_HISTORY_INTEGRITY_FAILED",
      reason: "missing-closure",
      recordId: unissued,
      unitId: null,
    });
    expect(h.host.currentVersionArtifact()).toBeNull();
  });

  it("interpreted: warming a version this process never issued loads its stored successor once, else refuses", async () => {
    const dark = (increment: number) => `"use server";
export function dark(args) { return args.value + ${increment}; }
`;
    const first = await nfArtifact({ v: "stored-a", tenantId: TENANT, source: dark(1) });
    const second = await nfArtifact({ v: "stored-b", tenantId: TENANT, source: dark(2) });
    const absent = await nfArtifact({ v: "stored-c", tenantId: TENANT, source: dark(3) });
    const tampered = await nfArtifact({ v: "stored-d", tenantId: TENANT, source: dark(4) });
    for (const image of [first, second, absent, tampered]) await store.publish(image);
    const storeSuccessor = async (
      image: VersionArtifact,
      edit?: (message: any) => void,
    ): Promise<void> => {
      const prepared = await store.getImage(TENANT, image.v);
      let bytes = encodeIssuedServerSuccessor({
        recordId: image.serverRecordId!,
        basis: null,
        binding: {
          kind: "server",
          sourceReleaseImageId: prepared.releaseImageId,
          acceptedSelector: {
            acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            acceptedRecordId: `aprr3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          },
        },
      });
      if (edit !== undefined) {
        const message = JSON.parse(new TextDecoder().decode(bytes));
        edit(message);
        bytes = new TextEncoder().encode(JSON.stringify(message));
      }
      await writeFile(join(root, TENANT, image.v, "server-successor.json"), bytes);
    };
    await storeSuccessor(second);
    await storeSuccessor(tampered, (message) => {
      message.units[0].bytes.surprise = true;
    });
    const h = await makeHost();
    await h.host.activate(first.v);
    // The issuer's registry is bounded; filling it drops every record this process prepared, as in
    // a host process that never issued them (a tenant host).
    for (let index = 0; index < 64; index += 1) {
      retainIssuedServerRecord({
        id: `b3:${index.toString(16).padStart(64, "0")}`,
      } as IssuedServerRecord);
    }
    for (const image of [second, absent, tampered])
      expect(issuedServerRecordOf(image.serverRecordId!)).toBeUndefined();

    await h.host.warmVersion(second.v);
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 2 },
    });
    await h.host.activate(second.v);
    expect(h.host.currentVersionArtifact()?.serverRecordId).toBe(second.serverRecordId);
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 3 },
    });

    // No stored successor: KST_HISTORY_INTEGRITY_FAILED names the record. A stored unit that is not its id: KST_EXECUTION_UNIT_UNDECODABLE.
    await expect(h.host.warmVersion(absent.v)).rejects.toMatchObject({
      code: "KST_HISTORY_INTEGRITY_FAILED",
      reason: "missing-closure",
      recordId: absent.serverRecordId,
      unitId: null,
    });
    await expect(h.host.warmVersion(tampered.v)).rejects.toMatchObject({
      code: "KST_EXECUTION_UNIT_UNDECODABLE",
      reason: "id-mismatch",
      field: "units[0].id",
    });
    expect(await post(h.port, "/app/linked.tsx/dark", { value: 1 })).toEqual({
      status: 200,
      body: { ok: true, value: 3 },
    });
  });

  it("read-path record failure → 500 + KST_REQUEST_RECORD_WRITE_FAILED, no raw pg text in the body", async () => {
    const failingPg: PgClient = {
      async query(text) {
        if (isRequestRecordStatement(text)) {
          throw new Error("pg-raw-failure-detail: connection lost to 10.0.0.7");
        }
        return { rows: [] };
      },
    };
    const h = await makeHost({ testPgClient: failingPg });
    await store.publish(artifact("v1", routeV1(), MODULE_V1));
    await h.host.activate("v1");

    const r = await post(h.port, "/readFn", { n: 1 });
    expect(r.status).toBe(500);
    expect(r.body).toMatchObject({
      ok: false,
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      fault: "system",
    });
    // the raw substrate error text never rides the response
    expect(JSON.stringify(r.body)).not.toContain("pg-raw-failure-detail");
    expect(JSON.stringify(r.body)).not.toContain("10.0.0.7");
  });

  it("warmVersion joins the live-pin set without flipping serving; admission refuse-closed", async () => {
    const h = await makeHost();
    await store.publish(artifact("v1", routeV1(), MODULE_V1));
    await h.host.activate("v1");
    await store.publish(artifact("v2", routeV1(), MODULE_V2));

    await h.host.warmVersion("v2");
    // Serving unchanged: tenant traffic still lands on v1.
    const r = await post(h.port, "/readFn", { n: 7 });
    expect(r.status).toBe(200);
    expect(r.body.value.served).toBe("v1"); // v2 is warm but NOT serving
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: ["v2"], policy: [] });

    // Refuse-closed: an inadmissible artifact (an asset content id mismatch,
    // KST_PREVIEW_ARTIFACT_INVALID) never enters the set — same admission gate as activate().
    await store.publish({ ...artifact("v3", routeV1(), MODULE_V1), assets: [BAD_ASSET] });
    await expect(h.host.warmVersion("v3")).rejects.toMatchObject({
      code: "KST_PREVIEW_ARTIFACT_INVALID",
    });
    expect(h.host.livePinSet().draining).not.toContain("v3");
  });

  // Stateful module for the instance-reuse fixtures: module-level counter.
  const STATEFUL_MODULE = `let n = 0;
export function bumpFn() { n += 1; return { n: n }; }`;
  const statefulRoutes = (): RouteEntry[] => [
    {
      path: "bumpFn",
      handler: { kind: "module", module: "module.js", export: "bumpFn", id: "bumpFn" },
      envelope: sig("bumpFn"),
      ...nativeModuleProjection(),
    },
  ];

  it("warmVersion of a LIVE version reuses its instance — module state survives", async () => {
    const h = await makeHost();
    await store.publish(artifact("s1", statefulRoutes(), STATEFUL_MODULE));
    await h.host.activate("s1");

    const first = await post(h.port, "/bumpFn", {});
    expect(first.body.value.n).toBe(1);
    await h.host.warmVersion("s1"); // must NOT replace the module instance
    const second = await post(h.port, "/bumpFn", {});
    expect(second.body.value.n).toBe(2); // was resetting to 1
  });

  it("re-activating a draining version reuses its instance until retirement", async () => {
    const h = await makeHost();
    await store.publish(artifact("s1", statefulRoutes(), STATEFUL_MODULE));
    await store.publish(artifact("s2", statefulRoutes(), STATEFUL_MODULE));
    await h.host.activate("s1");
    expect((await post(h.port, "/bumpFn", {})).body.value.n).toBe(1);

    // Hold s1 so the swap cannot retire it, swap away, then roll back to it.
    await h.host.applyPinPolicy(["s1"]);
    await h.host.activate("s2");
    await h.host.activate("s1"); // roll back — same instance, state preserved
    expect((await post(h.port, "/bumpFn", {})).body.value.n).toBe(2);
  });

  it("applyPinPolicy is transactional: refusal rolls back freshly-warmed members", async () => {
    const h = await makeHost();
    await store.publish(artifact("v1", routeV1(), MODULE_V1));
    await h.host.activate("v1");
    await store.publish(artifact("v2", routeV1(), MODULE_V2));
    // vBad is inadmissible (an asset content id mismatch → KST_PREVIEW_ARTIFACT_INVALID).
    await store.publish({ ...artifact("vBad", routeV1(), MODULE_V1), assets: [BAD_ASSET] });

    await h.host.applyPinPolicy(["v2"]); // happy path
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });

    // v2 (good, already held) + vBad (fails admission mid-apply) → whole apply
    // refuses; prior holds stand; nothing new stays resident.
    await expect(h.host.applyPinPolicy(["v2", "vBad"])).rejects.toMatchObject({
      code: "KST_PREVIEW_ARTIFACT_INVALID",
    });
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });

    // Clearing the policy releases the hold and the set collapses to current.
    await h.host.applyPinPolicy([]);
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: [] });
  });
});

// A successor's shape commit runs beside its server execution's preparation (the project-service
// child passes the commit as `publishAfter`): a new Worker loads while the commit runs, and
// publication waits for it.
describe("activateAdmitted with a publication precondition", () => {
  /** Admit v2 (a new Worker) behind v1 and start its activation behind a held precondition. */
  async function startHeldSuccessor() {
    // A taken spare's generation lies under `module-executor-spare/`, not the image's directory.
    const h = await makeHost({ spareWorker: false });
    await store.publish(artifact("v1", routeV1(), MODULE_V1));
    await store.publish(artifact("v2", routeV1(), MODULE_V2));
    await h.host.activate("v1");
    const prepared = await store.getImage(TENANT, "v2");
    const admitted = await h.host.admit("v2", prepared);
    let installed!: () => void;
    const workerInstalled = new Promise<void>((resolve) => (installed = resolve));
    const spans: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: () => undefined,
      span: (name: string) => {
        if (name.startsWith("server-host.worker-install.")) spans.push(name);
      },
      mark: (name: string, fields?: { readonly imageId?: unknown }) => {
        if (name === "server-host.worker-install" && fields?.imageId === prepared.releaseImageId)
          installed();
      },
    };
    let commit!: () => void;
    let refuse!: (error: Error) => void;
    const precondition = new Promise<void>((resolve, reject) => {
      commit = resolve;
      refuse = reject;
    });
    const activation = h.host.activateAdmitted(admitted, precondition);
    void activation.catch(() => undefined);
    // The Worker is ready before the precondition settles, and v1 still serves.
    await workerInstalled;
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v1");
    const generations = join(root, TENANT, prepared.releaseImageId, "module-executor");
    expect(await readdir(generations)).toHaveLength(1);
    return { h, activation, commit, refuse, generations, spans };
  }

  afterEach(() => {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  });

  it("publishes once, after the precondition resolves", async () => {
    const { h, activation, commit, spans } = await startHeldSuccessor();
    expect(h.host.currentActivationReceipt()?.versionId).toBe("v1");
    expect(spans).toEqual([]);
    commit();
    const receipt = await activation;
    // The install reports its wait on the precondition, then its publication.
    expect(spans).toEqual([
      "server-host.worker-install.shape-commit-wait",
      "server-host.worker-install.publish",
    ]);
    expect(receipt).toMatchObject({ versionId: "v2", execution: { kind: "created" } });
    expect(h.host.currentActivationReceipt()).toBe(receipt);
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v2");
  });

  it("a rejected precondition terminates the prepared Worker and publishes nothing", async () => {
    const { h, activation, refuse, generations } = await startHeldSuccessor();
    const before = h.host.currentActivationReceipt();
    const ddl = new Error("shape commit failed");
    refuse(ddl);
    await expect(activation).rejects.toBe(ddl);
    expect(h.host.currentActivationReceipt()).toBe(before);
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: [] });
    expect(await readdir(generations)).toEqual([]);
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v1");
    // Nothing of the discarded preparation is held: the same image activates afterwards.
    const retried = await h.host.activateAdmitted(
      await h.host.admit("v2", await store.getImage(TENANT, "v2")),
    );
    expect(retried).toMatchObject({ versionId: "v2", execution: { kind: "created" } });
  });
});

describe("early preparation of a successor (handoff (a))", () => {
  const counted: string[] = [];
  beforeEach(() => {
    counted.length = 0;
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
  });
  afterEach(() => {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  });

  const early = () => counted.filter((name) => name.startsWith("server-host.early."));

  /** The channel proof the issuer sends for `v`'s image, with `pins`. */
  function proofFor(
    prepared: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    pins: { programId: string; activationId: string } | null = null,
  ) {
    return acceptProductionHostChannelSuccessor({
      activationInput: {
        tenantId: TENANT,
        moduleId: prepared.artifact.v,
        shapes: [],
        acceptedSelector: {
          head: { sessionId: "s", walEpoch: "e", seq: 2, projectId: `npr2_b3:${"1".repeat(32)}` },
          acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${"3".repeat(32)}`,
        },
      },
      activationDigest: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      artifactPins: pins,
      launch: TEST_PRODUCTION_HOST_LAUNCH,
      publication: {
        publicationRef: `pp1_b3:${"5".repeat(32)}`,
        publicationDigest: `b3:${"6".repeat(32)}`,
        releaseImageId: prepared.releaseImageId,
      },
    });
  }

  /** The module-executor tree of `imageId`, generation directory names normalized. */
  async function generationTree(imageId: string): Promise<string[]> {
    const base = join(root, TENANT, imageId, "module-executor");
    const entries = (await readdir(base, { recursive: true })).map(String).sort();
    const generations = (await readdir(base)).sort();
    return entries.map((entry) =>
      generations.reduce((path, name, index) => path.replace(name, `<g${index}>`), entry),
    );
  }

  async function servingV1() {
    // A taken spare's generation lies under `module-executor-spare/`, not the image's directory.
    const h = await makeHost({ spareWorker: false });
    await store.publish(artifact("v1", routeV1(), MODULE_V1));
    await store.publish(artifact("v2", routeV1(), MODULE_V2));
    await h.host.activate("v1");
    return { h, prepared: await store.getImage(TENANT, "v2") };
  }

  async function activateSuccessor(
    h: Harness,
    prepared: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    preparation?: Awaited<ReturnType<ServerHost["prepareEarly"]>>,
    pins: { programId: string; activationId: string } | null = null,
    serverSuccessor?: Uint8Array,
  ) {
    const admitted = await h.host.admitVerifiedRuntimeSuccessor(
      {
        proof: proofFor(prepared, pins),
        preparedImage: prepared,
        ...(serverSuccessor === undefined ? {} : { serverSuccessor }),
      },
      preparation,
    );
    return h.host.activateAdmitted(admitted, Promise.resolve());
  }

  it("prepares without serving and activates exactly as the late path does", async () => {
    const late = await servingV1();
    const lateReceipt = await activateSuccessor(late.h, late.prepared);
    const lateTree = await generationTree(late.prepared.releaseImageId);
    const lateResponse = (await post(late.h.port, "/readFn", { n: 7 })).body;
    openHosts.splice(openHosts.indexOf(late.h.host), 1);
    await late.h.host.close();
    expect(early()).toEqual([]);

    const { h, prepared } = await servingV1();
    const preparation = await h.host.prepareEarly(prepared, undefined);
    expect(preparation.execution).toBeDefined();
    expect(early()).toEqual(["server-host.early.prepared"]);
    // Prepared, nothing of v2 serves or is published.
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v1");
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: [] });
    const receipt = await activateSuccessor(h, prepared, preparation);
    // The child's discard after a successful activation leaves a taken generation alone.
    await preparation.discard("unused");
    expect(early()).toEqual(["server-host.early.prepared", "server-host.early.adopted"]);
    // Each host names its own incarnation, and its server-side values are its own.
    const { hostIncarnation: _late, serverSide: _lateSide, ...lateRest } = lateReceipt;
    const { hostIncarnation: _early, serverSide: _earlySide, ...rest } = receipt;
    expect(rest).toEqual(lateRest);
    expect(await generationTree(prepared.releaseImageId)).toEqual(lateTree);
    expect((await post(h.port, "/readFn", { n: 7 })).body).toEqual(lateResponse);
  });

  it("discards the preparation when the proof's pins differ, and activates late", async () => {
    const { h, prepared } = await servingV1();
    const preparation = await h.host.prepareEarly(prepared, undefined);
    const receipt = await activateSuccessor(h, prepared, preparation, {
      programId: "p",
      activationId: "a",
    });
    expect(receipt).toMatchObject({ versionId: "v2", execution: { kind: "created" } });
    expect(early()).toEqual(["server-host.early.prepared", "server-host.early.discarded.pins"]);
    expect(
      await readdir(join(root, TENANT, prepared.releaseImageId, "module-executor")),
    ).toHaveLength(1);
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v2");
  });

  it("discards the preparation when the predecessor changed before the proof", async () => {
    const { h, prepared } = await servingV1();
    await store.publish(artifact("v3", routeV1(), serverModule("v3")));
    const preparation = await h.host.prepareEarly(prepared, undefined);
    await h.host.activate("v3");
    const receipt = await activateSuccessor(h, prepared, preparation);
    expect(receipt).toMatchObject({ versionId: "v2", execution: { kind: "created" } });
    expect(early()).toEqual([
      "server-host.early.prepared",
      "server-host.early.discarded.predecessor",
    ]);
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v2");
  });

  it("a discarded preparation leaves no Worker, generation or serving entry", async () => {
    const { h, prepared } = await servingV1();
    const before = h.host.currentActivationReceipt();
    const preparation = await h.host.prepareEarly(prepared, undefined);
    const generations = join(root, TENANT, prepared.releaseImageId, "module-executor");
    expect(await readdir(generations)).toHaveLength(1);
    await preparation.discard("refused");
    expect(early()).toEqual(["server-host.early.prepared", "server-host.early.discarded.refused"]);
    expect(await readdir(generations)).toEqual([]);
    expect(h.host.currentActivationReceipt()).toBe(before);
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: [] });
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v1");
    // Nothing of it is held: the same image activates late afterwards.
    await expect(activateSuccessor(h, prepared)).resolves.toMatchObject({ versionId: "v2" });
  });

  describe("interpreted records", () => {
    // The result is base + calls * 10 + value: `calls` is the instance's state.
    const dark = (base: number) => `"use server";
let calls = 0;
export function dark(args) { calls += 1; return ${base} + calls * 10 + args.value; }
`;
    let ordinal = 0;
    async function interpretedPair() {
      ordinal += 1;
      const first = await nfArtifact({
        v: `early-a${ordinal}`,
        tenantId: TENANT,
        source: dark(100),
      });
      const second = await nfArtifact({
        v: `early-b${ordinal}`,
        tenantId: TENANT,
        source: dark(200),
      });
      await store.publish(first);
      await store.publish(second);
      const prepared = await store.getImage(TENANT, second.v);
      const issued = issuedServerRecordOf(second.serverRecordId!)!;
      return {
        first,
        second,
        prepared,
        // What the child reads from the candidate's staged server data.
        record: {
          id: issued.id,
          record: issued.record,
          units: issuedUnitValuesOf(issued),
        },
        // The successor message the issuer sends against the running record.
        successor: encodeIssuedServerSuccessor({
          recordId: second.serverRecordId!,
          basis: first.serverRecordId!,
          binding: {
            kind: "server",
            sourceReleaseImageId: prepared.releaseImageId,
            acceptedSelector: {
              acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
              acceptedRecordId: `aprr3_b3:${"3".repeat(32)}`,
            },
          },
        }),
      };
    }
    /** The host's interpreted unit store, captured from its first `hold`. */
    const holding = () => vi.spyOn(InterpretedUnitStore.prototype, "hold");

    it("an early in-place update holds its record without moving latest() or the running record, and applies as the late one does", async () => {
      const run = async (early: boolean) => {
        const pair = await interpretedPair();
        const h = await makeHost();
        await h.host.activate(pair.first.v);
        expect((await post(h.port, "/app/linked.tsx/dark", { value: 1 })).body.value).toBe(111);
        const before = h.host.currentActivationReceipt();
        const hold = holding();
        let preparation: Awaited<ReturnType<ServerHost["prepareEarly"]>> | undefined;
        try {
          if (early) {
            preparation = await h.host.prepareEarly(pair.prepared, undefined, pair.record);
            const units = hold.mock.contexts[0] as InterpretedUnitStore;
            expect(units.record(pair.second.serverRecordId!)).toBeDefined();
            expect(units.latest()).toBe(pair.first.serverRecordId);
            expect(h.host.currentActivationReceipt()).toBe(before);
            expect(h.host.currentVersionArtifact()?.serverRecordId).toBe(pair.first.serverRecordId);
          }
        } finally {
          hold.mockRestore();
        }
        // Prepared, nothing applied: the running record serves with its state.
        expect((await post(h.port, "/app/linked.tsx/dark", { value: 1 })).body.value).toBe(121);
        const receipt = await activateSuccessor(
          h,
          pair.prepared,
          preparation,
          null,
          pair.successor,
        );
        await preparation?.discard("unused");
        expect(h.host.currentVersionArtifact()?.serverRecordId).toBe(pair.second.serverRecordId);
        // The update kept `calls`: 200 + 3 * 10 + 2.
        expect((await post(h.port, "/app/linked.tsx/dark", { value: 2 })).body.value).toBe(232);
        if (before?.execution.kind === "none" || before === undefined)
          throw new Error("no interpreted generation");
        return { receipt, before };
      };
      const late = await run(false);
      expect(early()).toEqual([]);
      const adopted = await run(true);
      expect(early()).toEqual(["server-host.early.prepared", "server-host.early.adopted"]);
      for (const { receipt, before } of [late, adopted]) {
        if (before.execution.kind === "none") throw new Error("no interpreted generation");
        expect(receipt.execution).toEqual({
          kind: "updated",
          serverExecutionImageId: before.execution.serverExecutionImageId,
          instanceId: before.execution.instanceId,
          interpreterInstanceId: before.execution.interpreterInstanceId,
        });
      }
    });

    it("a discarded early update releases its held record and leaves the instance to update late", async () => {
      const pair = await interpretedPair();
      const h = await makeHost();
      await h.host.activate(pair.first.v);
      const hold = holding();
      let units: InterpretedUnitStore;
      let preparation: Awaited<ReturnType<ServerHost["prepareEarly"]>>;
      try {
        preparation = await h.host.prepareEarly(pair.prepared, undefined, pair.record);
        units = hold.mock.contexts[0] as InterpretedUnitStore;
      } finally {
        hold.mockRestore();
      }
      expect(units.record(pair.second.serverRecordId!)).toBeDefined();
      await preparation.discard("refused");
      expect(early()).toEqual([
        "server-host.early.prepared",
        "server-host.early.discarded.refused",
      ]);
      expect(units.record(pair.second.serverRecordId!)).toBeUndefined();
      expect(units.latest()).toBe(pair.first.serverRecordId);
      expect((await post(h.port, "/app/linked.tsx/dark", { value: 1 })).body.value).toBe(111);
      const receipt = await activateSuccessor(h, pair.prepared, undefined, null, pair.successor);
      expect(receipt.execution).toMatchObject({ kind: "updated" });
      expect((await post(h.port, "/app/linked.tsx/dark", { value: 2 })).body.value).toBe(222);
    });
  });

  it("a preparation its activation leaves unused (the image already live) ends at the discard after it", async () => {
    const { h, prepared } = await servingV1();
    const preparation = await h.host.prepareEarly(prepared, undefined);
    const generations = join(root, TENANT, prepared.releaseImageId, "module-executor");
    // The image goes live late before its proof arrives.
    await h.host.activate("v2");
    expect(await readdir(generations)).toHaveLength(2);
    await expect(activateSuccessor(h, prepared, preparation)).resolves.toMatchObject({
      versionId: "v2",
    });
    // The activation did not take the early generation; it is still held.
    expect(early()).toEqual(["server-host.early.prepared"]);
    expect(await readdir(generations)).toHaveLength(2);
    await preparation.discard("unused");
    expect(early()).toEqual(["server-host.early.prepared", "server-host.early.discarded.unused"]);
    expect(await readdir(generations)).toHaveLength(1);
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v2");
  });
});

describe("spare server Worker", () => {
  afterEach(() => {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  });

  it("a Node host keeps one by default, and the next new Worker boots on it", async () => {
    const counted: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
    const spare = () => counted.filter((name) => name.startsWith("server-host.spare."));
    const h = await makeHost();
    await store.publish(artifact("v1", routeV1(), MODULE_V1));
    await store.publish(artifact("v2", routeV1(), MODULE_V2));
    await h.host.activate("v1");
    await vi.waitFor(() => expect(spare()).toContain("server-host.spare.ready"), {
      timeout: 10_000,
    });
    await expect(h.host.activate("v2")).resolves.toMatchObject({
      versionId: "v2",
      execution: { kind: "created" },
    });
    expect(spare()).toEqual([
      "server-host.spare.booted",
      "server-host.spare.ready",
      "server-host.spare.taken.ready",
    ]);
    expect((await post(h.port, "/readFn", { n: 1 })).body.value.served).toBe("v2");
  });
});

describe("GET /health (pre-bearer liveness)", () => {
  it("answers 200 without a bearer, and reports serving version after activate", async () => {
    const h = await makeHost();
    await store.publish(artifact("v1", routeV1(), MODULE_V1));

    // no Authorization header — the liveness route predates the bearer frame.
    const before = await fetch(`http://127.0.0.1:${h.port}/health`);
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({ ok: true, tenantId: TENANT, serving: null });

    await h.host.activate("v1");
    const after = await fetch(`http://127.0.0.1:${h.port}/health`);
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({ ok: true, tenantId: TENANT, serving: "v1" });
  });
});

// ── [pin] stage wiring + the platform/pin-policy mount. The mount rides the /push platform perimeter
// (x-api-key) and is gated `pinPolicyEnabled` (default OFF — flag-off
// serving is byte-identical to unpinned hosts). Tenant requests are
// resolved policy → default at [pin]; provenance rides every record.
describe("pin-policy mount + [pin] resolution", () => {
  // Two versions distinguishable on the wire. Record correlation is the latest
  // host-appended request_records row for `/who` (posts are sequential).
  const pinModule = (v: string): string =>
    `export function who() { return { served: ${JSON.stringify(v)} }; }`;
  const pinRoutes = (): RouteEntry[] => [
    {
      path: "who",
      handler: { kind: "module", module: "module.js", export: "who", id: "who" },
      envelope: sig("who"),
      ...nativeModuleProjection(),
    },
  ];

  async function postPlatform(
    port: number,
    body: unknown,
    key: string | null = TOKEN,
  ): Promise<Resp> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (key !== null) headers["x-api-key"] = key;
    const res = await fetch(`http://127.0.0.1:${port}/platform/pin-policy`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
  }

  /** Latest host-appended request_records row for a route (bound values align to REQUEST_RECORD_COLUMNS). */
  function lastRecordForRoute(h: Harness, route: string): readonly unknown[] | undefined {
    const routeCol = REQUEST_RECORD_COLUMNS.indexOf("route");
    for (let i = h.recorded.length - 1; i >= 0; i--) {
      const rec = h.recorded[i]!;
      if (isRequestRecordStatement(rec.text) && rec.values[routeCol] === route) {
        return rec.values;
      }
    }
    return undefined;
  }

  async function pinHost(overrides: Partial<HostConfig> = {}): Promise<Harness> {
    const h = await makeHost({ pinPolicyEnabled: true, ...overrides });
    await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
    await store.publish(artifact("v2", pinRoutes(), pinModule("v2")));
    await h.host.activate("v1");
    return h;
  }

  // State-preserving refusals share one pin host and Worker.
  describe("state-preserving refusals (one shared pin host)", () => {
    let sharedRoot: string;
    let shared: Harness;
    beforeAll(async () => {
      sharedRoot = await mkdtemp(join(tmpdir(), "svh-e2e-pin-"));
      const sharedStore = new FsArtifactStore(sharedRoot);
      await sharedStore.publish(artifact("v1", pinRoutes(), pinModule("v1")));
      await sharedStore.publish(artifact("v2", pinRoutes(), pinModule("v2")));
      shared = await createHost({ pinPolicyEnabled: true, artifactRoot: sharedRoot });
      await shared.host.activate("v1");
    });
    afterAll(async () => {
      await shared?.host.close();
      if (sharedRoot !== undefined) await rm(sharedRoot, { recursive: true, force: true });
    });

    it("preserves 413 KST_REQUEST_BODY_TOO_LARGE and its typed repair on oversized pin-policy JSON", async () => {
      const h = shared;
      const body = JSON.stringify({
        policy: { pins: [] },
        padding: "x".repeat(TRANSPORT_BODY_LIMIT),
      });

      const r = await postRaw(h.port, "/platform/pin-policy", body, null, { "x-api-key": TOKEN });

      expect(Buffer.byteLength(body)).toBeGreaterThan(TRANSPORT_BODY_LIMIT);
      expect(r).toEqual({ status: 413, body: BODY_TOO_LARGE_RESPONSE });
    });

    it("admission refusal (unknown version) is coded KST_PIN_POLICY_INVALID and state-preserving", async () => {
      const h = shared;
      const before = h.host.livePinSet();
      const r = await postPlatform(h.port, { policy: { pins: [{ v: "ghost", weight: 10 }] } });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ ok: false, code: "KST_PIN_POLICY_INVALID", fault: "system" });
      expect(h.host.livePinSet()).toEqual(before);
      const after = await post(h.port, "/who", {});
      expect(after.body.value.served).toBe("v1"); // still the default path
    });

    it("malformed policy body is coded KST_PIN_POLICY_INVALID malformed-shape (typed-repair sanitize posture)", async () => {
      const h = shared;
      const r = await postPlatform(h.port, { policy: { pins: "not-an-array" } });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ ok: false, code: "KST_PIN_POLICY_INVALID", fault: "system" });
      expect(r.body.repair).toMatchObject({
        id: "fix-pin-policy",
        params: { detail: "malformed-shape" },
      });
    });
  });

  it("canPin wiring: an injected floor refuses the policy member (KST_PIN_POLICY_INVALID canpin-refused)", async () => {
    const h = await pinHost({
      pinSources: {
        floor: { floorLsn: () => Promise.resolve("0/FF") },
        activationLsnOf: () => Promise.resolve(null), // no recorded activation → fail closed
      },
    });
    const r = await postPlatform(h.port, { policy: { pins: [{ v: "v2", weight: 10 }] } });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ ok: false, code: "KST_PIN_POLICY_INVALID", fault: "system" });
    expect(r.body.repair).toMatchObject({
      id: "fix-pin-policy",
      params: { detail: "canpin-refused", v: "v2" },
    });
  });

  it("{clear:true} releases holds + pointer: back to the default path, held version retires", async () => {
    const h = await pinHost();
    const applied = await postPlatform(h.port, { policy: { pins: [{ v: "v2", weight: 100 }] } });
    expect(applied.status).toBe(200);
    expect((await post(h.port, "/who", {})).body.value.served).toBe("v2");

    const cleared = await postPlatform(h.port, { clear: true });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ ok: true, value: { cleared: true } });
    expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: [] });

    const r = await post(h.port, "/who", {});
    expect(r.body.value.served).toBe("v1");
    const row = lastRecordForRoute(h, "who");
    const pinCol = REQUEST_RECORD_COLUMNS.indexOf("pin");
    expect(JSON.parse(row![pinCol] as string)).toEqual({ source: "default" });
  });
});
