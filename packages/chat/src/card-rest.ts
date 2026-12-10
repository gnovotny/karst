// A card's resting state (`ChatCardRest`), one implementation for every occupant of the composer's
// place that rests: `ChatCardComposer`, and Helm's replay bar and pointer to Connect. The host
// (Helm's dock in its horizontal chat) lowers the card so its edge cuts the card under its first
// row, and narrows it; the card keeps its height while it narrows and, resting, raises its action
// button into that row in step with the host's 300 ms move. `createCardRest` measures the card and
// reports to the host; each card says which of its elements are which.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import { createEffect, createMemo, createSignal } from "solid-js";

/**
 * The card's resting state as its host sets it (`ChatCardRest`): "off", none; "open", the card
 * can rest but does not now; "resting", it rests.
 */
export type ChatCardRestState = "off" | "open" | "resting";

/** What the card tells its host about resting (`ChatCardRest.report`). */
export interface ChatCardRestReport {
  /** Nothing that needs the person would hide under the edge (`composerMayRest` for the composer). */
  readonly mayRest: boolean;
  /** From the cut to the bottom of the host's box, px: how far the host lowers the box to rest. */
  readonly shift: number;
  /**
   * From the top of what shows above the cut at rest to the cut, px: the field, and the rows and
   * notices above it in the host's box; a corner on the field's top edge (`ChatComposer`'s
   * `corner`) is left out. The room the host's content leaves under it while the card rests.
   */
  readonly band: number;
  /**
   * The width the card asks to rest at, px, to show what it holds above the cut whole (the
   * composer's ideas row on one line, `ideasOneLineWidth`); 0 when the host's own resting width
   * does. The host keeps it within its resting and open widths.
   */
  readonly width: number;
}

/**
 * A resting state the host offers (Helm's dock in its horizontal chat). The host lowers its box
 * (`box`) by `shift`, so its edge cuts the card under the first row, as far below that row as the
 * field's top padding is above it: the row and the action sit in the middle of what shows. The
 * card keeps its controls on one line at every width while `state` is not "off", so its height
 * holds while the host narrows it, and while "resting" it raises its action button into the first
 * row, in step with the host's 300 ms move. The host decides when it rests, from `mayRest` and its
 * own pointer and focus rules, and applies a watch's first report without its move (the card's
 * action does the same). The card marks its action's box `data-chat-card-rest-action`, so the host
 * can leave it in place under the pointer.
 */
export interface ChatCardRest {
  readonly state: () => ChatCardRestState;
  /** The box the host lowers, holding the card; undefined until it mounts. */
  readonly box: () => HTMLElement | undefined;
  /**
   * The card's report while `state` is not "off" and the box is mounted: the first at once, then
   * on each change once measured; null when the state turns "off", the box or the card's parts
   * change, and when the card unmounts. `watch` names the watch that reports, one per card and
   * parts: a null from an earlier watch can arrive after a later watch's first report (an
   * occupant leaving as another arrives).
   */
  readonly report: (report: ChatCardRestReport | null, watch: object) => void;
}

/**
 * A card's control row while a rest applies: one line at every width, the controls before the
 * last group giving way without wrapping their own text (a second line would change the card's
 * height while the host narrows it, and its slide would jump), and 8 px above it, so the cut under
 * the first row (the field's top padding below it) stays clear of the controls.
 */
export const CARD_REST_ROW_CLASS =
  "relative z-[1] flex flex-nowrap items-center gap-1.5 pt-2 [&>*:not(:last-child)]:min-w-0 [&>*:not(:last-child)]:overflow-hidden [&>*:not(:last-child)]:whitespace-nowrap [&>*:last-child]:shrink-0";

