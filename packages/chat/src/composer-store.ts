// Composer state per conversation: unsent text, pending and
// failed submissions, a model held before Pi started, the element picks, the page-context and
// app-use settings, and an owner-defined extension value, under one draft key each. Any number of
// composers on a page read and write their own key. Each mounted composer says which key it shows
// (`showing`), so a refused send settles into the input only of a draft someone is looking at.
//
// One store per page on a `Symbol.for` global, because the embedded and the standalone panel
// bundles can both mount composers on one page and a send started by a disposed composer settles
// into the store after its root was replaced. Plain TS without Solid: each bundle's composer
// follows its key through `subscribe`, in its own reactive instance.
//
// Persisted per tab (`tab-storage.ts`): conversation keys and the new-chat key are written on every
// change; object keys live in this page only. The page store is the copy this page writes. It is
// used while storage still holds what it last wrote, or storage cannot be read; a readable store
// that changed otherwise (cleared) is read again. A refused write (quota) leaves the earlier stored
// value in place: this page keeps its newer drafts, and a reload reads the earlier ones rather than
// none. Text sent since may then come back as draft text; it is never sent again by itself. A
// malformed stored value, or one row of it, is dropped; a row's malformed held model drops only the
// model, and a malformed pick only that pick and its chip mark. While prompt recall shows an
// earlier message in a draft, storage holds the person's own text there (`update`'s `stored`).
//
// Attachments (`chat-attachments.ts`) are page memory only: storage never holds them, so an image
// cannot stop text drafts from saving, and a reload drops them.
//
// A draft's text holds U+FFFC where each chip stands and its picks the chips' picks in that order
// (`composer-draft.ts`). Every update keeps them paired: a change that leaves them unpaired keeps
// the leading pairs, drops surplus marks and appends a chip per surplus pick.

import {
  NODE_PICKS_MAX,
  isChatPick,
  isNodePick,
  type ChatNodePick,
  type ChatPick,
} from "./chat-pick";
import type { PreparedAttachment } from "./chat-attachments";
import { CHIP_MARK, insertChips, pairedDraft, sameChips, type ChipDraft } from "./composer-draft";
import { ownHeldModel, type HeldModel } from "./held-model";
import type { JsonValue } from "./protocol";
import { createTabStorage } from "./tab-storage";

/** The draft of a chat not created yet (Helm's "no conversation selected"). Persisted. */
export const NEW_CHAT_DRAFT: unique symbol = Symbol.for("karst.chat.new-chat-draft");

/**
 * Which draft a composer edits: a conversation id (persisted), {@link NEW_CHAT_DRAFT} (persisted),
 * or an object (in this page only; a program chat's `Conversation` before its conversation exists).
 */
export type ChatDraftKey = string | typeof NEW_CHAT_DRAFT | object;

/** A message the composer sent: pending until its send is answered, failed when it was refused. */
export interface ChatSubmissionRecord {
  readonly id: string;
  /** The draft text it sent, chip marks included (`composer-draft.ts`). */
  readonly text: string;
  /** The picks of its chips, paired with the marks of `text`; restoring it returns them with the text. */
  readonly picks?: readonly ChatPick[];
  /** The owner's value kept with it (Helm: the chat it was sent in), returned on restore. */
  readonly extra?: JsonValue;
  /** The attachments it sent, in this page only; restoring it returns them with the text. */
  readonly attachments?: readonly PreparedAttachment[];
}

export interface ChatDraft {
  /** The typed text, with U+FFFC where each chip of `picks` stands, in order. */
  readonly text: string;
  readonly pending: readonly ChatSubmissionRecord[];
  readonly failed: readonly ChatSubmissionRecord[];
  /** A model chosen before this conversation's Pi started; set before its next message (`held-model.ts`). */
  readonly model?: HeldModel;
  /** The picks of the text's chips, in order: elements, nodes, files and catalog components; absent when none. */
  readonly picks?: readonly ChatPick[];
  /** `false`: the next message sends no automatic page context (`ChatPageContext`); absent: it does. */
  readonly includePageContext?: false;
  /** `false`: the next message says the agent cannot use the app (`ChatAppUse`); absent: it can. */
  readonly appUse?: false;
  /**
   * The owner's per-conversation value (Helm: an inserted editor request). Stored as given; its
   * owner validates it when reading.
   */
  readonly extra?: JsonValue;
  /** Images and text files for the next message (`chat-attachments.ts`), in this page only. */
  readonly attachments?: readonly PreparedAttachment[];
}

