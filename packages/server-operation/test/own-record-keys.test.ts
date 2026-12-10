import { describe, expect, it } from "vitest";
import {
  decodeTransportValue,
  encodeTransportValue,
  validateTransportValue,
  decodeTransportJson,
  encodeTransportJson,
  decodeTransportTuple,
  encodeTransportTuple,
  structuralCopyAndFreeze,
  validateCallableContract,
  type ServerCallableContract,
} from "../src/index";
import { createMemoryOperationHost } from "../src/host";
import { mintServerFunctionRef } from "../src/host-surface";
import { callableIdentityKey } from "../src/identity";

const document = () =>
  JSON.parse(
    '{"writer":"ordinary-create","__proto__":{"retained":true},"constructor":"own-document-key","nested":{"flags":[false,"",null,0]}}',
  );

describe("ordinary record property names", () => {
  it("returns stored JSON with own __proto__ through the durable result boundary", async () => {
    const contract: ServerCallableContract = {
      callableId: "listOrders",
      version: "1",
      meaning: "read orders",
      args: { elements: [] },
      result: { kind: "canonical" },
      effects: { direct: [], transitive: [] },
      authorization: { narrowing: [] },
      execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "test" },
    };
    const key = callableIdentityKey(contract);
    const rows = [{ id: "order", metadata: document() }];
    const catalog = new Map([[key, contract]]);
    let calls = 0;
    const domainOps = new Map([
      [
        key,
        () => {
          calls++;
          return rows;
        },
      ],
    ]);
    const host = createMemoryOperationHost({ catalog, domainOps });
    const accepted = await host.acceptRun(
      mintServerFunctionRef({ callableId: contract.callableId, version: contract.version }),
      [],
    );
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) throw Error("acceptance refused");
    const recovered = createMemoryOperationHost({ catalog, domainOps, journal: host.journal });
    const outcome = await recovered.execution.recover(accepted.invocationId);
    expect(outcome).toMatchObject({ ok: true, outcome: { kind: "succeeded", result: rows } });
    expect(calls).toBe(1);
  });

  it("encodes own record names without confusing them with object prototypes", () => {
    const input = document();
    const validated = validateTransportValue(input, { kind: "canonical" });
    expect(validated.ok).toBe(true);
    const encoded = encodeTransportValue(input);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw Error(JSON.stringify(encoded.failure));
    const decoded = decodeTransportValue(encoded.encoded);
    expect(decoded).toEqual({ ok: true, value: input });
    if (!decoded.ok) throw Error("decode refused");
    expect(Object.hasOwn(decoded.value as object, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(decoded.value)).toBeNull();
    expect(Object.hasOwn(Object.prototype, "retained")).toBe(false);
  });

  it.each(["plain", "null"] as const)(
    "preserves %s-prototype records in plain, dated and optional domains",
    (prototype) => {
      for (const extra of [
        {},
        { date: new Date(123) },
        { optional: undefined, date: new Date(123) },
      ]) {
        const input = Object.assign(
          Object.create(prototype === "plain" ? Object.prototype : null),
          extra,
        );
        for (const [key, value] of Object.entries(document())) {
          Object.defineProperty(input, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        const copy = structuralCopyAndFreeze(input) as Record<string, unknown>;
        const value = encodeTransportValue(input);
        const tuple = encodeTransportTuple([input]);
        const http = encodeTransportJson({ value: input, data: { "orders[]": [input] } });
        if (!value.ok || !tuple.ok || !http.ok) throw Error("own record refused");
        expect(decodeTransportValue(value.encoded)).toEqual({ ok: true, value: input });
        expect(decodeTransportTuple(tuple.encoded)).toEqual({ ok: true, value: [input] });
        expect(decodeTransportJson(http.body, http.codec)).toEqual({
          ok: true,
          value: { value: input, data: { "orders[]": [input] } },
        });
        expect(Object.getPrototypeOf(copy)).toBeNull();
        expect(Object.hasOwn(copy, "__proto__")).toBe(true);
        expect(Object.hasOwn(copy, "constructor")).toBe(true);
        expect(Object.isFrozen(copy["__proto__"])).toBe(true);
        input["__proto__"].retained = false;
        expect(copy["__proto__"]).toEqual({ retained: true });
        expect(Object.getPrototypeOf(input)).toBe(prototype === "plain" ? Object.prototype : null);
      }
    },
  );

  it("does not invoke inherited setters or accept inherited/accessor data", () => {
    const original = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__")!;
    let setters = 0;
    const input = document();
    let copied: unknown;
    let encoded: ReturnType<typeof encodeTransportValue> | undefined;
    try {
      Object.defineProperty(Object.prototype, "__proto__", {
        configurable: true,
        get: original.get,
        set() {
          setters++;
        },
      });
      copied = structuralCopyAndFreeze(input);
      encoded = encodeTransportValue(input);
      if (encoded.ok) copied = decodeTransportValue(encoded.encoded);
    } finally {
      Object.defineProperty(Object.prototype, "__proto__", original);
    }
    expect(setters).toBe(0);
    expect(encoded?.ok).toBe(true);
    expect(copied).toEqual({ ok: true, value: input });
    let getters = 0;
    const accessor = Object.defineProperty({}, "__proto__", {
      enumerable: true,
      get() {
        getters++;
        return {};
      },
    });
    expect(encodeTransportValue(accessor).ok).toBe(false);
    expect(getters).toBe(0);
    expect(encodeTransportValue(Object.create({ inherited: true })).ok).toBe(false);
    const array = Object.defineProperty([], "__proto__", { enumerable: true, value: {} });
    expect(encodeTransportValue(array).ok).toBe(false);
    expect(Object.hasOwn(Object.prototype, "retained")).toBe(false);
  });

  it("retains closed schema metadata and exact own-field contracts", () => {
    const fields = {
      ["__proto__"]: { kind: "string" as const },
      constructor: { kind: "number" as const },
    };
    const contract = { kind: "object" as const, fields, optional: ["__proto__"] };
    const input = { ["__proto__"]: undefined, constructor: 2 };
    expect(validateTransportValue(input, contract)).toEqual({ ok: true, value: input });
    expect(validateTransportValue(input, { ...contract, optional: [] }).ok).toBe(false);
    expect(validateTransportValue(input, { kind: "object", fields: {} })).toMatchObject({
      ok: false,
      failure: { reason: "unknown-field" },
    });
    expect(validateCallableContract({ ["__proto__"]: {} })).toMatchObject({
      ok: false,
      reason: "forbidden-key",
    });
  });
});
