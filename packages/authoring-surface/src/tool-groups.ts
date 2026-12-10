/**
 * Deferred tool groups and their loader. A grouped tool (`prompts/tool-groups.md`) is declared to
 * the model only after `load_tools` loads its group; `load_tools` itself is always declared. The
 * grant decides what a group holds in one conversation: its granted members, and a group with none
 * is not offered.
 */
import type { AdvertisedToolSpecV1 } from "./final-authoring-surface";
import { fieldText, toolDescription } from "./prompt-fragment";
import { TOOL_GROUPS, TOOLS_DECLARED_TOGETHER, type ToolGroupId } from "./prompt-fragments.gen";

export { TOOL_GROUPS, TOOLS_DECLARED_TOGETHER, type ToolGroupId };

export const LOAD_TOOLS_TOOL_NAME = "load_tools";

const GROUP_OF: ReadonlyMap<string, ToolGroupId> = new Map(
  TOOL_GROUPS.flatMap((group) => group.tools.map((tool) => [tool, group.id] as const)),
);

/** The group `tool` belongs to, or undefined for a tool that is always declared. */
export function toolGroupOfV1(tool: string): ToolGroupId | undefined {
  return GROUP_OF.get(tool);
}

/** One group as a conversation is offered it: only its granted members. */
export interface GrantedToolGroupV1 {
  readonly id: ToolGroupId;
  readonly summary: string;
  readonly tools: readonly string[];
}

/** The groups with at least one member in `granted`, in file order, each with only those members. */
export function grantedToolGroupsV1(granted: Iterable<string>): readonly GrantedToolGroupV1[] {
  const names = new Set(granted);
  return Object.freeze(
    TOOL_GROUPS.flatMap((group) => {
      const tools = group.tools.filter((tool) => names.has(tool));
      return tools.length === 0
        ? []
        : [Object.freeze({ id: group.id, summary: group.summary, tools: Object.freeze(tools) })];
    }),
  );
}

/**
 * The `load_tools` spec for a conversation granted the tools `granted`: its `groups` enum and its
 * description name only the groups with a granted member, and list only granted members. Undefined
 * when no group has one, since there is nothing to load.
 */
export function loadToolsSpecV1(granted: Iterable<string>): AdvertisedToolSpecV1 | undefined {
  const groups = grantedToolGroupsV1(granted);
  if (groups.length === 0) return undefined;
  return Object.freeze({
    name: LOAD_TOOLS_TOOL_NAME,
    description: toolDescription(LOAD_TOOLS_TOOL_NAME, {
      values: {
        groups: groups
          .map((group) => `- ${group.id}: ${group.summary} Tools: ${group.tools.join(", ")}.`)
          .join("\n"),
      },
    }),
    inputSchema: Object.freeze({
      type: "object",
      additionalProperties: false,
      required: Object.freeze(["groups"]),
      properties: Object.freeze({
        groups: Object.freeze({
          type: "array",
          minItems: 1,
          items: Object.freeze({
            type: "string",
            enum: Object.freeze(groups.map((group) => group.id)),
          }),
          description: fieldText("load-tools-groups"),
        }),
      }),
    }),
  });
}
