/**
 * The app's light/dark mode (`docs/specs/styling.md#app-color-mode`). The page shell
 * (`@karst/browser-shell`) and apps (`colorMode`, `setColorMode` in `karst/catalog`) each load
 * their own copy of this module; they agree because every call reads the page afresh and the
 * module keeps no state of its own.
 *
 * Resolution: this browser's choice (`localStorage`), else the project default, else `system`;
 * `system` follows `prefers-color-scheme`. The project default is the computed
 * `--karst-color-mode` on `<html>`: the catalog theme declares `system` and a project's own
 * `:root` declaration replaces it. Before any project stylesheet is installed the computed value
 * is empty, and the default last read from one applies instead.
 * Applying toggles `.dark` on `<html>`, the mark the catalog theme's dark values select, then
 * dispatches {@link COLOR_MODE_EVENT} on the document, so a reader of the page's mode or of the
 * installed stylesheets' values (Helm's appearance) reads again.
 *
 * Example: a project declaring `:root { --karst-color-mode: dark; }` paints dark once its
 * stylesheet is installed; on the next load the remembered `dark` applies before the sheet arrives.
 */

export type ColorModeChoice = "light" | "dark" | "system";
/** The mode the page shows. */
export type ColorMode = "light" | "dark";

const STORAGE_KEYS = Object.freeze({
  /** This browser's choice. */
  choice: "karst.color-mode",
  /** The project default last read from an installed stylesheet. */
  projectDefault: "karst.color-mode.project-default",
});
const DEFAULT_PROPERTY = "--karst-color-mode";
const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";
/** Dispatched on the document after each apply: a choice, a scheme change, or installed sheets. */
export const COLOR_MODE_EVENT = "karst:color-mode";
/**
 * This page's choice while storage refuses to keep it, on the document so every copy of this
 * module in the page reads it. Absent when storage holds the choice.
 */
const UNKEPT_CHOICE = Symbol.for("karst.color-mode.unkept-choice");

type UnkeptChoiceSlot = { [UNKEPT_CHOICE]?: { readonly choice: ColorModeChoice | undefined } };

function ownChoice(value: string | null): ColorModeChoice | undefined {
  return value === "light" || value === "dark" || value === "system" ? value : undefined;
}

/** The shown mode for a browser choice, a project default and the system scheme. */
export function resolveColorMode(
  choice: ColorModeChoice | undefined,
  projectDefault: ColorModeChoice | undefined,
  systemDark: boolean,
): ColorMode {
  const wanted = choice ?? projectDefault ?? "system";
  return wanted === "system" ? (systemDark ? "dark" : "light") : wanted;
}

/** Storage that is absent or refused (privacy mode, a blocked origin) reads as empty. */
function readStored(document: Document, key: string): string | null {
  try {
    return document.defaultView?.localStorage.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Whether storage kept the value. */
function writeStored(document: Document, key: string, value: string | undefined): boolean {
  try {
    const storage = document.defaultView?.localStorage;
    if (storage === undefined) return false;
    if (value === undefined) storage.removeItem(key);
    else storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function readChoice(document: Document): ColorModeChoice | undefined {
  const unkept = (document as unknown as UnkeptChoiceSlot)[UNKEPT_CHOICE];
  return unkept !== undefined
    ? unkept.choice
    : ownChoice(readStored(document, STORAGE_KEYS.choice));
}

function readProjectDefault(document: Document): ColorModeChoice | undefined {
  const view = document.defaultView;
  const declared =
    typeof view?.getComputedStyle === "function"
      ? view.getComputedStyle(document.documentElement).getPropertyValue(DEFAULT_PROPERTY).trim()
      : "";
  if (declared === "") return ownChoice(readStored(document, STORAGE_KEYS.projectDefault));
  // A stylesheet is installed: an unknown value is no default.
  const projectDefault = ownChoice(declared) ?? "system";
  if (readStored(document, STORAGE_KEYS.projectDefault) !== projectDefault) {
    writeStored(document, STORAGE_KEYS.projectDefault, projectDefault);
  }
  return projectDefault;
}

function apply(document: Document, choice: ColorModeChoice | undefined): ColorMode {
  const view = document.defaultView;
  const systemDark =
    typeof view?.matchMedia === "function" && view.matchMedia(DARK_SCHEME_QUERY).matches;
  const mode = resolveColorMode(choice, readProjectDefault(document), systemDark);
  document.documentElement.classList.toggle("dark", mode === "dark");
  const Event = view?.Event;
  if (typeof Event === "function") document.dispatchEvent(new Event(COLOR_MODE_EVENT));
  return mode;
}

/** This browser's choice, or `undefined` while it follows the project default. */
export function colorModeChoice(document: Document): ColorModeChoice | undefined {
  return readChoice(document);
}

/** The project default as resolution reads it; `undefined` before any stylesheet declared one. */
export function projectColorMode(document: Document): ColorModeChoice | undefined {
  return readProjectDefault(document);
}

/** Resolve and apply the mode on `document`. */
export function applyColorMode(document: Document): ColorMode {
  return apply(document, readChoice(document));
}

/**
 * Keep `choice` as this browser's choice (`undefined` returns to the project default) and apply
 * it. When storage refuses it, the choice holds for this page until it reloads.
 */
export function setColorModeChoice(
  document: Document,
  choice: ColorModeChoice | undefined,
): ColorMode {
  const kept = writeStored(document, STORAGE_KEYS.choice, choice);
  (document as unknown as UnkeptChoiceSlot)[UNKEPT_CHOICE] = kept ? undefined : { choice };
  return apply(document, choice);
}

/**
 * Reapply when another tab changes this browser's choice (`storage`) or the system scheme
 * changes. Returns the stop function. A view without these events keeps the mode it has.
 */
export function watchColorMode(document: Document): () => void {
  const view = document.defaultView;
  if (typeof view?.addEventListener !== "function") return () => undefined;
  const reapply = (): void => {
    applyColorMode(document);
  };
  const stored = (event: StorageEvent): void => {
    // `key` is null when another tab cleared storage.
    if (event.key === null || event.key === STORAGE_KEYS.choice) reapply();
  };
  const scheme =
    typeof view.matchMedia === "function" ? view.matchMedia(DARK_SCHEME_QUERY) : undefined;
  const schemeEvents = typeof scheme?.addEventListener === "function" ? scheme : undefined;
  view.addEventListener("storage", stored);
  schemeEvents?.addEventListener("change", reapply);
  return () => {
    view.removeEventListener("storage", stored);
    schemeEvents?.removeEventListener("change", reapply);
  };
}
