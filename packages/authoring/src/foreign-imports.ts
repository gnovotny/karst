/**
 * Foreign imports at the gate. Two pieces,
 * both service policy rather than analysis:
 *   - which of a file's imports the gate cannot read into (`foreignImportsOf`),
 *     decided by the SAME predicate NF's project rule 3 uses to resolve an
 *     import to a project path — so the two cannot drift;
 *   - what the executing tier grants such code (`OPEN_TIER_GRANTS`).
 *
 * NF admits a non-project specifier in a **server-tier file** and, on a Solid-vehicle
 * project, in a client-tier file too
 * (vehicle specifier admission). A reserved `@karst/*` capability is excluded below —
 * it resolves outside the project but is not foreign code.
 */

import type { ForeignImport, GrantDecl } from "@karst/nf-effects";
import type { ImportBinding } from "@karst/nf-transform";
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import { resolveSpecifier } from "@karst/nf-core";

/**
 * What the `open` tier — the default and only tier — grants code on the page
 * (direct DOM, same-realm execution, "nothing ambient withheld": the page,
 * the network, the clock, further module loading). One grant, `*`: the client realm's ambient
 * authority in its entirety — the same spelling `@karst/nf-effects` uses for an
 * unstated roster, because both mean "nothing withheld", and an enumerated list
 * would read as exhaustive when the policy is that nothing is. It never means
 * Karst's server capabilities: foreign code holds those only if handed them,
 * and those appear beside it in the envelope as escaped authority. A `confined`
 * tier, if one is ever commissioned, passes a narrower roster; no flag selects
 * a tier while one exists (the tier is policy, not a switch), which is
 * why this is a constant and not a `SessionOptions` field.
 */
export const OPEN_TIER_GRANTS: readonly GrantDecl[] = Object.freeze([
  Object.freeze({ grant: "*" }),
]);

/**
 * The imports of `path` the gate cannot read into: every binding whose
 * specifier does not resolve to a project path under NF's own resolver
 * (`resolveSpecifier`, project rule 3). Same predicate, one owner.
 */
export function foreignImportsOf(
  path: string,
  imports: ReadonlyArray<ImportBinding>,
  knownPaths: ReadonlySet<string>,
): ForeignImport[] {
  const out: ForeignImport[] = [];
  for (const b of imports) {
    if (resolveSpecifier(path, b.specifier, knownPaths) !== null) continue;
    // A reserved capability specifier resolves outside the project but is NOT
    // foreign code: the publisher mints that module per version and the gate
    // reads its authority as a capability, not as an unreadable callee. Calling
    // it envelope-bound would state a weaker promise than the analysis makes.
    if (isReservedCapabilitySpecifier(b.specifier)) continue;
    out.push({ local: b.local, imported: b.imported, specifier: b.specifier });
  }
  return out;
}
