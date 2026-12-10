#!/usr/bin/env node
/**
 * lint-profile-registry.mjs — validate the profile registry `packages/authoring-surface/src/registry/profile.ts`.
 *
 * The registry owns judgment. This lint executes every witness through project derivation
 * (`deriveProject`, normalization included): each member witness and each row's baseline must
 * admit, and each refusal source must refuse with its pinned code and a message ending in its
 * pinned reason. It also refuses a row that appears to carry a claim it does not carry: a blank
 * judgment field, an `exact` row that does not declare its absence of divergence, a member with no
 * admitting witness or no discriminating pin, a label spelling a name its pin never carried, a
 * refusal/authority contradiction, a roster member nobody accounts for, and a refusal code the
 * diagnostic registry does not serve.
 *
 *   node scripts/lint-profile-registry.mjs     # exit 1 on any defect
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(scriptDir);
const PROFILE_SOURCE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "registry",
  "profile.ts",
);
const DIAGNOSTICS_SOURCE = path.join(
  repoRoot,
  "packages",
  "authoring-surface",
  "src",
  "registry",
  "diagnostics.ts",
);

// Roster accounting reads the package INDEX exports, not private source declarations. `tsImport`
// supplies the repo's TypeScript/extensionless resolution.
const [nfSchemaIndex, nfIndex] = await Promise.all([
  tsImport(path.join(repoRoot, "packages", "nf-core", "src", "index.ts"), import.meta.url),
  tsImport(path.join(repoRoot, "packages", "nf-transform", "src", "index.ts"), import.meta.url),
]);
const DERIVE_SOURCE = path.join(repoRoot, "packages", "authoring", "src", "project-derive.ts");

/** Every roster the registry must account for, keyed by its exported symbol name. */
export const PROFILE_ROSTERS = Object.freeze({
  AUTHORED_DECLARATION_KINDS: nfSchemaIndex.AUTHORED_DECLARATION_KINDS,
  ACTION_DECL_KINDS: nfSchemaIndex.ACTION_DECL_KINDS,
  QUERY_DECL_KINDS: nfSchemaIndex.QUERY_DECL_KINDS,
  SERVER_OPERATION_DECLARATION_KINDS: nfSchemaIndex.SERVER_OPERATION_DECLARATION_KINDS,
  SERVER_QUERY_DECLARATION_KINDS: nfSchemaIndex.SERVER_QUERY_DECLARATION_KINDS,
});

/**
 * Whether normalization decides a construct's member list. `invocation` is the construct where it
 * does; `signal` admits even an invented member at normalization. Coupled to the refusal list below.
 */
const NORMALIZATION_MEMBER_AUTHORITIES = new Set(["full", "partial", "none"]);

/** What an `exact` row's `documentedDivergence` must open with: identity is asserted, not implied. */
const DECLARES_NO_DIVERGENCE = /^\s*(none|no divergence)\b/i;

const CLASSIFICATIONS = new Set(["exact", "strengthened", "adapted", "divergent", "unsupported"]);

/** The judgment fields every row carries as non-blank text. */
const TEXT_FIELDS = [
  "owner",
  "comparisonTarget",
  "comparisonVersion",
  "observableObligations",
  "documentedDivergence",
  "ejectMapping",
];

/**
 * Whitespace and Unicode format characters (category Cf — zero-width space and friends) both
 * render as nothing. A check that only tests `=== ""` accepts a value that looks filled in a diff
 * and is empty to every reader.
 */
function hasNoContent(value) {
  return typeof value !== "string" || value.replace(/\p{Cf}/gu, "").trim() === "";
}

/**
 * A pin reduced to the characters that carry meaning for the bare-name comparison. Quotes are
 * stripped: `exercises: "\"onTap\""` still matches `"props":{"value":"onTap"}` in the admitted IR,
 * so a quoted bare name re-opens the hole the rule closes.
 */
