// The chat's authoring route picker.
// It shows the route the chat follows, preselecting the project route. Choosing the project route
// follows it; another route is this chat's override (`classifier_route`). A chat its first send
// creates holds the choice for its create (`ChatController.newConversation`).
//
// Example: an application chat opened with `open({ route: "agent" })` has `route.fixed` in its
// state. The picker shows Agent with its options disabled and "The application sets this chat's
// route."; it sends no `classifier_route`, which that chat refuses.
//
// Beside it, a Helm chat Send has yet to create picks its instruction options
// (`ChatInstructionSetPicker`). The route shown (`chatRouteShown`) also shapes its neighbours: on
// Classifier only the instruction picker hides and the model picker offers only the classifier.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";

import { Bot, Lock, Route, ScrollText, Split, Zap } from "@karst/catalog/icons";
import type { HelmCommandResult } from "./binding";
import { NO_CONVERSATION_REASON, useChat, type ChatController } from "./chat-controller";
import { useChatDraft, useChatSent } from "./chat-draft";
import {
  HELM_ROUTES,
  ownHelmRouteStateV1,
  type HelmRouteStateV1,
  type HelmRouteV1,
} from "./protocol";
import { launchStore } from "./launch-store";
import { createTabStorage } from "./tab-storage";
import type { SettingsChannel } from "./settings-channel";
import { InstructionOptionsControl } from "./instruction-options";
import {
  canonicalInstructionSelection,
  instructionSelectionTitle,
  sameInstructionSelection,
  type SettingsInstructionSetsV1,
} from "./settings-protocol";
import { SETTINGS_CHANGED_EVENT } from "./settings-events";

export const ROUTE_LABELS: Readonly<Record<HelmRouteV1, string>> = {
  agent: "Agent",
  "classifier-then-agent": "Classifier, then agent",
  "classifier-only": "Classifier only",
};

export const ROUTE_DESCRIPTIONS: Readonly<Record<HelmRouteV1, string>> = {
  agent: "The agent answers every prompt.",
  "classifier-then-agent": "The classifier tries first; the agent answers the rest.",
  "classifier-only": "The classifier answers; a prompt it cannot handle is refused.",
};

/**
 * The trigger's tooltip: the route's label, and "set by the application" when the route is fixed.
 * With no route known yet it reads "Route".
 */
export function routeTooltipText(route: HelmRouteV1 | null, fixed: boolean): string {
  const parts = [route === null ? "Route" : ROUTE_LABELS[route]];
  if (fixed) parts.push("set by the application");
  return parts.join(" · ");
}

/**
 * The route's Lucide icon: `bot`, `split`, `zap`, and `route` while none is known. The trigger's
 * copy marks the route shown (`selected`); each option carries its own.
 */
function RouteIcon(props: {
  readonly route: HelmRouteV1 | null;
  readonly selected?: boolean;
  readonly class?: string;
}): JSX.Element {
  const selected = (): string | undefined =>
    props.selected === true ? (props.route ?? "") : undefined;
  return (
    <Switch fallback={<Route class={props.class} data-conversation-selected-route={selected()} />}>
      <Match when={props.route === "agent"}>
        <Bot class={props.class} data-conversation-selected-route={selected()} />
      </Match>
      <Match when={props.route === "classifier-then-agent"}>
        <Split class={props.class} data-conversation-selected-route={selected()} />
      </Match>
      <Match when={props.route === "classifier-only"}>
        <Zap class={props.class} data-conversation-selected-route={selected()} />
      </Match>
    </Switch>
  );
}

type Loaded =
  | { readonly kind: "chat"; readonly state: HelmRouteStateV1 }
  | { readonly kind: "failed"; readonly message: string };

/** A refused or failed command as coded text. */
export function commandFailureText(
  result: Extract<HelmCommandResult, { readonly ok: false }>,
): string {
  const failure = result.failure;
  if (failure.kind !== "diagnostic") return failure.kind === "pi" ? failure.error : failure.message;
  const { code, message } = failure.diagnostic;
  return message.startsWith(`${code}:`) ? message : `${code}: ${message}`;
}

/**
 * The route each chat's route picker shows, read by the model and instruction set pickers beside
 * it: null while none is known or no route picker is mounted.
 */
