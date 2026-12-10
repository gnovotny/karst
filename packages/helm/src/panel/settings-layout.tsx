// Helm's settings row grammar: a titled section (`TitledSection`), a card of rows (`RowCard`), and
// a row (`CardRow`) with its label and description at the start and its control at the end.
// Accounts, Configuration, Providers and the Settings tab's sections share it. The card's rows are
// separated by a full-width rule on each row after the first. A row's control wraps under its text
// when the row itself runs out of width, not at a viewport breakpoint, since Helm's width is the
// person's to set.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { ComponentProps, JSX } from "@solidjs/web";
import { cn, Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@karst/catalog";
import { children, createSignal, createUniqueId, omit, Show } from "solid-js";
import { HelmIcon } from "./helm-icons";

/** Values a resolved slot may hold that render nothing. */
const BLANK: ReadonlySet<unknown> = new Set([undefined, null, false, ""]);

/** Whether a resolved slot's nodes render anything. */
export const hasContent = (nodes: unknown[]): boolean => nodes.some((node) => !BLANK.has(node));

/**
 * An optional slot, resolved once. Reading the prop in a `Show` and again to render it would build
 * the slot's JSX twice; and a slot whose own content renders nothing must not leave its wrapper
 * behind, so `shown` asks the resolved nodes.
 */
function slot(read: () => JSX.Element) {
  const nodes = children(read);
  return { nodes, shown: () => hasContent(nodes.toArray()) };
}

/**
 * The scrolling body of a settings-like tab: its padding and the gap between sections, with the
 * side panel's thin hover scrollbar and a reserved gutter, so content does not shift when a
 * classic (Chrome) scrollbar appears.
 */
export const TAB_BODY_CLASS =
  "chat-messages-scroll min-h-0 flex-1 space-y-[22px] overflow-y-auto px-4 pb-[26px] pt-[18px] text-sm [scrollbar-gutter:stable]";

/**
 * Whether an Escape keydown closes the settings-like tab whose body is `body`: one no handler took,
 * from inside the body. A portalled popover's key reaches the body's handler through the owner tree
 * but comes from outside it, so it closes only the popover.
 */
export const closesOnEscape = (event: KeyboardEvent, body: HTMLElement): boolean =>
  event.key === "Escape" &&
  !event.defaultPrevented &&
  event.target instanceof Node &&
  body.contains(event.target);

/**
 * A titled block of settings: the heading with its controls at the end of its line, then an
 * optional description across the block, then its cards. A caret before the title folds the
 * description and the cards away; the heading's controls stay. `defaultOpen` (default true) sets
 * whether the block starts unfolded; `open` with `onOpenChange` holds the state outside, so two
 * blocks that take turns (a section's loading and loaded forms) share it.
 */
export function TitledSection(
  props: Omit<ComponentProps<"section">, "title"> & {
    readonly title: JSX.Element;
    readonly description?: JSX.Element;
    /** Controls on the heading's line, at its end. */
    readonly actions?: JSX.Element;
    /** Whether the block starts unfolded; true when omitted. Ignored with `open`. */
    readonly defaultOpen?: boolean;
    /** Whether the block is unfolded, held by the caller with `onOpenChange`. */
    readonly open?: boolean;
    readonly onOpenChange?: (open: boolean) => void;
  },
): JSX.Element {
  const titleId = `helm-section-title-${createUniqueId()}`;
  const description = slot(() => props.description);
  const actions = slot(() => props.actions);
  const [unfolded, setUnfolded] = createSignal(props.defaultOpen ?? true);
  const open = (): boolean => props.open ?? unfolded();
  const setOpen = (next: boolean): void => {
    setUnfolded(next);
    props.onOpenChange?.(next);
  };
  const rest = omit(
    props,
    "children",
    "class",
    "title",
    "description",
    "actions",
    "defaultOpen",
    "open",
    "onOpenChange",
  );
  return (
    <section aria-labelledby={titleId} class={cn("grid gap-[7px]", props.class)} {...rest}>
      <Collapsible open={open()} onOpenChange={setOpen} class="contents">
        <header class="grid min-w-0 gap-0.5 px-[5px]">
          <div class="flex min-w-0 items-center justify-between gap-3">
            <h3 id={titleId} class="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
              <CollapsibleTrigger class="group/trigger -ml-[3px] inline-flex max-w-full items-center gap-1 rounded-sm text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                <HelmIcon
                  name="chevron-right"
                  class="size-3 shrink-0 transition-transform duration-160 group-data-[expanded]/trigger:rotate-90 motion-reduce:transition-none"
                />
                <span class="min-w-0">{props.title}</span>
              </CollapsibleTrigger>
            </h3>
            <Show when={actions.shown()}>
              <div class="flex shrink-0 items-center gap-2">{actions.nodes()}</div>
            </Show>
          </div>
          <Show when={open() && description.shown()}>
            <p class="text-xs text-muted-foreground">{description.nodes()}</p>
          </Show>
        </header>
        <CollapsiblePanel class="overflow-clip [overflow-clip-margin:4px]">
          <div class="grid gap-[7px]">{props.children}</div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}

/** One card of rows; each row after the first draws the rule above itself. */
export function RowCard(props: ComponentProps<"div">): JSX.Element {
  const rest = omit(props, "class");
  return (
    <div
      class={cn(
        "grid min-w-0 rounded-[calc(var(--radius)+5px)] border border-border bg-card text-card-foreground",
        props.class,
      )}
      {...rest}
    />
  );
}

/**
 * One row: `title` and `description` at the start, `children` (the controls) at the end. Content
 * that needs the row's full width, such as a field or a list, goes in `below`.
 */
export function CardRow(
  props: Omit<ComponentProps<"div">, "title"> & {
    readonly title: JSX.Element;
    readonly description?: JSX.Element;
    /** Under the title and description, across the row. */
    readonly below?: JSX.Element;
    /** `compact`: a 52 px row, for a list of entries rather than a setting; `default`: 62 px. */
    readonly size?: "compact" | "default";
    /**
     * `fit`: the title takes only its text's width, so wide controls stay on its line (a row of
     * labelled pills); `fill` (default): the title takes the free width, at least 12rem.
     */
    readonly titleWidth?: "fill" | "fit";
  },
): JSX.Element {
  const description = slot(() => props.description);
  const controls = slot(() => props.children);
  const below = slot(() => props.below);
  const rest = omit(
    props,
    "children",
    "class",
    "title",
    "description",
    "below",
    "size",
    "titleWidth",
  );
  return (
    <div
      data-size={props.size ?? "default"}
      class={cn(
        "relative flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-border px-4 not-first:border-t data-[size=compact]:min-h-13 data-[size=compact]:py-2 data-[size=default]:min-h-[62px] data-[size=default]:py-[11px]",
        props.class,
      )}
      {...rest}
    >
      <div
        class={
          props.titleWidth === "fit"
            ? "grid min-w-0 flex-none gap-0.5"
            : "grid min-w-0 flex-[1_1_12rem] gap-0.5"
        }
      >
        <div class="min-w-0 break-words text-sm font-medium text-foreground">{props.title}</div>
        <Show when={description.shown()}>
          <div class="min-w-0 break-words text-xs text-muted-foreground">{description.nodes()}</div>
        </Show>
      </div>
      <Show when={controls.shown()}>
        <div class="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
          {controls.nodes()}
        </div>
      </Show>
      <Show when={below.shown()}>
        <div class="w-full min-w-0">{below.nodes()}</div>
      </Show>
    </div>
  );
}

/** A footer across the card: an optional note at its start, the card's save button at its end. */
export function RowCardFooter(props: {
  readonly note?: JSX.Element;
  readonly class?: string;
  readonly children?: JSX.Element;
}): JSX.Element {
  const note = slot(() => props.note);
  return (
    <div
      class={cn(
        "flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5 border-t border-border px-4 py-[11px]",
        props.class,
      )}
    >
      <Show when={note.shown()}>
        <p class="min-w-0 flex-[1_1_12rem] text-xs text-muted-foreground">{note.nodes()}</p>
      </Show>
      {props.children}
    </div>
  );
}

/**
 * A card row that unfolds more rows beneath itself, on a `Collapsible` and its trigger: the label at
 * the start, a count and a chevron at the end, the chevron pointing down while the rows are open.
 */
export const CARD_FOLD_ROW_CLASS = "relative border-border not-first:border-t";
export const CARD_FOLD_TRIGGER_CLASS =
  "group/trigger flex min-h-[42px] w-full items-center justify-between gap-3 px-4 text-left text-sm font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

/** A fold row's or tree branch's chevron, pointing down while open; a tree's turns in 130 ms. */
export function FoldChevron(props: { readonly tree?: boolean }): JSX.Element {
  return (
    <HelmIcon
      name="chevron-right"
      class={
        props.tree
          ? "size-4 transition-transform duration-130 ease-out group-data-[expanded]/trigger:rotate-90 motion-reduce:transition-none"
          : "size-4 transition-transform duration-160 group-data-[expanded]/trigger:rotate-90 motion-reduce:transition-none"
      }
    />
  );
}
