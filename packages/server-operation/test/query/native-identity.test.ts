import { describe, expect, it } from "vitest";

import {
  NativeQueryIdentityError,
  nativeOperationVersion,
  nativeRouterQueryId,
  nativeRouterQueryVersion,
  type NativeArtifactPins,
} from "../../src/query/native-identity";

const PINS = Object.freeze({
  programId: "program:1",
  activationId: "activation:1",
});
const TRANSPORT = Object.freeze({
  args: Object.freeze({ kind: "tuple", elements: Object.freeze([]) }),
  result: Object.freeze({ kind: "string" }),
});
const QUERY_SOURCE = Object.freeze({ transport: TRANSPORT });

function operationSource() {
  return {
    declarationId: "declaration:1",
    transport: TRANSPORT,
    effects: Object.freeze({ direct: [], transitive: [] }),
    reachableDeclarationIds: [],
  };
}

describe("native artifact identity owner", () => {
  it("derives deterministic query identity", async () => {
    const first = await nativeRouterQueryId("callable:1", "declaration:1", "key:1");
    await expect(nativeRouterQueryId("callable:1", "declaration:1", "key:1")).resolves.toBe(first);
  });

  it("binds query identity to the complete Router key", async () => {
    await expect(nativeRouterQueryId("callable:1", "declaration:1", "key:2")).resolves.not.toBe(
      await nativeRouterQueryId("callable:1", "declaration:1", "key:1"),
    );
  });

  it("binds operation version to argument semantics", async () => {
    const expected = await nativeOperationVersion(operationSource(), PINS);
    await expect(
      nativeOperationVersion(
        {
          ...operationSource(),
          transport: { ...TRANSPORT, args: { kind: "number" } },
        },
        PINS,
      ),
    ).resolves.not.toBe(expected);
  });

  it("binds operation version to effects", async () => {
    const expected = await nativeOperationVersion(operationSource(), PINS);
    await expect(
      nativeOperationVersion(
        {
          ...operationSource(),
          effects: { direct: ["db:write"], transitive: [] },
        },
        PINS,
      ),
    ).resolves.not.toBe(expected);
  });

  it("keeps operation versions local to callable semantics and activation", async () => {
    const expected = await nativeOperationVersion(operationSource(), PINS);
    const unrelatedProgram = { ...PINS, programId: "program:unrelated-edit" };
    await expect(nativeOperationVersion(operationSource(), unrelatedProgram)).resolves.toBe(
      expected,
    );
    await expect(
      nativeOperationVersion(operationSource(), { ...PINS, activationId: "activation:2" }),
    ).resolves.not.toBe(expected);
  });

  it("binds query version to its source operation version", async () => {
    const expected = await nativeRouterQueryVersion(
      QUERY_SOURCE,
      "operation:1",
      PINS,
      "mapping:todo",
    );
    await expect(
      nativeRouterQueryVersion(QUERY_SOURCE, "operation:2", PINS, "mapping:todo"),
    ).resolves.not.toBe(expected);
  });

  it("binds query version to Router-key mapping semantics", async () => {
    const expected = await nativeRouterQueryVersion(
      QUERY_SOURCE,
      "operation:1",
      PINS,
      "mapping:todo",
    );
    await expect(
      nativeRouterQueryVersion(QUERY_SOURCE, "operation:1", PINS, "mapping:project"),
    ).resolves.not.toBe(expected);
  });

  it("keeps query versions independent of the artifact programId and binds activation", async () => {
    const expected = await nativeRouterQueryVersion(
      QUERY_SOURCE,
      "operation:1",
      PINS,
      "mapping:todo",
    );
    const unrelatedProgram = { ...PINS, programId: "program:unrelated-edit" };
    await expect(
      nativeRouterQueryVersion(QUERY_SOURCE, "operation:1", unrelatedProgram, "mapping:todo"),
    ).resolves.toBe(expected);
    await expect(
      nativeRouterQueryVersion(
        QUERY_SOURCE,
        "operation:1",
        { activationId: "activation:2" },
        "mapping:todo",
      ),
    ).resolves.not.toBe(expected);
  });

  it("moves the query version only when a reached declaration changes", async () => {
    const versionsFor = async (reached: readonly string[], pins: NativeArtifactPins) => {
      const operationVersion = await nativeOperationVersion(
        { ...operationSource(), reachableDeclarationIds: reached },
        pins,
      );
      return nativeRouterQueryVersion(QUERY_SOURCE, operationVersion, pins, "mapping:todo");
    };
    const expected = await versionsFor(["helper:1"], PINS);
    await expect(versionsFor(["helper:2"], PINS)).resolves.not.toBe(expected);
    await expect(
      versionsFor(["helper:1"], { ...PINS, programId: "program:unrelated-edit" }),
    ).resolves.toBe(expected);
  });

  it("refuses unencodable contract semantics", async () => {
    await expect(
      nativeRouterQueryVersion(
        { transport: { args: Symbol("unencodable"), result: TRANSPORT.result } },
        "operation:1",
        PINS,
        "mapping:todo",
      ),
    ).rejects.toThrow(NativeQueryIdentityError);
  });
});