function bareNameOf(value) {
  return value.replace(/["'`]/g, "").trim();
}

/**
 * The registry's one notation for "a name the author supplies". A span written `<like this>`
 * carries no claim, so it is removed before a member label is compared against its pin.
 */
const PLACEHOLDER_SPAN = /<[^<>]*>/g;

/**
 * The slots a `<…>` span may name — a closed list. The interior of a placeholder is rendered to
 * the product agent verbatim, so an undeclared slot is an unchecked spelling: `create.<run>(...)`
 * would teach a retired spelling. A slot names something the AUTHOR supplies; phrases are
 * preferred wherever a reader could mistake the slot for an API name.
 */
export const PLACEHOLDER_SLOTS = new Set([
  "Name",
  "args",
  "name",
  "fn",
  "Event",
  "v",
  "your query const",
  "your condition",
  "bare server-function binding",
  "inline typed async arrow",
]);

/**
 * The name-shaped tokens of a member label. `\p{L}\p{N}`, not `[A-Za-z0-9]`: a label spelled with
 * a look-alike letter (`rսn(...)`) would otherwise yield no token and pass unchecked.
 */
const IDENTIFIER_TOKEN = /[\p{L}\p{N}_$]+/gu;

/** Where a `<…>` span stood, so a token's adjacency to one is still readable. */
const PLACEHOLDER_MARK = "\u0000";

/**
 * Does `pin` contain `token` as a whole word? `openLeft` / `openRight` relax that on the side where
 * the token sat directly against a `<…>` placeholder: `on<Event>={…}` is a name fragment, and the
 * pin can only carry one event (`onTap={archiveAll}`). Written by hand rather than with `\b`
 * because an identifier may end in `$`, which is not a word character.
 */
function pinCarriesToken(pin, token, openLeft = false, openRight = false) {
  const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}_$]/u.test(c);
  for (let from = 0; ;) {
    const at = pin.indexOf(token, from);
    if (at === -1) return false;
    const leftOk = openLeft || !isWordChar(pin[at - 1]);
    const rightOk = openRight || !isWordChar(pin[at + token.length]);
    if (leftOk && rightOk) return true;
    from = at + 1;
  }
}

const slotList = () => [...PLACEHOLDER_SLOTS].map((s) => `\`<${s}>\``).join(", ");

/** The defects of one member, as messages. */
function memberProblems(construct, member) {
  const problems = [];
  if (member.witnesses.length === 0) {
    problems.push(
      `${construct}: member "${member.member}" has no admitting witness — ` +
        "an example exercising another member can never prove it",
    );
  }
  // An empty module admits at normalization with zero statements, so it proves nothing.
  for (const [index, witness] of member.witnesses.entries()) {
    if (witness.trim() === "") {
      problems.push(
        `${construct}: member "${member.member}" witness ${index} is empty — ` +
          "an empty module admits at normalization and proves nothing",
      );
    }
  }
  // Without a pin the executor cannot tell whether a witness is ABOUT its member: two members'
  // witnesses could be swapped and both stay green.
  if (hasNoContent(member.exercises)) {
    problems.push(
      `${construct}: member "${member.member}" declares no \`exercises\` pin — ` +
        "nothing would tie its witnesses to the member they are filed under",
    );
    return problems;
  }
  // A pin that is only the member's own name proves that the NAME appears somewhere in the
  // admitted IR — as a variable, or as another prop's string value — not that the member was
  // exercised. Pin the structure the gate parsed instead (`"event":"onTap"`).
  if (bareNameOf(member.exercises) === bareNameOf(member.member)) {
    problems.push(
      `${construct}: member "${member.member}" pins its own bare name. That proves the ` +
        `name appears somewhere in the admitted IR — a variable called "${member.member}", or ` +
        `another prop whose string value is "${member.member}", both satisfy it. Pin the shape ` +
        `the gate actually parsed (e.g. \`"event":"${member.member}"\`) instead`,
    );
  }
  // Guidance renders the LABEL; the witness proved the PIN. Every identifier a label spells
  // outside a declared `<…>` slot must appear, as a whole word, in the executed pin — otherwise a
  // member relabelled to a retired spelling would be taught with every check green.
  for (const span of member.member.matchAll(PLACEHOLDER_SPAN)) {
    const slot = span[0].slice(1, -1).replace(/\/$/, "").trim();
    if (PLACEHOLDER_SLOTS.has(slot)) continue;
    problems.push(
      `${construct}: member "${member.member}" uses the placeholder \`<${slot}>\`, which is ` +
        `not one of this registry's slots (${slotList()}). A placeholder is rendered to the ` +
        "author verbatim, so an undeclared one is an unchecked spelling — name a slot the " +
        "author fills, or add this one to PLACEHOLDER_SLOTS",
    );
  }
  const masked = member.member.replace(PLACEHOLDER_SPAN, PLACEHOLDER_MARK);
  for (const found of masked.matchAll(IDENTIFIER_TOKEN)) {
    const token = found[0];
    const openLeft = masked[found.index - 1] === PLACEHOLDER_MARK;
    const openRight = masked[found.index + token.length] === PLACEHOLDER_MARK;
    if (pinCarriesToken(member.exercises, token, openLeft, openRight)) continue;
    problems.push(
      `${construct}: member "${member.member}" spells \`${token}\`, which its executed pin ` +
        `${JSON.stringify(member.exercises)} does not carry. Guidance renders the LABEL, so an ` +
        `author reads \`${token}\` as something they may write while the witness proved ` +
        "something else. Pin a spelling that carries it — or, if it stands for something the " +
        `author supplies, use one of this registry's declared slots (${slotList()}). Wrapping ` +
        `\`${token}\` itself in angle brackets is not a repair: the interior is rendered to the author too`,
    );
  }
  return problems;
}

