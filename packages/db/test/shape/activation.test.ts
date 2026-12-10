import { describe, expect, it } from "vitest";

import {
  requireAcceptedSelector,
  requireExpectedPriorActivation,
  type AcceptedProjectActivationSelectorV1,
  type ActivationInput,
} from "@karst/db/shape";

const selector = (): AcceptedProjectActivationSelectorV1 => ({
  head: {
    sessionId: "session-a",
    walEpoch: "epoch-a",
    seq: 7,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  },
  acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
});

const input = (acceptedSelector: unknown): ActivationInput =>
  ({
    tenantId: "tenant-a",
    moduleId: "module-a",
    shapes: [],
    acceptedSelector,
  }) as ActivationInput;

describe("requireAcceptedSelector", () => {
  it("returns an immutable snapshot of the complete accepted selector", () => {
    const source = selector();
    const accepted = requireAcceptedSelector(input(source));

    expect(accepted).toEqual(source);
    expect(Object.isFrozen(accepted)).toBe(true);
    expect(Object.isFrozen(accepted.head)).toBe(true);
    expect(accepted).not.toBe(source);
  });

  it("refuses a missing accepted selector", () => {
    expect(() =>
      requireAcceptedSelector({
        tenantId: "tenant-a",
        moduleId: "module-a",
        shapes: [],
      } as unknown as ActivationInput),
    ).toThrow("accepted selector is required");
  });

  it("refuses the removed archive selector", () => {
    expect(() =>
      requireAcceptedSelector({
        tenantId: "tenant-a",
        moduleId: "module-a",
        shapes: [],
        archiveRef: { projectId: "legacy", epoch: "legacy", walSeq: 1 },
      } as unknown as ActivationInput),
    ).toThrow("legacy archive selector");
  });

  it("refuses extra selector keys", () => {
    expect(() =>
      requireAcceptedSelector(
        input({
          ...selector(),
          extra: true,
        }),
      ),
    ).toThrow("invalid shape");
  });

  it("refuses malformed head identity", () => {
    expect(() =>
      requireAcceptedSelector(
        input({
          ...selector(),
          head: { ...selector().head, seq: -1 },
        }),
      ),
    ).toThrow("head is invalid");
  });

  it("refuses malformed accepted record identities", () => {
    expect(() =>
      requireAcceptedSelector(
        input({
          ...selector(),
          acceptedRecordId: "aprr3_b3:not-a-digest",
        }),
      ),
    ).toThrow("selector ids are invalid");
  });

  it("refuses predecessor accepted identities", () => {
    expect(() =>
      requireAcceptedSelector(
        input({
          ...selector(),
          acceptedRevisionId: `apr1_b3:${"b".repeat(32)}`,
          acceptedRecordId: `aprr1_b3:${"c".repeat(32)}`,
        }),
      ),
    ).toThrow("selector ids are invalid");
  });
});

describe("requireExpectedPriorActivation", () => {
  it("returns an immutable snapshot of the exact predecessor", () => {
    const source = {
      moduleId: "module-prior",
      acceptedSelector: selector(),
      shapes: [{ entity: "Task", ordinal: 2, contentId: "task-v2" }],
    };
    const prior = requireExpectedPriorActivation({
      ...input(selector()),
      expectedPriorActivation: source,
    });

    expect(prior).toEqual(source);
    expect(Object.isFrozen(prior)).toBe(true);
    expect(Object.isFrozen(prior?.acceptedSelector)).toBe(true);
    expect(Object.isFrozen(prior?.acceptedSelector.head)).toBe(true);
    expect(Object.isFrozen(prior?.shapes)).toBe(true);
    expect(Object.isFrozen(prior?.shapes?.[0])).toBe(true);
    expect(prior).not.toBe(source);
  });

  it("refuses malformed and extended predecessor identities", () => {
    for (const expectedPriorActivation of [
      { moduleId: "", acceptedSelector: selector() },
      {
        moduleId: "module-prior",
        acceptedSelector: {
          ...selector(),
          acceptedRecordId: "not-an-id",
        },
      },
      { moduleId: "module-prior", acceptedSelector: selector(), extra: true },
      {
        moduleId: "module-prior",
        acceptedSelector: selector(),
        shapes: [{ entity: "Task", ordinal: -1, contentId: "task-v2" }],
      },
    ]) {
      expect(() =>
        requireExpectedPriorActivation({
          ...input(selector()),
          expectedPriorActivation,
        } as ActivationInput),
      ).toThrow();
    }
  });
});
