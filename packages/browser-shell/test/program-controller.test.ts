// The page's program lifecycle controller and its gateway
// transport, against a fake gateway and a fake program runtime.
import {
  encodeTransportTuple,
  decodeTransportTuple,
  encodeOperationResult,
  ENCODED_UNIT_RESULT,
} from "@karst/server-operation";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import type {
  ProgramClientMountInput,
  ProgramClientMountResult,
  ProgramClientMountUpdateResult,
} from "@karst/client-runtime/program-client-mount";
import { describe, expect, it, vi } from "vitest";

import type * as HostContract from "../../client-runtime/src/image/program-host";
import { REPAIRABLE_STOP_CODES } from "../../client-runtime/src/image/program-host";
import {
  createProgramController,
  REOPEN_ON_NEW_HEAD_CODES,
  ProgramCallFailure,
  type ProgramHost,
  type ProgramHostDiagnostic,
  type ProgramMountHandle,
  type ProgramMountRequest,
  type ProgramMountStatus,
  type ProgramRuntimeModule,
} from "../src/program-controller";
import { INTERPRETED_HAVE_HEADER_V1 } from "../src/project-browser-protocol";
import {
  ProgramGatewayError,
  type ProgramGenerationGatewayPort,
  type ProgramGatewayPort,
  type ProgramOpenResponseV1,
  type ProgramRebindResponseV1,
  type ProgramStreamResponseV1,
  type ProgramUpdatedResponseV1,
  type ProgramUpdateResponseV1,
  type ProgramWireStatusV1,
} from "../src/program-protocol";

function encodedArgs(args: readonly unknown[]): string {
  const result = encodeTransportTuple(args);
  if (!result.ok) throw new TypeError(result.failure.reason);
  return result.encoded;
}
function returned(value: unknown) {
  const result = encodeOperationResult(value);
  if (!result.ok) throw new TypeError(result.failure.reason);
  return { revision: 1 as const, kind: "returned" as const, encodedResult: result.encoded };
}
function decodedArgs(request: { readonly encodedArgs: string }): unknown {
  const result = decodeTransportTuple(request.encodedArgs);
  if (!result.ok) throw new TypeError(result.failure.reason);
  return result.value;
}

type GatewayCall = Parameters<ProgramGatewayPort["call"]>[0];
import {
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import { createProjectBrowserTransport } from "../src/project-browser-transport";

// The restated host contract must stay assignable both ways to the served runtime's contract.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const contract: [
  Same<ProgramHostDiagnostic, HostContract.ProgramHostDiagnostic>,
  Same<ProgramMountStatus, HostContract.ProgramMountStatus>,
  Same<ProgramMountRequest, HostContract.ProgramMountRequest>,
  Same<ProgramMountHandle, HostContract.ProgramMountHandle>,
  Same<ProgramHost, HostContract.ProgramHost>,
] = [true, true, true, true, true];

const HEAD_1 = `mpr1_b3:${"a".repeat(32)}`;
const HEAD_2 = `mpr1_b3:${"b".repeat(32)}`;
const HEAD_3 = `mpr1_b3:${"d".repeat(32)}`;
/** The fake gateway's update message names its revision; the fake mount reads it back. */
const successorOf = (revisionId: string) => ({
  abi: "nf-successor/6",
  projection: "client",
  binding: { kind: "program-client", programRevisionId: revisionId },
});
/** An open's message: the fake mount runs HEAD_1 from it. */
const OPEN_SUCCESSOR = Object.freeze({
  abi: "nf-successor/6",
  projection: "client",
  binding: Object.freeze({ kind: "program-client", tag: "open" }),
});
const nameOf = (message: unknown): string | undefined =>
  (message as { readonly binding?: { readonly programRevisionId?: string } }).binding
    ?.programRevisionId;
/** The fake mount's committed record id for a saved revision. */
const recordOf = (revisionId: string) => `record:${revisionId}`;
const CONTAINER = {} as Element;
const OWNER = { owner: true };

const pending = Object.freeze({
  code: "KST_PROGRAM_ACTIVATION_NOT_READY",
  fault: "system" as const,
  message: "pending",
  repair: { id: "retry-after", params: { reason: "compatibility-pending", programId: "notes" } },
});
const imageNotCurrent = Object.freeze({
  code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
  fault: "system" as const,
  message: "not current",
  repair: {
    id: "reload-current-release",
    params: { reason: "image-not-current", programId: "notes" },
  },
});
const releasePending = Object.freeze({
  code: "KST_PROGRAM_ACTIVATION_NOT_READY",
  fault: "system" as const,
  message: "release pending",
  repair: { id: "retry-after", params: { reason: "release-pending", programId: "notes" } },
});
const suspended = Object.freeze({
  code: "KST_PROGRAM_SUSPENDED",
  fault: "user" as const,
  message: "suspended",
  repair: { id: "resubmit-program", params: { reason: "suspended", programId: "notes" } },
});

function fakeGateway(input: { open?: Array<ProgramOpenResponseV1 | Error> } = {}) {
  const opens: string[] = [];
  const calls: GatewayCall[] = [];
  const releases: Array<{ activationIds: readonly string[]; keepalive: boolean | undefined }> = [];
  const statusReads: Array<readonly string[]> = [];
  let heads: readonly ProgramWireStatusV1[] = [
    { programId: "notes", head: HEAD_1, eligibility: "eligible", diagnostics: [] },
  ];
  let callAnswer: (request: GatewayCall) => Promise<unknown> = async (request) =>
    returned({ args: decodedArgs(request) });
  let opened = 0;
  let refusing: ProgramOpenResponseV1 | undefined;
  let statusFailures = 0;
  const rebinds: Array<{ activationId: string; successor: ProjectBrowserReleaseV1 }> = [];
  let rebindAnswer: (activationId: string) => Promise<ProgramRebindResponseV1> = async () => ({
    revision: 1,
    kind: "rebound",
  });
  const updates: string[] = [];
  const reports: Array<{ activationId: string; revisionId: string }> = [];
  let updateAnswer: (activationId: string) => Promise<ProgramUpdateResponseV1> = async () => {
    const head = heads[0]!.head as string;
    return { revision: 1, kind: "issued", revisionId: head, successor: successorOf(head) };
  };
  let updatedAnswer: () => Promise<ProgramUpdatedResponseV1> = async () => ({
    revision: 1,
    kind: "recorded",
  });
  const streamAsks: string[] = [];
  /** The `have` record each update and stream request named: the mount's committed record. */
  const updateHaves: string[] = [];
  const streamHaves: string[] = [];
  let streamAnswer: (activationId: string) => Promise<ProgramStreamResponseV1> = async () => ({
    revision: 1,
    kind: "idle",
  });
  const port: ProgramGatewayPort = {
    async open(programId) {
      opens.push(programId);
      if (refusing !== undefined) return refusing;
      const next = input.open?.shift();
      if (next instanceof Error) throw next;
      if (next !== undefined) return next;
      opened += 1;
      return {
        revision: 1,
        kind: "opened",
        activationId: `mca1_${opened}`,
        revisionId: HEAD_1,
        successor: OPEN_SUCCESSOR,
      };
    },
    async call(request) {
      calls.push(request);
      return (await callAnswer(request)) as never;
    },
    async release(activationIds, keepalive) {
      releases.push({ activationIds, keepalive });
    },
    async status(programIds) {
      statusReads.push(programIds);
      if (statusFailures > 0) {
        statusFailures -= 1;
        throw new ProgramGatewayError("gateway-unavailable", "status offline");
      }
      return heads.filter((row) => programIds.includes(row.programId));
    },
    async rebind(activationId, successor) {
      rebinds.push({ activationId, successor });
      return rebindAnswer(activationId);
    },
    async update(activationId, have) {
      updates.push(activationId);
      updateHaves.push(have);
      return updateAnswer(activationId);
    },
    async updated(activationId, revisionId) {
      reports.push({ activationId, revisionId });
      return updatedAnswer();
    },
    async stream(activationId, have) {
      streamAsks.push(activationId);
      streamHaves.push(have);
      return streamAnswer(activationId);
    },
  };
  return {
    port,
    opens,
    calls,
    releases,
    statusReads,
    rebinds,
    updates,
    reports,
    streamAsks,
    updateHaves,
    streamHaves,
    answerStreams(next: typeof streamAnswer) {
      streamAnswer = next;
    },
    answerUpdates(next: typeof updateAnswer) {
      updateAnswer = next;
    },
    answerReports(next: typeof updatedAnswer) {
      updatedAnswer = next;
    },
    answerRebinds(next: typeof rebindAnswer) {
      rebindAnswer = next;
    },
    refuseEveryOpen(answer: ProgramOpenResponseV1 | undefined) {
      refusing = answer;
    },
    failStatusReads(count: number) {
      statusFailures = count;
    },
    setHeads(next: readonly ProgramWireStatusV1[]) {
      heads = next;
    },
    answerCalls(next: typeof callAnswer) {
      callAnswer = next;
    },
  };
}

type MountUpdateAnswer = (
  target: string,
  running: string,
) => Promise<ProgramClientMountUpdateResult>;

function fakeRuntime(result?: (input: ProgramClientMountInput) => ProgramClientMountResult) {
  const mounts: Array<{ message: unknown; input: ProgramClientMountInput }> = [];
  const disposals: string[] = [];
  /** In-place updates the fake mounts received: the target revision each message named. */
  const updates: string[] = [];
  const previews: string[] = [];
  const reversions: string[] = [];
  let revertAnswer: MountUpdateAnswer = async (target) => ({
    ok: true,
    revisionId: target,
    changed: [],
    removed: [],
    resets: [],
  });
  let updateAnswer: MountUpdateAnswer = async (target) => ({
    ok: true,
    revisionId: target,
    changed: [],
    removed: [],
    resets: [],
  });
  const module: ProgramRuntimeModule = {
    async mountProgramClient(message, input) {
      mounts.push({ message, input });
      if (result !== undefined) return result(input);
      const activationId = `rendered_${mounts.length}`;
      // An open's message runs HEAD_1; an update message mounted fresh names its revision.
      let running = nameOf(message) ?? HEAD_1;
      let saved = running;
      return {
        ok: true,
        mount: {
          activationId,
          get programRevisionId() {
            return running;
          },
          // The committed record: a preview does not move it.
          get recordId() {
            return recordOf(saved);
          },
          units: new Map(),
          async update(next: unknown) {
            const target = nameOf(next)!;
            updates.push(target);
            const outcome = await updateAnswer(target, running);
            running = outcome.revisionId;
            if (outcome.ok) saved = running;
            return outcome;
          },
          async preview(next: unknown) {
            const target = nameOf(next)!;
            previews.push(target);
            updates.push(target);
            const outcome = await updateAnswer(target, saved);
            running = outcome.revisionId;
            return outcome;
          },
          async revertPreview() {
            reversions.push(saved);
            const outcome = await revertAnswer(saved, running);
            running = outcome.revisionId;
            return outcome;
          },
          dispose() {
            disposals.push(activationId);
          },
        },
      } as unknown as ProgramClientMountResult;
    },
  };
  return {
    module,
    mounts,
    disposals,
    updates,
    previews,
    reversions,
    answerReverts(next: MountUpdateAnswer) {
      revertAnswer = next;
    },
    answerUpdates(next: MountUpdateAnswer) {
      updateAnswer = next;
    },
  };
}

const IMAGE_PORT = Object.freeze({ image: "port" });

function library(installed: unknown[]) {
  return {
    installedClientImagePort: IMAGE_PORT,
    installProgramHost: (host: unknown) => {
      installed.push(host);
    },
  };
}

function setup(
  options: {
    open?: Array<ProgramOpenResponseV1 | Error>;
    result?: (input: ProgramClientMountInput) => ProgramClientMountResult;
    bind?: boolean;
    delays?: number[];
    delayMs?: (attempt: number) => number;
    rebindTimeoutMs?: number;
    generation?: ProgramGenerationGatewayPort["generation"];
  } = {},
) {
  const gateway = fakeGateway({ open: options.open ?? [] });
  const runtime = fakeRuntime(options.result);
  let loads = 0;
  const installed: unknown[] = [];
  const controller = createProgramController({
    gateway: gateway.port,
    loadRuntime: async () => {
      loads += 1;
      return runtime.module;
    },
    pendingRetryDelayMs: (attempt) => {
      options.delays?.push(attempt);
      return options.delayMs?.(attempt) ?? 0;
    },
    ...(options.rebindTimeoutMs === undefined ? {} : { rebindTimeoutMs: options.rebindTimeoutMs }),
    ...(options.generation === undefined ? {} : { generation: { generation: options.generation } }),
  });
  if (options.bind !== false) controller.bindLibrary(library(installed));
  const statuses: ProgramMountStatus[] = [];
  const mount = (programId = "notes") => {
    const handle = controller.mount({
      programId,
      container: CONTAINER,
      owner: OWNER,
      entryId: "client:main",
      props: { a: 1 },
    });
    handle.subscribe((status) => statuses.push(status));
    return handle;
  };
  return { controller, gateway, runtime, installed, statuses, mount, loads: () => loads };
}

