// One chat's element picks, page-context and app-use settings: what `ChatPicks`, `ChatPageContext`
// and `ChatAppUse` show and what the composer sends. `ChatProvider` makes one per chat; the picks
// and the settings live in the draft (`ChatDraft.picks`, `ChatDraft.includePageContext`,
// `ChatDraft.appUse`), the picker, refusals and the observed pick states here. Plain TS without JSX.
//
// The draft's picks are its chips (`composer-draft.ts`): elements, and the application nodes,
// files and catalog components Helm's Projection tab and `@` list added. Nodes go in the
// command's `applicationNodes`, independent of the page; every chip goes as a typed reference
// beside the text its spelling stands in. Only element picks take part in the page's picker, the
// element cap and the page capture. A pick lands as a chip at the caret the composer last had.
//
// A chat with a mounted picks part registers with the page's picker owner (`pick-owner.ts`): only
// the owner answers Ctrl held alone and has its picks highlighted, and a pick lands in the draft of
// the conversation the picker was started in. Automatic page context is sent only while a
// `ChatPageContext` is mounted in the chat and its switch is on; the draft's picks only while a
// picks part is mounted (a `<CompactChat>` of the same conversation sends none and keeps them).
// A message says the agent cannot use the app (`appUse: false`) only while an app-use part is
// mounted and its switch is off: a chat composed without one has the default, on.
// Picks work whenever the page is available, runtime tracking off included: such a pick carries
// its route and text with its source unavailable.
//
// An element picked with the button or with Ctrl held is `chosen`, not yet attached: its popover
// (`pick-popover.tsx`) attaches it, alone or with a comment, or removes the chip it already has.
// Attach alone ends a selection the button started; after a comment or a removal selecting goes
// on, and a Ctrl-held one ends at Ctrl's release. The `@` list's element row and "select again"
// attach directly and stop.
//
// Example: a draft holding two picks, one of whose nodes now renders other source, refuses Send
// with KST_PAGE_SELECTION_STALE naming that pick's position; the user selects it again or removes it.

import {
  PAGE_CONTEXT_MAX_SELECTIONS,
  type ChatWriteBasisV1,
  type PageContextSnapshotV1,
} from "@karst/atlas";
import {
  installedPageObservation,
  type PageObservationRuntime,
} from "@karst/client-runtime/page-observation";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import type { ChatController, ChatSendResult } from "./chat-controller";
import { useChatDraft } from "./chat-draft";
import {
  NODE_PICKS_MAX,
  elementPickNumber,
  isElementPick,
  isNodePick,
  type ChatElementPick,
  type ChatPick,
} from "./chat-pick";
import { HELM_REFERENCES_MAX, type HelmReferenceV1 } from "./chat-references";
import {
  appendComment,
  insertChips,
  removeChipAt,
  replaceChip,
  serializeDraft,
  withoutFinalChipSpace,
  type ChipDraft,
} from "./composer-draft";
import {
  chatComposerStore,
  draftChips,
  withChips,
  type ChatDraft,
  type ChatDraftKey,
  type ChatSubmissionRecord,
} from "./composer-store";
import {
  captureElementContext,
  capturePageContext,
  pageAvailability,
  pickerSelectable,
  pickLabel,
  pickOwnerNotice,
  pickState,
  pickSummary,
  sameElementPick,
  stalePicksNotice,
  type ChatPageAvailability,
  type ChatPickState,
} from "./page-picks";
import type { PageHighlightBox } from "./page-highlight";
import { pagePickOwner, type PickOwnerClient } from "./pick-owner";
import type { HelmApplicationNodeV1 } from "./protocol";

/** The element its popover is open for. */
export interface ChosenElement {
  readonly element: Element;
  /** Its source as resolved when it was picked. */
  readonly pick: ChatElementPick;
  /** The draft's chip that already stands for it; null when none does. */
  readonly attached: ChatPick | null;
}

