// The Karst provider's constants for Karst keys on OpenRouter BYOK (the Karst keys design).
// Helm, project-service and `scripts/karst-keys.mjs` read this one list, so the guardrail written from it
// and the models Helm offers cannot drift apart. The module has no imports and only erasable TypeScript
// syntax, so the admin script imports it directly with Node's type stripping.

/** The Pi provider id of Karst keys, apart from a user's own `openrouter`. */
export const KARST_PROVIDER_ID = "karst";

/** The OpenRouter workspace Karst keys belong to. Not secret. */
export const KARST_WORKSPACE_ID = "05da04a8-685f-43b1-9db1-328e3c21bc89";

/**
 * The hidden, empty custom message with which the service re-runs a request refused for a Karst
 * key's balance (`karst_retry`), as `HELM_KARST_RETRY_CUSTOM_TYPE` names it in the protocol.
 */
export const KARST_RETRY_CUSTOM_TYPE = "karst-key-retry" as const;

/** OpenRouter's API base, the provider's base URL everywhere, karstbox included. */
export const KARST_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * The most output tokens a `karst` chat model asks for. Pi sends a model's `maxTokens` as each
 * request's output cap, and OpenRouter refuses (402) a request whose cap the key cannot afford
 * before it runs: Sonnet 5.5's own 128,000 at $10/M output is $1.28, more than a $1 key holds. At
 * this cap it is $0.32; a key with less left is re-run under a lower cap (`karstOutputCapRetry`).
 * Karst's agent turns have written at most 8,914 output tokens in one reply.
 */
export const KARST_MAX_OUTPUT_TOKENS = 32_000;

export type KarstModelApi = "openai-completions" | "anthropic-messages" | "typesafe-system-one";

export interface KarstModel {
  /** OpenRouter's undated model id, the id Pi's OpenRouter catalog uses. */
  readonly id: string;
  readonly api: KarstModelApi;
  readonly role: "chat" | "classifier";
  /** The one chat model a Karst key defaults to. */
  readonly default?: true;
}

/**
 * The Karst model list. Ids are pinned: "newest" is resolved when a release is cut, never at runtime.
 * Context window, cost and reasoning come from Pi's OpenRouter catalog entry with the same id;
 * output tokens too, at most `KARST_MAX_OUTPUT_TOKENS`.
 */
export const KARST_MODELS: readonly KarstModel[] = Object.freeze([
  Object.freeze({
    id: "openai/gpt-6.1-terra",
    api: "openai-completions",
    role: "chat",
    default: true,
  }),
  Object.freeze({ id: "openai/gpt-6-luna", api: "openai-completions", role: "chat" }),
  Object.freeze({ id: "openai/gpt-5.4", api: "openai-completions", role: "chat" }),
  Object.freeze({ id: "openai/gpt-5.4-mini", api: "openai-completions", role: "chat" }),
  Object.freeze({ id: "openai/gpt-5.4-nano", api: "openai-completions", role: "chat" }),
  Object.freeze({ id: "anthropic/claude-sonnet-5.5", api: "anthropic-messages", role: "chat" }),
  Object.freeze({ id: "anthropic/claude-haiku-5.5", api: "anthropic-messages", role: "chat" }),
  Object.freeze({ id: "typesafe/jev-1.13", api: "typesafe-system-one", role: "classifier" }),
] satisfies KarstModel[]);

/**
 * The fewest output tokens a Karst key must still afford for a request OpenRouter refused for its
 * output cap to be re-run under a lower one (`karstOutputCapRetry`); below it the key counts as
 * exhausted (`karstKeyExhausted`). 1,000 tokens fit a short answer or a tool call with brief
 * reasoning; under that a reasoning model's reply would mostly be cut off, and the next key or a
 * top-up serves the person better. On Sonnet 5.5 it is $0.01 of balance.
 */
export const KARST_MIN_AFFORDABLE_OUTPUT_TOKENS = 1_000;