describe("Program lifecycle controller", () => {
  it("restates the served host contract exactly", () => {
    expect(contract).toEqual([true, true, true, true, true]);
  });

  it("installs itself into the served library and binds its image port", async () => {
    const { controller, installed, runtime, mount } = setup();
    expect(installed).toEqual([controller]);
    // The same namespace is never installed twice.
    // The library's own install accepts the same host again; the controller keeps no second guard.
    const namespace = library(installed);
    controller.bindLibrary(namespace);
    controller.bindLibrary(namespace);
    expect(installed).toEqual([controller, controller, controller]);
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(runtime.mounts[0]!.input.image).toBe(IMAGE_PORT);
  });

  it("rebinds the previous library's image port when a boot's library binding is undone", async () => {
    const { controller, runtime, mount } = setup();
    const successor = Object.freeze({ image: "successor" });
    const undo = controller.bindLibrary({
      installedClientImagePort: successor,
      installProgramHost: () => undefined,
    });
    undo();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(runtime.mounts[0]!.input.image).toBe(IMAGE_PORT);
    // An undo after a later binding leaves that later binding.
    const later = Object.freeze({ image: "later" });
    const stale = controller.bindLibrary({
      installedClientImagePort: successor,
      installProgramHost: () => undefined,
    });
    controller.bindLibrary({
      installedClientImagePort: later,
      installProgramHost: () => undefined,
    });
    stale();
    const next = mount();
    await vi.waitFor(() => expect(next.status().phase).toBe("running"));
    expect(runtime.mounts[1]!.input.image).toBe(later);
  });

  it("opens, loads the runtime once and mounts; status keeps the saved head apart from the running revision", async () => {
    const { gateway, runtime, statuses, mount, loads } = setup();
    const first = mount();
    const second = mount();
    expect(first.status()).toMatchObject({
      phase: "starting",
      settledHead: null,
      compatibility: null,
      runningRevision: null,
      streaming: false,
      error: null,
      resetSignals: [],
    });
    await vi.waitFor(() =>
      expect(first.status()).toMatchObject({
        phase: "running",
        settledHead: HEAD_1,
        compatibility: "eligible",
        runningRevision: HEAD_1,
        streaming: false,
        error: null,
        resetSignals: [],
      }),
    );
    await vi.waitFor(() => expect(second.status().phase).toBe("running"));
    expect(loads()).toBe(1);
    expect(gateway.opens).toEqual(["notes", "notes"]);
    expect(runtime.mounts[0]!.message).toEqual(OPEN_SUCCESSOR);
    expect(runtime.mounts[0]!.input).toMatchObject({
      container: CONTAINER,
      owner: OWNER,
      entryId: "client:main",
      props: { a: 1 },
      programId: "notes",
    });
    expect(statuses.map((status) => status.phase)).toContain("running");
  });

  it("stops at a startup refusal with its codes and never retries it", async () => {
    const { gateway, runtime, mount, loads } = setup({
      open: [{ revision: 1, kind: "refused", diagnostics: [suspended] }],
    });
    gateway.setHeads([
      { programId: "notes", head: HEAD_1, eligibility: "suspended", diagnostics: [suspended] },
    ]);
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    expect(handle.status().compatibility).toBe("suspended");
    expect(handle.status().error?.map((diagnostic) => diagnostic.code)).toEqual([
      "KST_PROGRAM_SUSPENDED",
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(gateway.opens).toEqual(["notes"]);
    expect(loads()).toBe(0);
    expect(runtime.mounts).toEqual([]);
    expect(gateway.releases).toEqual([]);
  });

  it("retries a pending (KST_PROGRAM_ACTIVATION_NOT_READY) open with increasing attempts until it opens", async () => {
    const delays: number[] = [];
    const { gateway, mount } = setup({
      delays,
      open: [
        { revision: 1, kind: "refused", diagnostics: [pending] },
        { revision: 1, kind: "refused", diagnostics: [pending] },
      ],
    });
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toEqual(["notes", "notes", "notes"]);
    expect(delays).toEqual([1, 2]);
    expect(handle.status().error).toBeNull();
  });

  it("never reopens an image-not-current refusal on an eligible status read; a new installed release reopens it", async () => {
    const { gateway, mount, controller } = setup({ delayMs: () => 5 });
    gateway.refuseEveryOpen({ revision: 1, kind: "refused", diagnostics: [imageNotCurrent] });
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().settledHead).toBe(HEAD_1));
    // The status read says eligible; before the fix this looped on open.
    controller.feedOpened();
    controller.programChanged("notes");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(gateway.opens).toEqual(["notes"]);
    expect(handle.status()).toMatchObject({
      phase: "starting",
      compatibility: "eligible",
      error: [{ code: "KST_PROGRAM_IMAGE_NOT_CURRENT", repair: { id: "reload-current-release" } }],
    });
    gateway.refuseEveryOpen(undefined);
    controller.releaseInstalled();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toEqual(["notes", "notes"]);
  });

  it("opens again at once when the page installed a release while an image-not-current open was in flight", async () => {
    // A mount a reveal creates opens for the predecessor release; the successor installs before
    // the refusal arrives, so no later install would wake it.
    const { gateway, mount, controller } = setup({
      open: [{ revision: 1, kind: "refused", diagnostics: [imageNotCurrent] }],
    });
    const handle = mount();
    controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "running",
        runningRevision: HEAD_1,
        error: null,
      }),
    );
    expect(gateway.opens).toEqual(["notes", "notes"]);
  });

  it("retries release-pending only on its capped backoff, never on an eligible status read", async () => {
    const delays: number[] = [];
    const { gateway, mount, controller } = setup({ delays, delayMs: (attempt) => 15 * attempt });
    gateway.refuseEveryOpen({ revision: 1, kind: "refused", diagnostics: [releasePending] });
    const handle = mount();
    for (let index = 0; index < 5; index += 1) {
      controller.programChanged("notes");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // 50 ms at 15 ms, then 30 ms: at most three opens, however many eligible reads arrived.
    expect(gateway.opens.length).toBeGreaterThanOrEqual(2);
    expect(gateway.opens.length).toBeLessThanOrEqual(3);
    expect(delays).toEqual(delays.map((_, index) => index + 1));
    gateway.refuseEveryOpen(undefined);
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    handle.dispose();
  });

  it("skips a settling open's backoff only when an eligible read changed since the refusal", async () => {
    // First retry after 20 ms (the status read lands first), then effectively never.
    const { gateway, mount, controller } = setup({
      delayMs: (attempt) => (attempt === 1 ? 20 : 60_000),
    });
    gateway.refuseEveryOpen({ revision: 1, kind: "refused", diagnostics: [pending] });
    const handle = mount();
    await vi.waitFor(() => expect(gateway.opens).toHaveLength(2));
    // The second refusal saw `eligible HEAD_1`; the same read again does not reopen.
    for (let index = 0; index < 3; index += 1) {
      controller.programChanged("notes");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gateway.opens).toHaveLength(2);
    // A new eligible head is news: the open retries at once.
    gateway.refuseEveryOpen(undefined);
    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toHaveLength(3);
    handle.dispose();
  });

  it("retries a failed status read with capped backoff while the program is mounted", async () => {
    const delays: number[] = [];
    const { gateway, mount } = setup({ delays });
    gateway.failStatusReads(2);
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().settledHead).toBe(HEAD_1));
    expect(gateway.statusReads.length).toBeGreaterThanOrEqual(3);
    expect(delays).toEqual([1, 2]);
    // A failure with no live mount of the program schedules nothing further.
    handle.dispose();
    const reads = gateway.statusReads.length;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(gateway.statusReads.length).toBe(reads);
  });

  it("stops at a first-load failure and releases the spent activation once", async () => {
    const failure = {
      code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
      fault: "user" as const,
      message: "no entry",
      repair: { id: "resubmit-program", params: { reason: "entry" } },
    };
    const { gateway, mount } = setup({
      result: () => ({ ok: false, diagnostics: [failure] }) as unknown as ProgramClientMountResult,
    });
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    expect(handle.status().error).toEqual([failure]);
    handle.dispose();
    expect(gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
  });

  it("reports a later stop and neither repairs nor retries it", async () => {
    const { gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    const stop = {
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      fault: "system" as const,
      message: "superseded",
      repair: { id: "reload-current-release", params: { reason: "image-superseded" } },
    };
    runtime.mounts[0]!.input.onFailure({ diagnostic: stop } as never);
    expect(handle.status()).toMatchObject({
      phase: "stopped",
      error: [stop],
      runningRevision: HEAD_1,
    });
    expect(runtime.disposals).toEqual(["rendered_1"]);
    expect(gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(gateway.opens).toEqual(["notes"]);
  });

  it("stops with KST_PROGRAM_MOUNT_HOST_FAILED when the gateway, the runtime or the served library is unavailable", async () => {
    const unreachable = setup({
      open: [new ProgramGatewayError("gateway-unavailable", "offline")],
    });
    const a = unreachable.mount();
    await vi.waitFor(() => expect(a.status().phase).toBe("stopped"));
    expect(a.status().error?.[0]).toMatchObject({
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { reason: "gateway-unavailable", programId: "notes" },
      },
    });
    const unbound = setup({ bind: false });
    const b = unbound.mount();
    await vi.waitFor(() => expect(b.status().phase).toBe("stopped"));
    expect(b.status().error?.[0]?.repair.params).toEqual({
      reason: "runtime-unavailable",
      programId: "notes",
    });
    expect(unbound.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
  });

  it("dispatches canonical operation arguments and refuses unsupported arguments before sending", async () => {
    const { gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    const dispatch = runtime.mounts[0]!.input.dispatch!;
    await expect(
      dispatch.dispatch({
        activationId: "mca1_1",
        entryId: "server:save",
        args: [{ text: "x" }, 1],
      }),
    ).resolves.toEqual({ args: [{ text: "x" }, 1] });
    expect(gateway.calls).toEqual([
      {
        activationId: "mca1_1",
        entryId: "server:save",
        encodedArgs: encodedArgs([{ text: "x" }, 1]),
      },
    ]);
    const date = new Date(0);
    const dated = await dispatch.dispatch({
      activationId: "mca1_1",
      entryId: "server:save",
      args: [date, { value: undefined }],
    });
    expect(dated).toEqual({ args: [new Date(0), { value: undefined }] });
    expect(dated).toHaveProperty("args.1.value", undefined);
    date.setTime(123);
    expect(dated).toHaveProperty("args.0", new Date(0));
    const refused = await dispatch
      .dispatch({ activationId: "mca1_1", entryId: "server:save", args: [new Map()] })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ProgramCallFailure);
    expect(refused).toMatchObject({
      code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
      reason: "argument-not-json",
      repair: { params: { activationId: "mca1_1", entryId: "server:save", path: '$["0"]' } },
    });
    expect(gateway.calls).toHaveLength(2);
    const large = await dispatch
      .dispatch({ activationId: "mca1_1", entryId: "server:save", args: ["x".repeat(40_000)] })
      .catch((error: unknown) => error);
    expect(large).toMatchObject({
      code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
      fault: "user",
      reason: "argument-too-large",
      repair: {
        id: "resubmit-program",
        params: { activationId: "mca1_1", entryId: "server:save", path: "$" },
      },
    });
    expect(gateway.calls).toHaveLength(2);
    gateway.answerCalls(async () => ({
      revision: 1,
      kind: "failed",
      error: { origin: "authored", name: "RangeError", message: "too big" },
    }));
    await expect(
      dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [] }),
    ).rejects.toMatchObject({
      name: "RangeError",
      message: "too big",
      origin: "authored",
      code: undefined,
    });
    gateway.answerCalls(async () => {
      throw new ProgramGatewayError("gateway-unavailable", "offline");
    });
    await expect(
      dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [] }),
    ).rejects.toMatchObject({
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      reason: "gateway-unavailable",
    });
    handle.dispose();
  });

  it("transports native form arguments and restores a unit result", async () => {
    const { gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    let received: readonly unknown[] | undefined;
    gateway.answerCalls(async (request) => {
      received = decodedArgs(request) as readonly unknown[];
      return returned(undefined);
    });
    const form = new FormData();
    form.append("text", "one");
    form.append("text", "two");
    const search = new URLSearchParams("q=one&q=two");
    await expect(
      runtime.mounts[0]!.input.dispatch!.dispatch({
        activationId: "mca1_1",
        entryId: "server:save",
        args: [form, search],
      }),
    ).resolves.toBeUndefined();
    expect([...(received![0] as FormData).entries()]).toEqual([
      ["text", "one"],
      ["text", "two"],
    ]);
    expect([...(received![1] as URLSearchParams).entries()]).toEqual([
      ["q", "one"],
      ["q", "two"],
    ]);
    expect(form.getAll("text")).toEqual(["one", "two"]);
    handle.dispose();
  });

  it("opens a mount rendered before the page installed a release once it does, instead of stopping", async () => {
    const { controller, gateway, mount } = setup({
      open: [new ProgramGatewayError("no-installed-release", "the page has no installed release")],
    });
    const handle = mount();
    await vi.waitFor(() => expect(gateway.opens).toEqual(["notes"]));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(handle.status()).toMatchObject({ phase: "starting", error: null });
    expect(gateway.opens).toEqual(["notes"]);
    controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "running", runningRevision: HEAD_1 }),
    );
    expect(gateway.opens).toEqual(["notes", "notes"]);

    // Installed while the refused open was in flight: it opens again at once.
    const raced = setup({ open: [new ProgramGatewayError("no-installed-release", "none")] });
    const other = raced.mount();
    raced.controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(other.status()).toMatchObject({ phase: "running", runningRevision: HEAD_1 }),
    );
    expect(raced.gateway.opens).toEqual(["notes", "notes"]);
  });

  it("stops the mount when the owner cannot re-establish its server route (KST_PROGRAM_DISPATCH_REFUSED for its own activation)", async () => {
    const { gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    const dispatch = runtime.mounts[0]!.input.dispatch!;
    const refusal = (reason: string, activationId: string) => ({
      revision: 1 as const,
      kind: "failed" as const,
      error: {
        origin: "refusal" as const,
        name: "ProgramActivationError",
        message: `KST_PROGRAM_DISPATCH_REFUSED: ${reason}`,
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        fault: "system" as const,
        reason,
        repair: {
          id: "readmit-program",
          params: { reason, activationId, entryId: "server:save" },
        },
      },
    });
    // An entry the route does not serve fails the call only.
    gateway.answerCalls(async () => refusal("unknown-entry", "mca1_1") as never);
    await expect(
      dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [] }),
    ).rejects.toMatchObject({ code: "KST_PROGRAM_DISPATCH_REFUSED", reason: "unknown-entry" });
    expect(handle.status().phase).toBe("running");
    // A call whose activation was retired while it ran has an unknown outcome; the route comes back.
    gateway.answerCalls(async () => refusal("abandoned-in-flight", "mca1_1") as never);
    await expect(
      dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [] }),
    ).rejects.toMatchObject({
      code: "KST_PROGRAM_DISPATCH_REFUSED",
      reason: "abandoned-in-flight",
    });
    expect(handle.status()).toMatchObject({ phase: "running", error: null });
    gateway.answerCalls(async () => refusal("retired-activation", "mca1_1") as never);
    await expect(
      dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [] }),
    ).rejects.toMatchObject({ code: "KST_PROGRAM_DISPATCH_REFUSED", reason: "retired-activation" });
    expect(handle.status()).toMatchObject({
      phase: "stopped",
      error: [
        {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "retired-activation", activationId: "mca1_1" } },
        },
      ],
    });
    expect(runtime.disposals).toEqual(["rendered_1"]);
    expect(gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
  });

  it("dispose disposes the instance and releases the activation once; pagehide releases the rest", async () => {
    const { gateway, runtime, mount, controller } = setup();
    const first = mount();
    const second = mount();
    await vi.waitFor(() => expect(second.status().phase).toBe("running"));
    await vi.waitFor(() => expect(first.status().phase).toBe("running"));
    first.dispose();
    first.dispose();
    expect(runtime.disposals).toEqual(["rendered_1"]);
    controller.releaseAll();
    controller.releaseAll();
    second.dispose();
    expect(gateway.releases).toEqual([
      { activationIds: ["mca1_1"], keepalive: undefined },
      { activationIds: ["mca1_2"], keepalive: true },
    ]);
  });

  it("releases an activation whose mount was disposed while it opened", async () => {
    const { gateway, runtime, mount } = setup();
    const handle = mount();
    handle.dispose();
    await vi.waitFor(() =>
      expect(gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]),
    );
    expect(runtime.mounts).toEqual([]);
  });

  it("re-reads status on every feed (re)connect and follows a new eligible head without remounting", async () => {
    const { gateway, runtime, mount, controller } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    await vi.waitFor(() => expect(handle.status().settledHead).toBe(HEAD_1));
    const reads = gateway.statusReads.length;
    controller.feedOpened();
    await vi.waitFor(() => expect(gateway.statusReads.length).toBe(reads + 1));
    controller.programChanged("other");
    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ settledHead: HEAD_2, runningRevision: HEAD_2 }),
    );
    expect(handle.status()).toMatchObject({
      phase: "running",
      compatibility: "eligible",
      error: null,
    });
    controller.feedOpened();
    await vi.waitFor(() => expect(gateway.statusReads.length).toBeGreaterThanOrEqual(reads + 3));
    // Followed once, in place: no second open, no remount.
    expect(gateway.updates).toEqual(["mca1_1"]);
    expect(gateway.opens).toHaveLength(1);
    expect(runtime.mounts).toHaveLength(1);
    expect(runtime.disposals).toEqual([]);
    // A suspended or missing head is reported, never followed or retried.
    gateway.setHeads([]);
    controller.programChanged("notes");
    await vi.waitFor(() => expect(handle.status().compatibility).toBe("missing"));
    expect(handle.status()).toMatchObject({
      phase: "running",
      settledHead: null,
      runningRevision: HEAD_2,
    });
    expect(gateway.statusReads.every((ids) => !ids.includes("other"))).toBe(true);
    expect(gateway.updates).toHaveLength(1);
  });
});

