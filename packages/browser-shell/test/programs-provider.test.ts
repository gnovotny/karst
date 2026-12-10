// The page's `karst/programs` provider, its
// install in the page's library step, and the generation gateway transport it calls.
import { describe, expect, it, vi } from "vitest";

import type * as Specifier from "@karst/client-runtime/programs/provider";
import {
  ProgramGatewayError,
  PROGRAM_GENERATION_PATHS_V1,
  PROGRAM_DOCUMENT_EVENT,
  ownProgramGenerationGenerateRequestV1,
  type ProgramGenerationGatewayPort,
  type ProgramGenerationRunV1,
} from "../src/program-protocol";
import {
  createProgramsProvider,
  PROGRAMS_PROVIDER_KEY,
  type ProgramsProvider,
} from "../src/programs-provider";
import {
  startProjectBrowserDocument,
  type ProjectReleaseInstallerFactory,
} from "../src/project-browser-client";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_VERSION_HEADER,
} from "../src/project-browser-protocol";
import type { ProjectBrowserBootstrapV1 } from "../src/project-bootstrap-protocol";
import { createProjectBrowserTransport } from "../src/project-browser-transport";
import { ProjectShellAssets } from "../src/project-shell-assets";

const serves: ProgramsProvider["revision"] extends Specifier.ProgramsProviderV7["revision"]
  ? true
  : false = true;

const HEAD = `mpr1_b3:${"a".repeat(32)}`;
const CLIENT = `pbc1_${"6".repeat(32)}`;
const RUN: ProgramGenerationRunV1 = Object.freeze({
  runId: "mgr1_1",
  origin: "application",
  status: "running",
  submissions: 0,
  expectedHead: null,
  startedAt: "2026-10-01T00:00:00.000Z",
  settledAt: null,
  settledRevisionId: null,
  diagnostics: [],
});
const BUSY = Object.freeze({
  code: "KST_PROGRAM_GENERATION_REFUSED",
  fault: "user" as const,
  message: "busy",
  repair: Object.freeze({
    id: "retry-after",
    params: Object.freeze({ reason: "busy", programId: "notes", runId: "mgr1_1" }),
  }),
});

function fakeGeneration(override: Partial<ProgramGenerationGatewayPort> = {}) {
  const sent: Array<{ method: string; request: unknown; signal: AbortSignal | undefined }> = [];
  const port: ProgramGenerationGatewayPort = {
    async resolveName() {
      return { revision: 1, kind: "resolved", programId: null };
    },
    async reset() {
      return { revision: 1, kind: "reset", programId: null };
    },
    async generate(request, signal) {
      sent.push({ method: "generate", request, signal });
      return {
        revision: 1,
        kind: "started",
        programId: request.programId ?? "notes-1a2b3c",
        runId: "mgr1_1",
      };
    },
    async generation(programId, signal) {
      sent.push({ method: "generation", request: programId, signal });
      return {
        revision: 1,
        kind: "generation",
        programId,
        head: null,
        persistence: "durable",
        settledHead: null,
        savedHead: null,
        reservation: "pending",
        run: RUN,
        asking: false,
      };
    },
    async cancel(request, signal) {
      sent.push({ method: "cancel", request, signal });
      return {
        revision: 1,
        kind: "cancelled",
        programId: request.programId,
        runId: "mgr1_1",
        run: RUN,
      };
    },
    async repair(request, signal) {
      sent.push({ method: "repair", request, signal });
      return { revision: 1, kind: "started", programId: request.programId, runId: "mgr1_2" };
    },
    async retry() {
      throw new Error("the provider never retries");
    },
    async save() {
      throw new Error("not answered");
    },
    async release() {
      throw new Error("not answered");
    },
    ...override,
  };
  return { port, sent };
}

