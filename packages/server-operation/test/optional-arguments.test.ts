import { describe, expect, it } from "vitest";
import {
  decodeTransportTuple,
  decodeTransportTupleJson,
  encodeTransportTuple,
  encodeTransportTupleJson,
  encodeTransportValue,
  encodeValidatedTuple,
  validateCallableContract,
  validateTransportTuple,
  MAX_TRANSPORT_ARGUMENTS,
  validateTransportValue,
  TRANSPORT_CODEC_REVISION,
  type ServerCallableContract,
  type TransportTupleContract,
} from "../src/index";
import { createMemoryOperationHost } from "../src/host";
import { mintServerFunctionRef } from "../src/host-surface";
import { callableIdentityKey } from "../src/identity";

const args: TransportTupleContract = {
  elements: [{ kind: "string" }, { kind: "string" }],
  optionalFrom: 1,
};
const contract: ServerCallableContract = {
  callableId: "saveProject",
  version: "1",
  meaning: "save project",
  args,
  result: { kind: "canonical" },
  effects: { direct: [], transitive: [] },
  authorization: { narrowing: [] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "test" },
};

describe("optional server argument tuples", () => {
  it("pins optional arity in the frozen callable contract and rejects invalid bounds", () => {
    const checked = validateCallableContract(contract);
    expect(checked.ok && checked.contract.args.optionalFrom).toBe(1);
    for (const optionalFrom of [-1, 2, 0.5, null, "1"]) {
      expect(validateCallableContract({ ...contract, args: { ...args, optionalFrom } }).ok).toBe(
        false,
      );
    }
    for (const optionalFrom of [-1, 2, 0.5]) {
      expect(validateTransportTuple(["name", "id"], { ...args, optionalFrom }).ok).toBe(false);
    }
    expect(
      validateCallableContract({
        ...contract,
        result: { kind: "tuple", elements: [], optionalFrom: 0 },
      }).ok,
    ).toBe(false);
  });

  it("preserves omitted and explicitly undefined slots while enforcing the exact optional suffix", () => {
    for (const supplied of [["name"], ["name", undefined], ["name", "id"]]) {
      const checked = validateTransportTuple(supplied, args);
      expect(checked).toEqual({ ok: true, value: supplied });
      expect(checked.ok && Object.isFrozen(checked.value)).toBe(true);
    }
    for (const supplied of [[], [undefined], ["name", 1], ["name", undefined, "extra"]]) {
      expect(validateTransportTuple(supplied, args).ok).toBe(false);
    }
    expect(validateTransportTuple(["name", undefined], { elements: args.elements }).ok).toBe(false);
    expect(
      validateTransportTuple(["name", { field: undefined }], {
        elements: [{ kind: "string" }, { kind: "canonical" }],
        optionalFrom: 1,
      }),
    ).toEqual({ ok: true, value: ["name", { field: undefined }] });
    expect(validateTransportValue([undefined], { kind: "canonical" }).ok).toBe(false);
  });

  it("keeps omitted, undefined, null and wrapper lookalikes in distinct canonical domains", () => {
    const values = [[], [undefined], [null], [{ kind: "undefined" }]];
    const bytes: string[] = [];
    for (const value of values) {
      const encoded = encodeTransportTuple(value);
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) throw Error("expected positional encoding");
      bytes.push(encoded.encoded);
      expect(decodeTransportTuple(encoded.encoded)).toEqual({ ok: true, value });
    }
    expect(new Set(bytes).size).toBe(values.length);
    expect(encodeTransportValue([undefined]).ok).toBe(false);
    const record = encodeTransportTuple([{ nested: undefined }]);
    expect(record.ok && decodeTransportTuple(record.encoded)).toEqual({
      ok: true,
      value: [{ nested: undefined }],
    });
  });

  it("preserves undefined with Dates and ordered native form arguments over HTTP", () => {
    const form = new FormData();
    form.append("name", "first");
    form.append("name", "second");
    const encoded = encodeTransportTupleJson([undefined, new Date(123), form]);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw Error("expected native tuple HTTP encoding");
    expect(encoded.codec).toBe(TRANSPORT_CODEC_REVISION);
    const decoded = decodeTransportTupleJson(encoded.body, encoded.codec);
    if (!decoded.ok || !Array.isArray(decoded.value))
      throw Error("expected native tuple HTTP inverse");
    expect(decoded.value.length).toBe(3);
    expect(decoded.value[0]).toBeUndefined();
    expect(decoded.value[1]).toEqual(new Date(123));
    expect([...decoded.value[2]]).toEqual([
      ["name", "first"],
      ["name", "second"],
    ]);
    expect(encodeTransportTupleJson([undefined])).toMatchObject({
      ok: true,
      codec: TRANSPORT_CODEC_REVISION,
    });
  });

  it("refuses malformed native undefined rows and noncanonical native domains", () => {
    const domain = "karst.server-operation.v1/native-tuple\n";
    for (const body of [
      '[{"kind":"undefined","value":null}]',
      '[{"kind":"unknown"}]',
      '[{"kind":"json","value":1}]',
      "[]",
    ]) {
      expect(decodeTransportTuple(domain + body).ok, body).toBe(false);
    }
    const sparse = new Array(1);
    const accessor = Object.defineProperty([], "0", {
      get() {
        throw Error("must not execute");
      },
      enumerable: true,
    });
    for (const input of [sparse, accessor, Object.assign([undefined], { extra: "retained" })]) {
      expect(encodeTransportTuple(input).ok).toBe(false);
      expect(
        validateTransportTuple(input, { elements: [{ kind: "canonical" }], optionalFrom: 0 }).ok,
      ).toBe(false);
    }
  });

  it("admits any number of rest arguments, keeping explicit undefined and native forms there", () => {
    const rest: TransportTupleContract = {
      elements: [{ kind: "string" }],
      rest: { kind: "server-function-argument" },
    };
    const form = new FormData();
    for (const supplied of [["name"], ["name", undefined], ["name", "a", undefined, form]]) {
      const checked = validateTransportTuple(supplied, rest);
      expect(checked).toEqual({ ok: true, value: supplied });
      expect(encodeValidatedTuple(supplied, rest).ok).toBe(true);
    }
    expect(validateTransportTuple([], rest).ok).toBe(false);
    // An executor spreads the tuple into the call: the arity cap refuses before a stack overflow.
    const capped = Array.from({ length: MAX_TRANSPORT_ARGUMENTS }, () => "a");
    expect(validateTransportTuple(capped, rest).ok).toBe(true);
    expect(validateTransportTuple([...capped, "a"], rest)).toMatchObject({
      ok: false,
      failure: { reason: "tuple-arity" },
    });
    expect(validateTransportTuple(["name", new Date(Number.NaN)], rest).ok).toBe(false);
    const checked = validateCallableContract({ ...contract, args: rest });
    expect(checked.ok && checked.contract.args).toEqual(rest);
    // A native form is admitted in one trailing position: the last element or the rest tail.
    expect(
      validateCallableContract({
        ...contract,
        args: { elements: [{ kind: "server-function-argument" }], rest: rest.rest },
      }).ok,
    ).toBe(false);
  });

  it("uses the complete optional contract when encoding validated arguments", () => {
    expect(encodeValidatedTuple(["name"], args).ok).toBe(true);
    expect(encodeValidatedTuple(["name", undefined], args).ok).toBe(true);
  });

  it("durably executes and recovers exact supplied argument length", async () => {
    const key = callableIdentityKey(contract);
    const catalog = new Map([[key, contract]]);
    const domainOps = new Map([
      [
        key,
        (supplied: readonly unknown[]) => ({
          length: supplied.length,
          hasIdSlot: Object.hasOwn(supplied, 1),
          idIsUndefined: supplied[1] === undefined,
        }),
      ],
    ]);
    const host = createMemoryOperationHost({ catalog, domainOps });
    const ref = mintServerFunctionRef({
      callableId: contract.callableId,
      version: contract.version,
    });
    for (const [supplied, length] of [
      [["name"], 1],
      [["name", undefined], 2],
    ] as const) {
      const accepted = await host.acceptRun(ref, supplied);
      expect(accepted.ok).toBe(true);
      if (!accepted.ok) throw Error("expected optional acceptance");
      const restarted = createMemoryOperationHost({ catalog, domainOps, journal: host.journal });
      const outcome = await restarted.execution.recover(accepted.invocationId);
      expect(outcome).toMatchObject({
        ok: true,
        outcome: {
          kind: "succeeded",
          result: { length, hasIdSlot: length === 2, idIsUndefined: true },
        },
      });
    }
  });
});
