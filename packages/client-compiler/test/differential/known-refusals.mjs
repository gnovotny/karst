// Refusals the implementer hit while shaping the fixture. This is not the
// complement of what the vehicle admits: constructs nobody tried are in
// neither the fixture nor this list. Absence from this list is not evidence
// of coverage.

export const KNOWN_REFUSALS = [
  {
    construct: "TextField",
    reason:
      "interim catalog surface is Button-only; viewContracts.has is not consulted for that export",
  },
  {
    construct: "For item body expression over the row binder",
    code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    reason:
      'hit authoring v2 (2b D7): `{"* " + row}` in the <For> item body is refused — a template binder may be read bare or through a prop path on the current item, never as a free Ident inside a larger expression. v2/v3 render the row unchanged and mark the revision with a static intrinsic instead.',
  },
  {
    construct: "createEffect one-arg",
    reason: "crashed stock Chrome: Cannot read properties of undefined (reading 'effect')",
  },
  {
    construct: "globalThis",
    code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
    reason: "accept refuses globalThis; owner seed is therefore harness-side, not in the fixture",
  },
];
