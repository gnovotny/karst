import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  asReleaseImageId,
  decodeExactReloadRecord,
  digestExactReloadRecord,
  encodeExactReloadRecord,
  type EncodedExactReloadRecord,
  type ExactReloadPreparationId,
  type ExactReloadRecordV1,
  type ReloadScopeId,
} from "../src";

const IMAGE_A = asReleaseImageId(`b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const IMAGE_B = asReleaseImageId(`b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const IMAGE_C = asReleaseImageId(`b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const MAX_ID_CHARS = 512;

function exactLineage(
  overrides: Partial<ExactReloadRecordV1["capsule"]["lineage"]> = {},
): ExactReloadRecordV1["capsule"]["lineage"] {
  return {
    installedImageId: IMAGE_A,
    failedSuccessorId: null,
    failedSlots: [],
    lastObservedImageId: IMAGE_A,
    ...overrides,
  };
}

function exactRecord(): ExactReloadRecordV1 {
  return {
    version: 1,
    preparationId: "prep" as ExactReloadPreparationId,
    intent: {
      reloadScopeId: "scope" as ReloadScopeId,
      predecessorImageId: IMAGE_A,
      successorImageId: IMAGE_B,
    },
    capsule: {
      projectId: "scope",
      predecessorImageId: IMAGE_A,
      continuityPolicyId: "policy",
      lineage: exactLineage(),
    },
  };
}

function withCapsule(capsule: ExactReloadRecordV1["capsule"]): ExactReloadRecordV1 {
  return { ...exactRecord(), capsule };
}

function decodeJson(value: unknown) {
  return decodeExactReloadRecord(JSON.stringify(value));
}

function shiftingSymbolProxy<T extends object>(
  target: T,
): Readonly<{
  proxy: T;
  ownKeysCalls: () => number;
  descriptorCalls: () => number;
}> {
  const hidden = Symbol("hidden");
  Object.defineProperty(target, hidden, {
    value: "must-refuse",
    enumerable: true,
    configurable: true,
  });
  let ownKeysCalls = 0;
  let descriptorCalls = 0;
  return {
    proxy: new Proxy(target, {
      ownKeys(subject) {
        ownKeysCalls += 1;
        const keys = Reflect.ownKeys(subject);
        return ownKeysCalls === 1 ? keys : keys.filter((key) => key !== hidden);
      },
      getOwnPropertyDescriptor(subject, key) {
        descriptorCalls += 1;
        return Reflect.getOwnPropertyDescriptor(subject, key);
      },
    }),
    ownKeysCalls: () => ownKeysCalls,
    descriptorCalls: () => descriptorCalls,
  };
}

describe("exact reload record codec", () => {
  it("round-trips a canonical identity record into detached frozen data", () => {
    const source = exactRecord();
    const decoded = decodeExactReloadRecord(encodeExactReloadRecord(source));

    expect(decoded).toEqual({ ok: true, record: source });
    if (!decoded.ok) throw new Error("expected an admitted record");
    expect(decoded.record).not.toBe(source);
    expect(Object.isFrozen(decoded.record)).toBe(true);
    expect(Object.isFrozen(decoded.record.capsule)).toBe(true);
    expect(Object.isFrozen(decoded.record.intent)).toBe(true);
  });

  it("freezes required lineage", () => {
    const base = exactRecord();
    const source: ExactReloadRecordV1 = {
      ...base,
      intent: { ...base.intent, predecessorImageId: IMAGE_B },
      capsule: {
        ...base.capsule,
        predecessorImageId: IMAGE_B,
        lineage: {
          installedImageId: IMAGE_A,
          failedSuccessorId: IMAGE_B,
          failedSlots: ["slot-b", "slot-a"],
          lastObservedImageId: IMAGE_C,
        },
      },
    };

    const decoded = decodeExactReloadRecord(encodeExactReloadRecord(source));
    if (!decoded.ok) throw new Error("expected an admitted record");
    const lineage = decoded.record.capsule.lineage;
    expect(
      [decoded.record, decoded.record.capsule, lineage, lineage.failedSlots].every(Object.isFrozen),
    ).toBe(true);
    expect(lineage.failedSlots).toEqual(["slot-a", "slot-b"]);
  });

  it("round-trips a clean lineage whose predecessor equals installedImageId", () => {
    const source = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_A,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: null,
        failedSlots: [],
        lastObservedImageId: IMAGE_C,
      },
    });

    const decoded = decodeExactReloadRecord(encodeExactReloadRecord(source));
    expect(decoded).toEqual({ ok: true, record: source });
  });

  it("round-trips a partial lineage whose predecessor equals failedSuccessorId", () => {
    const base = exactRecord();
    const source: ExactReloadRecordV1 = {
      ...base,
      intent: { ...base.intent, predecessorImageId: IMAGE_B },
      capsule: {
        ...base.capsule,
        predecessorImageId: IMAGE_B,
        lineage: {
          installedImageId: IMAGE_A,
          failedSuccessorId: IMAGE_B,
          failedSlots: ["slot-a", "slot-b"],
          lastObservedImageId: IMAGE_C,
        },
      },
    };

    const decoded = decodeExactReloadRecord(encodeExactReloadRecord(source));
    expect(decoded).toEqual({ ok: true, record: source });
  });

  it("round-trips an identity at the documented 512-character bound", () => {
    const projectId = "p".repeat(MAX_ID_CHARS);
    const source: ExactReloadRecordV1 = {
      ...exactRecord(),
      intent: {
        ...exactRecord().intent,
        reloadScopeId: projectId as ReloadScopeId,
      },
      capsule: {
        ...exactRecord().capsule,
        projectId,
      },
    };

    const decoded = decodeExactReloadRecord(encodeExactReloadRecord(source));
    expect(decoded).toEqual({ ok: true, record: source });
  });

  it("sorts lineage failedSlots in canonical encoding", () => {
    const record: ExactReloadRecordV1 = {
      ...exactRecord(),
      capsule: {
        ...exactRecord().capsule,
        lineage: {
          installedImageId: IMAGE_C,
          failedSuccessorId: IMAGE_A,
          failedSlots: ["slot-z", "slot-a"],
          lastObservedImageId: IMAGE_B,
        },
      },
    };

    expect(encodeExactReloadRecord(record)).toBe(
      `{"capsule":{"continuityPolicyId":"policy","lineage":{"failedSlots":["slot-a","slot-z"],"failedSuccessorId":"${IMAGE_A}","installedImageId":"${IMAGE_C}","lastObservedImageId":"${IMAGE_B}"},"predecessorImageId":"${IMAGE_A}","projectId":"scope"},"intent":{"predecessorImageId":"${IMAGE_A}","reloadScopeId":"scope","successorImageId":"${IMAGE_B}"},"preparationId":"prep","version":1}`,
    );
  });

  it("refuses a null-prototype exact record", () => {
    const record = Object.assign(Object.create(null), exactRecord()) as ExactReloadRecordV1;

    expect(() => encodeExactReloadRecord(record)).toThrow(/must be a plain record/);
  });

  it("refuses inherited exact-record fields instead of reading the prototype", () => {
    const record = Object.assign(Object.create(exactRecord()), {}) as ExactReloadRecordV1;

    expect(() => encodeExactReloadRecord(record)).toThrow(/must be a plain record/);
  });

  it("refuses a non-enumerable exact-record data field", () => {
    const record = {
      ...exactRecord(),
    } as ExactReloadRecordV1;
    Object.defineProperty(record, "preparationId", {
      value: "prep",
      enumerable: false,
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.preparationId/);
  });

  it("refuses leftover cell payload fields as extra capsule keys", () => {
    const source = exactRecord();
    const record = {
      ...source,
      capsule: {
        ...source.capsule,
        cellRoster: [],
        cells: {},
      },
    } as ExactReloadRecordV1;

    expect(() => encodeExactReloadRecord(record)).toThrow(
      /\$\.capsule\.cellRoster|\$\.capsule\.cells/,
    );
  });

  it("refuses decoded leftover cells without projecting them away", () => {
    const encoded = encodeExactReloadRecord(exactRecord()).replace(
      '"continuityPolicyId":"policy"',
      '"cells":{"slot":1},"continuityPolicyId":"policy"',
    );

    expect(decodeExactReloadRecord(encoded)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.cells" },
    });
    expect(encoded).toContain('"cells":{"slot":1}');
  });

  it("refuses a decoded leftover cellRoster key without projecting it away", () => {
    const encoded = encodeExactReloadRecord(exactRecord()).replace(
      '"continuityPolicyId":"policy"',
      '"cellRoster":["slot"],"continuityPolicyId":"policy"',
    );

    expect(decodeExactReloadRecord(encoded)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.cellRoster" },
    });
    expect(encoded).toContain('"cellRoster":["slot"]');
  });

  it("refuses exact-record fields outside the closed key roster", () => {
    const record = { ...exactRecord(), unexpected: true } as ExactReloadRecordV1;

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.unexpected/);
  });

  it("refuses a shifting symbol in the exact-record descriptor snapshot", () => {
    const hostile = shiftingSymbolProxy({ ...exactRecord() });

    expect(() => encodeExactReloadRecord(hostile.proxy)).toThrow(TypeError);
    expect(hostile.ownKeysCalls()).toBe(1);
    expect(hostile.descriptorCalls()).toBe(5);
  });

  it("refuses a nested exact-record getter without invoking it", () => {
    let getterCalls = 0;
    const source = exactRecord();
    const intent = Object.defineProperty({ ...source.intent }, "successorImageId", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return IMAGE_B;
      },
    });
    const record = { ...source, intent } as ExactReloadRecordV1;

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.intent\.successorImageId/);
    expect(getterCalls).toBe(0);
  });

  it("refuses a nested exact-record extra key", () => {
    const source = exactRecord();
    const record = {
      ...source,
      capsule: {
        ...source.capsule,
        lineage: {
          installedImageId: IMAGE_A,
          failedSuccessorId: IMAGE_B,
          failedSlots: ["slot"],
          lastObservedImageId: IMAGE_C,
          unexpected: true,
        },
      },
    } as ExactReloadRecordV1;

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.capsule\.lineage\.unexpected/);
  });

  it("converts hostile inspection traps into an owned encoder refusal", () => {
    const hostile = new Proxy(exactRecord(), {
      getPrototypeOf() {
        throw new Error("attacker-chosen escape");
      },
    });

    expect(() => encodeExactReloadRecord(hostile)).toThrow(TypeError);
    expect(() => encodeExactReloadRecord(hostile)).not.toThrow("attacker-chosen escape");
  });

  it("classifies invalid JSON as malformed", () => {
    expect(decodeExactReloadRecord("{")).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$" },
    });
  });

  it("classifies a complete unknown version separately", () => {
    const encoded = encodeExactReloadRecord(exactRecord()).replace('"version":1', '"version":2');

    expect(decodeExactReloadRecord(encoded)).toEqual({
      ok: false,
      defect: { reason: "unsupported-version", path: "$.version" },
    });
  });

  it("refuses valid but non-canonical JSON text", () => {
    const canonical = encodeExactReloadRecord(exactRecord());
    const nonCanonical = canonical.replace('{"capsule":', '{ "capsule":');

    expect(decodeExactReloadRecord(nonCanonical)).toEqual({
      ok: false,
      defect: { reason: "non-canonical", path: "$" },
    });
  });

  it("refuses a decoded object with an extra record field", () => {
    const encoded = encodeExactReloadRecord(exactRecord()).replace(
      '{"capsule":',
      '{"extra":true,"capsule":',
    );

    expect(decodeExactReloadRecord(encoded)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.extra" },
    });
  });

  it("pins the synchronous domain-separated BLAKE3 digest", () => {
    const encoded = encodeExactReloadRecord(exactRecord());

    expect(encoded).toBe(
      `{"capsule":{"continuityPolicyId":"policy","lineage":{"failedSlots":[],"failedSuccessorId":null,"installedImageId":"${IMAGE_A}","lastObservedImageId":"${IMAGE_A}"},"predecessorImageId":"${IMAGE_A}","projectId":"scope"},"intent":{"predecessorImageId":"${IMAGE_A}","reloadScopeId":"scope","successorImageId":"${IMAGE_B}"},"preparationId":"prep","version":1}`,
    );
    expect(digestExactReloadRecord(encoded)).toBe("b3:0373fcbce06dd9efe9c861f608ba16c7");
  });

  it("changes the digest when any canonical record field is tampered", () => {
    const encoded = encodeExactReloadRecord(exactRecord());
    const tampered = encoded.replace('"prep"', '"forged"') as EncodedExactReloadRecord;

    expect(decodeExactReloadRecord(tampered).ok).toBe(true);
    expect(digestExactReloadRecord(tampered)).not.toBe(digestExactReloadRecord(encoded));
  });

  it("refuses failedSuccessorId without failedSlots", () => {
    const record = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_B,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: IMAGE_B,
        failedSlots: [],
        lastObservedImageId: IMAGE_C,
      },
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.capsule\.lineage\.failedSlots/);
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.lineage.failedSlots" },
    });
  });

  it("refuses failedSlots without failedSuccessorId", () => {
    const record = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_A,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: null,
        failedSlots: ["slot"],
        lastObservedImageId: IMAGE_C,
      },
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(
      /\$\.capsule\.lineage\.failedSuccessorId/,
    );
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.lineage.failedSuccessorId" },
    });
  });

  it("refuses a partial lineage whose predecessorImageId contradicts failedSuccessorId", () => {
    const record = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_A,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: IMAGE_B,
        failedSlots: ["slot"],
        lastObservedImageId: IMAGE_C,
      },
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.capsule\.predecessorImageId/);
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.predecessorImageId" },
    });
  });

  it("refuses a clean lineage whose predecessorImageId contradicts installedImageId", () => {
    const record = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_C,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: null,
        failedSlots: [],
        lastObservedImageId: IMAGE_C,
      },
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.capsule\.predecessorImageId/);
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.predecessorImageId" },
    });
  });

  it("refuses empty revision identities", () => {
    const emptyPredecessor = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: "",
    });
    const emptyInstalled = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_A,
      lineage: {
        installedImageId: "",
        failedSuccessorId: null,
        failedSlots: [],
        lastObservedImageId: IMAGE_C,
      },
    });

    expect(() => encodeExactReloadRecord(emptyPredecessor)).toThrow(
      /\$\.capsule\.predecessorImageId/,
    );
    expect(decodeJson(emptyPredecessor)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.predecessorImageId" },
    });
    expect(() => encodeExactReloadRecord(emptyInstalled)).toThrow(
      /\$\.capsule\.lineage\.installedImageId/,
    );
    expect(decodeJson(emptyInstalled)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.lineage.installedImageId" },
    });
  });

  it("refuses oversized revision identities past the documented bound", () => {
    const oversized = "i".repeat(MAX_ID_CHARS + 1);
    const oversizedPredecessor = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: oversized,
    });
    const oversizedFailedSuccessor = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_B,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: oversized,
        failedSlots: ["slot"],
        lastObservedImageId: IMAGE_C,
      },
    });

    expect(() => encodeExactReloadRecord(oversizedPredecessor)).toThrow(
      /\$\.capsule\.predecessorImageId/,
    );
    expect(decodeJson(oversizedPredecessor)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.predecessorImageId" },
    });
    expect(() => encodeExactReloadRecord(oversizedFailedSuccessor)).toThrow(
      /\$\.capsule\.lineage\.failedSuccessorId/,
    );
    expect(decodeJson(oversizedFailedSuccessor)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.lineage.failedSuccessorId" },
    });
  });

  it("leaves rejected recovery input bytes and object state unchanged", () => {
    const source = exactRecord();
    const record = {
      ...source,
      capsule: {
        ...source.capsule,
        cellRoster: ["slot"],
        cells: { slot: { value: 1 } },
      },
    };
    const before = structuredClone(record);
    const encoded = JSON.stringify(record);

    expect(() => encodeExactReloadRecord(record as ExactReloadRecordV1)).toThrow(
      /\$\.capsule\.cellRoster|\$\.capsule\.cells/,
    );
    expect(record).toEqual(before);
    expect(record.capsule).toEqual(before.capsule);
    expect(decodeExactReloadRecord(encoded)).toEqual({
      ok: false,
      defect: {
        reason: "malformed",
        path: expect.stringMatching(/\$\.capsule\.(cellRoster|cells)/),
      },
    });
    expect(encoded).toBe(JSON.stringify(before));
    expect(encoded).toContain("cellRoster");
    expect(encoded).toContain("cells");
  });

  it("refuses a capsule that omits lineage rather than treating it as an older record", () => {
    const source = exactRecord();
    const { lineage: _omitted, ...withoutLineage } = source.capsule;
    const record = { ...source, capsule: withoutLineage };

    expect(() => encodeExactReloadRecord(record as ExactReloadRecordV1)).toThrow(
      /\$\.capsule\.lineage/,
    );
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.lineage" },
    });
  });

  it("binds capsule.projectId to intent.reloadScopeId", () => {
    const record = withCapsule({
      ...exactRecord().capsule,
      projectId: "other-scope",
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.capsule\.projectId/);
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.projectId" },
    });
  });

  it("binds capsule.predecessorImageId to intent.predecessorImageId", () => {
    const record = withCapsule({
      ...exactRecord().capsule,
      predecessorImageId: IMAGE_B,
      lineage: exactLineage({ installedImageId: IMAGE_B }),
    });

    expect(() => encodeExactReloadRecord(record)).toThrow(/\$\.capsule\.predecessorImageId/);
    expect(decodeJson(record)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.capsule.predecessorImageId" },
    });
  });

  it("refuses empty or oversized reloadScopeId and preparationId", () => {
    const emptyScope: ExactReloadRecordV1 = {
      ...exactRecord(),
      intent: { ...exactRecord().intent, reloadScopeId: "" as ReloadScopeId },
      capsule: { ...exactRecord().capsule, projectId: "" },
    };
    const oversizedScope = "s".repeat(MAX_ID_CHARS + 1);
    const longScope: ExactReloadRecordV1 = {
      ...exactRecord(),
      intent: { ...exactRecord().intent, reloadScopeId: oversizedScope as ReloadScopeId },
      capsule: { ...exactRecord().capsule, projectId: oversizedScope },
    };
    const emptyPrep = { ...exactRecord(), preparationId: "" as ExactReloadPreparationId };
    const longPrep = {
      ...exactRecord(),
      preparationId: "p".repeat(MAX_ID_CHARS + 1) as ExactReloadPreparationId,
    };

    expect(() => encodeExactReloadRecord(emptyScope)).toThrow(/\$\.intent\.reloadScopeId/);
    expect(decodeJson(emptyScope)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.intent.reloadScopeId" },
    });
    expect(() => encodeExactReloadRecord(longScope)).toThrow(/\$\.intent\.reloadScopeId/);
    expect(decodeJson(longScope)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.intent.reloadScopeId" },
    });
    expect(() => encodeExactReloadRecord(emptyPrep)).toThrow(/\$\.preparationId/);
    expect(decodeJson(emptyPrep)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.preparationId" },
    });
    expect(() => encodeExactReloadRecord(longPrep)).toThrow(/\$\.preparationId/);
    expect(decodeJson(longPrep)).toEqual({
      ok: false,
      defect: { reason: "malformed", path: "$.preparationId" },
    });
  });
});