export interface CardRestOptions {
  /** The host's state, or "off" while the card takes none (folded). */
  readonly state: () => ChatCardRestState;
  /** The host's box (`ChatCardRest.box`). */
  readonly box: () => HTMLElement | undefined;
  readonly report: ChatCardRest["report"];
  /**
   * An element of the card shown now, inside the host's box: a new one (the card rendered its parts
   * again) starts a new watch. Undefined until it mounts. Its subtree is watched for menu triggers
   * that come and go.
   */
  readonly anchor: () => HTMLElement | undefined;
  /** The field: the field's top padding is the space the cut leaves under the first row. */
  readonly field: (anchor: HTMLElement) => HTMLElement | null;
  /**
   * The element of the first row now (the input, or the line in its place). The row starts at the
   * top of its margin box and is as high as its least margin box (its `min-height` and margins),
   * or its whole margin box without a `min-height`.
   */
  readonly first: () => HTMLElement | null | undefined;
  /** What follows the first row now (the control row): the cut stays above its content box. */
  readonly below: () => HTMLElement | null | undefined;
  /**
   * The action's box (`actionClass`, `actionStyle`), which rises into the first row: one button,
   * or the composer's Stop and Send together.
   */
  readonly action: () => HTMLElement | undefined;
  /**
   * Nothing but an open menu needs the person (an open menu holds it here). Read only once
   * measured, after the card rendered.
   */
  readonly mayRest: () => boolean;
  /** The width the card asks to rest at (`ChatCardRestReport.width`); 0 without this option. */
  readonly width?: () => number;
}

/** The action button's box while a rest applies: its move, after the card's own classes. */
export interface CardRest {
  /** Its translation's classes: resting, it rises; it moves once the first report has painted. */
  readonly actionClass: () => string;
  /** How far it rises (`--chat-composer-send-shift`); none while no rest applies. */
  readonly actionStyle: () => { readonly "--chat-composer-send-shift": string } | undefined;
}

const px = (value: string): number => parseFloat(value) || 0;

/**
 * Reports to the host while a rest applies (`state` not "off"), from the card's own layout. The
 * cut is the first row's end and the field's top padding more, less where that would reach the
 * content of what follows the row or below the box. The action's own translation is left out (its
 * place from the layout), and the host's translation moves every box alike, so the differences
 * hold while it glides. A watch measures at once, so the host's first paint already holds its
 * report; a resize is measured on the next frame, several as one: a report from inside the
 * observer's callback can resize the box in the same pass (the host narrows its row), the
 * observer's loop error. A box without a layout (another tab in front) keeps the last report.
 * An expanded trigger in the box is an open menu; one that unmounts while open closes it. Turning
 * "off", a new anchor and unmounting report null.
 */
