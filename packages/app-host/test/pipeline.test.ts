import { hashCanonicalFieldTupleSync } from "@karst/crypto";
import { encodeTransportTuple } from "@karst/server-operation";
import { describe, expect, it } from "vitest";
import type { ArgsSchemaDescriptor, RouteEntry, VersionArtifact } from "../src/artifact.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import {
  argsHash,
  checkArgs,
  resolveRoute,
  transportArgsReject,
  type CodedReject,
} from "../src/pipeline.js";

const sig = (name: string) => ({ name, effects: [] });

function route(overrides: Partial<RouteEntry> = {}): RouteEntry {
  return {
    path: "tasks:add",
    handler: { kind: "module", module: "tasks.js", export: "add", id: "add" },
    envelope: sig("tasks:add"),
    ...overrides,
  };
}

/** Force a present-but-unusable schema past the typed RouteEntry slot (store-read posture). */
function routeWithRawSchema(argsSchema: unknown): RouteEntry {
  return route({ argsSchema: argsSchema as ArgsSchemaDescriptor });
}

function artifact(routes: RouteEntry[]): VersionArtifact {
  return {
    v: "blake3-abc123",
    tenantId: "tenant-a",
    emitterAbi: TEST_EMITTER_ABI,
    routes,
    residue: [],
    nfProto: new Uint8Array(),
  };
}

function isReject(x: unknown): x is CodedReject {
  return typeof x === "object" && x !== null && "code" in x && "fault" in x;
}

function expectDiag4713(got: { ok: true } | CodedReject): void {
  expect(isReject(got)).toBe(true);
  const rej = got as CodedReject;
  expect(rej.code).toBe("KST_ARGS_SCHEMA_INVALID");
  expect(rej.fault).toBe("system");
}

describe("resolveRoute [route] stage", () => {
  it("resolves a present path to its RouteEntry", () => {
    const r = route({ path: "tasks:list" });
    const got = resolveRoute(artifact([route(), r]), "tasks:list");
    expect(isReject(got)).toBe(false);
    expect(got).toBe(r);
  });

  it("rejects an unknown path with KST_SERVER_OPERATION_ROUTE_NOT_FOUND, fault user", () => {
    const got = resolveRoute(artifact([route()]), "tasks:nope");
    expect(isReject(got)).toBe(true);
    const rej = got as CodedReject;
    expect(rej.code).toBe("KST_SERVER_OPERATION_ROUTE_NOT_FOUND");
    expect(rej.fault).toBe("user");
    expect(typeof rej.message).toBe("string");
  });
});

