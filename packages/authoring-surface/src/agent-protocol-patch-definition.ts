/**
 * Registered `patch` protocol definition.
 *
 * It names the `apply_patch` source grammar; its prompt section is the
 * instruction set's `protocols:patch`. The composition serves the tool from
 * its one source-target surface, so this definition builds no surface of its own.
 */

import type { AgentProtocolDefinition } from "./agent-protocol-registry";
import { PATCH_PROTOCOL_ID, PATCH_TOOL_SPEC_V1 } from "./agent-protocol-patch";
import { PATCH_SOURCE_REGISTRATION_V2 } from "./source-format-adapters.js";
import type { ToolSurface } from "./final-authoring-surface.js";

export const patchProtocolDefinition: AgentProtocolDefinition<typeof PATCH_PROTOCOL_ID> =
  Object.freeze({
    id: PATCH_PROTOCOL_ID,
    toolSpecs: Object.freeze([PATCH_TOOL_SPEC_V1]),
    sourceMutation: PATCH_SOURCE_REGISTRATION_V2,
    createSurface(): ToolSurface {
      throw new TypeError("apply_patch is served by the composition's source-target surface");
    },
  });
