// Pi-shaped transcript rendering: streamed markdown, collapsed thinking, Karst
// tool outcomes, and every unknown part, role and notice visible by its raw type.
// Full mode groups each turn (`docs/specs/helm.md#panel-and-composer`): its first
// bubble, the summary card, its entries (folded until the card expands, open rows always shown),
// then the final answer. With Helm's `ActivityPanelContext` and room, "Steps" shows the
// turn in Helm's side panel instead of expanding it. Compact mode renders message by message, one
// line per tool call.
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { Dynamic, type JSX } from "@solidjs/web";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  getOwner,
  onCleanup,
  runWithOwner,
  Show,
  untrack,
  useContext,
} from "solid-js";

import type {
  HelmClassifierRecordV1,
  HelmClassifierTurnV1,
  HelmNotice,
  HelmQuestion,
  HelmTreeV1,
  HelmWebSourceV1,
  JsonObject,
  JsonValue,
} from "./protocol";
import type {
  HelmAssistantMessage,
  HelmCustomMessage,
  HelmMessage,
  HelmOtherMessage,
  HelmPart,
  HelmSummaryMessage,
  HelmToolResultMessage,
  HelmUserMessage,
} from "./state";
import { readClassifierContextBlock } from "./classifier-context-block";
import { SentFiles, SentImage, SentImagesContext } from "./chat-attachment-views";
import { chipSentSpellings } from "./composer-chips";
import { sentMessage } from "./sent-references";
import { ClassifierContextView, ClassifierTraceView } from "./classifier-trace";
import {
  ClassifierQuestionForm,
  ClassifierQuestionText,
  type ClassifierAnswerHandler,
} from "./classifier-question-form";
import {
  classifierRecord,
  openClassifierQuestion,
  type ClassifierWaiting,
  type OpenClassifierRecord,
} from "./classifier-record";
import { continuationDetails, continuationRow } from "./plan";
import {
  liveStatusText,
  panelEntries,
  stopNotes,
  turnActivity,
  shownTurn,
  turnCardText,
  type ActivityTurn,
  type StopNote,
} from "./activity-model";
import {
  ActivityCard,
  ActivityList,
  ReasoningTimesContext,
  StopNoteLine,
  type ReasoningTimes,
  TextDisclosure,
  turnTimeLine,
  type HostActivityEntry,
} from "./activity-list";
import { QuestionsContext, RelayedForm } from "./questions";
import type { ChatSentMessage } from "./composer-store";
import { Markdown, PanelHighlighterContext } from "./markdown";
import { OverlayMarksContext } from "./overlay-marks";
import { DependencyChangesContext } from "./dependency-changes";
import { ProgramLinksContext } from "./program-links";
import { UserMessageActionsContext } from "./user-message-actions";
import type { BottomFollower } from "./follow-bottom";
import { ToolLine } from "./tool-card";
import {
  createTranscriptWindow,
  estimateMessageHeight,
  estimateTurnHeight,
  pinnedTurn,
  spokenText,
  TranscriptScrollContext,
  type TranscriptWindow,
} from "./transcript-window";
import { TranscriptSearchContext } from "./transcript-search";
import { isHiddenRecord } from "./turn-end";
import { messageWebSources, type MessageWebSources, WebSourcesRow } from "./web-sources";

/** Application transcripts show one line per tool call and hide tool result messages. */
const CompactContext = createContext(false);

/** The transcript's replies' web search sources (`messageWebSources`); null outside one. */
const WebSourcesContext = createContext<MessageWebSources | null>(null);

/** A compact transcript's stop line of a message, by key; null outside one. */
const StopNotesContext = createContext<((key: string) => StopNote | undefined) | null>(null);

/**
 * `stopNotes` over the whole transcript, read per message: one scan per messages array, kept in a
 * plain variable since an application's reactive journal hashes every memo's value.
 */
function transcriptStopNotes(props: TranscriptProps): (key: string) => StopNote | undefined {
  let cached: {
    readonly from: readonly HelmMessage[];
    readonly live: boolean;
    readonly notes: ReadonlyMap<string, StopNote>;
  } | null = null;
  return (key) => {
    const from = props.messages;
    const live = props.running === true;
    if (cached?.from !== from || cached.live !== live)
      cached = { from, live, notes: stopNotes(from, live) };
    return cached.notes.get(key);
  };
}

function json(value: JsonValue | undefined): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    // oxlint-disable-next-line typescript/no-base-to-string -- last-resort text when JSON.stringify throws
    return String(value);
  }
}

function PartView(props: { readonly part: HelmPart }): JSX.Element {
  const kind = untrack(() => props.part.kind);
  switch (kind) {
    case "text":
      return (
        <div data-helm-part="text">
          <Markdown
            text={(props.part as Extract<HelmPart, { kind: "text" }>).text}
            final={(props.part as Extract<HelmPart, { kind: "text" }>).final}
            paced
          />
        </div>
      );
    case "thinking": {
      const part = () => props.part as Extract<HelmPart, { kind: "thinking" }>;
      return (
        <div data-helm-part="thinking">
          <TextDisclosure
            label={part().redacted ? "Thinking (redacted)" : "Thinking"}
            text={part().text}
            tone="muted"
          />
        </div>
      );
    }
    case "image":
      return (
        <p data-helm-part="image" class="text-xs text-muted-foreground">
          [image {(props.part as Extract<HelmPart, { kind: "image" }>).mimeType}]
        </p>
      );
    case "tool":
      // Only the compact transcript renders parts one by one; full mode lists rows by turn.
      return <ToolLine part={props.part as Extract<HelmPart, { kind: "tool" }>} />;
    case "unknown":
      return (
        <p data-helm-part="unknown" class="text-xs text-muted-foreground font-mono">
          unknown part: {(props.part as Extract<HelmPart, { kind: "unknown" }>).rawType}
        </p>
      );
  }
}

function Parts(props: { readonly parts: readonly HelmPart[] }): JSX.Element {
  return (
    <For each={props.parts} keyed={(part: HelmPart) => `${part.key}/${part.kind}`}>
      {(part) => <PartView part={part()} />}
    </For>
  );
}

/**
 * One recorded classifier turn: the request as the user's bubble, the outcome, a pending question and the
 * expandable trace. Only the open question (the newest record's, a run's only while its run waits
 * on it) shows its form, unless another view on the page shows it; an older record shows its
 * question only, and the record that answered it shows the answer as its request.
 */
