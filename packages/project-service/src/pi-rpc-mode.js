// A copy of `@earendil-works/pi-coding-agent` 1.7.0 (`PINNED_PI_VERSION`)
// `dist/modes/rpc/rpc-mode.js`, with `dist/modes/json-event.js`, the JSONL reader and serializer of
// `dist/modes/rpc/jsonl.js`, and the `theme` proxy of `dist/modes/interactive/theme/theme.js`. The
// native Pi Worker (`pi-worker.ts`) runs one loop per conversation in one thread, so the process
// bindings are parameters (`bindings`):
//
// - `process.stdin` is `bindings.input`, a stream of the conversation's command lines;
// - the stdout takeover (`output-guard.js`) is gone: a record goes to `bindings.output` as one
//   serialized line, and the backpressure waits on stdout are gone with it;
// - `process.exit(code)` is `bindings.end(code)`;
// - the process signal handlers and `killTrackedDetachedChildren` are gone: `bindings.terminate`
//   aborting is the SIGTERM path (`shutdown(143, "SIGTERM")`). Aborting it while a shutdown runs
//   ends the loop at once with 143, as Pi 1.5.0's SIGTERM did; since 1.6.0 Pi lets one signal during
//   a shutdown pass and exits only on a second, which an AbortSignal cannot carry;
// - the diagnostics Pi writes to stderr after a session replacement are not taken: the service
//   discards Pi's stderr;
// - `theme` reads the instance Pi's exported `initTheme` installs, as Pi's own proxy does;
// - `crypto` is the global Web Crypto, not an import of `node:crypto`;
// - `get_tree` and `get_entries` answer each entry trimmed to what Helm reads of them (`replyEntry`):
//   its envelope, a message's role and timestamp, the text Helm's preview reads, a `karst-revision`
//   record's revision id, a `karst-web-search` record's reply and source URLs and titles, and each
//   image block as a stub, so a long conversation's reply stays
//   under Helm's 32 MiB line and the conversation image cap can still count its images;
// - the `get_messages` reply and the `agent_end` event write each image block's base64 `data` as ""
//   (`serializeTrimmedJsonLine`), so a conversation's images never make one line of them.
//   An image stub, in all four, is `{ type: "image", mimeType, data: "", dataLength }`, `dataLength`
//   being the base64 length. Every stored image block becomes a stub in the first two; in the last
//   two an image block whose `data` is already empty passes unchanged (Pi never stores one), so a
//   stub keeps its `dataLength`. Neither change touches Pi's live messages and entries, which the next
//   model call, compaction and tree navigation read, nor the session file. Every other record, a
//   user message's `message_end` included, carries its images whole;
// - `get_messages` puts back the failed or stopped replies `karst_retry` took out of model context
//   (`shownMessages`), so a reloaded transcript shows each such retry's line;
// - `karst_retry`, Karst's own command, is new: it re-runs a settled run's failed or stopped last
//   request without a new user message, through Pi's public API only, as Helm asks after it switched
//   an exhausted Karst key, or with `by: "person"` when a person pressed Retry or Continue.
//
// It imports nothing from Pi, so the same file can run against Pi's browser bundle.
// `test/pi-rpc-mode-source.test.ts` fails when a Pi bump changes any of the four copied files.

import { StringDecoder } from "node:string_decoder";

// --- dist/modes/interactive/theme/theme.js: the global theme instance -------------------------
// Use globalThis to share theme across module loaders (node + jiti in dev mode)
const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
// Export theme as a getter that reads from globalThis
// This ensures all module instances (node, jiti) see the same theme
const theme = new Proxy(
  {},
  {
    get(_target, prop) {
      const t = globalThis[THEME_KEY];
      if (!t) throw new Error("Theme not initialized. Call initTheme() first.");
      return t[prop];
    },
  },
);

// --- dist/modes/json-event.js -----------------------------------------------------------------
function toJsonAssistantMessageEvent(event) {
  if (event.type === "toolcall_start") {
    const toolCall = event.partial.content[event.contentIndex];
    if (toolCall?.type !== "toolCall") {
      throw new Error(`toolcall_start content at index ${event.contentIndex} is not a tool call`);
    }
    const { partial: _partial, ...deltaEvent } = event;
    return { ...deltaEvent, id: toolCall.id, toolName: toolCall.name };
  }
  if (!("partial" in event)) {
    return event;
  }
  const { partial: _partial, ...deltaEvent } = event;
  return deltaEvent;
}
function toJsonEvent(event) {
  if (event.type !== "message_update") {
    return event;
  }
  if (event.message.role !== "assistant") {
    throw new Error("message_update message is not an assistant message");
  }
  return {
    type: "message_update",
    usage: event.message.usage,
    assistantMessageEvent: toJsonAssistantMessageEvent(event.assistantMessageEvent),
  };
}

