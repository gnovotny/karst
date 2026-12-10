/**
 * Pre-acceptance boundary. `docs/specs/diagnostics.md` KST_SERVER_OPERATION_INPUT_REFUSED and KST_SERVER_OPERATION_IDENTITY_REFUSED.
 * Offline, not gated. Each refusal names the guard whose removal makes it fail.
 */
import { readFileSync } from "node:fs";
import { types } from "node:util";

import {
  callableIdentityKey,
  createMemoryOperationHost,
  mintServerFunctionRef,
  type HostRefValidation,
  type InvocationId,
  type OperationHost,
  type ServerCallableContract,
  type ServerFunctionRef,
} from "@karst/server-operation/host";
import { CODEC_DOMAIN_TUPLE, validateCallableContract } from "@karst/server-operation";
import { beforeEach, describe, expect, it } from "vitest";

import {
  createServerOperationTransport,
  ENVELOPE_REFUSAL_REASONS,
  mintTrustedInvocationContext,
  type ServerOperationTransport,
  type TransportAcceptResult,
  type TrustedInvocationContext,
  type TrustedInvocationMaterial,
} from "../src/server-operation-transport.js";

// ── fixtures ────────────────────────────────────────────────────────────────

/** A callable whose result union carries a *domain alternative*. */
const RAW_CONTRACT: ServerCallableContract = {
  callableId: "app.todo.complete",
  version: "v1",
  meaning: "complete a todo",
  args: { elements: [{ kind: "string" }] },
  result: {
    kind: "union",
    variants: [
      {
        kind: "object",
        fields: {
          ok: { kind: "literal", value: true },
          id: { kind: "string" },
        },
      },
      {
        kind: "object",
        fields: {
          ok: { kind: "literal", value: false },
          reason: { kind: "literal", value: "not-found" },
        },
      },
    ],
  },
  effects: { direct: ["storage.local"], transitive: [] },
  authorization: { narrowing: [] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "operation" },
};

/**
 * A second callable whose single argument is an OBJECT. It exists so the
 * transparent-Proxy case in the argument checks has a shape the portable checks would otherwise
 * ACCEPT — a Proxy over `{id:"x"}` is indistinguishable from a plain object
 * without `types.isProxy`. A Proxy in a `string`-typed slot would refuse for
 * the wrong reason and prove nothing.
 */
const RAW_OBJ_CONTRACT: ServerCallableContract = {
  ...RAW_CONTRACT,
  callableId: "app.todo.upsert",
  args: {
    elements: [{ kind: "object", fields: { id: { kind: "string" } } }],
  },
};

function freezeContract(raw: ServerCallableContract): ServerCallableContract {
  const checked = validateCallableContract(raw);
  if (!checked.ok) throw new Error(`fixture contract invalid: ${checked.reason}`);
  return checked.contract;
}

const CONTRACT = freezeContract(RAW_CONTRACT);
const OBJ_CONTRACT = freezeContract(RAW_OBJ_CONTRACT);

const CONTRACT_KEY = callableIdentityKey(CONTRACT);
const OBJ_CONTRACT_KEY = callableIdentityKey(OBJ_CONTRACT);

/** The host's *own* attachment authority. None of it is ever client-supplied. */
const TENANT_ID = "tenant-fixed";
const PROGRAM = Object.freeze({
  programId: "prog-serving-pin",
  activationId: "act-serving-pin",
});

/** The unbranded material a host assembles. A request body could satisfy this. */
function material(): TrustedInvocationMaterial {
  return {
    session: { sessionId: "anon-session-1", incarnation: 3 },
    owner: { ownerId: "owner:server-lane" },
    occurrence: { occurrenceId: "occ:1", sequence: 0 },
  };
}

/**
 * Host-derived per-request material (session/owner/occurrence), minted through
 * the host-side factory. Not the client's — and not
 * expressible as an object literal either.
 */
function trusted(): TrustedInvocationContext {
  const m = material();
  const minted = mintTrustedInvocationContext(m.session, m.owner, m.occurrence);
  if (!minted.ok) throw new Error("fixture: trusted context must mint");
  return minted.trusted;
}

interface Harness {
  readonly transport: ServerOperationTransport;
  readonly ref: ServerFunctionRef;
  /** Ref for {@link OBJ_CONTRACT} — one object-typed argument. */
  readonly objRef: ServerFunctionRef;
  readonly memHost: OperationHost;
  /** How many times the host's minter was actually asked for an identity. */
  mints(): number;
}

