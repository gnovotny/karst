/**
 * Typing over one element's text on the page: the DOM half, without the inspector. The element
 * becomes `contenteditable` plain text with the caret at its end until Enter, Tab, Esc, a press or
 * focus elsewhere, or the page taking it away.
 *
 * Problem: the application owns the node. Its handlers must not answer the typing, a focus trap must
 * not take the caret, and Solid must find the child nodes it made afterwards. So the events of the
 * element stop at window capture, and the end puts the element's own child nodes back, its text node
 * holding what the page shows until the saved release arrives.
 *
 * Example: "Your recipes" in an `h1`, select all, "My recipes", Enter: `end` gets
 * `{kind: "commit", text: "My recipes", restore}`; the `h1` holds its first text node again, reading
 * "My recipes", and `restore()` sets it back should the write be refused.
 */
import { compositionEnter, forInputMethod } from "@karst/chat/composer-editor";
import { inPageCaptureExcludedRoot } from "@karst/client-runtime/page-capture";

export type StructurePageTextEndV1 =
  /** The page shows `text`; `restore` shows the saved text again. */
  | { readonly kind: "commit"; readonly text: string; readonly restore: () => void }
  | { readonly kind: "unchanged" | "cancelled" | "empty" }
  /**
   * `removed`: the element left the page; `changed`: the page changed its text meanwhile. `typed`:
   * the person had changed it, so text is dropped.
   */
  | { readonly kind: "lost"; readonly why: "removed" | "changed"; readonly typed: boolean };

export interface StructurePageTextV1 {
  /** End as a press elsewhere does. */
  finish(): void;
  /** End and show the saved text; `end` gets `cancelled`. True when that dropped typed text. */
  cancel(): boolean;
}

/** Elements whose text a caret cannot go into, or that hold no text. */
const NOT_TYPED_IN =
  "area, audio, base, br, canvas, col, embed, hr, iframe, img, input, link, meta, object, optgroup, " +
  "option, progress, meter, script, select, source, style, textarea, title, track, video, wbr";

/** Whether `element`'s DOM is exactly `text`: one text node, or nothing for an empty text. */
export function structurePageTextFitsV1(element: Element, text: string): element is HTMLElement {
  const view = element.ownerDocument.defaultView;
  if (view === null || !(element instanceof view.HTMLElement) || !element.isConnected) return false;
  if (element.matches(NOT_TYPED_IN)) return false;
  // A button's press is its own, so an empty one is not typed into.
  if (text === "") return element.childNodes.length === 0 && element.localName !== "button";
  const only = element.firstChild;
  return element.childNodes.length === 1 && only?.nodeType === 3 && only.nodeValue === text;
}

const FOCUS = ["focusin", "focusout", "focus", "blur"] as const;
/** The element's other events the application must not see; their defaults type, select and place the caret. */
const TYPING = [
  "keydown",
  "keypress",
  "keyup",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "cut",
  "copy",
  "paste",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "auxclick",
  "dblclick",
  "contextmenu",
  "touchstart",
  "touchend",
  "selectstart",
  "dragstart",
  "dragover",
  "drop",
] as const;

const block = (event: Event): void => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

/** Keyboard and scripted clicks have no `detail`; they belong to no press. */
const pressClick = (event: Event): boolean =>
  event.type !== "click" || (event as MouseEvent).detail > 0;

/**
 * Keep the rest of a press the edit took from the application, up to its click, or to the next press
 * when it brings none (a scrollbar's).
 */
function swallowPress(view: Window): void {
  const types = [
    "touchstart",
    "touchend",
    "mousedown",
    "pointerup",
    "mouseup",
    "contextmenu",
    "click",
    "auxclick",
  ] as const;
  const swallow = (event: Event): void => {
    if (!pressClick(event)) return;
    // The browser listens to touches passively at the window: their default cannot be prevented.
    if (event.type.startsWith("touch")) event.stopImmediatePropagation();
    else block(event);
    if (event.type === "click" || event.type === "auxclick") done();
  };
  const done = (): void => {
    for (const type of types) view.removeEventListener(type, swallow, true);
    view.removeEventListener("pointerdown", done, true);
    view.removeEventListener("pointercancel", done, true);
  };
  for (const type of types) view.addEventListener(type, swallow, true);
  view.addEventListener("pointerdown", done, true);
  view.addEventListener("pointercancel", done, true);
}