export interface ChatPicksModel {
  /** The draft's picks, element and node; the same array while they are unchanged. */
  readonly picks: Accessor<readonly ChatPick[]>;
  /** Each pick's state on this page now, by position; a node pick has none (`node`). */
  readonly states: Accessor<readonly ChatPickState[]>;
  /** The draft's page-context setting (on by default). */
  readonly includePageContext: Accessor<boolean>;
  setIncludePageContext(on: boolean): void;
  /** The draft's "Agent can use the app" setting (on by default). */
  readonly appUse: Accessor<boolean>;
  setAppUse(on: boolean): void;
  /** Whether this page offers page context to this chat now. */
  readonly availability: Accessor<ChatPageAvailability>;
  /** Why no element can be picked now; null when one can. */
  readonly pickUnavailable: Accessor<string | null>;
  /** A picker started for this chat runs. */
  readonly selecting: Accessor<boolean>;
  /**
   * The picker that runs was started by the person: the Select element button, the `@` list's
   * element row, "select again". One Ctrl held alone started is not: a shortcut's next key ends it.
   */
  readonly selectionStarted: Accessor<boolean>;
  /** The last pick or Send refusal of this chat, as text; null when none. */
  readonly error: Accessor<string | null>;
  /** Clears `error` (the person dismissed it or changed the draft). */
  clearError(): void;
  /** The owner notice of a pick none of whose links the chat writes (KST_PAGE_SELECTION_OUTSIDE_CHAT), or null. */
  ownerNotice(pick: ChatPick): string | null;
  /** Starts the page's picker for this chat, whose picks are `chosen`; while one runs, stops it. */
  select(): void;
  /** Picks one element that attaches directly, in place of `replace` when given (a stale pick selected again). */
  selectOne(replace?: ChatPick): void;
  /** The picked element whose popover is open; null when none is. */
  readonly chosen: Accessor<ChosenElement | null>;
  /**
   * Attaches the chosen element: a chip at the caret, or with `comment` a last line of the draft
   * holding the chip and the comment. Without a comment it ends a selection the person started
   * (`selectionStarted`). A refusal (the limit, or a comment on an element attached meanwhile) is
   * `error`, keeps it chosen and answers false.
   */
  attachChosen(comment?: string): boolean;
  /** Takes the chosen element's chip out of the draft. */
  removeChosen(): void;
  /** Closes the popover, ends selecting and hands the element to `ChatController.editElement`. */
  editChosen(): void;
  /** Closes the popover, changing nothing. */
  dismissChosen(): void;
  /**
   * The comment as written so far. While it holds text, picking another element changes nothing,
   * and what closes the popover without the person's Cancel or Esc puts it in the draft.
   */
  holdChosen(comment: string): void;
  /** This chat's composer took focus: it owns the page's picker. */
  focus(): void;
  /** Reads the page's availability again (it changes as the application starts or stops). */
  refresh(): void;
  /**
   * The composer's caret (a text offset) a pick lands at, and where it goes after the pick (`land`);
   * call under its owner.
   */
  useCaret(read: () => number | null, land: (offset: number) => void): void;
  /** A picks part is mounted (call under its owner): the chat takes part in the page's picker. */
  mountPicks(): void;
  /** A page-context part is mounted (call under its owner): automatic context is sent while its switch is on. */
  mountPageContext(): void;
  /** An app-use part is mounted (call under its owner): the message says when its switch is off. */
  mountAppUse(): void;
  /**
   * The message `draft` sends: its text with each chip spelled, the chips' references, the page
   * context, the nodes they index, and `appUse: false` while a mounted app-use switch is off. No
   * `pageContext` without picks or automatic context; null when it cannot be sent now (the reason
   * is `error`), as when a chat without a picks part holds chips. Captured once per send, retries
   * included.
   */
  prepare(draft: ChatDraft): {
    readonly message: string;
    readonly pageContext?: PageContextSnapshotV1;
    readonly applicationNodes?: readonly HelmApplicationNodeV1[];
    readonly references?: readonly HelmReferenceV1[];
    readonly appUse?: false;
    /** Every chip's pick the message carries, in order. */
    readonly picks: readonly ChatPick[];
  } | null;
  /** After a send was answered: a `reselect-page-element` refusal marks the refused picks stale. */
  sent(result: ChatSendResult, record: ChatSubmissionRecord): void;
  /** `draft` with `record`'s picks returned after its own; over the cap, Send asks to remove some. */
  restore(draft: ChatDraft, record: ChatSubmissionRecord): ChatDraft;
}