// --- dist/modes/rpc/jsonl.js ------------------------------------------------------------------
/**
 * Serialize a single strict JSONL record.
 *
 * Framing is LF-only. Payload strings may contain other Unicode separators such as
 * U+2028 and U+2029. Clients must split records on `\n` only.
 */
function serializeJsonLine(value) {
  return `${JSON.stringify(value)}\n`;
}

/**
 * Attach an LF-only JSONL reader to a stream.
 *
 * This intentionally does not use Node readline. Readline splits on additional
 * Unicode separators that are valid inside JSON strings and therefore does not
 * implement strict JSONL framing.
 */
function attachJsonlLineReader(stream, onLine) {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  const emitLine = (line) => {
    onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
  };
  const onData = (chunk) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    // Only the new text is scanned, so a long line arriving in many chunks is not rescanned per chunk.
    let start = 0;
    for (
      let newlineIndex = text.indexOf("\n");
      newlineIndex !== -1;
      newlineIndex = text.indexOf("\n", start)
    ) {
      const line = buffer + text.slice(start, newlineIndex);
      buffer = "";
      start = newlineIndex + 1;
      emitLine(line);
    }
    buffer += text.slice(start);
  };
  const onEnd = () => {
    const line = buffer + decoder.end();
    buffer = "";
    if (line.length > 0) emitLine(line);
  };
  stream.on("data", onData);
  stream.on("end", onEnd);
  return () => {
    stream.off("data", onData);
    stream.off("end", onEnd);
  };
}

// --- Karst: replies without image bytes or unread entry bodies ----------------------------------

function isImageWithData(block) {
  return (
    block !== null &&
    typeof block === "object" &&
    block.type === "image" &&
    typeof block.data === "string" &&
    block.data.length > 0
  );
}

/** An image block as a reply carries it: no bytes, their base64 length beside its type. A stub
 * (empty `data`) is not an image with data, so it is never stubbed again to `dataLength: 0`. */
function imageStub(block) {
  return { type: "image", mimeType: block.mimeType, data: "", dataLength: block.data.length };
}

/** The records serialized by `serializeTrimmedJsonLine`: replies by command, events by type. */
const TRIMMED_REPLIES = new Set(["get_messages"]);
const TRIMMED_EVENTS = new Set(["agent_end"]);

/**
 * The replacer: a `content` array holding an image block is replaced, during serialization only,
 * by a copy whose image blocks are stubs (`imageStub`). Message and custom-message content is the
 * only place Pi keeps an image block.
 */
function withoutImageData(key, value) {
  if (key !== "content" || !Array.isArray(value) || !value.some(isImageWithData)) return value;
  return value.map((block) => (isImageWithData(block) ? imageStub(block) : block));
}

/** `serializeJsonLine` with every content image block's `data` left out (`withoutImageData`). */
function serializeTrimmedJsonLine(value) {
  return `${JSON.stringify(value, withoutImageData)}\n`;
}

// `get_tree` and `get_entries`: Pi answers both with every session entry in full: page records (up
// to 512 KiB each), tool output and arguments, thinking, images, abandoned branches and compacted
// messages. Helm reads only an entry's envelope, a message's role and timestamp, a preview (a user
// message's text without its host blocks, else the first 512 characters: `projectPiEntry` in
// `@karst/chat/protocol`), and the conversation image cap's image count and base64 length
// (`treeImageTotals` in `helm-conversation-images.ts`). A trimmed entry keeps exactly that, so an
// entry other than a user message holds at most about 1,000 characters of text and its image stubs
// besides its envelope, and a user message keeps its text, which the command body bound caps, and
// its image stubs. A user message's content is text and image parts only, so each keeps its content
// index. The session file and Pi's live entries are unchanged.

/** The characters of a non-user entry's text Helm's preview reads. */
const PREVIEW_MAX_CHARS = 512;

/**
 * The text and image parts of `content`, images as stubs (`imageStub`); text parts while their
 * space-joined length is under `max`, each cut to `max`, so the joined text's first `max`
 * characters are unchanged. Every image part is kept wherever it sits, in order.
 */
