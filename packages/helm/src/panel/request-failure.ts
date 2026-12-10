/** Whether a request can change anything: only a `write` without a usable answer may have saved. */
export type RequestEffect = "read" | "write";

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * What Helm shows for a request without a usable answer. `answered` is whether a response arrived;
 * a write says the same either way, because the service may have saved before the answer was lost.
 */
export function requestFailureText(
  effect: RequestEffect,
  answered: boolean,
  detail: string,
): string {
  if (effect === "write") return `The change may not have been saved: ${detail}`;
  return answered
    ? `Karst's answer could not be read: ${detail}`
    : `Karst did not answer: ${detail}`;
}
