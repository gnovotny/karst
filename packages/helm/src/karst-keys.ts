/**
 * Karst keys as data (the Karst keys design, `docs/specs/helm.md#karst-keys`): the saved list's file
 * format, the `GET /api/v1/key` check of a pasted key, which key becomes active after a remove or
 * an exhaustion, the exhaustion rule over Pi's error text, and a balance's words. The service
 * (`karst-keys.ts`, `@karst/project-service`) runs the list on these; Helm shows the rows.
 *
 * Example: keys A, B and C in that order, A active. A runs out: the next request switches to B if
 * B has balance, else to C. Removing A while it is active does the same; removing the last key
 * clears the credential.
 */
import { KARST_WORKSPACE_ID } from "@karst/chat/karst-provider";

/** One saved key: its plaintext, OpenRouter's label when it was added, and when it was added (ms). */
export interface KarstKeyEntry {
  readonly key: string;
  readonly label: string;
  readonly addedAt: number;
}

/** `karst-keys.json`, beside Pi's `auth.json`: the keys in list order. */
export const KARST_KEYS_FILE = "karst-keys.json";

/** The list file's content as entries; a malformed file throws. */
export function parseKarstKeyList(content: string | undefined): KarstKeyEntry[] {
  if (content === undefined) return [];
  const parsed: unknown = JSON.parse(content.replace(/^﻿/, ""));
  if (!Array.isArray(parsed)) throw new TypeError("malformed Karst key list");
  return parsed.map((item: unknown) => {
    const entry = item as Partial<KarstKeyEntry> | null;
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.key !== "string" ||
      entry.key.length === 0 ||
      typeof entry.label !== "string" ||
      typeof entry.addedAt !== "number" ||
      !Number.isFinite(entry.addedAt)
    )
      throw new TypeError("malformed Karst key entry");
    return { key: entry.key, label: entry.label, addedAt: entry.addedAt };
  });
}

/** Why a pasted key is not saved: OpenRouter refused it, or it is not a Karst key. */
export type KarstKeyRefusal =
  /** `GET /api/v1/key` answered 401 or 403: an unknown or disabled key. */
  | "karst-key-refused"
  /** The key belongs to another OpenRouter workspace. */
  | "karst-key-wrong-workspace"
  /** The key is a management key, which mints keys and runs no model. */
  | "karst-key-management"
  /** OpenRouter could not be reached or answered another status (429, 5xx): the key is unchecked. */
  | "karst-key-unchecked";

/** Every coded Karst key failure: a refused key, a full list, no balance left, a failed retry. */
export type KarstKeyReason =
  | KarstKeyRefusal
  | "karst-key-list-full"
  /** A generic login for `karst`: a Karst key comes in only through `add-karst-key`. */
  | "karst-key-login"
  | "karst-balance-empty"
  | "karst-retry-failed";

/** Each reason's sentence, which the service's error and Helm's tab both show. */
export const KARST_KEY_TEXT: Readonly<Record<KarstKeyReason, string>> = Object.freeze({
  "karst-key-refused": "OpenRouter refused this key.",
  "karst-key-wrong-workspace": "This is not a Karst key.",
  "karst-key-management": "Management keys cannot run models.",
  "karst-key-unchecked": "OpenRouter could not be reached. Try again.",
  "karst-key-list-full": "The key list is full. Remove a key first.",
  "karst-key-login": "Add a Karst key in the Karst tab.",
  "karst-balance-empty": "No Karst key has balance left. Add a key or ask for a top-up.",
  "karst-retry-failed": "The request could not be sent again on the next Karst key.",
});

/** What `GET /api/v1/key` says of a key: a Karst key's label and balance, or why it is refused. */
export type KarstKeyCheck =
  | { readonly ok: true; readonly label: string; readonly remaining: number | null }
  | { readonly ok: false; readonly reason: KarstKeyRefusal };

/**
 * Reads `GET /api/v1/key`'s answer (`data.label`, `data.limit_remaining`, `data.workspace_id`,
 * `data.is_management_key`). A key is a Karst key only on a 200 that names the Karst workspace and
 * no management key; a 401 or 403 refuses it, any other status leaves it unchecked.
 */
export function karstKeyCheck(status: number, body: unknown): KarstKeyCheck {
  if (status === 401 || status === 403) return { ok: false, reason: "karst-key-refused" };
  if (status !== 200) return { ok: false, reason: "karst-key-unchecked" };
  const data =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? (body as { readonly data?: unknown }).data
      : undefined;
  const fields =
    data !== null && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  if (fields.workspace_id !== KARST_WORKSPACE_ID)
    return { ok: false, reason: "karst-key-wrong-workspace" };
  if (fields.is_management_key === true) return { ok: false, reason: "karst-key-management" };
  return {
    ok: true,
    label: typeof fields.label === "string" ? fields.label : "",
    remaining: karstBalance(fields.limit_remaining),
  };
}

function karstBalance(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The key that becomes active instead of `except`: the first other key in list order whose balance
 * is above zero (`balances`, by key; a missing or unread balance does not count). Null when none.
 */
export function nextKarstKey(
  keys: readonly KarstKeyEntry[],
  balances: ReadonlyMap<string, number | null>,
  except: string | null,
): string | null {
  return (
    keys.find((entry) => entry.key !== except && (balances.get(entry.key) ?? 0) > 0)?.key ?? null
  );
}

/**
 * The list without `removed` and the credential after it: unchanged (`keep`) when `removed` was
 * not active, else the first remaining key with balance, or `clear` when none has any.
 */
export function karstKeyRemoval(
  keys: readonly KarstKeyEntry[],
  removed: string,
  active: string | null,
  balances: ReadonlyMap<string, number | null>,
): {
  readonly keys: KarstKeyEntry[];
  readonly credential: "keep" | "clear" | { readonly key: string };
} {
  const rest = keys.filter((entry) => entry.key !== removed);
  if (removed !== active) return { keys: rest, credential: "keep" };
  const next = nextKarstKey(rest, balances, null);
  return { keys: rest, credential: next === null ? "clear" : { key: next } };
}

/**
 * A row's balance in words: "$4.20 left"; "Refused by OpenRouter" for a key it refused; "Balance
 * unknown" when it could not be read.
 */
export function karstBalanceText(remaining: number | null, refused = false): string {
  if (refused) return "Refused by OpenRouter";
  if (remaining === null) return "Balance unknown";
  return `$${Math.max(remaining, 0).toFixed(2)} left`;
}

/**
 * The Providers list's Karst row status: the key count and the dollars left across the keys
 * OpenRouter still accepts, then how many it refused. A refused key's balance runs no turn, so it
 * stays out of the total. "Not set up" with none, as other providers say; null before the first
 * read.
 *
 * Example: A $4.20, B unread, C refused: "3 keys · $4.20 left · 1 refused".
 */
export function karstKeysSummary(
  keys: readonly { readonly remaining: number | null; readonly refused?: true }[] | null,
): string | null {
  if (keys === null) return null;
  if (keys.length === 0) return "Not set up";
  const accepted = keys.filter((key) => key.refused !== true);
  const known = accepted.flatMap((key) => (key.remaining === null ? [] : [key.remaining]));
  const parts = [keys.length === 1 ? "1 key" : `${keys.length} keys`];
  if (accepted.length > 0)
    parts.push(
      known.length === 0
        ? "Balance unknown"
        : `$${known.reduce((sum, left) => sum + Math.max(left, 0), 0).toFixed(2)} left`,
    );
  if (accepted.length < keys.length) parts.push(`${keys.length - accepted.length} refused`);
  return parts.join(" · ");
}
