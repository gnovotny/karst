// A Karst key link's key, which the shell bootstrap took from the address (`takeKarstKeyLink`,
// `@karst/chat/karst-provider`): the chat panel adds it once, with no prompt, on the setup's
// connection, so a first key connects Karst as a setup sign-in does. The add waits for the launch
// read, so the service answers it; its outcome shows as a toast (`helm-panel.tsx`).
//
// Example: a link `https://<host>/#karst-key=sk-or-v1-…` opens karstbox; once its service answers,
// the key is added and the toast reads "Karst key added" over "1 key · $5.00 left". A key
// OpenRouter could not check offers Try again; a refused one does not, since it stays refused.

import { karstKeysSummary } from "../karst-keys";
import type { SettingsKarstKeyV1 } from "@karst/chat/settings-protocol";
import type { KarstTabRefusal } from "./karst-tab";

export type LinkedKarstKeyOutcome =
  | { readonly kind: "added"; readonly summary: string | null }
  | { readonly kind: "refused"; readonly text: string; readonly retry: boolean };

/** Refusals another try of the same key cannot clear; any other (unreachable, busy, unknown) may. */
const FINAL: ReadonlySet<string> = new Set([
  "karst-key-refused",
  "karst-key-wrong-workspace",
  "karst-key-management",
  "karst-key-list-full",
]);

/**
 * Adds `key` after `ready` settles (resolved or not) and says how it went: the keys' summary after
 * a saved add, else the tab's refusal and whether trying again may help.
 */
export async function addLinkedKarstKey(
  key: string,
  deps: {
    readonly ready: () => Promise<unknown>;
    readonly add: (key: string) => Promise<boolean>;
    /** The tab the add ran on (`KarstTab`): its keys and refusal after the add. */
    readonly karst: {
      readonly keys: () => readonly Pick<SettingsKarstKeyV1, "remaining" | "refused">[] | null;
      readonly refusal: () => KarstTabRefusal | null;
    };
  },
): Promise<LinkedKarstKeyOutcome> {
  await deps.ready().catch(() => undefined);
  if (await deps.add(key)) return { kind: "added", summary: karstKeysSummary(deps.karst.keys()) };
  const refusal = deps.karst.refusal();
  // No refusal: another key change held the tab, so nothing was sent.
  if (refusal === null)
    return { kind: "refused", text: "Another key change was running. Try again.", retry: true };
  return { kind: "refused", text: refusal.text, retry: !FINAL.has(refusal.reason) };
}