/**
 * A message sent while no turn ran, which the transcript shows as the person's bubble until the
 * log of its key holds more than `after` messages. Page memory: a reload shows its record instead.
 */
export interface ChatSentMessage {
  readonly id: string;
  /** As its bubble shows it: chips spelled. */
  readonly text: string;
  readonly after: number;
}

export const EMPTY_CHAT_DRAFT: ChatDraft = Object.freeze({
  text: "",
  pending: Object.freeze([]),
  failed: Object.freeze([]),
});

export interface ChatComposerStore {
  /** The draft under `key`; {@link EMPTY_CHAT_DRAFT} when none. */
  get(key: ChatDraftKey): ChatDraft;
  /**
   * Replaces `key`'s draft with `change(current)` and persists it. Returns the new draft. With
   * `instead`, tab storage holds `instead.stored` for `key` whenever its draft shows one of
   * `instead.recalled`, until the draft is neither one of those nor `instead.stored`
   * (`storedDraft`): prompt recall shows earlier messages, undo and redo walk among them, and a
   * reload or crash meanwhile brings back the person's own draft.
   */
  update(
    key: ChatDraftKey,
    change: (draft: ChatDraft) => ChatDraft,
    instead?: StoredInstead,
  ): ChatDraft;
  /**
   * Ends `key`'s stand-in (`update`'s `instead`): tab storage holds what its draft shows, a
   * recalled message too (Helm's return to the latest revision, whose reload restores what is sent).
   */
  endStandIn(key: ChatDraftKey): void;
  /**
   * Starts an attachment add in `key`'s draft: until `done`, `adding(key)` holds, and Send refuses.
   * `key()` is the draft the add lands in: after a `move`, the draft it moved to.
   */
  startAdd(key: ChatDraftKey): { readonly key: () => ChatDraftKey; done(): void };
  /** Follows `key`'s draft: `key()` is where it is now, after any `move`, until `done`. */
  follow(key: ChatDraftKey): { readonly key: () => ChatDraftKey; done(): void };
  /** Whether an attachment add is preparing in `key`'s draft. */
  adding(key: ChatDraftKey): boolean;
  /**
   * Moves `from`'s draft into `to`: text appended on a new line, records, picks and attachments
   * appended, `to`'s model and extra kept when it has them, and a setting off (page context, app use) in either stays off. In-flight submissions settle into
   * `to` afterwards. A no-op for one key.
   */
  move(from: ChatDraftKey, to: ChatDraftKey): void;
  /** Runs `listener` after each change of `key`'s draft. Returns the unsubscribe. */
  subscribe(key: ChatDraftKey, listener: () => void): () => void;
  /** A mounted composer shows `key`'s draft until the returned release runs. */
  showing(key: ChatDraftKey): () => void;
  /** Whether a mounted composer shows `key`'s draft now. */
  shown(key: ChatDraftKey): boolean;
  /** Marks submission `id` (recorded under `key`) as sent from this page and not answered yet. */
  sending(key: ChatDraftKey, id: string): void;
  /** Whether submission `id` was sent from this page and is not answered yet. */
  inFlight(id: string): boolean;
  /** Ends `id`'s flight. Returns the key that now holds it (after a `move`), or undefined. */
  answered(id: string): ChatDraftKey | undefined;
  /** Shows `message` as sent in `key`'s transcript until `logShows` or `unsent` drops it. */
  sent(key: ChatDraftKey, message: ChatSentMessage): void;
  /** The messages `key`'s transcript shows as sent; the same array until it changes. */
  sentIn(key: ChatDraftKey): readonly ChatSentMessage[];
  /** Drops sent message `id` (its send was refused). */
  unsent(id: string): void;
  /** `key`'s log holds `count` messages, or a classifier turn: drops each sent message it shows. */
  logShows(key: ChatDraftKey, count: number, classifier: boolean): void;
  /** Reads storage again when it changed outside this page store (see the module comment). */
  sync(): void;
  /** Writes this page's drafts to tab storage again (before a document reload): whether storage holds them. */
  persist(): boolean;
}

/** The tab storage key. Its format is this module's; an older or malformed value is dropped. */
export const CHAT_COMPOSER_STORAGE_KEY = "karst.chat.composer.v3";
const PAGE_STORE = Symbol.for("karst.chat.composer-store.v1");
const storage = createTabStorage([CHAT_COMPOSER_STORAGE_KEY]);

