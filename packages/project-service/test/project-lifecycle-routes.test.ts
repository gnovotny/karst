import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { parseProjectLifecycleReplyV1 } from "@karst/helm/project-protocol";
import type { ProjectConfigurationDrift } from "../src/configuration-drift.js";
import { projectStarterRecordMissing, karstConfigurationInvalid } from "../src/diagnostics.js";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { createBoundaryChannel } from "../src/boundary-channel.js";
import {
  createProjectLifecycleRoutes,
  type ProjectLifecycleRunClaims,
  type ProjectLifecycleRuns,
  type ProjectLifecycleSupervisorV1,
} from "../src/project-lifecycle-routes.js";

const origin = "http://127.0.0.1:3000";
const clientId = `pbc1_${"a".repeat(32)}` as const;
const bytes = (value: string) => new TextEncoder().encode(value);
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

const current: ProjectConfigurationDrift = {
  status: { state: "current", activeDigest: "sha256:a" as never },
};
const invalid = (): ProjectConfigurationDrift => {
  const error = karstConfigurationInvalid(
    "/p/karst.config.json",
    "malformed-json",
    "Unexpected token",
  );
  return {
    status: { state: "invalid", activeDigest: "sha256:a" as never },
    diagnostic: {
      code: error.code,
      fault: error.fault,
      message: error.message,
      repair: error.repair as never,
    },
    error,
  };
};

function fixture(
  options: {
    readonly wired?: boolean;
    readonly drift?: () => ProjectConfigurationDrift;
    readonly runs?: ProjectLifecycleRuns;
    readonly requireReset?: () => Promise<void>;
  } = {},
) {
  const requests: string[] = [];
  const supervisor: ProjectLifecycleSupervisorV1 = {
    requireReset: options.requireReset ?? (async () => undefined),
    request: (action) => {
      requests.push(action);
    },
  };
  const routes = createProjectLifecycleRoutes({
    supervisor,
    configurationPath: "/p/karst.config.json",
    inspectDrift: async () => (options.drift ?? (() => current))(),
    runs: () => options.runs,
  });
  const gateway = createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${origin}/`,
    shell,
    mintClientId: () => clientId,
    projectLifecycle: () => (options.wired === false ? undefined : routes),
  });
  // The first page request mints the client the guarded route accepts.
  const ready = gateway.handle(
    new Request(`${origin}/`, {
      headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    }),
  );
  const post = async (
    action: "restart" | "reset",
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    await ready;
    return gateway.handle(
      new Request(`${origin}/__karst/project/${action}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          host: "127.0.0.1:3000",
          origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
          ...headers,
        },
      }),
    );
  };
  /** The hand-off runs on a timer after the reply body was read. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { post, requests, settled };
}

/**
 * Helm's turns as the routes reach them: `end` checks and stops admitting turns in one step.
 * Helm knows its own turns only; authoring's claimed runs arrive as `runsClaimed`.
 */
const runs = (active: boolean) => {
  const state = { active, ending: false };
  return {
    state,
    end: vi.fn<ProjectLifecycleRuns["end"]>(async (endRuns, runsClaimed) => {
      if (!state.ending && !endRuns && (state.active || runsClaimed)) return "busy";
      state.ending = true;
      return "ending";
    }),
    turnsEnded: vi.fn<ProjectLifecycleRuns["turnsEnded"]>(async () => undefined),
  };
};

