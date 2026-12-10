/**
 * `details.notSent` of a source mutation the Pi bridge answered without sending, because a stop
 * fences mutation: the call never reached the host, so it has no result of its own. A leaf module:
 * chat, bundled for the browser, imports it without `source-target-contract`'s runtime imports.
 */
export const SOURCE_MUTATION_STOPPED_V1 = "mutation-stopped" as const;