type PersistedKey = string | typeof NEW_CHAT_DRAFT;

function persisted(key: ChatDraftKey): key is PersistedKey {
  return typeof key === "string" || key === NEW_CHAT_DRAFT;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A stored text and its picks: a malformed pick dropped with its mark, then paired. The same
 * picks array when every stored pick is valid, so a pick read back keeps its identity.
 */
function storedChips(
  text: string,
  value: unknown,
): { readonly text: string; readonly picks?: readonly ChatPick[] } {
  const stored: readonly unknown[] = Array.isArray(value) ? value : [];
  let picks = stored as readonly ChatPick[];
  let kept = text;
  if (!stored.every(isChatPick)) {
    // The i-th mark stands for the i-th stored pick: each malformed one takes its mark along.
    let mark = -1;
    kept = "";
    for (const character of text) {
      if (character === CHIP_MARK) {
        mark += 1;
        if (mark < stored.length && !isChatPick(stored[mark])) continue;
      }
      kept += character;
    }
    picks = Object.freeze(stored.filter(isChatPick));
  }
  const paired = pairedDraft(kept, picks);
  return paired.picks.length === 0 ? { text: paired.text } : paired;
}

/** `holder` as storage holds it: without its attachments. */
function withoutAttachments<T extends { readonly attachments?: readonly PreparedAttachment[] }>(
  holder: T,
): Omit<T, "attachments"> {
  const { attachments: _, ...rest } = holder;
  return rest;
}

/** `draft` as tab storage holds it. */
function persistedDraft(draft: ChatDraft): object {
  return {
    ...withoutAttachments(draft),
    pending: draft.pending.map(withoutAttachments),
    failed: draft.failed.map(withoutAttachments),
  };
}

function ownRecord(value: unknown): ChatSubmissionRecord | null {
  if (!isObject(value) || typeof value.id !== "string" || typeof value.text !== "string")
    return null;
  return Object.freeze({
    id: value.id,
    ...storedChips(value.text, value.picks),
    ...(value.extra === undefined ? {} : { extra: value.extra as JsonValue }),
  });
}

function ownRecords(value: unknown): readonly ChatSubmissionRecord[] | null {
  if (!Array.isArray(value)) return null;
  const records: ChatSubmissionRecord[] = [];
  for (const row of value) {
    const record = ownRecord(row);
    if (record === null) return null;
    records.push(record);
  }
  return Object.freeze(records);
}

/** A stored draft, or null when it is not one (the row is dropped). */
function ownDraft(value: unknown): ChatDraft | null {
  if (!isObject(value) || typeof value.text !== "string") return null;
  const pending = ownRecords(value.pending);
  const failed = ownRecords(value.failed);
  if (pending === null || failed === null) return null;
  // A malformed held model is dropped alone: the text and submissions stay.
  const model = value.model === undefined ? undefined : ownHeldModel(value.model);
  return Object.freeze({
    ...storedChips(value.text, value.picks),
    pending,
    failed,
    ...(model === undefined ? {} : { model }),
    ...(value.includePageContext === false ? { includePageContext: false as const } : {}),
    ...(value.appUse === false ? { appUse: false as const } : {}),
    ...(value.extra === undefined ? {} : { extra: value.extra as JsonValue }),
  });
}

function emptyDraft(draft: ChatDraft): boolean {
  return (
    draft.text === "" &&
    draft.pending.length === 0 &&
    draft.failed.length === 0 &&
    draft.model === undefined &&
    (draft.picks ?? []).length === 0 &&
    draft.includePageContext === undefined &&
    draft.appUse === undefined &&
    draft.extra === undefined &&
    (draft.attachments ?? []).length === 0
  );
}

/**
 * `draft` holding `picks` (the field left out when there are none). The text's marks must already
 * pair with them (`composer-draft.ts`); `update` repairs a draft whose do not.
 */
export function withDraftPicks(draft: ChatDraft, picks: readonly ChatPick[]): ChatDraft {
  const { picks: _, ...rest } = draft;
  return picks.length === 0 ? rest : { ...rest, picks };
}

/** `draft` with `chips` as its text and picks. */
export function withChips(
  draft: ChatDraft,
  chips: { readonly text: string; readonly picks: readonly ChatPick[] },
): ChatDraft {
  return withDraftPicks({ ...draft, text: chips.text }, chips.picks);
}

/** `draft`'s text and picks. */
export const draftChips = (
  draft: ChatDraft,
): { readonly text: string; readonly picks: readonly ChatPick[] } => ({
  text: draft.text,
  picks: draft.picks ?? [],
});

/** `draft` with `text` and `picks` paired (`pairedDraft`); the same draft when they already pair. */
function pairedChatDraft(draft: ChatDraft): ChatDraft {
  const picks = draft.picks ?? [];
  const paired = pairedDraft(draft.text, picks);
  return paired.text === draft.text ? draft : withChips(draft, paired);
}

/**
 * `draft` with `nodes` added as chips at the end of its text. A node already picked (same id)
 * stays as it is. A node that is not a pick (the `app` id, or a string over its bound) or past
 * {@link NODE_PICKS_MAX} node picks is not added; `skipped` counts those.
 */
export function withNodePicks(
  draft: ChatDraft,
  nodes: readonly ChatNodePick[],
): { readonly draft: ChatDraft; readonly skipped: number } {
  const known = new Set((draft.picks ?? []).filter(isNodePick).map((pick) => pick.id));
  const added: ChatNodePick[] = [];
  let skipped = 0;
  for (const node of nodes) {
    if (known.has(node.id)) continue;
    if (!isChatPick(node) || known.size >= NODE_PICKS_MAX) {
      skipped += 1;
      continue;
    }
    known.add(node.id);
    added.push(node);
  }
  if (added.length === 0) return { draft, skipped };
  return { draft: withChips(draft, insertChips(draftChips(draft), added)), skipped };
}

/** A recall round's stand-in for tab storage (`ChatComposerStore.update`). */
export interface StoredInstead {
  /** The messages the round can show, text only. */
  readonly recalled: readonly string[];
  /** The person's own text and picks, which storage holds while one of those shows. */
  readonly stored: ChipDraft;
}

const showsRecalled = (chips: ChipDraft, instead: StoredInstead): boolean =>
  chips.picks.length === 0 && instead.recalled.includes(chips.text);

/**
 * What tab storage holds of `draft`: `instead.stored`'s text and picks while `draft` shows any
 * recalled message (an undo or redo may land on another); `draft` itself otherwise.
 */
export function storedDraft(draft: ChatDraft, instead: StoredInstead | undefined): ChatDraft {
  return instead !== undefined && showsRecalled(draftChips(draft), instead)
    ? withChips(draft, instead.stored)
    : draft;
}

/**
 * Whether `instead` still stands for `draft`: it shows a recalled message or the person's own
 * draft, between which undo and redo move. Typing, sending or another draft ends it.
 */
export function storedInsteadHolds(draft: ChatDraft, instead: StoredInstead): boolean {
  const chips = draftChips(draft);
  return showsRecalled(chips, instead) || sameChips(chips, instead.stored);
}

/** `{ newChat?, conversations: [[id, draft], ...] }`; anything else reads as no drafts. */
function decode(raw: string | null): Map<PersistedKey, ChatDraft> {
  const drafts = new Map<PersistedKey, ChatDraft>();
  if (raw === null) return drafts;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return drafts;
  }
  if (!isObject(value) || !Array.isArray(value.conversations)) return drafts;
  if (value.newChat !== undefined) {
    const draft = ownDraft(value.newChat);
    if (draft !== null) drafts.set(NEW_CHAT_DRAFT, draft);
  }
  for (const row of value.conversations) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") continue;
    const draft = ownDraft(row[1]);
    if (draft !== null) drafts.set(row[0], draft);
  }
  return drafts;
}

