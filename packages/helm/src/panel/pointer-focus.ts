// No focus ring after a click. Chromium shows the keyboard focus ring when script moves focus away
// from an element that had the ring, and counts a page's first script focus as keyboard focus.
// Kobalte moves focus from script whenever a select, menu, popover or dialog opens or closes, so a
// mouse click could leave a ring on the button it clicked.
//
// The guard tracks the last input kind in the document. While it is a pointer, `focus` calls that
// leave `focusVisible` unset are passed `focusVisible: false`, except on elements that take typing.
// A plain key press switches back to keyboard, so a menu closed with Escape or Enter puts the ring
// back on its trigger.
//
// Helm shares the application's document, so while Helm is mounted the guard covers the
// application's elements too (docs/specs/helm.md#styling). The chrome and a standalone panel each
// lease the window's one guard; the last returned lease removes it.

/**
 * Modifier keys (UI Events key values). One pressed alone, like any key with Ctrl, Meta or Alt
 * held, is part of a shortcut, not keyboard navigation, so it leaves the input kind as it was.
 */
const MODIFIER_KEY =
  /^(?:Alt|AltGraph|Control|Shift|Meta|Super|Hyper|Fn|FnLock|Symbol|SymbolLock|CapsLock|NumLock|ScrollLock)$/u;

/**
 * Elements that take typing keep the default ring: Chromium rings a field being typed into in any
 * case, and hiding it would hide where the typing goes.
 */
const TYPED_INPUT = new Set([
  ...["text", "search", "email", "url", "tel", "password", "number"],
  ...["date", "datetime-local", "month", "week", "time"],
]);

/**
 * Whether `element` takes typing. An input's `type` property, not its attribute, decides: an empty
 * or unknown attribute reads as "text".
 */
function takesTyping(element: HTMLElement, view: Window & typeof globalThis): boolean {
  if (element.isContentEditable || element instanceof view.HTMLTextAreaElement) return true;
  return element instanceof view.HTMLInputElement && TYPED_INPUT.has(element.type);
}

/** One window's guard: its wrapped `focus`, the input kind it tracks and the leases holding it. */
class FocusGuard implements EventListenerObject {
  readonly #leases = new Set<symbol>();
  #byPointer = false;
  readonly #release: () => void;

  constructor(view: Window & typeof globalThis, doc: Document) {
    const prototype = view.HTMLElement.prototype;
    // Saved and put back as a whole property: some tools (Storybook's test runner among them) make
    // `focus` an accessor.
    const saved = Object.getOwnPropertyDescriptor(prototype, "focus");
    const guarded: (this: HTMLElement, options?: FocusOptions) => void = new Proxy(
      prototype.focus,
      {
        apply: (native, element: unknown, args: unknown[]) => {
          const options = args[0] as FocusOptions | undefined;
          const hide =
            this.#byPointer &&
            options?.focusVisible === undefined &&
            element instanceof view.HTMLElement &&
            !takesTyping(element, view);
          Reflect.apply(native, element, hide ? [{ ...options, focusVisible: false }] : args);
        },
      },
    );
    Object.defineProperties(prototype, {
      focus: { value: guarded, writable: true, configurable: true },
    });
    for (const type of ["pointerdown", "keydown"]) doc.addEventListener(type, this, true);
    this.#release = () => {
      for (const type of ["pointerdown", "keydown"]) doc.removeEventListener(type, this, true);
      // A wrapper someone installed over this one stays: restoring beneath it would drop it.
      if (saved !== undefined && prototype.focus === guarded)
        Object.defineProperties(prototype, { focus: saved });
      guards.delete(view);
    };
  }

  handleEvent(event: Event): void {
    if (event.type === "pointerdown") {
      this.#byPointer = true;
      return;
    }
    const press = event as KeyboardEvent;
    const shortcut = press.ctrlKey || press.metaKey || press.altKey || MODIFIER_KEY.test(press.key);
    if (!shortcut) this.#byPointer = false;
  }

  /** Takes a lease; the returned function gives it back, at most once. */
  lease(): () => void {
    const token = Symbol("pointer-focus lease");
    this.#leases.add(token);
    return () => {
      if (this.#leases.delete(token) && this.#leases.size === 0) this.#release();
    };
  }
}

/** The installed guard of each window. */
const guards = new WeakMap<Window, FocusGuard>();

/** `doc`'s window's guard, installed on first use; none for a document without a window. */
function guardIn(doc: Document): FocusGuard | undefined {
  const view = doc.defaultView ?? undefined;
  if (view !== undefined && !guards.has(view)) guards.set(view, new FocusGuard(view, doc));
  return view && guards.get(view);
}

/**
 * Leases the pointer focus guard of `doc`'s window, installing it on the first lease. Returns the
 * function that gives the lease back.
 */
export const quietPointerFocus = (doc: Document): (() => void) =>
  guardIn(doc)?.lease() ?? (() => undefined);
