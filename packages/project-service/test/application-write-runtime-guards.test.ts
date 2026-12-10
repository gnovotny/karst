/**
 * `application_write` on the real runtime goes through the host's `mutate`, so the runtime's guards
 * wrap it as they wrap every source mutation. A historical view refuses every write, a routed one on a
 * dirty draft included, which would otherwise join the draft and report `drafted`. A dry run meets
 * the same guards before the coordinator.
 */
import { rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ProjectHistoryRequestV1 } from "@karst/authoring-surface/project-history-contract";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
} from "../src/control-protocol.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { historySourcedFixture, startHistorySourcedRuntime } from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";

type Json = Record<string, any>;
const badge = (path: string) => ({
  kind: "instance.create",
  template: { library: "BadgeElement" },
  fills: {},
  placement: { kind: "new-module", path },
});
const HISTORICAL = {
  outcome: "refused",
  diagnostics: [
    {
      code: "KST_HISTORY_STATE_CONFLICT",
      repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
    },
  ],
};

describe("a historical view", () => {
  let fixture: Awaited<ReturnType<typeof historySourcedFixture>>;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>>;
  let agent: Awaited<ReturnType<typeof openAgent>>;
  let calls = 0;
  const send = (name: string, args: object): Promise<Json> =>
    agent.call(name, args, 0x2000 + ++calls);
  const history = async (request: ProjectHistoryRequestV1) => {
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const socket = createConnection(started.service.controlSocketPath);
      const chunks: Buffer[] = [];
      socket.once("connect", () =>
        socket.end(
          encodeProjectControlRequest({
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION,
            method: "history",
            request,
          } as ProjectControlRequest),
        ),
      );
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.once("end", () => resolve(Buffer.concat(chunks)));
      socket.once("error", reject);
    });
    const reply = decodeProjectControlReply(bytes);
    if (!reply.ok || reply.result.kind !== "history" || reply.result.result.outcome !== "served")
      throw new Error(JSON.stringify(reply));
    return reply.result.result.value as Json;
  };
  const draftPaths = async () =>
    ((await send("source_list", {})).rows as readonly { path: string }[])
      .map((row) => row.path)
      .sort();
  let instance: string;

  beforeAll(async () => {
    fixture = await historySourcedFixture({ opening: true });
    await installTestBuiltCatalog(fixture.root);
    fixture.installed = await installTestDependencies(fixture.root, TEST_KARST_SOLID_PEER_EDGES);
    started = await startHistorySourcedRuntime(fixture);
    agent = await openAgent(fixture.project);
    if (started.runtime.session.kind !== "ready") throw new Error("No project session");
    const { accepted } = started.runtime.session.acceptedSnapshot();
    const made = await send("application_write", { operations: [badge("src/first.tsx")] });
    expect(made.status, JSON.stringify(made)).toBe("saved");
    instance = made.entries[0].instance.id;
    // A module that does not check keeps this conversation's draft dirty.
    const dirty = await send("apply_patch", {
      patch:
        "*** Begin Patch\n*** Add File: src/dirty.ts\n+export const dirty: string = 1;\n*** End Patch\n",
    });
    expect(dirty, JSON.stringify(dirty)).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
    });
    const viewed = await history({
      kind: "view_revision",
      operationId: "view-opening",
      target: {
        kind: "revision",
        selector: {
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        },
      },
    });
    expect(viewed.selection, JSON.stringify(viewed)).toMatchObject({ mode: "historical" });
  }, 300_000);
  afterAll(async () => {
    agent?.close();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  }, 120_000);

  test.each<readonly [string, () => object]>([
    ["a routed create", () => badge("src/guarded.tsx")],
    ["a routed remove", () => ({ kind: "instance.remove", id: instance })],
    ["a routed detach", () => ({ kind: "instance.detach", id: instance })],
    [
      "a routed rebind",
      () => ({
        kind: "instance.update",
        id: instance,
        changes: { repair: { kind: "rebind", item: "project:src/first.tsx#First" } },
      }),
    ],
  ])(
    "%s on a dirty draft refuses KST_HISTORY_STATE_CONFLICT",
    async (_, entry) => {
      const before = await draftPaths();
      expect(await send("application_write", { operations: [entry()] })).toMatchObject(HISTORICAL);
      expect(
        await send("application_write", { dryRun: true, operations: [entry()] }),
      ).toMatchObject(HISTORICAL);
      expect(await draftPaths()).toEqual(before);
    },
    60_000,
  );

  test("back at latest the refused create joins the draft, and its dry run leaves the draft alone", async () => {
    await history({
      kind: "view_revision",
      operationId: "view-latest",
      target: { kind: "latest" },
    });
    const before = await draftPaths();
    const routed = await send("application_write", {
      dryRun: true,
      operations: [badge("src/guarded.tsx")],
    });
    expect(routed, JSON.stringify(routed)).toMatchObject({
      outcome: "refused",
      draft: { dirty: true },
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "dryRun" } } },
      ],
    });
    const batch = await send("application_write", {
      dryRun: true,
      operations: [badge("src/guarded.tsx"), badge("src/other.tsx")],
    });
    expect(batch, JSON.stringify(batch)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_WORKING_DRAFT_PENDING" }],
    });
    expect(await draftPaths()).toEqual(before);
    const joined = await send("application_write", { operations: [badge("src/guarded.tsx")] });
    expect(joined, JSON.stringify(joined)).toMatchObject({
      status: "drafted",
      entries: [{ outcome: "drafted" }],
    });
    expect(await draftPaths()).toEqual(expect.arrayContaining(["src/dirty.ts", "src/guarded.tsx"]));
  }, 60_000);
});
