/**
 * The control channel is published once accepted history is
 * recovered and answers `export` from then on; every other request waits for the full handler.
 * The streamed archive's completeness checks are in `packages/cli/test/eject-native.test.ts`.
 * Export's files cross the boundary channel as stream items.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { nodeDuplexChannel } from "@karst/os/node";

import {
  exportControl,
  inspectControlServer,
  inspectDatabaseCleanupControl,
  reprintControl,
} from "../../cli/src/project/control-client.js";
import { controlMembers, controlThrough, createAuthorRequests } from "../src/author-routes.js";
import { createBoundaryChannel } from "../src/boundary-channel.js";
import {
  decodeProjectControlRequest,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  PROJECT_FOUNDATION_STATUS,
  type ProjectControlRequest,
  type ProjectExportRequestV1,
} from "../src/control-protocol.js";
import { startControlServer, type ControlProtocolHandler } from "../src/control-server.js";
import { projectHostFailed } from "../src/diagnostics.js";
import { nodeControlFileSystem, nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { streamedExportOutcome, type ProjectExportOutcomeV1 } from "../src/source-export.js";

const REVISION = `apr2_b3:${"1".repeat(32)}` as const;
const RECORD = `aprr3_b3:${"2".repeat(32)}` as const;
const FILES = [
  { path: "eject.json", bytes: new TextEncoder().encode("{}\n") },
  { path: "src/App.tsx", bytes: new TextEncoder().encode("export default () => null;\n") },
];

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project() {
  const root = await mkdtemp(join(tmpdir(), "karst-control-export-"));
  roots.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
    }),
  );
  return validateProjectRoot(root, nodeProjectRootFileSystem);
}

const exporter: NonNullable<ControlProtocolHandler["exportProject"]> = async () =>
  streamedExportOutcome({
    outcome: "exported",
    acceptedRevisionId: REVISION,
    acceptedRecordId: RECORD,
    files: FILES,
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** Settles `promise` into an observable state without waiting for it. */
function track<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  promise.then(
    (value) => {
      state.settled = true;
      state.value = value;
    },
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    },
  );
  return state;
}

const DEPENDENCIES = {
  fs: nodeControlFileSystem,
  channel: nodeDuplexChannel,
  randomToken: () => "a".repeat(32),
};

