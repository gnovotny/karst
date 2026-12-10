/**
 * Registered `source-edit` protocol definition.
 *
 * It names the `source_edit` literal grammar; its prompt section is the
 * instruction set's `protocols:source-edit`. The composition serves the tool
 * from its one source-target surface, so this definition builds no surface of
 * its own.
 */
import type { AgentProtocolDefinition } from "./agent-protocol-registry.js";
import {
  SOURCE_EDIT_PROTOCOL_ID,
  SOURCE_EDIT_TOOL_SPECS_V1,
} from "./agent-protocol-source-edit.js";
import { SOURCE_EDIT_REGISTRATION_V1 } from "./source-format-adapters.js";
import type { ToolSurface } from "./final-authoring-surface.js";

export const sourceEditProtocolDefinition: AgentProtocolDefinition<typeof SOURCE_EDIT_PROTOCOL_ID> =
  Object.freeze({
    id: SOURCE_EDIT_PROTOCOL_ID,
    toolSpecs: SOURCE_EDIT_TOOL_SPECS_V1,
    sourceMutation: SOURCE_EDIT_REGISTRATION_V1,
    createSurface(): ToolSurface {
      throw new TypeError("source_edit is served by the composition's source-target surface");
    },
  });
