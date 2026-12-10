// `internalBinding('trace_events')`: the export surface of Node's `src/node_trace_events.cc` that
// the bundled `lib/` reads (`internal/trace_events`, the console). There is no tracing agent, so
// every category is disabled and `trace` records nothing. `CategorySet` backs
// `trace_events.createTracing`, which refuses.
import { layerRefusal } from "../../layer-refusal";

export default {
  hasAgent: () => false,
  getEnabledCategories: (): string | undefined => undefined,
  /** Node's one-byte view of a category's enabled flag; zero is disabled. */
  getCategoryEnabledBuffer: (_category: string) => new Uint8Array(1),
  isTraceCategoryEnabled: (_category: string) => false,
  trace(): void {},
  usePerfetto: false,
  CategorySet: function CategorySet(): never {
    throw layerRefusal("member-unavailable", "trace_events.createTracing");
  },
};