/** Every row and exclusion defect, as messages. Pure over the registry data. */
export function profileRowProblems(profile, outOfUniverse = {}) {
  const problems = [];
  const rows = Object.entries(profile);
  if (rows.length === 0) problems.push("the profile registry has no rows");
  for (const [key, exclusion] of Object.entries(outOfUniverse)) {
    if (exclusion.construct !== key)
      problems.push(`exclusion key "${key}" names construct "${exclusion.construct}"`);
    if (hasNoContent(exclusion.reason)) problems.push(`exclusion \`${key}\` states no reason`);
    if (Object.hasOwn(profile, key)) problems.push(`\`${key}\` is both a row and an exclusion`);
  }
  for (const [key, row] of rows) {
    const construct = row.construct;
    if (construct !== key) problems.push(`row key "${key}" names construct "${construct}"`);
    for (const name of TEXT_FIELDS) {
      if (hasNoContent(row[name])) {
        problems.push(
          `${construct}: required field "${name}" is empty — it reads downstream as a judgment ` +
            "that was made; it was not",
        );
      }
    }
    if (!CLASSIFICATIONS.has(row.classification)) {
      problems.push(
        `${construct}: classification "${row.classification}" is not one of ${[...CLASSIFICATIONS].join(" | ")}`,
      );
    }
    // `exact` must be CLAIMED in the field that would otherwise refute it.
    if (
      row.classification === "exact" &&
      !DECLARES_NO_DIVERGENCE.test(row.documentedDivergence ?? "")
    ) {
      problems.push(
        `${construct}: classification "exact" requires documentedDivergence to open by ` +
          `declaring there is none ("None — …"). It currently opens with ` +
          `"${String(row.documentedDivergence).slice(0, 60)}…", which reads as a divergence — and a ` +
          "construct that diverges from its comparison target is adapted/strengthened/divergent, not exact",
      );
    }
    const authority = row.normalizationMemberAuthority;
    if (!NORMALIZATION_MEMBER_AUTHORITIES.has(authority)) {
      problems.push(
        `${construct}: normalizationMemberAuthority "${authority}" is not one of ${[...NORMALIZATION_MEMBER_AUTHORITIES].join(" | ")}`,
      );
    }
    if (row.authoredMembers.length === 0)
      problems.push(`${construct}: no authored members declared`);
    // The negative control: without it a single-member row's pin is unconstrained.
    if (hasNoContent(row.baseline)) {
      problems.push(
        `${construct}: the baseline module is empty — an empty module admits at normalization with zero ` +
          "statements, so no pin could ever match it and the control is vacuous",
      );
    }
    // `none` beside a refusal contradicts itself; `full`/`partial` with no refusal is a claim
    // about the gate the row never witnesses.
    if (authority === "none" && row.refusals.length > 0) {
      problems.push(
        `${construct}: normalizationMemberAuthority is "none" but the row carries ${row.refusals.length} ` +
          "refusal witness(es) — if normalization refuses a spelling for this construct then it does draw a " +
          "boundary, and the field is wrong",
      );
    }
    if (authority !== "none" && row.refusals.length === 0) {
      problems.push(
        `${construct}: normalizationMemberAuthority is "${authority}" but the row witnesses no refusal — ` +
          'the claim that normalization rules a spelling out is unproven. Witness one, or state "none"',
      );
    }
    const members = new Set();
    for (const member of row.authoredMembers) {
      if (members.has(member.member))
        problems.push(`${construct}: member "${member.member}" declared twice`);
      members.add(member.member);
      problems.push(...memberProblems(construct, member));
    }
    for (const refusal of row.refusals) {
      if (refusal.member !== null && !members.has(refusal.member)) {
        problems.push(
          `${construct}: a ${refusal.code} refusal names undeclared member "${refusal.member}"`,
        );
      }
      if (hasNoContent(refusal.reason))
        problems.push(`${construct}: a ${refusal.code} refusal pins no reason`);
      if (hasNoContent(refusal.source))
        problems.push(`${construct}: a ${refusal.code} refusal has no source module`);
    }
  }
  return problems;
}