function ClassifierRecordView(props: {
  readonly record: HelmClassifierRecordV1;
  readonly open: boolean;
  readonly onAnswer?: ClassifierAnswerHandler | undefined;
  readonly onInput?: ((turnId: string, values: unknown) => void) | undefined;
  readonly turnRunning: boolean;
  /** `div` inside a turn's activity list; `li` in the compact transcript's list. */
  readonly tag?: "li" | "div";
}): JSX.Element {
  const questions = useContext(QuestionsContext);
  const deferral = (): string | null =>
    props.open ? (questions?.deferred?.(props.record.turnId) ?? null) : null;
  const live = (): boolean => props.open && props.onAnswer !== undefined && deferral() === null;
  return (
    <Dynamic
      component={props.tag ?? "li"}
      data-helm-message="classifier"
      data-classifier-turn={props.record.turnId}
      data-classifier-next={props.record.outcome.next}
      class="flex flex-col gap-2 text-sm"
    >
      <div
        data-classifier-request=""
        class="ml-6 rounded-lg bg-[var(--chat-message-fill,var(--color-background))] p-2 border border-border whitespace-pre-wrap break-words"
      >
        {props.record.request}
      </div>
      <p class="text-xs text-muted-foreground">The classifier ({props.record.route})</p>
      <p data-classifier-outcome="" class="whitespace-pre-wrap break-words">
        {props.record.outcome.summary}
      </p>
      <Show when={outcomeDiagnosticText(props.record.outcome)}>
        {(text) => <p class="text-xs text-destructive">{text()}</p>}
      </Show>
      <Show when={props.record.pending}>
        {(pending) => (
          <div
            data-classifier-question=""
            data-classifier-form={pending().form.kind}
            data-classifier-open={live() ? "" : undefined}
            role="group"
            aria-label={pending().question}
            class="flex flex-col gap-2"
          >
            <ClassifierQuestionText pending={pending()} />
            <Show
              when={live()}
              fallback={
                <Show when={deferral()}>
                  {(text) => (
                    <p role="status" class="text-xs text-muted-foreground">
                      {text()}
                    </p>
                  )}
                </Show>
              }
            >
              <RelayedForm formKey={`classifier:${props.record.turnId}`}>
                <ClassifierQuestionForm
                  record={untrack(() => props.record) as OpenClassifierRecord}
                  answer={(turnId, answer) => props.onAnswer!(turnId, answer)}
                  onInput={(values) => props.onInput?.(props.record.turnId, values)}
                  turnRunning={props.turnRunning}
                />
              </RelayedForm>
            </Show>
          </div>
        )}
      </Show>
      <ClassifierTraceView trace={props.record.trace} />
    </Dynamic>
  );
}

/**
 * A user prompt's text without the host blocks appended to it (`<karst-context>`,
 * `<karst-page-context>`, `<karst-attachments>`); the turn's activity view shows the first
 * (`TurnHostContextView`). Each `@` spelling the blocks name (`sent-references.ts`) is drawn as its
 * chip, and each file the attachments block lists as a chip under the text.
 */
function UserPartView(props: { readonly part: HelmPart }): JSX.Element {
  const context = createMemo(() =>
    props.part.kind === "text" ? readClassifierContextBlock(props.part.text) : undefined,
  );
  const references = createMemo(() =>
    props.part.kind === "text" ? sentMessage(props.part.text).references : [],
  );
  const [text, setText] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  createEffect(
    () => ({ element: text(), shown: references() }),
    ({ element, shown }) =>
      element === undefined || shown.length === 0 ? undefined : chipSentSpellings(element, shown),
  );
  return (
    <Show when={context()} fallback={<PartView part={props.part} />}>
      {(split) => (
        <div data-helm-part="text" ref={setText}>
          <Markdown
            text={split().message}
            final={(props.part as Extract<HelmPart, { kind: "text" }>).final}
          />
          <Show when={(split().attachments?.files.length ?? 0) > 0}>
            <SentFiles files={split().attachments!.files} />
          </Show>
        </div>
      )}
    </Show>
  );
}

function MessageView(props: {
  readonly message: HelmMessage;
  readonly openClassifier: string | null;
  readonly onClassifierAnswer?: ClassifierAnswerHandler | undefined;
  readonly onClassifierInput?: ((turnId: string, values: unknown) => void) | undefined;
  readonly classifierTurnRunning: boolean;
  /** `div` inside a turn's activity list; `li` in a transcript list. */
  readonly tag?: "li" | "div";
}): JSX.Element {
  const role = untrack(() => props.message.role);
  const tag = untrack(() => props.tag) ?? "li";
  switch (role) {
    case "user":
      return (
        <Dynamic
          component={tag}
          data-helm-message="user"
          class="ml-6 rounded-lg bg-[var(--chat-message-fill,var(--color-background))] p-2 text-base border border-border"
        >
          <For
            each={(props.message as Extract<HelmMessage, { role: "user" }>).parts}
            keyed={(part: HelmPart) => `${part.key}/${part.kind}`}
          >
            {(part) => <UserPartView part={part()} />}
          </For>
        </Dynamic>
      );
    case "assistant": {
      const message = () => props.message as HelmAssistantMessage;
      const notes = useContext(StopNotesContext);
      const sources = useContext(WebSourcesContext);
      const note = (): StopNote | undefined =>
        notes === null ? stopNotes([message()], false).get(message().key) : notes(message().key);
      return (
        <Dynamic
          component={tag}
          data-helm-message="assistant"
          data-stop-reason={message().stopReason}
          class="flex flex-col gap-2 text-base"
        >
          <Parts parts={message().parts} />
          <Show when={note()}>
            {(shown) => <StopNoteLine note={shown()} stopReason={message().stopReason} />}
          </Show>
          <Show when={sources?.of(message().key)}>
            {(shown) => <WebSourcesRow sources={shown()} />}
          </Show>
        </Dynamic>
      );
    }
    case "toolResult": {
      // The compact tool line already carries the call's status.
      if (useContext(CompactContext)) return null;
      const message = () => props.message as HelmToolResultMessage;
      return (
        <Dynamic
          component={tag}
          data-helm-message="toolResult"
          class="rounded-lg border border-border p-2 text-sm"
        >
          <p class="text-xs text-muted-foreground">
            tool result <span class="font-mono">{message().toolName}</span>
            {message().isError ? " (error)" : ""}
          </p>
          <Parts parts={message().parts} />
          <Show when={message().details !== undefined}>
            <TextDisclosure label="Details" text={json(message().details)} />
          </Show>
        </Dynamic>
      );
    }
    case "custom": {
      // A run's end record shows only as its turn card's duration; a key retry's, as its reply's line.
      if (isHiddenRecord(untrack(() => props.message))) return null;
      const message = () => props.message as HelmCustomMessage;
      const record = createMemo(() => classifierRecord(props.message));
      if (untrack(record) !== undefined) {
        return (
          <ClassifierRecordView
            record={record()!}
            open={props.openClassifier === record()!.turnId}
            onAnswer={props.onClassifierAnswer}
            onInput={props.onClassifierInput}
            turnRunning={props.classifierTurnRunning}
            tag={tag}
          />
        );
      }
      const continuation = createMemo(() => continuationDetails(props.message));
      if (untrack(continuation) !== undefined) {
        return (
          <Dynamic
            component={tag}
            data-helm-message="continuation"
            data-continuation-kind={continuation()!.kind}
            class="text-xs text-muted-foreground"
          >
            <p class="break-words">{continuationRow(continuation()!)}</p>
          </Dynamic>
        );
      }
      return (
        <Dynamic component={tag} data-helm-message="custom" class="text-sm">
          <p class="text-xs text-muted-foreground font-mono">{message().customType}</p>
          <Show when={message().display}>
            <Parts parts={message().parts} />
          </Show>
        </Dynamic>
      );
    }
    case "summary": {
      const message = () => props.message as HelmSummaryMessage;
      return (
        <Dynamic component={tag} data-helm-message="summary" class="text-sm">
          <TextDisclosure
            label={message().source === "compaction" ? "Compaction summary" : "Branch summary"}
            text={message().summary}
            tone="muted"
          />
        </Dynamic>
      );
    }
    case "other":
      // Pi 0.87 records the provider system prompt and tool declarations as `system` messages.
      // They are provider input, not conversation; the state keeps them, the transcript hides them.
      if ((props.message as HelmOtherMessage).rawRole === "system") return null;
      return (
        <Dynamic
          component={tag}
          data-helm-message="other"
          class="text-xs text-muted-foreground font-mono"
        >
          unknown message role: {(props.message as HelmOtherMessage).rawRole}
        </Dynamic>
      );
  }
}

