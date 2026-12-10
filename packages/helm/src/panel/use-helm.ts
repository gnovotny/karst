// `HelmBinding`: the panel's only view of Helm, a Solid
// adapter that follows the selected conversation on the page's `ConversationsChannel`.

import type { PageContextSnapshotV1 } from "@karst/atlas";
import { createSignal, onCleanup, onSettled, type Accessor } from "solid-js";

import {
  ownConversationForkDataV1,
  type HelmApplicationNodeV1,
  type HelmReferenceV1,
  type HelmCommandV1,
  type HelmClassifierFormValuesV1,
  type HelmFileAttachmentV1,
  type HelmImageAttachmentV1,
  type HelmMessageAppV1,
  type HelmRouteV1,
} from "@karst/chat/protocol";
import { initialHelmState, type HelmState } from "@karst/chat/state";
import { chatComposerStore, NEW_CHAT_DRAFT } from "@karst/chat/composer-store";
import type {
  ConversationAttachmentRead,
  ConversationAttachmentTarget,
  HelmCommandFailure,
  HelmCommandResult,
  HelmLink,
  ConversationCreateResult,
  ConversationListResult,
  ConversationsChannel,
  ConversationView,
} from "@karst/chat/binding";
import type { ConversationSelection } from "./selection";
import { createSnapshotFields, createSnapshotSignal } from "@karst/chat/snapshot-signal";
import { HELM_STATE_KEYS } from "@karst/chat/state-fields";

/**
 * How long a streamed delta waits for an animation frame before it publishes anyway: frames pause
 * in a hidden tab.
 */
export const STREAMED_PUBLISH_FALLBACK_MS = 100;

/** A message's images and text files (`HelmImageAttachmentV1`, `HelmFileAttachmentV1`). */
interface HelmInputAttachments {
  readonly images?: readonly HelmImageAttachmentV1[];
  readonly files?: readonly HelmFileAttachmentV1[];
}

/**
 * The three Pi submission modes; `pageContext` is the page captured when the message was sent,
 * `applicationNodes` the nodes attached to it, `references` what each chip's spelling names,
 * `images` and `files` its attachments, and `appUse` and `noApp` what it says of the app
 * (`HelmMessageAppV1`).
 */
export type HelmInput = (
  | {
      readonly kind: "prompt";
      readonly message: string;
      readonly classifierForm?: HelmClassifierFormValuesV1;
      readonly pageContext?: PageContextSnapshotV1;
      readonly applicationNodes?: readonly HelmApplicationNodeV1[];
      readonly references?: readonly HelmReferenceV1[];
    }
  | {
      readonly kind: "steer";
      readonly message: string;
      readonly pageContext?: PageContextSnapshotV1;
      readonly applicationNodes?: readonly HelmApplicationNodeV1[];
      readonly references?: readonly HelmReferenceV1[];
    }
  | {
      readonly kind: "follow_up";
      readonly message: string;
      readonly pageContext?: PageContextSnapshotV1;
      readonly applicationNodes?: readonly HelmApplicationNodeV1[];
      readonly references?: readonly HelmReferenceV1[];
    }
) &
  HelmInputAttachments &
  HelmMessageAppV1;

/** An answer to a blocking extension dialog (`extension_ui_response` without its `type`). */
export type HelmExtensionUiResponse =
  | { readonly id: string; readonly value: string }
  | { readonly id: string; readonly confirmed: boolean }
  | { readonly id: string; readonly cancelled: true };

export interface HelmBindingView {
  /** The selected conversation; null before one is selected. */
  readonly conversationId: string | null;
  /** The selected conversation's state; the initial state until its first snapshot. */
  readonly state: HelmState;
  /**
   * A conversation is selected and its first snapshot has not arrived: `state` is the initial
   * state, not the conversation's. A transient failure shows in `conversationFailure` meanwhile.
   * False for a new chat.
   */
  readonly loading: boolean;
  readonly link: HelmLink;
  /** The latest stream failure; cleared when a record is applied. */
  readonly linkFailure: string | null;
  /** Why the selected conversation is not being delivered; null otherwise. */
  readonly conversationFailure: HelmCommandFailure | null;
  /** The latest request failure; cleared by the next success and by selecting. */
  readonly commandFailure: HelmCommandFailure | null;
}

