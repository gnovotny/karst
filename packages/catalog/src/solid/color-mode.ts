/**
 * The app's light/dark mode for app code (`karst/catalog`). The page shell applies the mode for
 * every visitor; these read it and change this browser's choice through the same module
 * (`../color-mode.ts`), so an app's own toggle and the shell agree.
 */
import { createSignal, type Accessor } from "solid-js";

import { setColorModeChoice, type ColorMode, type ColorModeChoice } from "../color-mode";

let shown: Accessor<ColorMode> | undefined;

/**
 * The mode the page shows, `"light"` or `"dark"`: a reactive accessor over `.dark` on `<html>`,
 * the only mark the shell sets, so it follows every change (this browser's choice in any tab, the
 * system scheme, the project default). `"light"` during a server render, which cannot know it;
 * markup that differs by mode stays hydration-safe with the `dark:` variant.
 */
export function colorMode(): ColorMode {
  if (typeof document === "undefined") return "light";
  if (shown === undefined) {
    const root = document.documentElement;
    const read = (): ColorMode => (root.classList.contains("dark") ? "dark" : "light");
    const [mode, setMode] = createSignal(read());
    new MutationObserver(() => setMode(read())).observe(root, {
      attributes: true,
      attributeFilter: ["class"],
    });
    shown = mode;
  }
  return shown();
}

/**
 * Keep `mode` as this browser's choice and apply it; `"system"` follows the system scheme, and
 * `null` returns to the project default. Every open tab of the app follows.
 */
export function setColorMode(mode: ColorModeChoice | null): void {
  if (typeof document === "undefined") return;
  setColorModeChoice(document, mode ?? undefined);
}
