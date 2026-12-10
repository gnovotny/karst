/**
 * The `bash` protocol's public grammar: one script over one source observation (design
 * `agent-source-shell` §§3.2–3.4). The source-target surface serves the tool and adds `target`;
 * the script's writes land through the `source-edit` adapter, so the protocol declares no source
 * mutation of its own.
 */
import { toolDescription, fieldText } from "./prompt-fragment.js";
import type { AdvertisedToolSpecV1 } from "./final-authoring-surface.js";
import { SOURCE_EDIT_LIMITS_V1 } from "./source-edit-v1.js";

export const BASH_PROTOCOL_ID = "bash" as const;
export const BASH_TOOL_NAME_V1 = "bash" as const;

export const BASH_LIMITS_V1 = Object.freeze({
  /** One script carries at most one source-edit-sized source file (`SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes`). */
  scriptUtf8Bytes: SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes,
  /** Invocations per surface whose run is remembered for a re-delivered invocation id. */
  rememberedRuns: 256,
} as const);

export const BASH_TOOL_SPEC_V1: AdvertisedToolSpecV1 = Object.freeze({
  name: BASH_TOOL_NAME_V1,
  description: toolDescription("bash"),
  inputSchema: Object.freeze({
    type: "object",
    properties: Object.freeze({
      script: Object.freeze({
        type: "string",
        minLength: 1,
        maxLength: BASH_LIMITS_V1.scriptUtf8Bytes,
      }),
      view: Object.freeze({
        enum: Object.freeze(["draft", "accepted"]),
        description: fieldText("bash-view"),
      }),
    }),
    required: Object.freeze(["script"]),
    additionalProperties: false,
  }),
});
