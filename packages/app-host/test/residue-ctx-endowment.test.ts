import type { PgClient } from "../src/write-stage.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { ServerHost } from "../src/host.js";
import { AUTHORED_ARGUMENT_PROJECTION_VERSION } from "../src/residue-arguments.js";
import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { nativeModuleFields } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const TENANT = "tenant-residue-ctx";
const TOKEN = "residue-ctx-test-token";

function compiled(path: string, source: string, extra: Partial<RouteEntry> = {}): VersionArtifact {
  return {
    v: `v-${path}`,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path,
        handler: { kind: "module", module: "module.js", export: path, id: path },
        envelope: { name: path, effects: [] },
        ...extra,
      },
    ],
    ...nativeModuleFields(source, [path]),
    nfProto: new Uint8Array([1]),
  };
}

interface HostResponse {
  readonly status: number;
  readonly body: unknown;
}

async function invokeThroughHost(
  artifact: VersionArtifact,
  args: unknown,
  path = "move",
): Promise<HostResponse> {
  const root = await mkdtemp(join(tmpdir(), "residue-ctx-endowment-"));
  const store = new FsArtifactStore(root);
  const pgClient: PgClient = {
    async query() {
      return { rows: [] };
    },
  };
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: {
      host: "127.0.0.1",
      port: 5432,
      user: "unused",
      password: "unused",
      database: "unused",
    },
    authToken: TOKEN,
    budgets: {
      allocPerRequest: 0,
      residueDeadlineMs: 2_000,
    },
    applicationDatabasePort: applicationDatabasePortForClient(pgClient),
  });

  try {
    await store.publish(artifact);
    await host.listen();
    await host.activate(artifact.v);
    const response = await fetch(`http://127.0.0.1:${host.port()}/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(args),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? undefined : JSON.parse(text),
    };
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * `residue-ctx-endowment` — server-host half.
 *
 * Native `kind: "module"` routes require authored-argument projection metadata.
 * Missing `projectionVersion` refuses before activation; a stamped unary
 * `ping(args)` receives the JSON body, never request context. A bound `ctx`
 * parameter is ordinary payload shadowing.
 */
describe("residue-ctx-endowment — request endowment and host projection", () => {
  const projection = compiled(
    "move",
    "export function move(zebra, apple) { return { zebra, apple }; }",
    { params: ["zebra", "apple"], projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION },
  );
  const ping = compiled(
    "ping",
    "export async function ping(args) { return { pong: true, echo: args ?? null }; }",
    { params: ["args"], projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION },
  );
  const missingProjection = compiled(
    "ping",
    "export async function ping(args) { return { pong: true, echo: args ?? null }; }",
  );
  const boundCtx = compiled("move", "export function move(ctx, id) { return { ctx, id }; }", {
    params: ["ctx", "id"],
    projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
  });

  it("missing module projection metadata refuses before activation", async () => {
    const route = missingProjection.routes.find((candidate) => candidate.path === "ping")!;
    expect(Object.hasOwn(route, "params")).toBe(false);
    expect(Object.hasOwn(route, "projectionVersion")).toBe(false);

    await expect(invokeThroughHost(missingProjection, { hi: 1 }, "ping")).rejects.toMatchObject({
      code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
      fault: "system",
      message: expect.stringContaining("missing required projectionVersion"),
    });
  });
  it("stamped unary ping(args) receives the JSON body, not request context", async () => {
    const body = { hi: 1 };
    const response = await invokeThroughHost(ping, body, "ping");

    expect(response).toEqual({
      status: 200,
      body: { ok: true, value: { pong: true, echo: body } },
    });
    expect(response.body).not.toMatchObject({
      value: { echo: expect.objectContaining({ tenantId: TENANT }) },
    });
  });
  it("bound ctx is ordinary payload shadowing, never request context", async () => {
    const response = await invokeThroughHost(boundCtx, {
      ctx: "NOT_THE_CAPABILITY",
      id: "T1",
    });

    expect(response).toEqual({
      status: 200,
      body: { ok: true, value: { ctx: "NOT_THE_CAPABILITY", id: "T1" } },
    });
    expect(response.body).not.toMatchObject({
      value: { ctx: expect.objectContaining({ tenantId: TENANT }) },
    });
    expect(response.body).not.toMatchObject({
      value: { ctx: expect.objectContaining({ requestId: expect.anything() }) },
    });
  });
  it("w-args-projected-by-name · authored order differs from insertion and lexical order", async () => {
    const route = projection.routes.find((candidate) => candidate.path === "move")!;
    expect(route.params).toEqual(["zebra", "apple"]);
    expect(route.projectionVersion).toBe(AUTHORED_ARGUMENT_PROJECTION_VERSION);

    const response = await invokeThroughHost(projection, {
      apple: "A",
      zebra: "Z",
    });

    expect(response).toEqual({
      status: 200,
      body: { ok: true, value: { zebra: "Z", apple: "A" } },
    });
  });
  it("a rest parameter spreads its array field; an absent field supplies no rest arguments", async () => {
    const rest = compiled(
      "move",
      "export function move(id, ...tags) { return { id, count: tags.length, tags }; }",
      { params: ["id", "...tags"], projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION },
    );
    expect(await invokeThroughHost(rest, { id: "T1", tags: ["a", "b"] })).toEqual({
      status: 200,
      body: { ok: true, value: { id: "T1", count: 2, tags: ["a", "b"] } },
    });
    expect(await invokeThroughHost(rest, { id: "T1" })).toEqual({
      status: 200,
      body: { ok: true, value: { id: "T1", count: 0, tags: [] } },
    });
    const only = compiled(
      "move",
      "export function move(...args) { return { count: args.length, args }; }",
      { params: ["...args"], projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION },
    );
    expect(await invokeThroughHost(only, { args: [1, 2] })).toEqual({
      status: 200,
      body: { ok: true, value: { count: 2, args: [1, 2] } },
    });
    // A non-array field, and more elements than the transport admits, refuse as user KST_SERVER_ARGUMENTS_INVALID.
    for (const body of [
      { id: "T1", tags: "a" },
      { id: "T1", tags: Array.from({ length: 4097 }, () => "a") },
    ]) {
      expect(await invokeThroughHost(rest, body)).toMatchObject({
        status: 400,
        body: { ok: false, code: "KST_SERVER_ARGUMENTS_INVALID", fault: "user" },
      });
    }
  });
  it("w-missing-field-diag4703 · missing projection field is user KST_SERVER_ARGUMENTS_INVALID", async () => {
    const response = await invokeThroughHost(projection, { zebra: "Z" });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      ok: false,
      code: "KST_SERVER_ARGUMENTS_INVALID",
      fault: "user",
      message: expect.stringContaining("missing required authored argument field(s): apple"),
    });
  });
});
