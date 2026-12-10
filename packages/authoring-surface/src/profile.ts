/**
 * Solid-shaped profile contract. Types only — the rows are hand-authored in
 * `./registry/profile.ts` and validated by `scripts/lint-profile-registry.mjs`.
 * The registry owns comparison target, classification, obligations, divergence,
 * family, and eject mapping. Every witness executes through derivation
 * (`scripts/lint-profile-registry.mjs`); later-tier obligations stay prose in `observableObligations`.
 */

/**
 * Does **normalization** decide this construct's member list? (s scope,
 * made a field rather than an assumption.)
 *
 * The slice generalized from `invocation`, which is the construct where normalization **is**
 * the member authority — `validateInvocationUses` refuses `run(...)`, `reset()`
 * and `state.status`. That is not typical. Measured at normalization, `signal` admits
 * `.value`, `.get()`, `(true)`, reassignment, and the invented `.frobnicate(true)`.
 *
 * So a row's refusal section means different things for different constructs, and
 * the difference is recorded per row instead of being read off an empty section.
 * The profile lint couples it to the refusals both directions: `none` with a refusal
 * is a contradiction, and `full`/`partial` with no refusal is an unwitnessed claim.
 *
 * - `full` — Normalization refuses the spellings this row rules out.
 * - `partial` — Normalization draws some boundary, but admits spellings the row excludes.
 * - `none` — Normalization draws no member boundary; it lives at the type verdict or derive,
 *  which are out of scope. The row states members and **witnesses no
 *   refusal**, and says so rather than looking merely under-specified.
 */
type ProfileNormalizationMemberAuthority = "full" | "partial" | "none";

/** The classification axis, against the pinned comparison target. */
type ProfileClassification = "exact" | "strengthened" | "adapted" | "divergent" | "unsupported";

/**
 * One authored member of a construct, with the module(s) proving it admits.
 *
 * `witnesses` is non-empty: the profile lint refuses a member with no admitting
 * witness (a single example exercising the bare call can never prove `.state()`).
 *
 * `exercises` pins the spelling the member is about. The lint requires every
 * name a member label spells to appear in its pin, and the pin not to be the
 * member's bare name. It lives on the MEMBER, not on the witness, so a swapped
 * witness does not carry its pin along. The pin is not checked against the
 * derived IR.
 */
export interface ProfileMember {
  readonly member: string;
  readonly summary: string;
  /** The spelling the member is about; every name its label spells appears in it. */
  readonly exercises: string;
  /** Full `// file:`-enveloped modules that admit at derivation. */
  readonly witnesses: readonly string[];
}

/**
 * A refusal witness, pinned to code **and** reason. The reason pin is what makes
 * it a proof rather than a coincidence — a reject that fires for the wrong reason
 * looks like proof while proving nothing (the standing house bar, inherited from
 * the `server-operations` fence family).
 *
 * The reason must be the diagnostic message's own **tail**, not any substring of
 * it — a substring test lets a row pin every refusal to one weak fragment.
 */
export interface ProfileRefusal {
  readonly code: string;
  readonly reason: string;
  readonly source: string;
  /** The member whose boundary this refusal defines, or `null` if the row's own. */
  readonly member: string | null;
}

/** One exact claim that an entry accounts for a member of an exported roster. */
export interface ProfileRosterOrigin {
  readonly roster: string;
  readonly member: string;
}

/** A roster member accounted for by expanding through another declared roster. */
export interface ProfileRosterExpansion extends ProfileRosterOrigin {
  readonly expandsTo: string;
}

/** The conformance family that executes a row's behavioral obligations. */
type ProfileBehavioralFamily =
  | "component-nf"
  | "component-runtime"
  | "component-type-authority"
  | "control-flow-nf"
  | "pinned-tailwind-authority"
  | "v01-server-operation-query";

/** One row: every field required. */
export interface ProfileRow {
  readonly construct: string;
  /** Exact roster-member claims, or `null` for a predicate-admitted addition. */
  readonly rosterOrigin: readonly ProfileRosterOrigin[] | null;
  readonly owner: string;
  readonly comparisonTarget: string;
  readonly comparisonVersion: string;
  readonly classification: ProfileClassification;
  /** Whether normalization decides this construct's member list — see {@link ProfileNormalizationMemberAuthority}. */
  readonly normalizationMemberAuthority: ProfileNormalizationMemberAuthority;
  readonly observableObligations: string;
  readonly documentedDivergence: string;
  readonly behavioralFamily: ProfileBehavioralFamily;
  readonly ejectMapping: string;
  readonly authoredMembers: readonly ProfileMember[];
  /**
   * The row's **negative control**: one module of this row's ambient shape — its
   * envelope, its component context, its declaration — in which **no** member is
   * exercised. The lint requires it to be non-empty and to admit at derivation.
   */
  readonly baseline: string;
  /** Row-level refusals — boundaries of the construct rather than of one member. */
  readonly refusals: readonly ProfileRefusal[];
}

/**
 * A roster member with no active profile row, recorded as data with its reason
 * (— accounting, not containment). This includes members outside the comparison
 * universe and members explicitly quarantined from serving. Being absent from
 * both `PROFILE` and this map is what makes a new declaration kind fail closed.
 */
export interface ProfileExclusion {
  readonly construct: string;
  /** Every exclusion accounts for at least one exact roster member. */
  readonly rosterOrigin: readonly ProfileRosterOrigin[];
  readonly reason: string;
}
