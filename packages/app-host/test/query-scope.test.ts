import { queryVersionId, type QueryRuntime } from "@karst/server-operation/query";
import { describe, expect, it, vi } from "vitest";

import type { ArtifactPins } from "../src/artifact.js";
import type { RequestCtx } from "../src/pipeline.js";
import {
  authorizeQueryScopeAttachment,
  holdQueryScope,
  mintQueryScope,
  QUERY_SCOPE_NARROWING,
  retireQueryScope,
  type QueryScopeHold,
  type QueryScopeInvariantFault,
  type QueryScopeRetirementRuntime,
} from "../src/query-scope.js";
import type { AnonymousSessionIncarnation } from "../src/server-operation-transport.js";

const REQUEST: RequestCtx = Object.freeze({
  tenantId: "tenant:scope",
  me: null,
  requestId: "request:scope",
});

const PINS: ArtifactPins = Object.freeze({
  programId: "program:scope",
  activationId: "activation:scope",
});

const SESSION: AnonymousSessionIncarnation = Object.freeze({
  sessionId: "session:scope",
  incarnation: 3,
});

const VERSION = queryVersionId("query-version:scope");

function expectRefusal(
  result: ReturnType<typeof mintQueryScope> | ReturnType<typeof authorizeQueryScopeAttachment>,
  reason: string,
): void {
  expect(result).toEqual({
    ok: false,
    refusal: {
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      fault: "user",
      message: `live-query attachment refused: ${reason}`,
      repair: {
        id: "use-opaque-query-ref",
        params: { reason },
      },
    },
  });
}

function expectHostFault(
  result: ReturnType<typeof mintQueryScope> | ReturnType<typeof authorizeQueryScopeAttachment>,
  reason: string,
): void {
  expect(result).toEqual({
    ok: false,
    refusal: {
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      message: `live-query host authority unavailable: ${reason}`,
      repair: {
        id: "report-system-fault",
        params: { reason },
      },
    },
  });
}

function mint(
  request: RequestCtx = REQUEST,
  pins: ArtifactPins | undefined = PINS,
  session: AnonymousSessionIncarnation | undefined = SESSION,
) {
  const result = mintQueryScope(request, pins, session);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("fixture scope did not mint");
  return result.scope;
}

function hold(
  scope: ReturnType<typeof mint>,
  runtime: QueryScopeRetirementRuntime,
  releasePin: () => void,
  pins: ArtifactPins = PINS,
  session: AnonymousSessionIncarnation = SESSION,
): QueryScopeHold {
  const authorized = authorizeQueryScopeAttachment(scope, REQUEST, pins, session, VERSION, VERSION);
  expect(authorized.ok).toBe(true);
  if (!authorized.ok) {
    throw new Error("fixture scope did not authorize");
  }
  const held = holdQueryScope(authorized.authorization, runtime, releasePin);
  expect(held.ok).toBe(true);
  if (!held.ok) throw new Error("fixture scope did not hold");
  return held.hold;
}

