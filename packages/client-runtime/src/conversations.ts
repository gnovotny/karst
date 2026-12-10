import type { Element as SolidElement } from "solid-js";
import type { ProgramsRefusal, RunQuestion } from "./programs/provider.js";

/**
 * Application conversations, `karst/chat`'s contract: the release export re-exports this module,
 * and `@karst/chat`'s implementation (`conversations.tsx`) serves it. `conversations` delegates at call time to the implementation the browser's
 * `karst/chat` module installs on `globalThis[Symbol.for("karst.conversations.v1")]` when it
 * loads. A server render (the `node` variant installs nothing) and a page without that module have
 * none: `open` and `list` reject with KST_CONVERSATION_API_OUTSIDE_BROWSER.
 */

/**
 * An application chat's route: the agent only, the classifier with the agent for what it cannot do
 * (the agent alone when the classifier provider has no credential), or the classifier only.
 */
export type ConversationRoute = "agent" | "classifier-then-agent" | "classifier-only";

/**
 * `name` reopens or creates the named chat (1..128 UTF-8 bytes, project-wide); `id` reopens a
 * listed one; neither creates an unnamed chat. `route`, `instructions` (at most 8 KiB UTF-8) and
 * `policy` apply from the next turn. A given `route` fixes the chat's route; an omitted one clears it,
 * and the chat follows its Helm override, then the project route. Omitted instructions keep the
 * stored ones. `policy: "reduced"` opens the chat with the reduced preset (an application-user chat
 * without project history, dependency or program-profile tools); an omitted `policy` clears a stored
 * one, and the chat takes the default (development) policy.
 */
export interface OpenConversationOptions {
  readonly name?: string;
  readonly id?: string;
  readonly route?: ConversationRoute;
  readonly instructions?: string;
  readonly policy?: ConversationPolicy;
}

/** A conversation policy an application can ask for; the default is the standard policy. */
export type ConversationPolicy = "reduced";

/** One question of an agent's `ask_questions` call, as the agent asked it. */
export interface ConversationChoicesQuestion {
  readonly question: string;
  readonly why?: string;
  readonly options?: readonly {
    readonly label: string;
    readonly description?: string;
    readonly recommended?: boolean;
  }[];
  readonly allow_multiple?: boolean;
  /** Absent allows custom text. */
  readonly allow_custom?: boolean;
}

/** One application chat as `conversations.list()` returns it. */
export interface ConversationSummary {
  readonly id: string;
  readonly name?: string;
  /** The first user message, shortened; empty before one. */
  readonly preview: string;
  readonly created: string | null;
  readonly modified: string | null;
  /** A turn is running. */
  readonly running: boolean;
}

/**
 * A conversation's reactive state (a Solid store built from the shared Helm reducer).
 * `messages` and `notices` are the reducer's transcript rows; `<Chat>` and `<CompactChat>` render
 * them.
 */
export interface ConversationState {
  /** Undefined until the conversation exists. */
  readonly id: string | undefined;
  readonly name?: string;
  readonly messages: readonly { readonly key: string; readonly role: string }[];
  /** A Pi or classifier turn is running. */
  readonly running: boolean;
  /** Pi's steering and follow-up queues, and the host queue of sends that wait for the running turn. */
  readonly queue: {
    readonly steering: readonly string[];
    readonly followUp: readonly string[];
    readonly host: readonly string[];
  };
  /**
   * Open questions of this conversation: `program`, an `await_program` form; `choices`, an
   * `ask_questions` question set, always in chat. `<Chat>`, `<CompactChat>` and the page show both.
   */
  readonly questions: readonly ({
    readonly questionId: string;
    readonly toolCallId: string;
    /** The `generate` run that asked; absent for a chat turn's question. */
    readonly runId?: string;
  } & (
    | {
        readonly kind: "program";
        readonly programId: string;
        readonly placement: "chat" | "dialog" | "workspace" | { readonly name: string };
      }
    | {
        readonly kind: "choices";
        readonly questions: readonly ConversationChoicesQuestion[];
        readonly placement: "chat";
      }
  ))[];
  /**
   * The classifier's open question: the newest classifier turn's, or a `generate` run's
   * while that run waits on it. `kind` is its form's kind; `<Chat>`, `<CompactChat>` and the page
   * show the form itself. `runId` names the run that asked.
   */
  readonly classifierQuestion?: {
    readonly turnId: string;
    readonly question: string;
    readonly kind: "pick" | "confirm" | "input";
    readonly runId?: string;
  };
  readonly notices: readonly { readonly kind: string }[];
  /** Live programs this conversation created. */
  readonly programs: readonly string[];
  /**
   * The route the chat follows (fixed or from the project) and the route of the current or latest
   * turn; null while unknown. `fixed`: `open({ route })` set it, so no override applies.
   */
  readonly route: {
    readonly requested: ConversationRoute | null;
    readonly effective: "agent" | "classifier" | null;
    readonly fixed?: true;
  };
}