const rosterKey = (roster, member) => JSON.stringify([roster, member]);

/** Registry claims and declared expansions account for every roster member exactly once. */
export function rosterAccountingProblems({ rows, exclusions, expansions }, rosters) {
  const errors = [];
  const declared = new Map();
  for (const [roster, members] of Object.entries(rosters)) {
    if (!Array.isArray(members)) {
      errors.push(`declared roster \`${roster}\` is not an exported array`);
      continue;
    }
    const memberSet = new Set();
    for (const member of members) {
      if (memberSet.has(member))
        errors.push(`declared roster \`${roster}\` repeats member \`${member}\``);
      memberSet.add(member);
    }
    declared.set(roster, memberSet);
  }

  const claims = new Map();
  const addClaim = (claim, owner) => {
    const members = declared.get(claim.roster);
    if (members === undefined) {
      errors.push(`${owner} claims undeclared roster \`${claim.roster}\``);
      return;
    }
    if (!members.has(claim.member)) {
      errors.push(
        `${owner} claims \`${claim.roster}\` member \`${claim.member}\`, which is not in that roster`,
      );
      return;
    }
    const key = rosterKey(claim.roster, claim.member);
    claims.set(key, [...(claims.get(key) ?? []), owner]);
  };

  for (const row of rows) {
    if (row.rosterOrigin !== null)
      for (const origin of row.rosterOrigin) addClaim(origin, `row \`${row.construct}\``);
  }
  for (const exclusion of exclusions) {
    if (!Array.isArray(exclusion.rosterOrigin) || exclusion.rosterOrigin.length === 0) {
      errors.push(`exclusion \`${exclusion.construct}\` claims no roster member`);
      continue;
    }
    for (const origin of exclusion.rosterOrigin)
      addClaim(origin, `exclusion \`${exclusion.construct}\``);
  }

  const expansionEdges = new Map();
  for (const expansion of expansions) {
    const targetMembers = declared.get(expansion.expandsTo);
    if (targetMembers === undefined) {
      errors.push(
        `expansion \`${expansion.roster}\`/\`${expansion.member}\` names undeclared target roster ` +
          `\`${expansion.expandsTo}\``,
      );
    } else if (targetMembers.size === 0) {
      errors.push(
        `expansion \`${expansion.roster}\`/\`${expansion.member}\` targets empty roster ` +
          `\`${expansion.expandsTo}\`; an expansion must be satisfied by at least one target member`,
      );
    }
    addClaim(expansion, `expansion to \`${expansion.expandsTo}\``);
    expansionEdges.set(expansion.roster, [
      ...(expansionEdges.get(expansion.roster) ?? []),
      expansion.expandsTo,
    ]);
  }

  const visiting = new Set();
  const visited = new Set();
  const trail = [];
  const visit = (roster) => {
    if (visiting.has(roster)) {
      const start = trail.indexOf(roster);
      errors.push(`roster expansion cycle: ${[...trail.slice(start), roster].join(" -> ")}`);
      return;
    }
    if (visited.has(roster)) return;
    visiting.add(roster);
    trail.push(roster);
    for (const target of expansionEdges.get(roster) ?? []) if (declared.has(target)) visit(target);
    trail.pop();
    visiting.delete(roster);
    visited.add(roster);
  };
  for (const roster of declared.keys()) visit(roster);

  for (const [roster, members] of declared) {
    for (const member of members) {
      const owners = claims.get(rosterKey(roster, member)) ?? [];
      if (owners.length === 0) {
        errors.push(`\`${roster}\` member \`${member}\` is unclaimed`);
      } else if (owners.length > 1) {
        errors.push(
          `\`${roster}\` member \`${member}\` is claimed ${owners.length} times: ${owners.join(", ")}`,
        );
      }
    }
  }
  return errors;
}

