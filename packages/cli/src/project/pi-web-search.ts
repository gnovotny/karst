/**
 * Provider web search for Pi conversations under `agent.network: "full"`: the tool entry each route
 * gets, the record of a reply that searched, and that record's replay on later requests.
 *
 * A record is a `karst-web-search` session entry `{v: 1, reply, sources, blocks?}`; `reply` is the
 * assistant message's `timestamp`. `sources` are the reply's citations; `blocks` (the `anthropic`
 * route only) its raw content blocks, which Pi's own message drops.
 */

export const PI_WEB_SEARCH_CUSTOM_TYPE = "karst-web-search";

const PI_WEB_SEARCH_MAX_SOURCES = 20;
const PI_WEB_SEARCH_MAX_URL_CHARS = 2_048;
const PI_WEB_SEARCH_MAX_TITLE_CHARS = 300;
const PI_WEB_SEARCH_MAX_TEXT_CHARS = 400;
export const PI_WEB_SEARCH_MAX_BLOCKS_BYTES = 256 * 1024;

/** The line that heads a resent answer's sources (probe 2026-11-30: the model then searched no more). */
export const PI_WEB_SEARCH_SOURCES_NOTE_HEAD =
  "Sources this answer used (web search run on the server; results are not shown again):";

interface PiWebSearchSource {
  readonly url: string;
  readonly title?: string;
  readonly text?: string;
}

export interface PiWebSearchRecord {
  readonly sources: readonly PiWebSearchSource[];
  readonly blocks?: readonly unknown[];
}

export type PiAgentNetwork = "full" | "allowlist";

interface PiWebSearchModel {
  readonly provider: string;
  readonly id?: string;
}

const MAX_USES = 5;

/**
 * Whether an Anthropic model id takes `web_search_20260209`: Fable, Mythos, and Opus or Sonnet 4.6
 * and later. Ids look like `claude-sonnet-5-5`, `claude-opus-4-6-20260101`; a minor of more than two
 * digits is a date (`claude-sonnet-4-20250514` is 4.0).
 */
function takesDynamicWebSearch(id: string): boolean {
  const match =
    /^claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:[-.](\d{1,2}))?(?![\d])/u.exec(id);
  if (match === null) return false;
  const [, family, major, minor] = match;
  if (family === "fable" || family === "mythos") return true;
  if (family === "haiku") return false;
  const version = Number(major) + Number(minor ?? 0) / 100;
  return version >= 4.06;
}

/** The narrowed `ModelRegistry` reads {@link piAnthropicSignedIn} makes. */
interface PiAuthRegistry {
  getProviderAuth(provider: string): Promise<unknown>;
  isUsingOAuth?(model: PiWebSearchModel): boolean;
}

/**
 * Whether `anthropic` runs on a Claude sign-in (ruling 8: no search there). Pi's `isUsingOAuth`
 * reads only the stored credential's type, so a subscription token given as an API key
 * (`ANTHROPIC_OAUTH_TOKEN`, or an `sk-ant-oat` key saved as `api_key`) reads false, while pi-ai
 * sends it as a sign-in (`isOAuthToken` in `anthropic-messages.js`). The key is read too; a key
 * that cannot be read, or a registry that cannot say, counts as a sign-in.
 */
export async function piAnthropicSignedIn(
  registry: PiAuthRegistry | undefined,
  model: PiWebSearchModel,
): Promise<boolean> {
  try {
    if (registry?.isUsingOAuth === undefined || registry.isUsingOAuth(model)) return true;
    const resolved = await registry.getProviderAuth("anthropic");
    const key = isObject(resolved) && isObject(resolved.auth) ? resolved.auth.apiKey : undefined;
    return typeof key !== "string" || key.includes("sk-ant-oat");
  } catch {
    return true;
  }
}

/**
 * The route's tool entry, or undefined when the route searches nothing: `"allowlist"` or absent, a
 * Claude sign-in (`signedIn`, read only for `anthropic`), and every provider the table does not
 * name.
 */
