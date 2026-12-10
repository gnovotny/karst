// The composer's context ring and its popover: how full Pi's context is, where Pi compacts it by
// itself, and Compact now, which sends Pi's `compact`. Everything shown comes from the
// conversation state (`contextUsage`, which the service asks Pi for after each turn and reads from
// the session file while no Pi runs); the panel never polls, and the ring is absent while there is
// no count (a new chat Pi has not opened, right after a compaction) and in a classifier-only chat.
// The figures, tone and words are `context-usage.ts`.
//
// Example: 168K of a 200K window, Pi compacting at 91.8%: the ring is 84% full in the warning
// colour; the popover reads "Context · 84% full", a bar with a tick at 91.8%, "168K / 200K tokens"
// and "Pi compacts this chat automatically at 92%."
//
// Layout: a 16 px ring in a 32 px round toolbar button without a resting tint and with the
// catalog tooltip naming it, like the toolbar's other buttons; its unused track is a faint muted
// text colour, so it reads on the composer. The 280 px popover opens at `top-end` and stacks the title and percent, an 8 px
// bar (used, then free, with the compaction tick), the token line, the note, and the action row
// below a divider that spans the popover. Pi reports one total, so there is no breakdown by
// category, and Helm's own New chat is not repeated here. Compact now is offered whether or not
// Pi compacts by itself and waits for a running turn, because Pi's `compact` aborts it. Kobalte
// unmounts a closed popover, so closing does not animate.
//
// Class strings are static literals because the UI stylesheet generator reads this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  ProgressCircle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import { createSignal, Show } from "solid-js";

import { Minimize2 } from "@karst/catalog/icons";
import { useChat } from "./chat-controller";
import {
  compactHeldBy,
  contextWords,
  createContextReading,
  ringLevel,
  type ContextMeterLevel,
  type ContextReading,
} from "./context-usage";
import { commandFailureText } from "./route-picker";

/** Per tone: the ring's arc, the popover's percent and the bar's used segment. */
const TONE_CLASSES: Readonly<
  Record<
    ContextMeterLevel,
    { readonly arc: string; readonly percent: string; readonly used: string }
  >
> = {
  quiet: {
    arc: "[&_circle+circle]:stroke-muted-foreground",
    percent: "text-muted-foreground tabular-nums",
    used: "min-w-1 basis-0 rounded-sm bg-foreground/70",
  },
  normal: {
    arc: "[&_circle+circle]:stroke-foreground/70",
    percent: "text-muted-foreground tabular-nums",
    used: "min-w-1 basis-0 rounded-sm bg-foreground/70",
  },
  warning: {
    arc: "[&_circle+circle]:stroke-warning-foreground",
    percent: "text-warning-foreground tabular-nums",
    used: "min-w-1 basis-0 rounded-sm bg-warning-foreground",
  },
  danger: {
    arc: "[&_circle+circle]:stroke-destructive",
    percent: "text-destructive tabular-nums",
    used: "min-w-1 basis-0 rounded-sm bg-destructive",
  },
};

/**
 * The ring's unused track: the muted text colour, faint, in place of the catalog's input border,
 * which sits too close to the composer's own surface (dark mode above all) to read.
 */
const RING_TRACK = "[&_circle:first-of-type]:stroke-muted-foreground/30";

/** While Pi compacts, a fixed partial arc in the warning colour spins in place of the share. */
const COMPACTING_ARC =
  "animate-[spin_900ms_linear_infinite] motion-reduce:animate-none [&_circle+circle]:stroke-warning-foreground";
const COMPACTING_FILL = 28;

/** Where a Compact now request stands: none, sent and unanswered, or refused with Pi's reason. */
type CompactRequest = "idle" | "sending" | { readonly refused: string };

/** The ring before the mic and Send, or nothing when there is no usage to show. */
export function ChatContextMeter(): JSX.Element {
  const { fields } = useChat("ChatContextMeter");
  const reading = createContextReading(() => fields);
  return <Show when={reading()}>{(shown) => <ContextRing reading={shown()} />}</Show>;
}

