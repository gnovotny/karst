import { render, type JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { createBottomFollower, FOLLOW_BOTTOM_PX } from "@karst/chat/follow-bottom";
import { HELM_SHELL_CHANGED_EVENT, helmTabVisible } from "./helm-shell";
import { Callout, TextField, TextFieldInput, ToggleGroup, ToggleGroupItem } from "@karst/catalog";
import { HelmIcon } from "./helm-icons";
import { createRowWindow } from "./list-virtualizer";
import { ansiSpanClass } from "./logs-ansi";
import { logsPageChannel, type LogsChannel } from "./logs-channel";
import {
  filterLogRows,
  INITIAL_LOGS_VIEW,
  LOG_LEVELS,
  logsAfterReply,
  logsFilterStatus,
  type LogLevel,
  type LogRow,
} from "./logs-model";

// Class strings stay static literals: the UI stylesheet generator scans this source text.

/** The log is a file the service only appends to; a read with nothing new costs one `stat`. */
const LOGS_POLL_MS = 2_000;
/** A one-line row (`leading-5`); a wrapped row is measured when it renders. */
const LOG_ROW_PX = 20;
/** The log's top padding (`p-3`), above the first row. */
const LOG_PADDING_PX = 12;
const LEVEL_LABELS: Readonly<Record<LogLevel, string>> = {
  error: "Errors",
  warn: "Warnings",
  info: "Info",
};
// The level pills, as the catalog's FilterBar draws its pills: ghost and extra small, fully round, pressed on the secondary fill.
const PILL =
  "h-6 rounded-full px-2.5 text-xs data-[pressed]:bg-secondary data-[pressed]:shadow-none dark:data-[pressed]:bg-secondary dark:data-[pressed]:shadow-none";

function LogLine(props: { readonly row: LogRow }): JSX.Element {
  return (
    <div
      class={
        props.row.skipped
          ? "min-h-5 whitespace-pre-wrap break-all italic text-(--ansi-bright-black)"
          : "min-h-5 whitespace-pre-wrap break-all"
      }
    >
      <For each={props.row.spans}>
        {(span) => (
          <span
            class={ansiSpanClass(span)}
            style={span.colorCss === undefined ? undefined : { color: span.colorCss }}
          >
            {span.text}
          </span>
        )}
      </For>
    </div>
  );
}

function LogsPanel(props: {
  readonly channel: LogsChannel;
  readonly document: Document;
}): JSX.Element {
  const [view, setView] = createSignal(INITIAL_LOGS_VIEW);
  const [query, setQuery] = createSignal("");
  const [levels, setLevels] = createSignal<readonly LogLevel[]>([]);
  const shownRows = createMemo(() =>
    filterLogRows(view().rows, { text: query(), levels: levels() }),
  );
  // A string memo: the status text changes, and is announced, only when the matches do.
  const status = createMemo(() => logsFilterStatus(view().rows, shownRows()));
  const follower = createBottomFollower();
  createEffect(
    () => shownRows(),
    () => follower.follow(),
  );
  // A filter swaps the rows under the reader: the view goes to the newest match.
  createEffect(
    () => [query(), levels()],
    () => follower.pin(),
  );
  let current = INITIAL_LOGS_VIEW;
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const shown = (): boolean => helmTabVisible(props.document, "logs");
  let wasShown = shown();
  const read = async (): Promise<void> => {
    timer = undefined;
    if (disposed || reading || !shown()) return;
    reading = true;
    const reply = await props.channel.read(current.cursor);
    reading = false;
    if (disposed) return;
    current = logsAfterReply(current, reply);
    setView(current);
    if (!current.stopped && shown()) timer = setTimeout(() => void read(), LOGS_POLL_MS);
  };
  // Only a new show reads: the event also fires for each width change while the tab is open.
  const shellChanged = (): void => {
    const nowShown = shown();
    if (nowShown && !wasShown && timer === undefined) void read();
    wasShown = nowShown;
  };
  props.document.addEventListener(HELM_SHELL_CHANGED_EVENT, shellChanged);
  void read();
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
    props.document.removeEventListener(HELM_SHELL_CHANGED_EVENT, shellChanged);
  });
  // Rows keep their identity across reads (`logs-model.ts`), so a row's key is its object's.
  const keys = new WeakMap<LogRow, string>();
  let nextKey = 0;
  const keyOf = (row: LogRow): string => {
    let key = keys.get(row);
    if (key === undefined) {
      key = String(nextKey++);
      keys.set(row, key);
    }
    return key;
  };
  let scroller: HTMLDivElement | undefined;
  const list = createRowWindow({
    rows: () => shownRows().map((row) => ({ key: keyOf(row), size: LOG_ROW_PX })),
    getScrollElement: () => scroller,
    scrollMargin: LOG_PADDING_PX,
    overscan: 20,
    endSlack: FOLLOW_BOTTOM_PX,
  });
  return (
    <section data-logs-panel="" class="flex min-h-0 flex-1 flex-col">
      <header class="grid gap-0.5 px-4 pb-2 pt-4">
        <h2 class="text-sm font-medium">Server logs</h2>
        <p class="text-xs text-muted-foreground">
          Project activity log. <em>Not</em> the app's console output.
        </p>
      </header>
      <div class="flex flex-wrap items-center gap-2 px-4 pb-2">
        {/* The search field, as the Projection tab's filter. */}
        <TextField value={query()} onChange={setQuery} class="relative min-w-0 flex-1 basis-40!">
          <HelmIcon
            name="search"
            class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <TextFieldInput
            type="search"
            aria-label="Filter lines"
            placeholder="Filter lines"
            autocomplete="off"
            spellcheck={false}
            data-logs-filter=""
            class="h-8 px-7 text-xs"
          />
        </TextField>
        <ToggleGroup
          multiple
          aria-label="Levels"
          value={[...levels()]}
          onChange={(next: string[]) =>
            setLevels(LOG_LEVELS.filter((level) => next.includes(level)))
          }
          class="flex-wrap justify-start"
        >
          <For each={LOG_LEVELS}>
            {(level) => (
              <ToggleGroupItem value={level} data-logs-level={level} class={PILL}>
                {LEVEL_LABELS[level]}
              </ToggleGroupItem>
            )}
          </For>
        </ToggleGroup>
      </div>
      {/* The filter's count, the only thing Logs announces (openclaw's region and status). Kept
          for the tab's life so it is announced; empty, it has no line box and takes no room. */}
      <p
        role="status"
        class={
          status() === ""
            ? "px-4 text-xs text-muted-foreground"
            : "px-4 pb-2 text-xs text-muted-foreground"
        }
      >
        {status()}
      </p>
      <Show when={view().problem}>
        {(problem) => (
          <Callout variant="error" role="alert" class="mx-4 mb-2">
            {problem()}
          </Callout>
        )}
      </Show>
      <div
        ref={(element: HTMLDivElement) => {
          scroller = element;
          follower.ref(element);
        }}
        role="region"
        aria-label="Server logs"
        tabindex="0"
        class="mx-4 mb-4 min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-(--ansi-background) p-3 font-mono text-xs leading-5 text-(--ansi-foreground) focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Show
          when={shownRows().length > 0}
          fallback={
            <span class="text-(--ansi-bright-black)">
              {view().rows.length === 0 ? "No log lines yet." : "No lines match the filter."}
            </span>
          }
        >
          {/* The follower watches this box: it takes the list's full height as rows arrive. */}
          <div
            ref={follower.content}
            role="list"
            class="relative"
            style={{ height: `${list.totalSize()}px` }}
          >
            <For each={list.items()} keyed={(item) => item.key}>
              {(item) => (
                <div
                  role="listitem"
                  aria-posinset={item().index + 1}
                  aria-setsize={shownRows().length}
                  data-index={item().index}
                  ref={list.measureElement}
                  class="absolute inset-x-0 top-0"
                  style={{ transform: `translateY(${item().start - LOG_PADDING_PX}px)` }}
                >
                  <Show when={shownRows()[item().index]}>{(row) => <LogLine row={row()} />}</Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </section>
  );
}

export interface LogsPanelMount {
  dispose(): void;
  prepareReload(): boolean;
}

/** Mounted by the shell on the Logs tab's first show. */
export function mountLogsPanel(
  element: HTMLElement,
  options: { readonly channel?: LogsChannel } = {},
): LogsPanelMount {
  const channel = options.channel ?? logsPageChannel();
  const dispose = render(
    () => <LogsPanel channel={channel} document={element.ownerDocument} />,
    element,
  );
  return { dispose, prepareReload: () => true };
}
