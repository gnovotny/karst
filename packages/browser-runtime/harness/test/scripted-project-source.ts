import { expect } from "vitest";
import type {
  ScriptedPiChatTitle,
  ScriptedPiResponsesTurn,
} from "../../../../tools/replay/scripted-provider.mjs";
import { CHAT_TITLE_PROMPT } from "../../../project-service/src/chat-titles.js";
import { nextStepModel } from "../../../project-service/src/next-steps.js";

/**
 * The scripted provider's answer to a new Helm chat's title request, which karstbox makes on
 * OpenAI's cheap model beside the chat's first turn (`docs/specs/helm.md#chat-titles`).
 */
export const OPENAI_CHAT_TITLE: ScriptedPiChatTitle = {
  model: nextStepModel("openai")!.model,
  systemPrompt: CHAT_TITLE_PROMPT,
  title: "Scripted journey",
};

/**
 * List the project, then run each mutation on the project target. The model's text carries no
 * basis (it stays in structuredContent), so each mutation omits one and applies to the draft.
 */
export function observedProjectMutations(
  turns: readonly ScriptedPiResponsesTurn[],
): readonly ScriptedPiResponsesTurn[] {
  const target = { kind: "project" };
  return [
    {
      call: {
        id: "fc_project_basis",
        callId: "call_project_basis",
        name: "source_list",
        arguments: { target },
      },
      expectResult(result) {
        expect(result).toMatchObject({ revision: 1, target, outcome: "listed" });
        expect(result).not.toHaveProperty("basis");
      },
    },
    ...turns.map((turn): ScriptedPiResponsesTurn => ({
      ...turn,
      call: { ...turn.call, arguments: { ...turn.call.arguments, target } },
      expectResult(result, text) {
        turn.expectResult(result, text);
        if (turn.textResult === true) return;
        expect(result).toMatchObject({ target });
        expect(result).not.toHaveProperty("savedBasis");
      },
    })),
  ];
}
