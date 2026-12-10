import { coreAuthoringToolSpecsV1 } from "@karst/authoring-surface/agent-protocol-core";
import { PATCH_TOOL_SPEC_V1 } from "@karst/authoring-surface/agent-protocol-patch";
import { SOURCE_OBSERVATION_TOOL_SPECS_V3 } from "@karst/authoring-surface/source-observation-tools-v3";

function ordered<T extends { readonly name: string }>(rows: readonly T[]): readonly T[] {
  return Object.freeze(
    [...rows].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
  );
}

const FINAL_CORE_AGENT_TOOL_SPECS = coreAuthoringToolSpecsV1();
export const FINAL_PATCH_AGENT_TOOL_SPECS = ordered([
  ...FINAL_CORE_AGENT_TOOL_SPECS,
  PATCH_TOOL_SPEC_V1,
  ...SOURCE_OBSERVATION_TOOL_SPECS_V3,
]);
export const FINAL_PATCH_AGENT_TOOL_NAMES = Object.freeze(
  FINAL_PATCH_AGENT_TOOL_SPECS.map(({ name }) => name),
);