const tooManyPicks = (count: number): string =>
  count > PAGE_CONTEXT_MAX_SELECTIONS
    ? `A message carries at most ${String(PAGE_CONTEXT_MAX_SELECTIONS)} selected elements. Remove ${String(count - PAGE_CONTEXT_MAX_SELECTIONS)} to send.`
    : `A message carries at most ${String(PAGE_CONTEXT_MAX_SELECTIONS)} selected elements.`;

const tooManyNodes = `A message carries at most ${String(NODE_PICKS_MAX)} selected application nodes. Remove some to send.`;

const tooManyChips = (count: number): string =>
  `A message carries at most ${String(HELM_REFERENCES_MAX)} references. Remove ${String(count - HELM_REFERENCES_MAX)} to send.`;

/** A chat whose composer shows no picks part sends none: it refuses rather than drop its chips. */
const CHIPS_NOT_SENT =
  "This composer does not send references. Remove them to send, or send from the chat that shows them.";

/** Another element was picked while the popover holds a written comment. */
const COMMENT_FIRST = "Add or cancel the comment first.";
const ALREADY_ATTACHED = "This element is already attached.";

/**
 * The draft the page's last comment left, and where its line and those of the comments right before
 * it start; page memory, since two composers can show one draft.
 */
let commented: { readonly text: string; readonly lines: readonly number[] } | undefined;
const noteComment = (before: string, next: { readonly text: string; readonly line: number }) => {
  const earlier = commented?.text === before ? commented.lines : [];
  commented = { text: next.text, lines: [...earlier, next.line] };
};

const NO_PICKS: readonly ChatPick[] = Object.freeze([]);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The pick positions a host refusal asks the user to select again (`reselect-page-element`). */
function reselectPositions(result: ChatSendResult): readonly number[] {
  if (result.ok) return [];
  const repair =
    isObject(result.diagnostic) && isObject(result.diagnostic.repair)
      ? result.diagnostic.repair
      : undefined;
  if (repair?.id !== "reselect-page-element" || !isObject(repair.params)) return [];
  const selections = repair.params.selections;
  return Array.isArray(selections)
    ? selections.filter((at): at is number => Number.isSafeInteger(at) && (at as number) >= 0)
    : [];
}

