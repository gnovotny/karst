/**
 * `karst/catalog/logic`: pure functions a template's server code calls in place of printing the
 * same logic into every instance. Each file under `src/logic/` imports only other files here, holds
 * no JSX and reads only standard globals; a helper takes plain data, never a capability
 * (`test/logic-purity.test.ts`). Named exports stay explicit: the author-importable roster of
 * `@karst/nf-transform` lists the same names.
 */
export { calendarRangeWhere } from "./calendar-range-where";
export { dateBucketKeys } from "./date-bucket";
export { filterBarWhere } from "./filter-bar-where";
export { recordSlug } from "./record-slug";
