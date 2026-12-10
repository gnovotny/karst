export const IMAGE_RELOAD_DELAYS_MS: readonly number[];
export const IMAGE_RELOAD_WINDOW_MS: number;
export function storedLookMode(
  storage: Pick<Storage, "getItem"> | undefined,
): "light" | "dark" | undefined;
export function imageReloadDelay(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  now: number,
): number | undefined;

/** The launcher document and its tab's reloads. */
export interface LaunchTab {
  readonly document: Document;
  readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly now: () => number;
  readonly reload: () => void;
  readonly setTimeout: (run: () => void, delay: number) => unknown;
  readonly warn: (line: string) => void;
}

export function launchPage(tab: LaunchTab): void;