export interface TranscriptProps {
  readonly messages: readonly HelmMessage[];
  readonly onClassifierAnswer?: ClassifierAnswerHandler;
  /**
   * The run question the conversation's host publishes; a run's record is open only while it
   * is named here. Absent: no run waits.
   */
  readonly classifierWaiting?: ClassifierWaiting;
  /** The conversation runs a classifier turn (`HelmState.classifierTurn` is set): an answered form waits for it. */
  readonly classifierTurnRunning?: boolean;
  /** The running classifier turn (`HelmState.classifierTurn`): its own live turn in full mode. */
  readonly classifierTurn?: HelmClassifierTurnV1 | null;
  /** The conversation's open questions (`HelmState.openQuestions`): their rows never fold. */
  readonly openQuestions?: readonly HelmQuestion[];
  /** Pi runs a turn (`HelmState.connection === "running"`): the last turn is live. */
  readonly running?: boolean;
  /** Pi compacts the context (`compactionRunning`): the live turn's status says so. */
  readonly compacting?: boolean;
  /**
   * The conversation tree (`HelmState.tree`): its web search records give a reply its Sources row.
   * Absent or null: no reply has one.
   */
  readonly tree?: HelmTreeV1 | null;
  /** Sent messages the log does not hold yet (`ChatComposerStore.sentIn`): bubbles after the log. */
  readonly outgoing?: readonly ChatSentMessage[];
  /** The open `input` form's current values (for the composer). */
  readonly onClassifierInput?: (turnId: string, values: unknown) => void;
  /** One line per tool call and no tool result messages (application transcripts). Read once. */
  readonly compact?: boolean;
  /** Full mode: what an empty conversation shows, centred (`ChatPanel.tsx:699-706`); none when absent. */
  readonly empty?: () => JSX.Element;
  /**
   * Full mode: receives the text of the one live status region (`BuildDetails.tsx:1300-1302`),
   * which the host places beside its log, not inside it.
   */
  readonly onLiveStatus?: (text: string) => void;
}

export function Transcript(props: TranscriptProps): JSX.Element {
  const compact = untrack(() => props.compact) === true;
  const sources = messageWebSources(
    () => props.messages,
    () => props.tree,
  );
  return (
    <>
      <WebSourcesContext value={sources}>
        {compact ? <CompactTranscript {...props} /> : <TurnTranscript {...props} />}
      </WebSourcesContext>
      <Show when={(props.outgoing ?? []).length > 0}>
        <ol data-chat-outgoing-list="" class="flex flex-col gap-3">
          <For each={props.outgoing ?? []} keyed={(message: ChatSentMessage) => message.id}>
            {(message) => <OutgoingBubble text={message().text} compact={compact} />}
          </For>
        </ol>
      </Show>
    </>
  );
}

/**
 * A sent message before the log holds it, shown as the person's bubble, muted and without its
 * actions: it has no entry to act on yet. Plain text: Markdown renders async, and a first render
 * of it would hold the send's update (the cleared input) until it loads.
 */
function OutgoingBubble(props: { readonly text: string; readonly compact: boolean }): JSX.Element {
  return props.compact ? (
    <li
      data-chat-outgoing=""
      class="ml-6 whitespace-pre-wrap break-words rounded-lg border border-border bg-[var(--chat-message-fill,var(--color-background))] p-2 text-base opacity-60"
    >
      {props.text}
    </li>
  ) : (
    <li data-chat-outgoing="" class="flex min-w-0 justify-end text-sm">
      <div class="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-none! border border-border bg-[var(--chat-message-fill,var(--color-background))] px-3.5 py-2 text-base leading-relaxed opacity-60">
        {props.text}
      </div>
    </li>
  );
}

function CompactTranscript(props: TranscriptProps): JSX.Element {
  const follower = useContext(TranscriptScrollContext);
  if (follower !== null) return <WindowedCompact {...props} follower={follower} />;
  // One scan per transcript change, not per message row.
  const openClassifier = createMemo(
    (): string | null =>
      openClassifierQuestion(props.messages, props.classifierWaiting ?? null)?.turnId ?? null,
  );
  return (
    <CompactContext value={true}>
      <StopNotesContext value={transcriptStopNotes(props)}>
        <ol data-helm-transcript="" class="flex flex-col gap-3">
          <For
            each={props.messages}
            keyed={(message: HelmMessage) => `${message.key}/${message.role}`}
          >
            {(message) => (
              <MessageView
                message={message()}
                openClassifier={openClassifier()}
                onClassifierAnswer={props.onClassifierAnswer}
                onClassifierInput={props.onClassifierInput}
                classifierTurnRunning={props.classifierTurnRunning === true}
              />
            )}
          </For>
        </ol>
      </StopNotesContext>
    </CompactContext>
  );
}

/**
 * A compact row that renders something: a tool result shows on its call's line, Pi's provider
 * input, a run's end record and a key retry's nowhere.
 */
function compactShown(message: HelmMessage): boolean {
  return (
    message.role !== "toolResult" &&
    !(message.role === "other" && message.rawRole === "system") &&
    !isHiddenRecord(message)
  );
}

/** Every message a turn holds, so a pinned turn pins its compact rows. */
function turnMessageKeys(turn: ActivityTurn): string[] {
  const keys = turn.firstBubble === null ? [] : [turn.firstBubble.key];
  for (const entry of turn.entries) {
    switch (entry.kind) {
      case "row": {
        const part = entry.row.part;
        if ("key" in part) keys.push(part.key.slice(0, part.key.lastIndexOf(":")));
        break;
      }
      case "text":
      case "thinking":
      case "image":
      case "unknown":
        keys.push(entry.messageKey);
        break;
      default:
        keys.push(entry.message.key);
    }
  }
  if (turn.finalAnswer !== null) keys.push(turn.finalAnswer.messageKey);
  return keys;
}

/**
 * The compact transcript in a `<CompactChat>`'s log: rows are messages, windowed as turns are
 * (2.2). A message of a pinned turn stays mounted; the status region reads an answer as it ends.
 */
