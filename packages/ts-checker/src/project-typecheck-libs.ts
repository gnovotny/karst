/**
 * The TypeScript `lib` set the gate type-checks authored project source against. NF's open-client
 * browser value globals (`@karst/nf-core` `browser-value-globals.gen.ts`) are derived from the
 * same set, so a global NF admits is one the gate's checker also resolves.
 */
export const PROJECT_TYPECHECK_LIBS = ["ES2022", "DOM", "DOM.Iterable"] as const;