/**
 * One conversation. Each `open` returns a new object; objects for one id share a subscription. A
 * mount handle's `conversation` follows the mount's program, so its `id` changes when the mount
 * gets or switches program.
 */
export interface Conversation {
  /** Undefined until the conversation exists. */
  readonly id: string | undefined;
  readonly name?: string;
  readonly state: ConversationState;
  /**
   * Runs `text` as a routed turn now when idle. While a turn runs, `whileRunning` decides:
   * `"queue"` (the default) waits in the host queue and runs as its own routed turn; `"steer"` and
   * `"follow-up"` enter Pi's steering and follow-up queues and skip classifier routing while Pi
   * runs a chat turn, and otherwise (a classifier turn, a program's generation run) wait in the
   * host queue as `"queue"` does. The service decides when the message arrives. `queued` is true
   * when the message waits in either queue and false when it started a turn. Any other
   * `whileRunning` is a `TypeError`. A mount handle's
   * chat before its first program runs `generate(text)`, where `whileRunning` does not apply.
   * Refusals are data.
   */
  send(
    text: string,
    options?: { readonly whileRunning?: "queue" | "steer" | "follow-up" },
  ): Promise<{ readonly ok: true; readonly queued: boolean } | ProgramsRefusal>;
  /** Aborts the running turn and clears every queue. Refusals are data. */
  cancel(): Promise<{ readonly ok: true } | ProgramsRefusal>;
  /** Stops following the conversation: `state` no longer updates. Idempotent. */
  close(): void;
}

/**
 * What a `<Program>` mount gives the implementation for its handle's `conversation`.
 * Read without tracking; the implementation never writes reactive state from these calls.
 */
export interface ProgramConversationSource {
  /**
   * The mount's current program. Fixed for an `id` mount. A named mount answers null when its name
   * has no program and undefined while it does not know yet (before hydration ended, after a
   * remount until the name resolved).
   */
  programId(): string | null | undefined;
  /** Runs `listener` after each change of `programId()`. Returns the unsubscribe. */
  onProgramChange(listener: () => void): () => void;
  /**
   * The handle's `generate(text)`: the mount's site context and default persistence, as an
   * interactive run whose questions show in this conversation;
   * it starts no `followRun`, since the conversation already follows its program. `joined`: the
   * create joined a concurrent one of the same name and `text` was not run.
   */
  generate(text: string): Promise<
    | {
        readonly ok: true;
        readonly programId: string;
        readonly runId: string;
        readonly joined?: true;
      }
    | ProgramsRefusal
  >;
}

/**
 * What a `RunQuestion`'s `<Program question>` mounts (`questionMount`): a `program`
 * question's form program, or a `classifier` question's form, which the implementation renders because
 * the runtime mount does not know the classifier's records.
 */
export type RunQuestionMount =
  | {
      readonly kind: "program";
      /** The form program. */
      readonly programId: string;
      /** The form's decoded props plus host-wired `submit` and `cancel`. */
      readonly props: Readonly<Record<string, unknown>>;
      /** The form mount's status: a stopped form answers the question `form-failed`. */
      readonly status: (status: {
        readonly phase: string;
        readonly error:
          | readonly {
              readonly code: string;
              readonly fault: "user" | "system";
              readonly message?: string;
              readonly repair: {
                readonly id: string;
                readonly params?: Readonly<Record<string, unknown>>;
              };
            }[]
          | null;
      }) => void;
      /** Reactive: the question closed (answered here or elsewhere, cancelled, its run or follow ended). */
      readonly closed: () => boolean;
      /** Reactive: why this copy's last cancel or report failed; null otherwise. */
      readonly error: () => string | null;
    }
  | {
      readonly kind: "classifier";
      /**
       * Renders the question and its form under the caller's owner; the form answers with
       * `classifier_answer` and shows its own refusals. It attaches no chat edits.
       */
      readonly render: () => SolidElement;
      /** Reactive: the run no longer waits on the question (answered, cancelled, run or follow ended). */
      readonly closed: () => boolean;
    };

/**
 * What `karst/chat` installs (revision 3: classifier questions as forms;
 * revision 2 added run questions). Not part of the public export
 * list. Older revisions are ignored: `handle.generate` with `onAsk` or `interactive` refuses
 * KST_CONVERSATION_API_OUTSIDE_BROWSER there. The chat parts render from the installing module itself, so the contract
 * carries no component.
 */