function replyContent(content, max) {
  if (typeof content === "string") return content.slice(0, max);
  if (!Array.isArray(content)) return undefined;
  const parts = [];
  let joined = -1;
  for (const part of content) {
    if (
      part !== null &&
      typeof part === "object" &&
      part.type === "image" &&
      typeof part.data === "string"
    ) {
      // From the session's own entries, never a stub: an empty image keeps its place.
      parts.push(imageStub(part));
    } else if (
      joined < max &&
      part !== null &&
      typeof part === "object" &&
      part.type === "text" &&
      typeof part.text === "string"
    ) {
      const text = part.text.slice(0, max);
      parts.push({ type: "text", text });
      joined += 1 + text.length;
    }
  }
  return parts;
}

/** A session entry as a `get_tree` or `get_entries` reply carries it. */
function replyEntry(entry) {
  const kept = {
    type: entry.type,
    id: entry.id,
    parentId: entry.parentId,
    timestamp: entry.timestamp,
    customType: entry.customType,
  };
  const message = entry.message;
  if (entry.type === "message" && message !== undefined) {
    kept.message =
      message !== null && typeof message === "object"
        ? {
            role: message.role,
            timestamp: message.timestamp,
            content: replyContent(
              message.content,
              message.role === "user" ? Number.POSITIVE_INFINITY : PREVIEW_MAX_CHARS,
            ),
          }
        : message;
  } else if (entry.type === "custom_message") {
    kept.content = replyContent(entry.content, PREVIEW_MAX_CHARS);
  } else if (typeof entry.summary === "string") {
    kept.summary = entry.summary.slice(0, PREVIEW_MAX_CHARS);
  } else if (entry.type === "custom" && entry.customType === "karst-revision") {
    // The revision Rewind and Fork restore (`REVISION_RECORD_TYPE`, `@karst/chat/protocol`), which
    // the projection checks.
    const id = entry.data?.acceptedRevisionId;
    if (typeof id === "string" && id.length <= 256) kept.data = { acceptedRevisionId: id };
  } else if (entry.type === "custom" && entry.customType === "karst-web-search") {
    // A web search record's reply and its first 20 sources' URL and title, the Sources row
    // (`webSearchRecord`, `@karst/chat/protocol`), at the bounds the extension writes; never its
    // quoted text or content blocks.
    const data = entry.data;
    if (
      data !== null &&
      typeof data === "object" &&
      typeof data.v === "number" &&
      typeof data.reply === "number" &&
      Array.isArray(data.sources)
    ) {
      const sources = [];
      for (const source of data.sources) {
        if (sources.length === 20) break;
        const url = source?.url;
        if (typeof url !== "string" || url.length > 2_048) continue;
        const title = source.title;
        sources.push(typeof title === "string" ? { url, title: title.slice(0, 300) } : { url });
      }
      kept.data = { v: data.v, reply: data.reply, sources };
    }
  }
  return kept;
}

/** Pi's tree with each entry trimmed; iterative, as a long conversation is a deep chain. */
function replyTree(roots) {
  const tree = [];
  const pending = [{ nodes: roots, into: tree }];
  for (let work = pending.pop(); work !== undefined; work = pending.pop()) {
    for (const node of work.nodes) {
      const children = [];
      work.into.push({ ...node, entry: replyEntry(node.entry), children });
      pending.push({ nodes: node.children, into: children });
    }
  }
  return tree;
}

// --- dist/modes/rpc/rpc-mode.js ---------------------------------------------------------------
/**
 * RPC mode: Headless operation with JSON stdin/stdout protocol.
 *
 * Used for embedding the agent in other applications.
 * Receives commands as JSON on stdin, outputs events and responses as JSON on stdout.
 *
 * Protocol:
 * - Commands: JSON objects with `type` field, optional `id` for correlation
 * - Responses: JSON objects with `type: "response"`, `command`, `success`, and optional `data`/`error`
 * - Events: AgentSessionEvent objects streamed as they occur
 * - Extension UI: Extension UI requests are emitted, client responds with extension_ui_response
 */
/** The hidden custom message that starts `karst_retry`'s run: empty, so no request carries it. */
export const KARST_RETRY_CUSTOM_TYPE = "karst-key-retry";
/** The same record for a person's Retry (`karst_retry` with `by: "person"`). */
export const KARST_PERSON_RETRY_CUSTOM_TYPE = "karst-retry";

/**
 * The session entry of an idle session's failed last request: the branch's last message entry
 * (custom messages are entries of their own: Karst's extension appends a hidden `karst-turn-end`
 * record at each settle, a retry its own record) is an assistant message that failed or was
 * stopped (a Stop while a tool ran ends the run with an aborted reply after the tool's result, so
 * the re-run continues from that result). Read from the
 * branch, not model context: a retry whose re-run never replied (Pi exited, or the run did not
 * start) has already dropped the failure from context, and it re-runs the same. Undefined when the
 * session runs, or any other message follows.
 */