/**
 * The share of the affordable tokens a re-run asks for. OpenRouter's figure is the key's balance
 * at the refusal over the output price; another conversation's spend, or usage landing late, can
 * lower it before the re-run, and the re-run's input is priced again. 10% below keeps the re-run
 * from a second refusal for a small move without giving up much output.
 */
const AFFORDABLE_SHARE = 0.9;

/** The failed request's HTTP status and error object, from Pi's `errorMessage`. */
function karstRequestError(
  errorMessage: string,
): { readonly status: string; readonly error: Record<string, unknown> } | undefined {
  // pi-ai writes `<status>: <error object>` for `openai-completions` and `<status> <body>` for
  // `anthropic-messages`, whose body holds the error object under `error`.
  const match = /^(\d{3}):? (\{.*\})$/su.exec(errorMessage.trim());
  if (match === null) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(match[2]!);
  } catch {
    return undefined;
  }
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const outer = record(body);
  const error = record(outer?.error) ?? outer;
  return error === undefined ? undefined : { status: match[1]!, error };
}

/**
 * OpenRouter's 402 for a request whose `max_tokens` the key cannot pay for ("This request requires
 * more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 9500.")
 * has no `limit_source`. Its affordable tokens, or null when it names none; undefined for any other
 * error. Nothing is charged for it.
 */
function unaffordableOutputCap(errorMessage: string): number | null | undefined {
  const failed = karstRequestError(errorMessage);
  if (failed?.status !== "402" || typeof failed.error.message !== "string") return undefined;
  const text = failed.error.message;
  if (!/fewer max_tokens|can only afford/u.test(text)) return undefined;
  const afford = /can only afford (\d[\d,]*)/u.exec(text)?.[1];
  return afford === undefined ? null : Number(afford.replaceAll(",", ""));
}

/**
 * Whether a failed model request's error is a Karst key's exhausted limit: HTTP 402 or 403 whose
 * body names `error.metadata.limit_source` `openrouter_key_limit`, or OpenRouter's 402 for an
 * output cap the key cannot afford that names fewer than `KARST_MIN_AFFORDABLE_OUTPUT_TOKENS`
 * tokens, or none. Pi delivers only the assistant message's `errorMessage`. Any other status, a
 * 404 outside the guardrail, an error read from a 200 stream (no status) or a body that does not
 * parse is a plain error.
 */
export function karstKeyExhausted(errorMessage: string): boolean {
  const failed = karstRequestError(errorMessage);
  if (failed === undefined || (failed.status !== "402" && failed.status !== "403")) return false;
  const metadata = failed.error.metadata;
  if (
    metadata !== null &&
    typeof metadata === "object" &&
    (metadata as Record<string, unknown>).limit_source === "openrouter_key_limit"
  )
    return true;
  const afford = unaffordableOutputCap(errorMessage);
  return afford === null || (afford !== undefined && afford < KARST_MIN_AFFORDABLE_OUTPUT_TOKENS);
}

/**
 * The output cap a re-run of a request OpenRouter refused for its output cap asks for: 90% of the
 * tokens the 402 says the key can afford, when that is at least
 * `KARST_MIN_AFFORDABLE_OUTPUT_TOKENS`. Undefined for any other error, an exhausted key included.
 */
export function karstOutputCapRetry(errorMessage: string): number | undefined {
  const afford = unaffordableOutputCap(errorMessage);
  return afford === null || afford === undefined || afford < KARST_MIN_AFFORDABLE_OUTPUT_TOKENS
    ? undefined
    : Math.floor(afford * AFFORDABLE_SHARE);
}

/**
 * A Karst key link's fragment parameter: `https://<host>/#karst-key=<key>`. The fragment, not the
 * query, so the key reaches no server, log, link-preview fetcher or `Referer`. The shell bootstrap
 * takes it from the address before any application module runs (`takeKarstKeyLink`); karstbox's
 * page moves it to its preview frame's address first (`packages/browser-runtime/web/karst-key-link.js`,
 * which repeats these two functions and is held equal to them).
 */
