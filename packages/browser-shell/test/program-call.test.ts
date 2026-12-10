import { expect, it } from "vitest";
import { encodeTransportTuple } from "@karst/server-operation";
import { ownProgramCallRequestV1, programArgumentsNotJsonV1 } from "../src/program-protocol";

it("owns one exact program entry or readonly query target with the ordinary tuple codec", () => {
  const args = encodeTransportTuple(["value", 2]);
  if (!args.ok) throw new Error("tuple fixture refused");
  const common = { revision: 1, activationId: "mca1_1", encodedArgs: args.encoded };
  const querySourceId = `b3:${"a".repeat(32)}`;
  expect(ownProgramCallRequestV1({ ...common, entryId: "server:save" })).toEqual({
    ...common,
    entryId: "server:save",
  });
  expect(ownProgramCallRequestV1({ ...common, querySourceId })).toEqual({
    ...common,
    querySourceId,
  });
  for (const target of [
    {},
    { entryId: "server:save", querySourceId },
    { querySourceId: "not-a-source" },
    { entryId: undefined },
    { querySourceId, entryId: undefined },
  ]) {
    expect(() => ownProgramCallRequestV1({ ...common, ...target })).toThrow(TypeError);
  }
  expect(
    programArgumentsNotJsonV1(common.activationId, { querySourceId }, "$[0]").repair?.params,
  ).toEqual({
    reason: "argument-not-json",
    activationId: common.activationId,
    querySourceId,
    path: "$[0]",
  });
});