function harness(
  overrides: {
    readonly validateRef?: (ref: unknown) => HostRefValidation;
    readonly mintInvocationId?: () => InvocationId;
  } = {},
): Harness {
  const memHost = createMemoryOperationHost({
    catalog: new Map([
      [CONTRACT_KEY, CONTRACT],
      [OBJ_CONTRACT_KEY, OBJ_CONTRACT],
    ]),
    idPrefix: "inv:t5a",
  });
  let mints = 0;
  const transport = createServerOperationTransport({
    tenantId: TENANT_ID,
    program: PROGRAM,
    validateRef: overrides.validateRef ?? ((r) => memHost.validateRef(r)),
    mintInvocationId: () => {
      mints += 1;
      return (overrides.mintInvocationId ?? (() => memHost.mintInvocationId()))();
    },
  });
  return {
    transport,
    memHost,
    ref: mintServerFunctionRef({
      callableId: CONTRACT.callableId,
      version: CONTRACT.version,
    }),
    objRef: mintServerFunctionRef({
      callableId: OBJ_CONTRACT.callableId,
      version: OBJ_CONTRACT.version,
    }),
    mints: () => mints,
  };
}

/** Narrow to the KST_SERVER_OPERATION_INPUT_REFUSED/KST_SERVER_OPERATION_IDENTITY_REFUSED user refusal, failing loudly (not silently) otherwise. */
function refusalOf(r: TransportAcceptResult) {
  if (r.ok) throw new Error("expected a refusal, got an acceptance");
  if (!("refusal" in r)) {
    throw new Error(`expected a user refusal, got ${r.fault.code} / ${r.systemReason}`);
  }
  return r.refusal;
}

/** Narrow to the sanitized-fault arm. */
function faultOf(r: TransportAcceptResult) {
  if (r.ok) throw new Error("expected a refusal, got an acceptance");
  if ("refusal" in r) {
    throw new Error(`expected a system fault, got ${r.refusal.repair.params.reason}`);
  }
  return r;
}

function acceptedOf(r: TransportAcceptResult) {
  if (!r.ok) {
    throw new Error(
      "refusal" in r
        ? `expected acceptance, refused: ${r.refusal.repair.params.reason}`
        : `expected acceptance, faulted: ${r.systemReason}`,
    );
  }
  return r.accepted;
}

// ── the closed envelope ──────────────────────────────────────────────────

describe("server-operation transport · the envelope is closed", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it("accepts exactly {ref, args} and nothing else", () => {
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted()));
    expect(accepted.frozenArgs).toEqual(["todo-1"]);
  });

  // GUARD: the plain-object/prototype check. Delete it and a string envelope
  // reaches the key inventory and refuses for the wrong reason (or throws).
  it("refuses a non-object envelope with a coded KST_SERVER_OPERATION_INPUT_REFUSED", () => {
    const refusal = refusalOf(h.transport.accept("ref=x&args=y", trusted()));
    expect(refusal.code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
    expect(refusal.fault).toBe("user");
    expect(refusal.repair.params.reason).toBe("envelope-not-object");
    expect(h.mints()).toBe(0);
  });

  // GUARD: the required-key check.
  it("refuses an envelope missing `args`", () => {
    const refusal = refusalOf(h.transport.accept({ ref: h.ref }, trusted()));
    expect(refusal.repair.params.reason).toBe("envelope-missing-field");
    expect(refusal.repair).toMatchObject({
      id: "correct-server-operation-input",
      params: { path: ["args"] },
    });
  });

  // GUARD: the descriptor check. THIS is the mutate-between-guard-and-effect
  // case: a getter can answer the guard with a valid tuple and answer the
  // encoder with a different one. The envelope must be data properties only.
  it("refuses an accessor-backed `args` (guard/effect divergence)", () => {
    let reads = 0;
    const envelope = {
      ref: h.ref,
      get args(): readonly unknown[] {
        reads += 1;
        return reads === 1 ? ["todo-1"] : ["todo-EVIL"];
      },
    };
    const refusal = refusalOf(h.transport.accept(envelope, trusted()));
    expect(refusal.repair.params.reason).toBe("envelope-accessor");
    expect(h.mints()).toBe(0);
  });

  // GUARD: `types.isProxy` on the envelope. A transparent Proxy is exactly the
  // shape whose traps can answer two different things (tripwire 13).
  it("refuses a Proxy-backed envelope", () => {
    const target = { ref: h.ref, args: ["todo-1"] };
    const proxied = new Proxy(target, {});
    expect(types.isProxy(proxied)).toBe(true);
    const refusal = refusalOf(h.transport.accept(proxied, trusted()));
    expect(refusal.repair.params.reason).toBe("envelope-exotic");
  });

  // GUARD: `types.isProxy` running BEFORE `Array.isArray`, plus the catch-all.
  // Found by probing, not by reading: `Array.isArray` THROWS on a revoked
  // Proxy, so an earlier ordering made `accept` non-total and the bare throw
  // would have folded to KST_UNCODED_INTERNAL_ERROR at the request boundary — losing KST_SERVER_OPERATION_INPUT_REFUSED.
  it("refuses a revoked-Proxy envelope with a code, never a throw", () => {
    const { proxy, revoke } = Proxy.revocable({ ref: h.ref, args: ["todo-1"] }, {});
    revoke();
    let result: TransportAcceptResult | undefined;
    expect(() => {
      result = h.transport.accept(proxy, trusted());
    }).not.toThrow();
    expect(refusalOf(result!).repair.params.reason).toBe("envelope-exotic");
    expect(h.mints()).toBe(0);
  });

  it("refuses a revoked-Proxy trusted context with a code, never a throw", () => {
    const { proxy, revoke } = Proxy.revocable(trusted(), {});
    revoke();
    let result: TransportAcceptResult | undefined;
    expect(() => {
      result = h.transport.accept(
        { ref: h.ref, args: ["todo-1"] },
        proxy as unknown as TrustedInvocationContext,
      );
    }).not.toThrow();
    expect(faultOf(result!).systemReason).toBe("trusted-context-invalid");
  });

  it("refuses a revoked Proxy inside the arguments with a code, never a throw", () => {
    const { proxy, revoke } = Proxy.revocable({ id: "x" }, {});
    revoke();
    let result: TransportAcceptResult | undefined;
    expect(() => {
      result = h.transport.accept({ ref: h.objRef, args: [proxy] }, trusted());
    }).not.toThrow();
    expect(refusalOf(result!).code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
  });

  // GUARD: the symbol-key check. A symbol-keyed field is invisible to
  // `Object.getOwnPropertyNames`, so without this the allow-list never sees it.
  it("refuses an envelope carrying a symbol key", () => {
    const envelope = { ref: h.ref, args: ["todo-1"], [Symbol("tenant")]: "t" };
    const refusal = refusalOf(h.transport.accept(envelope, trusted()));
    expect(refusal.repair.params.reason).toBe("envelope-exotic");
    expect(h.mints()).toBe(0);
  });

  // GUARD: the enumerability check.
  it("refuses an envelope carrying a non-enumerable key", () => {
    const envelope: Record<string, unknown> = { ref: h.ref, args: ["todo-1"] };
    Object.defineProperty(envelope, "tenantId", {
      value: "tenant-elevated",
      enumerable: false,
    });
    const refusal = refusalOf(h.transport.accept(envelope, trusted()));
    expect(refusal.repair.params.reason).toBe("envelope-exotic");
  });

  // GUARD: the prototype check. A class instance can inherit anything, and its
  // own-key inventory says nothing about what a later `in`/member read sees.
  it("refuses a class-instance envelope", () => {
    class Envelope {
      constructor(
        readonly ref: unknown,
        readonly args: unknown,
      ) {}
    }
    const refusal = refusalOf(h.transport.accept(new Envelope(h.ref, ["todo-1"]), trusted()));
    expect(refusal.repair.params.reason).toBe("envelope-not-object");
  });
});

