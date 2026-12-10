/**
 * Program conversation refusals. A program conversation's grant is the standard roster
 * minus the program policy's exclusions, compiled by the project service; a tool outside it refuses
 * KST_TOOL_OUTSIDE_CONVERSATION_GRANT. This module keeps the target refusal, KST_TARGET_OUTSIDE_PROGRAM_GRANT.
 */
import type { SourceTargetRequestV1 } from "./source-target-contract.js";

export const PROGRAM_CONVERSATION_REFUSED = "KST_TARGET_OUTSIDE_PROGRAM_GRANT" as const;

/**
 * KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted`: `target` lies outside the program conversation's grant.
 * Thrown by the host's target admission; the tool answers it as a refused result.
 */
export function programTargetNotGrantedV1(
  programId: string,
  tool: string,
  target: SourceTargetRequestV1,
): Error {
  const named =
    target.kind === "project" ? "the project" : `Program ${target.programId ?? "(unnamed)"}`;
  return Object.assign(
    new Error(
      `${tool} cannot use ${named}: this program conversation may use its own program, ` +
        "programs it created, new unnamed ephemeral programs and, when granted, the project",
    ),
    {
      code: PROGRAM_CONVERSATION_REFUSED,
      fault: "user" as const,
      repair: Object.freeze({
        id: "use-program-conversation-tools",
        params: Object.freeze({
          reason: "target-not-granted",
          programId,
          tool,
          target: Object.freeze({ ...target }),
        }),
      }),
    },
  );
}
