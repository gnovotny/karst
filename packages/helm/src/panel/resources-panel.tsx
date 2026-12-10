import { render, type JSX } from "@solidjs/web";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { cn, IconButton } from "@karst/catalog";
import type {
  KarstboxBridgeHostElement,
  ResourceSampleV1,
} from "@karst/client-runtime/karstbox-bridge";
import type { NodeResourceSampleV1 } from "../project-resources-protocol";
import { HelmIcon } from "./helm-icons";
import { HELM_SHELL_CHANGED_EVENT, helmTabVisible } from "./helm-shell";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { CenteredLoading } from "./centered-state";
import { RowCard, TAB_BODY_CLASS, TitledSection } from "./settings-layout";
import { readKarstboxFlag } from "./karstbox-flag";
import {
  appendHistory,
  chartPath,
  cpuText,
  figureText,
  footerState,
  formatBytes,
  formatPercent,
  holdWhile,
  karstCpuShare,
  latenessText,
  machineMemoryText,
  memoryLevel,
  memoryTotal,
  pressureLevel,
  pressureText,
  rowShares,
  sampleHasLateness,
  sampleMemoryLevel,
  sampleStale,
  sampleUnsupported,
  statusLine,
  totalText,
  watchTab,
  watchUntilUnsupported,
  type HistoryPoint,
  type ResourceLevel,
  type ResourceSample,
  type ResourceSource,
} from "./resources-model";
import { routeResourceSource } from "./resources-route";

// Class strings stay static literals: the UI stylesheet generator scans this source text.

/**
 * The footer's resource slot: the Resources icon, which opens the tab. A dot on it shows the
 * sample's level (amber, or red and pulsing), the icon dims when the sample is stale, and the tip
 * gives the concern and the figures, or why none are recent (`footerState`). Mounted only while Helm is open, so its
 * subscription ends when Helm closes; it draws nothing and runs no clock until the first sample,
 * and nothing in a browser without the monitor's APIs, where its watch ends.
 */
export function ResourcesFooter(props: {
  readonly bridge: ResourceSource;
  readonly onOpen: () => void;
  /** Stories: a fixed sample and clock instead of the bridge's. */
  readonly sample?: ResourceSample;
  readonly now?: number;
}): JSX.Element {
  const [sample, setSample] = createSignal<ResourceSample | undefined>(props.sample);
  const [now, setNow] = createSignal(props.now ?? Date.now());
  const [reachable, setReachable] = createSignal(true);
  if (props.sample === undefined) {
    let clock: (() => void) | undefined;
    const tick = () => setNow(Date.now());
    const stop = watchUntilUnsupported(
      props.bridge,
      "footer",
      (next) => {
        setSample(next);
        setReachable(true);
        tick();
        clock = holdWhile(true, clock, () => {
          const timer = setInterval(tick, 1_000);
          return () => clearInterval(timer);
        });
      },
      setReachable,
    );
    onCleanup(() => {
      stop();
      clock = holdWhile(false, clock, () => () => {});
    });
  }
  return (
    <Show when={sample() !== undefined && !sampleUnsupported(sample()!) ? sample() : undefined}>
      {(current) => {
        const stale = () => sampleStale(current(), now());
        const state = () => footerState(current(), stale(), reachable());
        return (
          <IconButton
            size="icon"
            variant="unstyled"
            label="Resources"
            tooltip={state().tip}
            tooltipMarks={HELM_OVERLAY_MARKS}
            data-helm-footer-resources=""
            data-level={state().level}
            data-stale={stale() ? "" : undefined}
            class="relative"
            onClick={() => props.onOpen()}
          >
            <HelmIcon name="activity" class={stale() ? "opacity-50" : undefined} />
            <Show when={state().level !== "normal"}>
              <span
                aria-hidden="true"
                class={
                  state().level === "red"
                    ? "absolute top-1 right-1 size-2 rounded-full bg-destructive motion-safe:animate-pulse"
                    : "absolute top-1 right-1 size-2 rounded-full bg-warning-foreground"
                }
              />
            </Show>
          </IconButton>
        );
      }}
    </Show>
  );
}

const LEVEL_TEXT = {
  normal: "text-foreground",
  amber: "text-warning-foreground",
  red: "text-destructive",
} as const;
const LEVEL_CHART = {
  normal: "h-9 w-full text-muted-foreground",
  amber: "h-9 w-full text-warning-foreground",
  red: "h-9 w-full text-destructive",
} as const;

/**
 * A 10-minute chart filling its tile: a faint baseline, then the history's line with a light fill
 * under it (`chartPath`), as steps for a level.
 */
