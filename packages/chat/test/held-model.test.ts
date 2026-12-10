import { describe, expect, it } from "vitest";

import type { HelmCommandV1 } from "../src/protocol";
import type { HelmCommandResult } from "../src/binding";
import { applyHeldModel, ownHeldModel, type HeldModel } from "../src/held-model";

const held: HeldModel = {
  provider: "anthropic",
  modelId: "claude-opus-5-5",
  thinkingLevel: "high",
};

function recorder(refuse?: HelmCommandV1["type"]) {
  const sent: HelmCommandV1[] = [];
  const command = async (next: HelmCommandV1): Promise<HelmCommandResult> => {
    sent.push(next);
    return next.type === refuse
      ? {
          ok: false,
          failure: { kind: "transport", requestId: null, command: next.type, message: "refused" },
        }
      : ({
          ok: true,
          response: { revision: 1, id: "r", ok: true, command: next.type },
        } as HelmCommandResult);
  };
  return { sent, command };
}

describe("a model held before Pi starts", () => {
  it("starts Pi, then sets the model, then the thinking level", async () => {
    const { sent, command } = recorder();
    expect(await applyHeldModel(command, false, held)).toEqual({ ok: true });
    expect(sent).toEqual([
      { type: "start" },
      { type: "set_model", provider: "anthropic", modelId: "claude-opus-5-5" },
      { type: "set_thinking_level", level: "high" },
    ]);
  });

  it("does not start an attached Pi again", async () => {
    const { sent, command } = recorder();
    expect(await applyHeldModel(command, true, held)).toEqual({ ok: true });
    expect(sent.map((next) => next.type)).toEqual(["set_model", "set_thinking_level"]);
  });

  it.each(["start", "set_model", "set_thinking_level"] as const)(
    "reports failure and stops when %s is refused",
    async (refused) => {
      const { sent, command } = recorder(refused);
      expect(await applyHeldModel(command, false, held)).toMatchObject({
        ok: false,
        failure: { command: refused, message: "refused" },
      });
      expect(sent.at(-1)?.type).toBe(refused);
    },
  );

  it("a stored value is a held model only with a provider, a model id and a known thinking level", () => {
    expect(ownHeldModel(held)).toEqual(held);
    expect(ownHeldModel({ ...held, thinkingLevel: "extreme" })).toBeUndefined();
    expect(ownHeldModel({ provider: "anthropic" })).toBeUndefined();
    expect(ownHeldModel("anthropic/claude")).toBeUndefined();
  });
});