/** Every refusal must name a live code of the diagnostic registry. */
export function refusalCodeProblems(profile, codes) {
  const problems = [];
  for (const row of Object.values(profile)) {
    for (const refusal of row.refusals) {
      if (!codes.has(refusal.code)) {
        problems.push(
          `${row.construct}: refuses with ${refusal.code}, which is not a diagnostic registry code`,
        );
      }
    }
  }
  return problems;
}

/**
 * A refusal message reduced to the text a reason pins: the leading `KST_NAME: ` code and the trailing
 * ` (candidate <path>:<line>:<column>)` locator are the envelope, not the reason.
 */
function refusalText(message) {
  return message.replace(/^KST_[A-Z0-9_]+: /u, "").replace(/ \(candidate [^)]*\)$/u, "");
}

/**
 * Execute every witness. `derive` takes a `// file:` envelope and resolves to
 * `{ admitted: true }` or `{ admitted: false, code, message }`.
 */
export async function witnessProblems(profile, derive) {
  const problems = [];
  const describe = (outcome) =>
    outcome.admitted
      ? "admits"
      : `refuses ${outcome.code}: ${JSON.stringify(refusalText(outcome.message))}`;
  for (const row of Object.values(profile)) {
    const admitting = [
      ...row.authoredMembers.flatMap((member) =>
        member.witnesses.map((source, index) => ({
          label: `member "${member.member}" witness ${index}`,
          source,
        })),
      ),
      { label: "baseline", source: row.baseline },
    ];
    for (const { label, source } of admitting) {
      const outcome = await derive(source);
      if (!outcome.admitted)
        problems.push(`${row.construct}: ${label} must admit but ${describe(outcome)}`);
    }
    for (const [index, refusal] of row.refusals.entries()) {
      const outcome = await derive(refusal.source);
      if (
        !outcome.admitted &&
        outcome.code === refusal.code &&
        refusalText(outcome.message).endsWith(refusal.reason)
      )
        continue;
      problems.push(
        `${row.construct}: refusal ${index} pins ${refusal.code} ${JSON.stringify(refusal.reason)} but its source ${describe(outcome)}`,
      );
    }
  }
  return problems;
}

let derivation;
/** Derive one `// file:` envelope; a coded refusal is an outcome, any other throw is a lint fault. */
async function deriveWitness(source) {
  const { deriveProject } = await (derivation ??= tsImport(DERIVE_SOURCE, import.meta.url));
  try {
    await deriveProject(nfIndex.splitFileEnvelope(source));
    return { admitted: true };
  } catch (error) {
    if (typeof error?.code === "string" && /^KST_[A-Z0-9_]+$/u.test(error.code)) {
      return { admitted: false, code: error.code, message: String(error.message) };
    }
    throw error;
  }
}

/** Load both registries and run every check. */
export async function profileLintProblems() {
  const [{ PROFILE, OUT_OF_UNIVERSE, ROSTER_EXPANSIONS }, { DIAGNOSTICS }] = await Promise.all([
    tsImport(PROFILE_SOURCE, import.meta.url),
    tsImport(DIAGNOSTICS_SOURCE, import.meta.url),
  ]);
  const codes = new Set(Object.keys(DIAGNOSTICS));
  return {
    rows: Object.keys(PROFILE).length,
    exclusions: Object.keys(OUT_OF_UNIVERSE).length,
    problems: [
      ...profileRowProblems(PROFILE, OUT_OF_UNIVERSE),
      ...rosterAccountingProblems(
        {
          rows: Object.values(PROFILE),
          exclusions: Object.values(OUT_OF_UNIVERSE),
          expansions: ROSTER_EXPANSIONS,
        },
        PROFILE_ROSTERS,
      ),
      ...refusalCodeProblems(PROFILE, codes),
      ...(await witnessProblems(PROFILE, deriveWitness)),
    ],
  };
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const { rows, exclusions, problems } = await profileLintProblems();
  if (problems.length > 0) {
    for (const problem of problems) console.error(`  FAIL  ${problem}`);
    console.error(
      `lint-profile-registry: ${problems.length} defect(s) in ${path.relative(repoRoot, PROFILE_SOURCE)}`,
    );
    process.exitCode = 1;
  } else {
    console.log(`lint-profile-registry: ${rows} rows, ${exclusions} exclusions consistent`);
  }
}