function WindowedCompact(
  props: TranscriptProps & { readonly follower: BottomFollower },
): JSX.Element {
  const openClassifier = createMemo(
    (): string | null =>
      openClassifierQuestion(props.messages, props.classifierWaiting ?? null)?.turnId ?? null,
  );
  // Memos here hold keys and indexes only: an application's reactive journal hashes each memo's
  // value as it commits, and messages carry whole tool results.
  const keyOf = (message: HelmMessage): string => `${message.key}/${message.role}`;
  let indexed: { readonly from: readonly HelmMessage[]; readonly byKey: Map<string, HelmMessage> } =
    { from: [], byKey: new Map() };
  /** The shown messages by row key, rebuilt once per new messages array. */
  const messagesByKey = (messages: readonly HelmMessage[]): Map<string, HelmMessage> => {
    if (indexed.from !== messages)
      indexed = {
        from: messages,
        byKey: new Map(messages.filter(compactShown).map((message) => [keyOf(message), message])),
      };
    return indexed.byKey;
  };
  const keys = createMemo(() => [...messagesByKey(props.messages).keys()], {
    equals: sameItems,
  });
  let turns: readonly ActivityTurn[] = [];
  const dependencyChanges = useContext(DependencyChangesContext);
  const pinned = createMemo(
    (): readonly number[] => {
      turns = turnActivity(
        {
          messages: props.messages,
          openQuestions: props.openQuestions ?? [],
          classifierWaiting: props.classifierWaiting ?? null,
          classifierTurn: props.classifierTurn ?? null,
          running: props.running === true,
          compacting: props.compacting === true,
          dependencyEndings: dependencyChanges?.endings(),
        },
        turns,
      );
      const held = new Set(
        turns.flatMap((turn) => (pinnedTurn(turn) ? turnMessageKeys(turn) : [])),
      );
      return keys().flatMap((key, index) =>
        held.has(key.slice(0, key.lastIndexOf("/"))) ? [index] : [],
      );
    },
    { equals: sameItems },
  );
  const windowed = createTranscriptWindow({
    follower: untrack(() => props.follower),
    keys,
    estimate: (index, width) => {
      const key = untrack(keys)[index];
      const message = key === undefined ? undefined : indexed.byKey.get(key);
      return message === undefined ? 24 : estimateMessageHeight(message, width);
    },
    pinned,
    gap: 12,
  });
  // An assistant message seen streaming and now ended `stop`: its text is the answer to read (Q5).
  let streaming = new Set<string>();
  createEffect(
    () => props.messages,
    (messages) => {
      const now = new Set<string>();
      for (const message of messages) {
        if (message.role !== "assistant") continue;
        if (message.stopReason === "pending") now.add(message.key);
        else if (streaming.has(message.key) && message.stopReason === "stop") {
          const text = message.parts
            .flatMap((part) => (part.kind === "text" ? [part.text] : []))
            .join("\n")
            .trim();
          if (text !== "") props.onLiveStatus?.(spokenText(text));
        }
      }
      if ([...now].some((key) => !streaming.has(key))) props.onLiveStatus?.("");
      streaming = now;
    },
  );
  return (
    <CompactContext value={true}>
      <StopNotesContext value={transcriptStopNotes(props)}>
        <ol ref={windowed.list} data-helm-transcript="" aria-live="off" class="flex flex-col gap-3">
          <For each={windowed.rows()} keyed={(row) => row.key}>
            {(row) => {
              const key = untrack(row).key;
              const message = (): HelmMessage | undefined => messagesByKey(props.messages).get(key);
              let element: HTMLElement | undefined;
              onCleanup(() => element && windowed.forget(element));
              return (
                <Show when={message()}>
                  {(shownMessage) => (
                    <li
                      ref={(li: HTMLLIElement) => {
                        element = li;
                        windowed.measure(li);
                      }}
                      data-transcript-row={key}
                      aria-setsize={keys().length}
                      aria-posinset={windowed.index(key) + 1}
                      class="flex min-w-0 flex-col"
                    >
                      <MessageView
                        message={shownMessage()}
                        openClassifier={openClassifier()}
                        onClassifierAnswer={props.onClassifierAnswer}
                        onClassifierInput={props.onClassifierInput}
                        classifierTurnRunning={props.classifierTurnRunning === true}
                        tag="div"
                      />
                    </li>
                  )}
                </Show>
              );
            }}
          </For>
        </ol>
      </StopNotesContext>
    </CompactContext>
  );
}

/**
 * Where "Steps" shows a turn beside the chat: Helm's side panel. Helm provides it around
 * its transcript, since `@karst/chat` cannot import Helm; without it, or without room, the turn
 * expands in the chat.
 */
export interface ActivityPanel {
  /** It opens beside the chat (Helm's side panel), not over it (a dialog): the trigger's icon says so. */
  readonly sidebar: boolean;
  /** Whether the panel can show a turn now: Helm's chrome is there and the viewport has room. */
  available(): boolean;
  /** The key of the turn the panel shows, open or collapsed to its strip; null when none. */
  shown(): string | null;
  /**
   * Shows `content` for the turn `key`; restores the strip when it already holds that turn, and does
   * nothing while it is open on it. `content` renders outside the transcript's owner, so it carries
   * the contexts it reads. `restoreFocus` runs when the panel closes holding the focus. `live`
   * tells whether the turn still runs, so the panel can follow its growth.
   */
  view(
    key: string,
    content: () => JSX.Element,
    restoreFocus: () => void,
    live: () => boolean,
  ): void;
  /** The turn left the transcript: a panel showing it closes. */
  release(key: string): void;
}

export const ActivityPanelContext = createContext<ActivityPanel | null>(null);