describe("control channel published before the service is ready", () => {
  it("answers export and a starting inspect at once while every other request waits for the full handler", async () => {
    const selected = await project();
    const ready = deferred<ControlProtocolHandler>();
    const server = await startControlServer(selected, DEPENDENCIES, {
      exportProject: exporter,
      ready: ready.promise,
    });
    try {
      const cleanup = track(inspectDatabaseCleanupControl(selected, nodeDuplexChannel));
      expect(await inspectControlServer(selected, nodeDuplexChannel)).toEqual({
        service: "starting",
      });
      const exported = await exportControl(selected, nodeDuplexChannel, { name: "app" });
      if (exported === "stopped" || exported.outcome !== "exported")
        throw new Error(JSON.stringify(exported));
      expect([...exported.files]).toEqual(FILES.map((file) => [file.path, file.bytes]));
      expect(exported.acceptedRecordId).toBe(RECORD);
      expect(cleanup.settled).toBe(false);

      ready.resolve({
        status: async () => PROJECT_FOUNDATION_STATUS,
        inspectDatabaseCleanup: async () => PROJECT_FOUNDATION_STATUS.data.cleanup,
      });
      await expect.poll(() => cleanup.settled).toBe(true);
      expect(cleanup.value).toEqual(PROJECT_FOUNDATION_STATUS.data.cleanup);
      expect(await inspectControlServer(selected, nodeDuplexChannel)).toEqual({
        service: "running",
        status: PROJECT_FOUNDATION_STATUS,
      });
    } finally {
      await server.close();
    }
  });

  it("refuses the waiting requests with the coded failure when the service does not start", async () => {
    const selected = await project();
    const ready = deferred<ControlProtocolHandler>();
    const server = await startControlServer(selected, DEPENDENCIES, {
      exportProject: exporter,
      ready: ready.promise,
    });
    try {
      const cleanup = inspectDatabaseCleanupControl(selected, nodeDuplexChannel);
      // Let the request reach the server before the failure.
      await new Promise((resolve) => setTimeout(resolve, 50));
      ready.reject(
        projectHostFailed(
          selected.root,
          "session-state-failed",
          "the project service did not start",
        ),
      );
      await expect(cleanup).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        repair: { params: { reason: "session-state-failed" } },
      });
      // Once the start failed, `inspect` is refused with that failure too, not answered starting.
      await expect(inspectControlServer(selected, nodeDuplexChannel)).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
    } finally {
      await server.close();
    }
  });

  it("does not wait on a request that is still waiting when the server closes", async () => {
    const selected = await project();
    const ready = deferred<ControlProtocolHandler>();
    const server = await startControlServer(selected, DEPENDENCIES, { ready: ready.promise });
    const cleanup = track(inspectDatabaseCleanupControl(selected, nodeDuplexChannel));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await server.close();
    await expect.poll(() => cleanup.settled).toBe(true);
    // The connection closes without a reply: a coded connection or empty-frame refusal.
    expect(cleanup.error).toMatchObject({
      code: expect.stringMatching(
        /^(?:KST_CONTROL_CONNECTION_FAILED|KST_CONTROL_PROTOCOL_INVALID)$/u,
      ),
    });
  });

  it("serves export from the full handler when none was bound early", async () => {
    const selected = await project();
    const ready = deferred<ControlProtocolHandler>();
    const server = await startControlServer(selected, DEPENDENCIES, { ready: ready.promise });
    try {
      const exported = track(exportControl(selected, nodeDuplexChannel, { name: "app" }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(exported.settled).toBe(false);
      ready.resolve({ status: async () => PROJECT_FOUNDATION_STATUS, exportProject: exporter });
      await expect.poll(() => exported.settled).toBe(true);
      expect(exported.value).toMatchObject({ outcome: "exported", acceptedRevisionId: REVISION });
    } finally {
      await server.close();
    }
  });
});

describe("control commands through the author request port", () => {
  it("carries each command the handler answers, early export first, and refuses one it lacks", async () => {
    const selected = await project();
    const ready = deferred<ControlProtocolHandler>();
    const calls: string[] = [];
    const port = createAuthorRequests({
      control: {
        ready: ready.promise,
        exportProject: () => async (request) => {
          calls.push(`early ${JSON.stringify(request)}`);
          return exporter(request);
        },
      },
    });
    // As the runtime composes it: serving holds only the port and the handler's member names.
    const server = await startControlServer(selected, DEPENDENCIES, {
      exportProject: (request) => port.control("exportProject", request),
      ready: ready.promise.then((handler) => controlThrough(port, controlMembers(handler))),
    });
    try {
      const exported = await exportControl(selected, nodeDuplexChannel, { name: "app" });
      expect(exported).toMatchObject({ outcome: "exported", acceptedRecordId: RECORD });
      expect(calls).toEqual([`early {"name":"app"}`]);
      ready.resolve({
        status: async () => {
          calls.push("status");
          return PROJECT_FOUNDATION_STATUS;
        },
        inspectDatabaseCleanup: async () => PROJECT_FOUNDATION_STATUS.data.cleanup,
        reprint: undefined,
      });
      expect(await inspectControlServer(selected, nodeDuplexChannel)).toEqual({
        service: "running",
        status: PROJECT_FOUNDATION_STATUS,
      });
      expect(await inspectDatabaseCleanupControl(selected, nodeDuplexChannel)).toEqual(
        PROJECT_FOUNDATION_STATUS.data.cleanup,
      );
      expect(calls).toEqual([`early {"name":"app"}`, "status"]);
      // A member the handler leaves undefined is not offered: the channel answers it unknown.
      await expect(reprintControl(selected, nodeDuplexChannel, undefined)).rejects.toMatchObject({
        repair: { params: { reason: "unknown-method" } },
      });
    } finally {
      await server.close();
    }
  });
});

