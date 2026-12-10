/**
 * `photo_search` and `photo_use`: their specs and refusals. A project composition has them only when
 * its host has photo search and `agent.network` is `"full"`; the host's handlers are
 * `@karst/project-service` `photo-tools.ts`. Two tools, so a URL exists only once Unsplash was told
 * the photo is used: `photo_search` returns none.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

import {
  serveRegisteredDiagnosticV1,
  type AdvertisedToolSpecV1,
} from "./final-authoring-surface.js";
import { fieldText, toolDescription } from "./prompt-fragment.js";
import type { ToolInvocationContextV1 } from "./tool-invocation-context-v1.js";

/** The most photos one call returns. */
export const PHOTO_TOOL_MAX_PHOTOS = 10;

const result = (photo: Readonly<Record<string, object>>) => ({
  type: "object",
  required: ["revision", "outcome", "photos", "diagnostics"],
  properties: {
    revision: { const: 1 },
    outcome: { enum: ["ok", "refused"] },
    photos: {
      type: "array",
      items: { type: "object", required: Object.keys(photo), properties: photo },
    },
    diagnostics: { type: "array", items: { type: "object" } },
  },
});
const TEXT = { type: "string" };

export const PHOTO_TOOL_SPECS_V1: readonly AdvertisedToolSpecV1[] = Object.freeze([
  Object.freeze({
    name: "photo_search",
    description: toolDescription("photo_search"),
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: fieldText("photo-search-query"),
        },
        count: {
          type: "integer",
          minimum: 1,
          maximum: PHOTO_TOOL_MAX_PHOTOS,
          description: fieldText("photo-search-count"),
        },
      },
      required: ["query", "count"],
      additionalProperties: false,
    },
    outputSchema: result({
      id: TEXT,
      description: TEXT,
      width: { type: "number" },
      height: { type: "number" },
      photographer: TEXT,
    }),
  }),
  Object.freeze({
    name: "photo_use",
    description: toolDescription("photo_use"),
    inputSchema: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          minItems: 1,
          maxItems: PHOTO_TOOL_MAX_PHOTOS,
          items: { type: "string", minLength: 1, maxLength: 64 },
          description: fieldText("photo-use-ids"),
        },
      },
      required: ["ids"],
      additionalProperties: false,
    },
    outputSchema: result({
      id: TEXT,
      url: TEXT,
      photographer: TEXT,
      photographerUrl: TEXT,
      unsplashUrl: TEXT,
    }),
  }),
]);

/** The host's two handlers, as `createProtocolToolSurfaceV1` takes them. */
export type PhotoToolHandlersV1 = Readonly<
  Record<
    "photo_search" | "photo_use",
    (
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ) => Promise<unknown>
  >
>;

/** The closed reasons of KST_PHOTO_SEARCH_UNAVAILABLE (the registry row explains each). */
export type PhotoSearchUnavailableReasonV1 =
  | "hourly-limit"
  | "visitor-limit"
  | "provider-limit"
  | "counter-unavailable"
  | "key-rejected"
  | "unavailable";

const CAUSE: Readonly<Record<PhotoSearchUnavailableReasonV1, string>> = {
  "hourly-limit": "this site's photo searches are used up for this hour",
  "visitor-limit": "this visitor's photo searches are used up for this hour",
  "provider-limit": "Unsplash's hourly limit is reached",
  "counter-unavailable": "this site could not count the call, so it was not sent",
  "key-rejected": "Unsplash did not accept the host's access key",
  unavailable: "Unsplash did not answer as expected",
};

export function photoSearchUnavailableV1(reason: PhotoSearchUnavailableReasonV1): GateDiagnostic {
  return serveRegisteredDiagnosticV1({
    code: "KST_PHOTO_SEARCH_UNAVAILABLE",
    fault: "user",
    message: `KST_PHOTO_SEARCH_UNAVAILABLE: ${CAUSE[reason]}; go on without more photos`,
    repair: { id: "continue-without-photos", params: { reason } },
  });
}

/** `ids` that no `photo_search` result held by this service names. */
export function photoNotFoundV1(ids: readonly string[]): GateDiagnostic {
  return serveRegisteredDiagnosticV1({
    code: "KST_PHOTO_NOT_FOUND",
    fault: "user",
    message: `KST_PHOTO_NOT_FOUND: no photo_search result holds ${ids.map((id) => JSON.stringify(id)).join(", ")}; no photo of this call was used`,
    repair: { id: "search-photos-again", params: { ids: [...ids] } },
  });
}