export interface HelmBinding {
  readonly state: Accessor<HelmState>;
  /**
   * `state`'s fields: a reader of one re-runs only when it holds another value, not on every
   * streamed delta (`state-fields.ts`).
   */
  readonly stateFields: HelmState;
  readonly view: Accessor<HelmBindingView>;
  /** `view`'s fields, likewise. */
  readonly viewFields: HelmBindingView;
  readonly conversationId: Accessor<string | null>;
  /** Shows another conversation. Sends no command. */
  select(conversationId: string | null): void;
  /**
   * Creates a Helm conversation with the new chat's route and instruction set, moves the new chat's
   * draft to it and selects it.
   */
  create(): Promise<ConversationCreateResult>;
  /** The route the next created conversation starts with; null follows the project route. */
  readonly newChatRoute: Accessor<HelmRouteV1 | null>;
  setNewChatRoute(route: HelmRouteV1 | null): void;
  /** The instruction options the next created conversation starts with; null takes the project's. */
  readonly newChatInstructionSet: Accessor<readonly string[] | null>;
  setNewChatInstructionSet(selection: readonly string[] | null): void;
  /**
   * The instruction options this page created `conversationId` on or last set for it (null: the
   * project's); undefined when this page did neither, so the conversation list knows them.
   */
  instructionSetOf(conversationId: string): readonly string[] | null | undefined;
  /**
   * Gives the selected chat, while no message was sent in it, the instruction options `selection`
   * (`set_instruction_set`).
   */
  setInstructionSet(selection: readonly string[]): Promise<HelmCommandResult>;
  /** Forks the selected conversation at `entryId` and selects the fork. */
  fork(entryId: string): Promise<HelmCommandResult>;
  list(): Promise<ConversationListResult>;
  submit(input: HelmInput): Promise<HelmCommandResult>;
  respond(response: HelmExtensionUiResponse): Promise<HelmCommandResult>;
  /** Cancels the running turn and clears the host queue and Pi's queue (`cancel`, every conversation). */
  interrupt(): Promise<HelmCommandResult>;
  /** Sends `command` to the selected conversation. */
  command(command: HelmCommandV1): Promise<HelmCommandResult>;
  /** Sends `command` to `conversationId`, selected or not; only the selected one's failure shows. */
  commandIn(conversationId: string, command: HelmCommandV1): Promise<HelmCommandResult>;
  /** Reads an attachment `conversationId` keeps (`ConversationsChannel.attachment`). */
  attachment(
    conversationId: string,
    target: ConversationAttachmentTarget,
    signal?: AbortSignal,
  ): Promise<ConversationAttachmentRead>;
}

/**
 * Binds `channel` and `selection` to the calling component's owner: the selected conversation is
 * subscribed while selected, and the view is a signal updated on every change. A selected
 * conversation the service refuses as gone (`refused`: not in this project) is forgotten, so the
 * view shows a new chat; no other failure changes the selection. Cleanup releases the
 * subscription; the channel itself is not closed, so it outlives remounts.
 */
