import { ACCEPTED_HISTORY_OBJECT_LIMITS_V1 } from "@karst/nf-transform/project-asset-roster";

import { acceptedHistoryObjectEnvelopeBytesV1 } from "./accepted-project-history/objects.js";
import { preparedRevisionByteLengthV3 } from "./project-revision-codecs.js";
import type { PreparedRevisionV3 } from "./project-revision-values.js";

const MAX = ACCEPTED_HISTORY_OBJECT_LIMITS_V1.envelopeBytes;

export interface SaveHistoryObjectRefusalV1 {
  readonly code: "KST_PROJECT_TOO_LARGE";
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "reduce-or-split-project";
    readonly params: {
      readonly axis: "save-source-bytes" | "style-object-bytes";
      readonly limit: number;
      readonly actual: number;
    };
  };
}

function refusal(
  axis: SaveHistoryObjectRefusalV1["repair"]["params"]["axis"],
  actual: number,
  message: string,
): SaveHistoryObjectRefusalV1 {
  return Object.freeze({
    code: "KST_PROJECT_TOO_LARGE",
    fault: "user",
    message,
    repair: Object.freeze({
      id: "reduce-or-split-project",
      params: Object.freeze({ axis, limit: MAX, actual }),
    }),
  });
}

/**
 * KST_PROJECT_TOO_LARGE when an object this save's commit writes would pass history's object envelope
 * (`ACCEPTED_HISTORY_OBJECT_LIMITS_V1`), `undefined` when each fits. Assets are no such object:
 * each is its own `asset` object, which the per-file limit fits, and every other object names it by
 * content id. The objects that can:
 * - the prepared revision, rooted at its request, normalized revision and derived manifest. It
 *   holds the occurrence request: an opening's every source file, a successor's source delta
 *   (`save-source-bytes`);
 * - each style object: the artifact holds the compiled CSS, the accumulator its candidates
 *   (`style-object-bytes`).
 * The occurrence request is also its own object, smaller than the prepared revision.
 */
export function saveHistoryObjectRefusalV1(
  prepared: PreparedRevisionV3,
  styleObjects: readonly { readonly kind: string; readonly byteLength: number }[],
): SaveHistoryObjectRefusalV1 | undefined {
  const envelope = acceptedHistoryObjectEnvelopeBytesV1(
    "prepared-revision",
    3,
    preparedRevisionByteLengthV3(prepared),
  );
  if (envelope > MAX) {
    return refusal(
      "save-source-bytes",
      envelope,
      prepared.occurrenceRequest.kind === "opening"
        ? `the project's first save needs ${envelope} bytes in one history record, over the ${MAX}-byte limit; reduce the project's source`
        : `this save needs ${envelope} bytes in one history record, over the ${MAX}-byte limit; save the source change in smaller parts`,
    );
  }
  for (const object of styleObjects) {
    const bytes = acceptedHistoryObjectEnvelopeBytesV1("style-object", 0, object.byteLength);
    if (bytes > MAX) {
      return refusal(
        "style-object-bytes",
        bytes,
        `the style ${object.kind} needs ${bytes} bytes in one history record, over the ${MAX}-byte limit; reduce the project's styles`,
      );
    }
  }
  return undefined;
}