// ── attachment provenance ────────────────────────────────────────────────

describe("server-operation transport · the host alone attaches", () => {
  it("attaches tenant, session, program, callable version, owner and occurrence", () => {
    const h = harness();
    const t = trusted();
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, t));
    const a = accepted.attachment;

    // Host config — never the envelope, never the trusted per-request context.
    expect(a.tenantId).toBe(TENANT_ID);
    // The serving pin's release image — the host's serving authority.
    expect(a.program).toEqual(PROGRAM);
    // The callable version comes from the *validated contract*, not the client.
    expect(a.callable).toEqual({
      callableId: CONTRACT.callableId,
      version: CONTRACT.version,
    });
    // Host-derived per-request identity.
    expect(a.session).toEqual(t.session);
    expect(a.owner).toEqual(t.owner);
    expect(a.occurrence).toEqual(t.occurrence);
    // Host-minted identity, from the injected minter, exactly once.
    expect(a.invocationId).toBe("inv:t5a:1");
    expect(h.mints()).toBe(1);
  });

  it("deep-freezes the attachment so no later stage can widen it", () => {
    const h = harness();
    const a = acceptedOf(h.transport.accept({ ref: h.ref, args: ["x"] }, trusted())).attachment;
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.session)).toBe(true);
    expect(Object.isFrozen(a.program)).toBe(true);
    expect(Object.isFrozen(a.callable)).toBe(true);
    expect(Object.isFrozen(a.owner)).toBe(true);
    expect(Object.isFrozen(a.occurrence)).toBe(true);
    expect(() => {
      (a as { tenantId: string }).tenantId = "tenant-other";
    }).toThrow(TypeError);
    expect(a.tenantId).toBe(TENANT_ID);
  });

  /**
   * `accept` copies the trusted context rather than aliasing it. The factory
   * already returns a frozen value, so this drives the case
   * the brand cannot prevent — a host that reached `accept` through an `as`
   * cast, carrying a live mutable object. The accept-side copy is what still
   * holds there. GUARD: the `Object.freeze({...})` copies in `readTrusted`.
   */
  it("copies the trusted context — a later mutation of the caller's object cannot widen it", () => {
    const h = harness();
    const mutable = material() as TrustedInvocationContext;
    const a = acceptedOf(h.transport.accept({ ref: h.ref, args: ["x"] }, mutable)).attachment;
    (mutable.owner as { ownerId: string }).ownerId = "owner:someone-else";
    (mutable.session as { incarnation: number }).incarnation = 99;
    expect(a.owner.ownerId).toBe("owner:server-lane");
    expect(a.session.incarnation).toBe(3);
  });

  // GUARD: the trusted-context key allow-list. Without it a second authority
  // source (a `tenantId` riding the trusted context) silently wins.
  it("refuses a trusted context carrying a second authority source (KST_SERVER_TRANSPORT_UNAVAILABLE)", () => {
    const h = harness();
    const r = faultOf(
      h.transport.accept({ ref: h.ref, args: ["x"] }, {
        ...trusted(),
        tenantId: "tenant-elevated",
      } as unknown as TrustedInvocationContext),
    );
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.fault.fault).toBe("system");
    expect(r.fault.repair).toEqual({
      id: "retry-after",
      params: { phase: "pre-accept" },
    });
    expect(r.systemReason).toBe("trusted-context-invalid");
    expect(h.mints()).toBe(0);
  });

  /**
   * `validateRef` hands back a REFERENCE into the host's
   * catalog and `Object.freeze` on the `accepted` wrapper is shallow, so the
   * contract used to stay a live alias: a later write made `accepted.contract`
   * and the frozen `attachment` disagree, and defeated the accept-time vehicle
   * re-check after the fact. Reproduced before fixing — `attachment.callable`
   * held `app.todo.complete` while the contract read `app.EVIL` / `v-EVIL` /
   * `vehicle: compiled`.
   *
   * GUARD: `snapshotContract`. Alias the catalog object back in and all four
   * assertions below fail.
   */
  it("snapshots the contract — a post-accept mutation of the catalog cannot change what was accepted", () => {
    // A MUTABLE contract, as a catalog built from plain objects would hold.
    const live = JSON.parse(JSON.stringify(RAW_CONTRACT)) as ServerCallableContract;
    const h = harness({ validateRef: () => ({ ok: true, contract: live }) });
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted()));

    (live as { callableId: string }).callableId = "app.EVIL";
    (live as { version: string }).version = "v-EVIL";
    (live.execution as { vehicle: string }).vehicle = "compiled";
    (live.args.elements as unknown[])[0] = { kind: "number" };

    expect(accepted.contract.callableId).toBe("app.todo.complete");
    expect(accepted.contract.version).toBe("v1");
    expect(accepted.contract.execution.vehicle).toBe("interpreted-rpc-shell");
    // The one acceptance has ONE authority: contract and attachment agree.
    expect(accepted.attachment.callable).toEqual({
      callableId: accepted.contract.callableId,
      version: accepted.contract.version,
    });
  });

  it("deep-freezes the contract snapshot", () => {
    const live = JSON.parse(JSON.stringify(RAW_CONTRACT)) as ServerCallableContract;
    const h = harness({ validateRef: () => ({ ok: true, contract: live }) });
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted()));
    expect(Object.isFrozen(accepted.contract)).toBe(true);
    expect(Object.isFrozen(accepted.contract.execution)).toBe(true);
    expect(Object.isFrozen(accepted.contract.args)).toBe(true);
    expect(Object.isFrozen(accepted.contract.args.elements)).toBe(true);
    expect(() => {
      (accepted.contract.execution as { vehicle: string }).vehicle = "compiled";
    }).toThrow(TypeError);
    expect(accepted.contract.execution.vehicle).toBe("interpreted-rpc-shell");
  });

  /**
   * The old usability check validated `args.elements` but
   * never `result`, so a half-contract was ACCEPTED and only fell over later
   * inside `validateTransportValue` as a misattributed `mutable-host-object`.
   * An acceptance for a callable that can never publish a result is durable
   * work that cannot terminate — refuse it before acceptance instead.
   *
   * GUARD: `snapshotContract` (via `validateCallableContract`, which requires
   * every contract field, not just the two the old check happened to name).
   */
  it("refuses a half-contract with no `result` BEFORE acceptance (KST_SERVER_TRANSPORT_UNAVAILABLE)", () => {
    const half = { ...RAW_CONTRACT } as Record<string, unknown>;
    delete half["result"];
    const h = harness({
      validateRef: () => ({ ok: true, contract: half as unknown as ServerCallableContract }),
    });
    const r = faultOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted()));
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.systemReason).toBe("ref-contract-unusable");
    expect(h.mints()).toBe(0);
  });

  it("refuses a contract missing any other required field, at the same bar", () => {
    for (const field of ["args", "effects", "authorization", "execution", "meaning"]) {
      const partial = { ...RAW_CONTRACT } as Record<string, unknown>;
      delete partial[field];
      const h = harness({
        validateRef: () => ({ ok: true, contract: partial as unknown as ServerCallableContract }),
      });
      const r = h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted());
      expect(r.ok, `contract without ${field} must refuse`).toBe(false);
      if (!r.ok && "systemReason" in r) {
        expect(r.systemReason).toBe("ref-contract-unusable");
      }
      expect(h.mints()).toBe(0);
    }
  });

  it("refuses a malformed session incarnation (KST_SERVER_TRANSPORT_UNAVAILABLE), minting nothing", () => {
    const h = harness();
    const r = faultOf(
      h.transport.accept(
        { ref: h.ref, args: ["x"] },
        {
          ...trusted(),
          session: { sessionId: "", incarnation: 1.5 },
        },
      ),
    );
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.systemReason).toBe("trusted-context-invalid");
    expect(h.mints()).toBe(0);
  });
});