function failedRequestEntry(session) {
  if (!session.isIdle) return undefined;
  const entry = session.sessionManager
    .getBranch()
    .findLast((candidate) => candidate.type === "message");
  return entry?.message.role === "assistant" &&
    (entry.message.stopReason === "error" || entry.message.stopReason === "aborted")
    ? entry
    : undefined;
}

/** Messages that end the look for a retry's record after a reply it took out of context. */
const CONVERSATION_ROLES = new Set(["user", "assistant", "toolResult"]);

/**
 * The messages a transcript shows for a session's `projection` (Pi's `buildSessionProjection`):
 * its context, with each failed or stopped reply that `karst_retry` took out of it (a Karst key's
 * re-run, a person's Retry or Continue: its record comes before any later prompt, reply or tool
 * result) back where it was, as the live events showed it, so a reloaded transcript reads the
 * retry's line from the reply before the record. Pi's own retries stay out: their attempt counts came only with
 * the live events. With nothing to put back, `context` itself. `get_messages` answers it while Pi
 * is idle; the service's read of a stored conversation answers it too.
 */
export function shownMessages(projection, context) {
  const entries = projection.entries;
  const retried = (index) => {
    for (let at = index + 1; at < entries.length; at += 1) {
      const { sourceEntry, messages } = entries[at];
      // A later prompt, reply or tool result, also one out of context (a retry of Pi's own), ends
      // the look; a system prompt update or a summary before the record does not.
      if (sourceEntry.type === "message" && CONVERSATION_ROLES.has(sourceEntry.message.role))
        return false;
      if (
        messages.some(
          (message) =>
            message.customType === KARST_RETRY_CUSTOM_TYPE ||
            message.customType === KARST_PERSON_RETRY_CUSTOM_TYPE,
        )
      )
        return true;
    }
    return false;
  };
  const shown = (entry, index) =>
    entry.messages.length === 0 &&
    entry.sourceEntry.type === "message" &&
    entry.sourceEntry.message.role === "assistant" &&
    (entry.sourceEntry.message.stopReason === "error" ||
      entry.sourceEntry.message.stopReason === "aborted") &&
    retried(index);
  if (!entries.some(shown)) return context;
  return entries.flatMap((entry, index) =>
    shown(entry, index) ? [entry.sourceEntry.message] : entry.messages,
  );
}

/**
 * Run in RPC mode.
 * Listens for JSON commands on `bindings.input`, outputs events and responses to `bindings.output`.
 */
