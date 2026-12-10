// A Karst tab's state (the setup's tab in `connect-provider.tsx`, the Karst row of the AI tab and
// Quick settings): the saved Karst keys with their balances, read when the view opens, from each add
// or remove and, while shown, after a turn's key switch or another tab's add or remove
// (`announceKarstKeysChanged`), never polled; the refusal of the last add or remove; whether a
// command runs; and the key field's unsent text, so a view built again (the Providers list's Karst
// row when a sign-in card opens or closes, the setup's tab switch) shows it, cleared once the key is
// saved. The service checks and saves the keys (`add-karst-key`, `@karst/chat/settings-protocol`);
// the tab never holds a saved key.
import { createSignal, onCleanup } from "solid-js";

import type { SettingsChannel } from "@karst/chat/settings-channel";
import {
  announceKarstKeysChanged,
  karstKeysChanged,
  SETTINGS_CHANGED_EVENT,
} from "@karst/chat/settings-events";
import { KARST_KEY_TEXT } from "../karst-keys";
import type { SettingsCommandResultV1, SettingsKarstKeyV1 } from "@karst/chat/settings-protocol";

/** A refused command: its reason (the diagnostic's `reason` param, else its code) and one sentence. */
export interface KarstTabRefusal {
  readonly reason: string;
  readonly text: string;
}

const REFUSAL_TEXT: Readonly<Record<string, string>> = KARST_KEY_TEXT;

/** A refused command's reason and sentence. */
export function karstTabRefusal(
  error: SettingsCommandResultV1["error"] | undefined,
): KarstTabRefusal {
  const reason = error?.repair?.params?.reason;
  const code = typeof reason === "string" ? reason : (error?.code ?? "unknown");
  return { reason: code, text: REFUSAL_TEXT[code] ?? "The keys could not be changed. Try again." };
}

function id(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `karst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

type KarstCommand =
  | { readonly op: "karst-keys" }
  | { readonly op: "add-karst-key"; readonly key: string }
  | { readonly op: "remove-karst-key"; readonly keyId: string };

/**
 * One tab's Karst keys. Call it in a component or root: its signals and its listener live with
 * that owner. While `shown`, a turn's key switch or another tab's add or remove reads the keys
 * again; its own add or remove announces to the others (`announceKarstKeysChanged`).
 */
export function createKarstTab(channel: SettingsChannel, shown: () => boolean = () => false) {
  const [keys, setKeys] = createSignal<readonly SettingsKarstKeyV1[] | null>(null);
  const [refusal, setRefusal] = createSignal<KarstTabRefusal | null>(null);
  const [busy, setBusy] = createSignal(false);
  // The guard itself, which a signal's batched write would not show at once.
  let running = false;
  // A key switch announced while a command ran: read again once it ends.
  let reread = false;
  // While this tab announces its own add or remove, which its listener skips: it holds the result.
  let announcing = false;
  const [draft, setDraft] = createSignal("");
  /** Runs `command`; true when it succeeded. One at a time: a second while one runs does nothing. */
  const run = async (command: KarstCommand): Promise<boolean> => {
    if (running) return false;
    running = true;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await channel.command({ revision: 1, id: id(), ...command });
      if (!result.ok) {
        setRefusal(karstTabRefusal(result.error));
        return false;
      }
      if (result.karstKeys !== undefined) setKeys(result.karstKeys);
      // The page's other Karst tabs (the AI tab's and Quick settings' rows, the setup) read again.
      if (command.op !== "karst-keys") {
        announcing = true;
        try {
          announceKarstKeysChanged();
        } finally {
          announcing = false;
        }
      }
      // Text typed while the add ran stays.
      if (command.op === "add-karst-key" && draft() === command.key) setDraft("");
      return true;
    } catch {
      setRefusal({ reason: "unknown", text: "The keys could not be read. Try again." });
      return false;
    } finally {
      running = false;
      setBusy(false);
      if (reread) {
        reread = false;
        if (shown()) void run({ op: "karst-keys" });
      }
    }
  };
  const switched = (event: Event): void => {
    if (announcing || !karstKeysChanged(event)) return;
    if (running) reread = true;
    else if (shown()) void run({ op: "karst-keys" });
  };
  document.addEventListener(SETTINGS_CHANGED_EVENT, switched);
  onCleanup(() => document.removeEventListener(SETTINGS_CHANGED_EVENT, switched));
  return {
    /** The saved keys in list order; null until the first read. */
    keys,
    refusal,
    busy,
    read: () => run({ op: "karst-keys" }),
    /** Checks and saves a pasted key; the first saved key becomes the active one. */
    add: (key: string) => run({ op: "add-karst-key", key }),
    remove: (keyId: string) => run({ op: "remove-karst-key", keyId }),
    /** The key field's unsent text; a saved add clears it. */
    draft,
    setDraft,
  };
}
export type KarstTab = ReturnType<typeof createKarstTab>;