/**
 * Keep the repeats and the release of the key that ended the typing or a drag from the
 * application.
 */
export function swallowKeyup(view: Window, key: string): void {
  const up = (event: KeyboardEvent): void => {
    if (event.key !== key) return;
    event.stopImmediatePropagation();
    done();
  };
  // A held key repeats into whatever took the focus back: it would press a button there.
  const down = (event: KeyboardEvent): void => {
    if (event.repeat && event.key === key) block(event);
    else done();
  };
  const done = (): void => {
    view.removeEventListener("keyup", up, true);
    view.removeEventListener("keydown", down, true);
  };
  view.addEventListener("keyup", up, true);
  view.addEventListener("keydown", down, true);
}

/** Start typing over `element`, which fits `text` (`structurePageTextFitsV1`); `end` is called once. */
export function startStructurePageTextV1(input: {
  readonly element: HTMLElement;
  readonly text: string;
  readonly end: (end: StructurePageTextEndV1) => void;
}): StructurePageTextV1 {
  const { element, text: saved } = input;
  const document = element.ownerDocument;
  const view = document.defaultView!;
  const nodes = [...element.childNodes];
  const own = nodes[0] as Text | undefined;
  const before = document.activeElement;
  const editable = element.getAttribute("contenteditable");
  const style = element.getAttribute("style");
  const { whiteSpace, userSelect } = element.style;
  /** The style attribute with the edit's own properties in it. */
  let styled: string | null = null;
  const commits = compositionEnter();
  /** The text as the person left it; anything else in the element is the page's. */
  let typed = saved;
  let ended = false;
  /** The last press began in the element: a selection dragged out of it still ends as its own. */
  let pressed = false;

  const show = (text: string): void => {
    if (own !== undefined) own.nodeValue = text;
    element.replaceChildren(...(own !== undefined ? nodes : text === "" ? [] : [text]));
  };
  /** After a change of the page's: its change stays, what the person typed goes. */
  const dropTyped = (): void => {
    const held = own !== undefined && own.parentNode === element;
    const text = held
      ? own
      : [...element.childNodes].find((node) => node.nodeType === 3 && node.nodeValue === typed);
    if (typed === saved || text === undefined || text.nodeValue !== typed) return;
    if (own === undefined) text.remove();
    else {
      own.nodeValue = saved;
      if (text !== own) text.replaceWith(own);
    }
  };
  const end = (how: "done" | "cancel" | "removed" | "changed", refocus = false): void => {
    if (ended) return;
    ended = true;
    observer.disconnect();
    const empty = typed.trim() === "";
    const commit = how === "done" && typed !== saved && !empty;
    if (how !== "changed") show(commit ? typed : saved);
    else dropTyped();
    if (editable === null) element.removeAttribute("contenteditable");
    else element.setAttribute("contenteditable", editable);
    if (element.getAttribute("style") !== styled) {
      element.style.whiteSpace = whiteSpace;
      element.style.userSelect = userSelect;
    } else if (style === null) element.removeAttribute("style");
    else element.setAttribute("style", style);
    // The application heard no focus leave, so it hears none return.
    if (refocus && before instanceof view.HTMLElement && before.isConnected) {
      const quiet = (event: Event): void => event.stopImmediatePropagation();
      for (const type of FOCUS) view.addEventListener(type, quiet, true);
      before.focus({ preventScroll: true });
      for (const type of FOCUS) view.removeEventListener(type, quiet, true);
    }
    if (document.activeElement === element) element.blur();
    for (const type of TYPING) view.removeEventListener(type, typing, true);
    for (const type of FOCUS) view.removeEventListener(type, focus, true);
    view.removeEventListener("pointerdown", press, true);
    if (how === "removed" || how === "changed") {
      input.end({ kind: "lost", why: how, typed: typed !== saved });
    } else if (how === "cancel") input.end({ kind: "cancelled" });
    else if (commit)
      input.end({
        kind: "commit",
        text: typed,
        restore: () => {
          if (element.isConnected && element.textContent === typed) show(saved);
        },
      });
    else input.end({ kind: typed === saved ? "unchanged" : "empty" });
  };
  const inside = (event: Event): boolean => event.composedPath().includes(element);

  /** What a key, paste or drop does beyond the browser's plain typing. */
  const typing = (event: Event): void => {
    if (event.type === "pointerdown") pressed = inside(event);
    const ours = pressed;
    // The press is over with its click, wherever that lands.
    if (event.type === "click" && pressClick(event)) pressed = false;
    if (!inside(event)) {
      if (ours && ["pointerup", "mouseup", "click"].includes(event.type) && pressClick(event))
        block(event);
      return;
    }
    event.stopImmediatePropagation();
    switch (event.type) {
      case "input":
        typed = element.textContent ?? "";
        return;
      case "compositionend":
        commits.ended();
        return;
      case "keydown": {
        const key = event as KeyboardEvent;
        if (forInputMethod(key)) return;
        const committing = commits.commits(key);
        if (key.key === "Escape") {
          event.preventDefault();
          end("cancel", true);
          swallowKeyup(view, key.key);
        } else if (key.key === "Enter" || key.key === "Tab") {
          event.preventDefault();
          if (committing) return;
          end("done", true);
          swallowKeyup(view, key.key);
        } else if (key.key === " " && element.closest("button, summary") !== null) {
          // Space presses these instead of typing.
          event.preventDefault();
          document.execCommand("insertText", false, " ");
        }
        return;
      }
      case "beforeinput": {
        const { inputType } = event as InputEvent;
        if (inputType === "insertParagraph" || inputType === "insertLineBreak")
          event.preventDefault();
        return;
      }
      case "paste": {
        // One line of text, as the element's source is.
        event.preventDefault();
        const pasted = (event as ClipboardEvent).clipboardData?.getData("text/plain") ?? "";
        const line = pasted.replace(/^[\r\n]+|[\r\n]+$/gu, "").replace(/\s*[\r\n]+\s*/gu, " ");
        if (line !== "") document.execCommand("insertText", false, line);
        return;
      }
      // A click would follow a link or press a button; the press before it already put the caret.
      case "click":
      case "auxclick":
      case "dragstart":
      case "dragover":
      case "drop":
        event.preventDefault();
        return;
    }
  };
  const focus = (event: Event): void => {
    const other = (event as FocusEvent).relatedTarget;
    if (event.target !== element && other !== element) return;
    event.stopImmediatePropagation();
    if (event.type !== "focusout" || event.target !== element) return;
    // The focus went elsewhere, unless the window lost it or the element goes away with it.
    view.setTimeout(() => {
      if (ended || document.activeElement === element) return;
      if (!element.isConnected) end("removed");
      else if (document.hasFocus()) end("done");
    }, 0);
  };
  const press = (event: Event): void => {
    if (inside(event)) return;
    // A press on Helm is Helm's; one on the application only ends the typing.
    if (!(event.target instanceof view.Element && inPageCaptureExcludedRoot(event.target))) {
      block(event);
      swallowPress(view);
    }
    end("done");
  };
  // Judged in a later task: the browser changes the text before its `input` event.
  const observer = new view.MutationObserver(() => {
    view.setTimeout(() => {
      if (ended) return;
      if (!element.isConnected) end("removed");
      else if (element.textContent !== typed) end("changed");
    }, 0);
  });

  for (const type of TYPING) view.addEventListener(type, typing, true);
  for (const type of FOCUS) view.addEventListener(type, focus, true);
  view.addEventListener("pointerdown", press, true);
  element.setAttribute("contenteditable", "plaintext-only");
  // Typed spaces stay spaces, and a button's text can be selected.
  element.style.whiteSpace = "pre-wrap";
  element.style.userSelect = "text";
  styled = element.getAttribute("style");
  element.focus();
  const selection = document.getSelection();
  selection?.selectAllChildren(element);
  selection?.collapseToEnd();
  observer.observe(document, { subtree: true, childList: true, characterData: true });
  return {
    finish: () => end("done"),
    cancel: () => {
      const dropped = !ended && typed !== saved;
      end("cancel");
      return dropped;
    },
  };
}
