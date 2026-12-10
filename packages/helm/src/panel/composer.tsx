// Helm's composer: chat's composer card (`ChatCardComposer`, which application chats share) over
// the panel's chat controller, with the panel-only pieces through its extension points: editor
// requests, the `@` and `/` picker, the blank-chat startup and prompt recall (Up and Down,
// `@karst/chat/composer-recall`; the open picker keeps the arrows). The card itself offers Retry
// and next-step ideas.
//
// The picker (`@karst/chat/composer-picker`) lists, for `@` after the start or whitespace, the
// page's element picker, the conversation target's files (`source_list` with a folded `match`),
// the served catalog's components (`catalog_components`) and the application's routes (the
// projection's route rows), each ranked and at most 8; a chosen row becomes a chip over `@query`.
// For a leading `/` it lists Pi's commands, and a chosen one replaces the text. Each request
// answers only the query it was asked for (a sequence guard).
//
// Drafts, pending and failed sends live in the page's composer store under the selected
// conversation id (`NEW_CHAT_DRAFT` when none is selected); a held model, the picks and the
// page-context setting are the draft's own typed fields, which chat's composer sends. Helm's other
// per-draft values (the inserted editor request) are the draft's `extra`, validated here on every
// read; a send's record keeps the chat it was sent in. Typing in a selected chat whose Pi is not
// attached starts Pi (`startOnInput`); typing in a blank chat creates its conversation, moves the
// draft to it and starts Pi there. Send joins that create when it is still running.
// Until the selected chat's first snapshot arrives, typing fills its draft but neither starts Pi
// nor sends: its state, and so whether a send steers, is not known yet. Pi starts once it arrives.
//
// Example: with no chat selected, Send creates a chat, moves the new-chat draft to it, and sends it
// once the new chat's context arrived. That startup is page memory: it survives a panel replacement
// within the page and is never replayed after a reload.
//
// A send while History shows an older revision does not send: it returns to the latest, which
// reloads the page (Send reads "Starting…" until then), and the draft comes back with "Back on the
// latest revision. Try again." until a send, Dismiss or edit (`history-view.ts`).
//
// In the collapsed dock with Chat in front, the dock card's composer is folded (`fold`, tabbed dock
// T24): the panel's card and controls with a one-line input. It asks for the card, which unfolds it
// in place, at a caret move or key when `dockComposerUnfolds` says so, and on a change
// `dockComposerChangeUnfolds` names (a typed second line, a new refusal, a record row), so nothing
// it hides goes unseen.

import type { JSX } from "@solidjs/web";
import { Button } from "@karst/catalog";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";

import {
  ChatCardComposer,
  type ChatCardAction,
  type ChatComposerHandle,
  type ChatComposerInputState,
  type ChatSendPrepare,
} from "@karst/chat/chat";
import type { ConversationCreateResult } from "@karst/chat/binding";
import { useChatDraft } from "@karst/chat/chat-draft";
import { useChat, type ChatSendResult } from "@karst/chat/chat-controller";
import type { ChatPicksMarks } from "@karst/chat/chat-picks";
import { nodePick } from "@karst/chat/chat-pick";
import {
  commandSections,
  mentionOptions,
  mentionSections,
  type MentionOption,
  type MentionSection,
} from "@karst/chat/composer-mentions";
import { ComposerPicker, createPickerState } from "@karst/chat/composer-picker";
import {
  chatComposerStore,
  NEW_CHAT_DRAFT,
  withChips,
  withNodePicks,
  type ChatDraftKey,
} from "@karst/chat/composer-store";
import {
  ownHelmCatalogComponentsV1,
  type HelmCommandV1,
  type HelmNextStepV1,
  type JsonValue,
} from "@karst/chat/protocol";
import { isRestoredText, type HelmState } from "@karst/chat/state";
import {
  dockComposerChangeUnfolds,
  dockComposerUnfolds,
  type DockComposerWatch,
} from "./dock-model";
import { DOCK_CHATS_HORN_SIZE } from "./dock-chats-horn";
import type { DockComposerFold } from "./helm-dock";
import { showHelmTab } from "./helm-shell";
import type { HistoryView } from "./history-view";
import type { HelmBinding } from "./use-helm";
import type { ProjectionChannel } from "./projection-channel";
import type { SettingsChannel } from "@karst/chat/settings-channel";

/** Helm's marks on the card's controls, which the panel's journeys select on. */
const actionMarks = (action: ChatCardAction): Readonly<Record<string, string>> => ({
  "data-helm-action": action === "stop" ? "abort" : action,
});

type SourceView = "default" | "accepted" | "draft";
// Disabled, not removed: the control only chose which source list the `@` picker reads, and the
// project default serves that. While off, the control is not rendered and a saved choice is ignored.
const SOURCE_VIEW_CONTROL: boolean = false;

/** Helm's values of one draft (its `extra`). */
interface HelmDraftExtra {
  readonly view: SourceView;
  /** The one active editor request already copied into this draft. */
  readonly insertedEditorIdentity?: string;
}
/** Helm's values of one sent message (its record's `extra`). */
interface HelmRecordExtra {
  readonly conversationId?: string;
  readonly conversationName?: string;
}

/** Helm's marks on chat's picks and chips, which the panel's tests and journeys select on. */
const PICK_MARKS: ChatPicksMarks = {
  pick: (state): Readonly<Record<string, string>> =>
    state === undefined
      ? { "data-helm-context-preview": "" }
      : { "data-helm-context-preview": "", "data-helm-pick-state": state },
  reselect: { "data-helm-action": "reselect-element" },
  detail: { "data-helm-pick-detail": "" },
  stale: { "data-helm-pick-stale": "" },
  hidden: { "data-helm-pick-hidden": "" },
  owner: { "data-helm-pick-owner": "" },
  select: { "data-helm-action": "context-element" },
  reason: { "data-helm-context-unavailable": "" },
};

