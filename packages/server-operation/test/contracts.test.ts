/**
 * ServerCallableContract, opaque ServerFunctionRef, transport contracts.
 */
import { describe, expect, it } from "vitest";

import * as pub from "../src/index";
import {
  isServerFunctionRef,
  validateCallableContract,
  type ServerCallableContract,
  type TransportValueContract,
} from "../src/index";
import * as hostSurface from "../src/host-surface";
import { mintServerFunctionRef, serverFunctionRefMeta } from "../src/host-surface";

const RESULT: TransportValueContract = {
  kind: "object",
  fields: {
    ok: { kind: "boolean" },
  },
};

const SAMPLE: ServerCallableContract = {
  callableId: "todo.create",
  version: "1",
  meaning: "create a todo",
  effects: {
    direct: ["store.todo.write"],
    transitive: ["store.todo.read"],
  },
  authorization: {
    narrowing: ["tenant", "session"],
  },
  execution: {
    vehicle: "interpreted-rpc-shell",
    meteringPolicy: "tenant-default",
  },
  args: { elements: [{ kind: "object", fields: { title: { kind: "string" } } }] },
  result: RESULT,
};

describe("ServerCallableContract", () => {
  it("validates a well-formed contract", () => {
    const r = validateCallableContract(SAMPLE);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.contract.callableId).toBe("todo.create");
      expect(Object.isFrozen(r.contract)).toBe(true);
    }
  });

  it("deep-freezes nested result/field contracts", () => {
    const mutableResult: TransportValueContract = {
      kind: "object",
      fields: { ok: { kind: "boolean" } },
    };
    const r = validateCallableContract({
      ...SAMPLE,
      result: mutableResult,
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.contract.result.kind === "object") {
      expect(Object.isFrozen(r.contract.result)).toBe(true);
      expect(Object.isFrozen(r.contract.result.fields)).toBe(true);
      expect(() => {
        (r.contract.result as { fields: Record<string, unknown> }).fields["x"] = {
          kind: "string",
        };
      }).toThrow();
    }
  });

  it("requires and deep-freezes effects, authority, execution, and meaning", () => {
    const r = validateCallableContract(SAMPLE);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected valid D1 contract");

    expect(r.contract.effects).toEqual({
      direct: ["store.todo.write"],
      transitive: ["store.todo.read"],
    });
    expect(r.contract.authorization).toEqual({
      narrowing: ["tenant", "session"],
    });
    expect(r.contract.execution).toEqual({
      vehicle: "interpreted-rpc-shell",
      meteringPolicy: "tenant-default",
    });
    expect(Object.isFrozen(r.contract.effects)).toBe(true);
    expect(Object.isFrozen(r.contract.effects.direct)).toBe(true);
    expect(Object.isFrozen(r.contract.effects.transitive)).toBe(true);
    expect(Object.isFrozen(r.contract.authorization)).toBe(true);
    expect(Object.isFrozen(r.contract.authorization.narrowing)).toBe(true);
    expect(Object.isFrozen(r.contract.execution)).toBe(true);
  });

  it.each([
    ["effects", "effects-required"],
    ["authorization", "authorization-required"],
    ["execution", "execution-required"],
  ] as const)("refuses missing %s semantics", (field, reason) => {
    const candidate = { ...SAMPLE } as Record<string, unknown>;
    delete candidate[field];
    const r = validateCallableContract(candidate);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });

  it("refuses per-callable pins: the artifact carries them once", () => {
    const r = validateCallableContract({
      ...SAMPLE,
      pins: { programId: "program:todo", activationId: "activation:1" },
    });
    expect(r).toEqual({ ok: false, reason: "contract-unknown-key", path: ["pins"] });
  });

  it("validates exact nested schemas and non-empty semantic identifiers", () => {
    const unknown = validateCallableContract({
      ...SAMPLE,
      effects: { ...SAMPLE.effects, ambient: ["network"] },
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.reason).toBe("contract-unknown-key");

    const emptyEffect = validateCallableContract({
      ...SAMPLE,
      effects: { ...SAMPLE.effects, direct: [""] },
    });
    expect(emptyEffect.ok).toBe(false);
    if (!emptyEffect.ok) expect(emptyEffect.reason).toBe("semantic-id-invalid");

    const wrongVehicle = validateCallableContract({
      ...SAMPLE,
      execution: {
        ...SAMPLE.execution,
        vehicle: "ambient-fetch",
      },
    });
    expect(wrongVehicle.ok).toBe(false);
    if (!wrongVehicle.ok) expect(wrongVehicle.reason).toBe("execution-vehicle-invalid");
  });

  it("caller mutation of semantic arrays after validation is inert", () => {
    const direct = ["store.todo.write"];
    const narrowing = ["tenant", "session"];
    const candidate: ServerCallableContract = {
      ...SAMPLE,
      effects: { ...SAMPLE.effects, direct },
      authorization: { ...SAMPLE.authorization, narrowing },
    };
    const r = validateCallableContract(candidate);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected valid D1 contract");

    direct.push("network.send");
    narrowing.push("platform");
    expect(r.contract.effects.direct).toEqual(["store.todo.write"]);
    expect(r.contract.authorization.narrowing).toEqual(["tenant", "session"]);
  });

  it("refuses non-finite number literals", () => {
    expect(
      validateCallableContract({
        ...SAMPLE,
        result: { kind: "literal", value: Number.NaN },
      }).ok,
    ).toBe(false);
    expect(
      validateCallableContract({
        ...SAMPLE,
        result: { kind: "literal", value: Number.POSITIVE_INFINITY },
      }).ok,
    ).toBe(false);
  });

  it("refuses missing identity fields", () => {
    expect(validateCallableContract({ ...SAMPLE, callableId: "" }).ok).toBe(false);
    expect(validateCallableContract({ ...SAMPLE, version: "" }).ok).toBe(false);
    expect(validateCallableContract({ ...SAMPLE, meaning: 1 }).ok).toBe(false);
  });

  it("refuses malformed args/result contracts", () => {
    expect(validateCallableContract({ ...SAMPLE, args: null }).ok).toBe(false);
    expect(validateCallableContract({ ...SAMPLE, result: { kind: "nope" } }).ok).toBe(false);
  });

  it("admits one final native argument and refuses every wider placement", () => {
    expect(
      validateCallableContract({
        ...SAMPLE,
        args: { elements: [{ kind: "string" }, { kind: "form-data" }] },
      }).ok,
    ).toBe(true);
    for (const candidate of [
      { args: { elements: [{ kind: "form-data" }, { kind: "string" }] } },
      {
        args: {
          elements: [{ kind: "form-data" }, { kind: "url-search-params" }],
        },
      },
      {
        args: {
          elements: [{ kind: "array", element: { kind: "form-data" } }],
        },
      },
      { result: { kind: "url-search-params" } },
    ]) {
      expect(validateCallableContract({ ...SAMPLE, ...candidate }).ok).toBe(false);
    }
  });

  it("admits generic canonical slots and only permits a generic native argument last", () => {
    expect(
      validateCallableContract({
        ...SAMPLE,
        args: { elements: [{ kind: "canonical" }, { kind: "server-function-argument" }] },
        result: { kind: "canonical" },
      }).ok,
    ).toBe(true);

    const misplaced = validateCallableContract({
      ...SAMPLE,
      args: { elements: [{ kind: "server-function-argument" }, { kind: "canonical" }] },
    });
    expect(misplaced.ok).toBe(false);
    if (!misplaced.ok) expect(misplaced.reason).toBe("native-argument-placement");
  });

  it("preserves an own __proto__ field in the exact contract map", () => {
    // Use defineProperty so `__proto__` is an own key (object-literal form sets prototype).
    const fields: Record<string, TransportValueContract> = { title: { kind: "string" } };
    Object.defineProperty(fields, "__proto__", {
      value: { kind: "string" },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const r = validateCallableContract({
      ...SAMPLE,
      result: {
        kind: "object",
        fields,
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok || r.contract.result.kind !== "object") throw new Error("expected object contract");
    expect(Object.hasOwn(r.contract.result.fields, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(r.contract.result.fields)).toBeNull();
    expect(r.contract.result.fields["__proto__"]).toEqual({ kind: "string" });
    expect(Object.isFrozen(r.contract.result.fields)).toBe(true);
  });

  it("deep-copies result graph so caller mutation after validate is inert", () => {
    const fields: Record<string, TransportValueContract> = {
      ok: { kind: "boolean" },
    };
    const mutableResult: TransportValueContract = {
      kind: "object",
      fields,
    };
    const r = validateCallableContract({
      ...SAMPLE,
      result: mutableResult,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    fields["extra"] = { kind: "string" };
    expect(r.contract.result.kind).toBe("object");
    if (r.contract.result.kind !== "object") throw new Error("expected object");
    expect(r.contract.result.fields).not.toHaveProperty("extra");
  });

  it("Codex#7: rejects element on non-array kind (exact schema)", () => {
    const r = validateCallableContract({
      ...SAMPLE,
      result: { kind: "string", element: { kind: "number" } },
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected failure");
    expect(r.reason).toBe("contract-unknown-key");
  });

  it("Codex#7: rejects optional non-string entries and unknown optional names", () => {
    const badEl = validateCallableContract({
      ...SAMPLE,
      result: {
        kind: "object",
        fields: { title: { kind: "string" } },
        optional: [42 as unknown as string],
      },
    });
    expect(badEl.ok).toBe(false);
    if (badEl.ok) throw new Error("expected failure");
    expect(badEl.reason).toBe("object-optional-name-invalid");

    const unknown = validateCallableContract({
      ...SAMPLE,
      result: {
        kind: "object",
        fields: { title: { kind: "string" } },
        optional: ["missing-field"],
      },
    });
    expect(unknown.ok).toBe(false);
    if (unknown.ok) throw new Error("expected failure");
    expect(unknown.reason).toBe("object-optional-unknown-field");
  });

  it("Codex#7: rejects accessor descriptors on contract shapes", () => {
    const result: Record<string, unknown> = { kind: "string" };
    Object.defineProperty(result, "sneaky", {
      get: () => 1,
      enumerable: true,
    });
    const r = validateCallableContract({
      ...SAMPLE,
      result,
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected failure");
    expect(r.reason).toBe("contract-accessor");
  });

  it("cyclic contract schemas refuse without stack overflow", () => {
    const cyclic: Record<string, unknown> = { kind: "array" };
    cyclic["element"] = cyclic;
    let result: ReturnType<typeof validateCallableContract> | undefined;
    expect(() => {
      result = validateCallableContract({
        ...SAMPLE,
        result: cyclic,
      });
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.reason).toBe("contract-cycle");
  });

  it("negative-zero literal contracts refuse faithful-inverse drift", () => {
    const r = validateCallableContract({
      ...SAMPLE,
      result: { kind: "literal", value: -0 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("contract-unsupported-value");
  });
});

describe("opaque ServerFunctionRef", () => {
  it("is mintable only via host mint and is opaque", () => {
    const ref = mintServerFunctionRef({ callableId: "todo.create", version: "1" });
    expect(isServerFunctionRef(ref)).toBe(true);
    expect(serverFunctionRefMeta(ref)).toEqual({
      callableId: "todo.create",
      version: "1",
    });
    // No enumerable app-visible payload.
    expect(Object.keys(ref as object)).toEqual([]);
    expect(Object.isFrozen(ref)).toBe(true);
  });

  it("rejects forgeries — plain objects are not refs", () => {
    expect(isServerFunctionRef({})).toBe(false);
    expect(isServerFunctionRef({ callableId: "todo.create", version: "1" })).toBe(false);
    expect(serverFunctionRefMeta({ callableId: "x", version: "1" })).toBeUndefined();
  });

  it("carries no route, handler, or authority fields", () => {
    const ref = mintServerFunctionRef({ callableId: "todo.create", version: "1" });
    const meta = serverFunctionRefMeta(ref)!;
    expect(meta).not.toHaveProperty("handler");
    expect(meta).not.toHaveProperty("route");
    expect(meta).not.toHaveProperty("ctx");
    expect(meta).not.toHaveProperty("tenant");
    expect(meta).not.toHaveProperty("credential");
  });

  it("public . barrel does not export mintServerFunctionRef or serverFunctionRefMeta", () => {
    expect(pub).not.toHaveProperty("mintServerFunctionRef");
    expect(pub).not.toHaveProperty("serverFunctionRefMeta");
    expect(typeof pub.isServerFunctionRef).toBe("function");
    // Host surface carries the privileged mints.
    expect(typeof hostSurface.mintServerFunctionRef).toBe("function");
    expect(typeof hostSurface.serverFunctionRefMeta).toBe("function");
  });
});