/** Full mode: one keyed group per turn, from the activity model. */
function TurnTranscript(props: TranscriptProps): JSX.Element {
  // The previous turns go back in: a turn whose inputs did not change keeps its object, so a
  // streamed delta updates one `TurnView`. All of them, the hidden ones too: a turn is kept only
  // while the one before it is.
  let all: readonly ActivityTurn[] = [];
  const dependencyChanges = useContext(DependencyChangesContext);
  const turns = createMemo(() => {
    all = turnActivity(
      {
        messages: props.messages,
        openQuestions: props.openQuestions ?? [],
        classifierWaiting: props.classifierWaiting ?? null,
        classifierTurn: props.classifierTurn ?? null,
        running: props.running === true,
        compacting: props.compacting === true,
        dependencyEndings: dependencyChanges?.endings(),
      },
      all,
    );
    return all.filter(shownTurn);
  });
  const follower = useContext(TranscriptScrollContext);
  const panel = useContext(ActivityPanelContext);
  const owner = getOwner();
  const keys = createMemo(() => turns().map((turn) => turn.key), { equals: sameItems });
  let indexed: {
    readonly from: readonly ActivityTurn[];
    readonly byKey: Map<string, ActivityTurn>;
  } = { from: [], byKey: new Map() };
  /** A turn by key, tracking the turns; the index is rebuilt once per new turns array. */
  const turnOf = (key: string): ActivityTurn | undefined => {
    const now = turns();
    if (indexed.from !== now)
      indexed = { from: now, byKey: new Map(now.map((turn) => [turn.key, turn])) };
    return indexed.byKey.get(key);
  };
  // What outlives a mounted row (2.2): the in-chat expand and the reasoning times, by turn key.
  const kept = new Map<string, TurnState>();
  const stateOf = (key: string): TurnState => {
    let state = kept.get(key);
    if (state === undefined) {
      const [[expanded, setExpanded], [searched, setSearched]] = runWithOwner(owner, () => [
        createSignal(false, { ownedWrite: true }),
        createSignal(false, { ownedWrite: true }),
      ]);
      state = { expanded, setExpanded, searched, setSearched, reasoning: new Map() };
      kept.set(key, state);
    }
    return state;
  };
  // A turn that leaves the transcript drops its state, and a panel showing it closes.
  let known = new Set<string>();
  createEffect(keys, (next) => {
    const now = new Set(next);
    for (const key of known)
      if (!now.has(key)) {
        kept.delete(key);
        panel?.release(key);
      }
    known = now;
  });
  if (panel !== null) onCleanup(() => known.forEach((key) => panel.release(key)));
  const windowed =
    follower === null
      ? null
      : createTranscriptWindow({
          follower,
          keys,
          estimate: (index, width) => {
            const turn = untrack(turns)[index];
            return turn === undefined ? 24 : estimateTurnHeight(turn, width);
          },
          pinned: createMemo(
            () => turns().flatMap((turn, index) => (pinnedTurn(turn) ? [index] : [])),
            { equals: sameItems },
          ),
          gap: 12,
        });
  // The mounted turns' keys: an application's reactive journal hashes each memo's value as it
  // commits, so no memo here holds the turns a second time.
  const shown =
    windowed === null
      ? keys
      : createMemo(() => windowed.rows().map((row) => row.key), { equals: sameItems });
  let list: HTMLOListElement | undefined;
  const reveal = (key: string, step: (row: HTMLElement) => void, hold = false): void => {
    if (windowed !== null) {
      windowed.reveal(key, step, hold);
      return;
    }
    const row = [...(list?.querySelectorAll<HTMLElement>("[data-activity-turn]") ?? [])].find(
      (element) => element.dataset.activityTurn === key,
    );
    if (row !== undefined) step(row);
  };
  // Helm's search finds turns in the model and shows them through the window (2.3).
  const search = useContext(TranscriptSearchContext);
  if (search !== null)
    onCleanup(
      search.attach({
        turns,
        // The view goes to the hit: the log no longer holds the bottom.
        reveal: (key, step, hold) => {
          follower?.release();
          reveal(key, step, hold);
        },
        release: () => windowed?.release(),
        scroller: () => follower?.element(),
        unfold: (key, on) => {
          if (on || kept.has(key)) stateOf(key).setSearched(on);
        },
      }),
    );
  // Windowed, the list is `aria-live="off"` (rows mounted by scrolling would read as new) and the
  // status region reads each turn's final answer as the turn ends (Q5), until another turn starts.
  const [spoken, setSpoken] = createSignal("", { ownedWrite: true });
  if (windowed !== null) {
    let live = new Set<string>();
    createEffect(turns, (shownTurns) => {
      const now = new Set(shownTurns.flatMap((turn) => (turn.live ? [turn.key] : [])));
      for (const turn of shownTurns)
        if (live.has(turn.key) && !turn.live && turn.finalAnswer !== null)
          setSpoken(spokenText(turn.finalAnswer.part.text));
      for (const key of now) if (!live.has(key)) setSpoken("");
      live = now;
    });
  }
  createEffect(
    () => liveStatusText(turns()) || spoken(),
    (text) => {
      props.onLiveStatus?.(text);
    },
  );
  const renderEntry = (entry: () => HostActivityEntry): JSX.Element => (
    <TurnHostEntry
      entry={entry()}
      onClassifierAnswer={props.onClassifierAnswer}
      onClassifierInput={props.onClassifierInput}
      classifierTurnRunning={props.classifierTurnRunning === true}
    />
  );
  return (
    <>
      <Show
        when={
          props.messages.length === 0 &&
          props.classifierTurn == null &&
          (props.outgoing ?? []).length === 0
            ? props.empty
            : undefined
        }
      >
        {(empty) => (
          <div data-helm-empty-chat="" class="flex h-full items-center justify-center">
            {empty()()}
          </div>
        )}
      </Show>
      <ol
        ref={(element: HTMLOListElement) => {
          list = element;
          windowed?.list(element);
        }}
        data-helm-transcript=""
        aria-live={windowed === null ? undefined : "off"}
        class="flex flex-col gap-3"
      >
        <For each={shown()}>
          {(key: string) => {
            return (
              <Show when={turnOf(key)}>
                {(turn) => (
                  <TurnView
                    turn={turn()}
                    renderEntry={renderEntry}
                    state={stateOf(key)}
                    current={() => turnOf(key)}
                    reveal={reveal}
                    row={
                      windowed === null
                        ? undefined
                        : { window: windowed, count: () => keys().length }
                    }
                  />
                )}
              </Show>
            );
          }}
        </For>
      </ol>
    </>
  );
}

/**
 * One of a turn's host entries as the transcript shows it: a message that continued the turn as a
 * bubble, a classifier record with its form, any other message. Exported for a host that lays a
 * turn out itself (Helm's dock columns) and renders the entries it does not draw its own way.
 */
export function TurnHostEntry(props: {
  readonly entry: HostActivityEntry;
  readonly onClassifierAnswer?: ClassifierAnswerHandler | undefined;
  readonly onClassifierInput?: ((turnId: string, values: unknown) => void) | undefined;
  readonly classifierTurnRunning?: boolean | undefined;
}): JSX.Element {
  const current = untrack(() => props.entry);
  switch (current.kind) {
    case "bubble":
      return <UserBubble message={(props.entry as typeof current).message} continuing />;
    case "classifier":
      return (
        <ClassifierRecordView
          record={(props.entry as typeof current).record}
          open={(props.entry as typeof current).open}
          onAnswer={props.onClassifierAnswer}
          onInput={props.onClassifierInput}
          turnRunning={props.classifierTurnRunning === true}
          tag="div"
        />
      );
    case "message":
      return (
        <MessageView
          message={(props.entry as typeof current).message}
          openClassifier={null}
          onClassifierAnswer={props.onClassifierAnswer}
          onClassifierInput={props.onClassifierInput}
          classifierTurnRunning={props.classifierTurnRunning === true}
          tag="div"
        />
      );
  }
}

/**
 * Gives `children` a conversation's web search sources, as `Transcript` gives its turns: for a
 * host that lays turns out itself and shows their Sources rows (`TurnSources`).
 */