function Sparkline(props: {
  readonly history: readonly HistoryPoint[];
  readonly field: "memory" | "pressure" | "cpu";
  readonly now: number;
  readonly max: number;
  readonly level: ResourceLevel;
}): JSX.Element {
  const path = () =>
    chartPath(props.history, props.field, {
      now: props.now,
      width: 300,
      height: 36,
      max: props.max,
      step: props.field === "pressure",
    });
  return (
    <svg
      viewBox="0 0 300 36"
      preserveAspectRatio="none"
      class={LEVEL_CHART[props.level]}
      aria-hidden="true"
    >
      <line
        x1="0"
        y1="35.5"
        x2="300"
        y2="35.5"
        stroke="currentColor"
        stroke-opacity="0.25"
        vector-effect="non-scaling-stroke"
      />
      <Show when={path()}>
        {(drawn) => (
          <>
            <path d={drawn().area} fill="currentColor" fill-opacity="0.12" />
            <path
              d={drawn().line}
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
          </>
        )}
      </Show>
    </svg>
  );
}

/** One figure of the overview card: its label, its value, an optional line under it, its chart. */
function Tile(props: {
  readonly label: string;
  readonly value: string;
  readonly level: ResourceLevel;
  readonly detail?: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <div class="grid min-w-0 content-start gap-1 border-border px-3.5 pb-2.5 pt-3 not-first:border-l">
      <div class="text-xs text-muted-foreground">{props.label}</div>
      <div class={cn("truncate text-base font-medium tabular-nums", LEVEL_TEXT[props.level])}>
        {props.value}
      </div>
      <Show when={props.detail}>
        {(detail) => (
          <div class="truncate text-xs text-muted-foreground tabular-nums">{detail()}</div>
        )}
      </Show>
      <div class="pt-1">{props.children}</div>
    </div>
  );
}

/** The overview card: the machine (karstbox: pressure; Node: CPU) and Karst's memory, each charted. */
function Overview(props: {
  readonly sample: ResourceSample;
  readonly history: readonly HistoryPoint[];
  readonly now: number;
}): JSX.Element {
  const memoryMax = (): number =>
    Math.max(1, ...props.history.map((point) => point.memory ?? 0)) * 1.25;
  const node = (): NodeResourceSampleV1 | undefined =>
    props.sample.runtime === "node" ? props.sample : undefined;
  return (
    <RowCard class="grid-cols-2">
      <Show
        when={node()}
        fallback={
          <Tile
            label="Machine load"
            value={pressureText((props.sample as ResourceSampleV1).machine.pressure)}
            level={pressureLevel((props.sample as ResourceSampleV1).machine.pressure)}
          >
            <Sparkline
              history={props.history}
              field="pressure"
              now={props.now}
              max={4}
              level={pressureLevel((props.sample as ResourceSampleV1).machine.pressure)}
            />
          </Tile>
        }
      >
        {(current) => (
          <Tile
            label="CPU"
            value={figureText(current().machine.cpuPercent, formatPercent)}
            detail={`Karst ${totalText(karstCpuShare(current()), formatPercent)}`}
            level="normal"
          >
            <Sparkline
              history={props.history}
              field="cpu"
              now={props.now}
              max={100}
              level="normal"
            />
          </Tile>
        )}
      </Show>
      <Tile
        label="Memory"
        value={totalText(memoryTotal(props.sample), formatBytes)}
        detail={node() === undefined ? undefined : `Machine ${machineMemoryText(node()!)}`}
        level={sampleMemoryLevel(props.sample)}
      >
        <Sparkline
          history={props.history}
          field="memory"
          now={props.now}
          max={memoryMax()}
          level={sampleMemoryLevel(props.sample)}
        />
      </Tile>
    </RowCard>
  );
}

/**
 * The process card: a row per key, its label, then lateness (if sampled) and CPU (Node) in small
 * columns, a small meter of its memory against the largest row's, and its memory.
 */
function Processes(props: { readonly sample: ResourceSample }): JSX.Element {
  const shares = () => rowShares(props.sample);
  const lateness = () => sampleHasLateness(props.sample);
  const cpu = () => props.sample.runtime === "node";
  return (
    <RowCard>
      <div class="flex items-center gap-3 px-3.5 pb-1 pt-2 text-xs text-muted-foreground">
        <span class="min-w-0 flex-1">Process</span>
        <Show when={lateness()}>
          <span class="w-14 text-right">Lateness</span>
        </Show>
        <Show when={cpu()}>
          <span class="w-16 text-right">CPU</span>
        </Show>
        <span class="w-10 shrink-0" />
        <span class="w-20 text-right">Memory</span>
      </div>
      <For each={props.sample.processes}>
        {(row) => (
          <div
            data-resources-row={row.key}
            title={row.key}
            class="flex min-h-9 items-center gap-3 border-t border-border px-3.5 text-sm"
          >
            <span class="min-w-0 flex-1 truncate">{row.label}</span>
            <Show when={lateness()}>
              <span class="w-14 truncate text-right text-xs text-muted-foreground tabular-nums">
                {"late" in row && row.late !== undefined ? latenessText(row.late) : ""}
              </span>
            </Show>
            <Show when={cpu()}>
              <span class="w-16 truncate text-right text-xs text-muted-foreground tabular-nums">
                {cpuText(row) ?? ""}
              </span>
            </Show>
            <span
              aria-hidden="true"
              class="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted"
            >
              <Show when={shares().get(row.key)}>
                {(share) => (
                  <span
                    class={
                      memoryLevel(props.sample, row) === "amber"
                        ? "block h-full rounded-full bg-warning-foreground"
                        : "block h-full rounded-full bg-muted-foreground/50"
                    }
                    style={{ width: `${(share() * 100).toFixed(1)}%` }}
                  />
                )}
              </Show>
            </span>
            <span
              class={
                "value" in row.memoryBytes
                  ? cn("w-20 text-right tabular-nums", LEVEL_TEXT[memoryLevel(props.sample, row)])
                  : "w-20 truncate text-right text-xs text-muted-foreground"
              }
            >
              {figureText(row.memoryBytes, formatBytes)}
            </span>
          </div>
        )}
      </For>
    </RowCard>
  );
}