function ContextRing(props: { readonly reading: ContextReading }): JSX.Element {
  const { controller } = useChat("ChatContextMeter");
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [request, setRequest] = createSignal<CompactRequest>("idle", { ownedWrite: true });
  const tone = () => ringLevel(props.reading);
  const words = () => contextWords(props.reading);
  const held = () => compactHeldBy(controller.state(), props.reading);
  const refusal = () => {
    const now = request();
    return typeof now === "object" ? now.refused : undefined;
  };
  const sendCompact = async (): Promise<void> => {
    setRequest("sending");
    const answer = await controller.command({ type: "compact" });
    if (!answer.ok) {
      setRequest({ refused: commandFailureText(answer) });
      return;
    }
    setRequest("idle");
    setOpen(false);
  };
  // Opening again drops an earlier refusal, since what Compact waited for may be over; a request
  // still unanswered reports whatever it gets.
  const openChanged = (next: boolean): void => {
    if (next && request() !== "sending") setRequest("idle");
    setOpen(next);
  };
  const dial = () =>
    props.reading.compacting
      ? { fill: COMPACTING_FILL, class: COMPACTING_ARC }
      : { fill: props.reading.share * 100, class: TONE_CLASSES[tone()].arc };
  return (
    <Popover open={open()} onOpenChange={openChanged} placement="top-end" gutter={8}>
      <Tooltip placement="top">
        <TooltipTrigger
          as={(trigger: Record<string, unknown>) => (
            <PopoverTrigger
              as={Button}
              variant="ghost"
              size="icon-sm"
              class="rounded-full"
              {...trigger}
            />
          )}
          type="button"
          data-conversation-action="context-usage"
          aria-label={words().name}
        >
          <ProgressCircle
            aria-hidden="true"
            class={`${RING_TRACK} ${dial().class}`}
            value={dial().fill}
            strokeWidth={2}
            radius={8}
            data-compacting={props.reading.compacting ? "" : undefined}
            data-level={tone()}
          />
        </TooltipTrigger>
        <TooltipContent {...controller.overlayMarks}>{words().name}</TooltipContent>
      </Tooltip>
      <PopoverContent
        {...controller.overlayMarks}
        class="flex w-70 flex-col gap-3 px-4 pt-3 pb-4 text-sm"
        data-conversation-context-usage=""
      >
        <header class="flex items-baseline justify-between gap-2">
          <PopoverTitle class="m-0 text-sm font-semibold">Context</PopoverTitle>
          <span data-level={tone()} class={TONE_CLASSES[tone()].percent}>
            {`${words().percent} full`}
          </span>
        </header>
        <UsageBar reading={props.reading} usedClass={TONE_CLASSES[tone()].used} />
        <p class="-mt-2 text-xs text-muted-foreground tabular-nums">{words().tokens}</p>
        <PopoverDescription class="text-xs text-muted-foreground">
          {words().note}
        </PopoverDescription>
        <CompactRow
          refusal={refusal()}
          held={held()}
          busy={request() === "sending"}
          onCompact={() => void sendCompact()}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Compact now, a menu row under a divider, kept apart from the figures it acts on; Pi's refusal of
 * the last request shows above the divider.
 */
function CompactRow(props: {
  readonly refusal: string | undefined;
  readonly held: string | null;
  readonly busy: boolean;
  readonly onCompact: () => void;
}): JSX.Element {
  return (
    <>
      <Show when={props.refusal !== undefined}>
        <p class="text-xs text-destructive" role="alert">
          {props.refusal}
        </p>
      </Show>
      <footer class="-mx-4 -mb-4 flex flex-col gap-1.5 border-t border-border p-1.5">
        <Button
          type="button"
          variant="ghost"
          data-conversation-action="compact"
          class="h-8 w-full justify-start gap-2 rounded-sm px-2 text-sm font-normal text-foreground"
          title={props.held ?? undefined}
          disabled={props.busy || props.held !== null}
          onClick={() => props.onCompact()}
        >
          <Minimize2 class="text-muted-foreground" />
          <span>Compact now</span>
        </Button>
      </footer>
    </>
  );
}

/**
 * The window as a left-to-right bar: the used segment (absent at 0), the free segment, and a tick
 * at Pi's compaction point when it has one. A meter, so it keeps physical direction under RTL.
 */
function UsageBar(props: {
  readonly reading: ContextReading;
  readonly usedClass: string;
}): JSX.Element {
  const point = () => {
    const at = props.reading.autoCompactAt;
    return typeof at === "number" ? at : undefined;
  };
  return (
    <div class="relative flex h-2 gap-0.5" aria-hidden="true" dir="ltr">
      <Show when={props.reading.share > 0}>
        <BarSegment class={props.usedClass} grow={props.reading.share} />
      </Show>
      <BarSegment class="basis-0 rounded-sm bg-input" grow={1 - props.reading.share} />
      <CompactionTick at={point()} />
    </div>
  );
}

function BarSegment(props: { readonly class: string; readonly grow: number }): JSX.Element {
  return <span class={props.class} style={{ "flex-grow": props.grow }} />;
}

/** The compaction point, placed by a physical `left` share of the bar; none without a point. */
function CompactionTick(props: { readonly at: number | undefined }): JSX.Element {
  return (
    <Show when={props.at}>
      <span
        class="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-sm bg-foreground"
        style={{ left: `${String((props.at ?? 0) * 100)}%` }}
      />
    </Show>
  );
}