export function piWebSearchTool(
  network: PiAgentNetwork | undefined,
  model: PiWebSearchModel | undefined,
  signedIn: boolean,
): Readonly<Record<string, unknown>> | undefined {
  if (network !== "full" || model === undefined) return undefined;
  switch (model.provider) {
    case "karst":
    case "openrouter":
      return { type: "openrouter:web_search", parameters: { engine: "exa", max_uses: MAX_USES } };
    case "anthropic": {
      if (signedIn) return undefined;
      return {
        type: takesDynamicWebSearch(model.id ?? "") ? "web_search_20260209" : "web_search_20250305",
        name: "web_search",
        max_uses: MAX_USES,
      };
    }
    case "openai":
    case "openai-codex":
      return { type: "web_search" };
    default:
      return undefined;
  }
}

/** `payload` with `tool` last in its `tools` (created when absent); other payloads as they are. */
export function withWebSearchTool(payload: unknown, tool: unknown): unknown {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const tools = (payload as { readonly tools?: unknown }).tools;
  if (tools !== undefined && !Array.isArray(tools)) return payload;
  return { ...payload, tools: [...(tools ?? []), tool] };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Pi's `sanitizeSurrogates`: the note is added after Pi sanitized the payload's text. */
const UNPAIRED_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;

/** Whitespace collapsed, unpaired surrogates dropped, at most `max` code units, no pair split. */
const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(UNPAIRED_SURROGATE, "").replace(/\s+/gu, " ").trim();
  if (clean.length === 0) return undefined;
  const end = clean.length > max && /[\uD800-\uDBFF]/u.test(clean[max - 1]!) ? max - 1 : max;
  return clean.slice(0, end);
};

/** Sources deduped by URL, at most 20, each within its bounds; a URL over its bound is dropped. */
class SourceList {
  readonly sources: PiWebSearchSource[] = [];
  readonly #urls = new Set<string>();

  add(url: unknown, title: unknown, quoted: unknown): void {
    if (
      typeof url !== "string" ||
      url.length === 0 ||
      url.length > PI_WEB_SEARCH_MAX_URL_CHARS ||
      this.#urls.has(url) ||
      this.sources.length >= PI_WEB_SEARCH_MAX_SOURCES
    )
      return;
    this.#urls.add(url);
    const ownTitle = text(title, PI_WEB_SEARCH_MAX_TITLE_CHARS);
    const ownText = text(quoted, PI_WEB_SEARCH_MAX_TEXT_CHARS);
    this.sources.push({
      url,
      ...(ownTitle === undefined ? {} : { title: ownTitle }),
      ...(ownText === undefined ? {} : { text: ownText }),
    });
  }
}

/**
 * One provider response's search evidence, fed its parsed stream events in order
 * (`provider_stream_event`). Sources come from Chat Completions `url_citation` annotations,
 * Anthropic `citations_delta`, and Responses `response.output_text.annotation.added`. An
 * Anthropic Messages reply that cites nothing (`web_search_20260209` often searches inside code
 * execution and cites nothing) takes its sources from its `web_search_tool_result` blocks: each
 * result's URL and title, never its encrypted content. With `keepBlocks` (the `anthropic` route)
 * the content blocks are rebuilt too.
 */
export class PiWebSearchResponse {
  readonly #cited = new SourceList();
  readonly #results = new SourceList();
  readonly #keepBlocks: boolean;
  #blocks: (Record<string, unknown> | undefined)[] = [];
  readonly #json = new Map<number, string>();
  #blocksBroken = false;
  #serverToolUse = false;

  constructor(keepBlocks: boolean) {
    this.#keepBlocks = keepBlocks;
  }

  push(api: string, data: unknown): void {
    if (!isObject(data)) return;
    if (api === "anthropic-messages") return this.#anthropic(data);
    if (api === "openai-completions") {
      const choices = data.choices;
      if (!Array.isArray(choices)) return;
      for (const choice of choices) {
        const annotations = isObject(choice) && isObject(choice.delta) && choice.delta.annotations;
        if (!Array.isArray(annotations)) continue;
        for (const annotation of annotations) {
          if (!isObject(annotation) || annotation.type !== "url_citation") continue;
          const cited = annotation.url_citation;
          if (isObject(cited)) this.#cited.add(cited.url, cited.title, cited.content);
        }
      }
      return;
    }
    if (data.type === "response.output_text.annotation.added") {
      const annotation = data.annotation;
      if (isObject(annotation) && annotation.type === "url_citation")
        this.#cited.add(annotation.url, annotation.title, undefined);
    }
  }

