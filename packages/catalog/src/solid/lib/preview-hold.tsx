// A preview hold: while an agent's streamed write is inside a Dialog, Sheet, Drawer or AlertDialog,
// the page that previews the stream shows that dialog although the app's own state has it closed,
// and stops when the stream moves on.
//
// The page's shell names the held elements in the realm record `Symbol.for("karst.preview-hold.v1")`
// (`@karst/client-runtime` `preview-hold.ts`); a dialog root asks it about the authored element it
// is rendered for. A hold is an override the component reads next to its props: the app's `open`,
// its handlers and the state the headless component keeps are never written, so a released dialog
// shows exactly what the app has, and one the app itself has open is as it is without a hold. There
// is no record on the server, on a page that previews nothing, or in a document that tracks no
// authored sites; a component there is never held, and renders the same owners, so a server render
// hydrates.
import type { JSX } from "@solidjs/web";
import { combineStyle } from "@solid-primitives/props";
import { Errored, Show, createMemo, createSignal, flush, getOwner, onCleanup } from "solid-js";

const RECORD = Symbol.for("karst.preview-hold.v1");

/** The catalog's side of the realm record. */
interface PreviewHoldRecordV1 {
  readonly revision: 1;
  use(owner: unknown): object | undefined;
  enclosing(owner: unknown): object | undefined;
  holds(use: object): boolean;
  failed(use: object): void;
  readonly listeners: Set<() => void>;
  host(element: Element): boolean;
}
const recordOf = (): PreviewHoldRecordV1 | undefined =>
  (globalThis as Record<PropertyKey, unknown>)[RECORD] as PreviewHoldRecordV1 | undefined;

/** The hold on one dialog. */
export interface PreviewHold {
  /** Whether a preview holds the dialog open now; tracked. */
  readonly held: () => boolean;
  /** Whether only the hold shows it: held, and not open by the app's own state; tracked. */
  readonly only: () => boolean;
  /** The dialog's content tells its root the app's own open state (`createPreviewHoldMode`). */
  readonly shownByApp: (isOpen: () => boolean) => void;
  /** The dialog threw when shown for the hold: the hold ends, and stays ended for that stream. */
  readonly failed: () => void;
}

/** The hold of an element nothing can hold. */
export const NO_PREVIEW_HOLD: PreviewHold = Object.freeze({
  held: () => false,
  only: () => false,
  shownByApp: () => undefined,
  failed: () => undefined,
});

/**
 * `epoch`, bumped at each of the record's writes, which a reading computation follows; and `told`,
 * the record's listener, kept while a hold exists. It applies a write before the writer goes on:
 * the shell releases every hold before it installs a candidate, and held content must be gone by
 * then. Made at the first hold: a server render makes none.
 */
let followed: { readonly epoch: () => number; readonly told: () => void } | undefined;
let holds = 0;
/** Each root's hold by its use, for its content (`usePreviewHold`). */
const holdOf = new WeakMap<object, PreviewHold>();

/**
 * The hold on the authored element the calling dialog root is rendered for. Call it in the root's
 * body, where that element's use is current. The root (a component over Kobalte's dialog or drawer
 * `Root`) passes two props by it: a held root mounts its content (`forceMount`) and stays closed,
 * so there is no focus trap, no `aria-hidden` on the rest of the page and no outside pointer block,
 * and `open` and `onOpenChange` are untouched; and a dialog only the hold shows locks no scroll
 * (`preventScroll`), since the page under a streamed preview is inert. The root renders no context
 * provider of its own: its content finds the hold through the record (`usePreviewHold`). Each root
 * is written out where it is declared: the catalog's generators read it there.
 */
export function createPreviewHold(): PreviewHold {
  const record = recordOf();
  const use = record?.use(getOwner());
  if (record === undefined || use === undefined) return NO_PREVIEW_HOLD;
  if (followed === undefined) {
    const [epoch, bump] = createSignal(0, { ownedWrite: true });
    followed = {
      epoch,
      told: () => {
        bump((count) => count + 1);
        flush();
      },
    };
  }
  const { epoch, told } = followed;
  if (holds++ === 0) record.listeners.add(told);
  onCleanup(() => {
    if (--holds === 0) record.listeners.delete(told);
  });
  let appShows: (() => boolean) | undefined;
  // Only a root whose catalog content registered: content composed from the bare parts has no
  // guard, and a root without one asks for nothing, so it takes no grant either.
  const held = (): boolean => {
    epoch();
    return appShows !== undefined && record.holds(use);
  };
  const hold: PreviewHold = {
    held,
    only: () => held() && appShows?.() !== true,
    shownByApp: (isOpen) => {
      appShows = isOpen;
    },
    failed: () => record.failed(use),
  };
  holdOf.set(use, hold);
  return hold;
}

/**
 * The hold on the Dialog, Sheet, Drawer or AlertDialog root the calling content is rendered in.
 * Call it in the content's body.
 */