// The mount follows the eligible saved head in place: owner update, mount update, report.
describe("Program head following", () => {
  const headRow = (head: string): ProgramWireStatusV1 => ({
    programId: "notes",
    head,
    eligibility: "eligible",
    diagnostics: [],
  });
  const reverted = {
    code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
    fault: "user" as const,
    reason: "component-failed",
    repair: { id: "resubmit-program", params: { reason: "component-failed" } },
  };
  const profileChanged = {
    code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
    fault: "system" as const,
    reason: "profile-changed",
    repair: {
      id: "readmit-program",
      params: { reason: "profile-changed", detail: "relaxed" },
    },
  };
  const serverFailed = {
    code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
    fault: "system" as const,
    message: "not updated",
    repair: {
      id: "readmit-program",
      params: {
        reason: "server-update-failed",
        programId: "notes",
        activationId: "mca1_1",
        revisionId: HEAD_2,
      },
    },
  };
  const committed = (target: string) =>
    Object.freeze({
      ok: true as const,
      revisionId: target,
      changed: [],
      removed: [],
      resets: [],
    });

  async function running(options: Parameters<typeof setup>[0] = {}) {
    const lane = setup(options);
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "running", settledHead: HEAD_1 }),
    );
    await vi.waitFor(() => expect(lane.gateway.streamAsks).toEqual(["mca1_1"]));
    lane.gateway.streamAsks.length = 0;
    return { ...lane, handle };
  }
  const newHead = (lane: Awaited<ReturnType<typeof running>>, head: string) => {
    lane.gateway.setHeads([headRow(head)]);
    lane.controller.programChanged("notes");
  };

  it("asks the owner, updates the mount in place and reports the revision it runs; resets are reported", async () => {
    const lane = await running();
    lane.runtime.answerUpdates(
      async (target) =>
        ({
          ...committed(target),
          resets: [
            {
              declaration: "karst-programs/notes/Main.tsx#Panel",
              index: 0,
              binding: "count",
              primitive: "signal",
              derived: false,
            },
            {
              declaration: "karst-programs/notes/Main.tsx#Panel",
              index: 1,
              binding: null,
              primitive: "createSignal",
              derived: false,
            },
          ],
        }) as unknown as ProgramClientMountUpdateResult,
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() =>
      expect(lane.gateway.reports).toEqual([{ activationId: "mca1_1", revisionId: HEAD_2 }]),
    );
    expect(lane.gateway.updates).toEqual(["mca1_1"]);
    expect(lane.runtime.updates).toEqual([HEAD_2]);
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "running",
        settledHead: HEAD_2,
        runningRevision: HEAD_2,
        error: null,
        resetSignals: [
          "karst-programs/notes/Main.tsx#Panel:count",
          "karst-programs/notes/Main.tsx#Panel:createSignal#1",
        ],
      }),
    );
    expect(lane.runtime.mounts).toHaveLength(1);
    expect(lane.runtime.disposals).toEqual([]);
    expect(lane.gateway.releases).toEqual([]);
  });

  it("keeps running the previous revision after a reverted update (KST_PROGRAM_CLIENT_UPDATE_FAILED), reports it, and never remounts or retries the pair", async () => {
    const cause = reverted;
    const lane = await running();
    lane.runtime.answerUpdates(
      async (_target, previous) =>
        ({
          ok: false,
          revisionId: previous,
          diagnostics: [cause],
        }) as unknown as ProgramClientMountUpdateResult,
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() =>
      expect(lane.gateway.reports).toEqual([{ activationId: "mca1_1", revisionId: HEAD_1 }]),
    );
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "running",
        settledHead: HEAD_2,
        runningRevision: HEAD_1,
        compatibility: "eligible",
        error: [{ code: cause.code, repair: { params: { reason: cause.reason } } }],
      }),
    );
    // Another read of the same head is not a new pair: nothing is retried.
    lane.controller.feedOpened();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.updates).toHaveLength(1);
    expect(lane.runtime.disposals).toEqual([]);
    expect(lane.runtime.mounts).toHaveLength(1);
    expect(lane.gateway.releases).toEqual([]);
    // A newer head is a new pair and is followed.
    lane.runtime.answerUpdates(
      async (target) => committed(target) as unknown as ProgramClientMountUpdateResult,
    );
    newHead(lane, HEAD_3);
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ runningRevision: HEAD_3, error: null }),
    );
  });

  it("mounts a head the instance cannot take in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) fresh from the issued message, holding calls until the report", async () => {
    const lane = await running();
    let refuse!: () => void;
    const refused = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    lane.runtime.answerUpdates(async (_target, previous) => {
      await refused;
      return {
        ok: false,
        revisionId: previous,
        diagnostics: [profileChanged],
      } as unknown as ProgramClientMountUpdateResult;
    });
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.runtime.updates).toEqual([HEAD_2]));
    // A call made while the update runs waits until the fresh instance's revision is recorded.
    const dispatch = lane.runtime.mounts[0]!.input.dispatch!;
    const call = dispatch.dispatch({
      activationId: "mca1_1",
      entryId: "server:greet",
      args: ["x"],
    });
    refuse();
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "running",
        settledHead: HEAD_2,
        runningRevision: HEAD_2,
        resetSignals: [],
        error: [
          {
            code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
            repair: { params: { reason: "profile-changed" } },
          },
        ],
      }),
    );
    expect(lane.runtime.disposals).toEqual(["rendered_1"]);
    expect(lane.runtime.mounts).toHaveLength(2);
    expect(nameOf(lane.runtime.mounts[1]!.message)).toBe(HEAD_2);
    expect(lane.runtime.mounts[1]!.input).toMatchObject({
      container: CONTAINER,
      owner: OWNER,
      entryId: "client:main",
      props: { a: 1 },
    });
    // Same activation: nothing is released or opened again; the owner records the target.
    expect(lane.gateway.opens).toEqual(["notes"]);
    expect(lane.gateway.releases).toEqual([]);
    expect(lane.gateway.reports).toEqual([{ activationId: "mca1_1", revisionId: HEAD_2 }]);
    await expect(call).resolves.toEqual({ args: ["x"] });
    expect(lane.gateway.calls).toHaveLength(1);
    // The fresh instance follows the next head in place.
    lane.runtime.answerUpdates(
      async (target) => committed(target) as unknown as ProgramClientMountUpdateResult,
    );
    newHead(lane, HEAD_3);
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ runningRevision: HEAD_3, error: null }),
    );
    expect(lane.runtime.mounts).toHaveLength(2);
    expect(lane.runtime.updates).toEqual([HEAD_2, HEAD_3]);
    // Each update names the record its mount had committed: the first instance's, then the fresh one's.
    expect(lane.gateway.updateHaves).toEqual([recordOf(HEAD_1), recordOf(HEAD_2)]);
  });

  it("stops when the fresh mount after a KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE refusal fails, with both causes, and releases the activation", async () => {
    const entryMissing = {
      code: "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED",
      fault: "user" as const,
      reason: "entry-missing",
      repair: { id: "resubmit-program", params: { reason: "entry-missing" } },
    };
    let mounts = 0;
    const lane = await running({
      result: () => {
        mounts += 1;
        if (mounts > 1)
          return { ok: false, diagnostics: [entryMissing] } as unknown as ProgramClientMountResult;
        return {
          ok: true,
          mount: {
            activationId: "rendered_1",
            programRevisionId: HEAD_1,
            update: async () => ({
              ok: false,
              revisionId: HEAD_1,
              diagnostics: [profileChanged],
            }),
            dispose: () => undefined,
          },
        } as unknown as ProgramClientMountResult;
      },
    });
    newHead(lane, HEAD_2);
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "stopped",
        runningRevision: null,
        error: [
          { code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE" },
          { code: "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED" },
        ],
      }),
    );
    expect(mounts).toBe(2);
    expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
    expect(lane.gateway.reports).toEqual([]);
  });

  it("reports the owner's final refusal in status and keeps running; head-running is silent and retried later", async () => {
    const lane = await running({ delayMs: () => 60_000 });
    lane.gateway.answerUpdates(async () => ({
      revision: 1,
      kind: "refused",
      diagnostics: [serverFailed],
    }));
    newHead(lane, HEAD_2);
    await vi.waitFor(() =>
      expect(lane.handle.status().error).toMatchObject([
        {
          code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
          repair: { params: { reason: "server-update-failed" } },
        },
      ]),
    );
    expect(lane.handle.status()).toMatchObject({
      phase: "running",
      runningRevision: HEAD_1,
      settledHead: HEAD_2,
    });
    expect(lane.runtime.updates).toEqual([]);
    expect(lane.gateway.reports).toEqual([]);

    lane.gateway.answerUpdates(async () => ({
      revision: 1,
      kind: "refused",
      diagnostics: [
        {
          ...serverFailed,
          code: "KST_PROGRAM_MOUNT_ALREADY_AT_HEAD",
          repair: {
            id: "retry-after",
            params: { ...serverFailed.repair.params, reason: "head-running" },
          },
        },
      ],
    }));
    newHead(lane, HEAD_3);
    await vi.waitFor(() => expect(lane.gateway.updates).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The earlier error stays until an update settles; head-running adds none and waits for its backoff.
    expect(lane.handle.status().error).toMatchObject([
      { repair: { params: { reason: "server-update-failed" } } },
    ]);
    expect(lane.handle.status().phase).toBe("running");
    expect(lane.gateway.updates).toHaveLength(2);
    // The final refusal of (HEAD_1, HEAD_2) was never retried.
    expect(lane.gateway.updates).toEqual(["mca1_1", "mca1_1"]);
  });

  it("runs one update per mount; a newer head read meanwhile is followed after it settles", async () => {
    const lane = await running();
    const finishes: Array<() => void> = [];
    lane.runtime.answerUpdates(
      (target) =>
        new Promise((resolve) => {
          finishes.push(() =>
            resolve(committed(target) as unknown as ProgramClientMountUpdateResult),
          );
        }),
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.runtime.updates).toEqual([HEAD_2]));
    newHead(lane, HEAD_3);
    await vi.waitFor(() => expect(lane.handle.status().settledHead).toBe(HEAD_3));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.updates).toHaveLength(1);
    finishes[0]!();
    await vi.waitFor(() => expect(lane.runtime.updates).toEqual([HEAD_2, HEAD_3]));
    finishes[1]!();
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ runningRevision: HEAD_3, settledHead: HEAD_3 }),
    );
    expect(lane.gateway.reports).toEqual([
      { activationId: "mca1_1", revisionId: HEAD_2 },
      { activationId: "mca1_1", revisionId: HEAD_3 },
    ]);
  });

  it("holds cross-host calls from the message's arrival until the report is recorded", async () => {
    const lane = await running();
    let finish!: () => void;
    lane.runtime.answerUpdates(
      (target) =>
        new Promise((resolve) => {
          finish = () => resolve(committed(target) as unknown as ProgramClientMountUpdateResult);
        }),
    );
    let record!: () => void;
    lane.gateway.answerReports(
      () =>
        new Promise((resolve) => {
          record = () => resolve({ revision: 1, kind: "recorded" });
        }),
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.runtime.updates).toEqual([HEAD_2]));
    const dispatch = lane.runtime.mounts[0]!.input.dispatch!;
    const call = dispatch.dispatch({ activationId: "mca1_1", entryId: "server:x", args: [1] });
    finish();
    await vi.waitFor(() => expect(lane.gateway.reports).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.calls).toEqual([]);
    record();
    await expect(call).resolves.toEqual({ args: [1] });
    expect(lane.gateway.calls).toEqual([
      { activationId: "mca1_1", entryId: "server:x", encodedArgs: encodedArgs([1]) },
    ]);
  });

  it("retries a temporary refusal or a gateway failure on the pending backoff, then follows", async () => {
    const delays: number[] = [];
    const lane = await running({ delays, delayMs: () => 20 });
    const pendingRefusal = {
      code: "KST_PROGRAM_ACTIVATION_NOT_READY",
      fault: "system" as const,
      message: "pending",
      repair: {
        id: "retry-after",
        params: { reason: "compatibility-pending", programId: "notes" },
      },
    };
    const answers: Array<() => Promise<ProgramUpdateResponseV1>> = [
      async () => ({ revision: 1, kind: "refused", diagnostics: [pendingRefusal] }),
      async () => {
        throw new ProgramGatewayError("gateway-unavailable", "offline");
      },
    ];
    lane.gateway.answerUpdates(async () => {
      const next = answers.shift();
      if (next !== undefined) return next();
      return { revision: 1, kind: "issued", revisionId: HEAD_2, successor: successorOf(HEAD_2) };
    });
    newHead(lane, HEAD_2);
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ runningRevision: HEAD_2, error: null }),
    );
    expect(lane.gateway.updates).toHaveLength(3);
    expect(delays).toEqual([1, 2]);
  });

  it("follows again after an image-not-current refusal only once the page installs another release", async () => {
    const delays: number[] = [];
    const lane = await running({ delays, delayMs: () => 0 });
    const notCurrent = {
      code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
      fault: "system" as const,
      message: "reload",
      repair: {
        id: "reload-current-release",
        params: { reason: "image-not-current", programId: "notes" },
      },
    };
    let refuse = true;
    lane.gateway.answerUpdates(async () =>
      refuse
        ? { revision: 1, kind: "refused", diagnostics: [notCurrent] }
        : { revision: 1, kind: "issued", revisionId: HEAD_2, successor: successorOf(HEAD_2) },
    );
    lane.runtime.answerUpdates(
      async (target) => committed(target) as unknown as ProgramClientMountUpdateResult,
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() =>
      expect(lane.handle.status().error).toMatchObject([{ code: "KST_PROGRAM_IMAGE_NOT_CURRENT" }]),
    );
    lane.controller.programChanged("notes");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // No backoff poll and no status-read retry of the same pair.
    expect(lane.gateway.updates).toEqual(["mca1_1"]);
    expect(delays).toEqual([]);
    refuse = false;
    lane.controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ runningRevision: HEAD_2, error: null }),
    );
    expect(lane.gateway.updates).toEqual(["mca1_1", "mca1_1"]);
  });

  it("follows again at once when the page installed a release while the refused update was in flight", async () => {
    const delays: number[] = [];
    const lane = await running({ delays, delayMs: () => 0 });
    const notCurrent = {
      code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
      fault: "system" as const,
      message: "reload",
      repair: {
        id: "reload-current-release",
        params: { reason: "image-not-current", programId: "notes" },
      },
    };
    let answerFirst!: () => void;
    let calls = 0;
    lane.gateway.answerUpdates(() => {
      calls += 1;
      if (calls > 1)
        return Promise.resolve({
          revision: 1,
          kind: "issued",
          revisionId: HEAD_2,
          successor: successorOf(HEAD_2),
        });
      // The owner judged the page's previous release; the page installs its successor before the answer.
      return new Promise((resolve) => {
        answerFirst = () => resolve({ revision: 1, kind: "refused", diagnostics: [notCurrent] });
      });
    });
    lane.runtime.answerUpdates(
      async (target) => committed(target) as unknown as ProgramClientMountUpdateResult,
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.gateway.updates).toHaveLength(1));
    lane.controller.releaseInstalled();
    answerFirst();
    // No later install wakes it: the release it waits for is already installed.
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ runningRevision: HEAD_2, error: null }),
    );
    expect(lane.gateway.updates).toEqual(["mca1_1", "mca1_1"]);
    expect(delays).toEqual([]);
  });

  it("stops a mount whose update does not settle in time (KST_PROGRAM_MOUNT_NOT_UPDATED update-timeout), owner or in place", async () => {
    const owner = await running({ rebindTimeoutMs: 20 });
    owner.gateway.answerUpdates(() => new Promise(() => undefined));
    newHead(owner, HEAD_2);
    await vi.waitFor(() => expect(owner.handle.status().phase).toBe("stopped"));
    expect(owner.handle.status().error).toMatchObject([
      {
        code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
        repair: { params: { reason: "update-timeout", activationId: "mca1_1" } },
      },
    ]);
    expect(owner.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);

    const page = await running({ rebindTimeoutMs: 20 });
    page.runtime.answerUpdates(() => new Promise(() => undefined));
    newHead(page, HEAD_2);
    await vi.waitFor(() => expect(page.handle.status().phase).toBe("stopped"));
    expect(page.handle.status().error).toMatchObject([
      {
        code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
        repair: { params: { reason: "update-timeout", revisionId: HEAD_2 } },
      },
    ]);
    expect(page.gateway.reports).toEqual([]);
  });

  it("stops a committed update whose report does not answer in time (KST_PROGRAM_MOUNT_NOT_UPDATED report-failed)", async () => {
    const lane = await running({ rebindTimeoutMs: 20 });
    lane.gateway.answerReports(() => new Promise(() => undefined));
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.handle.status().phase).toBe("stopped"));
    expect(lane.handle.status().error).toMatchObject([
      {
        code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
        repair: { params: { reason: "report-failed", revisionId: HEAD_2 } },
      },
    ]);
  });

  it("holds calls from the update request, before the message arrives", async () => {
    const lane = await running();
    let issue!: () => void;
    lane.gateway.answerUpdates(
      () =>
        new Promise((resolve) => {
          issue = () =>
            resolve({
              revision: 1,
              kind: "issued",
              revisionId: HEAD_2,
              successor: successorOf(HEAD_2),
            });
        }),
    );
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.gateway.updates).toHaveLength(1));
    const call = lane.runtime.mounts[0]!.input.dispatch!.dispatch({
      activationId: "mca1_1",
      entryId: "server:x",
      args: [3],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.calls).toEqual([]);
    issue();
    await expect(call).resolves.toEqual({ args: [3] });
    expect(lane.gateway.reports).toEqual([{ activationId: "mca1_1", revisionId: HEAD_2 }]);
  });

  it("stops a mount whose committed update the owner did not record (KST_PROGRAM_MOUNT_NOT_UPDATED report-failed)", async () => {
    const lane = await running();
    lane.gateway.answerReports(async () => ({
      revision: 1,
      kind: "refused",
      diagnostics: [
        {
          ...serverFailed,
          repair: {
            id: "readmit-program",
            params: { ...serverFailed.repair.params, reason: "update-not-issued" },
          },
        },
      ],
    }));
    newHead(lane, HEAD_2);
    await vi.waitFor(() => expect(lane.handle.status().phase).toBe("stopped"));
    expect(lane.handle.status().error).toMatchObject([
      {
        code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
        repair: {
          id: "readmit-program",
          params: {
            reason: "report-failed",
            programId: "notes",
            activationId: "mca1_1",
            revisionId: HEAD_2,
          },
        },
      },
      {
        code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
        repair: { params: { reason: "update-not-issued" } },
      },
    ]);
    expect(lane.runtime.disposals).toEqual(["rendered_1"]);
    expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
  });
});

