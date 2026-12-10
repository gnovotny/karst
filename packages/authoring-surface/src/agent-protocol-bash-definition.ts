/**
 * Registered `bash` protocol definition.
 *
 * It names the `bash` tool; its prompt section is the instruction set's `protocols:bash`. The
 * composition serves the tool from its one source-target surface, so this definition builds no
 * surface of its own and declares no source mutation: its writes use the `source-edit` adapter.
 */
import type { AgentProtocolDefinition } from "./agent-protocol-registry.js";
import { BASH_PROTOCOL_ID, BASH_TOOL_SPEC_V1 } from "./agent-protocol-bash.js";
import type { ToolSurface } from "./final-authoring-surface.js";

export const bashProtocolDefinition: AgentProtocolDefinition<typeof BASH_PROTOCOL_ID> =
  Object.freeze({
    id: BASH_PROTOCOL_ID,
    toolSpecs: Object.freeze([BASH_TOOL_SPEC_V1]),
    createSurface(): ToolSurface {
      throw new TypeError("bash is served by the composition's source-target surface");
    },
  });