  #anthropic(data: Record<string, unknown>): void {
    const index = typeof data.index === "number" ? data.index : undefined;
    if (data.type === "message_start") {
      this.#blocks = [];
      this.#json.clear();
      return;
    }
    if (
      data.type === "content_block_start" &&
      index !== undefined &&
      isObject(data.content_block)
    ) {
      const block = data.content_block;
      if (block.type === "server_tool_use") this.#serverToolUse = true;
      // An error result's content is an object, not a list.
      if (block.type === "web_search_tool_result" && Array.isArray(block.content))
        for (const result of block.content)
          if (isObject(result) && result.type === "web_search_result")
            this.#results.add(result.url, result.title, undefined);
      if (Array.isArray(block.citations))
        for (const citation of block.citations)
          if (isObject(citation))
            this.#cited.add(citation.url, citation.title, citation.cited_text);
      if (this.#keepBlocks) this.#blocks[index] = structuredClone(block);
      return;
    }
    if (data.type === "content_block_delta" && index !== undefined && isObject(data.delta)) {
      const delta = data.delta;
      if (delta.type === "citations_delta" && isObject(delta.citation))
        this.#cited.add(delta.citation.url, delta.citation.title, delta.citation.cited_text);
      if (!this.#keepBlocks) return;
      const block = this.#blocks[index];
      if (block === undefined) {
        this.#blocksBroken = true;
        return;
      }
      const append = (key: string, value: unknown) => {
        if (typeof value === "string")
          block[key] = `${(block[key] as string | undefined) ?? ""}${value}`;
      };
      if (delta.type === "text_delta") append("text", delta.text);
      else if (delta.type === "thinking_delta") append("thinking", delta.thinking);
      else if (delta.type === "signature_delta") append("signature", delta.signature);
      else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string")
        this.#json.set(index, (this.#json.get(index) ?? "") + delta.partial_json);
      else if (delta.type === "citations_delta")
        block.citations = [
          ...(Array.isArray(block.citations) ? block.citations : []),
          delta.citation,
        ];
      return;
    }
    if (data.type === "content_block_stop" && index !== undefined && this.#keepBlocks) {
      const json = this.#json.get(index);
      const block = this.#blocks[index];
      if (json === undefined || block === undefined) return;
      this.#json.delete(index);
      try {
        block.input = json === "" ? {} : JSON.parse(json);
      } catch {
        this.#blocksBroken = true;
      }
    }
  }

  /**
   * The record, or undefined when the reply did not search. It searched when it has a source (cited, or
   * a search result), or, on the `anthropic` route, when it ran a server tool: those blocks are
   * what the next request needs back even without a source. `blocks` over 256 KiB, or one the stream left incomplete,
   * is dropped and the sources kept.
   */
  record(): PiWebSearchRecord | undefined {
    const blocks =
      this.#keepBlocks && this.#serverToolUse && !this.#blocksBroken
        ? this.#replayableBlocks()
        : undefined;
    const kept =
      blocks !== undefined &&
      Buffer.byteLength(JSON.stringify(blocks), "utf8") <= PI_WEB_SEARCH_MAX_BLOCKS_BYTES
        ? blocks
        : undefined;
    // Cited sources win; the search results stand in only for a reply that cited nothing.
    const sources = this.#cited.sources.length > 0 ? this.#cited.sources : this.#results.sources;
    if (sources.length === 0 && kept === undefined) return undefined;
    return { sources: [...sources], ...(kept === undefined ? {} : { blocks: kept }) };
  }

  /** The blocks in stream order, without the empty text blocks Pi's own conversion also drops. */
  #replayableBlocks(): readonly unknown[] {
    return this.#blocks.filter(
      (block): block is Record<string, unknown> =>
        block !== undefined &&
        !(block.type === "text" && (typeof block.text !== "string" || block.text.trim() === "")),
    );
  }
}