describe("query scope narrowing", () => {
  it("narrows by the user: signed out is one value, and each user has their own scope", () => {
    expect(QUERY_SCOPE_NARROWING).toContain("user");
    const ada: RequestCtx = Object.freeze({ ...REQUEST, me: Object.freeze({ id: "user:ada" }) });
    const bob: RequestCtx = Object.freeze({ ...REQUEST, me: Object.freeze({ id: "user:bob" }) });
    const attach = (scope: ReturnType<typeof mint>, request: RequestCtx) =>
      authorizeQueryScopeAttachment(scope, request, PINS, SESSION, VERSION, VERSION);

    expect(attach(mint(ada), ada).ok).toBe(true);
    expect(attach(mint(REQUEST), REQUEST).ok).toBe(true);
    for (const [minted, attached] of [
      [ada, bob],
      [ada, REQUEST],
      [REQUEST, ada],
    ] as const) {
      expectRefusal(attach(mint(minted), attached), "scope-narrowing-mismatch");
    }
  });

  it.each([
    ["an empty id", { id: "" }],
    ["no id", {}],
    ["more than an id", { id: "user:ada", role: "admin" }],
  ])("fails closed on a user with %s", (_name, me) => {
    expectHostFault(
      mintQueryScope({ ...REQUEST, me } as RequestCtx, PINS, SESSION),
      "user-source-unavailable",
    );
  });

  it("asserts today's common production branch directly: missing artifact pins fail closed", () => {
    expectHostFault(mintQueryScope(REQUEST, undefined, undefined), "program-source-unavailable");
  });

  it.each([
    ["tenant", { ...REQUEST, tenantId: "" }, PINS, SESSION, "tenant-source-unavailable"],
    ["program", REQUEST, { ...PINS, programId: "" }, SESSION, "program-source-unavailable"],
    [
      "activation",
      REQUEST,
      { ...PINS, activationId: "" },
      SESSION,
      "activation-source-unavailable",
    ],
    ["absent anonymous session", REQUEST, PINS, undefined, "anonymous-session-source-unavailable"],
    [
      "empty anonymous session",
      REQUEST,
      PINS,
      { ...SESSION, sessionId: "" },
      "anonymous-session-source-unavailable",
    ],
    [
      "invalid anonymous session incarnation",
      REQUEST,
      PINS,
      { ...SESSION, incarnation: -1 },
      "anonymous-session-source-unavailable",
    ],
  ] as const)(
    "treats absent or empty %s authority as a refusal, never a wildcard",
    (_axis, request, pins, session, reason) => {
      expectHostFault(
        mintQueryScope(request as RequestCtx, pins as ArtifactPins | undefined, session),
        reason,
      );
    },
  );

  it("mints one stable opaque identity for one authorization incarnation", () => {
    const first = mint();
    const second = mint({ ...REQUEST }, { ...PINS }, { ...SESSION });

    expect(second).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Reflect.ownKeys(first)).toEqual([]);
  });

  it("refuses widened authority source bags instead of ignoring extra coordinates", () => {
    expectHostFault(
      mintQueryScope({ ...REQUEST, tenantSelector: "*" } as RequestCtx, PINS, SESSION),
      "tenant-source-unavailable",
    );
    expectHostFault(
      mintQueryScope(REQUEST, { ...PINS, substrate: "other" } as ArtifactPins, SESSION),
      "program-source-unavailable",
    );
    expectHostFault(
      mintQueryScope(REQUEST, PINS, {
        ...SESSION,
        sessionSelector: "*",
      } as AnonymousSessionIncarnation),
      "anonymous-session-source-unavailable",
    );
  });
});