export function TranscriptSources(props: {
  readonly messages: readonly HelmMessage[];
  readonly tree?: HelmTreeV1 | null | undefined;
  readonly children: JSX.Element;
}): JSX.Element {
  const sources = messageWebSources(
    () => props.messages,
    () => props.tree,
  );
  return <WebSourcesContext value={sources}>{props.children}</WebSourcesContext>;
}

/**
 * A Sources row per reply of `turn` that searched the web, in order; nothing outside a transcript
 * or `TranscriptSources`, and without a record the turn's messages are not scanned.
 */
export function TurnSources(props: { readonly turn: ActivityTurn }): JSX.Element {
  const sourcesOf = useContext(WebSourcesContext);
  const sources = (): readonly (readonly HelmWebSourceV1[])[] =>
    sourcesOf === null || sourcesOf.empty()
      ? []
      : [...new Set(turnMessageKeys(props.turn))].flatMap((messageKey) => {
          const found = sourcesOf.of(messageKey);
          return found === undefined ? [] : [found];
        });
  return <For each={sources()}>{(shown) => <WebSourcesRow sources={shown} />}</For>;
}

/** A turn's state that outlives its row: kept by the transcript, by turn key. */
interface TurnState {
  readonly expanded: () => boolean;
  readonly setExpanded: (value: boolean) => void;
  /** Search shows what the card folds, here in the chat, until it moves on or closes (Q3). */
  readonly searched: () => boolean;
  readonly setSearched: (value: boolean) => void;
  /** Reasoning timing by part, shared with the panel's copy of these entries (ruling 11). */
  readonly reasoning: ReasoningTimes;
}

const sameItems = <T,>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * One turn (`ChatPanel.tsx:1005-1018`): its first bubble, the entries before its card's place
 * (`cardIndex`) as plain text, the summary card, its entries from there to the final answer in
 * one keyed list, the final answer, a Sources row per reply of the turn that
 * searched the web (`web-sources.tsx`), then the entries the model places after it
 * (`answerIndex`) in a second list, and, for a finished turn without a card, its duration
 * (`turnTimeLine`). Collapsed, the lists show only what never folds (open rows,
 * continuing bubbles, records, stop notes). "Steps" shows the turn in the activity panel
 * when there is one with room, its card selected while it does (`BuildDetails.tsx:828,924`);
 * otherwise it expands the lists in place, the first onto the rail. A turn with no card folds
 * nothing. Focus inside an entry that folds away, or in the panel as it closes, moves to
 * "Steps". Windowed, the row can unmount while the panel shows its turn: the panel reads
 * the turn by key from the transcript, and its focus return mounts the row again first.
 */
function TurnView(props: {
  readonly turn: ActivityTurn;
  readonly renderEntry: (entry: () => HostActivityEntry) => JSX.Element;
  readonly state: TurnState;
  /** The transcript's turn of this key, mounted or not; undefined once it left. */
  readonly current: () => ActivityTurn | undefined;
  readonly reveal: (key: string, step: (row: HTMLElement) => void) => void;
  /** Present when the transcript is windowed. */
  readonly row?: { readonly window: TranscriptWindow; readonly count: () => number };
}): JSX.Element {
  const { expanded, setExpanded, searched, reasoning } = untrack(() => props.state);
  const card = () => turnCardText(props.turn) !== null;
  const listId = createUniqueId();
  let turnElement: HTMLLIElement | undefined;
  const focusLost = (): void => {
    turnElement?.querySelector<HTMLElement>("[data-activity-view]")?.focus();
  };
  const panel = useContext(ActivityPanelContext);
  const panelContent = useTurnPanelContent(reasoning);
  const key = untrack(() => props.turn.key);
  const row = untrack(() => props.row);
  if (row !== undefined) onCleanup(() => turnElement && row.window.forget(turnElement));
  const inPanel = (): boolean => panel !== null && panel.available();
  // The in-chat expand shows only where there is no panel, or while search shows a folded hit.
  const open = (): boolean => (expanded() && !inPanel()) || searched();
  const view = (): void => {
    if (panel === null || !panel.available()) {
      setExpanded(!expanded());
      return;
    }
    const current = props.current;
    let last = props.turn;
    const turn = (): ActivityTurn => (last = current() ?? last);
    const reveal = props.reveal;
    panel.view(
      key,
      panelContent(turn),
      () =>
        reveal(key, (element) =>
          element.querySelector<HTMLElement>("[data-activity-view]")?.focus(),
        ),
      () => turn().live,
    );
  };
  return (
    <li
      ref={(element: HTMLLIElement) => {
        turnElement = element;
        row?.window.measure(element);
      }}
      data-activity-turn={props.turn.key}
      data-transcript-row={row === undefined ? undefined : key}
      aria-setsize={row?.count()}
      aria-posinset={row === undefined ? undefined : row.window.index(key) + 1}
      class="min-w-0 text-sm"
    >
      <ReasoningTimesContext value={reasoning}>
        <Show when={props.turn.firstBubble}>
          {(message) => <UserBubble message={message()} continuing={false} />}
        </Show>
        {/* Before the turn's first step: read where it streamed, so the card never moves it. */}
        <Show when={props.turn.cardIndex > 0}>
          <ActivityList
            onFocusLost={focusLost}
            entries={props.turn.entries.slice(0, props.turn.cardIndex)}
            rail={false}
            folded={false}
            plain
            consent
            live={props.turn.live}
            renderEntry={props.renderEntry}
          />
        </Show>
        <Show when={card()}>
          <ActivityCard
            turn={props.turn}
            expanded={inPanel() ? undefined : expanded()}
            controls={inPanel() ? undefined : listId}
            sidebar={inPanel() && panel?.sidebar === true}
            selected={panel !== null && panel.shown() === props.turn.key}
            onView={view}
          />
        </Show>
        <Show when={card() && open()}>
          <TurnHostContextView turn={props.turn} />
        </Show>
        <ActivityList
          id={listId}
          onFocusLost={focusLost}
          entries={props.turn.entries.slice(props.turn.cardIndex, props.turn.answerIndex)}
          rail={card() && open()}
          folded={card() && !open()}
          consent
          live={props.turn.live}
          liveLine={props.turn}
          renderEntry={props.renderEntry}
        />
        <Show when={props.turn.finalAnswer}>
          {(answer) => (
            <div data-helm-part="text" data-helm-final-answer="">
              <Markdown text={answer().part.text} final={answer().part.final} paced />
            </div>
          )}
        </Show>
        {/* Each of the turn's replies that searched, in order, under the answer. */}
        <TurnSources turn={props.turn} />
        {/* What follows the answer (a stop note, a later summary): never a row, so off the rail. */}
        <ActivityList
          onFocusLost={focusLost}
          entries={props.turn.entries.slice(props.turn.answerIndex)}
          rail={false}
          folded={card() && !open()}
          consent
          live={props.turn.live}
          renderEntry={props.renderEntry}
        />
        {/* A finished turn without a card shows its duration under its last reply instead. */}
        <Show when={turnTimeLine(props.turn)}>
          {(time) => (
            <p
              data-turn-duration=""
              class="mt-1 text-xs font-normal italic tabular-nums text-muted-foreground"
            >
              {time()}
            </p>
          )}
        </Show>
      </ReasoningTimesContext>
    </li>
  );
}

