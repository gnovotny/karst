// The saved Karst keys of one Pi profile (`docs/specs/helm.md#karst-keys`). The ordered list is
// `karst-keys.json` beside Pi's `auth.json` (locally `~/.pi/agent` or `PI_CODING_AGENT_DIR`; in
// karstbox the browser Pi profile); the active key is the `karst` provider's credential in
// `auth.json`, written and cleared through Pi's own login and logout (`HelmConfiguration`).
// `GET /api/v1/key` reads a key's label, balance and workspace through the injected fetch: Node's
// locally, the page's in karstbox. Balances are read on demand only, never polled.
//
// Example: keys A (active) and B. A request on A fails with A's key limit: `switchFromActive`
// reads B's balance and, above zero, saves B as the credential; with none, it returns false. A
// second conversation that saw A fail too finds the switch count moved and only retries.
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

import { base64Of, randomToken, sha256 } from "@karst/crypto";
import { KARST_OPENROUTER_BASE_URL, KARST_PROVIDER_ID } from "@karst/chat/karst-provider";
import { SETTINGS_KARST_KEYS_MAX, type SettingsKarstKeyV1 } from "@karst/chat/settings-protocol";
import {
  KARST_KEYS_FILE,
  karstKeyCheck,
  karstKeyRemoval,
  nextKarstKey,
  parseKarstKeyList,
  type KarstKeyCheck,
  type KarstKeyEntry,
} from "@karst/helm/karst-keys";

import {
  HelmConfigurationError,
  parseAuthStore,
  type HelmConfiguration,
} from "./helm-configuration.js";

/** How long one `GET /api/v1/key` read may take, its body included. */
export const KARST_KEY_CHECK_MS = 10_000;

export interface KarstKeys {
  /**
   * The saved keys in list order, each with its label and balance read now. Every answer first
   * restores the invariant: with no `karst` credential, the first listed key with balance above
   * zero becomes it.
   */
  list(signal?: AbortSignal): Promise<SettingsKarstKeyV1[]>;
  /**
   * Checks `key` with OpenRouter and appends it, then restores the invariant. A refused key is not
   * saved: `HelmConfigurationError` with its `karst-key-*` reason; a full list is
   * `karst-key-list-full`.
   */
  add(key: string, signal?: AbortSignal): Promise<SettingsKarstKeyV1[]>;
  /**
   * Removes the key `id` names. The credential changes first: the active key's removal saves the
   * first other key known to have balance, else logs out, unless a balance could not be read
   * (`karst-key-unchecked`, nothing changed); then the list is written.
   */
  remove(id: string, signal?: AbortSignal): Promise<SettingsKarstKeyV1[]>;
  /** How many times the credential changed to another key since the store was created. */
  switches(): number;
  /**
   * After the active key ran out: re-reads the other keys' balances and saves the first, in list
   * order, with balance above zero as the credential. `since` is `switches()` when the failure
   * was seen; a change since then (another conversation's switch) is the switch, so nothing is
   * read and the answer is true. False when no key has balance; `karst-key-unchecked` when none
   * had balance but one could not be read.
   */
  switchFromActive(since: number, signal?: AbortSignal): Promise<boolean>;
}

/** The id a row carries for its key: a digest prefix, never the key. */
export function karstKeyId(key: string): string {
  return base64Of(sha256(key), true).slice(0, 16);
}