describe("query scope attachment refusal — KST_LIVE_QUERY_ATTACHMENT_REFUSED", () => {
  it("refuses a structurally identical forgery and a serialize/parse round-trip", () => {
    const scope = mint();
    const forged = Object.freeze(Object.create(null)) as unknown;
    const roundTrip = JSON.parse(JSON.stringify(scope)) as unknown;

    for (const candidate of [forged, roundTrip]) {
      expectRefusal(
        authorizeQueryScopeAttachment(candidate, REQUEST, PINS, SESSION, VERSION, VERSION),
        "scope-not-host-minted",
      );
    }
  });

  it.each([
    ["tenant retarget", { ...REQUEST, tenantId: "tenant:other" }, PINS, SESSION],
    ["program retarget", REQUEST, { ...PINS, programId: "program:other" }, SESSION],
    ["activation retarget", REQUEST, { ...PINS, activationId: "activation:other" }, SESSION],
    ["session widening", REQUEST, PINS, { ...SESSION, incarnation: SESSION.incarnation + 1 }],
  ] as const)("refuses %s of a host-minted scope", (_case, request, pins, session) => {
    const scope = mint();
    expectRefusal(
      authorizeQueryScopeAttachment(
        scope,
        request as RequestCtx,
        pins as ArtifactPins,
        session as AnonymousSessionIncarnation,
        VERSION,
        VERSION,
      ),
      "scope-narrowing-mismatch",
    );
  });

  it("refuses a scope attached under a different sibling QueryEntryKey.versionId", () => {
    const scope = mint();
    expectRefusal(
      authorizeQueryScopeAttachment(
        scope,
        REQUEST,
        PINS,
        SESSION,
        queryVersionId("query-version:other"),
        VERSION,
      ),
      "query-version-mismatch",
    );
  });

  it("provides a use-opaque-query-ref repair that reaches a valid retry", () => {
    const forged = {};
    const refused = authorizeQueryScopeAttachment(forged, REQUEST, PINS, SESSION, VERSION, VERSION);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("fixture forgery unexpectedly attached");
    expect(refused.refusal.repair.id).toBe("use-opaque-query-ref");

    const scope = mint();
    const retried = authorizeQueryScopeAttachment(scope, REQUEST, PINS, SESSION, VERSION, VERSION);
    expect(retried.ok).toBe(true);
    if (!retried.ok) throw new Error("opaque retry unexpectedly refused");
    expect(retried.authorization.scope).toBe(scope);
    expect(retried.authorization.versionId).toBe(VERSION);
  });

  it("copies authority facts and refuses accessor/Proxy mutation seams", () => {
    const mutableRequest = { ...REQUEST };
    const mutablePins = { ...PINS };
    const mutableSession = { ...SESSION };
    const scope = mint(mutableRequest, mutablePins, mutableSession);

    mutableRequest.tenantId = "tenant:mutated";
    mutablePins.programId = "program:mutated";
    mutableSession.incarnation += 1;

    const original = authorizeQueryScopeAttachment(scope, REQUEST, PINS, SESSION, VERSION, VERSION);
    expect(original.ok).toBe(true);
    expectRefusal(
      authorizeQueryScopeAttachment(
        scope,
        mutableRequest,
        mutablePins,
        mutableSession,
        VERSION,
        VERSION,
      ),
      "scope-narrowing-mismatch",
    );

    const getter = vi.fn(() => PINS.programId);
    const accessorPins = {
      get programId(): string {
        return getter();
      },
      activationId: PINS.activationId,
    };
    expectHostFault(mintQueryScope(REQUEST, accessorPins, SESSION), "program-source-unavailable");
    expect(getter).not.toHaveBeenCalled();

    const proxyPins = new Proxy({ ...PINS }, {});
    expectHostFault(mintQueryScope(REQUEST, proxyPins, SESSION), "program-source-unavailable");
  });

  it("refuses non-plain, symbolic, and non-enumerable authority sources", () => {
    const inherited = Object.assign(
      Object.create({ inheritedAuthority: true }) as Record<string, unknown>,
      PINS,
    ) as ArtifactPins;
    expectHostFault(mintQueryScope(REQUEST, inherited, SESSION), "program-source-unavailable");

    const symbolic = {
      ...PINS,
      [Symbol("authority")]: "other",
    } as ArtifactPins;
    expectHostFault(mintQueryScope(REQUEST, symbolic, SESSION), "program-source-unavailable");

    const nonEnumerable = Object.defineProperties(
      {},
      {
        programId: {
          value: PINS.programId,
          enumerable: false,
        },
        activationId: {
          value: PINS.activationId,
          enumerable: true,
        },
      },
    ) as ArtifactPins;
    expectHostFault(mintQueryScope(REQUEST, nonEnumerable, SESSION), "program-source-unavailable");
  });
});