// ── the refusal classes ──────────────────────────────────────────────────

describe("server-operation transport · client material cannot widen", () => {
  const ATTACHMENT_MATERIAL: readonly (readonly [string, unknown])[] = [
    ["tenantId", "tenant-elevated"],
    ["principal", { id: "root" }],
    ["credential", "Bearer abc"],
    ["callableId", "app.todo.deleteAll"],
    ["programId", "prog-other"],
    ["version", "v99"],
    ["ownerId", "owner:victim"],
    ["occurrenceId", "occ:victim"],
    ["invocationId", "inv:app-minted"],
  ];

  for (const [key, value] of ATTACHMENT_MATERIAL) {
    // GUARD: the envelope key allow-list. Every one of these is one of the nine
    // forbidden kinds. Refusal is before minting and before any acceptance.
    it(`refuses client-supplied ${key} with KST_SERVER_OPERATION_IDENTITY_REFUSED, before minting`, () => {
      const h = harness();
      const r = h.transport.accept({ ref: h.ref, args: ["todo-1"], [key]: value }, trusted());
      const refusal = refusalOf(r);
      expect(refusal.code).toBe("KST_SERVER_OPERATION_IDENTITY_REFUSED");
      expect(refusal.fault).toBe("user");
      expect(refusal.repair.id).toBe("use-opaque-operation-ref");
      expect(refusal.repair.params.reason).toBe("envelope-attachment-material");
      expect(h.mints()).toBe(0);
    });
  }

  // The *classifier* only picks the reason token; the *allow-list* decides
  // ok/not-ok. Kill the classifier and this case still refuses — kill the
  // allow-list and both this and the nine above stop refusing.
  it("refuses an unclassified extra field too (the allow-list, not the classifier, decides)", () => {
    const h = harness();
    const refusal = refusalOf(
      h.transport.accept({ ref: h.ref, args: ["todo-1"], zzz: 1 }, trusted()),
    );
    expect(refusal.repair.params.reason).toBe("envelope-unknown-field");
    expect(refusal.repair.id).toBe("correct-server-operation-input");
    expect(refusal.repair.params).toMatchObject({ path: ["zzz"] });
    expect(h.mints()).toBe(0);
  });

  it("refuses a non-opaque ref through the host's own ladder", () => {
    const h = harness();
    const refusal = refusalOf(
      h.transport.accept({ ref: { callableId: "app.todo.complete" }, args: ["x"] }, trusted()),
    );
    expect(refusal.code).toBe("KST_SERVER_OPERATION_IDENTITY_REFUSED");
    expect(refusal.repair.id).toBe("use-opaque-operation-ref");
    expect(refusal.repair.params.reason).toBe("not-opaque-ref");
    expect(refusal.repair.params.path).toEqual(["ref"]);
    expect(h.mints()).toBe(0);
  });

  it("maps a forged ref to KST_SERVER_OPERATION_IDENTITY_REFUSED, never to the KST_SERVER_TRANSPORT_UNAVAILABLE fallback", () => {
    const h = harness({
      validateRef: () => ({ ok: false, validation: { reason: "forged-ref" } }),
    });
    const refusal = refusalOf(h.transport.accept({ ref: h.ref, args: ["x"] }, trusted()));
    expect(refusal.code).toBe("KST_SERVER_OPERATION_IDENTITY_REFUSED");
    expect(refusal.repair.params.reason).toBe("forged-ref");
  });

  it("maps a ref/contract mismatch to KST_SERVER_OPERATION_IDENTITY_REFUSED", () => {
    const h = harness({
      validateRef: () => ({ ok: false, validation: { reason: "ref-contract-mismatch" } }),
    });
    const refusal = refusalOf(h.transport.accept({ ref: h.ref, args: ["x"] }, trusted()));
    expect(refusal.repair.params.reason).toBe("ref-contract-mismatch");
  });

  it("passes an uncataloged callable through as KST_SERVER_TRANSPORT_UNAVAILABLE (the port's own fault)", () => {
    const h = harness();
    const stranger = mintServerFunctionRef({
      callableId: "app.todo.notAdmitted",
      version: "v1",
    });
    const r = faultOf(h.transport.accept({ ref: stranger, args: ["x"] }, trusted()));
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.fault.repair.params).toEqual({ phase: "pre-accept" });
    expect(r.systemReason).toBe("ref-not-cataloged");
    expect(h.mints()).toBe(0);
  });

  // GUARD: the vehicle re-check. / tripwire 1 — a contract that
  // escaped admission with another vehicle must not execute here.
  it("refuses a contract whose execution vehicle is not the admitted shell", () => {
    const widened = {
      ...CONTRACT,
      execution: { vehicle: "compiled", meteringPolicy: "operation" },
    } as unknown as ServerCallableContract;
    const h = harness({ validateRef: () => ({ ok: true, contract: widened }) });
    const r = faultOf(h.transport.accept({ ref: h.ref, args: ["x"] }, trusted()));
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.systemReason).toBe("ref-contract-unusable");
    expect(h.mints()).toBe(0);
  });

  it("refuses a duplicate minted identity (KST_SERVER_TRANSPORT_UNAVAILABLE) rather than reusing it", () => {
    let n = 0;
    const h = harness({
      mintInvocationId: () => {
        n += 1;
        return "inv:fixed" as InvocationId;
      },
    });
    expect(
      acceptedOf(h.transport.accept({ ref: h.ref, args: ["a"] }, trusted())).attachment
        .invocationId,
    ).toBe("inv:fixed");
    const r = faultOf(h.transport.accept({ ref: h.ref, args: ["b"] }, trusted()));
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.systemReason).toBe("mint-duplicate");
    expect(n).toBe(2);
  });

  it("refuses an empty minted identity (KST_SERVER_TRANSPORT_UNAVAILABLE)", () => {
    const h = harness({ mintInvocationId: () => "" as InvocationId });
    const r = faultOf(h.transport.accept({ ref: h.ref, args: ["a"] }, trusted()));
    expect(r.systemReason).toBe("mint-invalid");
  });

  it("refuses (never throws) when the injected minter throws", () => {
    const h = harness({
      mintInvocationId: () => {
        throw new Error("pg: connection terminated · password=hunter2");
      },
    });
    const r = faultOf(h.transport.accept({ ref: h.ref, args: ["a"] }, trusted()));
    expect(r.fault.code).toBe("KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(r.systemReason).toBe("mint-failed");
    // The raw provider message never rides the fault.
    expect(JSON.stringify(r.fault)).not.toContain("hunter2");
  });

  it("refuses (never throws) when the injected ref validator throws", () => {
    const h = harness({
      validateRef: () => {
        throw new Error("catalog exploded");
      },
    });
    const r = faultOf(h.transport.accept({ ref: h.ref, args: ["a"] }, trusted()));
    expect(r.systemReason).toBe("ref-validation-failed");
  });

  it("exports its refusal reason vocabulary as a closed, frozen set", () => {
    expect(Object.isFrozen(ENVELOPE_REFUSAL_REASONS)).toBe(true);
    expect([...ENVELOPE_REFUSAL_REASONS]).toContain("envelope-attachment-material");
  });
});

