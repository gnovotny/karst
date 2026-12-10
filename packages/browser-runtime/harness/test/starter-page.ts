import type { Frame, FrameLocator, Locator } from "playwright";

/** The empty starter's home page: `<main class="min-h-screen" />`, which holds no text. */
export const EMPTY_STARTER_PAGE = "main.min-h-screen";

/** In `frame`, the exact text `text`, or the empty starter's home page when `text` is null. */
export function shownIn(frame: Frame | FrameLocator, text: string | null): Locator {
  return text === null ? frame.locator(EMPTY_STARTER_PAGE) : frame.getByText(text, { exact: true });
}
