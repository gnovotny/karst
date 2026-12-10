// The dock's chats horn: a small tab in the expanded card composer's top-left corner, the dock's
// first tab hill: it rises out of the field's left wall and flares into its top edge, in
// the composer's fill and border, with the chat picker's button: left and right arrows, for
// "switch chats" (an up chevron reads as "raise the composer"). The picker
// (`conversation-picker.tsx`) opens upward over the log; its search row holds New. A pick or New
// puts the focus in the composer; Escape returns it to the button.
//
// The horn is a `corner` of the composer's field (`ChatComposer`): in flow above the field, so the
// floating composer's measured height and the log's end padding include it, and painted after the
// field, so its fill covers the field's top border under it; the field squares that corner meanwhile.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import { Button, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger } from "@karst/catalog";
import { ArrowLeftRight } from "@karst/catalog/icons";
import { createSignal } from "solid-js";

import { ConversationPickerPopover, type ConversationPicker } from "./conversation-picker";
import { WALL } from "./dock-outline";
import { HELM_OVERLAY_MARKS } from "./helm-theme";

/**
 * The horn's size, for the composer form that holds it (`ChatComposer`'s corner variables): its
 * height above the field's top border and its width from the field's left edge to its right foot.
 * The horn's box and the ideas row beside it both read these, so they change together.
 */
export const DOCK_CHATS_HORN_SIZE =
  "[--chat-composer-corner-height:22px] [--chat-composer-corner-width:56px]";

/** The hill's drawing space, stretched to the horn's box. */
const HORN_WIDTH = 56;
const HORN_HEIGHT = 22;

/**
 * The dock's wall hill, on the border's centre lines: from the left wall over the summit to the
 * right foot on the field's top edge. The outline starts under the border's pixel row, where it
 * meets the field's left border. The fill closes 2px lower, inside the field's padding in the
 * same fill, and off the field's left border: where the dock sits at a fractional pixel offset the
 * border snaps to a whole device pixel row and the SVG does not, and a fill ending at the row showed
 * a line of border under it.
 */
function hornPath(close: boolean): string {
  const wall = 0.5;
  const span = HORN_WIDTH - wall;
  const base = HORN_HEIGHT + 0.5;
  const top = 1;
  const points = WALL.map(
    ([u, v]) => `${String(wall + u * span)},${String(base - v * (base - top))}`,
  );
  const under = String(HORN_HEIGHT + 1);
  const edge = `L${points[0]!} C${points.slice(1, 4).join(" ")} C${points.slice(4).join(" ")}`;
  if (!close) return `M${String(wall)},${under} ${edge}`;
  // Below the border row the fill keeps off the field's left border column.
  const far = String(HORN_WIDTH);
  const fillUnder = String(HORN_HEIGHT + 3);
  return `M1,${fillUnder} L1,${under} L${String(wall)},${under} ${edge} L${far},${under} L${far},${fillUnder} Z`;
}

const FILL = hornPath(true);
const OUTLINE = hornPath(false);

export function DockChatsHorn(props: {
  readonly picker: ConversationPicker;
  /** The composer's input, which a pick or New focuses. */
  readonly input: () => HTMLElement | null | undefined;
}): JSX.Element {
  let toComposer = false;
  // The popover's open state, which holds the tooltip closed.
  const [open, setOpen] = createSignal(false);
  return (
    <div
      data-helm-dock-chats=""
      data-chat-composer-corner=""
      class="relative z-[1] order-first -mb-px flex h-[calc(var(--chat-composer-corner-height)+1px)] w-[var(--chat-composer-corner-width)] shrink-0 self-start justify-start [--host-helm-dock-horn-stroke:var(--color-border)] peer-focus-within/composer-field:[--host-helm-dock-horn-stroke:color-mix(in_oklab,var(--color-border),var(--color-foreground)_8%)]"
    >
      <svg
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 size-full overflow-visible"
        viewBox={`0 0 ${String(HORN_WIDTH)} ${String(HORN_HEIGHT + 1)}`}
        preserveAspectRatio="none"
      >
        <path d={FILL} class="fill-[var(--chat-message-fill,var(--color-background))]" />
        <path
          d={OUTLINE}
          fill="none"
          stroke-width="1"
          vector-effect="non-scaling-stroke"
          class="stroke-[var(--host-helm-dock-horn-stroke)] transition-[stroke] duration-150"
        />
      </svg>
      <ConversationPickerPopover
        picker={props.picker}
        placement="top-start"
        newChat
        onOpenChange={(next) => {
          if (next) toComposer = false;
          setOpen(next);
        }}
        onPicked={() => {
          toComposer = true;
        }}
        onCloseAutoFocus={(event) => {
          if (!toComposer) return;
          toComposer = false;
          const input = props.input();
          if (input == null) return;
          event.preventDefault();
          input.focus({ preventScroll: true });
        }}
        trigger={
          // Closed while the picker is open, so Escape closes the picker, not the tooltip.
          <Tooltip placement="top" open={open() ? false : undefined}>
            {/* The button sits 2 px lower than its place in the flow: the arrows are taller than
                the chevron they replaced, and sat too near the horn's top edge. */}
            <TooltipTrigger
              as={(trigger: Record<string, unknown>) => (
                <PopoverTrigger as={Button} variant="ghost" size="icon-xs" {...trigger} />
              )}
              aria-label="Chats"
              disabled={!props.picker.canSelect()}
              data-helm-dock-action="chats"
              class="relative top-[2px] mt-[2px] ml-[11px] size-5 rounded-full text-muted-foreground hover:text-foreground data-[expanded]:bg-accent data-[expanded]:text-foreground"
            >
              <ArrowLeftRight class="size-3.5" />
            </TooltipTrigger>
            <TooltipContent {...HELM_OVERLAY_MARKS}>Chats</TooltipContent>
          </Tooltip>
        }
      />
    </div>
  );
}