function bound(port: ProgramGenerationGatewayPort | undefined, timeoutMs?: number) {
  const target: Record<PropertyKey, unknown> = {};
  const binding = createProgramsProvider({
    gateway: port,
    target,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const Program = function Program() {
    return null;
  };
  binding.bindLibrary({ Program });
  return { target, binding, provider: binding.operations, Program };
}

describe("karst/programs provider", () => {
  it("serves the specifier's provider contract", () => {
    expect(serves).toBe(true);
    expect(PROGRAMS_PROVIDER_KEY).toBe(Symbol.for("karst.programs.provider.v7"));
  });

  it("installs once a library exports Program; a later library's component replaces it in place", () => {
    const target: Record<PropertyKey, unknown> = {};
    const binding = createProgramsProvider({ gateway: fakeGeneration().port, target });
    binding.bindLibrary({ bootClientRevision() {} });
    expect(Object.getOwnPropertySymbols(target)).toEqual([]);
    const first = () => null;
    binding.bindLibrary({ Program: first });
    const provider = target[PROGRAMS_PROVIDER_KEY] as ProgramsProvider;
    expect(provider.revision).toBe(7);
    expect(provider.Program).toBe(first);
    expect(Object.isFrozen(provider)).toBe(true);
    const second = () => null;
    const undoSecond = binding.bindLibrary({ Program: second });
    expect(target[PROGRAMS_PROVIDER_KEY]).toBe(provider);
    expect(provider.Program).toBe(second);
    // A boot that rolled back: the page's previous library's component again.
    undoSecond();
    expect(provider.Program).toBe(first);
    // A stale undo leaves a later binding alone.
    const third = () => null;
    const undoStale = binding.bindLibrary({ Program: second });
    binding.bindLibrary({ Program: third });
    undoStale();
    expect(provider.Program).toBe(third);
  });

  it("restores no component after the first library's boot rolled back; the specifier then renders fallback", () => {
    const target: Record<PropertyKey, unknown> = {};
    const binding = createProgramsProvider({ gateway: fakeGeneration().port, target });
    const undo = binding.bindLibrary({ Program: () => null });
    undo();
    expect((target[PROGRAMS_PROVIDER_KEY] as ProgramsProvider).Program).toBeUndefined();
  });

  it("sends named creates and id continuations without a requestId", async () => {
    const generation = fakeGeneration();
    const { provider } = bound(generation.port);
    await provider.generate({
      prompt: "churn last month",
      name: "report",
      persistence: "ephemeral",
    });
    await provider.generate({ prompt: "add tags", programId: "notes", persistence: "durable" });
    expect(generation.sent.map(({ request }) => request)).toEqual([
      { prompt: "churn last month", name: "report", persistence: "ephemeral" },
      { prompt: "add tags", programId: "notes", persistence: "durable" },
    ]);
    await expect(
      provider.generate({ prompt: "x", name: "report", persistence: "forever" as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("sends interactive: true on the wire request and rejects any other value", async () => {
    const generation = fakeGeneration();
    const { provider } = bound(generation.port);
    await provider.generate({ prompt: "a refund form", name: "refund", interactive: true });
    await provider.generate({ prompt: "plain", name: "refund" });
    expect(generation.sent.map(({ request }) => request)).toEqual([
      { prompt: "a refund form", name: "refund", interactive: true },
      { prompt: "plain", name: "refund" },
    ]);
    await expect(
      provider.generate({ prompt: "x", name: "refund", interactive: false as never }),
    ).rejects.toBeInstanceOf(TypeError);
    const request = { revision: 1, prompt: "a refund form", name: "refund", interactive: true };
    expect(ownProgramGenerationGenerateRequestV1(JSON.parse(JSON.stringify(request)))).toEqual(
      request,
    );
    expect(() => ownProgramGenerationGenerateRequestV1({ ...request, interactive: false })).toThrow(
      TypeError,
    );
    expect(
      ownProgramGenerationGenerateRequestV1({ revision: 1, prompt: "p", name: "refund" }),
    ).not.toHaveProperty("interactive");
  });

  it("delegates each function to the generation gateway and answers its data", async () => {
    const generation = fakeGeneration();
    const { provider } = bound(generation.port);
    await expect(provider.generate({ prompt: "a notes tool", name: "notes" })).resolves.toEqual({
      ok: true,
      programId: "notes-1a2b3c",
      runId: "mgr1_1",
    });
    await expect(
      provider.generate({ prompt: "add tags", programId: "notes", expectedHead: HEAD }),
    ).resolves.toEqual({ ok: true, programId: "notes", runId: "mgr1_1" });
    await expect(provider.status({ programId: "notes" })).resolves.toEqual({
      ok: true,
      programId: "notes",
      head: null,
      persistence: "durable",
      settledHead: null,
      savedHead: null,
      reservation: "pending",
      run: RUN,
      asking: false,
    });
    // Accepted and pending: the gateway answers at once with the run as it was.
    await expect(provider.cancel({ programId: "notes", runId: "mgr1_1" })).resolves.toMatchObject({
      ok: true,
      programId: "notes",
      runId: "mgr1_1",
      run: { status: "running" },
    });
    await expect(
      provider.repair({ programId: "notes", expectedHead: HEAD, problem: "TypeError at render" }),
    ).resolves.toEqual({ ok: true, programId: "notes", runId: "mgr1_2" });
    expect(generation.sent.map(({ method, request }) => ({ method, request }))).toEqual([
      { method: "generate", request: { prompt: "a notes tool", name: "notes" } },
      {
        method: "generate",
        request: { prompt: "add tags", programId: "notes", expectedHead: HEAD },
      },
      { method: "generation", request: "notes" },
      { method: "cancel", request: { programId: "notes", runId: "mgr1_1" } },
      // A repair from application code is always the application origin.
      {
        method: "repair",
        request: {
          programId: "notes",
          origin: "application",
          problem: "TypeError at render",
          expectedHead: HEAD,
        },
      },
    ]);
  });

  it("answers a runner refusal and a transport failure as coded data", async () => {
    const { provider } = bound(
      fakeGeneration({
        async generate() {
          return { revision: 1, kind: "refused", programId: "notes", diagnostic: BUSY, run: RUN };
        },
        async generation() {
          throw new ProgramGatewayError("gateway-unavailable", "offline");
        },
      }).port,
    );
    await expect(provider.generate({ prompt: "again", programId: "notes" })).resolves.toEqual({
      ok: false,
      code: "KST_PROGRAM_GENERATION_REFUSED",
      reason: "busy",
      message: "busy",
      programId: "notes",
      runId: "mgr1_1",
      run: RUN,
      diagnostic: BUSY,
    });
    await expect(provider.status({ programId: "notes" })).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      reason: "gateway-unavailable",
      programId: "notes",
      diagnostic: { repair: { params: { reason: "gateway-unavailable", programId: "notes" } } },
    });
    const { provider: unbound } = bound(undefined);
    await expect(unbound.cancel({ programId: "notes" })).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
    });
  });

  it("never hangs: an unanswered request resolves KST_PROGRAM_MOUNT_HOST_FAILED at its bound and aborts the exchange", async () => {
    let signal: AbortSignal | undefined;
    const { provider } = bound(
      fakeGeneration({
        generate: (_request, sent) => {
          signal = sent;
          return new Promise(() => undefined);
        },
      }).port,
      20,
    );
    await expect(provider.generate({ prompt: "slow", name: "notes" })).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      reason: "gateway-unavailable",
      message: expect.stringContaining("no answer within 20 ms"),
    });
    expect(signal?.aborted).toBe(true);
  });

  it("rejects arguments of the wrong shape before sending anything", async () => {
    const generation = fakeGeneration();
    const { provider } = bound(generation.port);
    await expect(provider.generate({ prompt: "   " })).rejects.toBeInstanceOf(TypeError);
    await expect(
      provider.generate({ prompt: "x", programId: "Not A Slug" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(provider.generate({ prompt: "x", expectedHead: HEAD })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(provider.generate({ prompt: "x".repeat(32 * 1024) })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(
      provider.repair({ programId: "notes", expectedHead: "head" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(provider.status(undefined as never)).rejects.toBeInstanceOf(TypeError);
    expect(generation.sent).toEqual([]);
  });
});

describe("Program generation gateway transport", () => {
  const bootstrap = Object.freeze({
    revision: 2 as const,
    browserOrigin: "http://127.0.0.1:4411",
    browserClientId: CLIENT,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
  });

  function transport(answer: (url: string) => Response) {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const created = createProjectBrowserTransport({
      bootstrap: bootstrap as never,
      fetch: (async (input: unknown, init: RequestInit) => {
        sent.push({ url: String(input), init });
        return answer(String(input));
      }) as unknown as typeof fetch,
    });
    return { sent, gateway: created.programGenerationGateway!() };
  }

  it("names this browser client only in its header, never in the body, and no release", async () => {
    const { sent, gateway } = transport(() =>
      Response.json({ revision: 1, kind: "started", programId: "notes", runId: "mgr1_1" }),
    );
    await expect(gateway.generate({ prompt: "a notes tool", programId: "notes" })).resolves.toEqual(
      { revision: 1, kind: "started", programId: "notes", runId: "mgr1_1" },
    );
    expect(sent[0]!.url).toBe(`http://127.0.0.1:4411${PROGRAM_GENERATION_PATHS_V1.generate}`);
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
      revision: 1,
      prompt: "a notes tool",
      programId: "notes",
    });
    const headers = new Headers(sent[0]!.init.headers);
    expect(headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBe(CLIENT);
    expect(headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBeNull();
  });

  it("carries a joined create's `joined` through the gateway and the provider, and refuses any other value", async () => {
    const { gateway } = transport(() =>
      Response.json({
        revision: 1,
        kind: "started",
        programId: "notes",
        runId: "mgr1_1",
        joined: true,
      }),
    );
    await expect(gateway.generate({ prompt: "a notes tool", name: "notes" })).resolves.toEqual({
      revision: 1,
      kind: "started",
      programId: "notes",
      runId: "mgr1_1",
      joined: true,
    });
    const { provider } = bound(
      fakeGeneration({
        generate: async () => gateway.generate({ prompt: "a notes tool", name: "notes" }),
      }).port,
    );
    await expect(provider.generate({ prompt: "a notes tool", name: "notes" })).resolves.toEqual({
      ok: true,
      programId: "notes",
      runId: "mgr1_1",
      joined: true,
    });
    const unjoined = bound(fakeGeneration().port);
    expect(
      await unjoined.provider.generate({ prompt: "a notes tool", name: "notes" }),
    ).not.toHaveProperty("joined");
    const wrong = transport(() =>
      Response.json({
        revision: 1,
        kind: "started",
        programId: "notes",
        runId: "mgr1_1",
        joined: false,
      }),
    );
    await expect(
      wrong.gateway.generate({ prompt: "a notes tool", name: "notes" }),
    ).rejects.toMatchObject({ reason: "gateway-unavailable" });
  });

  it("admits a 409 refusal as an answer and anything else as a gateway error", async () => {
    const refused = transport(() =>
      Response.json(
        { revision: 1, kind: "refused", programId: "notes", diagnostic: BUSY, run: RUN },
        { status: 409 },
      ),
    );
    await expect(refused.gateway.repair({ programId: "notes" })).resolves.toMatchObject({
      kind: "refused",
      diagnostic: BUSY,
    });
    const disagree = transport(() =>
      Response.json({
        revision: 1,
        kind: "refused",
        programId: "notes",
        diagnostic: BUSY,
        run: null,
      }),
    );
    await expect(disagree.gateway.retry({ programId: "notes" })).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
    const unavailable = transport(
      () => new Response("project-program-unavailable", { status: 404 }),
    );
    await expect(unavailable.gateway.generation("notes")).rejects.toBeInstanceOf(
      ProgramGatewayError,
    );
    // A run record never carries another browser client's id.
    const leaked = transport(() =>
      Response.json({
        revision: 1,
        kind: "generation",
        programId: "notes",
        head: null,
        persistence: "durable",
        settledHead: null,
        savedHead: null,
        reservation: "pending",
        run: { ...RUN, requestingBrowserClientId: CLIENT },
        asking: false,
      }),
    );
    await expect(leaked.gateway.generation("notes")).rejects.toMatchObject({
      reason: "gateway-unavailable",
    });
  });

  it("reports an ephemeral program's persistence and heads through the provider's status", async () => {
    const status = (persistence: string, savedHead: string | null) => ({
      revision: 1,
      kind: "generation",
      programId: "report-0123456789abcdef",
      head: HEAD,
      persistence,
      settledHead: HEAD,
      savedHead,
      reservation: "fulfilled",
      run: null,
      asking: true,
    });
    const ephemeral = transport(() => Response.json(status("ephemeral", null)));
    const { provider } = bound(ephemeral.gateway);
    await expect(provider.status({ programId: "report-0123456789abcdef" })).resolves.toEqual({
      ok: true,
      programId: "report-0123456789abcdef",
      head: HEAD,
      persistence: "ephemeral",
      settledHead: HEAD,
      savedHead: null,
      reservation: "fulfilled",
      run: null,
      asking: true,
    });
    const durable = transport(() => Response.json(status("durable", HEAD)));
    await expect(
      bound(durable.gateway).provider.status({ programId: "report-0123456789abcdef" }),
    ).resolves.toMatchObject({
      ok: true,
      persistence: "durable",
      settledHead: HEAD,
      savedHead: HEAD,
    });
    // Heads that disagree with the persistence are no answer: a saved head while ephemeral, none while durable.
    for (const [persistence, savedHead] of [
      ["ephemeral", HEAD],
      ["durable", null],
      ["forever", null],
    ] as const) {
      const wrong = transport(() => Response.json(status(persistence, savedHead)));
      await expect(wrong.gateway.generation("report-0123456789abcdef")).rejects.toMatchObject({
        reason: "gateway-unavailable",
      });
    }
    // `asking` is a required boolean.
    for (const asking of [undefined, "yes"]) {
      const wrong = transport(() => Response.json({ ...status("durable", HEAD), asking }));
      await expect(wrong.gateway.generation("report-0123456789abcdef")).rejects.toMatchObject({
        reason: "gateway-unavailable",
      });
    }
  });
});

describe("karst/programs save and release", () => {
  const bootstrap = Object.freeze({
    revision: 2 as const,
    browserOrigin: "http://127.0.0.1:4411",
    browserClientId: CLIENT,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
  });
  const PROGRAM = "report-0123456789abcdef";
  const OTHER = `mpr1_b3:${"b".repeat(32)}`;
  const ended = (reason: string) =>
    Object.freeze({
      code: "KST_PROGRAM_ENDED",
      fault: "user" as const,
      message: "ended",
      repair: Object.freeze({
        id: "generate-fresh-program",
        params: Object.freeze({ reason, programId: PROGRAM }),
      }),
    });

  /** The provider over the real page transport; `answer` stands in for the gateway's routes. */
  function provider(answer: (path: string, body: Record<string, unknown>) => Response) {
    const sent: Array<{ path: string; body: unknown; client: string | null }> = [];
    const created = createProjectBrowserTransport({
      bootstrap: bootstrap as never,
      fetch: (async (input: unknown, init: RequestInit) => {
        const path = new URL(String(input)).pathname;
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        sent.push({
          path,
          body,
          client: new Headers(init.headers).get(PROJECT_BROWSER_CLIENT_HEADER),
        });
        return answer(path, body);
      }) as unknown as typeof fetch,
    });
    return { sent, provider: bound(created.programGenerationGateway!()).provider };
  }

  it("reports the route gate's refusal as its own code, on every held route", async () => {
    const SIGN_IN = {
      code: "KST_SIGN_IN_REQUIRED",
      fault: "user",
      message: "Sign in to use this route.",
      repair: { id: "re-authenticate", params: {} },
    };
    const ROLE = {
      code: "KST_ROLE_REQUIRED",
      fault: "user",
      message: "This route needs the author role.",
      repair: { id: "request-platform-role", params: { role: "author" } },
    };
    const signedOut = provider(() => Response.json(SIGN_IN, { status: 401 })).provider;
    await expect(
      signedOut.generate({ prompt: "a notes tool", name: "notes" }),
    ).resolves.toMatchObject({
      ok: false,
      code: "KST_SIGN_IN_REQUIRED",
      reason: "re-authenticate",
      message: "Sign in to use this route.",
      programId: null,
      diagnostic: SIGN_IN,
    });
    const member = provider(() => Response.json(ROLE, { status: 403 })).provider;
    for (const answer of [
      member.generate({ prompt: "a notes tool", programId: PROGRAM }),
      member.cancel({ programId: PROGRAM, runId: "mgr1_1" }),
      member.save({ programId: PROGRAM, expectedHead: HEAD }),
      member.release({ programId: PROGRAM }),
      member.reset({ programId: PROGRAM }),
    ]) {
      await expect(answer).resolves.toMatchObject({
        ok: false,
        code: "KST_ROLE_REQUIRED",
        programId: PROGRAM,
        diagnostic: ROLE,
      });
    }
  });

  it("still reads an uncoded 401 or 403, and any other status with a code, as no answer", async () => {
    const coded = {
      code: "KST_ACCOUNT_STORE_UNAVAILABLE",
      fault: "system",
      message: "store",
      repair: { id: "report-system-fault", params: {} },
    };
    for (const answer of [
      () => new Response("project-origin-refused", { status: 403 }),
      () => Response.json({ error: "no" }, { status: 401 }),
      () => Response.json(coded, { status: 503 }),
    ]) {
      await expect(
        provider(answer).provider.generate({ prompt: "x", name: "notes" }),
      ).resolves.toMatchObject({
        ok: false,
        code: "KST_PROGRAM_MOUNT_HOST_FAILED",
        reason: "gateway-unavailable",
      });
    }
  });

  it("save posts the settled head and answers the saved head; a stale head refuses KST_PROGRAM_HEAD_CONFLICT with the actual head", async () => {
    const saved = provider(() =>
      Response.json({ revision: 1, kind: "saved", programId: PROGRAM, savedHead: HEAD }),
    );
    await expect(saved.provider.save({ programId: PROGRAM, expectedHead: HEAD })).resolves.toEqual({
      ok: true,
      programId: PROGRAM,
      savedHead: HEAD,
    });
    expect(saved.sent).toEqual([
      {
        path: PROGRAM_GENERATION_PATHS_V1.save,
        client: CLIENT,
        body: { revision: 1, programId: PROGRAM, expectedHead: HEAD },
      },
    ]);

    const stale = Object.freeze({
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user" as const,
      message: "stale",
      repair: Object.freeze({
        id: "refresh-program-head",
        params: Object.freeze({ reason: "stale-head", programId: PROGRAM, currentHead: OTHER }),
      }),
    });
    const refused = provider(() =>
      Response.json(
        { revision: 1, kind: "refused", programId: PROGRAM, diagnostic: stale, run: null },
        { status: 409 },
      ),
    );
    await expect(
      refused.provider.save({ programId: PROGRAM, expectedHead: HEAD }),
    ).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_HEAD_CONFLICT",
      reason: "stale-head",
      programId: PROGRAM,
      runId: null,
      diagnostic: { repair: { params: { currentHead: OTHER } } },
    });
    // Arguments of the wrong shape never reach the gateway.
    await expect(
      refused.provider.save({ programId: PROGRAM, expectedHead: "head" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      refused.provider.save({ programId: "Not An Id", expectedHead: HEAD }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(refused.sent).toHaveLength(1);
  });

  it("release ends an unsaved program, leaves a saved one, and reports an ended one as KST_PROGRAM_ENDED", async () => {
    const answers = [
      Response.json({
        revision: 1,
        kind: "released",
        programId: PROGRAM,
        persistence: "ephemeral",
      }),
      Response.json({ revision: 1, kind: "released", programId: PROGRAM, persistence: "durable" }),
      Response.json(
        {
          revision: 1,
          kind: "refused",
          programId: PROGRAM,
          diagnostic: ended("released"),
          run: null,
        },
        { status: 409 },
      ),
    ];
    const released = provider(() => answers.shift()!);
    await expect(released.provider.release({ programId: PROGRAM })).resolves.toEqual({
      ok: true,
      programId: PROGRAM,
      persistence: "ephemeral",
    });
    await expect(released.provider.release({ programId: PROGRAM })).resolves.toEqual({
      ok: true,
      programId: PROGRAM,
      persistence: "durable",
    });
    await expect(released.provider.release({ programId: PROGRAM })).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_ENDED",
      reason: "released",
      programId: PROGRAM,
    });
    expect(released.sent.map(({ path, body }) => [path, body])).toEqual(
      Array.from({ length: 3 }, () => [
        PROGRAM_GENERATION_PATHS_V1.release,
        { revision: 1, programId: PROGRAM },
      ]),
    );
  });

  it("an answer of the wrong shape or an unserved route is a coded gateway-unavailable refusal", async () => {
    const unserved = provider(() => new Response("project-program-unavailable", { status: 404 }));
    await expect(unserved.provider.release({ programId: PROGRAM })).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      reason: "gateway-unavailable",
    });
    const malformed = provider(() =>
      Response.json({ revision: 1, kind: "released", programId: PROGRAM, persistence: "forever" }),
    );
    await expect(malformed.provider.release({ programId: PROGRAM })).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
    });
    const disagree = provider(() =>
      Response.json(
        { revision: 1, kind: "saved", programId: PROGRAM, savedHead: HEAD },
        { status: 409 },
      ),
    );
    await expect(
      disagree.provider.save({ programId: PROGRAM, expectedHead: HEAD }),
    ).resolves.toMatchObject({ ok: false, code: "KST_PROGRAM_MOUNT_HOST_FAILED" });
    await expect(
      bound(undefined).provider.save({ programId: PROGRAM, expectedHead: HEAD }),
    ).resolves.toMatchObject({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      programId: PROGRAM,
    });
  });
});

describe("provider install on the page", () => {
  it("installs the provider in the same library step as the program host, bound to the generation gateway", async () => {
    const assets = new ProjectShellAssets({
      javascript: new TextEncoder().encode("export{}"),
      stylesheet: new TextEncoder().encode("main{}"),
      uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
      graphJavascript: new TextEncoder().encode("export class Graph {}"),
      highlighterJavascript: new TextEncoder().encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: new TextEncoder().encode(
        "export async function mountProgramClient(){}",
      ),
    });
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => { window: { document: Document } };
    };
    const dom = new JSDOM(new TextDecoder().decode(assets.html(bootstrap())));
    const posted: Array<{ path: string; body: unknown; client: string | null }> = [];
    const view: Record<PropertyKey, unknown> = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input as string | URL)).pathname;
        if (path === PROGRAM_GENERATION_PATHS_V1.generate) {
          posted.push({
            path,
            body: JSON.parse(init?.body as string),
            client: new Headers(init?.headers).get(PROJECT_BROWSER_CLIENT_HEADER),
          });
          return Response.json({
            revision: 1,
            kind: "started",
            programId: "notes",
            runId: "mgr1_1",
          });
        }
        if (path === PROJECT_BROWSER_PATHS_V1.events) {
          return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
            headers: { "content-type": "text/event-stream" },
          });
        }
        return new Response("not in this test", { status: 503 });
      },
      location: {
        href: "http://localhost/",
        reload() {
          throw new Error("unexpected reload");
        },
        pathname: "/",
        search: "",
      },
      addEventListener() {},
      history: { state: null, replaceState() {} },
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    let onLibrary: ((namespace: Readonly<Record<string, unknown>>) => void) | undefined;
    const factory: ProjectReleaseInstallerFactory = (options) => {
      onLibrary = options.onLibrary;
      return {
        async prepare() {
          throw new Error("no release in this test");
        },
        discardPoisoned() {},
        async prepareFresh() {
          throw new Error("no release in this test");
        },
      };
    };
    const client = await startProjectBrowserDocument(document, factory, {
      loadStandaloneHelm: async () => ({ mountHelmPanel: () => () => undefined }),
      streamFetch: view.fetch as typeof fetch,
    });
    if ("kind" in client) throw new Error("expected a live browser client");
    try {
      expect(view[PROGRAMS_PROVIDER_KEY]).toBeUndefined();
      const hosts: unknown[] = [];
      const Program = () => null;
      // The step the boot runs right after the library import, before `bootClientRevision`.
      let operations: import("../src/programs-provider").ProgramsOperations | undefined;
      onLibrary!({
        installProgramsOperations: (
          value: import("../src/programs-provider").ProgramsOperations,
        ) => {
          operations = value;
        },
        installedClientImagePort: {},
        installProgramHost: (host: unknown) => {
          hosts.push(host);
        },
        Program,
      });
      expect(hosts).toHaveLength(1);
      const provider = view[PROGRAMS_PROVIDER_KEY] as ProgramsProvider;
      expect(provider.Program).toBe(Program);
      await expect(
        operations!.generate({ prompt: "a notes tool", programId: "notes" }),
      ).resolves.toEqual({ ok: true, programId: "notes", runId: "mgr1_1" });
      expect(posted).toEqual([
        {
          path: PROGRAM_GENERATION_PATHS_V1.generate,
          body: { revision: 1, prompt: "a notes tool", programId: "notes" },
          client: CLIENT,
        },
      ]);
    } finally {
      await client.stop();
    }
  });

  // Helm workspace re-reads its program list on these document events.
  it("re-dispatches program and run changes and every feed open as a document event; a streamed candidate is not", async () => {
    const assets = new ProjectShellAssets({
      javascript: new TextEncoder().encode("export{}"),
      stylesheet: new TextEncoder().encode("main{}"),
      uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
      graphJavascript: new TextEncoder().encode("export class Graph {}"),
      highlighterJavascript: new TextEncoder().encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: new TextEncoder().encode(
        "export async function mountProgramClient(){}",
      ),
    });
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => {
        window: { document: Document; CustomEvent: typeof CustomEvent };
      };
    };
    const dom = new JSDOM(new TextDecoder().decode(assets.html(bootstrap())));
    const frame = (data: object) =>
      `id: pbe1.host1.0\nevent: program\ndata: ${JSON.stringify({ revision: 1, ...data })}\n\n`;
    const view: Record<PropertyKey, unknown> = {
      CustomEvent: dom.window.CustomEvent,
      fetch: async (input: RequestInfo | URL) => {
        if (new URL(String(input as string | URL)).pathname === PROJECT_BROWSER_PATHS_V1.events) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    frame({ kind: "program-changed", programId: "notes" }) +
                      frame({ kind: "program-streamed", programId: "notes" }) +
                      frame({
                        kind: "program-generation-changed",
                        programId: "notes",
                        runId: "mgr1_1",
                        status: "settled",
                      }),
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response("not in this test", { status: 503 });
      },
      location: {
        href: "http://localhost/",
        reload() {
          throw new Error("unexpected reload");
        },
        pathname: "/",
        search: "",
      },
      addEventListener() {},
      history: { state: null, replaceState() {} },
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    const details: unknown[] = [];
    dom.window.document.addEventListener(PROGRAM_DOCUMENT_EVENT, (event) => {
      details.push((event as CustomEvent).detail);
    });
    const factory: ProjectReleaseInstallerFactory = () => ({
      async prepare() {
        throw new Error("no release in this test");
      },
      discardPoisoned() {},
      async prepareFresh() {
        throw new Error("no release in this test");
      },
    });
    const client = await startProjectBrowserDocument(document, factory, {
      loadStandaloneHelm: async () => ({ mountHelmPanel: () => () => undefined }),
      streamFetch: view.fetch as typeof fetch,
    });
    if ("kind" in client) throw new Error("expected a live browser client");
    try {
      await vi.waitFor(() => expect(details).toHaveLength(3));
      expect(details).toEqual([
        { kind: "feed-open" },
        { kind: "program-changed", programId: "notes" },
        {
          kind: "program-generation-changed",
          programId: "notes",
          runId: "mgr1_1",
          status: "settled",
        },
      ]);
    } finally {
      await client.stop();
    }
  });

  function bootstrap(): ProjectBrowserBootstrapV1 {
    return Object.freeze({
      revision: 2,
      browserOrigin: "http://127.0.0.1:4411",
      browserClientId: CLIENT,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: Object.freeze({
        sseMaxEventBytes: 32_768,
        sseMaxFieldBytes: 32_768,
        immutableCacheEntries: 2,
        immutableCacheBytes: 1_024,
        immutableAssetBytes: 512,
      }),
    }) as ProjectBrowserBootstrapV1;
  }
});