describe("control export across the boundary channel", () => {
  it("carries export's files as stream items, one per pull, into the streamed archive", async () => {
    const selected = await project();
    const port = createAuthorRequests({
      control: { ready: new Promise(() => undefined), exportProject: () => exporter },
    });
    const kinds: string[] = [];
    const { port1, port2 } = new MessageChannel();
    const rethrow = (error: unknown): never => {
      throw error;
    };
    // Authoring's end answers the control member; serving's end holds the control server.
    const authoring = createBoundaryChannel(port1, {
      onError: rethrow,
      requests: {
        control: {
          handle: (member, args) =>
            port.control(member as "exportProject", ...(args as [ProjectExportRequestV1])),
        },
      },
      timing: (record) => kinds.push(record.kind),
    });
    const serving = createBoundaryChannel(port2, { onError: rethrow });
    const server = await startControlServer(selected, DEPENDENCIES, {
      exportProject: (request) =>
        serving.request("control", "exportProject", [request]) as Promise<ProjectExportOutcomeV1>,
      ready: new Promise(() => undefined),
    });
    try {
      const exported = await exportControl(selected, nodeDuplexChannel, { name: "app" });
      if (exported === "stopped" || exported.outcome !== "exported")
        throw new Error(JSON.stringify(exported));
      expect([...exported.files]).toEqual(FILES.map((file) => [file.path, file.bytes]));
      // The reply carries the first file; the second and the end cross on pulls.
      expect(kinds).toEqual(["reply control.exportProject", "chunk", "chunk"]);
    } finally {
      await server.close();
      authoring.close();
      serving.close();
    }
  });
});

describe("export request decode", () => {
  const RUNTIME_URL = "https://karstbox.example/runtime/karst-b3-0123abcd.tgz";
  const request = (fields: Record<string, unknown>) => ({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "export",
    name: "app",
    ...fields,
  });
  const decode = (fields: Record<string, unknown>) =>
    decodeProjectControlRequest(new TextEncoder().encode(`${JSON.stringify(request(fields))}\n`));

  it("takes the runtime-archive form, its https: URL, or the configuration for the accepted specifier, in either database mode", () => {
    for (const fields of [
      {},
      { database: "sqlite" },
      { database: "postgres", runtimeUrl: RUNTIME_URL },
      { runtimeUrl: RUNTIME_URL },
      {
        runtimeUrl: RUNTIME_URL,
        selector: { acceptedRevisionId: REVISION, acceptedRecordId: RECORD },
      },
      { karstConfig: true },
      {
        karstConfig: true,
        composition: "base",
        selector: { acceptedRevisionId: REVISION, acceptedRecordId: RECORD },
      },
    ]) {
      expect(decode(fields), JSON.stringify(fields)).toEqual(request(fields));
      expect(
        decodeProjectControlRequest(
          encodeProjectControlRequest(request(fields) as ProjectControlRequest),
        ),
      ).toEqual(request(fields));
    }
  });

  it("refuses a runtime URL that is not canonical https: or comes with the configuration, another database, a removed field, and any other key", () => {
    for (const fields of [
      { runtimeUrl: "http://karstbox.example/runtime/karst.tgz" },
      { runtimeUrl: "http://127.0.0.1:4873/karst.tgz" },
      { runtimeUrl: "https://user:secret@karstbox.example/karst.tgz" },
      { runtimeUrl: "https://karstbox.example/karst.tgz#x" },
      { runtimeUrl: "https://Karstbox.example/karst.tgz" },
      { runtimeUrl: "https://karstbox.example/a/../karst.tgz" },
      { runtimeUrl: "file:///tmp/karst.tgz" },
      { runtimeUrl: "" },
      { runtimeUrl: `https://karstbox.example/${"a".repeat(2048)}.tgz` },
      { runtimeUrl: 1 },
      { runtimeUrl: RUNTIME_URL, karstConfig: true },
      { recordsLockfile: true },
      { karst: "accepted" },
      { karst: "accepted", karstConfig: true },
      { karstConfig: false },
      { karstConfig: "true" },
      { database: "mysql" },
      { database: null },
      { extra: 1 },
    ]) {
      expect(() => decode(fields), JSON.stringify(fields)).toThrow(/export request is invalid/u);
    }
  });

  it("refuses the previous protocol revision", () => {
    expect(PROJECT_CONTROL_REVISION).toBe(12);
    expect(() => decode({ revision: 11 })).toThrow(/revision/u);
  });
});