// A source edit does not reset a live mount. The install announces the reveal; the
// mount reads `qualifiedFor` at the reveal and calls `onRebound` after it, whose rebind judges it.
describe("Program rebind across a source reveal", () => {
  const SUCCESSOR = Object.freeze({
    versionId: `b3:${"5".repeat(32)}`,
  }) as unknown as ProjectBrowserReleaseV1;
  const superseded = {
    code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
    fault: "system" as const,
    message: "superseded",
    repair: { id: "readmit-program", params: { reason: "image-superseded" } },
  };

  async function running(count: number, options: Parameters<typeof setup>[0] = {}) {
    const lane = setup(options);
    const handles = Array.from({ length: count }, () => lane.mount());
    await vi.waitFor(() =>
      expect(handles.every((handle) => handle.status().phase === "running")).toBe(true),
    );
    const inputs = lane.runtime.mounts.map((row) => row.input);
    return { ...lane, handles, inputs };
  }

  /** The mount's side of a followed reveal: read `qualifiedFor`, announce the follow, settle. */
  const follow = (input: ProgramClientMountInput, imageId: string, revision = HEAD_1) => {
    expect(input.qualifiedFor!(imageId, revision)).toBe(true);
    input.onRebinding!(imageId);
    input.onRebound!(imageId);
  };

  it("follows an announced reveal without waiting, and the rebind afterwards judges each mount", async () => {
    // A patch never waits for mounts.
    const { controller, gateway, handles, inputs, runtime } = await running(2);
    gateway.answerRebinds(async (activationId) =>
      activationId === "mca1_2"
        ? { revision: 1, kind: "refused", diagnostics: [suspended] }
        : { revision: 1, kind: "rebound" },
    );
    expect(controller.announceReveal(SUCCESSOR, "image-2")).toBeUndefined();
    expect(inputs[0]!.qualifiedFor!("image-3", HEAD_1)).toBe(false);

    const before = handles[0]!.status();
    follow(inputs[0]!, "image-2");
    follow(inputs[1]!, "image-2");
    await vi.waitFor(() =>
      expect(gateway.rebinds).toEqual([
        { activationId: "mca1_1", successor: SUCCESSOR },
        { activationId: "mca1_2", successor: SUCCESSOR },
      ]),
    );
    // The qualified mount's status (running revision included) is unchanged; the other stops with the owner's codes.
    await vi.waitFor(() =>
      expect(handles[1]!.status()).toMatchObject({ phase: "stopped", error: [suspended] }),
    );
    expect(handles[0]!.status()).toBe(before);
    expect(runtime.disposals).toEqual(["rendered_2"]);
    expect(gateway.releases).toEqual([{ activationIds: ["mca1_2"], keepalive: undefined }]);
  });

  it("stops at a reveal of an image nobody announced, naming only the mount's own stop", async () => {
    const idle = setup();
    idle.controller.announceReveal(SUCCESSOR, "image-2");

    const { controller, handles, inputs } = await running(1);
    controller.announceReveal(SUCCESSOR, "image-2");
    expect(inputs[0]!.qualifiedFor!("image-3", HEAD_1)).toBe(false);
    inputs[0]!.onFailure({ diagnostic: superseded } as never);
    expect(handles[0]!.status()).toMatchObject({ phase: "stopped", error: [superseded] });
  });

  it("queues cross-host calls while a rebind is in flight, and a rebind refusal stops the mount", async () => {
    const { controller, gateway, handles, inputs, runtime } = await running(1);
    controller.announceReveal(SUCCESSOR, "image-2");
    let rebound!: (answer: ProgramRebindResponseV1) => void;
    gateway.answerRebinds(
      () =>
        new Promise((resolve) => {
          rebound = resolve;
        }),
    );
    expect(inputs[0]!.qualifiedFor!("image-2", HEAD_1)).toBe(true);
    inputs[0]!.onRebound!("image-2");
    const dispatch = inputs[0]!.dispatch!;
    const queued = dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [1] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(gateway.calls).toEqual([]);
    rebound({ revision: 1, kind: "rebound" });
    await expect(queued).resolves.toEqual({ args: [1] });
    expect(gateway.calls).toHaveLength(1);

    // The next reveal's rebind is refused: the mount stops with the owner's codes and the queued call fails.
    controller.announceReveal(SUCCESSOR, "image-3");
    gateway.answerRebinds(
      () =>
        new Promise((resolve) => {
          rebound = resolve;
        }),
    );
    expect(inputs[0]!.qualifiedFor!("image-3", HEAD_1)).toBe(true);
    inputs[0]!.onRebound!("image-3");
    const failing = dispatch
      .dispatch({ activationId: "mca1_1", entryId: "server:save", args: [2] })
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(gateway.rebinds).toHaveLength(2));
    rebound({ revision: 1, kind: "refused", diagnostics: [suspended] });
    expect(await failing).toMatchObject({ code: "KST_PROGRAM_SUSPENDED", origin: "refusal" });
    expect(handles[0]!.status()).toMatchObject({ phase: "stopped", error: [suspended] });
    expect(runtime.disposals).toEqual(["rendered_1"]);
    expect(gateway.calls).toHaveLength(1);
  });

  it("holds calls from onRebinding (before any refresh) until the route move answers, and releases them on a stop", async () => {
    const { controller, gateway, handles, inputs } = await running(1);
    controller.announceReveal(SUCCESSOR, "image-2");
    let rebound!: (answer: ProgramRebindResponseV1) => void;
    gateway.answerRebinds(
      () =>
        new Promise((resolve) => {
          rebound = resolve;
        }),
    );
    const dispatch = inputs[0]!.dispatch!;
    // The mount follows the reveal: a refresh's call belongs to the successor's route already.
    expect(inputs[0]!.qualifiedFor!("image-2", HEAD_1)).toBe(true);
    inputs[0]!.onRebinding!("image-2");
    const held = dispatch.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [1] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(gateway.calls).toEqual([]);
    inputs[0]!.onRebound!("image-2");
    await vi.waitFor(() => expect(gateway.rebinds).toHaveLength(1));
    expect(gateway.calls).toEqual([]);
    rebound({ revision: 1, kind: "rebound" });
    await expect(held).resolves.toEqual({ args: [1] });

    // A mount that stops after following (its refresh failed) fails the calls it held.
    controller.announceReveal(SUCCESSOR, "image-3");
    expect(inputs[0]!.qualifiedFor!("image-3", HEAD_1)).toBe(true);
    inputs[0]!.onRebinding!("image-3");
    const failing = dispatch
      .dispatch({ activationId: "mca1_1", entryId: "server:save", args: [2] })
      .catch((error: unknown) => error);
    inputs[0]!.onFailure({ diagnostic: superseded } as never);
    expect(await failing).toMatchObject({ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT" });
    expect(handles[0]!.status().phase).toBe("stopped");
    expect(gateway.calls).toHaveLength(1);
  });

  it("follows only for the revision the mount runs, after an in-place update too", async () => {
    const { controller, gateway, inputs, handles } = await running(1);
    controller.announceReveal(SUCCESSOR, "image-2");
    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    await vi.waitFor(() => expect(handles[0]!.status().runningRevision).toBe(HEAD_2));
    expect(inputs[0]!.qualifiedFor!("image-2", HEAD_1)).toBe(false);
    expect(inputs[0]!.qualifiedFor!("image-2", HEAD_2)).toBe(true);
  });

  it("bounds a rebind: no answer in time stops the mount with KST_PROGRAM_MOUNT_NOT_REBOUND rebind-timeout and fails its queued calls", async () => {
    const { controller, gateway, handles, inputs } = await running(1, { rebindTimeoutMs: 20 });
    controller.announceReveal(SUCCESSOR, "image-2");
    gateway.answerRebinds(() => new Promise(() => undefined));
    follow(inputs[0]!, "image-2");
    const queued = inputs[0]!
      .dispatch!.dispatch({ activationId: "mca1_1", entryId: "server:save", args: [] })
      .catch((error: unknown) => error);
    expect(await queued).toMatchObject({
      code: "KST_PROGRAM_MOUNT_NOT_REBOUND",
      reason: "rebind-timeout",
    });
    expect(handles[0]!.status()).toMatchObject({
      phase: "stopped",
      error: [
        expect.objectContaining({
          code: "KST_PROGRAM_MOUNT_NOT_REBOUND",
          repair: {
            id: "readmit-program",
            params: { reason: "rebind-timeout", programId: "notes", activationId: "mca1_1" },
          },
        }),
      ],
    });
    expect(gateway.calls).toEqual([]);
    expect(gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
  });

  it("stops a mount that rebinds to an image it did not follow", async () => {
    const { gateway, handles, inputs } = await running(1);
    inputs[0]!.onRebound!("image-9");
    expect(handles[0]!.status()).toMatchObject({
      phase: "stopped",
      error: [
        expect.objectContaining({
          code: "KST_PROGRAM_MOUNT_NOT_REBOUND",
          repair: {
            id: "readmit-program",
            params: { reason: "verdict-missing", programId: "notes", activationId: "mca1_1" },
          },
        }),
      ],
    });
    expect(gateway.rebinds).toEqual([]);
  });
});

// All current browsers provisionally apply the exact qualified source candidate.
describe("Program source preview lifecycle", () => {
  const UNSAVED_1 = `mpr1_b3:${"e".repeat(32)}`;
  const UNSAVED_2 = `mpr1_b3:${"f".repeat(32)}`;
  const UNSAVED_3 = `mpr1_b3:${"0".repeat(32)}`;
  const committed = (target: string) =>
    Object.freeze({
      ok: true as const,
      revisionId: target,
      changed: [],
      removed: [],
      resets: [],
    }) as unknown as ProgramClientMountUpdateResult;
  const failed = (previous: string) =>
    Object.freeze({
      ok: false as const,
      revisionId: previous,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
          fault: "user",
          reason: "component-failed",
          repair: { id: "resubmit-program", params: { reason: "component-failed" } },
        },
      ],
    }) as unknown as ProgramClientMountUpdateResult;
  const streamed = (revisionId: string, seq: number): ProgramStreamResponseV1 => ({
    revision: 1,
    kind: "streamed",
    streamId: "s1",
    seq,
    revisionId,
    successor: successorOf(revisionId),
  });
  const ended = (
    outcome: "admitted" | "abandoned",
    revisionId: string,
  ): ProgramStreamResponseV1 => ({
    revision: 1,
    kind: "ended",
    streamId: "s1",
    outcome,
    revisionId,
    successor: successorOf(revisionId),
  });

  async function running() {
    const lane = setup();
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "running", settledHead: HEAD_1 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    lane.gateway.streamAsks.length = 0;
    return { ...lane, handle };
  }

  it("mounts saved execution before requesting a preview that started before this page joined", async () => {
    const lane = setup();
    lane.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_1 }),
    );
    expect(lane.runtime.mounts).toHaveLength(1);
    expect(lane.runtime.previews).toEqual([UNSAVED_1]);
    expect(lane.gateway.streamAsks).toEqual(["mca1_1"]);
  });

  it("applies new projection metadata even when streamed code has the same revision", async () => {
    const lane = await running();
    let candidate = streamed(UNSAVED_1, 1);
    lane.gateway.answerStreams(async () => candidate);
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.runtime.previews).toEqual([UNSAVED_1]));

    // Reconnect/repeated notices for the same directive do not run setup again.
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.gateway.streamAsks).toHaveLength(2));
    expect(lane.runtime.previews).toEqual([UNSAVED_1]);

    // A new projection, then the completed source, can retain the same program revision.
    candidate = streamed(UNSAVED_1, 2);
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.runtime.previews).toEqual([UNSAVED_1, UNSAVED_1]));
    candidate = streamed(UNSAVED_1, 3);
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.runtime.previews).toEqual([UNSAVED_1, UNSAVED_1, UNSAVED_1]),
    );
    expect(lane.handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_1 });
  });

  it("applies a candidate in place as unsaved, holds head following, and reverts in place when the stream is abandoned", async () => {
    const lane = await running();
    lane.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "running",
        streaming: true,
        runningRevision: UNSAVED_1,
        settledHead: HEAD_1,
      }),
    );
    expect(lane.runtime.updates).toEqual([UNSAVED_1]);
    expect(lane.gateway.reports).toEqual([{ activationId: "mca1_1", revisionId: UNSAVED_1 }]);
    // The candidate is applied against the saved record, so the next ask still names it, not the candidate.
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.gateway.streamHaves.length).toBeGreaterThan(1));
    expect(new Set(lane.gateway.streamHaves)).toEqual(new Set([recordOf(HEAD_1)]));

    // A saved head read while streaming is not followed; a repeated notice re-applies nothing.
    lane.gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    lane.controller.programChanged("notes");
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.handle.status().settledHead).toBe(HEAD_2));
    await vi.waitFor(() => expect(lane.gateway.streamAsks.length).toBeGreaterThanOrEqual(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.updates).toEqual([]);
    expect(lane.runtime.updates).toEqual([UNSAVED_1]);
    expect(lane.gateway.reports).toHaveLength(1);

    lane.gateway.answerStreams(async () => ended("abandoned", HEAD_1));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.gateway.reports).toContainEqual({ activationId: "mca1_1", revisionId: HEAD_1 }),
    );
    // Streaming cleared; head following resumes and moves the reverted instance to the saved head.
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ streaming: false, runningRevision: HEAD_2 }),
    );
    expect(lane.runtime.updates).toEqual([UNSAVED_1, HEAD_1, HEAD_2]);
    expect(lane.runtime.previews).toEqual([UNSAVED_1]);
    expect(lane.runtime.reversions).toEqual([HEAD_1]);
    expect(lane.gateway.updates).toEqual(["mca1_1"]);
    expect(lane.runtime.mounts).toHaveLength(1);
    expect(lane.runtime.disposals).toEqual([]);
  });

  it("reads streaming only once a candidate applied; a failed apply keeps the saved code with the error", async () => {
    const lane = await running();
    lane.runtime.answerUpdates(async (_target, previous) => failed(previous));
    lane.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    const seen: boolean[] = [];
    lane.handle.subscribe((status) => {
      seen.push(status.streaming);
    });
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.gateway.reports).toEqual([{ activationId: "mca1_1", revisionId: HEAD_1 }]),
    );
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "running",
        streaming: false,
        runningRevision: HEAD_1,
        error: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED" }],
      }),
    );
    expect(seen.every((streaming) => !streaming)).toBe(true);
  });

  it("runs one directive at a time and skips to the latest candidate when it is behind", async () => {
    const lane = await running();
    const finishes: Array<() => void> = [];
    lane.runtime.answerUpdates(
      (target) =>
        new Promise((resolve) => {
          finishes.push(() => resolve(committed(target)));
        }),
    );
    let latest = streamed(UNSAVED_1, 1);
    lane.gateway.answerStreams(async () => latest);
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.runtime.updates).toEqual([UNSAVED_1]));
    latest = streamed(UNSAVED_2, 2);
    lane.controller.programStreamed("notes");
    latest = streamed(UNSAVED_3, 3);
    lane.controller.programStreamed("notes");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.streamAsks).toHaveLength(1);
    finishes[0]!();
    await vi.waitFor(() => expect(lane.runtime.updates).toEqual([UNSAVED_1, UNSAVED_3]));
    finishes[1]!();
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_3 }),
    );
    expect(lane.gateway.streamAsks).toHaveLength(2);
    expect(lane.gateway.reports.map((row) => row.revisionId)).toEqual([UNSAVED_1, UNSAVED_3]);
  });

  it("follows the admitted head in place; a head that does not apply is followed by the owner's revert", async () => {
    const lane = await running();
    lane.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_1 }),
    );

    // The admitted head fails in place; the page asks again and the owner answers the revert.
    lane.gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    const answers = [ended("admitted", HEAD_2), ended("admitted", HEAD_1)];
    lane.gateway.answerStreams(async () => answers.shift() ?? { revision: 1, kind: "idle" });
    lane.runtime.answerUpdates(async (target, previous) =>
      target === HEAD_2 ? failed(previous) : committed(target),
    );
    lane.controller.programStreamed("notes");
    // Then head following resumes on the saved revision; its own update to HEAD_2 fails the same way.
    await vi.waitFor(() =>
      expect(lane.gateway.reports.map((row) => row.revisionId)).toEqual([
        UNSAVED_1,
        HEAD_1,
        HEAD_1,
      ]),
    );
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "running",
        streaming: false,
        runningRevision: HEAD_1,
      }),
    );
    expect(lane.runtime.updates).toEqual([UNSAVED_1, HEAD_2, HEAD_2]);
    expect(lane.runtime.reversions).toEqual([HEAD_1]);
    expect(lane.gateway.updates).toEqual(["mca1_1"]);
    expect(lane.runtime.disposals).toEqual([]);

    // A clean admitted end lands on the head directly.
    const clean = await running();
    clean.gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    clean.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    clean.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(clean.handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_1 }),
    );
    clean.gateway.answerStreams(async () => ended("admitted", HEAD_2));
    clean.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(clean.handle.status()).toMatchObject({
        streaming: false,
        runningRevision: HEAD_2,
        settledHead: HEAD_2,
      }),
    );
    expect(clean.runtime.updates).toEqual([UNSAVED_1, HEAD_2]);
    // The head was delivered through the stream's end: no separate head update.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(clean.gateway.updates).toEqual([]);
  });

  it("stops a mount that still runs streamed code after an abandoned end (KST_PROGRAM_PREVIEW_REVERT_FAILED revert-failed)", async () => {
    const lane = await running();
    lane.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_1 }),
    );
    lane.runtime.answerReverts(async (_target, previous) => failed(previous));
    lane.gateway.answerStreams(async () => ended("abandoned", HEAD_1));
    // The end notice was missed; the reconnect asks for it.
    lane.controller.feedOpened();
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "stopped",
        error: [
          {
            code: "KST_PROGRAM_PREVIEW_REVERT_FAILED",
            repair: {
              id: "readmit-program",
              params: {
                reason: "revert-failed",
                programId: "notes",
                streamId: "s1",
                activationId: "mca1_1",
              },
            },
          },
        ],
      }),
    );
    expect(lane.runtime.disposals).toEqual(["rendered_1"]);
    expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
  });

  it("asks again on the backoff after a gateway failure, and stops streamed code the owner finally refuses", async () => {
    const lane = await running();
    let fail = true;
    lane.gateway.answerStreams(async () => {
      if (fail) {
        fail = false;
        throw new ProgramGatewayError("gateway-unavailable", "offline");
      }
      return streamed(UNSAVED_1, 1);
    });
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        streaming: true,
        runningRevision: UNSAVED_1,
        error: null,
      }),
    );
    expect(lane.gateway.streamAsks).toHaveLength(2);

    const unresolved = {
      code: "KST_PROGRAM_CLIENT_ROSTER_STALE",
      fault: "user" as const,
      message: "roster changed",
      repair: { id: "readmit-program", params: { reason: "roster-changed" } },
    };
    lane.gateway.answerStreams(async () => ({
      revision: 1,
      kind: "refused",
      diagnostics: [unresolved],
    }));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "stopped",
        error: [{ code: "KST_PROGRAM_CLIENT_ROSTER_STALE" }],
      }),
    );
    expect(lane.runtime.disposals).toEqual(["rendered_1"]);
  });

  it("stops when neither the admitted head nor the revert takes the instance off streamed code", async () => {
    const lane = await running();
    lane.gateway.answerStreams(async () => streamed(UNSAVED_1, 1));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED_1 }),
    );
    const answers = [ended("admitted", HEAD_2), ended("admitted", HEAD_1)];
    lane.gateway.answerStreams(async () => answers.shift() ?? { revision: 1, kind: "idle" });
    lane.runtime.answerReverts(async (_target, previous) => failed(previous));
    lane.controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(lane.handle.status()).toMatchObject({
        phase: "stopped",
        error: [
          {
            code: "KST_PROGRAM_PREVIEW_REVERT_FAILED",
            repair: { params: { reason: "revert-failed" } },
          },
        ],
      }),
    );
    expect(lane.runtime.updates).toEqual([UNSAVED_1]);
    expect(lane.runtime.reversions).toEqual([HEAD_1, HEAD_1]);
    expect(lane.gateway.streamAsks).toHaveLength(3);
  });

  it("asks only for the named program's running mounts; an idle answer changes nothing", async () => {
    const lane = await running();
    const other = lane.mount("other");
    await vi.waitFor(() => expect(other.status().phase).toBe("running"));
    await vi.waitFor(() => expect(lane.gateway.streamAsks).toEqual(["mca1_2"]));
    lane.gateway.streamAsks.length = 0;
    lane.controller.programStreamed("notes");
    await vi.waitFor(() => expect(lane.gateway.streamAsks).toEqual(["mca1_1"]));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.streamAsks).toEqual(["mca1_1"]);
    expect(lane.handle.status()).toMatchObject({ streaming: false, runningRevision: HEAD_1 });
    expect(lane.runtime.updates).toEqual([]);
    expect(lane.gateway.reports).toEqual([]);
  });
});