// For a host's own card of a turn, whose panel content reads a log's images as a transcript's does.
export { createSentImages, SentImagesContext } from "./chat-attachment-views";

/**
 * What `ActivityPanel.view` shows for a turn: its activity (`ActivityPanelTurn`) under the contexts
 * it reads, taken where this is called, since the panel renders outside that owner. A transcript
 * turn's "Steps" uses it, and so does a host's own card of a turn (Helm's dock pane). `reasoning`
 * is the turn's reasoning times; null starts them in the panel.
 */
export function useTurnPanelContent(
  reasoning: ReasoningTimes | null,
): (turn: () => ActivityTurn) => () => JSX.Element {
  const links = useContext(ProgramLinksContext);
  const sentImages = useContext(SentImagesContext);
  const marks = useContext(OverlayMarksContext);
  const outerHighlighter = useContext(PanelHighlighterContext);
  return (turn) => () => (
    <ProgramLinksContext value={links}>
      {/* The panel's user messages are read only: Rewind and Fork stay in the chat. */}
      <UserMessageActionsContext value={null}>
        <SentImagesContext value={sentImages}>
          <OverlayMarksContext value={marks}>
            <PanelHighlighterContext value={outerHighlighter}>
              <ReasoningTimesContext value={reasoning}>
                <ActivityPanelTurn turn={turn} />
              </ReasoningTimesContext>
            </PanelHighlighterContext>
          </OverlayMarksContext>
        </SentImagesContext>
      </UserMessageActionsContext>
    </ProgramLinksContext>
  );
}

/**
 * A turn's activity in Helm's side panel: the user message that started it, the context its user
 * messages carried and a planned turn's card (at the full width, its steps always shown, without
 * the footer), all off the rail; then the same entries as the expanded group, on the rail and
 * updating while the turn runs, with the final answer as its last text step (`panelEntries`),
 * which the chat shows too. A message that steered the turn is an entry, at its place among the
 * steps. The rail's line starts at the card, else at the first step's marker. Its rows take
 * `consent` false, its classifier records show no form and its user messages no actions:
 * questions, confirmations, Rewind and Fork stay in the chat. The panel's empty state is the
 * list's (`BuildDetails.tsx:1304-1306`).
 */
function ActivityPanelTurn(props: { readonly turn: () => ActivityTurn }): JSX.Element {
  return (
    <div data-activity-panel={props.turn().key} class="px-5 py-5">
      <Show when={props.turn().firstBubble}>
        {(message) => <UserBubble message={message()} continuing={false} />}
      </Show>
      <TurnHostContextView turn={props.turn()} />
      <Show when={props.turn().plan !== null}>
        <ActivityCard turn={props.turn()} wide />
      </Show>
      <ActivityList
        entries={panelEntries(props.turn())}
        rail
        folded={false}
        consent={false}
        live={props.turn().live}
        liveLine={props.turn()}
        renderEntry={panelEntry}
      />
    </div>
  );
}

/**
 * The `<karst-context>` entries each text part of `messages` carried, by part key, in order; parts
 * without any are left out.
 */
export function hostContexts(messages: readonly HelmUserMessage[]) {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => {
      const read = part.kind === "text" ? readClassifierContextBlock(part.text) : undefined;
      return read === undefined || read.entries.length === 0
        ? []
        : [{ key: part.key, entries: read.entries }];
    }),
  );
}

/**
 * The context attached to the person's words, folded in the turn's activity view: "Attached
 * context" (or "Selected nodes") per user message. The page context sent with it is not shown.
 */
export function TurnHostContextView(props: { readonly turn: ActivityTurn }): JSX.Element {
  // A streamed delta makes a new turn but keeps its user messages, so their blocks parse once.
  const messages = createMemo(
    () => [
      ...(props.turn.firstBubble === null ? [] : [props.turn.firstBubble]),
      ...props.turn.entries.flatMap((entry) => (entry.kind === "bubble" ? [entry.message] : [])),
    ],
    { equals: sameItems },
  );
  return (
    <For each={hostContexts(messages())} keyed={(context) => context.key}>
      {(context) => (
        <div data-activity-host-context="" class="mb-3">
          <ClassifierContextView entries={context().entries} />
        </div>
      )}
    </For>
  );
}

/** A host entry in the panel: read only. */
function panelEntry(entry: () => HostActivityEntry): JSX.Element {
  const current = untrack(entry);
  switch (current.kind) {
    case "bubble":
      return <UserBubble message={(entry() as typeof current).message} continuing />;
    case "classifier":
      return (
        <ClassifierRecordView
          record={(entry() as typeof current).record}
          open={false}
          turnRunning={false}
          tag="div"
        />
      );
    case "message":
      return (
        <MessageView
          message={(entry() as typeof current).message}
          openClassifier={null}
          classifierTurnRunning={false}
          tag="div"
        />
      );
  }
}

/**
 * A user message in full mode (`ChatPanel.tsx:980-1001`), keeping its Markdown and `@`
 * chips. A continuing bubble sits in an activity entry, which carries its spacing.
 */
function UserBubble(props: {
  readonly message: HelmUserMessage;
  readonly continuing: boolean;
}): JSX.Element {
  const actions = useContext(UserMessageActionsContext);
  return (
    <div
      data-helm-message="user"
      class={props.continuing ? "group/user flex justify-end" : "group/user mb-3 flex justify-end"}
    >
      {/* No gap: a view's actions hang from the bubble's bottom edge (Helm's tab). */}
      <div class="flex max-w-[85%] flex-col items-end">
        <div class="rounded-2xl rounded-br-none! border border-border bg-[var(--chat-message-fill,var(--color-background))] px-3.5 py-2 text-base leading-relaxed">
          <UserMessageContent message={props.message} />
        </div>
        {actions?.(() => props.message)}
      </div>
    </div>
  );
}

/**
 * A user message's parts as its bubble shows them: its text with its `@` chips and file chips, and
 * its images through the log's reader (`SentImagesContext`). No box and no actions: exported for
 * a host that lays a turn out itself (Helm's dock columns).
 */
export function UserMessageContent(props: { readonly message: HelmUserMessage }): JSX.Element {
  const images = useContext(SentImagesContext);
  return (
    <For each={props.message.parts} keyed={(part: HelmPart) => `${part.key}/${part.kind}`}>
      {(part) =>
        images !== null && part().kind === "image" ? (
          <SentImage
            images={images}
            messageKey={props.message.key}
            timestamp={props.message.timestamp}
            index={Number(part().key.slice(part().key.lastIndexOf(":") + 1))}
            mimeType={(part() as Extract<HelmPart, { kind: "image" }>).mimeType}
          />
        ) : (
          <UserPartView part={part()} />
        )
      }
    </For>
  );
}

// ---------------------------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------------------------

function coded(
  diagnostic: { readonly code: string; readonly message: string } | undefined,
): string {
  return diagnostic === undefined ? "" : ` ${codedText(diagnostic)}`;
}