/**
 * The Resources tab: an overview card of the machine and Karst's memory over 10 minutes, one status
 * line (the window and when memory was measured, or that figures are out of date), then a row per
 * process. In a browser without the monitor's APIs, an empty state that says so.
 */
export function ResourcesPanel(props: {
  readonly bridge: ResourceSource | null;
  readonly document: Document;
  /** Stories: a fixed sample, history and clock instead of the bridge's. */
  readonly sample?: ResourceSample;
  readonly history?: readonly HistoryPoint[];
  readonly now?: number;
}): JSX.Element {
  const view = props.document.defaultView;
  const [sample, setSample] = createSignal<ResourceSample | undefined>(props.sample);
  const [history, setHistory] = createSignal<readonly HistoryPoint[]>(props.history ?? []);
  const [now, setNow] = createSignal(props.now ?? Date.now());
  const [reachable, setReachable] = createSignal(true);
  const status = (current: ResourceSample) => statusLine(current, now(), reachable());
  if (props.sample === undefined && props.bridge !== null && view !== null) {
    const bridge = props.bridge;
    // `tab` samples and the clock of their ages only while the tab shows.
    let held: (() => void) | undefined;
    const start = () =>
      watchTab(
        bridge,
        view,
        (next) => {
          setSample(next);
          setReachable(true);
          setHistory((previous) => appendHistory(previous, next));
        },
        () => setNow(Date.now()),
        setReachable,
      );
    const follow = (): void => {
      held = holdWhile(helmTabVisible(props.document, "resources"), held, start);
    };
    follow();
    props.document.addEventListener(HELM_SHELL_CHANGED_EVENT, follow);
    onCleanup(() => {
      props.document.removeEventListener(HELM_SHELL_CHANGED_EVENT, follow);
      held = holdWhile(false, held, start);
    });
  }
  return (
    <Show
      when={sample() === undefined || !sampleUnsupported(sample()!)}
      fallback={
        <div
          data-resources-panel=""
          data-resources-unsupported=""
          class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
        >
          <HelmIcon name="activity" class="size-6 text-muted-foreground" />
          <p class="font-medium">Not available in this browser</p>
          <p class="max-w-64 text-xs text-muted-foreground">
            Memory and load need Chrome or another Chromium browser.
          </p>
        </div>
      }
    >
      <Show
        when={sample()}
        fallback={
          <Show
            when={props.bridge !== null}
            fallback={
              <p
                data-resources-panel=""
                class="flex h-full items-center justify-center p-6 text-xs text-muted-foreground"
              >
                Resources start once the page connects.
              </p>
            }
          >
            <CenteredLoading label="Waiting for the first sample" />
          </Show>
        }
      >
        {(current) => (
          <div data-resources-panel="" class={TAB_BODY_CLASS}>
            <TitledSection title="Overview">
              <Overview sample={current()} history={history()} now={now()} />
              <p
                role="status"
                data-resources-stale={status(current()).stale ? "" : undefined}
                class={
                  status(current()).stale
                    ? "px-[5px] text-xs text-warning-foreground"
                    : "px-[5px] text-xs text-muted-foreground"
                }
              >
                {status(current()).text}
              </p>
            </TitledSection>
            <TitledSection title="Processes">
              <Processes sample={current()} />
            </TitledSection>
          </div>
        )}
      </Show>
    </Show>
  );
}

export interface ResourcesPanelMount {
  dispose(): void;
  prepareReload(): boolean;
}

/**
 * A shell mount: the Resources tab, on the page bridge the shell left on its host in karstbox, or
 * on the document's Node route poller.
 */
export function mountResourcesPanel(element: HTMLElement): ResourcesPanelMount {
  const bridge = resourceSourceOf(element);
  const dispose = render(
    () => <ResourcesPanel bridge={bridge} document={element.ownerDocument} />,
    element,
  );
  return { dispose, prepareReload: () => true };
}

/** The Resources source of a document: karstbox's page bridge (absent before the shell binds one), or the Node route. */
function resourceSourceOf(element: HTMLElement): ResourceSource | null {
  return readKarstboxFlag(element.ownerDocument)
    ? ((element as KarstboxBridgeHostElement).karstboxBridge ?? null)
    : routeResourceSource(element.ownerDocument);
}
