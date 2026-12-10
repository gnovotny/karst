/** Production browser bundle entry: unpublished-product loss is loud. */
import { markBootSettled } from "./boot-settled";
import { PRODUCT_MOUNT_ID, unpublishedProductLoss } from "./unpublished-product";

/**
 * The published product page cannot receive a certified Solid image:
 * publication has no client-module row, and five host services have no published
 * supplier. The boot is {@link unpublishedProductLoss}: a coded KST_PRODUCT_PAGE_UNPUBLISHED
 * stopped factory. It is not a host, and it is not `{}` cast as one.
 *
 * Paint only into `#host-root` — the same element `markBootSettled` and
 * the watchdog observe. A body fallback would create a stopped alert that
 * can never settle: the flag-set and the watchdog both look at
 * `#host-root`, find it missing or empty, and leave a coded refusal on a
 * different node. A missing mount returns the coded stopped result without
 * painting or settling so the watchdog stays authoritative.
 */
const documentImpl: Document | undefined =
  typeof globalThis.document === "undefined" ? undefined : globalThis.document;
const container = documentImpl?.getElementById(PRODUCT_MOUNT_ID) ?? null;

export const browserShellBoot = Promise.resolve(
  unpublishedProductLoss({ document: documentImpl, container }),
).then((result) => {
  if (container !== null) markBootSettled();
  return result;
});
