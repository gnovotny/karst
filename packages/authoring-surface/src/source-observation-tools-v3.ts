/**
 * The advertised working-draft observation specs: `source_list`, `source_read`
 * and `source_search` with one optional member, `view`, defaulting to the
 * working draft. The source-target surface serves them.
 *
 * Built on the revision-2 request schemas rather than restating them, so the
 * selections, filters, limits and cursor bounds cannot drift between the two.
 */
import { PATCH_REQUEST_SCHEMAS_V1 } from "./agent-protocol-patch.js";
import {
  LIST_SOURCE_RESULT_SCHEMA_V3,
  READ_SOURCE_RESULT_SCHEMA_V3,
  SEARCH_SOURCE_RESULT_SCHEMA_V3,
} from "./authoring-results-v3.schemas.js";
import type { AdvertisedToolSpecV1 } from "./final-authoring-surface.js";
import {
  PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1,
  type PatchSourceObservationToolNameV1,
} from "./patch-source-observation.js";
import { toolDescription, fieldText } from "./prompt-fragment.js";

const SOURCE_VIEW_SCHEMA_V3 = Object.freeze({
  type: "string",
  enum: Object.freeze(["draft", "accepted"]),
  default: "draft",
  description: fieldText("view-default-draft"),
});

const SOURCE_OBSERVATION_RESULT_SCHEMAS_V3: Readonly<
  Record<PatchSourceObservationToolNameV1, object>
> = Object.freeze({
  source_list: LIST_SOURCE_RESULT_SCHEMA_V3,
  source_read: READ_SOURCE_RESULT_SCHEMA_V3,
  source_search: SEARCH_SOURCE_RESULT_SCHEMA_V3,
});

export const SOURCE_OBSERVATION_TOOL_SPECS_V3: readonly AdvertisedToolSpecV1[] = Object.freeze(
  PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1.map((name) => {
    const schema = PATCH_REQUEST_SCHEMAS_V1[name] as Readonly<{
      readonly properties: Readonly<Record<string, unknown>>;
    }>;
    return Object.freeze({
      name,
      description: toolDescription(name),
      inputSchema: Object.freeze({
        ...schema,
        properties: Object.freeze({ ...schema.properties, view: SOURCE_VIEW_SCHEMA_V3 }),
      }),
      outputSchema: SOURCE_OBSERVATION_RESULT_SCHEMAS_V3[name],
    });
  }),
);