export function createKarstKeys(input: {
  /** Pi's profile directory, which holds `auth.json`. */
  readonly agentDir: string;
  readonly authPath: string;
  readonly configuration: Pick<HelmConfiguration, "login" | "logout">;
  /** `GET /api/v1/key`'s transport; the platform's fetch by default. */
  readonly fetch?: typeof globalThis.fetch;
  /** Told after each credential save or logout, so the caller marks the configuration changed. */
  readonly credentialWritten?: () => void;
  /** A balance read's limit; `KARST_KEY_CHECK_MS` unless a test shortens it. */
  readonly checkMs?: number;
}): KarstKeys {
  const checkMs = input.checkMs ?? KARST_KEY_CHECK_MS;
  const path = join(input.agentDir, KARST_KEYS_FILE);
  const transport = input.fetch ?? ((url, init) => globalThis.fetch(url, init));
  // One operation at a time: each reads the list and the credential it changes. After a credential
  // write, the operation's own later refusal is not certain (`committed`).
  let chain: Promise<unknown> = Promise.resolve();
  let wrote = false;
  const serialized = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = async (): Promise<T> => {
      wrote = false;
      try {
        return await operation();
      } catch (error) {
        throw wrote && error instanceof HelmConfigurationError && !error.committed
          ? new HelmConfigurationError(error.code, true, { cause: error })
          : error;
      }
    };
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  };
  const written = (): void => {
    wrote = true;
    input.credentialWritten?.();
  };

  const readKeys = async (): Promise<KarstKeyEntry[]> => {
    let content: string | undefined;
    try {
      content = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new HelmConfigurationError("store-unavailable", false, { cause: error });
    }
    try {
      return parseKarstKeyList(content);
    } catch (error) {
      throw new HelmConfigurationError("store-unavailable", false, { cause: error });
    }
  };
  const writeKeys = async (keys: readonly KarstKeyEntry[]): Promise<void> => {
    const temporary = `${path}.${randomToken(8, "hex")}.tmp`;
    let renamed = false;
    try {
      // A fresh profile has no directory until Pi first writes to it.
      await mkdir(input.agentDir, { recursive: true, mode: 0o700 });
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(`${JSON.stringify(keys, null, 2)}\n`, "utf8");
      } finally {
        await file.close();
      }
      await rename(temporary, path);
      renamed = true;
    } catch (error) {
      throw new HelmConfigurationError("store-unavailable", false, { cause: error });
    } finally {
      if (!renamed) await unlink(temporary).catch(() => undefined);
    }
  };
  /** The key `auth.json` saves for `karst`, or null without one. */
  const activeKey = async (): Promise<string | null> => {
    let content: string | undefined;
    try {
      content = await readFile(input.authPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new HelmConfigurationError("store-unavailable", false, { cause: error });
    }
    let saved: unknown;
    try {
      saved = parseAuthStore(content)[KARST_PROVIDER_ID];
    } catch (error) {
      throw new HelmConfigurationError("store-unavailable", false, { cause: error });
    }
    if (saved === undefined) return null;
    const credential = saved as { readonly type: string; readonly key?: string };
    // Another credential type still holds the provider: no Karst key is active, and none replaces it.
    return credential.type === "api_key" && credential.key !== undefined ? credential.key : "";
  };
  const check = async (key: string, signal?: AbortSignal): Promise<KarstKeyCheck> => {
    let response: Response;
    try {
      response = await transport(`${KARST_OPENROUTER_BASE_URL}/key`, {
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        cache: "no-store",
        redirect: "error",
        // A read that does not answer in time reads as unchecked.
        signal:
          signal === undefined
            ? AbortSignal.timeout(checkMs)
            : AbortSignal.any([signal, AbortSignal.timeout(checkMs)]),
      });
    } catch {
      return { ok: false, reason: "karst-key-unchecked" };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      // A body that cannot be read (cut off, or past the limit) is no answer about the key.
      if (response.status === 200) return { ok: false, reason: "karst-key-unchecked" };
    }
    return karstKeyCheck(response.status, body);
  };
  const checks = (keys: readonly KarstKeyEntry[], signal?: AbortSignal) =>
    Promise.all(keys.map(async (entry) => [entry.key, await check(entry.key, signal)] as const));
  const balances = (read: readonly (readonly [string, KarstKeyCheck])[]) =>
    new Map(read.map(([key, result]) => [key, result.ok ? result.remaining : null]));
  let switched = 0;
  /** Saves `key` as the credential through Pi's API-key login, which asks for it once. */
  const activate = async (key: string, signal?: AbortSignal): Promise<void> => {
    await input.configuration.login(KARST_PROVIDER_ID, "api_key", {
      ...(signal === undefined ? {} : { signal }),
      notify() {},
      prompt: async (prompt) => {
        if (prompt.type !== "secret") throw new Error("unexpected Karst key login prompt");
        return key;
      },
    });
    written();
    switched += 1;
  };
  /**
   * The rows, after restoring the invariant: with no `karst` credential, the first listed key with
   * balance above zero becomes it. A failed save leaves no key active and refuses.
   */
  const settled = async (signal?: AbortSignal): Promise<SettingsKarstKeyV1[]> => {
    const keys = await readKeys();
    const [read, saved] = await Promise.all([checks(keys, signal), activeKey()]);
    let active = saved;
    if (active === null) {
      const next = nextKarstKey(keys, balances(read), null);
      if (next !== null) {
        await activate(next, signal);
        active = next;
      }
    }
    return keys.map((entry, index) => {
      const result = read[index]![1];
      return {
        id: karstKeyId(entry.key),
        label: result.ok && result.label !== "" ? result.label : entry.label,
        remaining: result.ok ? result.remaining : null,
        ...(!result.ok && result.reason === "karst-key-refused" ? { refused: true as const } : {}),
        active: entry.key === active,
      };
    });
  };

  return {
    list: (signal) => serialized(() => settled(signal)),
    add: (pasted, signal) =>
      serialized(async () => {
        const key = pasted.trim();
        if (key === "") throw new HelmConfigurationError("invalid-input");
        const keys = await readKeys();
        if (!keys.some((entry) => entry.key === key)) {
          if (keys.length >= SETTINGS_KARST_KEYS_MAX)
            throw new HelmConfigurationError("karst-key-list-full");
          const result = await check(key, signal);
          if (!result.ok) throw new HelmConfigurationError(result.reason);
          // The list first: a failed credential save leaves the key listed, and the next answer
          // saves it.
          await writeKeys([...keys, { key, label: result.label, addedAt: Date.now() }]);
        }
        return settled(signal);
      }),
    remove: (id, signal) =>
      serialized(async () => {
        const keys = await readKeys();
        const removed = keys.find((entry) => karstKeyId(entry.key) === id);
        if (removed === undefined) throw new HelmConfigurationError("invalid-input");
        const active = await activeKey();
        const rest = keys.filter((entry) => entry !== removed);
        const read = removed.key === active ? await checks(rest, signal) : [];
        const after = karstKeyRemoval(keys, removed.key, active, balances(read));
        // A clear is right only when every other key's balance was read.
        if (after.credential === "clear" && read.some(([, result]) => isUnchecked(result)))
          throw new HelmConfigurationError("karst-key-unchecked");
        // The credential first: a failed save or logout leaves the list as it was.
        if (after.credential === "clear") {
          await input.configuration.logout(KARST_PROVIDER_ID, signal);
          written();
        } else if (after.credential !== "keep") await activate(after.credential.key, signal);
        await writeKeys(after.keys);
        return settled(signal);
      }),
    switches: () => switched,
    switchFromActive: (since, signal) =>
      serialized(async () => {
        if (switched !== since) return true;
        const keys = await readKeys();
        const active = await activeKey();
        const others = keys.filter((entry) => entry.key !== active);
        const read = await checks(others, signal);
        const next = nextKarstKey(others, balances(read), active);
        // No balance left only when every other balance was read.
        if (next === null && read.some(([, result]) => isUnchecked(result)))
          throw new HelmConfigurationError("karst-key-unchecked");
        if (next === null) return false;
        await activate(next, signal);
        return true;
      }),
  };
}

function isUnchecked(result: KarstKeyCheck): boolean {
  return !result.ok && result.reason === "karst-key-unchecked";
}