export function useHelmBinding(
  channel: ConversationsChannel,
  selection: ConversationSelection,
): HelmBinding {
  // Plain values carry the logic; the signal only renders (Solid batches signal writes).
  let current: HelmBindingView = Object.freeze({
    conversationId: null,
    state: initialHelmState,
    loading: false,
    ...channel.link(),
    conversationFailure: null,
    commandFailure: null,
  });
  let publish: ((next: HelmBindingView) => void) | undefined;
  // A streamed delta updates `current` at once and publishes at the next animation frame: the
  // replay delivers about 400 deltas a second, a screen shows about 60. Any other change publishes
  // at once, with the deltas pending before it, and the frame then has nothing left to publish.
  // Animation frames pause in a hidden tab, so a timer publishes after
  // `STREAMED_PUBLISH_FALLBACK_MS` if no frame came first.
  let frame: number | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const cancelPending = (): void => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(fallback);
    frame = undefined;
    fallback = undefined;
  };
  const publishNow = (): void => {
    cancelPending();
    publish?.(current);
  };
  const update = (changes: Partial<HelmBindingView>, streamed = false): void => {
    current = Object.freeze({ ...current, ...changes });
    if (!streamed || publish === undefined || typeof requestAnimationFrame !== "function") {
      publishNow();
      return;
    }
    if (fallback !== undefined) return;
    frame = requestAnimationFrame(publishNow);
    fallback = setTimeout(publishNow, STREAMED_PUBLISH_FALLBACK_MS);
  };

  let held: ConversationView | undefined;
  let stopHeld: (() => void) | undefined;
  const follow = (conversationId: string | null): void => {
    stopHeld?.();
    held?.release();
    held = undefined;
    stopHeld = undefined;
    if (conversationId === null) {
      update({
        conversationId,
        state: initialHelmState,
        loading: false,
        conversationFailure: null,
        commandFailure: null,
      });
      return;
    }
    const next = channel.subscribe(conversationId);
    held = next;
    const read = (): Partial<HelmBindingView> => {
      const state = next.state();
      // A transient failure shows while loading continues.
      return {
        state: state ?? initialHelmState,
        loading: state === null,
        conversationFailure: next.failure(),
      };
    };
    // The remembered selection is dropped; this binding follows what the selection names next even
    // before its own selection listener is installed.
    const forget = (): void => {
      if (selection.current() === conversationId) selection.select(null);
      if (held === next) follow(selection.current());
    };
    stopHeld = next.onChange((streamed) => {
      // A listener the channel had already copied may run after this conversation was left.
      if (held !== next) return;
      if (next.refused()) forget();
      else update(read(), streamed);
    });
    if (next.refused()) {
      forget();
      return;
    }
    // One change: a view never pairs the new id with the previous conversation's state.
    update({ conversationId, commandFailure: null, ...read() });
  };
  follow(selection.current());
  // Outside recorded signal values: the journal would hash the whole state on every change.
  const [view, setView] = createSnapshotSignal<HelmBindingView>(current);
  // Field by field as well: a streamed delta changes `state.messages`, which few readers read.
  const [viewFields, setViewFields] = createSnapshotFields(
    current,
    Object.keys(current) as (keyof HelmBindingView)[],
  );
  const [stateFields, setStateFields] = createSnapshotFields(current.state, HELM_STATE_KEYS);
  publish = (next) => {
    setView(next);
    setViewFields(next);
    setStateFields(next.state);
  };
  onCleanup(
    // Reads the selection again: a listener that forgot a refused id re-entrantly changed it.
    selection.subscribe(() => {
      const conversationId = selection.current();
      if (conversationId !== current.conversationId) follow(conversationId);
    }),
  );
  onCleanup(channel.onLink((next) => update({ link: next.link, linkFailure: next.linkFailure })));
  onCleanup(() => {
    cancelPending();
    stopHeld?.();
    held?.release();
  });
  // After mount: a link change `connect` delivers at once writes the view, which Solid refuses in
  // the component body (the History tab is the first to connect when it mounts before Helm's chat).
  onSettled(() => {
    channel.connect();
  });

  const settle = <T extends { readonly ok: boolean; readonly failure?: HelmCommandFailure }>(
    result: T,
  ): T => {
    update({ commandFailure: result.ok ? null : (result.failure ?? null) });
    return result;
  };
  const command = async (next: HelmCommandV1): Promise<HelmCommandResult> => {
    const conversationId = current.conversationId;
    if (conversationId === null) {
      return settle({
        ok: false,
        failure: {
          kind: "transport",
          requestId: null,
          command: next.type,
          message: "no conversation is selected",
        },
      });
    }
    return settle(await channel.command(conversationId, next));
  };
  // A new chat has no id to key a route override by: the choice is held and sent with its create,
  // as is its instruction set, which changes afterwards only until its first message.
  const [newChatRoute, setNewChatRoute] = createSignal<HelmRouteV1 | null>(null, {
    ownedWrite: true,
  });
  const [newChatInstructionSet, setNewChatInstructionSet] = createSignal<readonly string[] | null>(
    null,
    { ownedWrite: true },
  );
  // The options this page created chats on or set, by conversation id: the list may not show them yet.
  const [knownSets, setKnownSets] = createSignal<ReadonlyMap<string, readonly string[] | null>>(
    new Map(),
    { ownedWrite: true },
  );
  const rememberSet = (conversationId: string, selection: readonly string[] | null): void => {
    setKnownSets((known) => new Map(known).set(conversationId, selection));
  };
  // One create at a time: a second New while one runs joins it instead of creating another.
  let creating: Promise<ConversationCreateResult> | undefined;
  const create = (): Promise<ConversationCreateResult> => {
    creating ??= (async () => {
      const before = selection.current();
      const route = newChatRoute();
      const instructionSet = newChatInstructionSet();
      try {
        const result = settle(
          await channel.create(
            route === null && instructionSet === null
              ? undefined
              : {
                  kind: "helm",
                  ...(route === null ? {} : { route }),
                  ...(instructionSet === null ? {} : { instructionSet }),
                },
          ),
        );
        if (result.ok && newChatRoute() === route) setNewChatRoute(null);
        if (result.ok) rememberSet(result.conversationId, instructionSet);
        if (result.ok && newChatInstructionSet() === instructionSet) setNewChatInstructionSet(null);
        // The new chat's draft moves in the same step as the selection, so a composer never shows
        // the new id's empty draft first (that rewrite put the caret at 0).
        if (result.ok) chatComposerStore().move(NEW_CHAT_DRAFT, result.conversationId);
        // A selection made while the create ran wins.
        if (result.ok && selection.current() === before) selection.select(result.conversationId);
        return result;
      } finally {
        creating = undefined;
      }
    })();
    return creating;
  };
  return {
    state: () => viewFields.state,
    stateFields,
    view,
    viewFields,
    conversationId: () => viewFields.conversationId,
    select: (conversationId) => selection.select(conversationId),
    create,
    newChatRoute,
    setNewChatRoute,
    newChatInstructionSet,
    setNewChatInstructionSet,
    instructionSetOf: (conversationId) => {
      const known = knownSets();
      return known.has(conversationId) ? known.get(conversationId)! : undefined;
    },
    async setInstructionSet(selection) {
      const conversationId = current.conversationId;
      const result = await command({ type: "set_instruction_set", instructionSet: selection });
      if (result.ok && conversationId !== null) rememberSet(conversationId, selection);
      return result;
    },
    async fork(entryId) {
      const parent = current.conversationId;
      const result = await command({ type: "fork", entryId });
      if (!result.ok) return result;
      let forked: string;
      try {
        forked = ownConversationForkDataV1(result.response.data).conversationId;
      } catch {
        return settle({
          ok: false,
          failure: {
            kind: "transport",
            requestId: result.response.id,
            command: "fork",
            message: "the fork response names no conversation",
          },
        });
      }
      // A selection made while the fork ran wins.
      if (current.conversationId === parent) selection.select(forked);
      return result;
    },
    list: () => channel.list(),
    submit: (input) => {
      const page = {
        ...(input.pageContext === undefined ? {} : { pageContext: input.pageContext }),
        ...(input.applicationNodes === undefined
          ? {}
          : { applicationNodes: input.applicationNodes }),
        ...(input.references === undefined ? {} : { references: input.references }),
        ...(input.appUse === undefined ? {} : { appUse: input.appUse }),
        ...(input.noApp === undefined ? {} : { noApp: input.noApp }),
        ...(input.images === undefined ? {} : { images: input.images }),
        ...(input.files === undefined ? {} : { files: input.files }),
      };
      return command(
        input.kind === "prompt"
          ? {
              type: "prompt",
              message: input.message,
              ...(input.classifierForm === undefined
                ? {}
                : { classifierForm: input.classifierForm }),
              ...page,
            }
          : { type: input.kind, message: input.message, ...page },
      );
    },
    respond: (response) => command({ type: "extension_ui_response", ...response }),
    // Stop cancels: the running Pi or classifier turn aborts and the host queue clears with Pi's.
    interrupt: () => command({ type: "cancel" }),
    command,
    commandIn: async (conversationId, next) => {
      const result = await channel.command(conversationId, next);
      return conversationId === current.conversationId ? settle(result) : result;
    },
    attachment: (conversationId, target, signal) =>
      channel.attachment(conversationId, target, signal),
  };
}
