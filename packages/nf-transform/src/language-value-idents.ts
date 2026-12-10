import { CONSTRUCTOR_ROSTER_NAMES } from "@karst/nf-core";

/**
 * Language-value Idents that lower as Ident (not NullLit/BoolLit). Graph
 * exempts these from KST_UNRESOLVED_IDENTIFIER inside bind-position handler bodies; the project service
 * lifted-body free-ref checks share this authority.
 */
export const LANGUAGE_VALUE_IDENTS: ReadonlySet<string> = new Set([
  "undefined",
  "NaN",
  "Infinity",
  ...CONSTRUCTOR_ROSTER_NAMES,
]);