export async function runRpcMode(runtimeHost, bindings) {
  let session = runtimeHost.session;
  let unsubscribe;
  const output = (obj) => {
    const trimmed =
      obj.type === "response" ? TRIMMED_REPLIES.has(obj.command) : TRIMMED_EVENTS.has(obj.type);
    bindings.output(trimmed ? serializeTrimmedJsonLine(obj) : serializeJsonLine(obj));
  };
  const success = (id, command, data) => {
    if (data === undefined) {
      return { id, type: "response", command, success: true };
    }
    return { id, type: "response", command, success: true, data };
  };
  const error = (id, command, message) => {
    return { id, type: "response", command, success: false, error: message };
  };
  // Pending extension UI requests waiting for response
  const pendingExtensionRequests = new Map();
  // Extension shutdown requests (ctx.shutdown()) wait until input is attached, no command is
  // being handled, and the session is idle. See checkShutdownRequested().
  let shutdownRequested = false;
  let shuttingDown = false;
  let inputReady = false;
  let activeCommands = 0;
  /** Helper for dialog methods with signal/timeout support */
  function createDialogPromise(opts, defaultValue, request, parseResponse) {
    if (opts?.signal?.aborted) return Promise.resolve(defaultValue);
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      let timeoutId;
      const cleanup = () => {
        if (timeoutId) clearTimeout(timeoutId);
        opts?.signal?.removeEventListener("abort", onAbort);
        pendingExtensionRequests.delete(id);
      };
      const onAbort = () => {
        cleanup();
        resolve(defaultValue);
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });
      if (opts?.timeout) {
        timeoutId = setTimeout(() => {
          cleanup();
          resolve(defaultValue);
        }, opts.timeout);
      }
      pendingExtensionRequests.set(id, {
        resolve: (response) => {
          cleanup();
          resolve(parseResponse(response));
        },
        reject,
      });
      output({ type: "extension_ui_request", id, ...request });
    });
  }
  /**
   * Create an extension UI context that uses the RPC protocol.
   */
  const createExtensionUIContext = () => ({
    select: (title, options, opts) =>
      createDialogPromise(
        opts,
        undefined,
        { method: "select", title, options, timeout: opts?.timeout },
        (r) => ("cancelled" in r && r.cancelled ? undefined : "value" in r ? r.value : undefined),
      ),
    confirm: (title, message, opts) =>
      createDialogPromise(
        opts,
        false,
        { method: "confirm", title, message, timeout: opts?.timeout },
        (r) => ("cancelled" in r && r.cancelled ? false : "confirmed" in r ? r.confirmed : false),
      ),
    input: (title, placeholder, opts) =>
      createDialogPromise(
        opts,
        undefined,
        { method: "input", title, placeholder, timeout: opts?.timeout },
        (r) => ("cancelled" in r && r.cancelled ? undefined : "value" in r ? r.value : undefined),
      ),
    notify(message, type) {
      // Fire and forget - no response needed
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "notify",
        message,
        notifyType: type,
      });
    },
    onTerminalInput() {
      // Raw terminal input not supported in RPC mode
      return () => {};
    },
    setStatus(key, text) {
      // Fire and forget - no response needed
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "setStatus",
        statusKey: key,
        statusText: text,
      });
    },
    setWorkingMessage(_message) {
      // Working message not supported in RPC mode - requires TUI loader access
    },
    setWorkingVisible(_visible) {
      // Working visibility not supported in RPC mode - requires TUI loader access
    },
    setWorkingIndicator(_options) {
      // Working indicator customization not supported in RPC mode - requires TUI loader access
    },
    setHiddenThinkingLabel(_label) {
      // Hidden thinking label not supported in RPC mode - requires TUI message rendering access
    },
    setWidget(key, content, options) {
      // Only support string arrays in RPC mode - factory functions are ignored
      if (content === undefined || Array.isArray(content)) {
        output({
          type: "extension_ui_request",
          id: crypto.randomUUID(),
          method: "setWidget",
          widgetKey: key,
          widgetLines: content,
          widgetPlacement: options?.placement,
        });
      }
      // Component factories are not supported in RPC mode - would need TUI access
    },
    setFooter(_factory) {
      // Custom footer not supported in RPC mode - requires TUI access
    },
    setHeader(_factory) {
      // Custom header not supported in RPC mode - requires TUI access
    },
    setTitle(title) {
      // Fire and forget - host can implement terminal title control
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "setTitle",
        title,
      });
    },
    async custom() {
      // Custom UI not supported in RPC mode
      return undefined;
    },
    pasteToEditor(text) {
      // Paste handling not supported in RPC mode - falls back to setEditorText
      this.setEditorText(text);
    },
    setEditorText(text) {
      // Fire and forget - host can implement editor control
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "set_editor_text",
        text,
      });
    },
    getEditorText() {
      // Synchronous method can't wait for RPC response
      // Host should track editor state locally if needed
      return "";
    },
    async editor(title, prefill) {
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        pendingExtensionRequests.set(id, {
          resolve: (response) => {
            if ("cancelled" in response && response.cancelled) {
              resolve(undefined);
            } else if ("value" in response) {
              resolve(response.value);
            } else {
              resolve(undefined);
            }
          },
          reject,
        });
        output({ type: "extension_ui_request", id, method: "editor", title, prefill });
      });
    },
    addAutocompleteProvider() {
      // Autocomplete provider composition is not supported in RPC mode
    },
    setEditorComponent() {
      // Custom editor components not supported in RPC mode
    },
    getEditorComponent() {
      // Custom editor components not supported in RPC mode
      return undefined;
    },
    get theme() {
      return theme;
    },
    getAllThemes() {
      return [];
    },
    getTheme(_name) {
      return undefined;
    },
    setTheme(_theme) {
      // Theme switching not supported in RPC mode
      return { success: false, error: "Theme switching not supported in RPC mode" };
    },
    getToolsExpanded() {
      // Tool expansion not supported in RPC mode - no TUI
      return false;
    },
    setToolsExpanded(_expanded) {
      // Tool expansion not supported in RPC mode - no TUI
    },
  });
  runtimeHost.setRebindSession(async () => {
    await rebindSession();
  });
  const rebindSession = async () => {
    session = runtimeHost.session;
    // Subscribe before binding so events emitted by session_start handlers (e.g. appended entries) reach the client.
    unsubscribe?.();
    unsubscribe = session.subscribe((event) => {
      output(toJsonEvent(event));
      if (event.type === "agent_settled") {
        checkShutdownRequested();
      }
    });
    await session.bindExtensions({
      uiContext: createExtensionUIContext(),
      mode: "rpc",
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        newSession: async (options) => runtimeHost.newSession(options),
        fork: async (entryId, forkOptions) => {
          const result = await runtimeHost.fork(entryId, forkOptions);
          return { cancelled: result.cancelled };
        },
        navigateTree: async (targetId, options) => {
          const result = await session.navigateTree(targetId, {
            summarize: options?.summarize,
            customInstructions: options?.customInstructions,
            replaceInstructions: options?.replaceInstructions,
            label: options?.label,
          });
          return { cancelled: result.cancelled };
        },
        switchSession: async (sessionPath, options) => {
          return runtimeHost.switchSession(sessionPath, options);
        },
        reload: async () => {
          await session.reload();
        },
      },
      shutdownHandler: () => {
        shutdownRequested = true;
        // An idle session has no command response or agent_settled left to check the flag.
        // Check on the next tick so the requesting handler finishes first.
        setImmediate(checkShutdownRequested);
      },
      onError: (err) => {
        output({
          type: "extension_error",
          extensionPath: err.extensionPath,
          event: err.event,
          error: err.error,
        });
      },
    });
  };
  const registerSignalHandlers = () => {
    const handler = () => {
      if (shuttingDown) {
        bindings.end(143);
        return;
      }
      void shutdown(143, "SIGTERM");
    };
    bindings.terminate.addEventListener("abort", handler, { once: true });
  };
  await rebindSession();
  registerSignalHandlers();
  // Handle a single command
  const handleCommand = async (command) => {
    const id = command.id;
    switch (command.type) {
      // =================================================================
      // Prompting
      // =================================================================
      case "prompt": {
        // Start prompt handling immediately, but emit the authoritative response only after
        // prompt preflight succeeds. Queued and immediately handled prompts also count as success.
        let preflightSucceeded = false;
        // Extension commands run inside prompt(); defer shutdown requests until it settles.
        activeCommands++;
        void session
          .prompt(command.message, {
            images: command.images,
            streamingBehavior: command.streamingBehavior,
            source: "rpc",
            preflightResult: (disposition) => {
              preflightSucceeded = true;
              output(success(id, "prompt", { disposition }));
            },
          })
          .catch((e) => {
            if (!preflightSucceeded) {
              output(error(id, "prompt", e.message));
            }
          })
          .finally(() => {
            activeCommands--;
            checkShutdownRequested();
          });
        return undefined;
      }
      case "steer": {
        const disposition = await session.steer(command.message, command.images, {
          source: "rpc",
        });
        return success(id, "steer", { disposition });
      }
      case "follow_up": {
        const disposition = await session.followUp(command.message, command.images, {
          source: "rpc",
        });
        return success(id, "follow_up", { disposition });
      }
      case "abort": {
        await session.abort();
        return success(id, "abort");
      }
      case "karst_retry": {
        // As Pi's own auto-retry: the failed attempt leaves model context (a context edit; raw
        // history keeps it), then a hidden custom message with no content starts a run through
        // Pi's public `sendCustomMessage`, which runs `before_agent_start` as any run does. The
        // message adds no user turn: an empty user message is dropped by pi-ai's request
        // conversion. Answered once the run started; a failure before is the command's error,
        // one after an `extension_error`.
        const failed = failedRequestEntry(session);
        if (failed === undefined) return error(id, "karst_retry", "No failed request to retry");
        try {
          session.sessionManager.appendContextEdit(failed.id, null);
          session.refreshContext();
        } catch (e) {
          return error(id, "karst_retry", e instanceof Error ? e.message : String(e));
        }
        let started = false;
        const stopWatching = session.subscribe((event) => {
          if (event.type !== "agent_start" || started) return;
          started = true;
          activeCommands++;
          output(success(id, "karst_retry"));
        });
        void session
          .sendCustomMessage(
            {
              customType:
                command.by === "person" ? KARST_PERSON_RETRY_CUSTOM_TYPE : KARST_RETRY_CUSTOM_TYPE,
              content: [],
              display: false,
            },
            { triggerTurn: true },
          )
          .then(
            () => {
              if (!started) output(error(id, "karst_retry", "The retry did not start"));
            },
            (e) => {
              const message = e instanceof Error ? e.message : String(e);
              if (!started) output(error(id, "karst_retry", message));
              else
                output({
                  type: "extension_error",
                  extensionPath: "karst_retry",
                  event: "karst_retry",
                  error: message,
                });
            },
          )
          .finally(() => {
            stopWatching();
            if (!started) return;
            activeCommands--;
            checkShutdownRequested();
          });
        return undefined;
      }
      case "clear_queue": {
        return success(id, "clear_queue", session.clearQueue());
      }
      case "new_session": {
        const options = command.parentSession
          ? { parentSession: command.parentSession }
          : undefined;
        const result = await runtimeHost.newSession(options);
        return success(id, "new_session", result);
      }
      // =================================================================
      // State
      // =================================================================
      case "get_state": {
        const state = {
          model: session.model,
          thinkingLevel: session.thinkingLevel,
          isStreaming: session.isStreaming,
          isCompacting: session.isCompacting,
          steeringMode: session.steeringMode,
          followUpMode: session.followUpMode,
          sessionFile: session.sessionFile,
          sessionId: session.sessionId,
          sessionName: session.sessionName,
          autoCompactionEnabled: session.autoCompactionEnabled,
          messageCount: session.messages.length,
          pendingMessageCount: session.pendingMessageCount,
        };
        return success(id, "get_state", state);
      }
      // =================================================================
      // Model
      // =================================================================
      case "set_model": {
        const models = session.modelRuntime.getAvailableSnapshot();
        const model = models.find(
          (m) => m.provider === command.provider && m.id === command.modelId,
        );
        if (!model) {
          return error(id, "set_model", `Model not found: ${command.provider}/${command.modelId}`);
        }
        await session.setModel(model);
        return success(id, "set_model", model);
      }
      case "cycle_model": {
        const result = await session.cycleModel();
        if (!result) {
          return success(id, "cycle_model", null);
        }
        return success(id, "cycle_model", result);
      }
      case "get_available_models": {
        const models = session.modelRuntime.getAvailableSnapshot();
        return success(id, "get_available_models", { models });
      }
      // =================================================================
      // Thinking
      // =================================================================
      case "set_thinking_level": {
        session.setThinkingLevel(command.level);
        return success(id, "set_thinking_level");
      }
      case "cycle_thinking_level": {
        const level = session.cycleThinkingLevel();
        if (!level) {
          return success(id, "cycle_thinking_level", null);
        }
        return success(id, "cycle_thinking_level", { level });
      }
      case "get_available_thinking_levels": {
        const levels = session.getAvailableThinkingLevels();
        return success(id, "get_available_thinking_levels", { levels });
      }
      // =================================================================
      // Queue Modes
      // =================================================================
      case "set_steering_mode": {
        session.setSteeringMode(command.mode);
        return success(id, "set_steering_mode");
      }
      case "set_follow_up_mode": {
        session.setFollowUpMode(command.mode);
        return success(id, "set_follow_up_mode");
      }
      // =================================================================
      // Compaction
      // =================================================================
      case "compact": {
        const result = await session.compact(command.customInstructions);
        return success(id, "compact", result);
      }
      case "set_auto_compaction": {
        session.setAutoCompactionEnabled(command.enabled);
        return success(id, "set_auto_compaction");
      }
      // =================================================================
      // Retry
      // =================================================================
      case "set_auto_retry": {
        session.setAutoRetryEnabled(command.enabled);
        return success(id, "set_auto_retry");
      }
      case "abort_retry": {
        session.abortRetry();
        return success(id, "abort_retry");
      }
      // =================================================================
      // Bash
      // =================================================================
      case "bash": {
        const eventResult = await session.extensionRunner.emitUserBash({
          type: "user_bash",
          command: command.command,
          excludeFromContext: command.excludeFromContext ?? false,
          cwd: session.sessionManager.getCwd(),
        });
        if (eventResult?.result) {
          session.recordBashResult(command.command, eventResult.result, {
            excludeFromContext: command.excludeFromContext,
          });
          return success(id, "bash", eventResult.result);
        }
        const result = await session.executeBash(command.command, undefined, {
          excludeFromContext: command.excludeFromContext,
          id,
          operations: eventResult?.operations,
        });
        return success(id, "bash", result);
      }
      case "abort_bash": {
        session.abortBash();
        return success(id, "abort_bash");
      }
      // =================================================================
      // Session
      // =================================================================
      case "get_session_stats": {
        const stats = session.getSessionStats();
        return success(id, "get_session_stats", stats);
      }
      case "export_html": {
        const path = await session.exportToHtml(command.outputPath);
        return success(id, "export_html", { path });
      }
      case "switch_session": {
        const result = await runtimeHost.switchSession(command.sessionPath);
        return success(id, "switch_session", result);
      }
      case "fork": {
        const result = await runtimeHost.fork(command.entryId);
        return success(id, "fork", { text: result.selectedText, cancelled: result.cancelled });
      }
      case "clone": {
        const leafId = session.sessionManager.getLeafId();
        if (!leafId) {
          return error(id, "clone", "Cannot clone session: no current entry selected");
        }
        const result = await runtimeHost.fork(leafId, { position: "at" });
        return success(id, "clone", { cancelled: result.cancelled });
      }
      case "get_fork_messages": {
        const messages = session.getUserMessagesForForking();
        return success(id, "get_fork_messages", { messages });
      }
      case "get_entries": {
        const sessionManager = session.sessionManager;
        let entries = sessionManager.getEntries();
        if (command.since !== undefined) {
          const sinceIndex = entries.findIndex((e) => e.id === command.since);
          if (sinceIndex === -1) {
            return error(id, "get_entries", `Entry not found: ${command.since}`);
          }
          entries = entries.slice(sinceIndex + 1);
        }
        return success(id, "get_entries", {
          entries: entries.map(replyEntry),
          leafId: sessionManager.getLeafId(),
        });
      }
      case "get_tree": {
        const sessionManager = session.sessionManager;
        return success(id, "get_tree", {
          tree: replyTree(sessionManager.getTree()),
          leafId: sessionManager.getLeafId(),
        });
      }
      case "get_last_assistant_text": {
        const text = session.getLastAssistantText();
        return success(id, "get_last_assistant_text", { text });
      }
      case "set_session_name": {
        const name = command.name.trim();
        if (!name) {
          return error(id, "set_session_name", "Session name cannot be empty");
        }
        session.setSessionName(name);
        return success(id, "set_session_name");
      }
      // =================================================================
      // Messages
      // =================================================================
      case "get_messages": {
        // While a run goes on, Pi's live context.
        const messages = session.isIdle
          ? shownMessages(session.sessionManager.buildSessionProjection(), session.messages)
          : session.messages;
        return success(id, "get_messages", { messages });
      }
      // =================================================================
      // Commands (available for invocation via prompt)
      // =================================================================
      case "get_commands": {
        const commands = [];
        for (const command of session.extensionRunner.getRegisteredCommands()) {
          commands.push({
            name: command.invocationName,
            description: command.description,
            source: "extension",
            sourceInfo: command.sourceInfo,
          });
        }
        for (const template of session.promptTemplates) {
          commands.push({
            name: template.name,
            description: template.description,
            source: "prompt",
            sourceInfo: template.sourceInfo,
          });
        }
        for (const skill of session.resourceLoader.getSkills().skills) {
          commands.push({
            name: `skill:${skill.name}`,
            description: skill.description,
            source: "skill",
            sourceInfo: skill.sourceInfo,
          });
        }
        return success(id, "get_commands", { commands });
      }
      default: {
        const unknownCommand = command;
        return error(id, unknownCommand.type, `Unknown command: ${unknownCommand.type}`);
      }
    }
  };
  let detachInput = () => {};
  /** Dispose the runtime and exit. Runs once; later calls (input end after a signal) do nothing. */
  async function shutdown(exitCode = 0, _signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    unsubscribe?.();
    await runtimeHost.dispose();
    detachInput();
    bindings.end(exitCode);
  }
  /**
   * Shut down if an extension requested it and nothing still needs the process: input is attached,
   * no command (including a prompt that has not settled) is being handled, and the session is idle.
   * Each of those ending calls this again.
   */
  function checkShutdownRequested() {
    if (!shutdownRequested || shuttingDown || !inputReady || activeCommands > 0 || !session.isIdle)
      return;
    void shutdown();
  }
  const handleInputLine = async (line) => {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (parseError) {
      output(
        error(
          undefined,
          "parse",
          `Failed to parse command: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
        ),
      );
      return;
    }
    // Handle extension UI responses
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "extension_ui_response"
    ) {
      const response = parsed;
      const pending = pendingExtensionRequests.get(response.id);
      if (pending) {
        pendingExtensionRequests.delete(response.id);
        pending.resolve(response);
      }
      return;
    }
    const command = parsed;
    activeCommands++;
    try {
      let response;
      try {
        response = await handleCommand(command);
      } finally {
        activeCommands--;
      }
      if (response) {
        output(response);
      }
      checkShutdownRequested();
    } catch (commandError) {
      output(
        error(
          command.id,
          command.type,
          commandError instanceof Error ? commandError.message : String(commandError),
        ),
      );
    }
  };
  const onInputEnd = () => {
    void shutdown();
  };
  bindings.input.on("end", onInputEnd);
  detachInput = (() => {
    const detachJsonl = attachJsonlLineReader(bindings.input, (line) => {
      void handleInputLine(line);
    });
    return () => {
      detachJsonl();
      bindings.input.off("end", onInputEnd);
    };
  })();
  inputReady = true;
  // Handle a shutdown requested during startup (e.g. from session_start).
  checkShutdownRequested();
  // Keep the conversation alive until it ends
  return new Promise(() => {});
}
