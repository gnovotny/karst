export type HelmMode = "application" | "system" | "light" | "dark";
export type HelmThemeMode = "light" | "dark";

/** This browser's Studio choice: a mode, and a palette (follow, default or a catalog theme id). */
export interface HelmAppearance {
  readonly mode: HelmMode;
  readonly palette: string;
}

/** A shown look: a mode, and the palette shown in it (`null`: the starter's values). */
export interface HelmLook {
  readonly mode: HelmThemeMode;
  readonly palette: string | null;
  /** The palette gives its colors and shadows only; the fonts and radius stay the page's. */
  readonly colorsOnly?: true;
}

export const HELM_LOOK_KEYS: Readonly<{
  mode: "karst.helm.mode";
  palette: "karst.helm.palette";
  appMode: "karst.helm.app-mode";
  appTheme: "karst.helm.app-theme";
}>;
export const HELM_PALETTE_FOLLOW: "follow-app";
export const HELM_PALETTE_DEFAULT: "default";

export function ownHelmMode(stored: string | null): HelmMode;
export function helmLook(
  appearance: HelmAppearance,
  systemDark: boolean,
  appDark: boolean,
  appTheme: string | null,
): HelmLook;
export function writeHelmLook(element: Element, look: HelmLook | null): void;
export function storedHelmLook(
  storage: Pick<Storage, "getItem"> | undefined,
  systemDark: boolean,
): HelmLook;
export function watchStoredHelmLook(document: Document): () => void;