/** The picks model of the chat `controller` shows. Call under the chat's owner. */
export function createChatPicks(
  controller: ChatController,
  noConversationReason: string,
): ChatPicksModel {
  const store = chatComposerStore();
  const draft = useChatDraft(controller.draftKey);
  const picks = createMemo(() => draft().picks ?? NO_PICKS);
  const includePageContext = createMemo(() => draft().includePageContext !== false);
  const appUse = createMemo(() => draft().appUse !== false);
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  // How the running picker started: Ctrl held alone, or the person's own start; null while none runs.
  const [picker, setPicker] = createSignal<"held" | "started" | null>(null, { ownedWrite: true });
  const selecting = (): boolean => picker() !== null;
  const [picksParts, setPicksParts] = createSignal(0, { ownedWrite: true });
  const [contextParts, setContextParts] = createSignal(0, { ownedWrite: true });
  const [appUseParts, setAppUseParts] = createSignal(0, { ownedWrite: true });
  const readAvailability = (
    hasConversation = controller.conversationId() !== null,
  ): ChatPageAvailability => {
    if (controller.pageUnavailable !== undefined)
      return { kind: "unavailable", reason: controller.pageUnavailable };
    // A chat whose first send generates its program has no conversation that page context could go to.
    if (!hasConversation && controller.newConversation === undefined)
      return { kind: "unavailable", reason: noConversationReason };
    return pageAvailability(typeof document === "undefined" ? undefined : document);
  };
  // The shown availability depends only on whether there is a conversation: a host whose
  // `conversationId` reads a view replaced on every state update (Helm's binding) re-reads no page
  // per streamed delta.
  const hasConversation = createMemo(() => controller.conversationId() !== null);
  // Shown as read at the last refresh: the application's mount gaining, changing or losing its
  // running version (the page's one watch, `pick-owner.ts`), focus, a pick, a Send. A pick and a
  // Send read it again themselves.
  const [reads, setReads] = createSignal(0, { ownedWrite: true });
  const refresh = (): void => {
    setReads((count) => count + 1);
  };
  const availability = createMemo((): ChatPageAvailability => {
    reads();
    return readAvailability(hasConversation());
  });
  const pickReason = (page: ChatPageAvailability): string | null =>
    page.kind === "unavailable" ? page.reason : null;
  const pickUnavailable = (): string | null => pickReason(availability());

  // The chat's write basis, read when a pick starts. Unknown until read, or when it cannot be
  // read: no owner notice shows then; the host judges at Send.
  const [writeBasis, setWriteBasis] = createSignal<
    { readonly key: ChatDraftKey; readonly basis: ChatWriteBasisV1 } | undefined
  >(undefined, { ownedWrite: true });
  const currentWriteBasis = (): ChatWriteBasisV1 | undefined => {
    const known = writeBasis();
    return known !== undefined && known.key === controller.draftKey() ? known.basis : undefined;
  };
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const readWriteBasis = (key: ChatDraftKey): void => {
    const read = controller.writeBasis;
    if (read === undefined) return;
    void read().then(
      (basis) => {
        if (basis !== undefined && mounted) setWriteBasis({ key, basis });
      },
      () => undefined,
    );
  };

  // The composer's caret, read when a pick lands and moved after it.
  let caret:
    | { readonly read: () => number | null; readonly land: (offset: number) => void }
    | undefined;
  const attach = (
    key: ChatDraftKey,
    pick: ChatElementPick,
    how: {
      readonly replace?: ChatPick | undefined;
      readonly comment?: string | undefined;
    } = {},
  ): boolean => {
    const { replace, comment } = how;
    let refused: number | undefined;
    const shown = key === untrack(controller.draftKey) ? caret : undefined;
    const at = shown?.read() ?? undefined;
    store.update(key, (current) => {
      const chips = draftChips(current);
      if (replace !== undefined && chips.picks.includes(replace))
        return withChips(current, replaceChip(chips, replace, pick));
      const elements = chips.picks.filter(isElementPick).length;
      if (elements >= PAGE_CONTEXT_MAX_SELECTIONS) {
        refused = elements;
        return current;
      }
      if (comment !== undefined) {
        const next = appendComment(chips, pick, comment);
        shown?.land(next.text.length);
        noteComment(chips.text, next);
        return withChips(current, next);
      }
      // Beside the last comment the chip takes a line of its own: on the comment's it would read as
      // part of it. The caret is at the comment's end, or where its line starts.
      let line = chips;
      let offset = Math.min(at ?? chips.text.length, chips.text.length);
      if (chips.text === commented?.text) {
        const apart = (end: number): ChipDraft => ({
          text: `${chips.text.slice(0, end)}\n${chips.text.slice(end)}`,
          picks: chips.picks,
        });
        if (offset === chips.text.length) {
          line = apart(offset);
          offset += 1;
        } else if (commented.lines.includes(offset)) line = apart(offset);
      }
      const next = insertChips(line, [pick], offset);
      // The caret goes after the chip and its space, so the next pick follows it.
      shown?.land(next.text.length - (line.text.length - offset));
      return withChips(current, next);
    });
    setError(refused === undefined ? null : tooManyPicks(refused));
    return refused === undefined;
  };

  // Picks of this page lifetime follow the observation: each committed
  // change re-reads whether a picked node is still rendered with the source it was picked with,
  // and the highlight follows. Nothing is polled; a stale pick is never moved to another node.
  // Keyed on the picks array, which typing keeps: a keystroke re-reads nothing.
  const [observed, setObserved] = createSignal(0, { ownedWrite: true });
  let subscribed:
    | { readonly observation: PageObservationRuntime; readonly stop: () => void }
    | undefined;
  createEffect(picks, (list) => {
    const observation = list.length > 0 ? installedPageObservation() : undefined;
    if (subscribed?.observation === observation) return;
    subscribed?.stop();
    subscribed =
      observation === undefined
        ? undefined
        : { observation, stop: observation.subscribe(() => setObserved((count) => count + 1)) };
  });
  // Picks the host judged stale at Send (`reselect-page-element`), by identity: a pick restored
  // from an earlier page lifetime has no node to re-read, so the host's judgment is the only one.
  const [refusedPicks, setRefusedPicks] = createSignal<readonly ChatPick[]>([], {
    ownedWrite: true,
  });
  const states = createMemo((): readonly ChatPickState[] => {
    observed();
    const observation = installedPageObservation();
    const refused = refusedPicks();
    return picks().map((item): ChatPickState =>
      item.kind !== "element"
        ? { kind: "node" }
        : refused.includes(item)
          ? { kind: "stale" }
          : pickState(observation, item),
    );
  });

  // The page's picker owner, while a picks part is mounted.
  const pageOwner = typeof document === "undefined" ? undefined : pagePickOwner(document);
  const unwatch = pageOwner?.watchApplication(refresh);
  let boxes: readonly PageHighlightBox[] = [];
  // The draft the running picker picks for, followed as it moves.
  let picking: ReturnType<typeof store.follow> | undefined;
  const stopped = (): void => {
    picking?.done();
    picking = undefined;
    setPicker(null);
  };
  const cancel = (): void => {
    if (pageOwner !== undefined) pageOwner.stop(client);
    stopped();
  };
  // The popover's element, with the draft it was picked for; a comment being written holds it.
  const [chosen, setChosen] = createSignal<
    (ChosenElement & { readonly draft: ReturnType<typeof store.follow> }) | null
  >(null, { ownedWrite: true });
  let written = "";
  const dismiss = (): void => {
    written = "";
    untrack(chosen)?.draft.done();
    setChosen(null);
    setError((shown) => (shown === COMMENT_FIRST || shown === ALREADY_ATTACHED ? null : shown));
  };
  // Closed by something else than the person's own choice: a written comment goes to its draft, the
  // caret left alone, without a chip where the element has one or the draft is full.
  const settle = (): void => {
    const open = untrack(chosen);
    if (open === null) return;
    const key = open.draft.key();
    if (written !== "") {
      const bare =
        attachedPick(key, open.element) !== null ||
        elementCount(key) >= PAGE_CONTEXT_MAX_SELECTIONS;
      store.update(key, (current) => {
        const next = appendComment(draftChips(current), bare ? null : open.pick, written);
        noteComment(draftChips(current).text, next);
        return withChips(current, next);
      });
    }
    dismiss();
  };
  const elementCount = (key: ChatDraftKey): number =>
    (store.get(key).picks ?? []).filter(isElementPick).length;
  // The draft's pick that already stands for `target`. A stale pick is selected again.
  // Judged on the draft and the page as they are now, not on `states`, which settles later.
  const attachedPick = (
    key: ChatDraftKey,
    target: Element,
    replace?: ChatPick,
  ): ChatPick | null => {
    const observation = installedPageObservation();
    const refused = untrack(refusedPicks);
    let captured: ChatElementPick | null | undefined;
    return (
      (store.get(key).picks ?? []).find((pick) => {
        if (pick === replace || pick.kind !== "element" || refused.includes(pick)) return false;
        const state = pickState(observation, pick);
        if (state.kind === "live") return state.node === target;
        if (state.kind === "stale" || pickSummary(pick).tag !== target.tagName.toLowerCase())
          return false;
        captured ??= captureElementContext(document, new URL(location.href), true, target);
        return captured !== null && sameElementPick(pick, captured);
      }) ?? null
    );
  };
  /** `direct`: the pick attaches and selecting stops, in place of `replace`; else it is `chosen`. */
  const start = (
    how: {
      readonly hold?: boolean;
      readonly direct?: { readonly replace?: ChatPick | undefined };
    } = {},
  ): void => {
    if (pageOwner === undefined || typeof document === "undefined") return;
    const { hold = false, direct } = how;
    const replace = direct?.replace;
    refresh();
    const reason = pickReason(untrack(readAvailability));
    // Ctrl is also every shortcut's modifier: holding it where nothing can be picked says nothing.
    if (reason !== null) {
      if (!hold) setError(reason);
      return;
    }
    const key = untrack(controller.draftKey);
    const count = elementCount(key);
    if (replace === undefined && count >= PAGE_CONTEXT_MAX_SELECTIONS) {
      if (!hold) setError(tooManyPicks(count));
      return;
    }
    // Without a mounted picks part no picker runs.
    if (unregister === undefined) return;
    readWriteBasis(key);
    const target = store.follow(key);
    pageOwner.start(client, hold, {
      selectable: (element) => pickerSelectable(document, element),
      label: (element) =>
        `${pickLabel(element)}${attachedPick(target.key(), element, replace) === null ? "" : " (attached)"}`,
      select: (element) => {
        const key = target.key();
        if (written !== "") {
          setError(COMMENT_FIRST);
          return;
        }
        // Another composer of this draft may put its comment, with this element, in it first.
        if (direct === undefined) pageOwner.opens(client);
        const attached = attachedPick(key, element, replace);
        // Never attached twice. Its click is still taken: let through, it would press the
        // application's own control.
        if (direct !== undefined && attached !== null) return;
        const captured = captureElementContext(document, new URL(location.href), true, element);
        if (captured === null) {
          if (!pageOwner.held(client)) cancel();
          setError("The selected element is unavailable for capture.");
          return;
        }
        // The pick goes with its whole source chain: the classifier or Pi chooses the link the
        // request means.
        if (direct === undefined) {
          dismiss();
          setError(null);
          setChosen({ element, pick: captured, attached, draft: store.follow(key) });
          return;
        }
        cancel();
        attach(key, captured, { replace });
      },
      cancel,
    });
    // After the start: it stops a picker this chat ran before, which ends `selecting`.
    picking = target;
    setPicker(hold ? "held" : "started");
  };
  const client: PickOwnerClient = {
    hold: () => {
      if (!untrack(selecting)) start({ hold: true });
    },
    stopped,
    settle,
    boxes: () => boxes,
  };
  createEffect(
    () => ({ rows: states(), open: chosen() }),
    ({ rows, open }) => {
      const list = untrack(picks);
      boxes = rows.flatMap((row, index): PageHighlightBox[] => {
        const pick = list[index];
        return row.kind === "live" && pick?.kind === "element"
          ? [
              {
                nodes: [row.node],
                label: String(elementPickNumber(list, pick)),
                tone: "selected",
              },
            ]
          : [];
      });
      if (open !== null && open.attached === null)
        boxes = [
          ...boxes,
          { nodes: [open.element], label: pickLabel(open.element), tone: "selected" },
        ];
      pageOwner?.redraw(client);
    },
  );
  // An open picker and popover belong to the draft they were started in: they follow it when it
  // moved to the new key (a blank chat's conversation was created), else they end.
  createEffect(
    () => controller.draftKey(),
    (key) => {
      if (picking?.key() !== key) cancel();
      else readWriteBasis(key);
      if (untrack(chosen)?.draft.key() !== key) settle();
    },
  );
  let unregister: (() => void) | undefined;
  createEffect(picksParts, (count) => {
    if (count > 0 && unregister === undefined && pageOwner !== undefined) {
      unregister = pageOwner.register(client);
      pageOwner.redraw(client);
    } else if (count === 0 && unregister !== undefined) {
      unregister();
      unregister = undefined;
    }
  });
  onCleanup(() => {
    unregister?.();
    unwatch?.();
    subscribed?.stop();
  });

  const sendsAutomatic = (current: ChatDraft): boolean =>
    untrack(contextParts) > 0 && current.includePageContext !== false;
  return {
    picks,
    states,
    includePageContext,
    setIncludePageContext(on) {
      store.update(untrack(controller.draftKey), (current) => {
        const { includePageContext: _, ...rest } = current;
        return on ? rest : { ...rest, includePageContext: false };
      });
      setError(null);
    },
    appUse,
    setAppUse(on) {
      store.update(untrack(controller.draftKey), (current) => {
        const { appUse: _, ...rest } = current;
        return on ? rest : { ...rest, appUse: false };
      });
    },
    availability,
    pickUnavailable,
    selecting,
    selectionStarted: () => picker() === "started",
    error,
    clearError() {
      setError(null);
    },
    ownerNotice: (pick) =>
      pick.kind === "element" ? pickOwnerNotice(pick, currentWriteBasis()) : null,
    select() {
      if (untrack(selecting)) cancel();
      else start();
    },
    selectOne(replace) {
      settle();
      start({ direct: { replace } });
    },
    chosen,
    attachChosen(comment) {
      const open = untrack(chosen);
      if (open === null) return true;
      // Attached meanwhile elsewhere (another composer of this chat): never twice.
      const key = open.draft.key();
      const again = attachedPick(key, open.element) !== null;
      if (again && comment !== undefined) {
        setError(ALREADY_ATTACHED);
        return false;
      }
      if (!again && !attach(key, open.pick, { comment })) return false;
      dismiss();
      if (
        (comment === undefined && untrack(picker) === "started") ||
        elementCount(key) >= PAGE_CONTEXT_MAX_SELECTIONS
      )
        cancel();
      return true;
    },
    removeChosen() {
      const open = untrack(chosen);
      if (open === null) return;
      store.update(open.draft.key(), (current) => {
        const chips = draftChips(current);
        const index = open.attached === null ? -1 : chips.picks.indexOf(open.attached);
        return index < 0 ? current : withChips(current, removeChipAt(chips, index));
      });
      dismiss();
    },
    editChosen() {
      const open = untrack(chosen);
      if (open === null) return;
      dismiss();
      cancel();
      controller.editElement?.(open.element);
    },
    dismissChosen: dismiss,
    holdChosen(comment) {
      written = comment.trim();
    },
    useCaret(read, land) {
      const held = { read, land };
      caret = held;
      onCleanup(() => {
        if (caret === held) caret = undefined;
      });
    },
    focus() {
      if (unregister !== undefined) pageOwner?.focus(client);
    },
    refresh,
    mountPicks() {
      setPicksParts((count) => count + 1);
      onCleanup(() => {
        settle();
        setPicksParts((count) => count - 1);
      });
    },
    mountPageContext() {
      setContextParts((count) => count + 1);
      onCleanup(() => setContextParts((count) => count - 1));
    },
    mountAppUse() {
      setAppUseParts((count) => count + 1);
      onCleanup(() => setAppUseParts((count) => count - 1));
    },
    prepare(current) {
      const all = current.picks ?? NO_PICKS;
      // Picks go only from a chat that shows them; a draft holding chips there is not sent without them.
      if (all.length > 0 && untrack(picksParts) === 0) {
        setError(CHIPS_NOT_SENT);
        return null;
      }
      if (all.length > HELM_REFERENCES_MAX) {
        setError(tooManyChips(all.length));
        return null;
      }
      const list = all.filter(isElementPick);
      const nodes = all.filter(isNodePick);
      if (nodes.length > NODE_PICKS_MAX) {
        setError(tooManyNodes);
        return null;
      }
      // A mount whose first send generates its program has no conversation to list the nodes for.
      if (
        nodes.length > 0 &&
        controller.conversationId() === null &&
        controller.newConversation === undefined
      ) {
        setError(`${noConversationReason} Remove the application nodes to send.`);
        return null;
      }
      // Each chip's spelling and reference; an element indexes the page context's selections and a
      // node the nodes, both in chip order.
      const serialized = serializeDraft(withoutFinalChipSpace(draftChips(current)));
      let elementAt = 0;
      let nodeAt = 0;
      const references = all.map((pick, index): HelmReferenceV1 => {
        const spelling = serialized.spellings[index]!;
        switch (pick.kind) {
          case "element":
            return { kind: "element", spelling, selection: elementAt++ };
          case "node":
            return { kind: "node", spelling, node: nodeAt++ };
          case "file":
            return { kind: "file", spelling, path: pick.path };
          case "catalog":
            return { kind: "catalog", spelling, name: pick.name };
        }
      });
      const prepared = (page: { readonly pageContext?: PageContextSnapshotV1 }) => ({
        ...page,
        message: all.length === 0 ? current.text : serialized.message,
        picks: all,
        ...(references.length === 0 ? {} : { references }),
        ...(untrack(appUseParts) > 0 && current.appUse === false ? { appUse: false as const } : {}),
        ...(nodes.length === 0
          ? {}
          : {
              applicationNodes: nodes.map((node) => ({
                id: node.id,
                kind: node.nodeKind,
                name: node.name,
              })),
            }),
      });
      const automatic = sendsAutomatic(current);
      if (list.length === 0 && !automatic) {
        setError(null);
        return prepared({});
      }
      // A restored draft can hold more picks than a message carries: the user chooses which go.
      if (list.length > PAGE_CONTEXT_MAX_SELECTIONS) {
        setError(tooManyPicks(list.length));
        return null;
      }
      // A pick whose node was disposed or moved to a successor's source is selected again, never resent as is.
      const stale =
        list.length === 0
          ? []
          : untrack(states).flatMap((row, index) => (row.kind === "stale" ? [index] : []));
      if (stale.length > 0) {
        setError(stalePicksNotice(stale));
        return null;
      }
      const shown = untrack(availability);
      refresh();
      const page = untrack(readAvailability);
      if (page.kind === "unavailable") {
        if (list.length > 0) {
          setError(
            `The selected elements could not be attached (${page.reason}). Remove them to send.`,
          );
          return null;
        }
        // The switch showed on: the message never goes silently without the context it promised.
        // Now the switch shows why none goes, and a retry sends without it.
        if (automatic && shown.kind === "available") {
          setError(
            `Page context is unavailable (${page.reason}). Retry, or turn off Include page context.`,
          );
          return null;
        }
        setError(null);
        return prepared({});
      }
      // Explicit picks keep the source they were resolved to when picked; automatic context is
      // captured now. A failed capture keeps the draft.
      const captured = capturePageContext(document, true, list, automatic);
      if (captured.kind === "unavailable") {
        setError(
          automatic
            ? `Page context is unavailable (${captured.reason}). Retry, or turn off Include page context.`
            : `The selected elements could not be attached (${captured.reason}). Retry, or remove them.`,
        );
        return null;
      }
      setError(null);
      return captured.kind === "page" ? prepared({ pageContext: captured.snapshot }) : prepared({});
    },
    // Runs after the refusal settled: the refused picks are back in the shown draft (after any added
    // meanwhile), or in a failed record. The notice names their positions in the draft as shown.
    sent(result, record) {
      const reselect = reselectPositions(result);
      if (reselect.length === 0) return;
      // The host numbers the page context's selections: the element picks, in order.
      const sentPicks = (record.picks ?? []).filter(isElementPick);
      const refused: readonly ChatPick[] = reselect.flatMap((at) => sentPicks[at] ?? []);
      setRefusedPicks((known) => [...known, ...refused.filter((pick) => !known.includes(pick))]);
      const shown = store.get(untrack(controller.draftKey)).picks ?? [];
      const positions = shown.flatMap((pick, index) => (refused.includes(pick) ? [index] : []));
      if (positions.length > 0) setError(stalePicksNotice(positions));
    },
    // `current`'s text ends with the record's, whose chips follow the draft's own picks.
    restore(current, record) {
      const restored = record.picks ?? [];
      if (restored.length === 0) return current;
      const own = current.picks ?? NO_PICKS;
      let merged: ChipDraft = { text: current.text, picks: [...own, ...restored] };
      // A node already picked stays once: the record's copy leaves with its chip.
      const known = new Set(own.filter(isNodePick).map((pick) => pick.id));
      let skipped = 0;
      for (let index = restored.length - 1; index >= 0; index -= 1) {
        const pick = restored[index]!;
        if (isNodePick(pick) && known.has(pick.id))
          merged = removeChipAt(merged, own.length + index);
      }
      for (const pick of merged.picks.slice(own.length)) {
        if (!isNodePick(pick)) continue;
        if (known.size >= NODE_PICKS_MAX) skipped += 1;
        known.add(pick.id);
      }
      const held = merged.picks.filter(isElementPick).length;
      if (held > PAGE_CONTEXT_MAX_SELECTIONS) setError(tooManyPicks(held));
      else if (skipped > 0) setError(tooManyNodes);
      return withChips(current, merged);
    },
  };
}