// A mount an island successor's Frames create races the page's release install.
describe("Program reopen after an island successor's release install", () => {
  const imageDiagnostic = (reason: string, bound: string, installed: string) => ({
    code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
    fault: "system",
    reason,
    repair: {
      id: "readmit-program",
      params: { reason, boundReleaseImageId: bound, installedReleaseImageId: installed },
    },
  });
  const OLD = "b3:old-image";
  const NEW = "b3:new-image";

  function reopening(
    first: (input: ProgramClientMountInput) => ProgramClientMountResult | undefined,
  ) {
    let calls = 0;
    let current = NEW;
    const lane = setup({
      bind: false,
      result: (input) => {
        calls += 1;
        const answer = first(input);
        if (answer !== undefined) return answer;
        return {
          ok: true,
          mount: {
            activationId: `rendered_${String(calls)}`,
            programRevisionId: HEAD_1,
            async update() {
              throw new Error("no update");
            },
            dispose() {
              lane.runtime.disposals.push(`rendered_${String(calls)}`);
            },
          },
        } as unknown as ProgramClientMountResult;
      },
    });
    lane.controller.bindLibrary({
      installProgramHost: () => undefined,
      installedClientImagePort: { current: () => ({ releaseImageId: current }) },
    });
    return {
      ...lane,
      calls: () => calls,
      setCurrent: (next: string) => {
        current = next;
      },
    };
  }

  it("releases a bind refused for another installed image and opens again once the release is installed", async () => {
    let refuse = true;
    const lane = reopening(() => {
      if (!refuse) return undefined;
      refuse = false;
      return {
        ok: false,
        diagnostics: [imageDiagnostic("image-mismatch", OLD, NEW)],
      } as unknown as ProgramClientMountResult;
    });
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]),
    );
    expect(handle.status()).toMatchObject({
      phase: "starting",
      error: [{ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT" }],
    });
    expect(lane.gateway.opens).toEqual(["notes"]);
    lane.controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "running",
        runningRevision: HEAD_1,
        error: null,
      }),
    );
    expect(lane.gateway.opens).toEqual(["notes", "notes"]);
    expect(lane.gateway.releases).toHaveLength(1);
  });

  it("opens again at once when the release was installed while the refused open ran", async () => {
    let refuse = true;
    const lane = reopening(() => {
      if (!refuse) return undefined;
      refuse = false;
      // The page installs its release while this mount binds.
      lane.controller.releaseInstalled();
      return {
        ok: false,
        diagnostics: [imageDiagnostic("image-mismatch", OLD, NEW)],
      } as unknown as ProgramClientMountResult;
    });
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "running", error: null }),
    );
    expect(lane.gateway.opens).toEqual(["notes", "notes"]);
  });

  it("reopens once per installed image: the same refusal again stops the mount", async () => {
    const lane = reopening(
      () =>
        ({
          ok: false,
          diagnostics: [imageDiagnostic("image-mismatch", OLD, NEW)],
        }) as unknown as ProgramClientMountResult,
    );
    const handle = lane.mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("starting"));
    await vi.waitFor(() => expect(lane.gateway.releases).toHaveLength(1));
    lane.controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "stopped",
        error: [{ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT" }],
      }),
    );
    lane.controller.releaseInstalled();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.opens).toEqual(["notes", "notes"]);
    expect(lane.gateway.releases).toHaveLength(2);
    // A refusal for the image the message names itself is no race: it stops at once.
    const same = reopening(
      () =>
        ({
          ok: false,
          diagnostics: [imageDiagnostic("image-mismatch", NEW, OLD)],
        }) as unknown as ProgramClientMountResult,
    );
    const other = same.mount();
    await vi.waitFor(() => expect(other.status().phase).toBe("stopped"));
    expect(same.gateway.opens).toEqual(["notes"]);
  });

  it("reopens a mount stopped at a reveal it did not follow, and stops one that followed", async () => {
    const lane = reopening(() => undefined);
    const handle = lane.mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    // Still opening at the reveal: it did not follow.
    lane.runtime.mounts[0]!.input.onFailure!({
      diagnostic: imageDiagnostic("rebind-unqualified", OLD, NEW),
    } as never);
    expect(handle.status()).toMatchObject({
      phase: "starting",
      runningRevision: null,
      error: [{ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT" }],
    });
    expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
    lane.controller.releaseInstalled();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "running", error: null }),
    );
    expect(lane.gateway.opens).toEqual(["notes", "notes"]);
    // The same installed image again: no second reopen.
    lane.runtime.mounts[1]!.input.onFailure!({
      diagnostic: imageDiagnostic("rebind-unqualified", OLD, NEW),
    } as never);
    expect(handle.status().phase).toBe("stopped");

    // A mount that followed the reveal and then failed stops for good.
    const judged = reopening(() => undefined);
    const mounted = judged.mount();
    await vi.waitFor(() => expect(mounted.status().phase).toBe("running"));
    judged.controller.announceReveal({} as ProjectBrowserReleaseV1, NEW);
    expect(judged.runtime.mounts[0]!.input.qualifiedFor!(NEW, HEAD_1)).toBe(true);
    judged.runtime.mounts[0]!.input.onFailure!({
      diagnostic: imageDiagnostic("rebind-failed", OLD, NEW),
    } as never);
    expect(mounted.status()).toMatchObject({
      phase: "stopped",
      error: [{ code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT" }],
    });
    expect(judged.gateway.opens).toEqual(["notes"]);
  });
});