describe("transactional query-scope retirement — KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN", () => {
  it("claims a shared leave before releasePin re-enters peer retirement", () => {
    const sharedPins = {
      ...PINS,
      activationId: "activation:peer-release-reentry",
    };
    const sharedSession = { ...SESSION, incarnation: 14 };
    const scope = mint(REQUEST, sharedPins, sharedSession);
    const runtime = { retireScope: vi.fn() };
    let peer: QueryScopeHold;
    let peerResult: ReturnType<typeof retireQueryScope> | undefined;
    const first = hold(
      scope,
      runtime,
      () => {
        peerResult = retireQueryScope(peer);
      },
      sharedPins,
      sharedSession,
    );
    const peerRelease = vi.fn();
    peer = hold(scope, runtime, peerRelease, sharedPins, sharedSession);

    expect(retireQueryScope(first)).toEqual({ ok: true });
    expect(peerResult).toEqual({ ok: true });
    expect(peerRelease).toHaveBeenCalledOnce();
    expect(runtime.retireScope).toHaveBeenCalledOnce();
    expect(runtime.retireScope).toHaveBeenCalledWith(scope);
    expectRefusal(
      authorizeQueryScopeAttachment(scope, REQUEST, sharedPins, sharedSession, VERSION, VERSION),
      "scope-retired",
    );
    expect(mint(REQUEST, sharedPins, sharedSession)).not.toBe(scope);
  });

  it("releases each shared-scope hold and retires the runtime only on the final hold", () => {
    const sharedPins = {
      ...PINS,
      activationId: "activation:shared-holds",
    };
    const sharedSession = { ...SESSION, incarnation: 15 };
    const scope = mint(REQUEST, sharedPins, sharedSession);
    const runtime = { retireScope: vi.fn() };
    const firstRelease = vi.fn();
    const peerRelease = vi.fn();
    const first = hold(scope, runtime, firstRelease, sharedPins, sharedSession);
    const peer = hold(scope, runtime, peerRelease, sharedPins, sharedSession);

    expect(retireQueryScope(first)).toEqual({ ok: true });
    expect(firstRelease).toHaveBeenCalledTimes(1);
    expect(peerRelease).not.toHaveBeenCalled();
    expect(runtime.retireScope).not.toHaveBeenCalled();
    expect(retireQueryScope(first)).toEqual({ ok: true });
    expect(firstRelease).toHaveBeenCalledTimes(1);
    expect(runtime.retireScope).not.toHaveBeenCalled();
    expect(
      authorizeQueryScopeAttachment(scope, REQUEST, sharedPins, sharedSession, VERSION, VERSION),
    ).toMatchObject({ ok: true });

    expect(retireQueryScope(peer)).toEqual({ ok: true });
    expect(peerRelease).toHaveBeenCalledTimes(1);
    expect(runtime.retireScope).toHaveBeenCalledOnce();
    expect(runtime.retireScope).toHaveBeenCalledWith(scope);
    expectRefusal(
      authorizeQueryScopeAttachment(scope, REQUEST, sharedPins, sharedSession, VERSION, VERSION),
      "scope-retired",
    );
  });

  it("retries a failed non-final pin release without retiring its live peer", () => {
    const sharedPins = {
      ...PINS,
      activationId: "activation:shared-release-retry",
    };
    const sharedSession = { ...SESSION, incarnation: 16 };
    const scope = mint(REQUEST, sharedPins, sharedSession);
    const runtime = { retireScope: vi.fn() };
    let attempts = 0;
    const first = hold(
      scope,
      runtime,
      () => {
        attempts += 1;
        if (attempts === 1) throw new Error("first release");
      },
      sharedPins,
      sharedSession,
    );
    const peerRelease = vi.fn();
    const peer = hold(scope, runtime, peerRelease, sharedPins, sharedSession);

    expect(retireQueryScope(first)).toMatchObject({
      ok: false,
      faults: [
        {
          code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN",
          repair: {
            params: { phase: "serving-pin-release" },
          },
        },
      ],
    });
    expect(runtime.retireScope).not.toHaveBeenCalled();
    expect(retireQueryScope(first)).toEqual({ ok: true });
    expect(attempts).toBe(2);
    expect(runtime.retireScope).not.toHaveBeenCalled();

    expect(retireQueryScope(peer)).toEqual({ ok: true });
    expect(peerRelease).toHaveBeenCalledOnce();
    expect(runtime.retireScope).toHaveBeenCalledOnce();
  });

  it("finalizes when a peer leaves before a failed non-final release retries", () => {
    const sharedPins = {
      ...PINS,
      activationId: "activation:failed-release-peer-final",
    };
    const sharedSession = { ...SESSION, incarnation: 17 };
    const scope = mint(REQUEST, sharedPins, sharedSession);
    const runtime = { retireScope: vi.fn() };
    let firstAttempts = 0;
    const first = hold(
      scope,
      runtime,
      () => {
        firstAttempts += 1;
        if (firstAttempts === 1) throw new Error("first release");
      },
      sharedPins,
      sharedSession,
    );
    const peerRelease = vi.fn();
    const peer = hold(scope, runtime, peerRelease, sharedPins, sharedSession);

    expect(retireQueryScope(first)).toMatchObject({ ok: false });
    expect(retireQueryScope(peer)).toEqual({ ok: true });
    expect(runtime.retireScope).toHaveBeenCalledOnce();
    expect(peerRelease).toHaveBeenCalledOnce();
    expectRefusal(
      authorizeQueryScopeAttachment(scope, REQUEST, sharedPins, sharedSession, VERSION, VERSION),
      "scope-retired",
    );

    expect(retireQueryScope(first)).toEqual({ ok: true });
    expect(firstAttempts).toBe(2);
    expect(runtime.retireScope).toHaveBeenCalledOnce();
  });

  it("retries final runtime retirement after its pin already released", () => {
    const retryPins = {
      ...PINS,
      activationId: "activation:runtime-only-retry",
    };
    const retrySession = { ...SESSION, incarnation: 18 };
    const scope = mint(REQUEST, retryPins, retrySession);
    let runtimeAttempts = 0;
    const runtime = {
      retireScope() {
        runtimeAttempts += 1;
        if (runtimeAttempts === 1) {
          throw new Error("runtime failed before retirement");
        }
      },
    };
    const release = vi.fn();
    const held = hold(scope, runtime, release, retryPins, retrySession);

    expect(retireQueryScope(held)).toMatchObject({
      ok: false,
      faults: [
        {
          code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN",
          repair: {
            params: { phase: "runtime-retirement" },
          },
        },
      ],
    });
    expect(runtimeAttempts).toBe(1);
    expect(release).toHaveBeenCalledOnce();

    expect(retireQueryScope(held)).toEqual({ ok: true });
    expect(runtimeAttempts).toBe(2);
    expect(release).toHaveBeenCalledOnce();
  });

  it("quarantines first, retires the runtime, then releases the serving pin exactly once", () => {
    const scope = mint();
    const order: string[] = [];
    const runtime = {
      retireScope(candidate: typeof scope) {
        order.push("retire");
        expect(candidate).toBe(scope);
        const late = authorizeQueryScopeAttachment(scope, REQUEST, PINS, SESSION, VERSION, VERSION);
        expectRefusal(late, "scope-retired");
      },
    };
    const release = vi.fn(() => {
      order.push("release");
    });
    const onFault = vi.fn();
    const held = hold(scope, runtime, release);

    expect(retireQueryScope(held, onFault)).toEqual({
      ok: true,
    });
    expect(order).toEqual(["retire", "release"]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(onFault).not.toHaveBeenCalled();

    expect(retireQueryScope(held, onFault)).toEqual({
      ok: true,
    });
    expect(order).toEqual(["retire", "release"]);

    const replacement = mint();
    expect(replacement).not.toBe(scope);
    expectRefusal(
      authorizeQueryScopeAttachment(scope, REQUEST, PINS, SESSION, VERSION, VERSION),
      "scope-retired",
    );
  });

  it("attempts both coupled effects on failure and emits coded phase-specific faults", () => {
    const scope = mint(
      { ...REQUEST, requestId: "request:retirement-failure" },
      { ...PINS, activationId: "activation:retirement-failure" },
      { ...SESSION, incarnation: 17 },
    );
    const emitted: QueryScopeInvariantFault[] = [];
    const runtime = {
      retireScope() {
        throw new Error("runtime provider detail must not escape");
      },
    };
    const release = vi.fn(() => {
      throw new Error("pin provider detail must not escape");
    });
    const held = hold(
      scope,
      runtime,
      release,
      { ...PINS, activationId: "activation:retirement-failure" },
      { ...SESSION, incarnation: 17 },
    );

    const result = retireQueryScope(held, (fault) => emitted.push(fault));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("fixture retirement unexpectedly succeeded");
    expect(result.faults.map((fault) => fault.repair.params.phase)).toEqual([
      "runtime-retirement",
      "serving-pin-release",
    ]);
    expect(emitted).toEqual(result.faults);
    expect(release).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("provider detail");
    for (const fault of result.faults) {
      expect(fault).toMatchObject({
        code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { scope: expect.stringMatching(/^query-scope-\d+$/u) },
        },
      });
    }
  });

  it("refuses an uncorrelated retirement without releasing any pin", () => {
    const runtime = {
      retireScope: vi.fn() as unknown as QueryRuntime["retireScope"],
    };
    const release = vi.fn();
    const scope = mint(
      { ...REQUEST, requestId: "request:forged-retirement" },
      { ...PINS, activationId: "activation:forged-retirement" },
      { ...SESSION, incarnation: 19 },
    );
    const held = hold(
      scope,
      runtime,
      release,
      { ...PINS, activationId: "activation:forged-retirement" },
      { ...SESSION, incarnation: 19 },
    );
    const result = retireQueryScope({});

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("forged retirement unexpectedly succeeded");
    expect(result.faults[0]).toMatchObject({
      code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN",
      repair: {
        params: { phase: "retirement-correlation" },
      },
    });
    expect(runtime.retireScope).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(retireQueryScope(held)).toEqual({ ok: true });
  });

  it("refuses re-entrant retirement while the outer transaction completes", () => {
    const scope = mint(
      { ...REQUEST, requestId: "request:retirement-reentry" },
      { ...PINS, activationId: "activation:retirement-reentry" },
      { ...SESSION, incarnation: 23 },
    );
    const innerRelease = vi.fn();
    let inner: ReturnType<typeof retireQueryScope> | undefined;
    let held: QueryScopeHold;
    const runtime = {
      retireScope() {
        inner = retireQueryScope(held);
      },
    };
    const outerRelease = vi.fn();
    held = hold(
      scope,
      runtime,
      outerRelease,
      { ...PINS, activationId: "activation:retirement-reentry" },
      { ...SESSION, incarnation: 23 },
    );

    expect(retireQueryScope(held)).toEqual({
      ok: true,
    });
    expect(inner).toMatchObject({
      ok: false,
      faults: [
        {
          code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN",
          repair: {
            params: { phase: "retirement-correlation" },
          },
        },
      ],
    });
    expect(innerRelease).not.toHaveBeenCalled();
    expect(outerRelease).toHaveBeenCalledTimes(1);
  });

  it("retries only failed legs, and a throwing reporter cannot starve release", () => {
    const scope = mint(
      { ...REQUEST, requestId: "request:retirement-retry" },
      { ...PINS, activationId: "activation:retirement-retry" },
      { ...SESSION, incarnation: 29 },
    );
    let runtimeAttempts = 0;
    let releaseAttempts = 0;
    const runtime = {
      retireScope() {
        runtimeAttempts += 1;
        if (runtimeAttempts === 1) throw new Error("first runtime attempt");
      },
    };
    const release = () => {
      releaseAttempts += 1;
      if (releaseAttempts === 1) throw new Error("first release attempt");
    };
    const held = hold(
      scope,
      runtime,
      release,
      { ...PINS, activationId: "activation:retirement-retry" },
      { ...SESSION, incarnation: 29 },
    );

    const first = retireQueryScope(held, () => {
      throw new Error("reporter is observational");
    });
    expect(first.ok).toBe(false);
    expect(runtimeAttempts).toBe(1);
    expect(releaseAttempts).toBe(1);

    expect(retireQueryScope(held)).toEqual({ ok: true });
    expect(runtimeAttempts).toBe(2);
    expect(releaseAttempts).toBe(2);

    expect(retireQueryScope(held)).toEqual({ ok: true });
    expect(runtimeAttempts).toBe(2);
    expect(releaseAttempts).toBe(2);
  });
});