/** Service diagnostic messages already lead with their code (`KST_AGENT_ATTACHMENT_REFUSED: …`); never print it twice. */
export function codedText(diagnostic: { readonly code: string; readonly message: string }): string {
  return diagnostic.message.startsWith(`${diagnostic.code}:`)
    ? diagnostic.message
    : `${diagnostic.code}: ${diagnostic.message}`;
}

/** A classifier outcome's diagnostic line, or null when its summary already carries it (`Refused: KST_CLASSIFIER_REQUEST_UNCOVERED: …`). */
export function outcomeDiagnosticText(outcome: {
  readonly summary: string;
  readonly diagnostic?: { readonly code: string; readonly message: string } | undefined;
}): string | null {
  if (outcome.diagnostic === undefined) return null;
  const text = codedText(outcome.diagnostic);
  return outcome.summary.includes(text) ? null : text;
}

/** One line of plain text per notice; the kind is always recoverable from the text or the row. */
export function noticeText(notice: HelmNotice): string {
  switch (notice.kind) {
    case "activity":
      return `${notice.activityKind}: ${notice.summary}`;
    case "browser-client-state":
      return notice.outcome === "installed"
        ? `Browser ${notice.browserClientId} installed candidate ${notice.candidateVersionId} at ${notice.cursor.epoch}:${String(notice.cursor.seq)}.`
        : `Browser ${notice.browserClientId} held candidate ${notice.candidateVersionId} at ${notice.cursor.epoch}:${String(notice.cursor.seq)}; running ${notice.runningVersionId ?? "version unavailable"}.`;
    case "browser-diagnostic": {
      const diagnostic = codedText(notice.diagnostic);
      // KST_SIGNAL_STATE_REINITIALIZED is successful installation metadata and KST_ROLLBACK_STATE_REINITIALIZED a failed reveal's rollback
      // report; neither is the failure. The wire has no severity field; the registry makes every
      // instance of these codes informational.
      if (isStateContinuityCode(notice.diagnostic.code)) {
        return `Browser ${notice.browserClientId} reported state continuity for version ${notice.versionId} (${notice.publicationRef})${notice.attemptId === undefined ? "" : ` attempt ${notice.attemptId}`}: ${diagnostic} Details ${json(notice.params)}`;
      }
      const repair =
        notice.diagnostic.repair === undefined
          ? ""
          : ` Repair ${notice.diagnostic.repair.id}${notice.diagnostic.repair.params === undefined ? "" : ` ${json(notice.diagnostic.repair.params)}`}.`;
      // Page, component and cause, each quoted: any caller can write them.
      const component =
        stringParam(notice.params, "slot") ?? stringParam(notice.params, "declaration");
      const causeCode = stringParam(notice.params, "causeCode");
      const causeMessage =
        stringParam(notice.params, "causeMessage") ?? stringParam(notice.params, "detail");
      const named = `${component === undefined ? "" : ` Component ${JSON.stringify(component)}.`}${
        causeCode === undefined && causeMessage === undefined
          ? ""
          : ` Cause${causeCode === undefined ? "" : ` ${causeCode}`}${causeMessage === undefined ? "" : ` ${JSON.stringify(causeMessage)}`}.`
      }`;
      return `Browser ${notice.browserClientId} failed version ${notice.versionId} (${notice.publicationRef})${notice.attemptId === undefined ? "" : ` attempt ${notice.attemptId}`}${notice.page === undefined ? "" : ` on page ${JSON.stringify(notice.page)}`}: ${diagnostic}${named}${repair}`;
    }
    case "ui-bootstrap":
      return `${notice.activityKind}${notice.attemptId === undefined ? "" : ` attempt ${notice.attemptId}`}${notice.outcome === undefined ? "" : `: ${notice.outcome}`}${notice.diagnostic === undefined ? "" : ` — ${codedText(notice.diagnostic)}`}`;
    case "dialog-cancelled":
      return `Extension ${notice.method} dialog "${notice.title}" was cancelled.`;
    case "dialog-timed-out":
      return `Extension ${notice.method} dialog "${notice.title}" timed out.`;
    case "editor-text-request":
      return `Extension supplied editor text for request ${notice.requestId}.`;
    case "extension-ui-unsupported":
      return `Extension UI method ${notice.method} is unavailable (request ${notice.requestId}).`;
    case "unknown-pi-event":
      return `Unhandled Pi record (${notice.reason}): ${notice.rawType ?? "no type"}`;
    case "compaction":
      return `Compaction (${notice.reason}) ${notice.outcome}${notice.tokensBefore === undefined ? "" : `, ${String(notice.tokensBefore)} tokens before`}${notice.errorMessage === undefined ? "" : `: ${notice.errorMessage}`}`;
    case "retry":
      return `Retry (${notice.source}) ${notice.outcome}${notice.attempt === undefined ? "" : ` attempt ${String(notice.attempt)}${notice.maxAttempts === undefined ? "" : `/${String(notice.maxAttempts)}`}`}${notice.errorMessage === undefined ? "" : `: ${notice.errorMessage}`}`;
    case "session-ended":
      return `Session ended (exit code ${notice.exitCode === null ? "none" : String(notice.exitCode)}${notice.signal === null ? "" : `, signal ${notice.signal}`}).${coded(notice.diagnostic)}`;
    case "command-refused":
      return `Command refused.${coded(notice.diagnostic)}`;
    case "notify":
      return notice.message;
    case "extension-error":
      return `Extension error in ${notice.extensionPath} (${notice.event}): ${notice.error}`;
    default:
      return `notice: ${(notice as { readonly kind: string }).kind}`;
  }
}

function stringParam(params: JsonObject, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isStateContinuityCode(code: string): boolean {
  return code === "KST_SIGNAL_STATE_REINITIALIZED" || code === "KST_ROLLBACK_STATE_REINITIALIZED";
}

function noticeLevel(notice: HelmNotice): "error" | "info" {
  switch (notice.kind) {
    case "activity":
      return notice.level === "error" ? "error" : "info";
    case "browser-diagnostic":
      return isStateContinuityCode(notice.diagnostic.code) ? "info" : "error";
    case "ui-bootstrap":
      return notice.diagnostic === undefined ? "info" : "error";
    case "notify":
      return notice.level === "error" ? "error" : "info";
    case "command-refused":
    case "extension-error":
      return "error";
    case "session-ended":
      return notice.diagnostic === undefined ? "info" : "error";
    default:
      return "info";
  }
}

export function Notices(props: { readonly notices: readonly HelmNotice[] }): JSX.Element {
  return (
    <ol data-helm-notices="" class="flex flex-col gap-1">
      <For each={props.notices}>
        {(notice) => (
          <li
            data-helm-notice={notice.kind}
            class={
              noticeLevel(notice) === "error"
                ? "text-xs text-destructive break-words"
                : "text-xs text-muted-foreground break-words"
            }
          >
            {noticeText(notice)}
          </li>
        )}
      </For>
    </ol>
  );
}