function encode(drafts: ReadonlyMap<PersistedKey, ChatDraft>): string {
  const newChat = drafts.get(NEW_CHAT_DRAFT);
  const conversations: [string, object][] = [];
  for (const [key, draft] of drafts)
    if (typeof key === "string") conversations.push([key, persistedDraft(draft)]);
  return JSON.stringify({
    ...(newChat === undefined ? {} : { newChat: persistedDraft(newChat) }),
    conversations,
  });
}

function joined(first: string, second: string): string {
  return first === "" ? second : second === "" ? first : `${first}\n${second}`;
}

const NONE_SENT: readonly ChatSentMessage[] = Object.freeze([]);

function createComposerStore(): ChatComposerStore {
  // The drafts this page last wrote to storage, and the stored value read back after that write.
  let drafts = decode(storage.read(CHAT_COMPOSER_STORAGE_KEY));
  let raw = storage.read(CHAT_COMPOSER_STORAGE_KEY);
  const local = new WeakMap<object, ChatDraft>();
  const listeners = new Map<PersistedKey, Set<() => void>>();
  const localListeners = new WeakMap<object, Set<() => void>>();
  // Submissions sent from this page and not answered, by id: the key holding each.
  const flights = new Map<string, ChatDraftKey>();
  // Attachment adds preparing, each to the key it lands in.
  const adds = new Map<object, ChatDraftKey>();
  // Each `follow`'s token and the draft it follows.
  const followed = new Map<object, ChatDraftKey>();
  // Messages shown as sent, by key; a key without any has no entry.
  const sentMessages = new Map<ChatDraftKey, readonly ChatSentMessage[]>();
  const setSent = (key: ChatDraftKey, messages: readonly ChatSentMessage[]): void => {
    if (messages.length === 0) sentMessages.delete(key);
    else sentMessages.set(key, Object.freeze(messages));
    notify(key);
  };
  // Mounted composers by the key each shows (a key can be shown by several).
  const views = new Map<ChatDraftKey, number>();
  // What storage holds instead of what a draft shows, by key (`update`'s `stored`).
  const instead = new Map<PersistedKey, StoredInstead>();

  // Writes the page's drafts. A refused write keeps the earlier stored value (see the module
  // comment); the page store stays tied to what storage holds then, so a remount in this page keeps
  // the newer drafts. Returns whether storage holds this page's drafts.
  const write = (): boolean => {
    const stored = new Map<PersistedKey, ChatDraft>();
    for (const [key, draft] of drafts) {
      const kept = storedDraft(draft, instead.get(key));
      if (!emptyDraft(kept)) stored.set(key, kept);
    }
    const value = stored.size === 0 ? null : encode(stored);
    storage.write(CHAT_COMPOSER_STORAGE_KEY, value);
    raw = storage.read(CHAT_COMPOSER_STORAGE_KEY);
    return raw === value;
  };
  const listenersOf = (key: ChatDraftKey): Set<() => void> | undefined =>
    persisted(key) ? listeners.get(key) : localListeners.get(key);
  const notify = (key: ChatDraftKey): void => {
    for (const listener of [...(listenersOf(key) ?? [])]) {
      try {
        listener();
      } catch (error) {
        // One composer cannot stop delivery to the others.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  };
  const get = (key: ChatDraftKey): ChatDraft =>
    (persisted(key) ? drafts.get(key) : local.get(key)) ?? EMPTY_CHAT_DRAFT;
  const put = (key: ChatDraftKey, draft: ChatDraft): void => {
    if (!persisted(key)) {
      if (emptyDraft(draft)) local.delete(key);
      else local.set(key, draft);
      return;
    }
    const next = new Map(drafts);
    if (emptyDraft(draft)) next.delete(key);
    else next.set(key, draft);
    drafts = next;
    write();
  };
  const update = (
    key: ChatDraftKey,
    change: (draft: ChatDraft) => ChatDraft,
    standIn?: StoredInstead,
  ): ChatDraft => {
    const current = get(key);
    const changed = change(current);
    if (changed === current) return current;
    const owned = Object.freeze({ ...pairedChatDraft(changed) });
    if (persisted(key)) {
      const held = standIn ?? instead.get(key);
      if (held !== undefined && storedInsteadHolds(owned, held)) instead.set(key, held);
      else instead.delete(key);
    }
    put(key, owned);
    notify(key);
    return owned;
  };
  return Object.freeze({
    get,
    update,
    endStandIn(key: ChatDraftKey): void {
      if (persisted(key) && instead.delete(key)) write();
    },
    startAdd(key: ChatDraftKey) {
      const token = {};
      adds.set(token, key);
      notify(key);
      return {
        key: () => adds.get(token) ?? key,
        done(): void {
          const landed = adds.get(token);
          if (landed === undefined) return;
          adds.delete(token);
          notify(landed);
        },
      };
    },
    follow(key: ChatDraftKey) {
      const token = {};
      followed.set(token, key);
      return {
        key: () => followed.get(token) ?? key,
        done: () => void followed.delete(token),
      };
    },
    adding: (key: ChatDraftKey): boolean => [...adds.values()].includes(key),
    move(from: ChatDraftKey, to: ChatDraftKey): void {
      if (from === to) return;
      for (const [id, key] of flights) if (key === from) flights.set(id, to);
      for (const [token, key] of followed) if (key === from) followed.set(token, to);
      let addsMoved = false;
      for (const [token, key] of adds)
        if (key === from) {
          adds.set(token, to);
          addsMoved = true;
        }
      if (addsMoved) {
        notify(from);
        notify(to);
      }
      const movedSent = sentMessages.get(from);
      if (movedSent !== undefined) {
        setSent(to, [...(sentMessages.get(to) ?? []), ...movedSent]);
        setSent(from, []);
      }
      const moved = get(from);
      if (emptyDraft(moved)) return;
      update(to, (draft) =>
        withDraftPicks(
          {
            text: joined(draft.text, moved.text),
            pending: [...draft.pending, ...moved.pending],
            failed: [...draft.failed, ...moved.failed],
            ...(draft.model !== undefined
              ? { model: draft.model }
              : moved.model !== undefined
                ? { model: moved.model }
                : {}),
            ...(draft.extra !== undefined
              ? { extra: draft.extra }
              : moved.extra !== undefined
                ? { extra: moved.extra }
                : {}),
            ...((draft.includePageContext ?? moved.includePageContext) === false
              ? { includePageContext: false as const }
              : {}),
            ...((draft.appUse ?? moved.appUse) === false ? { appUse: false as const } : {}),
            ...(draft.attachments === undefined && moved.attachments === undefined
              ? {}
              : { attachments: [...(draft.attachments ?? []), ...(moved.attachments ?? [])] }),
          },
          [...(draft.picks ?? []), ...(moved.picks ?? [])],
        ),
      );
      update(from, () => EMPTY_CHAT_DRAFT);
    },
    subscribe(key: ChatDraftKey, listener: () => void): () => void {
      let set = listenersOf(key);
      if (set === undefined) {
        set = new Set();
        if (persisted(key)) listeners.set(key, set);
        else localListeners.set(key, set);
      }
      const held = set;
      held.add(listener);
      return () => {
        held.delete(listener);
      };
    },
    showing(key: ChatDraftKey): () => void {
      views.set(key, (views.get(key) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const count = (views.get(key) ?? 1) - 1;
        if (count === 0) views.delete(key);
        else views.set(key, count);
      };
    },
    shown: (key: ChatDraftKey): boolean => views.has(key),
    sending(key: ChatDraftKey, id: string): void {
      flights.set(id, key);
    },
    inFlight: (id: string): boolean => flights.has(id),
    answered(id: string): ChatDraftKey | undefined {
      const key = flights.get(id);
      flights.delete(id);
      return key;
    },
    sent(key: ChatDraftKey, message: ChatSentMessage): void {
      setSent(key, [...(sentMessages.get(key) ?? []), Object.freeze({ ...message })]);
    },
    sentIn: (key: ChatDraftKey): readonly ChatSentMessage[] => sentMessages.get(key) ?? NONE_SENT,
    unsent(id: string): void {
      for (const [key, messages] of sentMessages)
        if (messages.some((message) => message.id === id))
          setSent(
            key,
            messages.filter((message) => message.id !== id),
          );
    },
    logShows(key: ChatDraftKey, count: number, classifier: boolean): void {
      const messages = sentMessages.get(key);
      if (messages === undefined) return;
      const kept = classifier ? [] : messages.filter((message) => count <= message.after);
      if (kept.length !== messages.length) setSent(key, kept);
    },
    sync(): void {
      if (!storage.readable(CHAT_COMPOSER_STORAGE_KEY)) return;
      const stored = storage.read(CHAT_COMPOSER_STORAGE_KEY);
      if (stored === raw) return;
      const previous = drafts;
      drafts = decode(stored);
      raw = stored;
      instead.clear();
      for (const key of new Set([...previous.keys(), ...drafts.keys()])) {
        if (previous.get(key) !== drafts.get(key)) notify(key);
      }
    },
    persist: write,
  });
}

type PageStoreHolder = { [PAGE_STORE]?: ChatComposerStore };

/** The page's composer store, created on first use. */
export function chatComposerStore(): ChatComposerStore {
  return ((globalThis as PageStoreHolder)[PAGE_STORE] ??= createComposerStore());
}

/**
 * Writes the drafts of `view`'s composer store to tab storage before a document reload (the
 * project shell's version switch): whether storage holds them. True when the page has no store.
 */
export function persistPageComposer(view: object = globalThis): boolean {
  return (view as PageStoreHolder)[PAGE_STORE]?.persist() ?? true;
}
