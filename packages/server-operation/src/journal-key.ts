/**
 * Journal keying by InvocationId (+ optional fence).
 */

import type { InvocationId } from "./identity";

export function journalRecordKey(invocationId: InvocationId | string): string {
  return `inv:${String(invocationId)}`;
}

export function journalAttemptKey(invocationId: InvocationId | string, fence: number): string {
  if (!Number.isInteger(fence) || fence < 1) {
    throw new Error("journalAttemptKey: fence must be integer >= 1");
  }
  return `inv:${String(invocationId)}#fence:${fence}`;
}

export function parseJournalAttemptKey(
  key: string,
): { invocationId: string; fence: number } | undefined {
  const m = /^inv:(.+?)#fence:(\d+)$/.exec(key);
  if (!m) return undefined;
  return { invocationId: m[1]!, fence: Number(m[2]) };
}
