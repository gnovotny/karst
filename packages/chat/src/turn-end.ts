// When an agent run's turns ended, as Karst's Pi extension records it: one `karst-turn-end` custom
// message per settled run, outside model context. It belongs to no turn and renders as nothing; nor
// does a retry's hidden record, a Karst key's or a person's.
import {
  HELM_KARST_RETRY_CUSTOM_TYPE,
  HELM_RETRY_CUSTOM_TYPE,
  HELM_TURN_END_CUSTOM_TYPE,
  ownHelmTurnEndDetailsV2,
  type HelmTurnEndDetailsV2,
} from "./protocol";
import type { HelmMessage } from "./state";

/** The message is a `karst-turn-end` record, decoded or not: every reader passes over it. */
export function isTurnEnd(message: HelmMessage): boolean {
  return message.role === "custom" && message.customType === HELM_TURN_END_CUSTOM_TYPE;
}

/**
 * The message is a Karst key retry's hidden record (`HELM_KARST_RETRY_CUSTOM_TYPE`): it marks the
 * failed reply before it as re-run (`stopNotes`) and renders as nothing.
 */
export function isKarstKeyRetry(message: HelmMessage): boolean {
  return message.role === "custom" && message.customType === HELM_KARST_RETRY_CUSTOM_TYPE;
}

/**
 * The message is a person's Retry's hidden record (`HELM_RETRY_CUSTOM_TYPE`): it marks the failed
 * reply before it as re-run (`stopNotes`) and renders as nothing.
 */
export function isPersonRetry(message: HelmMessage): boolean {
  return message.role === "custom" && message.customType === HELM_RETRY_CUSTOM_TYPE;
}

/** A record no view shows: a run's end record or a retry's. */
export function isHiddenRecord(message: HelmMessage): boolean {
  return isTurnEnd(message) || isKarstKeyRetry(message) || isPersonRetry(message);
}

// The reducer keeps an unchanged message by identity, so each record decodes once.
const decoded = new WeakMap<HelmMessage, HelmTurnEndDetailsV2 | null>();

/** A `karst-turn-end` message's run, or undefined when it is not one or is malformed. */
export function turnEndDetails(message: HelmMessage): HelmTurnEndDetailsV2 | undefined {
  if (!isTurnEnd(message)) return undefined;
  let details = decoded.get(message);
  if (details === undefined) {
    try {
      details = ownHelmTurnEndDetailsV2(message.role === "custom" ? message.details : undefined);
    } catch {
      details = null;
    }
    decoded.set(message, details);
  }
  return details ?? undefined;
}
