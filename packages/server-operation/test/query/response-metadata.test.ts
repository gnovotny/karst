import { describe, expect, it } from "vitest";

import {
  createQueryResponseMetadataV3,
  validateQueryResponseMetadataV3,
} from "../../src/query/response-metadata";

describe("paired query response metadata", () => {
  it("binds exact value, producer, arguments, and captured coverage roster", () => {
    const token = "a".repeat(32);
    const coverageRequest = { revision: 1 as const, rosterRevision: 4, tokens: [token] };
    const value = [{ id: "row:1", count: 2 }];
    const input = {
      queryKey: 'tasks["open"]',
      sourceServerReferenceId: "query:tasks",
      encodedArguments: "args:open",
      binding: "binding_1",
      head: { streamId: "stream:1", position: "7" },
      value,
      coverageRequest,
      coverage: {
        revision: 1 as const,
        rosterRevision: 4,
        rows: [{ token, status: "uncovered" as const }],
      },
    };
    const metadata = createQueryResponseMetadataV3(input);
    expect(metadata?.coverage).toEqual(input.coverage);
    const expected = {
      queryKey: input.queryKey,
      sourceServerReferenceId: input.sourceServerReferenceId,
      encodedArguments: input.encodedArguments,
      payload: value,
      coverageRequest,
    };
    expect(validateQueryResponseMetadataV3(metadata, expected)).toEqual(metadata);
    expect(
      validateQueryResponseMetadataV3(metadata, {
        ...expected,
        payload: [{ id: "row:1", count: 3 }],
      }),
    ).toBeUndefined();
    expect(
      validateQueryResponseMetadataV3(metadata, {
        ...expected,
        sourceServerReferenceId: "query:other",
      }),
    ).toBeUndefined();
    expect(
      validateQueryResponseMetadataV3(metadata, {
        ...expected,
        coverageRequest: { revision: 1, rosterRevision: 5, tokens: [token] },
      }),
    ).toBeUndefined();
  });

  it("carries capacity absence without forging a partial roster", () => {
    const request = { revision: 1 as const, rosterRevision: 1, tokens: ["b".repeat(32)] };
    const metadata = createQueryResponseMetadataV3({
      queryKey: "tasks[]",
      sourceServerReferenceId: "query:tasks",
      encodedArguments: "args:none",
      binding: "binding_2",
      head: { streamId: "stream:1", position: "8" },
      value: [],
      coverageRequest: request,
      coverage: null,
      coverageCapacity: { axis: "coverage-bytes", actual: 262_145, limit: 262_144 },
    });
    expect(metadata).toMatchObject({
      coverage: null,
      coverageFault: { axis: "coverage-bytes", actual: 262_145, limit: 262_144 },
    });
    expect(
      validateQueryResponseMetadataV3(metadata, {
        queryKey: "tasks[]",
        sourceServerReferenceId: "query:tasks",
        encodedArguments: "args:none",
        payload: [],
        coverageRequest: request,
      }),
    ).toBeDefined();
  });
});