describe("checkArgs [args] stage", () => {
  it("passes when the route has no argsSchema (absent passes, by design)", () => {
    const got = checkArgs(route(), { anything: true });
    expect(got).toEqual({ ok: true });
    expect("argsSchema" in route()).toBe(false);
  });

  it("accepts args satisfying a stored ArgsSchemaDescriptor", () => {
    const jsonSchema: ArgsSchemaDescriptor = {
      type: "object",
      properties: { cursor: { type: "string" }, limit: { type: "number" } },
      required: ["cursor"],
    };
    const got = checkArgs(route({ argsSchema: jsonSchema }), { cursor: "c1" });
    expect(got).toEqual({ ok: true });
  });

  it("rejects args violating a stored ArgsSchemaDescriptor with KST_SERVER_ARGUMENTS_INVALID", () => {
    const jsonSchema: ArgsSchemaDescriptor = {
      type: "object",
      properties: { cursor: { type: "string" } },
      required: ["cursor"],
    };
    const got = checkArgs(route({ argsSchema: jsonSchema }), { cursor: 42 });
    expect(isReject(got)).toBe(true);
    expect((got as CodedReject).code).toBe("KST_SERVER_ARGUMENTS_INVALID");
    expect((got as CodedReject).fault).toBe("user");
  });

  it("rejects when a required descriptor field is missing", () => {
    const jsonSchema: ArgsSchemaDescriptor = {
      type: "object",
      properties: { cursor: { type: "string" } },
      required: ["cursor"],
    };
    const got = checkArgs(route({ argsSchema: jsonSchema }), {});
    expect(isReject(got)).toBe(true);
    expect((got as CodedReject).code).toBe("KST_SERVER_ARGUMENTS_INVALID");
  });

  it("accepts optional leaf types number/integer/boolean when present and well-typed", () => {
    const schema: ArgsSchemaDescriptor = {
      type: "object",
      properties: {
        n: { type: "number" },
        i: { type: "integer" },
        b: { type: "boolean" },
      },
    };
    expect(checkArgs(route({ argsSchema: schema }), { n: 1.5, i: 2, b: false })).toEqual({
      ok: true,
    });
    expect(isReject(checkArgs(route({ argsSchema: schema }), { n: NaN }))).toBe(true);
    expect(isReject(checkArgs(route({ argsSchema: schema }), { i: 1.5 }))).toBe(true);
    expect(isReject(checkArgs(route({ argsSchema: schema }), { b: "yes" }))).toBe(true);
  });

  // --- KST_ARGS_SCHEMA_INVALID defensive net: present-but-unusable → system fault ---

  it("refuses a descriptor with an unsupported leaf type with KST_ARGS_SCHEMA_INVALID", () => {
    const jsonSchema = {
      type: "object",
      properties: { x: { type: "array" } },
      required: ["x"],
    };
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), { x: [1, 2] }));
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), { x: "nope" }));
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), {}));
  });

  it("refuses a descriptor whose leaf spec is malformed (non-object) with KST_ARGS_SCHEMA_INVALID", () => {
    const jsonSchema = { type: "object", properties: { x: "string" } };
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), { x: 42 }));
  });

  it("refuses a descriptor with a non-array required with KST_ARGS_SCHEMA_INVALID", () => {
    const jsonSchema = {
      type: "object",
      properties: { x: { type: "string" } },
      required: 42,
    };
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), {}));
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), { x: 1 }));
  });

  it("refuses a bare-string required with KST_ARGS_SCHEMA_INVALID (no silently-weakened validation)", () => {
    const jsonSchema = {
      type: "object",
      properties: { cursor: { type: "string" } },
      required: "cursor",
    };
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), {}));
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), { cursor: 42 }));
  });

  it("refuses a required array containing non-strings with KST_ARGS_SCHEMA_INVALID", () => {
    const jsonSchema = {
      type: "object",
      properties: { x: { type: "string" } },
      required: ["x", 7],
    };
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), {}));
  });

  it("refuses an array-valued properties with KST_ARGS_SCHEMA_INVALID", () => {
    const jsonSchema = { type: "object", properties: [] };
    expectDiag4713(checkArgs(routeWithRawSchema(jsonSchema), { anything: 1 }));
    const withEntries = { type: "object", properties: [{ type: "string" }] };
    expectDiag4713(checkArgs(routeWithRawSchema(withEntries), {}));
  });

  it("null-proto shape build filters a __proto__-named property without silencing sibling validation", () => {
    // Own-property named "__proto__" (not the special object-literal prototype sugar).
    const properties = Object.create(null) as Record<string, { readonly type: "string" }>;
    properties.taskId = { type: "string" };
    properties.__proto__ = { type: "string" };
    const schema: ArgsSchemaDescriptor = {
      type: "object",
      properties,
      required: ["taskId"],
    };
    // Sibling still enforced — the old plain-object defect would drop __proto__
    // assignment and could leave the shape mis-built; reserved-key filter +
    // Object.create(null) keeps taskId required.
    const missing = checkArgs(route({ argsSchema: schema }), {});
    expect(isReject(missing)).toBe(true);
    expect((missing as CodedReject).code).toBe("KST_SERVER_ARGUMENTS_INVALID");
    expect((missing as CodedReject).fault).toBe("user");

    const wrong = checkArgs(route({ argsSchema: schema }), { taskId: 7 });
    expect(isReject(wrong)).toBe(true);
    expect((wrong as CodedReject).code).toBe("KST_SERVER_ARGUMENTS_INVALID");

    expect(checkArgs(route({ argsSchema: schema }), { taskId: "t1" })).toEqual({ ok: true });
    // Own-property __proto__ in the payload is not required/validated (filtered
    // from shape) — use null-proto bag so the name is a real own key, not the
    // object-literal prototype sugar.
    const argsWithProto = Object.create(null) as Record<string, unknown>;
    argsWithProto.taskId = "t1";
    argsWithProto.__proto__ = 99;
    expect(checkArgs(route({ argsSchema: schema }), argsWithProto)).toEqual({
      ok: true,
    });
  });
});