describe("project lifecycle routes", () => {
  it("answer 404 without a supervisor and refuse a foreign origin or a bad shape before acting", async () => {
    expect((await fixture({ wired: false }).post("restart", { endRuns: false })).status).toBe(404);
    const f = fixture();
    expect(
      (await f.post("restart", { endRuns: false }, { origin: "http://evil.test" })).status,
    ).toBe(403);
    for (const body of [{}, { endRuns: "yes" }, { endRuns: true, extra: 1 }, []]) {
      const response = await f.post("reset", body);
      expect(response.status).toBe(400);
      expect(parseProjectLifecycleReplyV1(await response.json())).toMatchObject({
        outcome: "refused",
      });
    }
    await f.settled();
    expect(f.requests).toEqual([]);
  });

  it("hands the restart to the supervisor only after the accepted reply was read", async () => {
    const idle = runs(false);
    const f = fixture({ runs: idle });
    const response = await f.post("restart", { endRuns: false });
    expect(response.status).toBe(202);
    // Taken: no conversation admits a turn before the close, though none was running.
    expect(idle.state.ending).toBe(true);
    expect(idle.turnsEnded).toHaveBeenCalledTimes(1);
    await f.settled();
    expect(f.requests).toEqual([]);
    expect(parseProjectLifecycleReplyV1(await response.json())).toEqual({
      revision: 1,
      outcome: "accepted",
      action: "restart",
    });
    await f.settled();
    expect(f.requests).toEqual(["restart"]);
  });

  it("refuses a restart while the configuration file is invalid, with its own diagnostic", async () => {
    const f = fixture({ drift: invalid });
    const response = await f.post("restart", { endRuns: true });
    expect(response.status).toBe(409);
    const reply = parseProjectLifecycleReplyV1(await response.json());
    expect(reply.outcome === "refused" && reply.diagnostics.map((row) => row.code)).toEqual([
      "KST_RESTART_CONFIGURATION_INVALID",
      "KST_CONFIGURATION_INVALID",
    ]);
    // Reset rewrites the file, so an invalid one does not refuse it.
    const reset = await f.post("reset", { endRuns: false });
    expect(reset.status).toBe(202);
    await reset.arrayBuffer();
    await f.settled();
    expect(f.requests).toEqual(["reset"]);
  });

  it("refuses a busy restart or reset without endRuns, and ends the turns first with it", async () => {
    const busy = runs(true);
    const f = fixture({ runs: busy });
    for (const action of ["restart", "reset"] as const) {
      const response = await f.post(action, { endRuns: false });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        outcome: "refused",
        diagnostics: [
          { code: "KST_AGENT_RUNS_ACTIVE", repair: { id: "end-agent-runs", params: { action } } },
        ],
      });
    }
    expect(busy.state.ending).toBe(false);
    expect(busy.turnsEnded).not.toHaveBeenCalled();
    const response = await f.post("restart", { endRuns: true });
    expect(response.status).toBe(202);
    expect(busy.state.ending).toBe(true);
    expect(busy.turnsEnded).toHaveBeenCalledTimes(1);
    await response.arrayBuffer();
    await f.settled();
    expect(f.requests).toEqual(["restart"]);
  });

  it("refuses a reset without a starter record before anything closes", async () => {
    const f = fixture({
      requireReset: async () => {
        throw projectStarterRecordMissing("/p/.karst/starter.json");
      },
    });
    const response = await f.post("reset", { endRuns: false });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      diagnostics: [{ code: "KST_STARTER_RECORD_UNUSABLE" }],
    });
    await f.settled();
    expect(f.requests).toEqual([]);
  });

  it("joins a request that arrives after one was taken; only the taken request's reply hands off", async () => {
    let endTurns!: () => void;
    const ending = runs(false);
    ending.turnsEnded.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          endTurns = resolve;
        }),
    );
    const f = fixture({ runs: ending });
    const first = f.post("reset", { endRuns: false });
    await vi.waitFor(() => expect(ending.turnsEnded).toHaveBeenCalledTimes(1));
    // The first request is still ending turns: a joiner is answered and closes nothing.
    const second = await f.post("restart", { endRuns: false });
    expect(second.status).toBe(202);
    expect(await second.json()).toEqual({ revision: 1, outcome: "accepted", action: "reset" });
    await f.settled();
    expect(f.requests).toEqual([]);
    endTurns();
    await (await first).arrayBuffer();
    await f.settled();
    expect(f.requests).toEqual(["reset"]);
    expect(ending.turnsEnded).toHaveBeenCalledTimes(1);
  });

  it("asks Helm once, after its own checks: a turn started meanwhile refuses the restart and ends nothing", async () => {
    // The route's whole contact with Helm is one `end` request after the configuration check, so a
    // turn that started during that check is seen. That no turn starts between Helm's answer and
    // its end is Helm's step (`helm-session-set.test.ts`, the restart tests).
    const helm = runs(false);
    let checked!: () => void;
    const drift = new Promise<void>((resolve) => {
      checked = resolve;
    });
    const routes = createProjectLifecycleRoutes({
      supervisor: { requireReset: async () => undefined, request: () => undefined },
      configurationPath: "/p/karst.config.json",
      inspectDrift: async () => {
        await drift;
        return current;
      },
      runs: () => helm,
    });
    const restart = routes.handle(bytes(JSON.stringify({ endRuns: false })), "restart");
    helm.state.active = true;
    checked();
    const response = await restart;
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      diagnostics: [{ code: "KST_AGENT_RUNS_ACTIVE" }],
    });
    expect(helm.end).toHaveBeenCalledExactlyOnceWith(false, false);
    expect(helm.state.ending).toBe(false);
    expect(helm.turnsEnded).not.toHaveBeenCalled();
  });

  it("a run authoring claimed and Helm has not seen refuses a restart; a confirmed one cancels it first and ends claims", async () => {
    // The run is claimed in authoring, but its child is not ensured yet: Helm runs no turn of it.
    const claimed = new Set(["orders"]);
    const { claims, order, frozen } = runClaims(claimed);
    const helm = runs(false);
    const end = helm.end.getMockImplementation()!;
    helm.end.mockImplementation(async (endRuns, runsClaimed) => {
      order.push(`end ${String(endRuns)} ${String(runsClaimed)}`);
      return end(endRuns, runsClaimed);
    });
    const routes = createProjectLifecycleRoutes({
      supervisor: { requireReset: async () => undefined, request: () => undefined },
      configurationPath: "/p/karst.config.json",
      inspectDrift: async () => current,
      runs: () => helm,
      runClaims: () => claims,
    });
    const refused = await routes.handle(bytes(JSON.stringify({ endRuns: false })), "restart");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      diagnostics: [{ code: "KST_AGENT_RUNS_ACTIVE" }],
    });
    // A refused restart thaws the claims it froze and leaves the run.
    expect(order).toEqual(["freeze", "end false true", "thaw"]);
    expect(frozen()).toBe(0);
    expect(claimed).toEqual(new Set(["orders"]));

    order.splice(0);
    const confirmed = await routes.handle(bytes(JSON.stringify({ endRuns: true })), "restart");
    expect(confirmed.status).toBe(202);
    // Cancelled before Helm's end aborts its turn, so the run settles cancelled; then no run is
    // claimed again.
    expect(order).toEqual(["freeze", "cancel orders", "end true true", "end claims"]);
    expect(claimed.size).toBe(0);
  });

  it("thaws run claims when Helm's end request fails", async () => {
    const { claims, order, frozen } = runClaims(new Set());
    const routes = createProjectLifecycleRoutes({
      supervisor: { requireReset: async () => undefined, request: () => undefined },
      configurationPath: "/p/karst.config.json",
      inspectDrift: async () => current,
      runs: () => ({
        end: async () => {
          throw new Error("the port failed");
        },
        turnsEnded: async () => undefined,
      }),
      runClaims: () => claims,
    });
    await expect(
      routes.handle(bytes(JSON.stringify({ endRuns: false })), "restart"),
    ).rejects.toThrow("the port failed");
    expect(order).toEqual(["freeze", "thaw"]);
    expect(frozen()).toBe(0);
  });
});