// ── arguments: validate → encode → freeze, in that order ─────────────────

describe("server-operation transport · arguments", () => {
  it("canonically encodes the validated tuple under the tuple domain", () => {
    const h = harness();
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted()));
    expect(accepted.encodedArgs).toBe(`${CODEC_DOMAIN_TUPLE}\n["todo-1"]`);
  });

  it("deep-freezes the accepted arguments", () => {
    const h = harness();
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args: ["todo-1"] }, trusted()));
    expect(Object.isFrozen(accepted.frozenArgs)).toBe(true);
    expect(Object.isFrozen(accepted)).toBe(true);
  });

  // GUARD: `frozenArgs` is the validator's deep-frozen COPY, never the caller's
  // array aliased. Alias it and both this case and the freeze case above fail.
  // (Encoding order — copy-then-encode vs. encode-the-caller's-array — is NOT
  // observable here, because validation has already refused every value whose
  // two readings could differ; the copy is what makes that true downstream.)
  it("encodes a copy — mutating the caller's array afterwards changes nothing", () => {
    const h = harness();
    const args = ["todo-1"];
    const accepted = acceptedOf(h.transport.accept({ ref: h.ref, args }, trusted()));
    args[0] = "todo-EVIL";
    args.push("extra");
    expect(accepted.frozenArgs).toEqual(["todo-1"]);
    expect(accepted.encodedArgs).toBe(`${CODEC_DOMAIN_TUPLE}\n["todo-1"]`);
  });

  const ARG_REFUSALS: readonly (readonly [string, unknown, string])[] = [
    ["a non-array args", "todo-1", "tuple-not-array"],
    ["wrong arity", ["a", "b"], "tuple-arity"],
    ["a type mismatch", [42], "type-mismatch"],
    ["a Date against a string contract", [new Date(0)], "type-mismatch"],
    ["a mutable host object", [new Map()], "mutable-host-object"],
    ["a function-valued (capability-shaped) argument", [{ call: () => 1 }], "unsupported-value"],
    ["a signal-shaped argument", [{ peek: () => 1 }], "unsupported-value"],
  ];

  for (const [label, args, reason] of ARG_REFUSALS) {
    it(`refuses ${label} with KST_SERVER_OPERATION_INPUT_REFUSED {reason}`, () => {
      const h = harness();
      const refusal = refusalOf(h.transport.accept({ ref: h.ref, args }, trusted()));
      expect(refusal.code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
      expect(refusal.fault).toBe("user");
      expect(refusal.repair.id).toBe("correct-server-operation-input");
      expect(refusal.repair.params.reason).toBe(reason);
      // Argument refusal happens before minting: no identity is burned.
      expect(h.mints()).toBe(0);
    });
  }

  it("refuses a cyclic argument", () => {
    const h = harness();
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    const refusal = refusalOf(h.transport.accept({ ref: h.ref, args: [cycle] }, trusted()));
    expect(refusal.code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
    expect(refusal.repair.params.reason).toBe("cycle");
  });

  // GUARD (tripwire 13): the transport MUST bind `{ isExotic: types.isProxy }`
  // when it calls the portable primitives — the `./host` surface does it for
  // its own factories and cannot do it for ours. A transparent Proxy over a
  // plain string-bearing object passes every portable reflective check, so
  // dropping the detector makes this case ACCEPT.
  it("refuses a transparent Proxy inside the arguments (Proxy detector bound)", () => {
    const h = harness();
    // The un-proxied value is accepted, so the ONLY thing separating these two
    // outcomes is `{ isExotic: types.isProxy }`.
    expect(
      acceptedOf(h.transport.accept({ ref: h.objRef, args: [{ id: "x" }] }, trusted())).frozenArgs,
    ).toEqual([{ id: "x" }]);

    const proxied = new Proxy({ id: "x" }, {});
    const refusal = refusalOf(h.transport.accept({ ref: h.objRef, args: [proxied] }, trusted()));
    expect(refusal.code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
    expect(refusal.repair.params.reason).toBe("mutable-host-object");
  });

  it("refuses a live callable ref smuggled in as an argument", () => {
    const h = harness();
    const refusal = refusalOf(h.transport.accept({ ref: h.ref, args: [h.objRef] }, trusted()));
    expect(refusal.code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
    expect(refusal.repair.params.reason).toBe("mutable-host-object");
  });

  it("refuses an own `__proto__` record against a string contract", () => {
    const h = harness();
    const record = JSON.parse('{"__proto__":{"admin":true}}') as unknown;
    const refusal = refusalOf(h.transport.accept({ ref: h.ref, args: [record] }, trusted()));
    expect(refusal.code).toBe("KST_SERVER_OPERATION_INPUT_REFUSED");
    expect(refusal.repair.params.reason).toBe("type-mismatch");
    expect(h.mints()).toBe(0);
  });
});

// ── guard-removal resistance ─────────────────────────────────────────────

describe("server-operation transport · the guards bite", () => {
  it("never returns an uncoded escape: every refusal carries a Karst diagnostic code", () => {
    const h = harness();
    const cases: readonly unknown[] = [
      undefined,
      null,
      42,
      [],
      { ref: h.ref },
      { args: ["x"] },
      { ref: h.ref, args: ["x"], tenantId: "t" },
      { ref: {}, args: ["x"] },
      { ref: h.ref, args: "x" },
      Object.create({ ref: h.ref, args: ["x"] }),
    ];
    for (const envelope of cases) {
      const r = h.transport.accept(envelope, trusted());
      expect(r.ok, `envelope ${JSON.stringify(envelope)} must refuse`).toBe(false);
      if (r.ok) continue;
      const code = "refusal" in r ? r.refusal.code : r.fault.code;
      expect([
        "KST_SERVER_OPERATION_INPUT_REFUSED",
        "KST_SERVER_OPERATION_IDENTITY_REFUSED",
        "KST_SERVER_TRANSPORT_UNAVAILABLE",
      ]).toContain(code);
    }
  });

  // `accept` is TOTAL. A thrown value with no `code`/`fault`
  // folds to KST_UNCODED_INTERNAL_ERROR at every `faultOf` in the tree, and the real KST_SERVER_OPERATION_INPUT_REFUSED/KST_SERVER_TRANSPORT_UNAVAILABLE
  // is lost. Totality is what keeps the codes reachable.
  it("is total: no input throws out of accept", () => {
    const h = harness();
    const revoked = (() => {
      const { proxy, revoke } = Proxy.revocable({ id: "x" }, {});
      revoke();
      return proxy;
    })();
    const hostile: readonly unknown[] = [
      undefined,
      null,
      Symbol("x"),
      10n,
      revoked,
      new Proxy(
        {},
        {
          ownKeys: () => {
            throw new Error("trap");
          },
        },
      ),
      { ref: h.ref, args: revoked },
      { ref: h.ref, args: [revoked] },
      { ref: revoked, args: ["x"] },
      Object.create(null) as unknown,
    ];
    for (const value of hostile) {
      const results: TransportAcceptResult[] = [];
      expect(() => results.push(h.transport.accept(value, trusted()))).not.toThrow();
      expect(() =>
        results.push(h.transport.accept({ ref: h.ref, args: ["x"] }, value as never)),
      ).not.toThrow();
      for (const r of results) {
        expect(r.ok).toBe(false);
        // The net is a NET: every one of these is caught by a NAMED guard, so
        // `transport-internal` must not appear. If it does, a guard regressed
        // and the net is quietly standing in for it.
        if (!r.ok && "systemReason" in r) {
          expect(r.systemReason).not.toBe("transport-internal");
        }
      }
    }
  });

  it("mints exactly one identity per accepted invocation and none per refusal", () => {
    const h = harness();
    acceptedOf(h.transport.accept({ ref: h.ref, args: ["a"] }, trusted()));
    acceptedOf(h.transport.accept({ ref: h.ref, args: ["b"] }, trusted()));
    for (const bad of [{ ref: h.ref }, { ref: h.ref, args: [1] }, "nope"]) {
      h.transport.accept(bad, trusted());
    }
    expect(h.mints()).toBe(2);
  });

  /**
   * Structural half. This module validates rather than mints
   * session/owner/occurrence, so a host that laundered client-chosen values
   * into the trusted bag would be believed — provenance is not a property of a
   * value, and no runtime check can recover it. The brand moves the guarantee
   * into the type system, where its violation is at least visible.
   *
   * THIS ASSERTION IS CHECKED BY `tsc`, NOT BY VITEST. `@ts-expect-error` fails
   * the build when the marked line does NOT error — so removing the brand turns
   * `pnpm --filter @karst/app-host typecheck` red. Verified by executing
   * exactly that mutation.
   *
   * The honest limit, restated here so a reader of the test does not overread
   * it: an explicit `as` cast or an `any`-typed value still gets through. The
   * proving test that no request-body field reaches the construction site is
   * owed at the construction site.
   */
  it("makes the trusted context unforgeable by an object literal (compile-time)", () => {
    const m = material();
    // @ts-expect-error — a structurally-conforming literal is NOT a
    // TrustedInvocationContext; only `mintTrustedInvocationContext` mints one.
    const literal: TrustedInvocationContext = m;
    void literal;

    // The factory is the one door, and it fails closed on bad material.
    expect(
      mintTrustedInvocationContext({ sessionId: "", incarnation: 0 }, m.owner, m.occurrence).ok,
    ).toBe(false);
    expect(
      mintTrustedInvocationContext(m.session, m.owner, {
        occurrenceId: "occ:1",
        sequence: -1,
      }).ok,
    ).toBe(false);

    // A minted context carries exactly the three own string keys the runtime
    // check requires — the brand costs nothing at runtime.
    const minted = mintTrustedInvocationContext(m.session, m.owner, m.occurrence);
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    expect(Object.keys(minted.trusted).sort()).toEqual(["occurrence", "owner", "session"]);
    expect(Object.getOwnPropertySymbols(minted.trusted)).toHaveLength(0);
    expect(Object.isFrozen(minted.trusted)).toBe(true);
    // And it is a COPY: mutating the source material cannot reach it.
    (m.owner as { ownerId: string }).ownerId = "owner:someone-else";
    expect(minted.trusted.owner.ownerId).toBe("owner:server-lane");
  });

  it("refuses invalid host configuration at construction, not at request time", () => {
    expect(() =>
      createServerOperationTransport({
        tenantId: "",
        program: PROGRAM,
        validateRef: () => ({ ok: false, validation: { reason: "not-opaque-ref" } }),
        mintInvocationId: () => "inv:x" as InvocationId,
      }),
    ).toThrow(/invalid host configuration/);
  });

  // Tripwire evidence: no route lookup, no ambient `fetch`,
  // no `pg`/`tx`, no second dispatch authority. The module's whole import graph
  // is the port plus `node:util`; a future edit that reaches further breaks here.
  it("opens no network, publishes no route, and reads no ambient authority", () => {
    const source = readFileSync(
      new URL("../src/server-operation-transport.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\bfrom "pg"/);
    expect(source).not.toMatch(/resolveRoute|RouteEntry|PgClient/);
    const imports = new Set(
      [...source.matchAll(/^import[^;]*?from "([^"]+)";/gm)].map((m) => m[1]),
    );
    expect([...imports].sort()).toEqual([
      "@karst/server-operation",
      "@karst/server-operation/host",
      "node:util",
    ]);
  });

  /**
   * The structural half of "client material cannot widen the attachment".
   * The runtime half (the envelope allow-list) makes an `envelope.tenantId`
   * read UNREACHABLE, which means a mutation that adds one survives every
   * behavioural test — the guard has already refused. So the invariant is also
   * enforced by construction: `buildAttachment` does not take the envelope, and
   * cannot mention it.
   */
  it("builds the attachment in a function the client envelope does not reach", () => {
    const source = readFileSync(
      new URL("../src/server-operation-transport.ts", import.meta.url),
      "utf8",
    );
    const start = source.indexOf("function buildAttachment(");
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body).not.toMatch(/\benvelope\b/);
    expect(body).not.toMatch(/\bargs\b/);
    expect(body).not.toMatch(/\bref\b/);
  });
});
