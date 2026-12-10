import type { LaunchChannelLayout } from "@karst/os";

/** The host child's shapes in small: a credential read to its end, a byte-wise gate, a lifeline. */
export const THIN_TEST_LAYOUT: LaunchChannelLayout = Object.freeze([
  { name: "readiness", direction: "from-child" },
  { name: "credential", direction: "to-child" },
  { name: "gate", direction: "to-child" },
  { name: "lifeline", direction: "to-child" },
]);