// The embedded and standalone bundles can both mount the panel in one page. Editor settlements,
// the startup and a blank chat's create are page memory, so a reply to a disposed composer settles
// in the current one and the panel's and the dock's composers create one chat.
const PAGE_EDITOR_SETTLEMENTS = Symbol.for("karst.helm.editor-settlements.v1");
const PAGE_STARTUP = Symbol.for("karst.helm.composer-startup.v1");
const PAGE_CREATE = Symbol.for("karst.helm.composer-create.v1");
const PAGE_SEND = Symbol.for("karst.helm.composer-send.v1");
interface ChatStartup {
  readonly conversationId: string | null;
}
interface StartupMemory {
  value: ChatStartup | undefined;
  readonly listeners: Set<() => void>;
}
/** A send `requestComposerSend` asked for: the first composer showing `key` takes it. */
interface SendRequestMemory {
  value:
    | {
        readonly key: ChatDraftKey;
        readonly landed?: (conversationId: string | null) => void;
      }
    | undefined;
  /** A taken new chat's request that joined a create in flight: told its chat once it answers. */
  landing?: (conversationId: string | null) => void;
  readonly listeners: Set<() => void>;
}
type PageComposerHolder = {
  [PAGE_EDITOR_SETTLEMENTS]?: Set<string>;
  [PAGE_STARTUP]?: StartupMemory;
  [PAGE_CREATE]?: Promise<ConversationCreateResult>;
  [PAGE_SEND]?: SendRequestMemory;
};
function sendRequestMemory(): SendRequestMemory {
  const holder = globalThis as PageComposerHolder;
  return (holder[PAGE_SEND] ??= { value: undefined, listeners: new Set() });
}
function publishSendRequest(next: SendRequestMemory["value"]): void {
  const memory = sendRequestMemory();
  memory.value = next;
  for (const listener of [...memory.listeners]) listener();
}
/**
 * Puts `text` in `key`'s draft in place of its text, picks and attachments, and sends it as Send
 * would from the first composer that shows that draft: a blank chat's is created first, and a chat
 * whose context has not arrived sends once it does (the held-start repair button,
 * `held-start.ts`). `landed` names the chat the send went to once known: `key`, or a new chat's
 * created one (null when its create failed).
 */
export function requestComposerSend(
  key: ChatDraftKey,
  text: string,
  landed?: (conversationId: string | null) => void,
): void {
  chatComposerStore().update(key, (draft) => {
    const { attachments: _attachments, ...rest } = draft;
    return withChips(rest, { text, picks: [] });
  });
  publishSendRequest(landed === undefined ? { key } : { key, landed });
}
/** Drops a send request no composer took (the hold it repairs ended). */
export function withdrawComposerSend(): void {
  sendRequestMemory().landing = undefined;
  publishSendRequest(undefined);
}
/** Tells a request that joined a create in flight where it landed: the created chat, or null. */
function landSendRequest(conversationId: string | null): void {
  const memory = sendRequestMemory();
  const landing = memory.landing;
  memory.landing = undefined;
  landing?.(conversationId);
}
function editorSettlements(): Set<string> {
  const holder = globalThis as PageComposerHolder;
  return (holder[PAGE_EDITOR_SETTLEMENTS] ??= new Set());
}
/** The blank-chat send in progress on this page: creating (`null`), or waiting for the created chat. */
function startupMemory(): StartupMemory {
  const holder = globalThis as PageComposerHolder;
  return (holder[PAGE_STARTUP] ??= { value: undefined, listeners: new Set() });
}
/**
 * The blank chat's create on this page: typing and Send share one attempt, so a chat typing created
 * is the one Send sends in. The attempt is forgotten once it answers.
 */
function createBlankChat(
  create: () => Promise<ConversationCreateResult>,
): Promise<ConversationCreateResult> {
  const holder = globalThis as PageComposerHolder;
  const running = holder[PAGE_CREATE];
  if (running !== undefined) return running;
  const attempt = create().finally(() => {
    if (holder[PAGE_CREATE] === attempt) delete holder[PAGE_CREATE];
  });
  holder[PAGE_CREATE] = attempt;
  return attempt;
}
function publishStartup(next: ChatStartup | undefined): void {
  const memory = startupMemory();
  memory.value = next;
  // The create answered (an id), or the blank chat's send ended without one.
  if (next?.conversationId !== null) landSendRequest(next?.conversationId ?? null);
  for (const listener of [...memory.listeners]) listener();
}
function editorIdentity(token: string | null, id: string): string {
  return JSON.stringify([token, id]);
}

/**
 * Whether an editor request goes straight into the draft: a rewound or forked message's text, into
 * an empty draft. An extension's text, or any text over an unsent draft, waits for Insert.
 */