const shownRoutes = new WeakMap<
  ChatController,
  readonly [() => HelmRouteV1 | null, (route: HelmRouteV1 | null) => void]
>();
function routeSignal(controller: ChatController) {
  let signal = shownRoutes.get(controller);
  if (signal === undefined) {
    signal = createSignal<HelmRouteV1 | null>(null, { ownedWrite: true });
    shownRoutes.set(controller, signal);
  }
  return signal;
}

/** The route `controller`'s route picker shows; null while none is known. */
export function chatRouteShown(controller: ChatController): () => HelmRouteV1 | null {
  return routeSignal(controller)[0];
}

export interface ChatRoutePickerProps {
  /** The settings routes a new chat reads its project route from; the page's by default. Read once. */
  readonly settings?: SettingsChannel | undefined;
}

/**
 * The route the chat follows and its choices. A fixed route (the state's `route.fixed`) shows
 * locked, with the reason. The route a chat follows comes from its state; a chat whose state names
 * none is read with `classifier_route` once its state arrived, and every opening after that reads
 * it again. Nothing is read before the state arrived.
 */
export function ChatRoutePicker(props: ChatRoutePickerProps = {}): JSX.Element {
  const { controller, fields } = useChat("ChatRoutePicker");
  const launch = launchStore(untrack(() => props.settings));
  const created = controller.newConversation;
  // The last launch answer shows until this page's read lands.
  const [projectRoute, setProjectRoute] = createSignal<HelmRouteV1 | null>(
    launch.last()?.route ?? null,
    { ownedWrite: true },
  );
  const [loaded, setLoaded] = createSignal<Loaded | null>(null, { ownedWrite: true });
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  // The route being loaded: its option shows `loading`, the others wait disabled.
  const [busy, setBusy] = createSignal<HelmRouteV1 | null>(null, { ownedWrite: true });
  const fixed = (): boolean => controller.conversationId() !== null && fields.route.fixed === true;
  const unavailable = (): string | null =>
    controller.conversationId() === null && created === undefined ? NO_CONVERSATION_REASON : null;
  let sequence = 0;
  const load = async (route?: HelmRouteV1 | null): Promise<void> => {
    const current = ++sequence;
    const conversationId = untrack(controller.conversationId);
    if (conversationId === null) {
      if (created === undefined) return;
      try {
        const { route } = await launch.read();
        if (current === sequence) setProjectRoute(route);
      } catch {
        if (current === sequence) setProjectRoute(null);
      }
      return;
    }
    // Before its state arrived the chat may be one whose application fixed its route, which
    // refuses the read. The author's route wins: there is nothing to read or choose.
    if (untrack(controller.state).session === null || untrack(fixed)) return;
    const result = await controller.command(
      route === undefined ? { type: "classifier_route" } : { type: "classifier_route", route },
    );
    if (current !== sequence) return;
    if (!result.ok) {
      setLoaded({ kind: "failed", message: commandFailureText(result) });
      return;
    }
    try {
      setLoaded({ kind: "chat", state: ownHelmRouteStateV1(result.response.data) });
    } catch {
      setLoaded({ kind: "failed", message: "The route response is malformed." });
    }
  };
  // A switch of conversation, or the stream reopening, starts over. The label then needs a read for
  // a new chat (its project route) or a chat whose state carries no route, once that state arrived.
  // A route that turns fixed drops what was read and any read in flight.
  let previous: string | undefined;
  createEffect(
    () =>
      JSON.stringify([
        controller.connected(),
        controller.conversationId(),
        controller.connected() &&
          (controller.conversationId() === null
            ? created !== undefined
            : fields.session !== null && fields.route.requested === null && !fixed()),
        fixed(),
      ]),
    (key) => {
      if (key === previous) return;
      const [connected, conversationId, wanted, locked] = JSON.parse(key) as [
        boolean,
        string | null,
        boolean,
        boolean,
      ];
      const last =
        previous === undefined
          ? undefined
          : (JSON.parse(previous) as [boolean, string | null, boolean, boolean]);
      previous = key;
      const moved = last === undefined || last[0] !== connected || last[1] !== conversationId;
      if (moved) {
        setOpen(false);
        setLoaded(null);
        sequence += 1;
      } else if (locked && !last[3]) {
        setLoaded(null);
        sequence += 1;
      }
      if (wanted && (last === undefined || moved || !last[2])) void load();
    },
  );
  const settingsChanged = (): void => {
    if (untrack(controller.connected)) void load();
  };
  document.addEventListener(SETTINGS_CHANGED_EVENT, settingsChanged);
  onCleanup(() => {
    sequence += 1;
    document.removeEventListener(SETTINGS_CHANGED_EVENT, settingsChanged);
  });

  const failure = (): string | null => {
    const current = loaded();
    return current?.kind === "failed" ? current.message : null;
  };
  const shown = (): HelmRouteV1 | null => {
    if (controller.conversationId() === null) return created?.route() ?? projectRoute();
    const current = loaded();
    return fields.route.requested ?? (current?.kind === "chat" ? current.state.route : null);
  };
  const project = (): HelmRouteV1 | null => {
    const current = loaded();
    return controller.conversationId() === null
      ? projectRoute()
      : current?.kind === "chat"
        ? current.state.projectRoute
        : null;
  };
  const choose = async (route: HelmRouteV1): Promise<void> => {
    const follows = route === project();
    if (controller.conversationId() === null) {
      created?.setRoute(follows ? null : route);
      setOpen(false);
      return;
    }
    setBusy(route);
    await load(follows ? null : route);
    setBusy(null);
    if (loaded()?.kind === "chat") setOpen(false);
  };
  const changeOpen = (next: boolean): void => {
    setOpen(next);
    // Settings can change the project route; opening reads it again.
    if (next) void load();
  };
  const publish = routeSignal(controller)[1];
  createEffect(shown, (route) => {
    publish(route);
  });
  const label = (): string => {
    const route = shown();
    return route === null ? "Route" : ROUTE_LABELS[route];
  };
  return (
    <Popover placement="top-start" open={open()} onOpenChange={changeOpen}>
      <Tooltip placement="top">
        <TooltipTrigger
          as={(trigger: Record<string, unknown>) => (
            <PopoverTrigger
              as={Button}
              variant="ghost"
              size="icon-sm"
              class="relative rounded-full"
              {...trigger}
            />
          )}
          type="button"
          data-conversation-action="route"
          data-conversation-route={shown() ?? ""}
          data-conversation-route-fixed={fixed() ? "" : undefined}
          aria-label={
            fixed() ? `${label()}, set by the application` : `${label()}, change authoring route`
          }
        >
          <RouteIcon route={shown()} selected />
          <Show when={fixed()}>
            <Lock class="absolute right-0.5 bottom-0.5 size-3! rounded-full bg-background p-px text-foreground" />
          </Show>
        </TooltipTrigger>
        <TooltipContent {...controller.overlayMarks}>
          {routeTooltipText(shown(), fixed())}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        {...controller.overlayMarks}
        data-conversation-route-picker=""
        aria-label="Authoring route"
        class="space-y-2 p-3 text-xs"
      >
        <Show
          when={unavailable()}
          fallback={
            <>
              <div class="space-y-1">
                <For each={HELM_ROUTES}>
                  {(route) => (
                    <Button
                      type="button"
                      variant={shown() === route ? "secondary" : "ghost"}
                      size="sm"
                      class="h-auto w-full items-start justify-start gap-2 whitespace-normal py-2 text-left [&>[role=status]]:mt-0.5"
                      disabled={(busy() !== null && busy() !== route) || fixed()}
                      loading={busy() === route}
                      data-conversation-route-option={route}
                      aria-pressed={String(shown() === route) as "true" | "false"}
                      onClick={() => void choose(route)}
                    >
                      {/* The spinner takes the icon's place while this route loads. */}
                      <Show when={busy() !== route}>
                        <RouteIcon route={route} class="mt-0.5" />
                      </Show>
                      <span class="min-w-0 break-words">
                        <span class="block text-foreground">{ROUTE_LABELS[route]}</span>
                        <span class="block text-xs font-normal text-muted-foreground">
                          {ROUTE_DESCRIPTIONS[route]}
                        </span>
                      </span>
                    </Button>
                  )}
                </For>
              </div>
              <Show when={fixed()}>
                <p data-conversation-route-reason="fixed" class="text-muted-foreground">
                  The application sets this chat's route.
                </p>
              </Show>
              <Show
                when={controller.conversationId() === null && (created?.route() ?? null) !== null}
              >
                <p data-conversation-route-held="" class="text-muted-foreground">
                  Applies to this chat when it starts.
                </p>
              </Show>
              <Show when={failure()}>
                {(message) => (
                  <p role="alert" data-conversation-error="route" class="text-destructive">
                    {message()}
                  </p>
                )}
              </Show>
            </>
          }
        >
          {(reason) => (
            <p data-conversation-route-reason="no-conversation" class="text-muted-foreground">
              {reason()}
            </p>
          )}
        </Show>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The instruction options beside the route picker, while the launch reply lists any. With no
 * conversation followed they are the ones the create starts with
 * (`ChatNewConversation.instructionSet`): the project's selection shows chosen, choosing it again
 * holds nothing, and a held selection the registry no longer composes is dropped. A followed
 * conversation's selection (`ChatController.instructionSet`) shows while it is known and nothing
 * was sent in the chat (no message, turn, pending send or sent message): each change sends the
 * chat's new selection. The list is read when the picker shows, and again on each opening. A
 * followed chat's showing is known only once its state arrives, so the tab remembers, per chat, the
 * selection it last showed (`INSTRUCTION_SET_SHOWN_KEY`): a reload shows that until the chat's
 * selection is known and confirms or drops it, instead of the icon arriving late and moving the row.
 *
 * Example: with options `coder` (group Approach, empty choice Balanced) and `probing`, a blank Helm
 * chat on the project's `[]` reads "Balanced"; checking Probing holds `["probing"]` ("Balanced ·
 * Probing"), and Send creates the chat with `instructionSet: ["probing"]`.
 */
/** Per tab: each followed chat's selection while its picker last showed, by conversation id. */
export const INSTRUCTION_SET_SHOWN_KEY = "karst.chat.instruction-set-shown.v2";
const shownStorage = createTabStorage([INSTRUCTION_SET_SHOWN_KEY]);

const isSelection = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string");

function readShown(): Record<string, readonly string[]> {
  try {
    const value: unknown = JSON.parse(shownStorage.read(INSTRUCTION_SET_SHOWN_KEY) ?? "{}");
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, readonly string[]] =>
        isSelection(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

/** Remembers `selection` as `conversationId`'s shown one, or with null forgets it. */
function writeShown(conversationId: string, selection: readonly string[] | null): void {
  const shown = readShown();
  const before = shown[conversationId];
  if (
    before === undefined
      ? selection === null
      : selection !== null && sameInstructionSelection(before, selection)
  )
    return;
  if (selection === null) delete shown[conversationId];
  else shown[conversationId] = selection;
  shownStorage.write(
    INSTRUCTION_SET_SHOWN_KEY,
    Object.keys(shown).length === 0 ? null : JSON.stringify(shown),
  );
}

export function ChatInstructionSetPicker(props: ChatRoutePickerProps = {}): JSX.Element {
  const { controller, fields } = useChat("ChatInstructionSetPicker");
  const launch = launchStore(untrack(() => props.settings));
  const choice = controller.newConversation?.instructionSet;
  const own = controller.instructionSet;
  const draft = useChatDraft(controller.draftKey);
  const sent = useChatSent(controller.draftKey);
  // A followed chat's options change until its first message: nothing sent, nothing on its way.
  // One run per streamed delta, here rather than in every reader.
  const noMessages = createMemo(() => fields.messages.length === 0);
  const unsent = (): boolean => {
    return (
      noMessages() &&
      fields.connection !== "running" &&
      fields.classifierTurn === null &&
      draft().pending.length === 0 &&
      sent().length === 0
    );
  };
  // The last launch answer shows until this page's read lands.
  const [sets, setSets] = createSignal<SettingsInstructionSetsV1 | null>(
    launch.last()?.instructionSets ?? null,
    { ownedWrite: true },
  );
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  let sequence = 0;
  const load = async (): Promise<void> => {
    const current = ++sequence;
    try {
      const { instructionSets } = await launch.read();
      if (current !== sequence) return;
      setSets(instructionSets);
      // A held selection the registry no longer composes would refuse every create: drop it.
      const held = choice?.current();
      if (
        held !== undefined &&
        held !== null &&
        typeof canonicalInstructionSelection(instructionSets, held) === "string"
      )
        choice?.set(null);
    } catch {
      if (current === sequence) setSets(null);
    }
  };
  // A new chat's options need only the launch reply, so they show before the stream connects; a
  // followed chat's need that chat's state.
  const wanted = (): boolean =>
    controller.conversationId() === null
      ? choice !== undefined
      : controller.connected() && own !== undefined && own.current() !== undefined && unsent();
  // Until a followed chat's selection is known: the one it showed when this tab last knew.
  const remembered = (): readonly string[] | undefined => {
    const id = controller.conversationId();
    if (id === null || own?.current() !== undefined) return undefined;
    return readShown()[id];
  };
  const offered = (): boolean => wanted() || remembered() !== undefined;
  // The stream reopening reads the list again. A rerun on the same key (a chat's selection
  // landing) leaves an open popover open.
  let lastKey: string | undefined;
  createEffect(
    () => `${String(offered())}:${String(controller.connected())}`,
    (key) => {
      if (key === lastKey) return;
      lastKey = key;
      sequence += 1;
      setOpen(false);
      if (key.startsWith("true:")) void load();
    },
  );
  onCleanup(() => {
    sequence += 1;
  });
  const shown = (): readonly string[] | null =>
    (controller.conversationId() === null ? choice?.current() : (own?.current() ?? remembered())) ??
    sets()?.projectDefault ??
    null;
  const title = (): string => {
    const known = sets();
    return known === null ? "" : instructionSelectionTitle(known, shown() ?? []);
  };
  // Once the chat's selection is known, what the picker shows replaces the memory: the chat's, or
  // the project's for a chat on it (null), or nothing.
  createEffect(
    () => {
      const id = controller.conversationId();
      if (id === null || !controller.connected() || own?.current() === undefined) return null;
      if (sets() === null) return null;
      return { id, selection: wanted() ? shown() : null };
    },
    (known) => {
      if (known !== null) writeShown(known.id, known.selection);
    },
  );
  // A followed chat's change on its way: the control stays disabled until its reply, since the
  // chat's selection, which the next change starts from, updates only then.
  const [changing, setChanging] = createSignal(false, { ownedWrite: true });
  const choose = (selection: readonly string[]): void => {
    if (controller.conversationId() !== null) {
      if (own === undefined || changing() || sameInstructionSelection(selection, shown() ?? []))
        return;
      setChanging(true);
      void own.set(selection).finally(() => setChanging(false));
      return;
    }
    const project = sets()?.projectDefault;
    choice?.set(
      project !== undefined && sameInstructionSelection(selection, project) ? null : selection,
    );
  };
  const changeOpen = (next: boolean): void => {
    setOpen(next);
    if (next) void load();
  };
  return (
    <Show
      when={
        offered() &&
        (sets()?.options.length ?? 0) >= 1 &&
        chatRouteShown(controller)() !== "classifier-only"
      }
    >
      <Popover placement="top-start" open={open()} onOpenChange={changeOpen}>
        <Tooltip placement="top">
          <TooltipTrigger
            as={(trigger: Record<string, unknown>) => (
              <PopoverTrigger
                as={Button}
                variant="ghost"
                size="icon-sm"
                class="relative rounded-full"
                {...trigger}
              />
            )}
            type="button"
            data-conversation-action="instruction-set"
            data-conversation-instruction-set={(shown() ?? []).join(",")}
            aria-label={`Instructions: ${title()}`}
          >
            <ScrollText />
          </TooltipTrigger>
          <TooltipContent {...controller.overlayMarks}>{`Instructions: ${title()}`}</TooltipContent>
        </Tooltip>
        <PopoverContent
          {...controller.overlayMarks}
          data-conversation-instruction-set-picker=""
          aria-label="Instructions"
          class="max-w-72 p-3"
        >
          <Show when={sets()}>
            {(known) => (
              <InstructionOptionsControl
                sets={known()}
                selection={shown() ?? []}
                onChange={choose}
                disabled={changing()}
              />
            )}
          </Show>
        </PopoverContent>
      </Popover>
    </Show>
  );
}