describe("argsHash over the canonical transport encoding", () => {
  it("hashes native form entries by kind, name, value, and order", () => {
    const first = new FormData();
    first.append("title", "one");
    first.append("title", "two");
    const same = new FormData();
    same.append("title", "one");
    same.append("title", "two");
    const changed = new FormData();
    changed.append("title", "different");
    const search = new URLSearchParams();
    search.append("title", "one");
    search.append("title", "two");

    expect(argsHash([first])).toBe(argsHash([same]));
    expect(argsHash([first])).not.toBe(argsHash([changed]));
    expect(argsHash([first])).not.toBe(argsHash([search]));
  });

  it("is stable under nested key reordering", () => {
    const one = { outer: { x: 1, y: [{ p: 1, q: 2 }] }, z: true };
    const two = { z: true, outer: { y: [{ q: 2, p: 1 }], x: 1 } };
    expect(argsHash(one)).toBe(argsHash(two));
  });

  it("preserves array order (arrays are not sorted)", () => {
    expect(argsHash([1, 2, 3])).not.toBe(argsHash([3, 2, 1]));
  });

  it("distinguishes different values", () => {
    expect(argsHash({ a: 1 })).not.toBe(argsHash({ a: 2 }));
  });

  it("is the domain-separated BLAKE3 id of the bytes the /_server wire carries", () => {
    const tuple = [{ b: 2, a: new Date(5) }];
    const wire = encodeTransportTuple(tuple);
    if (!wire.ok) throw new Error("expected an encodable tuple");
    expect(argsHash(tuple)).toBe(
      hashCanonicalFieldTupleSync("karst.request.args-hash/v1", [wire.encoded]),
    );
    expect(argsHash(tuple)).toMatch(/^b3:[0-9a-f]{32}$/);
  });

  it("pins the digest of a fixed tuple and a fixed value", () => {
    expect(argsHash([{ b: 2, a: "x" }])).toBe("b3:17f084df9bc166a3d0e6e6b3b823facd");
    expect(argsHash({ b: 2, a: "x" })).toBe("b3:f2b997fbbe30f1d5bd66aca7b6014a32");
  });

  it("refuses a JSON body no transport value matches as KST_SERVER_ARGUMENTS_INVALID user fault", () => {
    expect(transportArgsReject({ n: 1 })).toBeUndefined();
    for (const body of ['{"n":-0}', '{"n":1e999}']) {
      expect(transportArgsReject(JSON.parse(body))).toMatchObject({
        code: "KST_SERVER_ARGUMENTS_INVALID",
        fault: "user",
        repair: { id: "fix-args" },
      });
    }
  });

  it("gives Date and explicit undefined arguments their own hashes", () => {
    const digests = [
      argsHash([new Date(0)]),
      argsHash([new Date(1)]),
      argsHash([{}]),
      argsHash([{ at: new Date(0) }]),
      argsHash([{ at: {} }]),
      argsHash([{ at: undefined }]),
      argsHash([undefined]),
      argsHash([null]),
      argsHash([]),
    ];
    expect(new Set(digests).size).toBe(digests.length);
  });

  it("refuses Map, Set and other values no wire can carry", () => {
    for (const value of [
      new Map([["k", 1]]),
      new Set([1]),
      { m: new Map() },
      NaN,
      Infinity,
      1n,
      { n: 1n },
    ]) {
      expect(() => argsHash([value])).toThrow(/argsHash: args are not a transport value/);
    }
    expect(() => argsHash(new Map())).toThrow(/argsHash: args are not a transport value/);
  });

  it("throws a clear error on an undefined root", () => {
    expect(() => argsHash(undefined)).toThrow(/undefined/);
  });
});
