/**
 * The page's one notice element (`output[data-project-diagnostic]`), placed after the application
 * mount. The shell stylesheet floats it as a card at the application area's top right
 * (`PROJECT_CSS_RULES`, `build.mjs`). Its text is the diagnostic; its dismiss button holds no text,
 * so `textContent` is exactly the text written. Dismissing removes the element: the next write
 * shows a new one, and a heal finds nothing to remove.
 */

export const PROJECT_NOTICE_SELECTOR = "output[data-project-diagnostic]";
/** The notice's dismiss button. */
export const PROJECT_NOTICE_DISMISS_ATTRIBUTE = "data-project-diagnostic-dismiss";

const SVG = "http://www.w3.org/2000/svg";

/** The page's notice, created after `mount` on first use. */
export function projectNoticeElement(document: Document, mount: Element): HTMLOutputElement {
  let notice = document.querySelector<HTMLOutputElement>(PROJECT_NOTICE_SELECTOR);
  if (notice === null) {
    notice = document.createElement("output");
    notice.setAttribute("data-project-diagnostic", "");
    notice.setAttribute("role", "status");
    mount.after(notice);
  }
  return notice;
}

/** Show `text` in the notice, with its dismiss button. */
export function writeProjectNotice(notice: Element, text: string): void {
  notice.replaceChildren(text, dismissButton(notice));
}

function dismissButton(notice: Element): HTMLButtonElement {
  const document = notice.ownerDocument;
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute(PROJECT_NOTICE_DISMISS_ATTRIBUTE, "");
  button.setAttribute("aria-label", "Dismiss");
  const icon = document.createElementNS(SVG, "svg");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("aria-hidden", "true");
  const cross = document.createElementNS(SVG, "path");
  cross.setAttribute("d", "M4 4l8 8M12 4l-8 8");
  icon.append(cross);
  button.append(icon);
  button.addEventListener("click", () => notice.remove());
  return button;
}
