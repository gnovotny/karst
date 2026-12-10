/**
 * Published-product loss — a coded KST_PRODUCT_PAGE_UNPUBLISHED stopped factory, not a host.
 *
 * The production `entry.ts` paints this stopped state; no product host is composed.
 */

import type { ClientDiagnosticParams } from "@karst/atlas";

/** The element the served document paints its pre-boot placeholder into. */
export const PRODUCT_MOUNT_ID = "host-root";

/** Marks the painted refusal so a reader and a probe can name the state. */
const BOOT_STATE_ATTRIBUTE = "data-boot-state";

/**
 * A coded refusal in the one shape this module reports and paints.
 *
 * Every field is required. An optional fault or repair is what let the old path
 * fabricate `system`/`report-system-fault` for a producer that supplied
 * neither, which reads as the runtime's verdict and is a guess.
 */
export interface ProductBootDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly params: ClientDiagnosticParams;
  readonly repairId: string;
}

/**
 * Paint the coded stopped state.
 *
 * Same element shape the boot guard paints (`boot-guard.ts:55`) and the deleted
 * predecessor shell painted, so the three are indistinguishable to a reader, a
 * probe and an accessibility tree. The extra attribute is the state, which the
 * old path had no concept of: a page that shows this is not a page that is
 * still trying.
 */
function paintStopped(
  document: Document,
  container: Element,
  diagnostic: ProductBootDiagnostic,
): Element {
  const alert = document.createElement("pre");
  alert.setAttribute("role", "alert");
  alert.setAttribute("data-code", diagnostic.code);
  alert.setAttribute(BOOT_STATE_ATTRIBUTE, "stopped");
  // Most producers already prefix their message with their own code; printing
  // `KST_CLIENT_REVISION_DELIVERY_REFUSED: KST_CLIENT_REVISION_DELIVERY_REFUSED: ...` reads as two refusals to anyone scanning the page.
  alert.textContent = diagnostic.message.startsWith(`${diagnostic.code}:`)
    ? diagnostic.message
    : `${diagnostic.code}: ${diagnostic.message}`;
  container.replaceChildren(alert);
  return alert;
}

/** The published-page diagnostic. Phase is compose: no host is built. */
function unpublishedProductDiagnostic(): ProductBootDiagnostic {
  return Object.freeze({
    code: "KST_PRODUCT_PAGE_UNPUBLISHED",
    fault: "system" as const,
    message: "KST_PRODUCT_PAGE_UNPUBLISHED: published product page has no certified Solid image",
    params: Object.freeze({
      phase: "compose",
      reason: "unpublished-product",
    }),
    repairId: "report-system-fault",
  });
}

/**
 * The published product page cannot receive a certified Solid image.
 *
 * This is a stopped/refusal factory, not a host. It does not call
 * `composeSolidProductHost`, does not accept an authority object, and does
 * not construct NF. Incomplete `{} as SolidProductHostAuthority` is the lie
 * this replaces: the loss is already known, so the boot paints KST_PRODUCT_PAGE_UNPUBLISHED and
 * returns the coded stopped state.
 */
export function unpublishedProductLoss(input: {
  readonly document?: Document;
  readonly container?: Element | null;
}): {
  readonly session: undefined;
  readonly activation: {
    readonly ok: false;
    readonly phase: "stopped";
    readonly heldLastGood: false;
    readonly diagnostic: ProductBootDiagnostic;
  };
} {
  const diagnostic = unpublishedProductDiagnostic();
  const documentImpl = input.document;
  const container = input.container;
  if (
    documentImpl !== undefined &&
    container !== undefined &&
    container !== null &&
    typeof documentImpl.createElement === "function" &&
    typeof container.replaceChildren === "function"
  ) {
    try {
      paintStopped(documentImpl, container, diagnostic);
    } catch {
      // Nothing to paint into. The refusal is still the boot's result.
    }
  }
  return Object.freeze({
    session: undefined,
    activation: Object.freeze({
      ok: false,
      phase: "stopped",
      heldLastGood: false,
      diagnostic,
    }),
  });
}
