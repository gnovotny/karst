// Whether a failed or stopped turn offers Retry, and on which reply: the conversation's last turn
// ended in an error or a Stop (Continue, on its card), and nothing runs or waits.
//
// Example: a provider error ends a turn with `stopReason: "error"` after Pi's own retries. The
// failed turn's card offers Retry; a press sends `retry`, and Pi re-runs the failed request
// in the same turn, with no new user message, the failed reply out of model context (`karst_retry`
// in `pi-rpc-mode.js`). The re-run's reply follows a hidden `karst-retry` record, so it joins the
// failed reply's chain in the same turn and its card (`stopNotes`). The service checks the same
// conditions before it re-runs. Pi retrying by itself is not offered: the conversation stays
// `running` until the turn settles. A stopped turn's reply ends `aborted` (also after a Stop while
// a tool ran, behind the tool's aborted result): its re-run goes on from the steps that finished.

import { PI_EXITED_MID_MESSAGE, type HelmMessage, type HelmState } from "./state";
import { isHiddenRecord } from "./turn-end";

/** A user message's text parts joined: what was sent, the host's blocks included. */
export function typedText(message: Extract<HelmMessage, { role: "user" }>): string {
  return message.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("");
}

/** The key of the failed or stopped reply Retry would re-run; null when none is offered now. */
export function retryableReply(state: HelmState): string | null {
  if (state.connection === "running" || state.connection === "starting") return null;
  if (state.classifierTurn !== null) return null;
  const { steering, followUp, host } = state.queue;
  if (steering.length + followUp.length + host.length > 0) return null;

  // Tool results, provider `system` records, a run's end record and a retry's record follow a turn
  // without continuing it.
  let last: HelmMessage | undefined;
  for (let at = state.messages.length - 1; at >= 0 && last === undefined; at -= 1) {
    const message = state.messages[at]!;
    if (message.role !== "toolResult" && message.role !== "other" && !isHiddenRecord(message))
      last = message;
  }
  if (last?.role !== "assistant") return null;
  // A Stop during Pi's retry wait leaves the failed reply. An aborted reply is a person's Stop, or
  // Pi exiting mid-message: that partial reply never reached Pi's session, so Pi has none to re-run.
  if (last.stopReason === "aborted")
    return last.errorMessage === PI_EXITED_MID_MESSAGE ? null : last.key;
  return last.stopReason === "error" ? last.key : null;
}