export const KARST_KEY_LINK_PARAM = "karst-key";

/**
 * `href` without its fragment's `karst-key=` parts, and the first one's key, decoded and trimmed
 * (`""` when malformed or empty). Null when the fragment holds none. The fragment's other `&` parts
 * stay as they are, so `#top&karst-key=k` leaves `#top`.
 */
export function karstKeyFromLink(
  href: string,
): { readonly key: string; readonly href: string } | null {
  const at = href.indexOf("#");
  if (at < 0) return null;
  const prefix = `${KARST_KEY_LINK_PARAM}=`;
  const parts = href.slice(at + 1).split("&");
  const found = parts.find((part) => part.startsWith(prefix));
  if (found === undefined) return null;
  let key: string;
  try {
    key = decodeURIComponent(found.slice(prefix.length)).trim();
  } catch {
    key = "";
  }
  const rest = parts.filter((part) => !part.startsWith(prefix)).join("&");
  return { key, href: href.slice(0, at) + (rest === "" ? "" : `#${rest}`) };
}

/** `base` with `key` as its fragment's `karst-key=` part, after any fragment `base` has. */
export function karstKeyLink(base: string, key: string): string {
  const at = base.indexOf("#");
  const part = `${KARST_KEY_LINK_PARAM}=${encodeURIComponent(key)}`;
  if (at < 0) return `${base}#${part}`;
  const rest = base.slice(at + 1);
  return rest === "" ? `${base}${part}` : `${base}&${part}`;
}

// The linked key between the shell bootstrap, which takes it, and Helm's chat panel, which adds
// it: separate bundles on one page, so a `Symbol.for` global, as the composer store's.
const LINKED_KEY = Symbol.for("karst.linked-karst-key");
type LinkedKeyHolder = { [LINKED_KEY]?: string };

/**
 * Takes a Karst key link from `location`: removes the fragment's `karst-key=` parts from the
 * address (`history.replaceState`, no new entry) and holds a non-empty key for Helm
 * (`takeLinkedKarstKey`). Call before any application module runs. A page without Helm never takes
 * the key; it stays in this page's memory only.
 */
export function takeKarstKeyLink(
  location: { readonly href: string },
  history: Pick<History, "replaceState" | "state">,
): void {
  const link = karstKeyFromLink(location.href);
  if (link === null) return;
  history.replaceState(history.state, "", link.href);
  if (link.key !== "") (globalThis as LinkedKeyHolder)[LINKED_KEY] = link.key;
}

/**
 * Takes a link from `view`'s address now (`takeKarstKeyLink`), then handles a link opened later in
 * the same document, where only the fragment changes and no new document starts: its `popstate` or
 * `hashchange` reaches no later listener (a route mirror, the app), an empty key just leaves the
 * address, and any other key reloads the page, whose start takes it. Called before any other
 * listener for those events is added.
 */
export function followKarstKeyLinks(
  view: Pick<Window, "location" | "history" | "addEventListener">,
): void {
  takeKarstKeyLink(view.location, view.history);
  const changed = (event: Event): void => {
    const link = karstKeyFromLink(view.location.href);
    if (link === null) return;
    event.stopImmediatePropagation();
    if (link.key === "") view.history.replaceState(view.history.state, "", link.href);
    else view.location.reload();
  };
  // Capture: a capture listener added later on the window would otherwise run first.
  view.addEventListener("popstate", changed, { capture: true });
  view.addEventListener("hashchange", changed, { capture: true });
}

/** The key a link brought (`takeKarstKeyLink`), once; null when none or already taken. */
export function takeLinkedKarstKey(): string | null {
  const holder = globalThis as LinkedKeyHolder;
  const key = holder[LINKED_KEY];
  delete holder[LINKED_KEY];
  return key ?? null;
}