export interface ConversationsImplementationV1 {
  readonly revision: 3;
  readonly conversations: {
    /** Validates synchronously (a `TypeError`), then resolves or rejects with a coded refusal. */
    open(options: OpenConversationOptions): Promise<Conversation>;
    list(): Promise<readonly ConversationSummary[]>;
  };
  /**
   * A mount handle's `conversation`. Creating it allocates no Solid owner, so a handle read while
   * the document hydrates shifts no hydration id; it subscribes when its `state` is first read.
   */
  programConversation(source: ProgramConversationSource): Conversation;
  /**
   * Follows `programId`'s conversation until run `runId` settles and holds a page-host
   * claim on it, so this page shows the run's questions. With `onAsk`, delivers each open `chat` or
   * `dialog` question tagged `runId`, and the classifier's question while the conversation's `classifierWaiting`
   * names `runId` and its record, once per question id or record turn id
   * (snapshots and reconnects included) as a `RunQuestion`, and holds an `application` claim on
   * those questions so no transcript or page host shows them. The returned `release` ends the
   * follow early; it is idempotent.
   */
  followRun(request: {
    readonly programId: string;
    readonly runId: string;
    readonly onAsk?: (ask: RunQuestion) => void;
  }): () => void;
  /** The mount of a `RunQuestion` this implementation issued; anything else is a `TypeError`. */
  questionMount(ask: RunQuestion): RunQuestionMount;
}

export const CONVERSATIONS_IMPLEMENTATION = Symbol.for("karst.conversations.v1");

/** The installed implementation, looked up at call time, or null. */
export function selectedConversations(): ConversationsImplementationV1 | null {
  const candidate = (globalThis as Record<PropertyKey, unknown>)[CONVERSATIONS_IMPLEMENTATION];
  return candidate !== null &&
    typeof candidate === "object" &&
    (candidate as { revision?: unknown }).revision === 3
    ? (candidate as ConversationsImplementationV1)
    : null;
}

/** Name and instruction bounds of `open`. */
export const CONVERSATION_NAME_MAX_BYTES = 128;
export const CONVERSATION_INSTRUCTIONS_MAX_BYTES = 8 * 1024;
const ROUTES: ReadonlySet<unknown> = new Set(["agent", "classifier-then-agent", "classifier-only"]);
const OPTION_KEYS: ReadonlySet<string> = new Set(["name", "id", "route", "instructions", "policy"]);

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/** Throws `TypeError` for arguments `open` can never accept. */
export function validateOpenConversationOptions(options: unknown): OpenConversationOptions {
  if (options === undefined) return {};
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("conversations.open takes an options object");
  }
  const source = options as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (!OPTION_KEYS.has(key))
      throw new TypeError(`conversations.open does not take ${JSON.stringify(key)}`);
  }
  const { name, id, route, instructions, policy } = source;
  if (name !== undefined && id !== undefined)
    throw new TypeError("conversations.open takes a name or an id, not both");
  if (
    name !== undefined &&
    (typeof name !== "string" || name.length === 0 || utf8Bytes(name) > CONVERSATION_NAME_MAX_BYTES)
  ) {
    throw new TypeError(
      `conversations.open needs a name of 1..${String(CONVERSATION_NAME_MAX_BYTES)} UTF-8 bytes`,
    );
  }
  if (id !== undefined && (typeof id !== "string" || id.trim().length === 0)) {
    throw new TypeError("conversations.open needs a non-empty id");
  }
  if (route !== undefined && !ROUTES.has(route)) {
    throw new TypeError(
      'conversations.open needs route "agent", "classifier-then-agent" or "classifier-only"',
    );
  }
  if (
    instructions !== undefined &&
    (typeof instructions !== "string" ||
      utf8Bytes(instructions) > CONVERSATION_INSTRUCTIONS_MAX_BYTES)
  ) {
    throw new TypeError(
      `conversations.open needs instructions of at most ${String(CONVERSATION_INSTRUCTIONS_MAX_BYTES)} UTF-8 bytes`,
    );
  }
  if (policy !== undefined && policy !== "reduced") {
    throw new TypeError('conversations.open needs policy "reduced"');
  }
  return source as OpenConversationOptions;
}

/**
 * KST_CONVERSATION_API_OUTSIDE_BROWSER: the conversation API ran where it cannot: no implementation is installed (server
 * rendering), or the page is no Karst project page (an exported app).
 */
export function conversationsUnavailable(): ProgramsRefusal {
  const message =
    "KST_CONVERSATION_API_OUTSIDE_BROWSER: conversations are available only in the browser; open them from client-only code such as onSettled";
  return Object.freeze({
    ok: false as const,
    code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
    reason: "open-conversation-on-client",
    message,
    diagnostic: Object.freeze({
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
      fault: "user" as const,
      message,
      repair: Object.freeze({ id: "open-conversation-on-client", params: Object.freeze({}) }),
    }),
  });
}

export const conversations: {
  open(options?: OpenConversationOptions): Promise<Conversation>;
  list(): Promise<readonly ConversationSummary[]>;
} = Object.freeze({
  open(options?: OpenConversationOptions): Promise<Conversation> {
    const owned = validateOpenConversationOptions(options);
    const implementation = selectedConversations();
    return implementation === null
      ? Promise.reject(conversationsUnavailable())
      : implementation.conversations.open(owned);
  },
  list(): Promise<readonly ConversationSummary[]> {
    const implementation = selectedConversations();
    return implementation === null
      ? Promise.reject(conversationsUnavailable())
      : implementation.conversations.list();
  },
});