export function createCardRest(options: CardRestOptions): CardRest {
  // The last measurement and the watch that made it: a new watch's first equals no earlier one.
  const [geometry, setGeometry] = createSignal<{
    readonly watch: object;
    readonly shift: number;
    readonly band: number;
  } | null>(null, {
    ownedWrite: true,
    equals: (a, b) => a?.watch === b?.watch && a?.shift === b?.shift && a?.band === b?.band,
  });
  const [menuOpen, setMenuOpen] = createSignal(false, { ownedWrite: true });
  const [actionShift, setActionShift] = createSignal(0, { ownedWrite: true });
  // From a frame after a watch's first report: the host applies that one without its move, so the
  // action does too, and a card that mounts at rest does not slide into it.
  const [moves, setMoves] = createSignal(false, { ownedWrite: true });
  // Reads `mayRest` only once measured: a card's handle (its error line) exists after it rendered.
  const mayRest = createMemo(() => geometry() !== null && !menuOpen() && options.mayRest());
  createEffect(
    () => {
      const measured = geometry();
      return measured === null
        ? null
        : { measured, mayRest: mayRest(), width: options.width?.() ?? 0 };
    },
    (next) => {
      if (next === null) return;
      const { watch, shift, band } = next.measured;
      options.report({ mayRest: next.mayRest, shift, band, width: next.width }, watch);
    },
  );
  const observe = (anchor: HTMLElement, box: HTMLElement): (() => void) | undefined => {
    // This watch's name in its reports.
    const watch = {};
    const field = options.field(anchor);
    const page = anchor.ownerDocument.defaultView;
    if (field === null || page === null) return undefined;
    if (typeof ResizeObserver !== "function" || typeof MutationObserver !== "function")
      return undefined;
    const menus = (): void => {
      setMenuOpen(box.querySelector('[aria-expanded="true"]') !== null);
    };
    let frame = 0;
    let settle = 0;
    const measure = (): void => {
      frame = 0;
      const first = options.first();
      if (!box.isConnected || box.getClientRects().length === 0 || first == null) return;
      const rect = first.getBoundingClientRect();
      const style = page.getComputedStyle(first);
      const above = px(style.marginTop);
      const below = px(style.marginBottom);
      const top = rect.top - above;
      const bottom = rect.bottom + below;
      const one = px(style.minHeight) + above + below;
      const end = one > 0 ? Math.min(bottom, top + one) : bottom;
      const action = options.action();
      const parent = action?.offsetParent;
      if (action !== undefined && parent != null) {
        const middle =
          parent.getBoundingClientRect().top +
          parent.clientTop +
          action.offsetTop +
          action.offsetHeight / 2;
        setActionShift(Math.round((top + end) / 2 - middle));
      }
      const fieldBox = field.getBoundingClientRect();
      const boxBottom = box.getBoundingClientRect().bottom;
      const next = options.below();
      const clear =
        next == null || next.getClientRects().length === 0
          ? Infinity
          : next.getBoundingClientRect().top +
            next.clientTop +
            px(page.getComputedStyle(next).paddingTop) -
            end;
      const cut =
        end +
        Math.max(0, Math.min(px(page.getComputedStyle(field).paddingTop), clear, boxBottom - end));
      setGeometry({
        watch,
        shift: Math.round(boxBottom - cut),
        band: Math.round(cut - shownTop(field, fieldBox.top, box, page)),
      });
      // Two frames on, the first report has painted, wherever it was measured.
      if (settle === 0)
        settle = page.requestAnimationFrame(() => {
          settle = page.requestAnimationFrame(() => setMoves(true));
        });
    };
    const size = new ResizeObserver(() => {
      if (frame === 0) frame = page.requestAnimationFrame(measure);
    });
    size.observe(box);
    // Only `aria-expanded` and the anchor's children (a trigger that unmounts while its menu is
    // open) wake it: typing does not.
    const triggers = new MutationObserver(menus);
    triggers.observe(box, { subtree: true, attributeFilter: ["aria-expanded"] });
    triggers.observe(anchor, { subtree: true, childList: true });
    menus();
    measure();
    return () => {
      size.disconnect();
      triggers.disconnect();
      if (frame !== 0) page.cancelAnimationFrame(frame);
      if (settle !== 0) page.cancelAnimationFrame(settle);
      setGeometry(null);
      setMenuOpen(false);
      setMoves(false);
      options.report(null, watch);
    };
  };
  // A memo: "open" and "resting" alike keep one watch (an effect re-applies on every re-run).
  const applies = createMemo(() => options.state() !== "off");
  createEffect(
    () => {
      const anchor = applies() ? options.anchor() : undefined;
      const box = anchor === undefined ? undefined : options.box();
      return anchor === undefined || box === undefined ? undefined : { anchor, box };
    },
    (parts) => (parts === undefined ? undefined : observe(parts.anchor, parts.box)),
  );
  return {
    actionClass: () => {
      const state = options.state();
      if (state === "off") return "";
      if (state === "resting")
        return moves()
          ? "translate-y-[var(--chat-composer-send-shift,0px)] transition-[translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          : "translate-y-[var(--chat-composer-send-shift,0px)]";
      return moves()
        ? "transition-[translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        : "";
    },
    actionStyle: () =>
      options.state() === "off"
        ? undefined
        : { "--chat-composer-send-shift": `${String(actionShift())}px` },
  };
}

/**
 * The top of what shows above the cut: the field's, or that of an element in flow before it in
 * the box (a row above it, a notice). A corner comes after the field and is left out.
 */
function shownTop(field: HTMLElement, top: number, box: HTMLElement, page: Window): number {
  let shown = top;
  for (let node: Element = field; node !== box;) {
    const parent = node.parentElement;
    if (parent === null) break;
    for (let sibling = node.previousElementSibling; sibling !== null;) {
      if (sibling.getClientRects().length > 0) {
        const position = page.getComputedStyle(sibling).position;
        if (position !== "absolute" && position !== "fixed")
          shown = Math.min(shown, sibling.getBoundingClientRect().top);
      }
      sibling = sibling.previousElementSibling;
    }
    node = parent;
  }
  return shown;
}