/** A stored record read back from the session file, or undefined when it is malformed. */
function ownPiWebSearchEntry(
  data: unknown,
): { readonly reply: number; readonly record: PiWebSearchRecord } | undefined {
  if (!isObject(data) || data.v !== 1) return undefined;
  const { reply, sources, blocks } = data;
  if (typeof reply !== "number" || !Number.isFinite(reply) || !Array.isArray(sources))
    return undefined;
  if (sources.length > PI_WEB_SEARCH_MAX_SOURCES) return undefined;
  const owned: PiWebSearchSource[] = [];
  for (const source of sources) {
    if (!isObject(source)) return undefined;
    const { url, title, text: quoted } = source;
    if (typeof url !== "string" || url.length === 0 || url.length > PI_WEB_SEARCH_MAX_URL_CHARS)
      return undefined;
    if (
      title !== undefined &&
      (typeof title !== "string" || title.length > PI_WEB_SEARCH_MAX_TITLE_CHARS)
    )
      return undefined;
    if (
      quoted !== undefined &&
      (typeof quoted !== "string" || quoted.length > PI_WEB_SEARCH_MAX_TEXT_CHARS)
    )
      return undefined;
    owned.push({
      url,
      ...(title === undefined ? {} : { title }),
      ...(quoted === undefined ? {} : { text: quoted }),
    });
  }
  if (blocks !== undefined && (!Array.isArray(blocks) || !blocks.every(isObject))) return undefined;
  return { reply, record: { sources: owned, ...(blocks === undefined ? {} : { blocks }) } };
}

/** The records on a Pi session branch (`getBranch()` entries), by reply timestamp. */
export function piWebSearchRecordsOnBranch(
  entries: readonly unknown[],
): Map<number, PiWebSearchRecord> {
  const records = new Map<number, PiWebSearchRecord>();
  for (const entry of entries) {
    if (
      !isObject(entry) ||
      entry.type !== "custom" ||
      entry.customType !== PI_WEB_SEARCH_CUSTOM_TYPE
    )
      continue;
    const owned = ownPiWebSearchEntry(entry.data);
    if (owned !== undefined) records.set(owned.reply, owned.record);
  }
  return records;
}

/**
 * A URL as the note writes it between `<` and `>`: without unpaired surrogates, whitespace and
 * control characters, and with `>` escaped, so it cannot end its brackets or its line early.
 */
const noteUrl = (url: string): string =>
  url
    .replace(UNPAIRED_SURROGATE, "")
    .replace(/[\s\p{Cc}]/gu, "")
    .replaceAll(">", "%3E");

/** The note a `karst`/`openrouter` answer is resent with: one line per source. */
function piWebSearchSourcesNote(sources: readonly PiWebSearchSource[]): string {
  const lines = sources.map(
    ({ url, title, text: quoted }) =>
      `- ${title === undefined ? "" : `${title} `}<${noteUrl(url)}>${quoted === undefined ? "" : `: ${quoted}`}`,
  );
  return `${PI_WEB_SEARCH_SOURCES_NOTE_HEAD}\n${lines.join("\n")}`;
}

/**
 * What pairs a Pi assistant message with its payload message: the message's non-blank text, joined,
 * and its tool call ids. Both sides read the same content, so a message Pi's converter dropped
 * (nothing left to send) or changed (thinking as text, renamed call ids) pairs with nothing.
 */
const signature = (texts: readonly unknown[], ids: readonly unknown[]): string =>
  JSON.stringify([
    texts.filter((part) => typeof part === "string" && part.trim() !== "").join(""),
    ids,
  ]);

/**
 * A Pi assistant message the request about to be built carries, as `context_with_system` sees it
 * (Pi's own copy for this request). Its signature is built only when some reply has a record.
 */
export type PiSentReply = Readonly<Record<string, unknown>>;

/** The assistant messages Pi will send, in order (Pi skips errored and aborted ones). */
export function piSentReplies(messages: readonly unknown[]): readonly PiSentReply[] {
  return messages.filter(
    (message): message is PiSentReply =>
      isObject(message) &&
      message.role === "assistant" &&
      message.stopReason !== "error" &&
      message.stopReason !== "aborted",
  );
}

