// Conversation request failures as the application API's refusals (data, never rejections) and as
// the coded text the chat parts show.

import type { ProgramsRefusal } from "@karst/client-runtime/programs/provider";
import type { HelmCommandFailure } from "./binding";
import { codedText } from "./transcript";

/** The published `karst/programs` refusal shape, for this package's other modules. */
export type { ProgramsRefusal };

/**
 * A service refusal keeps its diagnostic. A request that failed in transit or that Pi answered
 * with an error is KST_CONVERSATION_REQUEST_FAILED (`retry-conversation-request`), a system fault: nothing says whether
 * the request took effect.
 */
export function refusalOf(failure: HelmCommandFailure): ProgramsRefusal {
  if (failure.kind === "diagnostic") {
    const diagnostic = failure.diagnostic;
    const reason =
      typeof diagnostic.repair.params.reason === "string"
        ? diagnostic.repair.params.reason
        : diagnostic.repair.id;
    return Object.freeze({
      ok: false as const,
      code: diagnostic.code,
      reason,
      message: diagnostic.message,
      diagnostic,
    });
  }
  const reason = failure.kind === "pi" ? "pi-error" : "transport";
  const detail = failure.kind === "pi" ? failure.error : failure.message;
  return requestFault(reason, `${failure.command} failed: ${detail}`);
}

export function requestFault(reason: "pi-error" | "transport", detail: string): ProgramsRefusal {
  const message = `KST_CONVERSATION_REQUEST_FAILED: the conversation request failed (${reason}): ${detail}`;
  return Object.freeze({
    ok: false as const,
    code: "KST_CONVERSATION_REQUEST_FAILED",
    reason,
    message,
    diagnostic: Object.freeze({
      code: "KST_CONVERSATION_REQUEST_FAILED",
      fault: "system" as const,
      message,
      repair: Object.freeze({
        id: "retry-conversation-request",
        params: Object.freeze({ reason }),
      }),
    }),
  });
}

export function refusalText(refusal: ProgramsRefusal): string {
  return codedText({
    code: refusal.code,
    message: typeof refusal.message === "string" ? refusal.message : refusal.reason,
  });
}

export function failureText(failure: HelmCommandFailure | null): string | null {
  return failure === null ? null : refusalText(refusalOf(failure));
}

/** A thrown value as text: a coded error keeps its code. */
export function errorText(error: unknown): string {
  if (
    error !== null &&
    typeof error === "object" &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return codedText(error as { code: string; message: string });
  }
  return error instanceof Error ? error.message : String(error);
}
