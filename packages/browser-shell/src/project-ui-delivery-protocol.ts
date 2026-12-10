/** Browser-facing request for a host-selected post-bootstrap Frames delivery. */
import {
  ownProjectBrowserCursorV1,
  type ProjectBrowserCursorV1,
} from "./project-browser-protocol.js";

export const PROJECT_UI_DELIVERY_PATHS_V1 = Object.freeze({
  frames: "/__karst/ui/frames",
  settle: "/__karst/ui/settle",
  recover: "/__karst/ui/recover",
  retire: "/__karst/ui/retire",
  discardPromotion: "/__karst/ui/discard-promotion",
  /** Body `UiNavigationIntentV1`, answer `UiNavigationAdmissionV1`. */
  navigate: "/__karst/ui/navigate",
  /** Body `UiRouteReceiptV1`, answer `UiRouteReceiptResultV1`. */
  receipt: "/__karst/ui/route-receipt",
});

export type ProjectUiFrameRequestV1 =
  | { readonly revision: 1; readonly kind: "refresh" }
  | { readonly revision: 1; readonly kind: "promotion"; readonly cursor: ProjectBrowserCursorV1 }
  /** One server route level of accepted intent `epoch`; the host selects its target. */
  | {
      readonly revision: 1;
      readonly kind: "navigation";
      readonly epoch: number;
      readonly routeId: string;
    };
export interface ProjectUiSettleRequestV1 {
  readonly revision: 1;
  readonly kind: "settle";
  readonly deliveryId: string;
  /** `released`: no authored execution or live mutation began; `terminal`: it did; `superseded`: retired by navigation. */
  readonly outcome: "complete" | "released" | "terminal" | "superseded";
}

/** Exact terminal recovery by an issued delivery, or its accepted navigation epoch before issue. */
export type ProjectUiRecoverRequestV1 =
  | { readonly revision: 1; readonly kind: "recover"; readonly deliveryId: string }
  | { readonly revision: 1; readonly kind: "recover"; readonly epoch: number };

function row(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("UI delivery request is invalid");
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(record, key))
  ) {
    throw new TypeError("UI delivery request fields are invalid");
  }
  return record;
}

export function ownProjectUiFrameRequestV1(value: unknown): ProjectUiFrameRequestV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "refresh") {
    const found = row(value, ["revision", "kind"]);
    if (found.revision !== 1) throw new TypeError("UI refresh revision is invalid");
    return Object.freeze({ revision: 1, kind });
  }
  if (kind === "promotion") {
    const found = row(value, ["revision", "kind", "cursor"]);
    if (found.revision !== 1) throw new TypeError("UI promotion revision is invalid");
    return Object.freeze({ revision: 1, kind, cursor: ownProjectBrowserCursorV1(found.cursor) });
  }
  if (kind === "navigation") {
    const found = row(value, ["revision", "kind", "epoch", "routeId"]);
    if (
      found.revision !== 1 ||
      !Number.isSafeInteger(found.epoch) ||
      (found.epoch as number) < 1 ||
      typeof found.routeId !== "string" ||
      found.routeId.length === 0 ||
      found.routeId.length > 8192
    ) {
      throw new TypeError("UI navigation level request is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind,
      epoch: found.epoch as number,
      routeId: found.routeId,
    });
  }
  throw new TypeError("UI delivery trigger is invalid");
}

export function ownProjectUiSettleRequestV1(value: unknown): ProjectUiSettleRequestV1 {
  const found = row(value, ["revision", "kind", "deliveryId", "outcome"]);
  if (
    found.revision !== 1 ||
    found.kind !== "settle" ||
    typeof found.deliveryId !== "string" ||
    !/^udd1_[0-9a-f]{32}$/u.test(found.deliveryId) ||
    !["complete", "released", "terminal", "superseded"].includes(found.outcome as string)
  ) {
    throw new TypeError("UI delivery settlement is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind: "settle",
    deliveryId: found.deliveryId,
    outcome: found.outcome as ProjectUiSettleRequestV1["outcome"],
  });
}

export function ownProjectUiRecoverRequestV1(value: unknown): ProjectUiRecoverRequestV1 {
  const delivered =
    value !== null && typeof value === "object" && Object.hasOwn(value, "deliveryId");
  const found = row(value, ["revision", "kind", delivered ? "deliveryId" : "epoch"]);
  if (found.revision !== 1 || found.kind !== "recover")
    throw new TypeError("UI recovery request is invalid");
  if (delivered) {
    if (typeof found.deliveryId !== "string" || !/^udd1_[0-9a-f]{32}$/u.test(found.deliveryId)) {
      throw new TypeError("UI recovery delivery id is invalid");
    }
    return Object.freeze({ revision: 1, kind: "recover", deliveryId: found.deliveryId });
  }
  if (!Number.isSafeInteger(found.epoch) || (found.epoch as number) < 1) {
    throw new TypeError("UI recovery epoch is invalid");
  }
  return Object.freeze({ revision: 1, kind: "recover", epoch: found.epoch as number });
}