export function insertsRestoredText(request: { readonly id: string }, draftText: string): boolean {
  return isRestoredText(request) && draftText === "";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const DEFAULT_EXTRA: HelmDraftExtra = Object.freeze({ view: "default" });
// Read once per stored value: typing keeps the draft's `extra`.
const draftExtras = new WeakMap<object, HelmDraftExtra>();
/** A draft's Helm values; a malformed field reads as its default. */
export function helmDraftExtra(value: JsonValue | undefined): HelmDraftExtra {
  if (!isObject(value)) return DEFAULT_EXTRA;
  let known = draftExtras.get(value);
  if (known === undefined) {
    known = Object.freeze({
      view: value.view === "accepted" || value.view === "draft" ? value.view : "default",
      ...(typeof value.insertedEditorIdentity === "string"
        ? { insertedEditorIdentity: value.insertedEditorIdentity }
        : {}),
    });
    draftExtras.set(value, known);
  }
  return known;
}
/** The stored form: defaults left out, none at all for an untouched draft (so it can be dropped). */
export function storedDraftExtra(extra: HelmDraftExtra): JsonValue | undefined {
  const value = {
    ...(extra.view === "default" ? {} : { view: extra.view }),
    ...(extra.insertedEditorIdentity === undefined
      ? {}
      : { insertedEditorIdentity: extra.insertedEditorIdentity }),
  };
  return Object.keys(value).length === 0 ? undefined : (value as unknown as JsonValue);
}
/** A record's Helm values; malformed fields are dropped. */
export function helmRecordExtra(value: JsonValue | undefined): HelmRecordExtra {
  if (!isObject(value)) return {};
  return {
    ...(typeof value.conversationId === "string" ? { conversationId: value.conversationId } : {}),
    ...(typeof value.conversationName === "string"
      ? { conversationName: value.conversationName }
      : {}),
  };
}
/**
 * Whether the conversation's state refuses a send, whatever the draft holds. A terminal agent's
 * attachment does not: the service starts this conversation's child beside it.
 */
export function helmStateRefusesSend(state: HelmState): boolean {
  return !state.contextReady || state.classifierTurn !== null;
}
/** Changes the Helm values of `key`'s draft in the page store. */
function changeDraftExtra(
  key: ChatDraftKey,
  change: (extra: HelmDraftExtra) => HelmDraftExtra,
): void {
  chatComposerStore().update(key, (draft) => {
    const current = helmDraftExtra(draft.extra);
    const next = change(current);
    if (next === current) return draft;
    const { extra: _, ...rest } = draft;
    const stored = storedDraftExtra(next);
    return stored === undefined ? rest : { ...rest, extra: stored };
  });
}

/**
 * "Change tool": puts `text` into `conversationId`'s draft, after any draft already
 * there, so the composer shows it when that conversation is selected (at once when it already
 * is). Nothing is sent.
 */
export function prefillComposerDraft(conversationId: string, text: string): void {
  chatComposerStore().update(conversationId, (draft) => ({
    ...draft,
    text: draft.text.trim() === "" ? text : `${draft.text}\n\n${text}`,
  }));
}
/**
 * "Ask about this": adds `nodes` (`application_read` node ids with
 * their kind and display name) to the composer draft of the conversation `binding` shows
 * (`NEW_CHAT_DRAFT` when none), after its picks, and shows the Chat tab. A node already in the
 * draft stays as it is. Returns how many were not added because a message carries at most
 * `NODE_PICKS_MAX` (chat-pick.ts) nodes; nothing is sent.
 */
export function askAboutNodes(
  binding: Pick<HelmBinding, "conversationId">,
  nodes: readonly { readonly id: string; readonly kind: string; readonly name: string }[],
): number {
  let skipped = 0;
  chatComposerStore().update(binding.conversationId() ?? NEW_CHAT_DRAFT, (draft) => {
    const added = withNodePicks(draft, nodes.map(nodePick));
    skipped = added.skipped;
    return added.draft;
  });
  if (typeof document !== "undefined") showHelmTab(document, "chat");
  return skipped;
}
function dataObject(value: JsonValue | undefined): Record<string, JsonValue> | null {
  return isObject(value) ? value : null;
}
function sourceResult(data: JsonValue | undefined): {
  readonly paths: string[];
  readonly error: string | null;
} {
  const result = dataObject(data);
  const rows = result?.revision === 1 ? result.rows : result?.files;
  if (result?.outcome === "listed" && Array.isArray(rows)) {
    return {
      paths: rows.flatMap((item) =>
        isObject(item) && typeof item.path === "string" ? [item.path] : [],
      ),
      error: null,
    };
  }
  if (result?.outcome === "refused" || result?.outcome === "stale") {
    const diagnostics = Array.isArray(result.diagnostics)
      ? result.diagnostics
      : isObject(result.diagnostics) && Array.isArray(result.diagnostics.items)
        ? result.diagnostics.items
        : [];
    const details = diagnostics.flatMap((item) => {
      if (!isObject(item) || typeof item.code !== "string" || typeof item.message !== "string")
        return [];
      const repair =
        isObject(item.repair) && typeof item.repair.id === "string"
          ? ` Repair: ${item.repair.id}${item.repair.params === undefined ? "" : ` ${JSON.stringify(item.repair.params)}`}`
          : "";
      return [`${item.code}: ${item.message}${repair}`];
    });
    return {
      paths: [],
      error: `${result.outcome}: ${details.join("; ") || "source could not be listed"}`,
    };
  }
  return { paths: [], error: "The source list response is malformed." };
}
/** Pi's commands the `/` list offers: extension, prompt and skill commands, less those Helm owns. */
function commandRows(
  data: JsonValue | undefined,
): { readonly name: string; readonly description?: string }[] {
  const result = dataObject(data);
  if (!Array.isArray(result?.commands)) return [];
  const deferred = new Set([
    "new",
    "resume",
    "fork",
    "login",
    "logout",
    "auth",
    "session",
    "sessions",
    "switch",
  ]);
  return result.commands.flatMap((item) => {
    if (!isObject(item) || typeof item.name !== "string" || deferred.has(item.name)) return [];
    if (item.source !== "extension" && item.source !== "prompt" && item.source !== "skill")
      return [];
    return [
      {
        name: item.name,
        ...(typeof item.description === "string" ? { description: item.description } : {}),
      },
    ];
  });
}

export interface ComposerProps {
  readonly binding: HelmBinding;
  readonly settings?: SettingsChannel | undefined;
  /** A send was accepted: the log follows again (`ChatPanel.tsx:555`). */
  readonly onSent?: (() => void) | undefined;
  /** The application's projection, whose route rows the `@` picker offers; none in the standalone panel. */
  readonly projection?: ProjectionChannel | undefined;
  /** The model picker's Sign in (the dock's card); without it the picker opens Studio's AI tab. */
  readonly onSignIn?: (() => void) | undefined;
  /** The dock card's fold (T24); none in the panel. */
  readonly fold?: DockComposerFold | undefined;
  /** The dock card's chats horn on the card's top edge while unfolded (`dock-chats-horn.tsx`). */
  readonly corner?: (() => JSX.Element) | undefined;
  /** The selected chat takes images and text files (`ConversationControls.attach`). */
  readonly attachments?: boolean | undefined;
  /** Ideas for a chat with no message and none of its own: the starter ideas (`starter-ideas.ts`). */
  readonly ideas?: (() => readonly HelmNextStepV1[] | undefined) | undefined;
  /**
   * History's view (`history-view.ts`): every send first goes through `beforeSend`, which returns
   * History to the latest revision instead of sending while an older one shows. A reason keeps the
   * draft unsent and shows in the control row, as does the line after the return (`returned`).
   * Without it (the standalone panel) a send goes at once.
   */
  readonly history?: Pick<
    HistoryView,
    "status" | "returning" | "beforeSend" | "returned" | "returnedDone"
  > | null;
}

/** What the picker is open for: `@query` (its text range) or a leading `/`. */
export type Popover =
  | { readonly kind: "closed" }
  | {
      readonly kind: "mention";
      readonly start: number;
      readonly end: number;
      readonly query: string;
    }
  | { readonly kind: "command"; readonly query: string };
const CLOSED: Popover = Object.freeze({ kind: "closed" });

/**
 * What the picker opens for in `input`: its `@` query, or a draft that is a lone `/command` with the
 * caret after the `/`. A caret at the start opens neither, so a recalled `/command` (prompt recall
 * puts the caret there) shows as text.
 */
export function composerPopover(input: ChatComposerInputState): Popover {
  if (!input.focused) return CLOSED;
  if (input.mention !== null) return { kind: "mention", ...input.mention };
  const query = commandQuery(input.text);
  return query !== null && input.caret !== null && input.caret > 0
    ? { kind: "command", query }
    : CLOSED;
}

/** The query of a draft that is a lone `/command`, wherever the caret is; null otherwise. */
const commandQuery = (text: string): string | null => /^\/(\S*)$/u.exec(text)?.[1] ?? null;

/**
 * What an Escape dismisses in `input`, so the picker stays closed until it changes: an `@` query
 * and where it starts, or a `/command`'s query. The command's is its text alone, so moving the
 * caret (Home, End) keeps a dismissed `/` picker closed.
 */
export function pickerIdentity(input: ChatComposerInputState): string | null {
  if (input.mention !== null) return `${String(input.mention.start)}:${input.mention.query}`;
  return commandQuery(input.text);
}

/** A source's rows, or why it lists none; while it lists again, the rows it had. */
type Listed<T> =
  | { readonly kind: "idle" }
  | { readonly kind: "busy"; readonly rows?: readonly T[] }
  | { readonly kind: "listed"; readonly rows: readonly T[] }
  | { readonly kind: "failed"; readonly reason: string };
const IDLE = Object.freeze({ kind: "idle" as const });
const BUSY = Object.freeze({ kind: "busy" as const });
const rowsOf = <T,>(listed: Listed<T>): readonly T[] | undefined =>
  "rows" in listed ? listed.rows : undefined;
/** How long the files wait for typing to pause before `source_list` is asked. */
const FILES_DEBOUNCE_MS = 120;

/** Helm's composer: under the panel's `ChatProvider`, over the selected conversation's draft. */
export function Composer(props: ComposerProps): JSX.Element {
  const binding = untrack(() => props.binding);
  // Read once under the owner: a getter prop read in an effect callback would make its memo there.
  const projection = untrack(() => props.projection);
  const history = untrack(() => props.history) ?? undefined;
  /** The chat a draft key names for History's return: null for the new chat's draft. */
  const chatOf = (shown: ChatDraftKey): string | null => (typeof shown === "string" ? shown : null);
  const store = chatComposerStore();
  const key = (): ChatDraftKey => binding.conversationId() ?? NEW_CHAT_DRAFT;
  const draft = useChatDraft(key);
  const extra = createMemo(() => helmDraftExtra(draft().extra));
  const changeExtra = (change: (extra: HelmDraftExtra) => HelmDraftExtra): void =>
    changeDraftExtra(untrack(key), change);
  const [popover, setPopover] = createSignal<Popover>(CLOSED);
  // A popover Escape closed stays closed until its query or place changes.
  let dismissed: string | null = null;
  const [files, setFiles] = createSignal<Listed<string>>(IDLE);
  const [components, setComponents] =
    createSignal<Listed<{ readonly name: string; readonly description: string }>>(IDLE);
  const [routes, setRoutes] =
    createSignal<Listed<{ readonly id: string; readonly name: string }>>(IDLE);
  const [commands, setCommands] =
    createSignal<Listed<{ readonly name: string; readonly description?: string }>>(IDLE);
  const picker = createPickerState();
  const { picks } = useChat("Composer");
  const [contextError, setContextError] = createSignal<string | null>(null);
  // The chat composer leaves send failures to this view (`errors={false}`): a refused or thrown
  // send's text shows in the control row until the next send, its Dismiss or the person's next
  // change of the draft (`onDismissError`).
  const [sendError, setSendError] = createSignal<string | null>(null);
  // The control row shows the context's error, else the send's, else the picks'. Its Dismiss clears
  // the one shown, and one behind it shows next; an edit of the draft clears them all.
  const dismissError = (by: "dismiss" | "edit"): void => {
    const context = untrack(contextError) !== null;
    const sent = untrack(sendError) !== null && (by === "edit" || !context);
    // The return's line is a send error: once seen and cleared it is used up.
    if (sent) history?.returnedDone(chatOf(untrack(key)));
    if (by === "edit" || context) setContextError(null);
    if (sent) setSendError(null);
    if (by === "edit" || (!context && !sent)) picks.clearError();
  };
  // The editor request being settled and how: that button shows `loading`, the other waits disabled.
  const [editorPending, setEditorPending] = createSignal<{ id: string; insert: boolean } | null>(
    null,
  );
  const settling = (id: string, insert: boolean): boolean =>
    editorPending()?.id === id && editorPending()?.insert === insert;
  const startups = startupMemory();
  const [startup, setStartup] = createSignal(startups.value);
  const followStartup = (): void => {
    setStartup(startups.value);
  };
  startups.listeners.add(followStartup);
  onCleanup(() => {
    startups.listeners.delete(followStartup);
  });
  // A send waiting on History's return to the latest shows as a create does ("Starting…").
  const creating = (): boolean => startup() !== undefined || history?.returning() === true;
  const sends = sendRequestMemory();
  const [sendRequest, setSendRequest] = createSignal(sends.value, { ownedWrite: true });
  const followSendRequest = (): void => {
    setSendRequest(sends.value);
  };
  sends.listeners.add(followSendRequest);
  onCleanup(() => {
    sends.listeners.delete(followSendRequest);
  });
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  let composer: ChatComposerHandle | undefined;
  let fileSequence = 0;
  let fileTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(fileTimer));
  let listSequence = 0;
  // The keys the source effects last asked for: an effect runs again whenever a value its key reads
  // changes (a command writes the binding's state at once), and must not ask again for the same key.
  let fileKey: string | undefined;
  let fileBasis: string | undefined;
  let listKey: string | undefined;

  createEffect(
    () =>
      JSON.stringify([
        binding.stateFields.contextToken,
        binding.stateFields.editorRequest?.id ?? null,
      ]),
    (identity) => {
      const [token, id] = JSON.parse(identity) as [string | null, string | null];
      const current = id === null ? null : editorIdentity(token, id);
      for (const pendingId of editorSettlements())
        if (pendingId !== current) editorSettlements().delete(pendingId);
    },
  );
  const sections = (): readonly MentionSection[] => {
    const open = popover();
    if (open.kind === "command") return commandSections(rowsOf(commands()) ?? [], open.query);
    if (open.kind === "closed") return [];
    return mentionSections(
      {
        element: picks.pickUnavailable() === null,
        files: rowsOf(files()),
        components: rowsOf(components()),
        routes: rowsOf(routes()),
        attached: picks.picks(),
      },
      open.query,
    );
  };
  const options = (): readonly MentionOption[] => mentionOptions(sections());
  /**
   * Under a query the element row is first only until the sources list: until then, unless the
   * arrows moved to it, it is not active and a key chooses nothing ("Searching…").
   */
  const searching = (): boolean => {
    const open = popover();
    return (
      open.kind === "mention" &&
      open.query !== "" &&
      [files(), components(), routes()].some((item) => item.kind === "busy") &&
      !picker.keyMove() &&
      options()[picker.active()]?.kind === "element"
    );
  };
  /** In the list's place when it has no rows: a source still listing, then failures, then none. */
  const status = (): string | null => {
    const open = popover();
    const listed = open.kind === "command" ? [commands()] : [files(), components(), routes()];
    if (listed.some((item) => item.kind === "busy")) return "Loading…";
    const failed = listed.flatMap((item) => (item.kind === "failed" ? [item.reason] : []));
    if (failed.length > 0) return failed.join(" ");
    return open.kind === "command" ? "No commands match." : "Nothing matches.";
  };
  /** Why a source lists nothing here, while the others have rows. */
  const notes = (): readonly string[] => {
    if (popover().kind !== "mention" || options().length === 0) return [];
    const reason = picks.pickUnavailable();
    return [
      ...(reason === null ? [] : [`Element on page: ${reason}`]),
      ...[files(), components(), routes()].flatMap((item, index) =>
        item.kind === "failed"
          ? [`${["Files", "Components", "Routes"][index]!}: ${item.reason}`]
          : [],
      ),
    ];
  };
  const close = (): void => {
    setPopover(CLOSED);
  };
  const choose = (option: MentionOption): void => {
    const open = untrack(popover);
    close();
    if (option.kind === "command") {
      const text = `/${option.name} `;
      store.update(untrack(key), (current) => ({ ...current, text }));
      queueMicrotask(() => composer?.focus(text.length));
      return;
    }
    if (open.kind !== "mention") return;
    if (option.kind === "pick") {
      composer?.replace(open.start, open.end, [option.pick]);
      return;
    }
    // The element lands where `@query` was, at the caret the input keeps.
    composer?.replace(open.start, open.end, []);
    picks.selectOne();
  };
  const failure = (
    response: Awaited<ReturnType<HelmBinding["command"]>> | ConversationCreateResult,
  ): string =>
    response.ok
      ? ""
      : response.failure.kind === "diagnostic"
        ? response.failure.diagnostic.message
        : response.failure.kind === "pi"
          ? response.failure.error
          : response.failure.message;

  /**
   * A blank chat has no id to ask its lists with: they wait for the create typing started (or start
   * it), and the effects ask once the chat is selected. A refused create's reason goes to `refused`.
   */
  const awaitChat = (refused: (reason: string) => void): void => {
    void createBlankChat(() => binding.create()).then((result) => {
      if (!result.ok) refused(failure(result));
    });
  };

  // The files that match the query, asked again per query.
  createEffect(
    () => {
      const open = popover();
      return JSON.stringify([
        open.kind === "mention" ? open.query : null,
        SOURCE_VIEW_CONTROL ? extra().view : "default",
        binding.stateFields.contextToken,
        binding.stateFields.contextReady,
        binding.conversationId(),
      ]);
    },
    (identity) => {
      if (identity === fileKey) return;
      const [query, view, token, contextReady, conversationId] = JSON.parse(identity) as [
        string | null,
        SourceView,
        string | null,
        boolean,
        string | null,
      ];
      fileKey = identity;
      // Rows listed for the same view and context stay while a new query lists.
      const basis = JSON.stringify([view, token]);
      const same = basis === fileBasis;
      fileBasis = basis;
      const sequence = ++fileSequence;
      clearTimeout(fileTimer);
      if (query === null) {
        setFiles(IDLE);
        return;
      }
      if (!contextReady) {
        setFiles({
          kind: "failed",
          reason: "Conversation context is unavailable. Reconnect before browsing source.",
        });
        return;
      }
      // The rows already listed stay, ranked against the new query, until its own arrive: the
      // section neither leaves nor enters again per keystroke, and typing asks once it pauses.
      const kept = same ? rowsOf(untrack(files)) : undefined;
      setFiles(kept === undefined ? BUSY : { kind: "busy", rows: kept });
      if (conversationId === null) {
        awaitChat((reason) => {
          if (sequence === fileSequence) setFiles({ kind: "failed", reason });
        });
        return;
      }
      const command: HelmCommandV1 = {
        type: "source_list",
        request: {
          ...(view === "default" ? {} : { view }),
          ...(query === "" ? {} : { match: query }),
          limit: 50,
        },
      };
      fileTimer = setTimeout(() => {
        void binding.command(command).then((response) => {
          if (sequence !== fileSequence) return;
          if (!response.ok) {
            setFiles({ kind: "failed", reason: failure(response) });
            return;
          }
          const source = sourceResult(response.response.data);
          setFiles(
            source.error === null
              ? { kind: "listed", rows: source.paths }
              : { kind: "failed", reason: source.error },
          );
        });
      }, FILES_DEBOUNCE_MS);
    },
  );
  // Components, routes and commands, asked once per opening: the query ranks them here.
  createEffect(
    () =>
      JSON.stringify([
        popover().kind,
        binding.stateFields.connection,
        binding.stateFields.attachment,
        binding.stateFields.contextToken,
        binding.stateFields.contextReady,
        binding.conversationId(),
      ]),
    (identity) => {
      if (identity === listKey) return;
      listKey = identity;
      const [kind, , attachment, , contextReady, conversationId] = JSON.parse(identity) as [
        Popover["kind"],
        string,
        string,
        string | null,
        boolean,
        string | null,
      ];
      const sequence = ++listSequence;
      const current = (): boolean => sequence === listSequence;
      if (kind !== "command") setCommands(IDLE);
      if (kind !== "mention") {
        setComponents(IDLE);
        setRoutes(IDLE);
      }
      if (kind === "closed") return;
      if (kind === "command") {
        if (attachment !== "browser") {
          setCommands({ kind: "failed", reason: "Send a message before browsing commands." });
          return;
        }
        setCommands(BUSY);
        void binding.command({ type: "get_commands" }).then((response) => {
          if (!current()) return;
          setCommands(
            response.ok
              ? { kind: "listed", rows: commandRows(response.response.data) }
              : { kind: "failed", reason: failure(response) },
          );
        });
        return;
      }
      if (!contextReady) {
        setComponents({ kind: "failed", reason: "Conversation context is unavailable." });
        setRoutes({ kind: "failed", reason: "Conversation context is unavailable." });
        return;
      }
      setComponents(BUSY);
      if (conversationId === null)
        awaitChat((reason) => {
          if (current()) setComponents({ kind: "failed", reason });
        });
      else
        void binding.command({ type: "catalog_components" }).then((response) => {
          if (!current()) return;
          if (!response.ok) {
            setComponents({ kind: "failed", reason: failure(response) });
            return;
          }
          try {
            setComponents({
              kind: "listed",
              rows: ownHelmCatalogComponentsV1(response.response.data).components,
            });
          } catch {
            setComponents({ kind: "failed", reason: "The component list response is malformed." });
          }
        });
      if (projection === undefined) {
        setRoutes({ kind: "failed", reason: "routes need the application's page." });
        return;
      }
      setRoutes(BUSY);
      void projection.read({ kind: "route" }).then((reply) => {
        if (!current()) return;
        if (reply.kind !== "served") {
          setRoutes({
            kind: "failed",
            reason:
              reply.kind === "refused"
                ? reply.diagnostics.map((item) => `${item.code}: ${item.message}`).join("; ")
                : reply.kind === "unknown"
                  ? reply.message
                  : "no application projection is served.",
          });
          return;
        }
        const result = reply.value.result;
        setRoutes({
          kind: "listed",
          rows:
            result.outcome === "listed" && "kind" in result && result.kind === "route"
              ? result.rows.map((row) => ({ id: row.id, name: row.name }))
              : [],
        });
      });
    },
  );
  // A new query or opening starts at the first row.
  createEffect(
    () => {
      const open = popover();
      return open.kind === "closed" ? null : `${open.kind}:${open.query}`;
    },
    () => picker.reset(),
  );

  /**
   * Creates the blank chat (or joins the create typing started); the create moves the whole draft
   * to it, so a failed send or remount can recover it. Returns its id, or null when the create
   * failed or another chat was selected meanwhile.
   */
  const createChat = async (): Promise<string | null> => {
    const result = await createBlankChat(() => binding.create());
    if (!result.ok) return null;
    if (mounted && untrack(binding.conversationId) !== result.conversationId) {
      setContextError("Another chat was opened. Your draft is in the new chat.");
      return null;
    }
    return result.conversationId;
  };
  /**
   * A blank chat's first send: create the chat, move the draft to it, send once its context
   * arrived. `landed` (a send request's) is told the created chat, or null.
   */
  const startChat = async (landed?: (conversationId: string | null) => void): Promise<void> => {
    publishStartup({ conversationId: null });
    const conversationId = await createChat();
    landed?.(conversationId);
    publishStartup(conversationId === null ? undefined : { conversationId });
  };
  /** A taken send request's `landed`, until this composer's next `prepare` takes it. */
  let takenLanding: ((conversationId: string | null) => void) | undefined;
  const prepare: ChatSendPrepare = async (send) => {
    // A send while History shows an older revision goes back to the latest instead, and the draft
    // stays for the person to send again: a recalled message being sent is what the reload brings
    // back, not the round's own draft. A taken request's `landed` stays for the send's own end to
    // tell.
    if (history !== undefined) {
      const shown = untrack(key);
      history.returnedDone(chatOf(shown));
      const unsent = await history.beforeSend({
        chat: chatOf(shown),
        attachments: send.draft.attachments?.length ?? 0,
        onReturn: () => store.endStandIn(shown),
      });
      if (unsent !== null) {
        setSendError(unsent);
        return null;
      }
    }
    const landed = takenLanding;
    takenLanding = undefined;
    const start = startupMemory().value;
    if (start !== undefined) {
      // A create typing or another Send started: the request goes with it.
      if (typeof start.conversationId === "string") landed?.(start.conversationId);
      else if (landed !== undefined) sendRequestMemory().landing = landed;
      return null;
    }
    const conversationId = untrack(binding.conversationId);
    if (conversationId === null) {
      await startChat(landed);
      return null;
    }
    landed?.(conversationId);
    setContextError(null);
    setSendError(null);
    close();
    const conversationName = untrack(binding.state).session?.name;
    const record: HelmRecordExtra = {
      conversationId,
      ...(conversationName === undefined ? {} : { conversationName }),
    };
    return { extra: record as unknown as JsonValue };
  };
  // Creation and its SSE snapshot are independent responses. Send only after the new context arrives.
  createEffect(
    () => ({
      start: startup(),
      conversationId: binding.viewFields.conversationId,
      failed: binding.viewFields.conversationFailure !== null,
      sessionId: binding.stateFields.session?.id,
      contextReady: binding.stateFields.contextReady,
    }),
    ({ start, conversationId, failed, sessionId, contextReady }) => {
      const id = start?.conversationId;
      if (id === null || id === undefined) return;
      if (conversationId !== id || failed) {
        publishStartup(undefined);
        return;
      }
      if (sessionId !== id || !contextReady) return;
      queueMicrotask(() => {
        if (!mounted || binding.conversationId() !== id || startupMemory().value !== start) return;
        publishStartup(undefined);
        void composer?.send("steer");
      });
    },
  );
  // A requested send goes from the first composer showing its draft; the request is taken once.
  createEffect(
    () => ({ request: sendRequest(), shown: key() }),
    ({ request, shown }) => {
      if (request === undefined || request.key !== shown || composer === undefined) return;
      if (sends.value !== request) return;
      publishSendRequest(undefined);
      const landed = request.landed;
      if (typeof shown === "string") {
        landed?.(shown);
        void composer.send("steer");
        return;
      }
      // The blank chat's `prepare` tells `landed` where the send went; a send that ended before
      // it (an attachment still preparing, a refusal) sent nothing, and says so.
      takenLanding = landed;
      void composer.send("steer").then(() => {
        if (landed === undefined || takenLanding !== landed) return;
        takenLanding = undefined;
        landed(null);
      });
    },
  );
  // After a send's return to the latest reloaded the page, the draft it left says so once History's
  // first status arrived.
  if (history !== undefined) {
    const arrived = createMemo(() => history.status() !== null);
    createEffect(arrived, (ready) => {
      const line = ready ? history.returned(chatOf(untrack(key))) : null;
      if (line !== null) setSendError(line);
    });
  }
  const onSent = (result: ChatSendResult): void => {
    if (result.ok) props.onSent?.();
  };
  const fold = untrack(() => props.fold);
  const folded = (): boolean => fold?.folded() === true;
  /** Asks for the card while folded when the draft, the list or a focus needs it (T24). */
  const unfold = (listOpen: boolean): void => {
    if (fold === undefined || !untrack(fold.folded)) return;
    const input = composer?.input;
    const unfolds = dockComposerUnfolds({
      text: store.get(untrack(key)).text,
      wraps: input !== undefined && input.scrollHeight > input.clientHeight + 1,
      listOpen,
    });
    if (unfolds) fold.expand();
  };
  if (fold !== undefined) {
    // What the folded line hides: the draft's later lines, the control row's refusal (a send, the
    // context or a pick) and the record rows (`ChatComposer`'s unconfirmed and failed sends).
    const watched = (): DockComposerWatch => ({
      key: key(),
      text: draft().text,
      error: contextError() ?? sendError() ?? picks.error(),
      records:
        draft().failed.length > 0 || draft().pending.some((record) => !store.inFlight(record.id)),
      attachments: draft().attachments?.length ?? 0,
    });
    let last = untrack(watched);
    createEffect(watched, (next) => {
      const from = last;
      last = next;
      if (!untrack(fold.folded)) return;
      const input = composer?.input;
      const wraps = input !== undefined && input.scrollHeight > input.clientHeight + 1;
      const studio = fold.studioShowsChat === undefined ? false : untrack(fold.studioShowsChat);
      if (dockComposerChangeUnfolds(from, next, wraps, studio)) fold.expand();
    });
  }
  const onKeyDown = (event: KeyboardEvent): boolean => {
    const open = popover();
    if (open.kind === "closed" || event.isComposing) return false;
    const list = options();
    if (event.key === "Escape") {
      event.preventDefault();
      dismissed = open.kind === "mention" ? `${String(open.start)}:${open.query}` : open.query;
      close();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      picker.move(event.key === "ArrowDown" ? 1 : -1, list.length);
      return true;
    }
    const chosen = picker.current(list);
    if ((event.key === "Tab" || event.key === "Enter") && chosen !== undefined) {
      event.preventDefault();
      if (searching()) return true;
      choose(chosen);
      return true;
    }
    return false;
  };
  const onInput = (input: ChatComposerInputState): void => {
    const next = composerPopover(input);
    const identity = input.focused ? pickerIdentity(input) : null;
    if (identity !== null && identity === dismissed) return;
    dismissed = null;
    const current = untrack(popover);
    if (JSON.stringify(current) !== JSON.stringify(next)) setPopover(next);
    if (input.focused) unfold(next.kind !== "closed");
  };
  const editor = () => binding.stateFields.editorRequest;
  // Restored text this composer inserted whose dismissal the service refused: offered again.
  const [restoredRefused, setRestoredRefused] = createSignal<string | null>(null);
  const settleEditor = async (
    request: { readonly id: string; readonly text: string },
    insert: boolean,
  ): Promise<void> => {
    const identity = editorIdentity(binding.state().contextToken, request.id);
    const inFlight = editorSettlements();
    if (inFlight.has(identity)) return;
    if (insert) {
      store.update(untrack(key), (current) => {
        const values = helmDraftExtra(current.extra);
        if (values.insertedEditorIdentity === identity) return current;
        const { extra: _, ...rest } = current;
        return {
          ...rest,
          text: current.text === "" ? request.text : `${current.text}\n${request.text}`,
          extra: storedDraftExtra({ ...values, insertedEditorIdentity: identity })!,
        };
      });
    }
    inFlight.add(identity);
    setEditorPending({ id: request.id, insert });
    const result = await binding.command({ type: "dismiss_editor_request", id: request.id });
    if (!result.ok) {
      inFlight.delete(identity);
      // Restored text stays in the draft, marked, so Insert only dismisses again.
      if (isRestoredText(request)) setRestoredRefused(identity);
    }
    setEditorPending(null);
  };
  // A rewound or forked message's text fills a draft empty when it arrives (emptying the draft
  // later, by a send, does not pull it in); the page's settlements keep Studio's and the dock's
  // composers from inserting it twice.
  createEffect(
    () => {
      const request = editor();
      return request !== null && insertsRestoredText(request, untrack(draft).text) ? request : null;
    },
    (request) => {
      if (request !== null) void settleEditor(request, true);
    },
  );
  // The offer, unless it is restored text already in the draft (either composer put it there)
  // and its dismissal was not refused here.
  const offeredEditor = () => {
    const request = editor();
    if (request === null || !isRestoredText(request)) return request;
    const identity = editorIdentity(binding.stateFields.contextToken, request.id);
    return extra().insertedEditorIdentity === identity && restoredRefused() !== identity
      ? null
      : request;
  };

  return (
    <ChatCardComposer
      label="Send a message"
      placeholder="Send a message…"
      settings={props.settings}
      onSignIn={props.onSignIn}
      attachments={props.attachments === true}
      ideas={props.ideas?.()}
      folded={folded()}
      rest={fold?.rest}
      bottomEdge={fold !== undefined && fold.floating?.() !== true}
      class={
        fold === undefined
          ? "px-3 pt-2.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
          : folded()
            ? "min-w-0 flex-1 px-3"
            : // Over the log, only the form's rows take the pointer: its padding and the horn's
              // row beside the horn let presses and the wheel through to the log.
              `${DOCK_CHATS_HORN_SIZE} pointer-events-none! px-3 pt-2.5 *:pointer-events-auto`
      }
      marks={{
        form: { "data-helm-prompt": "" },
        record: { "data-helm-preserved-send": "" },
        action: actionMarks,
        picks: PICK_MARKS,
      }}
      recordDetail={(record) => {
        const sent = helmRecordExtra(record.extra);
        // A record the application's chat sent has no Helm values: it was sent in the selected chat.
        return (
          <span class="ml-1 text-muted-foreground">
            in{" "}
            {sent.conversationName ??
              sent.conversationId ??
              binding.stateFields.session?.name ??
              binding.conversationId() ??
              "previous conversation"}
          </span>
        );
      }}
      creating={creating()}
      // Before the chat's context arrives: a Send (typing created the chat) goes once it does.
      disabled={!binding.stateFields.contextReady || binding.viewFields.loading}
      sendWhenEnabled
      refusesSend={helmStateRefusesSend(binding.stateFields)}
      startOnInput
      onCreate={() =>
        void createChat().then((conversationId) => {
          if (mounted && conversationId !== null) composer?.start();
        })
      }
      errors={false}
      error={contextError() ?? sendError() ?? picks.error()}
      onDismissError={dismissError}
      onKeyDown={onKeyDown}
      recall
      onInput={onInput}
      prepare={prepare}
      onSent={onSent}
      onSendFailed={setSendError}
      handle={(handle) => {
        composer = handle;
      }}
      above={
        <>
          <Show when={offeredEditor()}>
            {(request) => (
              <div
                data-helm-editor-request=""
                class="mb-2 rounded-md border border-border bg-background p-2 text-xs"
              >
                <p>
                  {isRestoredText(request())
                    ? "Restored message:"
                    : "Extension requested editor text:"}
                </p>
                <pre class="max-h-24 overflow-auto whitespace-pre-wrap">{request().text}</pre>
                <div class="mt-2 flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={settling(request().id, false)}
                    loading={settling(request().id, true)}
                    onClick={() => void settleEditor(request(), true)}
                  >
                    Insert
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={settling(request().id, true)}
                    loading={settling(request().id, false)}
                    onClick={() => void settleEditor(request(), false)}
                  >
                    Discard
                  </Button>
                </div>
              </div>
            )}
          </Show>
        </>
      }
      // The horn hides under an open `@` or `/` picker, which hangs over the same edge.
      corner={
        <Show when={props.corner !== undefined && !folded() && popover().kind === "closed"}>
          {props.corner?.()}
        </Show>
      }
      picker={
        <Show when={popover().kind !== "closed"}>
          <ComposerPicker
            sections={sections}
            query={() => {
              const open = popover();
              return open.kind === "closed" ? "" : open.query;
            }}
            status={status}
            notes={notes}
            state={picker}
            searching={searching}
            choose={choose}
            input={() => composer?.input}
            label={popover().kind === "command" ? "Commands" : "Mention"}
            marks={{ "data-helm-suggestions": "" }}
          />
        </Show>
      }
      toolbar={
        <Show when={SOURCE_VIEW_CONTROL}>
          <div class="mt-2 flex items-center gap-2 text-xs">
            <span>Source view</span>
            <For
              each={
                [
                  { id: "default", label: "Project" },
                  { id: "draft", label: "Draft" },
                  { id: "accepted", label: "Accepted" },
                ] as const
              }
            >
              {(view) => (
                <Button
                  type="button"
                  size="sm"
                  variant={extra().view === view.id ? "default" : "ghost"}
                  aria-pressed={String(extra().view === view.id) as "true" | "false"}
                  data-helm-source-view={view.id}
                  onClick={() => changeExtra((current) => ({ ...current, view: view.id }))}
                >
                  {view.label}
                </Button>
              )}
            </For>
          </div>
        </Show>
      }
    />
  );
}