describe("the accepted reply across the boundary channel", () => {
  const closers: (() => void)[] = [];
  afterEach(() => {
    for (const close of closers.splice(0)) close();
  });

  /**
   * The real route on authoring's end of a same-thread `MessageChannel`, its reply read on
   * serving's: the head crosses with the eagerly read first chunk, and the rest only on pulls.
   */
  async function acrossChannel(action: "restart" | "reset") {
    const requests: string[] = [];
    const routes = createProjectLifecycleRoutes({
      supervisor: { requireReset: async () => undefined, request: (taken) => requests.push(taken) },
      configurationPath: "/p/karst.config.json",
      inspectDrift: async () => current,
      runs: () => undefined,
    });
    const { port1, port2 } = new MessageChannel();
    const rethrow = (error: unknown): never => {
      throw error;
    };
    const authoring = createBoundaryChannel(port1, {
      onError: rethrow,
      requests: {
        lifecycle: {
          handle: (member, value) => routes.handle(value as Uint8Array, member as typeof action),
        },
      },
    });
    const serving = createBoundaryChannel(port2, { onError: rethrow });
    closers.push(() => {
      authoring.close();
      serving.close();
    });
    const response = (await serving.request(
      "lifecycle",
      action,
      bytes(JSON.stringify({ endRuns: false })),
    )) as Response;
    return { response, requests };
  }
  /** Lets the messages in flight arrive and the hand-off's timer run. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("hands the restart off only once the receiver pulls past the last chunk", async () => {
    const { response, requests } = await acrossChannel("restart");
    expect(response.status).toBe(202);
    await settle();
    // The first chunk crossed with the reply; the source was not read past it.
    expect(requests).toEqual([]);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(parseProjectLifecycleReplyV1(JSON.parse(new TextDecoder().decode(first.value)))).toEqual(
      { revision: 1, outcome: "accepted", action: "restart" },
    );
    await settle();
    // Read whole, but the writer has not asked past it yet.
    expect(requests).toEqual([]);
    expect((await reader.read()).done).toBe(true);
    await settle();
    expect(requests).toEqual(["restart"]);
  });

  it("hands a reset off when the receiver cancels its body", async () => {
    const { response, requests } = await acrossChannel("reset");
    await settle();
    expect(requests).toEqual([]);
    await response.body!.cancel();
    await settle();
    expect(requests).toEqual(["reset"]);
  });
});

/** Authoring's run claims as the route reaches them, recording each step in `order`. */
function runClaims(claimed: Set<string>) {
  const order: string[] = [];
  let frozen = 0;
  const claims: ProjectLifecycleRunClaims = {
    freezeClaims: () => {
      frozen += 1;
      order.push("freeze");
      let thawed = false;
      return () => {
        if (thawed) return;
        thawed = true;
        frozen -= 1;
        order.push("thaw");
      };
    },
    endClaims: () => {
      order.push("end claims");
    },
    claimedRuns: () => [...claimed],
    cancel: async ({ programId }) => {
      order.push(`cancel ${programId}`);
      claimed.delete(programId);
    },
  };
  return { claims, order, frozen: () => frozen };
}
