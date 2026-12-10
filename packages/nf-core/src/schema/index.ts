/**
 * `@karst/nf-core/kind-schema`: the declarative kind schema
 * (docs/specs/nf-ir.md#node-model) and the checks over it. Generator input and test surface; product code reads the generated
 * accessors (`@karst/nf-core/nodes`) and `validateNode`.
 */
export {
  KIND_CLASSES,
  KIND_GROUPS,
  KIND_SCHEMA,
  allowEntries,
  allowedKinds,
  type Allow,
  type AllowEntry,
  type AtomField,
  type AtomGrammar,
  type ChildField,
  type FlattenedList,
  type KindClass,
  type KindDecl,
  type Role,
} from "./kind-schema";
export { CHILD_ROLES, type ChildRole } from "./roster-vocabulary";
export {
  d1AtomViolations,
  d1ChildViolations,
  d1Violations,
  grammarAccepts,
  s03ExitViolations,
} from "./checks";
