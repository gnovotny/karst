import { describe, expect, it } from "vitest";
import {
  decodeOperationResult,
  decodeTransportJson,
  decodeTransportTuple,
  decodeTransportTupleJson,
  decodeTransportValue,
  encodeOperationResult,
  encodeTransportJson,
  encodeTransportTuple,
  encodeTransportTupleJson,
  encodeTransportValue,
  structuralCopyAndFreeze,
  validateTransportValue,
  validateCallableContract,
  TRANSPORT_CODEC_REVISION,
  type ServerCallableContract,
} from "../src/index";
import { createMemoryOperationHost } from "../src/host";
import { mintServerFunctionRef } from "../src/host-surface";
import { callableIdentityKey } from "../src/identity";

function bytes(value: unknown): string {
  const result = encodeTransportValue(value);
  expect(result.ok).toBe(true);
  if (!result.ok) throw Error(JSON.stringify(result.failure));
  return result.encoded;
}

const task = () => ({
  id: undefined,
  projectId: "project",
  title: "Task",
  notes: "Notes",
  priority: "High",
  dueDate: new Date("2026-10-24T00:00:00.000Z"),
});

describe("optional record transport", () => {
  it("preserves the exact saveTask record, nested presence, and detached frozen copies", () => {
    const source = { task: task(), rows: [{ id: undefined }] };
    const frozen = structuralCopyAndFreeze(source) as typeof source;
    expect(frozen).toEqual(source);
    expect(Object.hasOwn(frozen.task, "id")).toBe(true);
    expect(Object.hasOwn(frozen.rows[0]!, "id")).toBe(true);
    expect(Object.isFrozen(frozen.task)).toBe(true);
    expect(Object.isFrozen(frozen.rows[0])).toBe(true);
    source.task.title = "Changed";
    source.task.dueDate.setTime(0);
    expect(frozen.task.title).toBe("Task");
    expect(frozen.task.dueDate.toISOString()).toBe("2026-10-24T00:00:00.000Z");
  });

  it("validates explicit undefined only at exact optional fields", () => {
    const optional = {
      kind: "object",
      fields: { id: { kind: "string" }, title: { kind: "string" } },
      optional: ["id"],
    } as const;
    const checked = validateTransportValue({ id: undefined, title: "Task" }, optional);
    expect(checked).toEqual({ ok: true, value: { id: undefined, title: "Task" } });
    expect(checked.ok && Object.hasOwn(checked.value as object, "id")).toBe(true);
    expect(validateTransportValue({ title: "Task" }, optional)).toEqual({
      ok: true,
      value: { title: "Task" },
    });
    expect(
      validateTransportValue({ id: undefined, title: "Task" }, { ...optional, optional: [] }).ok,
    ).toBe(false);
    expect(validateTransportValue({ id: null, title: "Task" }, optional).ok).toBe(false);
    expect(validateTransportValue({ id: undefined, title: undefined }, optional).ok).toBe(false);
    expect(
      validateTransportValue(
        { id: undefined },
        { kind: "object", fields: { id: { kind: "canonical" } } },
      ).ok,
    ).toBe(false);
  });

  it("keeps presence, null, tagged lookalikes and property order in exact canonical identities", () => {
    const inputs = [{}, { id: undefined }, { id: null }, { id: ["undefined", null] }];
    const encoded = inputs.map(bytes);
    expect(new Set(encoded).size).toBe(4);
    for (const [index, value] of inputs.entries())
      expect(decodeTransportValue(encoded[index]!)).toEqual({ ok: true, value });
    expect(bytes({ b: 1, a: undefined })).toBe(bytes({ a: undefined, b: 1 }));
    expect(bytes({ id: undefined })).toBe(
      'karst.server-operation.v1/value/optional\n["object",[["id",["undefined",null]]]]',
    );
    expect(bytes({ id: null })).toBe('karst.server-operation.v1/value\n{"id":null}');
    expect(bytes(new Date(123))).toBe('karst.server-operation.v1/value/dated\n["date",123]');
  });

  it("preserves optional records with positional undefined, Dates and native forms", () => {
    const form = new FormData();
    form.append("name", "value");
    const values = [undefined, task(), form];
    const encoded = encodeTransportTupleJson(values);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw Error("tuple refused");
    expect(encoded.codec).toBe(TRANSPORT_CODEC_REVISION);
    const decoded = decodeTransportTupleJson(encoded.body, encoded.codec);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || !Array.isArray(decoded.value)) throw Error("tuple decode refused");
    expect(decoded.value.length).toBe(3);
    expect(decoded.value[0]).toBeUndefined();
    expect(decoded.value[1]).toEqual(task());
    expect(Object.hasOwn(decoded.value[1], "id")).toBe(true);
    expect([...decoded.value[2]]).toEqual([["name", "value"]]);
    const plain = encodeTransportTuple([task()]);
    expect(plain.ok && decodeTransportTuple(plain.encoded)).toEqual({ ok: true, value: [task()] });
  });

  it("marks complete response envelopes and restores optional query and single-flight values", () => {
    const envelope = {
      value: { id: undefined },
      data: { tasks: [task()] },
      metadata: { marker: undefined },
    };
    const encoded = encodeTransportJson(envelope);
    expect(encoded).toMatchObject({ ok: true, codec: TRANSPORT_CODEC_REVISION });
    if (!encoded.ok) throw Error("response refused");
    const decoded = decodeTransportJson(encoded.body, encoded.codec);
    expect(decoded).toEqual({ ok: true, value: envelope });
    const result = encodeOperationResult(envelope);
    expect(result.ok && decodeOperationResult(result.encoded)).toEqual({
      ok: true,
      value: envelope,
    });
  });

  it("retains unit/array restrictions and rejects malformed or redundant optional domains", () => {
    for (const value of [undefined, [undefined], { rows: [undefined] }])
      expect(encodeTransportValue(value).ok).toBe(false);
    const unit = encodeOperationResult(undefined);
    expect(unit.ok && decodeOperationResult(unit.encoded)).toEqual({ ok: true, value: undefined });
    const prefix = "karst.server-operation.v1/value/optional\n";
    for (const body of [
      '["undefined",null]',
      '["array",[["undefined",null]]]',
      '["object",[]]',
      '["date",123]',
      '["object",[["id",["undefined",1]]]]',
      '["object",[["id",["undefined",null]],["id",["value",1]]]]',
    ]) {
      expect(decodeTransportValue(prefix + body).ok, body).toBe(false);
    }
    const forgedNativeJson =
      'karst.server-operation.v1/native-tuple/optional\n["array",[["object",[["kind",["value","json"]],["value",["undefined",null]]]]]]';
    expect(decodeTransportTuple(forgedNativeJson).ok).toBe(false);
    const accessor = Object.defineProperty({}, "id", {
      get() {
        throw Error("must not execute");
      },
      enumerable: true,
    });
    const cycle: Record<string, unknown> = { id: undefined };
    cycle.self = cycle;
    for (const value of [accessor, cycle, { id: undefined, callback() {} }])
      expect(encodeTransportValue(value).ok).toBe(false);
  });

  it("executes and recovers optional record presence through durable canonical arguments and results", async () => {
    const contract: ServerCallableContract = {
      callableId: "saveTask",
      version: "1",
      meaning: "save task",
      args: { elements: [{ kind: "canonical" }] },
      result: { kind: "canonical" },
      effects: { direct: [], transitive: [] },
      authorization: { narrowing: [] },
      execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "test" },
    };
    expect(
      validateCallableContract({
        ...contract,
        result: { kind: "object", fields: {}, optional: undefined },
      }).ok,
    ).toBe(false);
    expect(validateCallableContract({ ...contract, meaning: undefined }).ok).toBe(false);
    const key = callableIdentityKey(contract),
      catalog = new Map([[key, contract]]);
    const domainOps = new Map([
      [key, (args: readonly unknown[]) => ({ argument: args[0], echoed: undefined })],
    ]);
    const host = createMemoryOperationHost({ catalog, domainOps });
    const ref = mintServerFunctionRef({
      callableId: contract.callableId,
      version: contract.version,
    });
    const accepted = await host.acceptRun(ref, [task()]);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) throw Error("optional record acceptance refused");
    const restarted = createMemoryOperationHost({ catalog, domainOps, journal: host.journal });
    const outcome = await restarted.execution.recover(accepted.invocationId);
    expect(outcome).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: { argument: task(), echoed: undefined } },
    });
  });
});