export function usePreviewHold(): PreviewHold {
  const use = recordOf()?.enclosing(getOwner());
  return (use === undefined ? undefined : holdOf.get(use)) ?? NO_PREVIEW_HOLD;
}

/**
 * How a disclosure's content is shown. `app`: as the app has it, shown or not. `held`: only a hold
 * shows it. `drained`: a hold showed it and ended; it stays unrendered until the app shows it or a
 * hold does again, so nothing of it renders while the headless component still unmounts it.
 */
export type PreviewHoldMode = "app" | "held" | "drained";

/**
 * The mode of content under `hold` that the app shows while `appShows` (its own state, never the
 * hold's), which the root is told too.
 */
export function createPreviewHoldMode(
  hold: PreviewHold,
  appShows: () => boolean,
): () => PreviewHoldMode {
  hold.shownByApp(appShows);
  return createMemo<PreviewHoldMode>((was) =>
    appShows()
      ? "app"
      : hold.held()
        ? "held"
        : was === "held" || was === "drained"
          ? "drained"
          : "app",
  );
}

/**
 * `children` by `mode`. Content only a hold shows may read state the app sets before it opens it
 * (a dialog body reading the selected row), so it renders under an error boundary: a throw there
 * ends the hold and shows nothing, and is no failure of the page. Content the app shows is not
 * guarded, so its errors go where they always went.
 */
export function PreviewHoldGuard(props: {
  hold: PreviewHold;
  mode: PreviewHoldMode;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Show when={props.mode !== "app"} fallback={props.children}>
      <Show when={props.mode === "held"}>
        <Errored
          fallback={(_error) => {
            props.hold.failed();
            return undefined;
          }}
        >
          {props.children}
        </Errored>
      </Show>
    </Show>
  );
}

const NOTHING = (): void => undefined;

/**
 * Set on an event the handler below default-prevents only so the app's layer keeps its content
 * open (it was not prevented before). Escape is the page's own keydown, which the host's listeners
 * also hear: one that skips a default-prevented Escape (Helm's activity panel, a held page handle)
 * takes this one still.
 */
const HOST_INPUT_KEPT = Symbol.for("karst.host-input-kept.v1");

/**
 * `own`, the caller's handler of Escape or of an outside interaction, for the content's
 * dismissable layer. None while only a hold shows the content, so input outside it (Helm) calls
 * no handler of the app. Otherwise, for content that is the app's, input in the host's UI (Helm,
 * a chat, the agent frame: the record's `host`) is no interaction with it: the handler keeps the
 * content open (`HOST_INPUT_KEPT`) and calls nothing of the app. `content` answers the content
 * element.
 */
export function outsideHandler<E extends Event>(
  mode: PreviewHoldMode,
  own: ((event: E) => void) | undefined,
  content: () => Element | undefined,
): ((event: E) => void) | undefined {
  if (mode === "held") return NOTHING;
  const record = recordOf();
  if (record === undefined) return own;
  return (event) => {
    const target = event.target as Partial<Node> | null;
    const at = content();
    if (target?.nodeType === 1 && record.host(target as Element) && !(at && record.host(at))) {
      // Kobalte calls this for an event already prevented too: one a host control took stays
      // taken, unmarked.
      if (!event.defaultPrevented) {
        event.preventDefault();
        (event as Event & { [HOST_INPUT_KEPT]?: true })[HOST_INPUT_KEPT] = true;
      }
      return;
    }
    own?.(event);
  };
}

/**
 * `dismiss`, the headless close the content's dismissable layer calls on Escape and on an outside
 * interaction (its `onDismiss`); none while only a hold shows the content. A layer with a dismiss
 * default-prevents Escape whatever its handler does, so the held one has none and Escape stays
 * the page's.
 */
export const heldDismiss = (mode: PreviewHoldMode, dismiss: () => void): (() => void) | null =>
  mode === "held" ? null : dismiss;

/** The `style` a caller may give an element. */
export interface HeldStyleProps {
  style?: JSX.CSSProperties | string | undefined;
}

/** `own`, the caller's style, with `held` over it while only a hold shows the element. */
export const heldStyle = (
  mode: PreviewHoldMode,
  own: HeldStyleProps["style"],
  held: string,
): HeldStyleProps["style"] => (mode === "held" ? combineStyle(own, held) : own);

// The held styles are declaration text, not objects keyed by property: the catalog's class scanner
// reads a quoted property name as a utility class.

/**
 * The style of content only a hold shows: no entry animation, which would replay at every paint
 * (a preview re-creates the element).
 */
export const HELD_STILL = "animation:none";

/**
 * The style of an overlay only a hold shows: no entry animation, no dim and no blur, and it takes no
 * pointer, so the person sees the held content over the page they are reading and reaches what the
 * overlay covers (Helm).
 */
export const HELD_BACKDROP =
  "animation:none;background:transparent;backdrop-filter:none;pointer-events:none";