// A mount of a program whose first generation run is still running waits for it.
describe("Program mount waiting for a pending generation reservation", () => {
  const missing = Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: "missing",
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "missing", programId: "notes", currentHead: null }),
    }),
  });
  const refusedMissing: ProgramOpenResponseV1 = {
    revision: 1,
    kind: "refused",
    diagnostics: [missing],
  };

  /** Generation reads answering `reservations` in order, the last one repeating. */
  function reservations(
    ...answers: Array<"pending" | "fulfilled" | "unfulfilled" | null | Error | "unreadable">
  ) {
    const reads: string[] = [];
    let beforeAnswer: (() => void) | undefined;
    const generation: ProgramGenerationGatewayPort["generation"] = async (programId) => {
      reads.push(programId);
      beforeAnswer?.();
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer instanceof Error) throw answer;
      if (answer === "unreadable") {
        return {
          revision: 1,
          kind: "generation",
          programId,
          head: null,
          persistence: "durable",
          settledHead: null,
          savedHead: null,
          reservation: null,
          run: null,
          asking: false,
          generationUnavailable: unreadable,
        };
      }
      return {
        revision: 1,
        kind: "generation",
        programId,
        head: null,
        persistence: "durable",
        settledHead: null,
        savedHead: null,
        reservation: answer,
        run: null,
        asking: false,
      };
    };
    return {
      reads,
      generation,
      during(next: () => void) {
        beforeAnswer = next;
      },
    };
  }
  const unreadable = Object.freeze({
    code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
    fault: "system" as const,
    message: "unreadable",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason: "read-failed", programId: "notes" }),
    }),
  });

  it("stays starting while the reservation is pending and opens on the run's generation event", async () => {
    const generation = reservations("pending");
    const { gateway, mount, controller, statuses } = setup({
      open: [refusedMissing],
      generation: generation.generation,
      delayMs: () => 60_000,
    });
    gateway.setHeads([]);
    const handle = mount();
    await vi.waitFor(() => expect(generation.reads).toEqual(["notes"]));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(handle.status()).toMatchObject({
      phase: "starting",
      compatibility: "missing",
      error: [{ code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "missing" } } }],
    });
    expect(gateway.opens).toEqual(["notes"]);
    // The run saved: its generation event reopens the mount.
    gateway.setHeads([
      { programId: "notes", head: HEAD_1, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.generationChanged("other");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(gateway.opens).toEqual(["notes"]);
    controller.generationChanged("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "running",
        runningRevision: HEAD_1,
        error: null,
      }),
    );
    expect(gateway.opens).toEqual(["notes", "notes"]);
    expect(statuses.some((status) => status.phase === "stopped")).toBe(false);
  });

  it("opens when a change event or a reconnect reports the program, without a generation event", async () => {
    const generation = reservations("pending");
    const { gateway, mount, controller } = setup({
      open: [refusedMissing, refusedMissing],
      generation: generation.generation,
      delayMs: () => 60_000,
    });
    gateway.setHeads([]);
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().compatibility).toBe("missing"));
    await vi.waitFor(() => expect(generation.reads).toHaveLength(1));
    // A reconnect reopens it; still missing and pending, it waits again.
    controller.feedOpened();
    await vi.waitFor(() => expect(generation.reads).toHaveLength(2));
    expect(handle.status().phase).toBe("starting");
    // The save's change event: the status read shows the head and the mount opens.
    gateway.setHeads([
      { programId: "notes", head: HEAD_1, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toEqual(["notes", "notes", "notes"]);
  });

  it("stops with the refusal once the run settled without a save", async () => {
    const generation = reservations("pending", "unfulfilled");
    const { gateway, mount, controller } = setup({
      open: [refusedMissing, refusedMissing],
      generation: generation.generation,
      delayMs: () => 60_000,
    });
    gateway.setHeads([]);
    const handle = mount();
    await vi.waitFor(() => expect(generation.reads).toHaveLength(1));
    controller.generationChanged("notes");
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    expect(handle.status()).toMatchObject({
      compatibility: "missing",
      error: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
    expect(gateway.opens).toEqual(["notes", "notes"]);
    controller.generationChanged("notes");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(gateway.opens).toHaveLength(2);
  });

  it("stops at once without a reservation, and with a coded fault when the read fails", async () => {
    const none = reservations(null);
    const first = setup({ open: [refusedMissing], generation: none.generation });
    first.gateway.setHeads([]);
    const unreserved = first.mount();
    await vi.waitFor(() => expect(unreserved.status().phase).toBe("stopped"));
    expect(unreserved.status().error?.map((diagnostic) => diagnostic.code)).toEqual([
      "KST_PROGRAM_HEAD_CONFLICT",
    ]);

    const failing = reservations(new ProgramGatewayError("gateway-unavailable", "offline"));
    const second = setup({ open: [refusedMissing], generation: failing.generation });
    second.gateway.setHeads([]);
    const unread = second.mount();
    await vi.waitFor(() => expect(unread.status().phase).toBe("stopped"));
    expect(unread.status().error?.map((diagnostic) => diagnostic.code)).toEqual([
      "KST_PROGRAM_HEAD_CONFLICT",
      "KST_PROGRAM_MOUNT_HOST_FAILED",
    ]);
  });

  it("re-opens a waiting mount on the capped pending backoff, without any notice", async () => {
    const delays: number[] = [];
    const generation = reservations("pending");
    const { gateway, mount } = setup({
      open: [refusedMissing, refusedMissing],
      generation: generation.generation,
      delays,
      delayMs: () => 5,
    });
    gateway.setHeads([]);
    const handle = mount();
    // Two refusals wait on the timer; the third open succeeds.
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toEqual(["notes", "notes", "notes"]);
    expect(delays).toEqual([1, 2]);
  });

  it("stops with the refusal and the record's fault when the read reports generation unavailable", async () => {
    const generation = reservations("unreadable");
    const { gateway, mount } = setup({
      open: [refusedMissing],
      generation: generation.generation,
      delayMs: () => 60_000,
    });
    gateway.setHeads([]);
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    expect(handle.status().error?.map((diagnostic) => diagnostic.code)).toEqual([
      "KST_PROGRAM_HEAD_CONFLICT",
      "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
    ]);
    expect(gateway.opens).toEqual(["notes"]);
  });

  it("opens again at once when a notice of its program arrived during the read; another program's does not", async () => {
    const generation = reservations("pending");
    const { gateway, mount, controller } = setup({
      open: [refusedMissing, refusedMissing, refusedMissing],
      generation: generation.generation,
      delayMs: () => 60_000,
    });
    gateway.setHeads([]);
    // During the first read: a notice of another program only; the mount waits.
    generation.during(() => {
      controller.generationChanged("other");
    });
    const handle = mount();
    await vi.waitFor(() => expect(generation.reads).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(gateway.opens).toEqual(["notes"]);
    // During the next read: its own program's notice. Nothing is waiting yet, so only the epoch
    // shows it, and the mount opens again at once instead of waiting.
    generation.during(() => {
      controller.generationChanged("notes");
      generation.during(() => undefined);
    });
    controller.feedOpened();
    await vi.waitFor(() => expect(generation.reads).toHaveLength(3));
    expect(gateway.opens).toEqual(["notes", "notes", "notes"]);
    expect(handle.status().phase).toBe("starting");
  });

  it("opens once more when the run saved between the refusal and the read", async () => {
    const generation = reservations("fulfilled");
    const { gateway, mount } = setup({
      open: [refusedMissing],
      generation: generation.generation,
      delayMs: () => 60_000,
    });
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toEqual(["notes", "notes"]);
  });
});

describe("Program gateway transport", () => {
  const PROJECT_ID = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const revisionBytes = new TextEncoder().encode("{}");
  const styleBytes = new TextEncoder().encode("body{}");
  const digest = (bytes: Uint8Array) => hashCanonicalId("b3:", bytes) as `b3:${string}`;
  const release = Object.freeze({
    projectId: PROJECT_ID,
    versionId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    publicationRef: `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    revision: {
      path: "/assets/client-revision.json",
      digest: digest(revisionBytes),
      bytes: 2,
      mediaType: "application/json",
    },
    stylesheet: {
      path: `/__karst/stylesheet/input/${digest(styleBytes)}`,
      digest: digest(styleBytes),
      bytes: 6,
      mediaType: "text/css",
    },
  }) as unknown as ProjectBrowserReleaseV1;
  const headers = {
    [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
  };
  const bootstrap = {
    revision: 2 as const,
    browserOrigin: "http://127.0.0.1:4411",
    browserClientId: `pbc1_${"6".repeat(32)}`,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
  };

  function transport(answer: (url: string, init: RequestInit) => Response) {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const created = createProjectBrowserTransport({
      bootstrap: bootstrap as never,
      fetch: (async (input: unknown, init: RequestInit) => {
        const url = String(input);
        sent.push({ url, init });
        return answer(url, init);
      }) as unknown as typeof fetch,
    });
    return { sent, gateway: created.programGateway(() => release) };
  }

  it("posts with the exact release headers and admits the owner's coded refusal", async () => {
    const { sent, gateway } = transport((url) =>
      url.endsWith("/open")
        ? Response.json(
            { revision: 1, kind: "refused", diagnostics: [pending] },
            { status: 409, headers },
          )
        : Response.json({ revision: 1, kind: "released" }, { headers }),
    );
    await expect(gateway.open("notes", 500)).resolves.toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [pending],
    });
    await gateway.release(["mca1_1"], true);
    expect(sent[0]!.url).toBe("http://127.0.0.1:4411/__karst/program/open");
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
      revision: 1,
      programId: "notes",
      waitMs: 500,
    });
    const sentHeaders = new Headers(sent[0]!.init.headers);
    expect(sentHeaders.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(release.versionId);
    expect(sentHeaders.get(PROJECT_BROWSER_STYLESHEET_HEADER)).toBe(release.stylesheet.digest);
    expect(sent[1]!.init.keepalive).toBe(true);
  });

  it("turns an HTTP refusal, a mismatched release or an unrequested status into a gateway error", async () => {
    const refused = transport(() => new Response("project-release-refused", { status: 409 }));
    await expect(refused.gateway.open("notes")).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
    const foreign = transport(() =>
      Response.json(
        { revision: 1, kind: "status", statuses: [] },
        {
          headers: {
            ...headers,
            [PROJECT_BROWSER_VERSION_HEADER]: `b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          },
        },
      ),
    );
    await expect(foreign.gateway.status(["notes"])).rejects.toBeInstanceOf(ProgramGatewayError);
    const extra = transport(() =>
      Response.json(
        {
          revision: 1,
          kind: "status",
          statuses: [
            { programId: "other", head: HEAD_1, eligibility: "eligible", diagnostics: [] },
          ],
        },
        { headers },
      ),
    );
    await expect(extra.gateway.status(["notes"])).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
  });

  it("posts encoded call material and refuses raw or noncanonical successful answers", async () => {
    const lane = transport(() =>
      Response.json(
        { revision: 1, kind: "returned", encodedResult: ENCODED_UNIT_RESULT },
        { headers },
      ),
    );
    const request = { activationId: "mca1_1", entryId: "server:x", encodedArgs: encodedArgs([]) };
    await expect(lane.gateway.call(request)).resolves.toEqual({
      revision: 1,
      kind: "returned",
      encodedResult: ENCODED_UNIT_RESULT,
    });
    expect(JSON.parse(lane.sent[0]!.init.body as string)).toEqual({ revision: 1, ...request });
    for (const answer of [
      { revision: 1, kind: "returned", value: null },
      { revision: 1, kind: "returned", encodedResult: "karst.server-operation.v1/value\n{ }" },
    ]) {
      const invalid = transport(() => Response.json(answer, { headers }));
      await expect(invalid.gateway.call(request)).rejects.toMatchObject({
        reason: "gateway-unavailable",
      });
    }
  });

  it("posts rebind naming the successor and admits the owner's coded refusal", async () => {
    const successor = Object.freeze({
      ...release,
      versionId: `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }) as ProjectBrowserReleaseV1;
    const { sent, gateway } = transport(() =>
      Response.json(
        { revision: 1, kind: "refused", diagnostics: [suspended] },
        { status: 409, headers },
      ),
    );
    await expect(gateway.rebind("mca1_1", successor)).resolves.toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [suspended],
    });
    expect(sent.map((row) => row.url)).toEqual(["http://127.0.0.1:4411/__karst/program/rebind"]);
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
      revision: 1,
      activationId: "mca1_1",
      successor,
    });
    // The headers name the installed release, not the successor.
    expect(new Headers(sent[0]!.init.headers).get(PROJECT_BROWSER_VERSION_HEADER)).toBe(
      release.versionId,
    );
  });

  it("posts update and updated for one activation and admits the owner's coded refusal", async () => {
    const { sent, gateway } = transport((url, init) => {
      const body = JSON.parse(init.body as string) as { activationId: string };
      if (url.endsWith("/update")) {
        return body.activationId === "mca1_1"
          ? Response.json(
              { revision: 1, kind: "issued", revisionId: HEAD_2, successor: successorOf(HEAD_2) },
              { headers },
            )
          : Response.json(
              { revision: 1, kind: "refused", diagnostics: [suspended] },
              { status: 409, headers },
            );
      }
      return body.activationId === "mca1_1"
        ? Response.json({ revision: 1, kind: "recorded" }, { headers })
        : // A 200 status with a refusal body disagrees: no valid answer.
          Response.json({ revision: 1, kind: "refused", diagnostics: [suspended] }, { headers });
    });
    await expect(gateway.update("mca1_1", recordOf(HEAD_1))).resolves.toEqual({
      revision: 1,
      kind: "issued",
      revisionId: HEAD_2,
      successor: successorOf(HEAD_2),
    });
    await expect(gateway.update("mca1_2", recordOf(HEAD_1))).resolves.toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [suspended],
    });
    await expect(gateway.updated("mca1_1", HEAD_2)).resolves.toEqual({
      revision: 1,
      kind: "recorded",
    });
    await expect(gateway.updated("mca1_2", HEAD_2)).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
    expect(sent.map((row) => row.url.slice("http://127.0.0.1:4411".length))).toEqual([
      "/__karst/program/update",
      "/__karst/program/update",
      "/__karst/program/updated",
      "/__karst/program/updated",
    ]);
    expect(JSON.parse(sent[2]!.init.body as string)).toEqual({
      revision: 1,
      activationId: "mca1_1",
      revisionId: HEAD_2,
    });
    expect(new Headers(sent[0]!.init.headers).get(PROJECT_BROWSER_VERSION_HEADER)).toBe(
      release.versionId,
    );
    // The update names the record the page runs; the report carries no code and names none.
    expect(new Headers(sent[0]!.init.headers).get(INTERPRETED_HAVE_HEADER_V1)).toBe(
      recordOf(HEAD_1),
    );
    expect(new Headers(sent[2]!.init.headers).get(INTERPRETED_HAVE_HEADER_V1)).toBeNull();
  });

  it("posts stream for one activation, admits the owner's coded refusal, and refuses a malformed directive", async () => {
    const answers: Response[] = [
      Response.json({ revision: 1, kind: "idle" }, { headers }),
      Response.json(
        {
          revision: 1,
          kind: "streamed",
          streamId: "s1",
          seq: 1,
          revisionId: HEAD_2,
          successor: successorOf(HEAD_2),
        },
        { headers },
      ),
      Response.json(
        {
          revision: 1,
          kind: "ended",
          streamId: "s1",
          outcome: "abandoned",
          revisionId: HEAD_1,
          successor: successorOf(HEAD_1),
        },
        { headers },
      ),
      Response.json(
        { revision: 1, kind: "refused", diagnostics: [suspended] },
        { status: 409, headers },
      ),
      Response.json(
        {
          revision: 1,
          kind: "streamed",
          streamId: "s1",
          seq: 0,
          revisionId: HEAD_2,
          successor: successorOf(HEAD_2),
        },
        { headers },
      ),
      Response.json(
        {
          revision: 1,
          kind: "ended",
          streamId: "s1",
          outcome: "kept",
          revisionId: HEAD_1,
          successor: successorOf(HEAD_1),
        },
        { headers },
      ),
    ];
    const { sent, gateway } = transport(() => answers.shift()!);
    await expect(gateway.stream("mca1_1", recordOf(HEAD_1))).resolves.toEqual({
      revision: 1,
      kind: "idle",
    });
    await expect(gateway.stream("mca1_1", recordOf(HEAD_1))).resolves.toEqual({
      revision: 1,
      kind: "streamed",
      streamId: "s1",
      seq: 1,
      revisionId: HEAD_2,
      successor: successorOf(HEAD_2),
    });
    await expect(gateway.stream("mca1_1", recordOf(HEAD_1))).resolves.toEqual({
      revision: 1,
      kind: "ended",
      streamId: "s1",
      outcome: "abandoned",
      revisionId: HEAD_1,
      successor: successorOf(HEAD_1),
    });
    await expect(gateway.stream("mca1_1", recordOf(HEAD_1))).resolves.toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [suspended],
    });
    await expect(gateway.stream("mca1_1", recordOf(HEAD_1))).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
    await expect(gateway.stream("mca1_1", recordOf(HEAD_1))).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
    expect(sent[0]!.url).toBe("http://127.0.0.1:4411/__karst/program/stream");
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
      revision: 1,
      activationId: "mca1_1",
    });
    expect(new Headers(sent[0]!.init.headers).get(INTERPRETED_HAVE_HEADER_V1)).toBe(
      recordOf(HEAD_1),
    );
  });
});

describe("Program explicit Repair", () => {
  const unusedStatus: ProgramGenerationGatewayPort["generation"] = async () => {
    throw new Error("not read here");
  };

  function repairing(answer: ProgramGenerationGatewayPort["repair"]) {
    const requests: unknown[] = [];
    const controller = createProgramController({
      gateway: fakeGateway().port,
      loadRuntime: async () => fakeRuntime().module,
      generation: {
        generation: unusedStatus,
        async repair(request, signal) {
          requests.push(request);
          return answer(request, signal);
        },
      },
    });
    return { controller, requests };
  }

  it("exposes repair only with a generation port that repairs", () => {
    expect(
      createProgramController({
        gateway: fakeGateway().port,
        loadRuntime: async () => fakeRuntime().module,
      }).repair,
    ).toBeUndefined();
    expect(
      createProgramController({
        gateway: fakeGateway().port,
        loadRuntime: async () => fakeRuntime().module,
        generation: { generation: unusedStatus },
      }).repair,
    ).toBeUndefined();
  });

  it("sends one application-origin repair for the displayed head and answers the started run", async () => {
    const { controller, requests } = repairing(async () => ({
      revision: 1,
      kind: "started",
      programId: "notes",
      runId: "mgr1_9",
    }));
    expect(
      await controller.repair!({
        programId: "notes",
        expectedHead: HEAD_1,
        problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED: threw",
      }),
    ).toEqual({ ok: true, runId: "mgr1_9" });
    expect(requests).toEqual([
      {
        programId: "notes",
        origin: "application",
        expectedHead: HEAD_1,
        problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED: threw",
      },
    ]);
  });

  it("answers the runner's refusal and a gateway failure as coded results, never a throw", async () => {
    const stale = {
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user" as const,
      message: "stale",
      repair: {
        id: "refresh-program-head",
        params: { reason: "stale-head", programId: "notes", currentHead: HEAD_2 },
      },
    };
    const refused = repairing(async () => ({
      revision: 1,
      kind: "refused",
      programId: "notes",
      diagnostic: stale,
      run: null,
    }));
    expect(await refused.controller.repair!({ programId: "notes", expectedHead: HEAD_1 })).toEqual({
      ok: false,
      diagnostic: stale,
    });
    const offline = repairing(async () => {
      throw new ProgramGatewayError("gateway-unavailable", "offline");
    });
    const failed = await offline.controller.repair!({ programId: "notes", expectedHead: HEAD_1 });
    expect(failed.ok === false && failed.diagnostic.code).toBe("KST_PROGRAM_MOUNT_HOST_FAILED");
    expect(failed.ok === false && failed.diagnostic.repair.params?.reason).toBe(
      "gateway-unavailable",
    );
  });
});

describe("Program stopped mount reopening on a new saved head", () => {
  const threw = Object.freeze({
    code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
    fault: "user" as const,
    message: "threw",
    repair: { id: "resubmit-program", params: { reason: "aborted" } },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("reopens on exactly the stops the served runtime offers Repair for", () => {
    expect([...REOPEN_ON_NEW_HEAD_CODES].sort()).toEqual([...REPAIRABLE_STOP_CODES].sort());
  });

  it("reopens a program-fault stop once a different head is saved; the same head keeps it stopped", async () => {
    const { controller, gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    runtime.mounts[0]!.input.onFailure({ diagnostic: threw } as never);
    expect(handle.status()).toMatchObject({ phase: "stopped", runningRevision: HEAD_1 });

    // Reads of the head it stopped on, by a change event or a reconnect, never reopen it.
    controller.programChanged("notes");
    controller.feedOpened();
    await settle();
    expect(handle.status().phase).toBe("stopped");
    expect(gateway.opens).toEqual(["notes"]);

    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    expect(gateway.opens).toEqual(["notes", "notes"]);
    expect(handle.status().error).toBeNull();
    expect(runtime.mounts).toHaveLength(2);
  });

  it("reopens once per new head: a stop on that head again stays stopped", async () => {
    const at = (revisionId: string) => ({
      revision: 1 as const,
      kind: "refused" as const,
      diagnostics: [
        {
          code: "KST_PROGRAM_SUSPENDED",
          fault: "user" as const,
          message: "suspended",
          repair: {
            id: "resubmit-program",
            params: { reason: "suspended", programId: "notes", revisionId },
          },
        },
      ],
    });
    const { controller, gateway, mount } = setup({ open: [at(HEAD_1), at(HEAD_2)] });
    gateway.setHeads([
      { programId: "notes", head: HEAD_1, eligibility: "suspended", diagnostics: [] },
    ]);
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    await settle();
    expect(gateway.opens).toEqual(["notes"]);

    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "suspended", diagnostics: [] },
    ]);
    // A run that saved: its generation event reads the head for the stopped mount.
    controller.generationChanged("notes");
    await vi.waitFor(() => expect(gateway.opens).toEqual(["notes", "notes"]));
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    controller.programChanged("notes");
    controller.feedOpened();
    await settle();
    expect(gateway.opens).toEqual(["notes", "notes"]);
    expect(handle.status().error?.[0]?.repair.params?.revisionId).toBe(HEAD_2);
  });

  it("reopens a KST_PROGRAM_HEAD_CONFLICT missing stop on the program's first saved head (a later run saved after an unsaved one)", async () => {
    const missing = {
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user" as const,
      message: "missing",
      repair: {
        id: "refresh-program-head",
        params: { reason: "missing", programId: "notes", currentHead: null },
      },
    };
    const refused: ProgramOpenResponseV1 = {
      revision: 1,
      kind: "refused",
      diagnostics: [missing],
    };
    const answers: Array<"pending" | "unfulfilled"> = ["pending", "unfulfilled"];
    const generation: ProgramGenerationGatewayPort["generation"] = async (programId) => ({
      revision: 1,
      kind: "generation",
      programId,
      head: null,
      persistence: "durable",
      settledHead: null,
      savedHead: null,
      reservation: answers.length > 1 ? answers.shift()! : answers[0]!,
      run: null,
      asking: false,
    });
    const { controller, gateway, mount } = setup({
      open: [refused, refused],
      generation,
      delayMs: () => 60_000,
    });
    gateway.setHeads([]);
    const handle = mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "starting", compatibility: "missing" }),
    );
    // The first run exhausts: the reservation is unfulfilled and the mount stops.
    controller.generationChanged("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "stopped",
        error: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
      }),
    );
    controller.feedOpened();
    await settle();
    expect(gateway.opens).toEqual(["notes", "notes"]);

    // The application generates again and that run saves: the mount opens and runs.
    gateway.setHeads([
      { programId: "notes", head: HEAD_1, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.generationChanged("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "running",
        runningRevision: HEAD_1,
        error: null,
      }),
    );
    expect(gateway.opens).toEqual(["notes", "notes", "notes"]);
  });

  it("a stop while running streamed, unsaved code waits for a saved head other than the saved one", async () => {
    const UNSAVED = `mpr1_b3:${"e".repeat(32)}`;
    const { controller, gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    gateway.answerStreams(async () => ({
      revision: 1,
      kind: "streamed",
      streamId: "s1",
      seq: 1,
      revisionId: UNSAVED,
      successor: successorOf(UNSAVED),
    }));
    controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ streaming: true, runningRevision: UNSAVED }),
    );
    runtime.mounts[0]!.input.onFailure({ diagnostic: threw } as never);
    expect(handle.status().phase).toBe("stopped");
    // The saved head is unchanged: the candidate it ran is not what it stopped "on".
    controller.programChanged("notes");
    await settle();
    expect(handle.status().phase).toBe("stopped");
    expect(gateway.opens).toEqual(["notes"]);
    gateway.answerStreams(async () => ({ revision: 1, kind: "idle" }));
    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    await vi.waitFor(() => expect(gateway.opens).toEqual(["notes", "notes"]));
  });

  it("never reopens a stop that is not the program's (a host or image fault)", async () => {
    const { controller, gateway, runtime, mount } = setup();
    const handle = mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    runtime.mounts[0]!.input.onFailure({
      diagnostic: {
        code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        fault: "system",
        message: "superseded",
        repair: { id: "reload-current-release", params: { reason: "image-superseded" } },
      },
    } as never);
    gateway.setHeads([
      { programId: "notes", head: HEAD_2, eligibility: "eligible", diagnostics: [] },
    ]);
    controller.programChanged("notes");
    controller.generationChanged("notes");
    await settle();
    expect(handle.status().phase).toBe("stopped");
    expect(gateway.opens).toEqual(["notes"]);
  });
});

// A mount follows the settled head (saved, or an ephemeral program's settled
// in-memory revision) in place on each settlement, and an ended program (KST_PROGRAM_ENDED) stops it for good.
describe("Program mount of an ephemeral program", () => {
  const ended = Object.freeze({
    code: "KST_PROGRAM_ENDED",
    fault: "user" as const,
    message: "ended",
    repair: Object.freeze({
      id: "generate-fresh-program",
      params: Object.freeze({ reason: "released", programId: "notes" }),
    }),
  });
  const missing = Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: "missing",
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "missing", programId: "notes", currentHead: null }),
    }),
  });
  const settled = (head: string): ProgramWireStatusV1 => ({
    programId: "notes",
    head,
    eligibility: "eligible",
    diagnostics: [],
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  async function running(options: Parameters<typeof setup>[0] = {}) {
    const lane = setup(options);
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "running",
        settledHead: HEAD_1,
        runningRevision: HEAD_1,
      }),
    );
    return { ...lane, handle };
  }
  /** Nothing reopens the mount: change and generation events, a reconnect, a release install, a new head. */
  async function staysStopped(
    lane: Awaited<ReturnType<typeof running>> | ReturnType<typeof setup>,
    opens: number,
  ) {
    lane.gateway.setHeads([settled(HEAD_3)]);
    lane.controller.programChanged("notes");
    lane.controller.generationChanged("notes");
    lane.controller.feedOpened();
    lane.controller.releaseInstalled();
    await settle();
    expect(lane.gateway.opens).toHaveLength(opens);
  }

  it("updates the same mount in place on each settlement", async () => {
    const lane = await running();
    for (const head of [HEAD_2, HEAD_3]) {
      lane.gateway.setHeads([settled(head)]);
      lane.controller.programChanged("notes");
      await vi.waitFor(() =>
        expect(lane.handle.status()).toMatchObject({
          phase: "running",
          settledHead: head,
          runningRevision: head,
          error: null,
        }),
      );
    }
    expect(lane.gateway.updates).toEqual(["mca1_1", "mca1_1"]);
    expect(lane.runtime.updates).toEqual([HEAD_2, HEAD_3]);
    expect(lane.gateway.reports).toEqual([
      { activationId: "mca1_1", revisionId: HEAD_2 },
      { activationId: "mca1_1", revisionId: HEAD_3 },
    ]);
    expect(lane.runtime.mounts).toHaveLength(1);
    expect(lane.runtime.disposals).toEqual([]);
    expect(lane.gateway.opens).toEqual(["notes"]);
  });

  it("stops for good when the open refuses KST_PROGRAM_ENDED, without a reservation read", async () => {
    const reads: string[] = [];
    const lane = setup({
      open: [{ revision: 1, kind: "refused", diagnostics: [ended] }],
      delayMs: () => 0,
      generation: async (programId) => {
        reads.push(programId);
        throw new Error("an ended program has no reservation to wait for");
      },
    });
    lane.gateway.setHeads([]);
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "stopped",
        error: [{ code: "KST_PROGRAM_ENDED" }],
      }),
    );
    await staysStopped(lane, 1);
    expect(handle.status().phase).toBe("stopped");
    expect(reads).toEqual([]);
  });

  it("stops for good when the reservation read reports KST_PROGRAM_ENDED after a missing refusal", async () => {
    const generation: ProgramGenerationGatewayPort["generation"] = async (programId) => ({
      revision: 1,
      kind: "generation",
      programId,
      head: null,
      persistence: "ephemeral",
      settledHead: null,
      savedHead: null,
      reservation: "unfulfilled",
      run: null,
      asking: false,
      generationUnavailable: ended,
    });
    const lane = setup({
      open: [{ revision: 1, kind: "refused", diagnostics: [missing] }],
      generation,
      delayMs: () => 0,
    });
    lane.gateway.setHeads([]);
    const handle = lane.mount();
    await vi.waitFor(() => expect(handle.status().phase).toBe("stopped"));
    expect(handle.status().error?.map((row) => row.code)).toEqual([
      "KST_PROGRAM_HEAD_CONFLICT",
      "KST_PROGRAM_ENDED",
    ]);
    // A missing stop would reopen on a first head; an ended one never does.
    await staysStopped(lane, 1);
    expect(handle.status().phase).toBe("stopped");
  });

  it("stops a running mount whose head following or stream directive refuses KST_PROGRAM_ENDED, and releases it", async () => {
    for (const via of ["update", "stream"] as const) {
      const lane = await running();
      if (via === "update") {
        lane.gateway.answerUpdates(async () => ({
          revision: 1,
          kind: "refused",
          diagnostics: [ended],
        }));
        lane.gateway.setHeads([settled(HEAD_2)]);
        lane.controller.programChanged("notes");
      } else {
        lane.gateway.answerStreams(async () => ({
          revision: 1,
          kind: "refused",
          diagnostics: [ended],
        }));
        lane.controller.programStreamed("notes");
      }
      await vi.waitFor(() =>
        expect(lane.handle.status()).toMatchObject({
          phase: "stopped",
          error: [{ code: "KST_PROGRAM_ENDED" }],
        }),
      );
      expect(lane.runtime.disposals).toEqual(["rendered_1"]);
      expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
      await staysStopped(lane, 1);
      expect(lane.handle.status().phase).toBe("stopped");
    }
  });
});

// Program end emits the program's change event; the status read it triggers
// answers an ended row, and a running mount stops for good with the terminal KST_PROGRAM_ENDED notice.
describe("Program mount of an ended program", () => {
  const endedRow = (reason: string): ProgramWireStatusV1 => ({
    programId: "notes",
    head: null,
    eligibility: "ended",
    diagnostics: [
      {
        code: "KST_PROGRAM_ENDED",
        fault: "user",
        message: "ended",
        repair: { id: "generate-fresh-program", params: { reason, programId: "notes" } },
      },
    ],
  });

  it("stops a running mount on the end change event and never reopens it", async () => {
    const lane = setup();
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ phase: "running", runningRevision: HEAD_1 }),
    );
    lane.gateway.setHeads([endedRow("discarded")]);
    lane.controller.programChanged("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "stopped",
        settledHead: HEAD_1,
        error: [
          {
            code: "KST_PROGRAM_ENDED",
            repair: { id: "generate-fresh-program", params: { reason: "discarded" } },
          },
        ],
      }),
    );
    expect(lane.runtime.disposals).toEqual(["rendered_1"]);
    expect(lane.gateway.releases).toEqual([{ activationIds: ["mca1_1"], keepalive: undefined }]);
    // No head following and no reopen: a later head, change or reconnect leaves it stopped.
    expect(lane.gateway.updates).toEqual([]);
    lane.gateway.setHeads([
      { programId: "notes", head: HEAD_3, eligibility: "eligible", diagnostics: [] },
    ]);
    lane.controller.programChanged("notes");
    lane.controller.feedOpened();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.opens).toEqual(["notes"]);
    expect(handle.status().phase).toBe("stopped");
  });

  it("shows the terminal notice on a mount already stopped for another reason", async () => {
    const suspended = {
      code: "KST_PROGRAM_SUSPENDED",
      fault: "user" as const,
      message: "suspended",
      repair: { id: "readmit-program", params: { reason: "program-suspended" } },
    };
    const lane = setup({
      open: [{ revision: 1, kind: "refused", diagnostics: [suspended] }],
      delayMs: () => 0,
    });
    const handle = lane.mount();
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "stopped",
        error: [{ code: "KST_PROGRAM_SUSPENDED" }],
      }),
    );
    lane.gateway.setHeads([endedRow("released")]);
    lane.controller.programChanged("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({
        phase: "stopped",
        error: [{ code: "KST_PROGRAM_ENDED" }],
      }),
    );
    lane.gateway.setHeads([
      { programId: "notes", head: HEAD_3, eligibility: "eligible", diagnostics: [] },
    ]);
    lane.controller.programChanged("notes");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lane.gateway.opens).toEqual(["notes"]);
  });
});