/** A Pi assistant message's signature: its `text` blocks and `toolCall` ids. */
function replySignature(reply: PiSentReply): string {
  const content = Array.isArray(reply.content) ? reply.content.filter(isObject) : [];
  return signature(
    content.filter((block) => block.type === "text").map((block) => block.text),
    content.filter((block) => block.type === "toolCall").map((block) => block.id),
  );
}

/** A payload assistant message's signature: Anthropic Messages blocks, or Chat Completions. */
function payloadSignature(message: Record<string, unknown>): string {
  const content = message.content;
  const parts = Array.isArray(content) ? content.filter(isObject) : [];
  const texts =
    typeof content === "string"
      ? [content]
      : parts.filter((part) => part.type === "text").map((part) => part.text);
  const ids = [
    ...parts.filter((part) => part.type === "tool_use").map((part) => part.id),
    ...(Array.isArray(message.tool_calls)
      ? message.tool_calls.map((call) => (isObject(call) ? call.id : undefined))
      : []),
  ];
  return signature(texts, ids);
}

/**
 * `payload` with each searched answer resent with its record: its stored blocks in place of its
 * content (`"anthropic"`, only for a reply the current model wrote on `anthropic`), or its sources
 * note as a text part (`"sources-note"`, the `karst` and `openrouter` routes). The payload's
 * assistant messages align in order with `replies` by identical signature, skipping replies Pi
 * did not send; a payload message that matches no later reply is left as it is (pi-ai rewrites
 * another model's tool call ids) and the alignment goes on. Undefined when nothing changes.
 */
export function withWebSearchReplay(
  payload: unknown,
  route: "anthropic" | "sources-note",
  modelId: string | undefined,
  replies: readonly PiSentReply[],
  lookup: (reply: number) => PiWebSearchRecord | undefined,
): unknown {
  if (!isObject(payload) || !Array.isArray(payload.messages)) return undefined;
  const recordOf = (reply: PiSentReply) =>
    typeof reply.timestamp === "number" ? lookup(reply.timestamp) : undefined;
  // Most requests replay nothing: no alignment work for them.
  if (!replies.some((reply) => recordOf(reply) !== undefined)) return undefined;
  const messages = payload.messages as unknown[];
  const signatures = replies.map(replySignature);
  const pairs: { readonly index: number; readonly reply: PiSentReply }[] = [];
  let next = 0;
  for (const [index, message] of messages.entries()) {
    if (!isObject(message) || message.role !== "assistant") continue;
    const found = signatures.indexOf(payloadSignature(message), next);
    if (found === -1) continue;
    pairs.push({ index, reply: replies[found]! });
    next = found + 1;
  }
  let changed = false;
  const sent = [...messages];
  for (const { index, reply } of pairs) {
    const record = recordOf(reply);
    if (record === undefined) continue;
    const message = messages[index] as Record<string, unknown>;
    if (route === "anthropic") {
      // Blocks hold thinking signatures and server tool results of the model that wrote them.
      if (record.blocks === undefined || reply.provider !== "anthropic" || reply.model !== modelId)
        continue;
      sent[index] = { ...message, content: structuredClone(record.blocks) };
      changed = true;
      continue;
    }
    if (record.sources.length === 0) continue;
    const note = { type: "text", text: piWebSearchSourcesNote(record.sources) };
    const content = message.content;
    // In a Messages content array the note goes before the first `tool_use`, which must end the
    // message; Chat Completions keeps its calls in `tool_calls`.
    const toolUse = Array.isArray(content)
      ? content.findIndex((part) => isObject(part) && part.type === "tool_use")
      : -1;
    sent[index] = {
      ...message,
      content:
        typeof content === "string" && content.length > 0
          ? `${content}\n\n${note.text}`
          : Array.isArray(content)
            ? toolUse === -1
              ? [...content, note]
              : [...content.slice(0, toolUse), note, ...content.slice(toolUse)]
            : note.text,
    };
    changed = true;
  }
  return changed ? { ...payload, messages: sent } : undefined;
}
