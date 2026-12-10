// The activity list: a turn's entries in order, each tool call one row keyed by its call id, and the
// turn's summary card. The in-chat group (`transcript.tsx`) hosts both; Helm's side panel will host
// the list (`docs/specs/helm.md#panel-and-composer`).
//
// Ported from EmDash Build (MIT, `src/client/components/`): the row from `ToolCard.tsx:989-1050`,
// its body order from `ToolCard.tsx:1057-1158`, `JsonDetail` from `ToolCard.tsx:820-837`, the rail,
// steps and markers from `BuildDetails.tsx:177-192,1186,1240,1253-1306`, the card from
// `BuildDetails.tsx:826-937`, the elapsed timer from `BuildDetails.tsx:533-558`, the live line from
// `BuildDetails.tsx:33,288-327,1100-1121` and the reasoning block from `ReasoningBlock.tsx`. Live
// text is the catalog's `ShimmerText`, which the browser launcher shares.
// Icons are Lucide's, through the catalog (`@karst/catalog/icons`). Class strings stay static
// literals: the UI stylesheet generator scans this source text.

import { Dynamic, type JSX } from "@solidjs/web";
import { APPLICATION_NAVIGATE_EVENT } from "@karst/atlas";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  useContext,
  onSettled,
  Show,
  untrack,
  type Accessor,
} from "solid-js";
import {
  Button,
  CodeBlock,
  Collapsible,
  CollapsibleContent,
  CollapsiblePanel,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  ShimmerText,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@karst/catalog";

import {
  ArrowRight,
  BookOpen,
  Box,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleExclamationPoint,
  CircleQuestionMark,
  CircleStop,
  CodeXml,
  Database,
  Eye,
  FilePenLine,
  FileText,
  Lightbulb,
  LoaderCircle,
  MessageCircleQuestionMark,
  MessageSquareText,
  Minimize2,
  MousePointerClick,
  PanelLeftOpen,
  RefreshCw,
  Terminal,
  type IconProps,
} from "@karst/catalog/icons";
import {
  stopNoteText,
  thoughtOf,
  turnCardText,
  type ActivityEntry,
  type ActivityRow,
  type ActivityTurn,
  type LiveLead,
  type StopNote,
  type ToolRowView,
} from "./activity-model";
import { ChatRetryContext, type ChatRetry } from "./chat-retry";
import { DependencyChangesContext } from "./dependency-changes";
import { Markdown, usePanelHighlighter, type PanelHighlighter } from "./markdown";
import { OverlayMarksContext } from "./overlay-marks";
import { programSaveOf, ProgramLinksContext } from "./program-links";
import { QuestionResolution } from "./questions";
import { providerErrorSentence, storedProviderLabel } from "./provider-error";
import type { ReplayNotePart } from "./replay";
import type { HelmPreviewTypeErrorsV1 } from "./protocol";
import type { HelmNestedToolCall, HelmThinkingPart, HelmToolCall } from "./state";
import { ShowMore } from "./show-more";
import { TaskList } from "./task-list";
import { TurnRevisionActionsContext } from "./turn-revision-actions";
import { bodyPaths, PANEL_CODE_LINES, ToolBody } from "./tool-card";
import { detailsOf, mcpObjectOf, mcpResultOf, record, resultOf } from "./tool-result";
import { WriterStream } from "./writer-stream";

// ---------------------------------------------------------------------------------------------
// Small parts
// ---------------------------------------------------------------------------------------------

/**
 * A labelled text disclosure (thinking, summaries, unmatched results). `name`: its control's
 * accessible name, where several disclosures share a label.
 */
export function TextDisclosure(props: {
  readonly label: string;
  readonly text: string;
  readonly tone?: "muted";
  readonly name?: string;
}): JSX.Element {
  return (
    <Collapsible class="mt-1" data-helm-disclosure={props.label}>
      <CollapsibleTrigger
        aria-label={props.name}
        class="text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
      >
        {props.label}
      </CollapsibleTrigger>
      <CollapsibleContent class="mt-1">
        <ShowMore size="sm">
          <pre
            class={
              props.tone === "muted"
                ? "whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs text-muted-foreground font-sans"
                : "whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs font-mono"
            }
          >
            {props.text}
          </pre>
        </ShowMore>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * An assistant message's stop line (`StopNote`), the same in the chat and the activity panel:
 * a provider error's sentence names the provider by its learned label, a retry that waits reads
 * neutral and one that worked muted, a failure red; its mark is hidden from assistive technology.
 * Pi's raw text sits under Details, whose control is named by the error's sentence.
 */
export function StopNoteLine(props: {
  readonly note: StopNote;
  readonly stopReason: string;
}): JSX.Element {
  const label = (): string | null =>
    props.note.kind === "stopped" || props.note.kind === "ended" || props.note.kind === "continued"
      ? null
      : storedProviderLabel(props.note.provider);
  const line = () => stopNoteText(props.note, label());
  const detail = (): { readonly text: string; readonly name: string } | null => {
    const note = props.note;
    if (
      note.kind === "stopped" ||
      note.kind === "ended" ||
      note.kind === "continued" ||
      note.detail === null
    )
      return null;
    const { head, tail } = providerErrorSentence(note.error, label());
    return { text: note.detail, name: `Details: ${head}.${tail}` };
  };
  return (
    <div>
      <p
        data-helm-stop-note={props.stopReason}
        data-stop-note={props.note.kind}
        class={
          props.note.kind === "failed"
            ? "text-xs text-destructive"
            : props.note.kind === "retrying" ||
                (props.note.kind === "continued" && props.note.running)
              ? "text-xs text-foreground"
              : props.note.kind === "recovered" || props.note.kind === "continued"
                ? "text-xs text-muted-foreground"
                : "text-xs text-warning-foreground"
        }
      >
        <Show when={line().mark}>
          {(mark) => (
            <>
              <span aria-hidden="true">{mark()}</span>{" "}
            </>
          )}
        </Show>
        {line().text}
      </p>
      <Show when={detail()}>
        {(shown) => <TextDisclosure label="Details" text={shown().text} name={shown().name} />}
      </Show>
    </div>
  );
}

type IconName =
  | "read"
  | "edit"
  | "script"
  | "database"
  | "package"
  | "guidance"
  | "observe"
  | "act"
  | "ask"
  | "other"
  | "live"
  | "starting"
  | "writing"
  | "retrying"
  | "compacting"
  | "reasoning"
  | "question"
  | "stopped"
  | "warning"
  | "done"
  | "caret"
  | "arrow"
  | "panel"
  | "code";

/**
 * A starting turn's mark: an open circle whose arc turns, still under reduced motion. The arc
 * turns inside the icon's box, so a rail marker keeps its place and its mask.
 */
function StartingGlyph(props: IconProps): JSX.Element {
  return (
    <LoaderCircle
      {...props}
      class={`${props.class ?? ""} [&>path]:origin-center [&>path]:animate-spin motion-reduce:[&>path]:animate-none`}
    />
  );
}

/** Each glyph's Lucide icon. */
const ICONS: Readonly<Record<IconName, typeof FileText>> = {
  read: FileText,
  edit: FilePenLine,
  script: Terminal,
  database: Database,
  package: Box,
  guidance: BookOpen,
  observe: Eye,
  act: MousePointerClick,
  ask: MessageCircleQuestionMark,
  other: CircleDot,
  live: CircleDashed,
  starting: StartingGlyph,
  writing: MessageSquareText,
  retrying: RefreshCw,
  compacting: Minimize2,
  reasoning: Lightbulb,
  question: CircleQuestionMark,
  stopped: CircleStop,
  warning: CircleExclamationPoint,
  done: CircleCheck,
  caret: ChevronRight,
  arrow: ArrowRight,
  panel: PanelLeftOpen,
  code: CodeXml,
};

function Icon(props: {
  readonly name: IconName;
  readonly size: number;
  readonly class: string;
}): JSX.Element {
  return (
    <Dynamic
      component={ICONS[props.name]}
      size={props.size}
      class={props.class}
      data-activity-icon={props.name}
    />
  );
}

/** The glyphs for a host that draws a turn's state outside its card (Helm's dock). */
export { Icon as ActivityGlyph, type IconName as ActivityGlyphName };

/**
 * A live step's glyph: a running tool's is its row's (`toolFamily`), thinking's the thought's
 * lightbulb, and Pi's own work and the model's other steps have their own.
 */
export function liveGlyph(lead: LiveLead): IconName {
  return lead.kind === "tool"
    ? toolFamily(lead.toolName)
    : lead.kind === "thinking"
      ? "reasoning"
      : lead.kind;
}

/** A tool's marker family (`BuildDetails.tsx:177-192`, Karst's roster). */
export type ToolFamily =
  | "read"
  | "edit"
  | "script"
  | "database"
  | "package"
  | "guidance"
  | "observe"
  | "act"
  | "ask"
  | "other";

const FAMILIES: Readonly<Record<string, ToolFamily>> = {
  source_read: "read",
  source_list: "read",
  source_search: "read",
  application_read: "read",
  apply_patch: "edit",
  source_edit: "edit",
  accept_draft: "edit",
  discard_draft: "edit",
  application_write: "edit",
  attachment_save: "edit",
  bash: "script",
  cleanup_database: "database",
  data_create: "database",
  data_schema: "database",
  data_find: "database",
  data_count: "database",
  data_distinct: "database",
  data_aggregate: "database",
  data_update: "database",
  data_remove: "database",
  dependency_add: "package",
  dependency_remove: "package",
  dependency_update: "package",
  get_guidance: "guidance",
  explain_diagnostic: "guidance",
  app_observe: "observe",
  app_act: "act",
  ask_questions: "ask",
  await_program: "ask",
};

export function toolFamily(toolName: string): ToolFamily {
  return FAMILIES[toolName] ?? "other";
}

function ToolMarker(props: { readonly toolName: string }): JSX.Element {
  return <Icon name={toolFamily(props.toolName)} size={15} class="build-details-marker" />;
}

// ---------------------------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------------------------

/**
 * Keeps `node` at the largest size it has reached: `--chat-kept-width`, and with `height`
 * `--chat-kept-height`, follow its border box up and never down. The node's own classes read them
 * as its minimum, over their own floor and under their own cap. Returns the stop; nothing happens
 * without a `ResizeObserver`.
 */
function keepLargest(node: HTMLElement, height: boolean): (() => void) | undefined {
  if (typeof ResizeObserver === "undefined") return undefined;
  let widest = 0;
  let tallest = 0;
  const observer = new ResizeObserver(([entry]) => {
    const box = entry?.borderBoxSize[0];
    const width = box?.inlineSize ?? 0;
    if (width > widest) {
      widest = width;
      node.style.setProperty("--chat-kept-width", `${String(width)}px`);
    }
    const tall = height ? (box?.blockSize ?? 0) : 0;
    if (tall > tallest) {
      tallest = tall;
      node.style.setProperty("--chat-kept-height", `${String(tall)}px`);
    }
  });
  observer.observe(node);
  return () => observer.disconnect();
}

/** The characters a detail shows; past it the block says it was cut. */
const DETAIL_MAX_CHARS = 20_000;

/**
 * A detail as text: JSON pretty-printed (a string that holds JSON too), other text as it is. A
 * `raw` string (arguments text while `args` is unset) is shown as it is without a parse attempt,
 * so a call whose `args` never arrive (interrupted after its last delta) shows its `argsText` raw,
 * not pretty-printed.
 */
function detailText(
  data: unknown,
  raw: boolean,
): { readonly text: string; readonly json: boolean } | null {
  if (data == null || (typeof data === "object" && Object.keys(data).length === 0)) return null;
  let value: unknown = data;
  if (typeof data === "string") {
    if (data.trim() === "") return null;
    if (raw) return { text: data, json: false };
    try {
      value = JSON.parse(data) as unknown;
    } catch {
      return { text: data, json: false };
    }
    if (value === null || typeof value !== "object") return { text: data, json: false };
  }
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? null : { text, json: true };
  } catch {
    return { text: String(value as never), json: false };
  }
}

/**
 * One detail as a highlighted block, or a note when the call has none. A block that is not
 * `compact` is the dialog's: as tall as its text until the pane ends, where it scrolls. Long lines
 * wrap in both.
 */
function DetailBlock(props: {
  readonly label: string;
  readonly data: unknown;
  readonly highlighter: PanelHighlighter | undefined;
  readonly compact?: boolean;
  /** `data` is text still streaming: shown as it is, not parsed. */
  readonly raw?: boolean;
}): JSX.Element {
  // Each turn update rebuilds the rows; an unchanged `data` object is not formatted again.
  const data = createMemo(() => props.data);
  const raw = createMemo(() => props.raw === true);
  const detail = createMemo(() => detailText(data(), raw()));
  return (
    <div data-helm-detail={props.label} class={props.compact ? undefined : "flex min-h-0 flex-col"}>
      <Show
        when={detail()}
        fallback={
          <p class="py-6 text-center text-xs text-muted-foreground">
            No {props.label.toLowerCase()}
          </p>
        }
      >
        {(shown) => (
          <CodeBlock
            code={shown().text}
            language={shown().json ? "json" : "text"}
            compact={props.compact}
            wrap
            previewLines={props.compact ? PANEL_CODE_LINES : undefined}
            fill={!props.compact}
            maxChars={DETAIL_MAX_CHARS}
            highlighter={props.highlighter}
            class="text-[12px]"
          />
        )}
      </Show>
    </div>
  );
}

/**
 * What the call returned: the MCP tool's own object when it has one, a Pi tool's non-empty
 * `details`, the JSON its text holds, else Pi's result as recorded. Pi records a thrown error with
 * empty `details`, so its text is what it returned.
 */
function outputOf(part: HelmToolCall): unknown {
  const details = record(detailsOf(part));
  return (
    mcpResultOf(part) ??
    (details !== null && details.mcpTool === undefined && !isEmpty(details) ? details : null) ??
    mcpObjectOf(resultOf(part)) ??
    resultOf(part)
  );
}

/** The row's paths line names only paths its body already titles. */
function repeatsBody(detail: string | null, part: HelmToolCall): boolean {
  if (detail === null) return false;
  const shown = bodyPaths(part);
  return shown.size > 0 && detail.split(", ").every((path) => shown.has(path));
}

/**
 * The call's input and output in a dialog, a tab each, as highlighted JSON. A result that did not
 * decode also shows inline, since it is all the row has to show. The dialog portals to the body,
 * so it carries the chat's overlay marks, and its code finds the highlighter through the trigger.
 */
function TechnicalDetails(props: {
  readonly part: HelmToolCall;
  readonly view: ToolRowView;
}): JSX.Element {
  const marks = useContext(OverlayMarksContext);
  const provided = usePanelHighlighter();
  let anchor: HTMLElement | undefined;
  const highlighter: PanelHighlighter | undefined =
    provided === undefined ? undefined : (element) => provided(anchor ?? element);
  const outputLabel = () => (props.part.result === undefined ? "Partial result" : "Result");
  // The dialog fits the shown tab, from 672 px wide up to 1152 px and the window's height. While
  // open it keeps the largest size it has reached, so the other tab can grow it and never shrinks
  // it. Each opening mounts a new dialog, which starts again from its content.
  const [dialog, setDialog] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  createEffect(dialog, (node) => (node === undefined ? undefined : keepLargest(node, true)));
  return (
    <div data-helm-technical="">
      <Show when={!props.view.decoded}>
        <div class="mt-2">
          <DetailBlock
            label="Result"
            data={outputOf(props.part)}
            highlighter={highlighter}
            compact
          />
        </div>
      </Show>
      <Dialog>
        <DialogTrigger
          ref={(node: HTMLElement) => {
            anchor = node;
          }}
          class="mt-2 inline-flex min-h-5 items-center gap-1 rounded border border-border bg-background px-1.5 text-[10px] font-medium text-muted-foreground transition-[background-color,color] duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
        >
          <Icon name="code" size={10} class="shrink-0" />
          Technical details
        </DialogTrigger>
        <DialogContent
          {...(marks ?? {})}
          ref={setDialog}
          data-helm-technical-dialog={props.part.toolCallId}
          class="flex max-h-[calc(100dvh-44px)] min-h-[min(calc(100dvh-44px),var(--chat-kept-height,0px))] w-fit min-w-[min(100%,max(42rem,var(--chat-kept-width,0px)))] max-w-[min(100%,72rem)] flex-col gap-0 overflow-hidden p-0"
        >
          <div class="border-b border-border px-5 pt-4 pb-3 pr-12">
            <DialogTitle class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-snug">
              <span class="break-words">{props.view.label}</span>
              <SubjectView subject={props.view.subject} />
            </DialogTitle>
            <DialogDescription class="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span class="font-mono">{props.part.toolName}</span>
              <span aria-hidden="true">·</span>
              <span>{props.part.status}</span>
            </DialogDescription>
          </div>
          <Tabs defaultValue="input" class="flex min-h-0 flex-1 flex-col">
            <div class="px-5 pt-3">
              <TabsList>
                <TabsTrigger value="input">Input</TabsTrigger>
                <TabsTrigger value="output">{outputLabel()}</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="input" class="flex min-h-0 flex-1 flex-col px-5 pt-3 pb-5">
              <DetailBlock
                label="Input"
                data={inputOf(props.part)}
                raw={props.part.args === undefined}
                highlighter={highlighter}
              />
            </TabsContent>
            <TabsContent value="output" class="flex min-h-0 flex-1 flex-col px-5 pt-3 pb-5">
              <DetailBlock
                label={outputLabel()}
                data={outputOf(props.part)}
                highlighter={highlighter}
              />
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * A route as the address the chip links to: a path of this origin, else null. The route is
 * page-written, so anything else (another origin, a scheme) is shown and never linked.
 */
export function appRouteHref(route: string | undefined, location: Location): string | null {
  if (route === undefined || !route.startsWith("/")) return null;
  try {
    return new URL(route, location.href).origin === location.origin ? route : null;
  } catch {
    return null;
  }
}

/**
 * A plain click on a route chip asks the app's Router to go there (`APPLICATION_NAVIGATE_EVENT`,
 * as the Projection tab does), so the app is not reloaded. Without a Router that takes it, and for
 * a modified click, the browser follows the link.
 */
function openAppRoute(event: MouseEvent, route: string): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const asked = new CustomEvent(APPLICATION_NAVIGATE_EVENT, {
    detail: { path: route },
    cancelable: true,
  });
  (event.currentTarget as Element).ownerDocument.dispatchEvent(asked);
  if (asked.defaultPrevented) event.preventDefault();
}

/**
 * The route an app call ended on: the list's chip with the Projection tab's route dot, a long
 * route cut inside it with the whole one as its title. It links to the route when that is an app
 * path.
 */
function RouteChip(props: {
  readonly badge: string;
  readonly route: string | undefined;
}): JSX.Element {
  const href = () => appRouteHref(props.route, location);
  const inner = (): JSX.Element => (
    <>
      <span
        aria-hidden="true"
        class="size-2 shrink-0 rounded-full border border-tag-blue-foreground bg-tag-blue"
      />
      <span class="min-w-0 truncate">{props.badge}</span>
    </>
  );
  return (
    <Show
      when={href()}
      fallback={
        <span
          data-helm-tool-badge=""
          title={props.route ?? props.badge}
          class="inline-flex max-w-56 min-w-0 shrink-0 items-center gap-1.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
        >
          {inner()}
        </span>
      }
    >
      {(to) => (
        <a
          data-helm-tool-badge=""
          href={to()}
          title={to()}
          class="relative inline-flex max-w-56 min-w-0 shrink-0 items-center gap-1.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          // A listener on the link itself: it runs before a Router's own on the document.
          ref={(link) => link.addEventListener("click", (event) => openAppRoute(event, to()))}
        >
          {inner()}
        </a>
      )}
    </Show>
  );
}

/**
 * A sentence with a `badge` (a route), in the parts a row draws apart: the words before the route
 * (the call's `intent`, else the sentence's own, without the word that joins them to the route),
 * and what follows it (how the request ended). The badge is the last route in the sentence: an
 * intent may name one too, and what follows the badge never does.
 */
function routeParts(view: ToolRowView): { readonly lead: string; readonly ending: string } | null {
  if (view.badge === undefined) return null;
  const at = view.label.lastIndexOf(view.badge);
  if (at < 0) return null;
  return {
    lead: view.intent ?? view.label.slice(0, at).trimEnd(),
    ending: view.label.slice(at + view.badge.length).replace(/^, /u, ""),
  };
}

/**
 * What a call asked for (`ToolRowView.subject`): the first name (a guidance topic, a diagnostic
 * code) as a mono chip, the rest (a section) as text.
 */
function SubjectView(props: {
  readonly subject: readonly string[] | undefined;
  /** Wraps the section; otherwise it truncates on one line. */
  readonly wrap?: boolean;
}): JSX.Element {
  return (
    <Show
      when={props.subject !== undefined && props.subject.length > 0 ? props.subject : undefined}
    >
      {(subject) => (
        <span data-helm-tool-subject="" class="contents">
          <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-foreground">
            {subject()[0]}
          </span>
          <Show when={subject().slice(1).join(" › ")}>
            {(rest) => (
              <span
                class={
                  props.wrap === false
                    ? "min-w-0 truncate text-[13px] leading-snug text-foreground"
                    : "min-w-0 break-words text-foreground"
                }
              >
                {rest()}
              </span>
            )}
          </Show>
        </span>
      )}
    </Show>
  );
}

function inputOf(part: HelmToolCall): unknown {
  return part.args !== undefined ? part.args : part.argsText;
}

function isEmpty(value: unknown): boolean {
  return (
    value == null ||
    value === "" ||
    (typeof value === "object" && Object.keys(value as object).length === 0)
  );
}

/** Whether the row has anything to show expanded. A running row can open (ruling 17). */
function canExpand(row: ActivityRow): boolean {
  const part = row.part as HelmNestedToolCall;
  return (
    !isEmpty(inputOf(part)) ||
    resultOf(part) !== undefined ||
    row.nested.length > 0 ||
    row.question ||
    part.interruption !== undefined ||
    part.summaryOnly === true ||
    part.argumentsBytes !== undefined ||
    part.error !== undefined ||
    part.nestedCallsComplete === false
  );
}

function basename(path: string): string {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || path;
}

/**
 * The mono path chip (`ToolCard.tsx:1002-1009`): the named files' last segments, shown only when
 * the sentence does not already name them, since Karst's sentences carry paths.
 */
function chipOf(view: ToolRowView): string | null {
  return view.detail === null || view.named
    ? null
    : view.detail.split(", ").map(basename).join(", ");
}

/** The conversation's `HelmState.previewTypeErrors`: a streaming call's row notes its count. */
export const PreviewTypeErrorsContext = createContext<Accessor<
  readonly HelmPreviewTypeErrorsV1[]
> | null>(null);

/**
 * A replay's notes on its results (Helm's replay mode): each row's note sentence by its tool call
 * id, a divergence and a `replayNote` (the tab or navigation), so a replay that continues past one
 * marks the row. A note part is muted; only a divergence takes the warning colour, so the row that
 * stopped a replay stands out.
 */
export const ReplayNotesContext = createContext<Accessor<
  ReadonlyMap<string, readonly ReplayNotePart[]>
> | null>(null);

/** Whether a replay holds its stream (Helm's replay mode, Pause): a live turn's timer stops. */
export const ReplayPausedContext = createContext<Accessor<boolean> | null>(null);

/** The streaming call's note: its last painted preview's type errors; none for 0. */
export function previewTypeErrorsNote(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? "Preview has 1 type error" : `Preview has ${String(count)} type errors`;
}

/**
 * One tool call (`ToolCard.tsx:989-1050`): a one-line sentence with its state, opening to the
 * sentence, Karst's body, nested calls and "Technical details". An open row starts expanded and
 * expands when it becomes open; the person's own toggle then holds. An answered `ask_questions`
 * call's summary, and a titled save's description, show under the line whether the row is folded
 * or open. While pending or
 * running, a streamed call notes the type errors of its last painted preview. A running writer's
 * row opens itself while its arguments stream and shows them (`WriterStream`), in place of its paths
 * line, and folds back to its sentence when they land.
 */
export function ToolRow(props: {
  readonly row: ActivityRow;
  readonly consent: boolean;
}): JSX.Element {
  // A writer's row opens while its arguments stream and folds back when they land, as thinking
  // does; the person's toggle in between holds.
  const streaming = (): boolean => props.row.stream !== null;
  const [toggled, setToggled] = createSignal<boolean | undefined>(
    untrack(streaming) ? true : undefined,
    { ownedWrite: true },
  );
  let wasStreaming = untrack(streaming);
  createEffect(streaming, (now) => {
    if (now !== wasStreaming) setToggled(now ? true : undefined);
    wasStreaming = now;
  });
  const view = () => props.row.view;
  const part = () => props.row.part as HelmNestedToolCall;
  const typeErrors = useContext(PreviewTypeErrorsContext);
  const typeErrorsNote = () =>
    typeErrors === null || (part().status !== "pending" && part().status !== "running")
      ? null
      : previewTypeErrorsNote(
          typeErrors().find((entry) => entry.toolCallId === part().toolCallId)?.count ?? 0,
        );
  const replayNotes = useContext(ReplayNotesContext);
  const replayNote = () => {
    const parts = replayNotes?.().get(part().toolCallId);
    return parts !== undefined && parts.length > 0 ? parts : null;
  };
  // A streaming call's row is a new object on every delta. What the collapsible's and the
  // trigger's props read goes through memos or is read once (a row keeps its call), so a delta that
  // leaves them alone re-applies none of their props: a spread re-reads every getter.
  const expandable = createMemo(() => canExpand(props.row));
  const expanded = createMemo((): boolean => expandable() && (toggled() ?? props.row.open));
  const call = untrack(part);
  const toolState = createMemo(() => view().state);
  const status = createMemo(() => part().status);
  const failure = () => view().state === "failed" || view().state === "error";
  const chip = () => chipOf(view());
  const parts = () => routeParts(view());
  // The row holds a link (its route chip), which the trigger must not contain.
  const linked = () => view().state !== "running" && appRouteHref(view().route, location) !== null;
  // A row hold's card says what it asks; its raw request would repeat it.
  const holdsRows = () =>
    props.row.question && (part().toolName === "data_update" || part().toolName === "data_remove");
  const accessible = createMemo(() =>
    [
      view().label,
      ...(view().subject ?? []),
      ...(view().detail === null ? [] : [view().detail]),
    ].join(", "),
  );
  // Open, the sentence wraps instead of truncating, so the row shows it whole once.
  const content = (): JSX.Element => (
    <>
      <Show
        when={view().state === "running"}
        fallback={
          <span
            data-helm-tool-label=""
            class={
              failure()
                ? expanded()
                  ? "min-w-0 break-words text-[13px] leading-snug text-destructive"
                  : "min-w-0 truncate text-[13px] leading-snug text-destructive"
                : expanded()
                  ? "min-w-0 break-words text-[13px] leading-snug text-muted-foreground"
                  : "min-w-0 truncate text-[13px] leading-snug text-muted-foreground"
            }
          >
            {parts()?.lead ?? view().label}
          </span>
        }
      >
        <ShimmerText data-helm-tool-label="" class="min-w-0 truncate text-[13px] leading-snug">
          {view().label}
        </ShimmerText>
      </Show>
      <Show when={view().state === "running" ? null : parts()}>
        {(shown) => (
          <>
            <RouteChip badge={view().badge ?? ""} route={view().route} />
            <Show when={shown().ending !== ""}>
              <span class="shrink-0 text-[13px] leading-snug text-muted-foreground">
                {shown().ending}
              </span>
            </Show>
          </>
        )}
      </Show>
      <SubjectView subject={view().subject} wrap={expanded()} />
      <Show when={chip()}>
        {(text) => (
          <span
            class="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            title={view().detail ?? undefined}
          >
            {text()}
          </span>
        )}
      </Show>
      <Show when={expandable()}>
        <Icon
          name="caret"
          size={12}
          class={
            expanded()
              ? "shrink-0 text-muted-foreground opacity-60 transition-[opacity,transform] duration-150 group-hover/tool:opacity-100 motion-reduce:transition-none rotate-90 opacity-100"
              : "shrink-0 text-muted-foreground opacity-60 transition-[opacity,transform] duration-150 group-hover/tool:opacity-100 motion-reduce:transition-none"
          }
        />
      </Show>
    </>
  );
  return (
    <Collapsible
      open={expanded()}
      onOpenChange={(open: boolean) => setToggled(open)}
      disabled={!expandable()}
      class="my-1 min-w-0 text-xs"
      data-tool-state={toolState()}
      data-helm-tool={call.toolName}
      data-status={status()}
      data-tool-call-id={call.toolCallId}
      data-parent-tool-call-id={call.parentToolCallId}
    >
      <div class="group/tool relative flex min-h-7 items-center gap-1.5">
        <Show
          when={expandable()}
          fallback={<div class="flex min-w-0 flex-1 items-center gap-1.5 py-1">{content()}</div>}
        >
          <Show
            when={linked()}
            fallback={
              <CollapsibleTrigger
                aria-label={accessible()}
                class={
                  expanded()
                    ? "flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-sm py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring hover:text-foreground"
                    : "flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring hover:text-foreground"
                }
              >
                {content()}
              </CollapsibleTrigger>
            }
          >
            {/* A link cannot sit inside a button: the trigger covers the row, the link lies over it. */}
            <CollapsibleTrigger
              aria-label={accessible()}
              class="absolute inset-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
            <div
              class={
                expanded()
                  ? "flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 py-1 group-hover/tool:text-foreground"
                  : "flex min-w-0 flex-1 items-center gap-1.5 py-1 group-hover/tool:text-foreground"
              }
            >
              {content()}
            </div>
          </Show>
        </Show>
      </div>
      <Show when={view().description}>
        {(description) => (
          <p
            data-helm-tool-description=""
            class="line-clamp-2 pb-1 text-[11px] leading-snug break-words text-muted-foreground"
          >
            {description()}
          </p>
        )}
      </Show>
      <Show when={view().heldChange}>
        {(changeId) => <DependencyReview changeId={changeId()} />}
      </Show>
      <Show when={typeErrorsNote()}>
        {(note) => (
          <p data-helm-preview-type-errors="" class="pb-1 text-[11px] text-warning-foreground">
            {note()}
          </p>
        )}
      </Show>
      <Show when={replayNote()}>
        {(note) => (
          <p class="pb-1 text-[11px]">
            <For each={note()}>
              {(notePart) => (
                <span
                  data-helm-replay-note={notePart.kind}
                  class={
                    notePart.kind === "divergence"
                      ? "text-warning-foreground"
                      : "text-muted-foreground"
                  }
                >
                  {notePart.text}
                </span>
              )}
            </For>
          </p>
        )}
      </Show>
      {/* An answered question's summary shows on the row, folded or open, as on a `ToolLine`. */}
      <QuestionResolution part={part()} />
      <Show when={expandable()}>
        <CollapsiblePanel>
          <div class="mt-1.5 mb-1 text-[11px] text-muted-foreground">
            {/* A body or a stream that titles each file with its path makes the paths line a
                repeat. */}
            <Show
              when={
                props.row.stream !== null || repeatsBody(view().detail, part())
                  ? null
                  : view().detail
              }
            >
              {(detail) => <p class="font-mono text-[11px] break-all">{detail()}</p>}
            </Show>
            <Show when={props.row.stream}>{(stream) => <WriterStream stream={stream()} />}</Show>
            <Show when={view().steps}>
              {(steps) => (
                <ol data-helm-app-steps="" class="mb-1 list-decimal pl-5 text-xs break-words">
                  <For each={steps()}>{(line) => <li>{line}</li>}</For>
                </ol>
              )}
            </Show>
            <ToolBody part={part()} consent={props.consent} />
            <Show when={props.row.nested.length > 0}>
              <div
                data-helm-nested-calls={part().toolCallId}
                class="mt-2 flex flex-col border-l border-border pl-2"
              >
                <For each={props.row.nested} keyed={(row: ActivityRow) => row.toolCallId}>
                  {(row) => <ToolRow row={row()} consent={props.consent} />}
                </For>
              </div>
            </Show>
            <Show when={!holdsRows() || !view().decoded}>
              <TechnicalDetails part={part()} view={view()} />
            </Show>
          </div>
        </CollapsiblePanel>
      </Show>
    </Collapsible>
  );
}

/**
 * A held dependency change's Review (`DependencyChangesContext`): while mounted, the view reads the
 * change's ending, which then replaces the step's sentence.
 */
function DependencyReview(props: { readonly changeId: string }): JSX.Element {
  const changes = useContext(DependencyChangesContext);
  if (changes === null) return null;
  onCleanup(changes.watch(props.changeId));
  return (
    <div class="pb-1">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        data-helm-action="review-dependency-change"
        onClick={() => changes.review(props.changeId)}
      >
        Review
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Reasoning
// ---------------------------------------------------------------------------------------------

/**
 * `ReasoningBlock.tsx:8-40`: live reasoning in a 4.5rem masked viewport that follows the newest
 * text (`.reasoning-stream` in the UI stylesheet).
 */
function ReasoningStream(props: { readonly text: string }): JSX.Element {
  let viewport: HTMLDivElement | undefined;
  let scroll: HTMLDivElement | undefined;
  createEffect(
    () => props.text,
    () => {
      if (viewport === undefined || scroll === undefined) return;
      const view = viewport;
      const content = scroll;
      const followLatest = (): void => {
        const offset = Math.max(0, content.scrollHeight - view.clientHeight);
        content.style.transition = "transform var(--reason-step) var(--reason-ease)";
        content.style.transform = `translateY(-${offset}px)`;
      };
      followLatest();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(followLatest);
      observer.observe(view);
      observer.observe(content);
      return () => observer.disconnect();
    },
  );
  return (
    <div class="reasoning-stream">
      <div
        ref={(node: HTMLDivElement) => {
          viewport = node;
        }}
        class="reasoning-stream-viewport"
      >
        <div
          ref={(node: HTMLDivElement) => {
            scroll = node;
          }}
          class="reasoning-stream-scroll"
        >
          <Markdown text={props.text} final={false} />
        </div>
      </div>
    </div>
  );
}

/** One thinking part's client timing (ruling 11): when this page first saw it live, and its length. */
export interface ReasoningTime {
  /** Epoch ms when first seen live; null when first seen final. */
  start: number | null;
  /** Whole seconds from `start` to final, once seen ending; null before, or when never seen live. */
  seconds: number | null;
}

/** Timing by thinking part key, shared by every block that shows the part. */
export type ReasoningTimes = Map<string, ReasoningTime>;

/**
 * The turn's reasoning timing. The transcript's turn owns one map and passes it to every view of
 * its entries, the side panel's included, so a block mounted later shows the same duration. Without
 * it a block keeps its own timing.
 */
export const ReasoningTimesContext = createContext<ReasoningTimes | null>(null);

/**
 * `ReasoningBlock.tsx:42-104`: thinking opens itself while its text streams, folds when it ends to
 * "Thought for N seconds", and keeps its content mounted once opened. Leading headings name the step
 * instead (`thoughtOf`), with the duration muted after them, and the content is the text below them;
 * a thought without such text (only headings, empty or redacted) has nothing to open. The duration
 * is client timing from first seen live to final (ruling 11), kept per part in
 * `ReasoningTimesContext`: a part first seen final, as after a reload, reads "Thought", or its
 * headings alone. A redacted part keeps "Thinking (redacted)", where upstream's blank text would
 * render nothing (`RB:73`). Content mounts on first open, so folded thinking costs no Markdown, and
 * closed content is `inert`.
 */
export function ReasoningBlock(props: {
  readonly part: HelmThinkingPart;
  readonly streaming: boolean;
}): JSX.Element {
  const times = useContext(ReasoningTimesContext) ?? new Map<string, ReasoningTime>();
  const key = untrack(() => props.part.key);
  const time =
    times.get(key) ??
    (() => {
      const created: ReasoningTime = {
        start: untrack(() => props.streaming) ? Date.now() : null,
        seconds: null,
      };
      times.set(key, created);
      return created;
    })();
  const thought = createMemo(() => thoughtOf(props.part.text, !props.streaming));
  const heading = (): string => (props.part.redacted ? "" : thought().headings.join(", "));
  const expandable = createMemo((): boolean => !props.part.redacted && thought().body !== "");
  const writing = createMemo((): boolean => props.streaming && expandable());
  const [toggled, setExpanded] = createSignal(untrack(writing), { ownedWrite: true });
  const expanded = (): boolean => expandable() && toggled();
  const [opened, setOpened] = createSignal(untrack(expanded), { ownedWrite: true });
  const [seconds, setSeconds] = createSignal(time.seconds, { ownedWrite: true });
  let wasStreaming = untrack(() => props.streaming);
  createEffect(
    () => props.streaming,
    (streaming) => {
      if (streaming) time.start ??= Date.now();
      else if (wasStreaming) {
        if (time.start !== null)
          time.seconds ??= Math.max(1, Math.round((Date.now() - time.start) / 1000));
        setSeconds(time.seconds);
      }
      wasStreaming = streaming;
    },
  );
  let wasWriting = untrack(writing);
  createEffect(writing, (now) => {
    if (now !== wasWriting) setExpanded(now);
    wasWriting = now;
  });
  createEffect(expanded, (open) => {
    if (open) setOpened(true);
  });
  const doneLabel = (): string => {
    if (props.part.redacted) return "Thinking (redacted)";
    const shown = seconds();
    return shown === null ? "Thought" : `Thought for ${shown} second${shown === 1 ? "" : "s"}`;
  };
  const label = (): JSX.Element => (
    <>
      <span
        class={
          expandable() && !expanded()
            ? "min-w-0 truncate text-[13px] leading-snug text-muted-foreground"
            : "min-w-0 break-words text-[13px] leading-snug text-muted-foreground"
        }
      >
        <Show when={props.streaming} fallback={heading() || doneLabel()}>
          <ShimmerText>{heading() || "Thinking"}</ShimmerText>
        </Show>
      </span>
      <Show when={!props.streaming && heading() !== "" ? seconds() : null}>
        {(shown) => (
          <span
            data-reasoning-duration=""
            class="shrink-0 text-xs tabular-nums text-muted-foreground opacity-70"
          >
            {`· ${formatDurationSeconds(shown())}`}
          </span>
        )}
      </Show>
    </>
  );
  return (
    <Collapsible
      open={expanded()}
      onOpenChange={setExpanded}
      disabled={!expandable()}
      forceMount={opened()}
      class={
        expanded()
          ? "my-1 min-w-0 rounded-lg border px-4 py-1.5 transition-[background-color,border-color] duration-200 motion-reduce:transition-none border-border bg-background"
          : "my-1 min-w-0 rounded-lg border px-4 py-1.5 transition-[background-color,border-color] duration-200 motion-reduce:transition-none border-transparent bg-transparent"
      }
      data-reasoning-state={props.streaming ? "active" : "complete"}
      data-expandable={expandable() ? "" : undefined}
    >
      <Show
        when={expandable()}
        fallback={<div class="flex min-h-7 items-center gap-1.5 py-1">{label()}</div>}
      >
        <CollapsibleTrigger class="group/reasoning flex min-h-7 w-full items-center gap-1.5 rounded-sm py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {label()}
          <Icon
            name="caret"
            size={12}
            class={
              expanded()
                ? "shrink-0 text-muted-foreground opacity-60 transition-[opacity,transform] duration-150 group-hover/reasoning:opacity-100 motion-reduce:transition-none rotate-90 opacity-100"
                : "shrink-0 text-muted-foreground opacity-60 transition-[opacity,transform] duration-150 group-hover/reasoning:opacity-100 motion-reduce:transition-none"
            }
          />
        </CollapsibleTrigger>
      </Show>
      <Show when={expandable()}>
        <CollapsiblePanel inert={expanded() ? undefined : true}>
          <div class="mt-2 mb-1 text-[13px] leading-relaxed text-muted-foreground">
            <Show
              when={props.streaming}
              fallback={
                <ShowMore size="md">
                  <Markdown text={thought().body} final={props.part.final} />
                </ShowMore>
              }
            >
              <ReasoningStream text={thought().body} />
            </Show>
          </div>
        </CollapsiblePanel>
      </Show>
    </Collapsible>
  );
}

// ---------------------------------------------------------------------------------------------
// The live line
// ---------------------------------------------------------------------------------------------

/** How long nothing may visibly move before the live line says work continues (`BD:33`). */
export const IDLE_ROW_DELAY_MS = 300;

/** What the live line reads of its turn. */
export type LiveLineTurn = Pick<
  ActivityTurn,
  "live" | "liveStep" | "liveLead" | "hasContent" | "visiblyInProgress"
>;

/**
 * `BuildDetails.tsx:1100-1120`: whether the live line is open. It holds open before the turn has
 * anything ("Starting…", then "Thinking…"). Otherwise it opens only once nothing has moved for
 * `IDLE_ROW_DELAY_MS`, so steps handing over never blink it, and a line already open hands over to
 * "Thinking…" without folding. Open at once when mounted during a pause.
 */
function createLiveOpen(turn: Accessor<LiveLineTurn | undefined>): Accessor<boolean> {
  // Memos, so a turn update that changes neither does not restart the delay.
  const hold = createMemo((): boolean => turn()?.live === true && !turn()!.hasContent);
  const idle = createMemo((): boolean => turn()?.live === true && !turn()!.visiblyInProgress);
  const [idleShown, setIdleShown] = createSignal(untrack(idle), { ownedWrite: true });
  createEffect(
    () => [idle(), hold(), idleShown()] as const,
    ([isIdle, isHeld, shown]) => {
      if (!isIdle) {
        if (shown) setIdleShown(false);
        return;
      }
      if (shown) return;
      if (isHeld) {
        setIdleShown(true);
        return;
      }
      const timer = setTimeout(() => setIdleShown(true), IDLE_ROW_DELAY_MS);
      return () => clearTimeout(timer);
    },
  );
  return () => hold() || (idle() && idleShown());
}

/**
 * `BuildDetails.tsx:288-310`: a live line on the timeline's marker and label columns, sized like a
 * step. Visual only: the one status region beside the log announces.
 */
function LiveStep(props: {
  readonly label: string;
  readonly icon: IconName;
  readonly shimmer: boolean;
  readonly rail: boolean;
}): JSX.Element {
  // Off the rail (a turn with no card yet) the line sits where the reply will, without a marker.
  return (
    <div class="build-details-step relative mb-3" data-live-step="">
      <Show when={props.rail}>
        {/* A folded line's spinner stops with its words' shine. */}
        <Icon
          name={props.icon}
          size={15}
          class={
            props.shimmer
              ? "build-details-marker"
              : "build-details-marker [&>path]:[animation-play-state:paused]"
          }
        />
      </Show>
      <div
        class={
          props.rail
            ? "my-1 border border-transparent px-4 py-1.5"
            : "my-1 border border-transparent py-1.5"
        }
      >
        <div class="flex min-h-7 min-w-0 items-center">
          {/* Keyed so a new line fades in; the fade sits outside the shimmer's animation. */}
          <Show when={props.label} keyed>
            {(label: string) => (
              <span class="build-details-live-label flex min-w-0">
                <Show
                  when={props.shimmer}
                  fallback={
                    <span class="min-w-0 truncate text-[13px] leading-snug text-muted-foreground">
                      {label}
                    </span>
                  }
                >
                  <ShimmerText class="min-w-0 truncate text-[13px] leading-snug">
                    {label}
                  </ShimmerText>
                </Show>
              </span>
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}

/**
 * `BuildDetails.tsx:316-327`: the one live line at the end of the list. It stays mounted and opens or
 * folds away, so work starting or finishing never moves the rows above it. A folding line keeps its
 * last open label.
 */
function LiveRow(props: {
  readonly turn: LiveLineTurn | undefined;
  readonly rail: boolean;
}): JSX.Element {
  const open = createLiveOpen(() => props.turn);
  // `BD:317`: seeded with the label at mount.
  const seed = untrack(() => props.turn?.liveStep ?? "");
  const shown = createMemo((previous: string | undefined): string =>
    open() ? (props.turn?.liveStep ?? previous ?? seed) : (previous ?? seed),
  );
  // The step's icon, kept with its words while the line folds.
  const glyph = (): IconName => {
    const lead = props.turn?.liveLead;
    return lead == null ? "live" : liveGlyph(lead);
  };
  const icon = createMemo((previous: IconName | undefined): IconName =>
    open() ? glyph() : (previous ?? untrack(glyph)),
  );
  return (
    <div class="build-details-live-row" data-live-row="" data-open={open() ? "" : undefined}>
      <div class="build-details-live-row-clip" aria-hidden={open() ? undefined : "true"}>
        {/* A folding line fades out with its last words, no longer animating. */}
        <LiveStep label={shown()} icon={icon()} shimmer={open()} rail={props.rail} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------

/** Entries a host renders itself: bubbles, classifier records and other messages. */
export type HostActivityEntry = Extract<
  ActivityEntry,
  { kind: "bubble" | "classifier" | "message" }
>;

export interface ActivityListProps {
  readonly entries: readonly ActivityEntry[];
  /** On the rail with markers (`BuildDetails.tsx:1186`); off it, entries stack plainly. */
  readonly rail: boolean;
  /** Entries with `fold` are hidden. They stay mounted, so a row never remounts as it folds. */
  readonly folded: boolean;
  /**
   * The entries before a turn's card (`cardIndex`): text reads as the answer reads, without its
   * prose card, and nothing fades in, since text may arrive here from the answer's place.
   */
  readonly plain?: boolean;
  /** Rows render their questions and confirmations; false in a host outside the chat. */
  readonly consent: boolean;
  readonly live: boolean;
  /**
   * The turn whose live line ends the list (`BuildDetails.tsx:1303`); a list without one has no
   * line. The line stays mounted and is hidden with a folded list.
   */
  readonly liveLine?: LiveLineTurn;
  /** A host's own entries; without it they are left out. Called once per entry key. */
  readonly renderEntry?: (entry: Accessor<HostActivityEntry>) => JSX.Element;
  /** The list element's id, for a control that expands it (`aria-controls`). */
  readonly id?: string;
  /** Called when an entry holding the focus becomes hidden, so the host can move it. */
  readonly onFocusLost?: () => void;
}

/**
 * One turn's entries in transcript order, keyed, so a row keeps its state while its turn runs,
 * settles and folds. Entries that arrive after the list mounted fade in (`openedWith`,
 * `BuildDetails.tsx:1045-1046`); entries that first show by unfolding do not.
 */
export function ActivityList(props: ActivityListProps): JSX.Element {
  let ready = false;
  onSettled(() => {
    ready = true;
  });
  // A host passes these from its turn, which a streamed delta makes anew. Each row reads them
  // through a memo, which notifies only when the value changes, so a delta re-runs only the rows
  // it changed, not every row of the turn.
  const folded = createMemo(() => props.folded);
  const rail = createMemo(() => props.rail);
  const live = createMemo(() => props.live);
  const hidden = (entry: ActivityEntry): boolean => folded() && entry.fold;
  // Markers are centred 1.25rem left of the rows (`.build-details-marker`): the rail's padding puts
  // them under the card's state icon, 0.875rem of padding, its 1px border and half its 16px in.
  return (
    <div
      id={props.id}
      data-activity-list=""
      data-rail={props.rail ? "" : undefined}
      class={props.rail ? "w-full pl-[calc(2.125rem+9px)]" : "w-full"}
    >
      <For each={props.entries} keyed={(entry: ActivityEntry) => entry.key}>
        {(entry) => {
          const enter = untrack(() => ready && props.plain !== true && !hidden(entry()));
          return (
            <EntryView
              entry={entry}
              enter={enter}
              plain={props.plain === true}
              hidden={hidden(entry())}
              rail={rail()}
              consent={props.consent}
              live={live()}
              renderEntry={props.renderEntry}
              onFocusLost={props.onFocusLost}
            />
          );
        }}
      </For>
      <Show when={props.liveLine !== undefined}>
        {/* Visual only inside a host's `aria-live` log: the status region announces. */}
        <div data-activity-live="" aria-live="off" hidden={props.folded}>
          <LiveRow turn={props.liveLine} rail={props.rail} />
        </div>
      </Show>
      <Show when={props.rail && !props.live && props.entries.length === 0}>
        <p class="text-sm text-muted-foreground">No steps recorded for this response.</p>
      </Show>
    </div>
  );
}

function EntryView(props: {
  readonly entry: Accessor<ActivityEntry>;
  readonly enter: boolean;
  readonly plain: boolean;
  readonly hidden: boolean;
  readonly rail: boolean;
  readonly consent: boolean;
  readonly live: boolean;
  readonly renderEntry: ((entry: Accessor<HostActivityEntry>) => JSX.Element) | undefined;
  readonly onFocusLost: (() => void) | undefined;
}): JSX.Element {
  const entry = props.entry;
  let element: HTMLElement | undefined;
  const ref = (node: HTMLElement): void => {
    element = node;
  };
  // A hidden entry drops the focus it holds; the host gets the chance to place it.
  createEffect(
    () => props.hidden,
    (hidden) => {
      if (hidden && element?.contains(document.activeElement) === true) props.onFocusLost?.();
    },
  );
  const kind = untrack(() => entry().kind);
  const of = <K extends ActivityEntry["kind"]>(_kind: K) =>
    entry() as Extract<ActivityEntry, { kind: K }>;
  switch (kind) {
    case "row":
      return (
        <div
          ref={ref}
          data-activity-entry="row"
          hidden={props.hidden}
          class={
            props.enter
              ? "build-details-step relative mb-3 timeline-row-in"
              : "build-details-step relative mb-3"
          }
        >
          <Show when={props.rail}>
            <ToolMarker toolName={of("row").row.part.toolName} />
          </Show>
          <ToolRow row={of("row").row} consent={props.consent} />
        </div>
      );
    case "text":
      if (props.plain)
        return (
          <div ref={ref} data-activity-entry="text" class="relative mb-3">
            <div data-helm-part="text">
              <Markdown text={of("text").part.text} final={of("text").part.final} paced />
            </div>
          </div>
        );
      // `BuildDetails.tsx:1284-1295`: text before the final answer, as a prose card.
      return (
        <div
          ref={ref}
          data-activity-entry="text"
          hidden={props.hidden}
          class={
            props.enter
              ? "build-details-step relative mb-3 timeline-row-in"
              : "build-details-step relative mb-3"
          }
        >
          <Show when={props.rail}>
            <span
              class="build-details-marker size-2.5 rounded-full bg-primary"
              aria-hidden="true"
            />
          </Show>
          <div
            data-helm-part="text"
            class="rounded-xl border border-border bg-background px-4 py-3 text-sm leading-relaxed shadow-sm"
          >
            <Markdown text={of("text").part.text} final={of("text").part.final} paced />
          </div>
        </div>
      );
    case "thinking":
      // `BuildDetails.tsx:1237-1251`: thinking is live while its turn runs and its part streams.
      return (
        <div
          ref={ref}
          data-activity-entry="thinking"
          hidden={props.hidden}
          class={
            props.enter
              ? "build-details-step relative mb-3 timeline-row-in"
              : "build-details-step relative mb-3"
          }
        >
          <Show when={props.rail}>
            <Icon name="reasoning" size={15} class="build-details-marker" />
          </Show>
          <div data-helm-part="thinking">
            <ReasoningBlock
              part={of("thinking").part}
              streaming={props.live && !of("thinking").part.final}
            />
          </div>
        </div>
      );
    case "image":
      return (
        <div
          ref={ref}
          data-activity-entry="image"
          hidden={props.hidden}
          class={props.enter ? "relative mb-3 timeline-row-in" : "relative mb-3"}
        >
          <p data-helm-part="image" class="text-xs text-muted-foreground">
            [image {of("image").part.mimeType}]
          </p>
        </div>
      );
    case "unknown":
      return (
        <div
          ref={ref}
          data-activity-entry="unknown"
          hidden={props.hidden}
          class={props.enter ? "relative mb-3 timeline-row-in" : "relative mb-3"}
        >
          <p data-helm-part="unknown" class="text-xs text-muted-foreground font-mono">
            unknown part: {of("unknown").part.rawType}
          </p>
        </div>
      );
    case "stop":
      return (
        <div
          ref={ref}
          data-activity-entry="stop"
          hidden={props.hidden}
          class={props.enter ? "relative mb-3 timeline-row-in" : "relative mb-3"}
        >
          <StopNoteLine note={of("stop").note} stopReason={of("stop").message.stopReason} />
        </div>
      );
    default: {
      const content = props.renderEntry?.(entry as Accessor<HostActivityEntry>);
      if (content == null) return null;
      return (
        <div
          ref={ref}
          data-activity-entry={kind}
          hidden={props.hidden}
          class={props.enter ? "relative mb-3 timeline-row-in" : "relative mb-3"}
        >
          {content}
        </div>
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------

/** `BuildDetails.tsx:533-537`. */
export function formatDurationSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

/** The time between a turn's bounds, "42s"; null without both. */
function turnDuration(turn: Pick<ActivityTurn, "startedAt" | "endedAt">): string | null {
  return turn.startedAt === null || turn.endedAt === null
    ? null
    : formatDurationSeconds(Math.floor((turn.endedAt - turn.startedAt) / 1_000));
}

/**
 * A finished turn's duration, worded by its outcome icon: "Worked for 42s", "Stopped after 12s",
 * "Failed after 8s". Null while live or waiting on a question, and without both times
 * (`ActivityTurn.endedAt`).
 */
export function finishedTurnTime(
  turn: Pick<ActivityTurn, "icon" | "startedAt" | "endedAt">,
): string | null {
  const time = turnDuration(turn);
  if (time === null) return null;
  switch (turn.icon) {
    case "done":
      return `Worked for ${time}`;
    case "stopped":
      return `Stopped after ${time}`;
    case "warning":
      return `Failed after ${time}`;
    case "live":
    case "question":
      return null;
  }
}

/**
 * The muted line under a finished turn that has no card (a plain answer, a classifier turn): its
 * duration (`finishedTurnTime`). Null for a turn with a card, whose header shows the duration, so
 * a turn shows it once.
 */
export function turnTimeLine(
  turn: Pick<ActivityTurn, "icon" | "startedAt" | "endedAt" | "title" | "plan">,
): string | null {
  return turnCardText(turn) === null ? finishedTurnTime(turn) : null;
}

/**
 * `BuildDetails.tsx:539-558`: whole seconds since `startedAt`, ticking each second while `active`
 * and not `paused`. `startedAt` is the turn's first message `timestamp`, so a reload keeps counting
 * from it; it may come from another clock, hence the clamp. The time paused since this mounted
 * does not count. No start, no time.
 */
export function createElapsedTime(
  active: Accessor<boolean>,
  startedAt: Accessor<number | null>,
  paused: Accessor<boolean> = () => false,
): Accessor<string | undefined> {
  const [now, setNow] = createSignal(Date.now(), { ownedWrite: true });
  let pausedMs = 0;
  createEffect(
    () => active() && !paused(),
    (on) => {
      if (!on) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1_000);
      return () => clearInterval(timer);
    },
  );
  createEffect(paused, (held) => {
    if (!held) return;
    const since = Date.now();
    return () => {
      pausedMs += Date.now() - since;
      setNow(Date.now());
    };
  });
  return () => {
    const start = startedAt();
    return active() && start !== null
      ? formatDurationSeconds(Math.max(0, Math.floor((now() - start - pausedMs) / 1_000)))
      : undefined;
  };
}

/** The programs a turn's rows saved, nested rows included, each once, in first-save order. */
export function turnProgramSaves(rows: readonly ActivityRow[]): string[] {
  const saved = new Set<string>();
  const visit = (row: ActivityRow): void => {
    const save = programSaveOf(row.part as HelmToolCall);
    if (save !== null) saved.add(save.programId);
    row.nested.forEach(visit);
  };
  rows.forEach(visit);
  return [...saved];
}

/**
 * The card's icon: its state, except that a done card shows the icon of the step its title names
 * first (`ActivityTurn.lead`), a tool's family or a thought's, and the check only without one or
 * for a tool of no family.
 */
function cardIconName(turn: ActivityTurn): IconName {
  // A live card's icon is its step's; a waiting question's stays the question.
  if (turn.icon === "live" && turn.liveLead !== null) return liveGlyph(turn.liveLead);
  if (turn.icon !== "done" || turn.lead === null) return turn.icon;
  if (turn.lead.kind === "thought") return "reasoning";
  const family = toolFamily(turn.lead.toolName);
  return family === "other" ? "done" : family;
}

/**
 * The title's line box has more room under the letters than over them, so centred in the row the
 * icon sits about 1px below the capitals' middle; it moves up that pixel.
 */
function CardIcon(props: { readonly name: IconName }): JSX.Element {
  const name = untrack(() => props.name);
  const tone =
    name === "warning"
      ? "text-destructive"
      : name === "stopped"
        ? "text-muted-foreground"
        : "text-foreground";
  return <Icon name={name} size={16} class={`shrink-0 -translate-y-px ${tone}`} />;
}

/**
 * The end of a card's header: the turn's time, "54s". Visual only: the card says it in words beside
 * it.
 */
function CardMeta(props: {
  readonly elapsed: string | undefined;
  /** The finished turn's duration (`turnDuration`) and its words (`finishedTurnTime`). */
  readonly duration: string | null;
  readonly worded: string | null;
}): JSX.Element {
  const worded = () => props.worded;
  return (
    <span
      aria-hidden="true"
      class="flex shrink-0 items-center gap-1 text-xs font-normal italic tabular-nums text-muted-foreground"
    >
      <Show when={props.elapsed}>
        {(elapsed) => <span data-activity-elapsed="">{elapsed()}</span>}
      </Show>
      <Show when={worded()}>
        {(words) => (
          <span data-activity-duration="" title={words()}>
            {props.duration}
          </span>
        )}
      </Show>
    </span>
  );
}

/**
 * A card's header row: the turn's icon (`cardIconName`), `title`, shimmering while `shimmer`, and
 * the turn's time (`CardMeta`) with its words for a screen reader. `oneLine` cuts the title at one
 * line (the dock's pane); it takes two by default.
 */
export function ActivityCardHeader(props: {
  readonly turn: ActivityTurn;
  readonly title: string;
  readonly titleId: string;
  readonly shimmer: boolean;
  readonly oneLine?: boolean;
  /** Makes the title a button: the dock's collapsed card opens the turn with it. */
  readonly onTitle?: (() => void) | undefined;
}): JSX.Element {
  const replayPaused = useContext(ReplayPausedContext);
  // A streamed delta makes a new turn: the title's props read it through a memo, so the delta
  // re-applies none of them.
  const live = createMemo(() => props.turn.live);
  // The icon and the times as one value, for the same reason: a delta that leaves them alone
  // re-runs none of the parts that show them.
  const outline = createMemo(
    () => ({
      icon: cardIconName(props.turn),
      duration: turnDuration(props.turn),
      worded: finishedTurnTime(props.turn),
    }),
    {
      equals: (a, b) => a.icon === b.icon && a.duration === b.duration && a.worded === b.worded,
    },
  );
  const elapsedTime = createElapsedTime(
    live,
    () => props.turn.startedAt,
    () => replayPaused?.() ?? false,
  );
  return (
    // `relative` holds the `sr-only` text, which is absolutely positioned.
    <div class="relative flex min-h-6 items-center gap-2">
      <Show when={outline().icon} keyed>
        {(name: IconName) => <CardIcon name={name} />}
      </Show>
      {/* A live title or step summary changes with every step; the status region announces
          instead. */}
      <Dynamic
        component={props.onTitle === undefined ? "span" : "button"}
        id={props.titleId}
        type={props.onTitle === undefined ? undefined : "button"}
        title={props.onTitle === undefined ? undefined : "Open this turn"}
        onClick={props.onTitle}
        aria-live={live() ? "off" : undefined}
        class={[
          props.oneLine === true
            ? "min-w-0 flex-1 truncate leading-snug"
            : "min-w-0 flex-1 line-clamp-2 leading-snug",
          props.onTitle === undefined
            ? ""
            : "cursor-pointer rounded-sm text-start hover:underline focus-visible:outline-2 focus-visible:outline-ring",
        ]}
      >
        <Show when={props.shimmer} fallback={props.title}>
          <ShimmerText>{props.title}</ShimmerText>
        </Show>
      </Dynamic>
      <CardMeta elapsed={elapsedTime()} duration={outline().duration} worded={outline().worded} />
      <Show when={elapsedTime()}>
        {(elapsed) => <span class="sr-only" aria-live="off">{`Elapsed time ${elapsed()}`}</span>}
      </Show>
      <Show when={outline().worded}>{(words) => <span class="sr-only">{words()}</span>}</Show>
    </div>
  );
}

/**
 * What a finished turn's card offers on what the turn saved: the view's controls for its project
 * revision (`TurnRevisionActionsContext`, Helm's Deploy), then "Open tool" for each program it
 * saved where the host can open one (`ProgramLinksContext`). Nothing while the turn runs.
 */
/**
 * The chat's Retry (`ChatRetry`) when it is offered on one of `turn`'s replies: a finished turn
 * whose last reply failed or was stopped. Null outside a chat or for any other turn.
 */
function offeredOn(retry: ChatRetry | null, turn: ActivityTurn): ChatRetry | null {
  if (retry === null || turn.live) return null;
  const reply = retry.reply();
  return reply !== null &&
    turn.entries.some((entry) => entry.kind === "stop" && entry.message.key === reply)
    ? retry
    : null;
}

/** Retry for a failed reply's re-run, Continue for a stopped one's. */
function retryLabel(turn: ActivityTurn, retry: ChatRetry): "Retry" | "Continue" {
  const reply = retry.reply();
  const stop = turn.entries.find((entry) => entry.kind === "stop" && entry.message.key === reply);
  return stop?.kind === "stop" && stop.note.kind === "failed" ? "Retry" : "Continue";
}

/** The turn offers Retry (`ActivityCardActions` shows it): its card keeps a footer for it. */
export function useTurnRetryOffered(turn: () => ActivityTurn): () => boolean {
  const retry = useContext(ChatRetryContext);
  return () => offeredOn(retry, turn()) !== null;
}

/** A refused Retry of `turn`, coded, under the card's buttons. */
export function ActivityCardRetryError(props: { readonly turn: ActivityTurn }): JSX.Element {
  const retry = useContext(ChatRetryContext);
  return (
    <Show when={offeredOn(retry, props.turn)?.error()}>
      {(message) => (
        <p role="alert" data-conversation-error="retry" class="mt-1.5 text-xs text-destructive">
          {message()}
        </p>
      )}
    </Show>
  );
}

/**
 * The card's own buttons, before the host's: Deploy's controls for the revision the finished turn
 * saved, "Open tool" for each program it saved, and Retry while the chat offers it on the turn's
 * failed reply (`chat-retry.ts`), which re-runs the failed request in this turn; on a stopped reply
 * the same button is Continue, which goes on from the steps that finished before the Stop.
 */
export function ActivityCardActions(props: { readonly turn: ActivityTurn }): JSX.Element {
  const retry = useContext(ChatRetryContext);
  const links = useContext(ProgramLinksContext);
  const revisionActions = useContext(TurnRevisionActionsContext);
  const savedRevision = (): string | null =>
    revisionActions === null || props.turn.live ? null : props.turn.savedRevision;
  const saves = (): string[] =>
    links === null || props.turn.live ? [] : turnProgramSaves(props.turn.rows);
  return (
    <>
      <Show when={savedRevision()}>{(revision) => revisionActions?.controls(revision)}</Show>
      <For each={saves()}>
        {(programId) => (
          <span data-helm-program-save={programId} class="contents">
            <button
              type="button"
              data-helm-action="open-tool"
              data-program={programId}
              onClick={() => links?.open(programId)}
              class="inline-flex min-h-9 min-w-0 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-[background-color,scale] duration-150 hover:bg-primary/90 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <span class="truncate">{saves().length > 1 ? `Open ${programId}` : "Open tool"}</span>
              <Icon name="arrow" size={14} class="shrink-0" />
            </button>
          </span>
        )}
      </For>
      <Show when={offeredOn(retry, props.turn)}>
        {(offered) => (
          <Button
            type="button"
            variant="unstyled"
            size="sm"
            data-conversation-action={
              retryLabel(props.turn, offered()) === "Retry" ? "retry" : "continue"
            }
            title={
              retryLabel(props.turn, offered()) === "Retry"
                ? "Run the failed request again"
                : "Go on from where the turn stopped"
            }
            disabled={offered().pending()}
            loading={offered().pending()}
            onClick={() => void offered().retry()}
            class="shrink-0 gap-1 rounded-full border border-border px-3 text-foreground transition-[background-color,color,scale] duration-150 hover:bg-muted active:scale-[0.96]"
          >
            <Icon
              name={retryLabel(props.turn, offered()) === "Retry" ? "retrying" : "arrow"}
              size={14}
              class="shrink-0"
            />
            {retryLabel(props.turn, offered())}
          </Button>
        )}
      </Show>
    </>
  );
}

/**
 * The turn's summary card (`BuildDetails.tsx:826-937`): state icon, title (`turnCardText`), elapsed
 * time while live and the duration once finished (`CardMeta`), and, with a plan, the step summary under the title and the plan's tasks (`TaskList`), always shown. The footer holds "Open tool" for each program the
 * finished turn saved where the host can open one (upstream's "Preview site",
 * `BuildDetails.tsx:910-920`), Retry (Continue after a Stop) while the chat offers it, and
 * "Steps", led by the view's controls for the project revision the finished turn saved
 * (`TurnRevisionActionsContext`), with their status line under the row; a card without `onView`
 * (the activity panel's) has no footer, and a finished turn with no entries or whose title is its
 * only step (`stepsInTitle`) has no Steps, nor a footer unless it offers Retry. `onView` is the host's: the
 * in-chat group toggles its expand. Its icon says what it opens: the sidebar (`sidebar`), a list in
 * the chat (a caret, with `expanded`), or a dialog (none). `expanded` sets `aria-expanded` and `controls` sets
 * `aria-controls` for a host that expands in place. "Steps" is described by the title and, under a plan, by
 * the step summary, which carries the outcome. The steps start open while the turn is live and
 * closed otherwise. The card fits its content between 320 and 600 px; live, it only grows. `wide` is the activity panel's, which has the room: the full width.
 */
export function ActivityCard(props: {
  readonly turn: ActivityTurn;
  readonly onView?: () => void;
  readonly expanded?: boolean;
  readonly controls?: string;
  readonly sidebar?: boolean;
  readonly selected?: boolean;
  readonly wide?: boolean;
}): JSX.Element {
  const titleId = createUniqueId();
  const sublineId = createUniqueId();
  const revisionActions = useContext(TurnRevisionActionsContext);
  // The project revision the finished turn saved, for the view's status line on it (Deploy's).
  const savedRevision = (): string | null =>
    revisionActions === null || props.turn.live ? null : props.turn.savedRevision;
  const text = () => turnCardText(props.turn);
  // A finished turn with no entries (a plan set, then the answer), or whose title is its only
  // step, has nothing to view; a live one shows its live line. A failed one keeps its footer for
  // Retry.
  const viewable = (): boolean =>
    props.turn.live || (props.turn.entries.length > 0 && !props.turn.stepsInTitle);
  const retryOffered = useTurnRetryOffered(() => props.turn);
  let card: HTMLDivElement | undefined;
  // A card fits its content, 320 to 600 px wide. While the turn is live its title changes with
  // every step, so the card keeps the widest width it has reached instead of following the title
  // back and forth; it keeps that width once the turn finishes. A card loaded finished just fits.
  createEffect(
    () => props.turn.live && props.wide !== true,
    (growOnly) => (growOnly && card !== undefined ? keepLargest(card, false) : undefined),
  );
  return (
    <div
      ref={(node: HTMLDivElement) => {
        card = node;
      }}
      data-activity-card={props.turn.key}
      data-activity-state={props.turn.icon}
      class={
        props.wide === true
          ? "my-3 w-full overflow-hidden rounded-2xl border bg-card shadow-sm border-border"
          : props.selected === true
            ? "my-3 w-fit min-w-[min(100%,max(320px,var(--chat-kept-width,0px)))] max-w-[min(100%,600px)] overflow-hidden rounded-2xl border bg-card shadow-sm border-ring/60 ring-1 ring-ring/30"
            : "my-3 w-fit min-w-[min(100%,max(320px,var(--chat-kept-width,0px)))] max-w-[min(100%,600px)] overflow-hidden rounded-2xl border bg-card shadow-sm border-border"
      }
    >
      <div class="min-h-11 px-3.5 py-2.5 text-[13px] font-medium text-foreground">
        <ActivityCardHeader
          turn={props.turn}
          title={text()?.title ?? ""}
          titleId={titleId}
          shimmer={props.turn.live && props.turn.plan === null}
        />
        <Show when={text()?.subline}>
          {(subline) => (
            <p
              id={sublineId}
              data-turn-summary=""
              aria-live={props.turn.live ? "off" : undefined}
              class="mt-0.5 pl-6 text-xs font-normal leading-snug text-muted-foreground line-clamp-2"
            >
              <Show when={props.turn.live} fallback={subline()}>
                <ShimmerText>{subline()}</ShimmerText>
              </Show>
            </p>
          )}
        </Show>
        <Show when={props.turn.plan}>{(plan) => <TaskList plan={plan()} />}</Show>
      </div>
      <Show when={viewable() || retryOffered() ? props.onView : undefined}>
        {(onView) => (
          <div class="border-t border-border px-3.5 py-2.5">
            <div class="flex min-h-9 items-center justify-end gap-2">
              <ActivityCardActions turn={props.turn} />
              <Show when={viewable()}>
                <button
                  type="button"
                  data-activity-view=""
                  onClick={() => onView()()}
                  aria-current={props.selected === true ? "true" : undefined}
                  aria-expanded={
                    props.expanded === undefined ? undefined : props.expanded ? "true" : "false"
                  }
                  aria-controls={props.controls}
                  aria-describedby={
                    // Under a plan's title the step summary carries the outcome ("Refused: …").
                    text()?.subline == null ? titleId : `${titleId} ${sublineId}`
                  }
                  class="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-foreground transition-[background-color,color,scale] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <Show when={props.sidebar === true}>
                    <Icon name="panel" size={14} class="shrink-0" />
                  </Show>
                  <Show when={props.expanded !== undefined}>
                    <Icon
                      name="caret"
                      size={14}
                      class={
                        props.expanded === true
                          ? "shrink-0 transition-transform duration-150 motion-reduce:transition-none rotate-90"
                          : "shrink-0 transition-transform duration-150 motion-reduce:transition-none"
                      }
                    />
                  </Show>
                  Steps
                </button>
              </Show>
            </div>
            <ActivityCardRetryError turn={props.turn} />
            <Show when={savedRevision()}>{(revision) => revisionActions?.status(revision)}</Show>
          </div>
        )}
      </Show>
    </div>
  );
}
