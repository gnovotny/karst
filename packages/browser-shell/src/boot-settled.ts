/**
 * Shell half of the boot-guard channel. Own module so importing it does not
 * start `entry.ts` boot. Settled means the mount has something to read, not
 * that the production boot fulfilled — the unpublished-product factory returns `{ok:false}`
 * and painting can still throw. The painted-mount check is why this stays
 * a separate module: inlining a flag set into `entry.ts` without the child
 * count would stand the watchdog down over the placeholder.
 */

/** Must match `boot-guard.ts` — the two share no import edge, by construction. */
const MOUNT_ID = "host-root";
const SETTLED_FLAG = "__karstBootSettled";

export function markBootSettled(): void {
  let mount: Element | null;
  try {
    mount = globalThis.document?.getElementById(MOUNT_ID) ?? null;
  } catch {
    // No document to inspect (a non-browser import). No guard is watching either.
    return;
  }
  if (mount === null || mount.childElementCount === 0) return;
  (globalThis as { __karstBootSettled?: boolean })[SETTLED_FLAG] = true;
}
