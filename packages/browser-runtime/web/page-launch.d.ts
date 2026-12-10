export const IMAGE_RELOAD_DELAYS_MS: readonly number[];
export const IMAGE_RELOAD_WINDOW_MS: number;
export function imageReloadDelay(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  now: number,
): number | undefined;
export const SITE_CHECK_TIMEOUT_MS: number;
export function filesRetired(
  urls: readonly URL[],
  fetch?: (url: URL, init: RequestInit) => Promise<Response>,
): Promise<boolean>;
export const UNROUTED_RELOAD_WINDOW_MS: number;
export function unroutedFrameReload(
  frame: Pick<Document, "querySelector"> | null | undefined,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  now: number,
): boolean;
