/**
 * The tools whose streamed arguments drive executing previews: the Pi bridge forwards their
 * `notifications/karst/source-preview` events, and the agent server admits a `start` only for
 * them. A leaf module, so the Pi extension imports the list without the agent server.
 */
export const SOURCE_PREVIEW_TOOL_NAMES_V1: ReadonlySet<string> = new Set([
  "apply_patch",
  "source_edit",
  "application_write",
]);
