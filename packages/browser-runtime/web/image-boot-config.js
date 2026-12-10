// The served image's identity, for step modules that need only the image.
import { BROWSER_IMAGE_BASE, BROWSER_IMAGE_DISCOVERY_PATH } from "./browser-layout.js";

/**
 * A missing image artifact is a blocked step, never a capability `no`. The Node side maps this
 * message prefix to `ImageBlockedError`, including when a step folded it into `no` evidence.
 */
export const IMAGE_BLOCKED = "IMAGE_BLOCKED:";

let boot;

/** Immutable image identity discovered from the ordinary origin configuration. */
export async function imageBootConfig() {
  if (boot === undefined) {
    const discovery = await fetch(BROWSER_IMAGE_DISCOVERY_PATH);
    if (!discovery.ok)
      throw new Error(`${IMAGE_BLOCKED} image configuration HTTP ${discovery.status}`);
    const { version } = await discovery.json();
    const response = await fetch(`${BROWSER_IMAGE_BASE}${version}/boot.json`);
    if (!response.ok) throw new Error(`${IMAGE_BLOCKED} image boot HTTP ${response.status}`);
    boot = await response.json();
    if (boot.version !== version) throw new Error(`${IMAGE_BLOCKED} image version mismatch`);
  }
  return boot;
}
