/**
 * Runtime serving boundary: the one `src/` module that reads the generated
 * corpus. Projects an unfiltered corpus against one `FeatureFlags`.
 * No `process.env`; {@link projectionFor}(undefined) is closed. Compose
 * eagerly from one `sections` array; edit the topic text in place — do not
 * rebuild from intro+join. Every failure is a coded {@link ServingProjectionError}.
 */
import {
  FEATURE_FLAG_DOMAINS,
  resolveFeatureFlags,
  type FeatureFlags,
} from "@karst/app-host/feature-flags";
import {
  unknownSectionDiagnostic,
  unknownTopicDiagnostic,
  type WireDiagnostic,
} from "./diagnostics";
import type { DiagnosticGuideRowV1 } from "./diagnostic-guide";
import { BASE_AUTHORING_MANIFEST } from "./base-authoring-manifest";
import { REGISTRY, type RegistryEntry } from "./registry/diagnostics";
import { INSTRUCTION_SET_GUIDANCE } from "./guidance.gen";
import type { CapabilityRequirement, GuidanceSection, GuidanceSet } from "./guidance.gen";

export type { GuidanceSet } from "./guidance.gen";

/** The default instruction set's guidance: the corpus as authored. */
export const DEFAULT_GUIDANCE_SET: GuidanceSet = INSTRUCTION_SET_GUIDANCE.default!;

/**
 * The generated guidance of registered instruction set `id`. Every compiled instruction set has
 * one (`scripts/gen-guidance.mjs`), so a missing one is a stale `guidance.gen.ts` and throws.
 */
export function registeredGuidanceSet(id: string): GuidanceSet {
  const guidance = own(INSTRUCTION_SET_GUIDANCE, id);
  if (guidance === undefined)
    throw new TypeError(
      `instruction set "${id}" has no generated guidance; run node scripts/gen-guidance.mjs`,
    );
  return guidance;
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * Every way composing or serving a projection can refuse. A closed roster, in the
 * shape `CHECKPOINT_JOURNAL_FAILURES` established: the code is the stable
 * identity a caller dispatches on, the message carries the detail.
 *
 * All of them share one shape — the boundary was asked to decide something it
 * cannot decide correctly, and the alternatives are to teach an artifact a
 * deployment cannot serve, or to withhold one it can. Both are wrong quietly, so
 * the boundary refuses loudly instead.
 */
export const SERVING_PROJECTION_FAILURES = [
  /** A configuration field carries a value outside its published domain. */
  "deployment-field-out-of-domain",
  /** Reading a configuration field threw — a getter, or a hostile `Proxy`. */
  "deployment-field-unreadable",
  /** A requirement names a deployment field that does not exist. */
  "requirement-field-unknown",
  /** A requirement compares a field against a value outside its domain. */
  "requirement-value-out-of-domain",
  /** A requirement node is not a member of the closed requirement grammar. */
  "requirement-malformed",
  /** A withheld passage survived removal and would have been taught. */
  "withheld-passage-survived",
  /** `RegistryEntry.requires` and `SERVING_CONTRACT.codes` disagree about a code. */
  "code-requirement-disagrees",
] as const;

export type ServingProjectionFailure = (typeof SERVING_PROJECTION_FAILURES)[number];

/** A coded refusal from the serving boundary. Never thrown for a legal posture. */
export class ServingProjectionError extends Error {
  readonly failure: ServingProjectionFailure;
  constructor(failure: ServingProjectionFailure, detail: string) {
    super(`serving-projection: ${failure}: ${detail}`);
    this.name = "ServingProjectionError";
    this.failure = failure;
  }
}

function refuse(failure: ServingProjectionFailure, detail: string): never {
  throw new ServingProjectionError(failure, detail);
}

// ---------------------------------------------------------------------------
// Requirement evaluation
// ---------------------------------------------------------------------------

/**
 * An own-property read of a generated record, keyed by data.
 *
 * `SERVING_CONTRACT`'s maps are plain objects and their keys come from the corpus
 * — a `## constructor` heading would otherwise resolve to `Object.prototype`'s
 * member and be evaluated as a requirement, which is a `TypeError` at the walk
 * rather than a coded refusal. `serveGuidance` reads the corpus this way and there is a conformance test for it; this is the same rule applied
 * to the contract beside it.
 */
function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Render any value for a refusal message, without ever throwing.
 *
 * `JSON.stringify` is not a total function: it throws on a `bigint`, on a
 * circular object and on a `toJSON` that throws — and every one of those is a
 * value a host can hand this boundary. A `TypeError` raised while BUILDING a
 * coded refusal is a bare throw on the one path that exists to avoid bare throws,
 * and `?? String(value)` does not help because the throw happens first. It also
 * lies quietly in the ordinary case: `JSON.stringify(NaN)` is `"null"`, so a
 * refusal about `NaN` used to report `null`.
 */
function describeValue(value: unknown): string {
  switch (typeof value) {
    case "bigint":
      return `${value}n`;
    case "symbol":
      return value.toString();
    case "function":
      return "a function";
    case "number":
      // `String` is honest about NaN and ±Infinity where `JSON.stringify` is not.
      return String(value);
    case "string":
      return JSON.stringify(value);
    case "boolean":
    case "undefined":
      return String(value);
    default: {
      if (value === null) return "null";
      try {
        return JSON.stringify(value) ?? "an unprintable value";
      } catch {
        return "an unprintable value";
      }
    }
  }
}

const CATALOG_TOPIC = "catalog";

/** The configuration fields a requirement may name, with their legal values —
 *  `@karst/app-host/feature-flags`' own published vocabulary, never a second list. */
const FIELD_DOMAINS = FEATURE_FLAG_DOMAINS as unknown as Readonly<
  Record<string, readonly unknown[]>
>;

/** The requirement grammar's closed vocabulary, for the refusal message. */
const REQUIREMENT_KINDS = ["flag", "equals", "not", "and", "or"] as const;

/**
 * Refuse a requirement this boundary cannot evaluate honestly, at every node.
 *
 * TOTAL, AND NOT SHORT-CIRCUITED. An unknown field inside the second operand of
 * an `and` whose first operand is already false would never be reached by a
 * short-circuiting evaluator — the artifact would be withheld, correctly by
 * accident, and the broken requirement would sit undetected until the day the
 * first operand turned true. So validation walks the WHOLE tree, once, at
 * composition; evaluation afterwards may short-circuit freely.
 *
 * IT VALIDATES THE SHAPE AS WELL AS THE VOCABULARY, and the reason is the
 * DIRECTION each malformed shape fails in rather than any live escape — the
 * generator cannot emit these today. An empty `and` is vacuously TRUE, which
 * SERVES a withheld artifact; a `kind` outside the union used to fall through to
 * an `or` evaluation, which serves whenever any operand holds; a missing operand
 * list was a bare `TypeError` at the walk. A boundary whose unhandled cases fail
 * open is the wrong boundary to have, whoever can reach it. The kind space is a
 * closed union, so making the switch exhaustive is a normalization of a finite
 * grammar and not an enumeration of spellings.
 */
function validateRequirement(requirement: CapabilityRequirement, where: string): void {
  const node = requirement as unknown;
  if (
    node === null ||
    typeof node !== "object" ||
    typeof (node as { kind?: unknown }).kind !== "string"
  ) {
    refuse(
      "requirement-malformed",
      `${where} carries ${describeValue(node)} where a requirement node ` +
        "belongs. A projection contract that cannot be read cannot be evaluated, and " +
        "guessing either way teaches or withholds an artifact on no evidence",
    );
  }
  switch (requirement.kind) {
    case "flag":
    case "equals": {
      const domain = own(FIELD_DOMAINS, requirement.field);
      if (domain === undefined) {
        refuse(
          "requirement-field-unknown",
          `${where} requires \`${requirement.field}\`, which is not a deployment ` +
            `configuration field (${Object.keys(FIELD_DOMAINS).join(", ")}). It would ` +
            "evaluate false at every posture, so the artifact would be withheld from " +
            "every deployment and nothing would say why",
        );
      }
      if (requirement.kind === "equals" && !domain.includes(requirement.value)) {
        refuse(
          "requirement-value-out-of-domain",
          `${where} compares \`${requirement.field}\` against ${describeValue(requirement.value)}, ` +
            `which is outside its domain [${domain.map(describeValue).join(", ")}] — ` +
            "an always-false predicate, which is silent withholding",
        );
      }
      if (requirement.kind === "flag" && !domain.includes(true)) {
        refuse(
          "requirement-value-out-of-domain",
          `${where} reads \`${requirement.field}\` as a flag, but its domain is ` +
            `[${domain.map(describeValue).join(", ")}] and never holds \`true\``,
        );
      }
      return;
    }
    case "not":
      // A missing or null operand recurses into the node guard above, which is
      // where every unreadable node refuses.
      validateRequirement(requirement.operand, where);
      return;
    case "and":
    case "or": {
      const operands = (requirement as { operands?: unknown }).operands;
      if (!Array.isArray(operands) || operands.length === 0) {
        refuse(
          "requirement-malformed",
          `${where}'s \`${requirement.kind}\` has ` +
            `${Array.isArray(operands) ? "no operands" : "no operand list"}. An empty \`and\` ` +
            "is vacuously TRUE and would serve a withheld artifact; an empty `or` is vacuously " +
            "false and would withhold a served one. Neither is a thing a projection contract " +
            "can mean, so neither is guessed",
        );
      }
      for (const operand of requirement.operands) validateRequirement(operand, where);
      return;
    }
    default:
      refuse(
        "requirement-malformed",
        `${where} is a \`${String((requirement as { kind?: unknown }).kind)}\` requirement, ` +
          `which is outside the closed grammar [${REQUIREMENT_KINDS.join(", ")}]. Falling ` +
          "through to any of them would decide servability on a node nobody wrote",
      );
  }
}

/**
 * Evaluate a validated requirement against a resolved configuration.
 *
 * EXHAUSTIVE, with no default arm. `or` has its own case now; the `default` used
 * to catch it, which meant every unknown `kind` was evaluated AS an `or` — the
 * most permissive operator in the grammar. {@link validateRequirement} has
 * already refused anything that reaches here malformed, so the final arm is an
 * invariant break rather than a live path; it refuses instead of returning a
 * boolean, because a boolean here is a servability decision on a node nobody
 * wrote.
 */
function holds(requirement: CapabilityRequirement, config: FeatureFlags): boolean {
  const read = (field: string): unknown => (config as unknown as Record<string, unknown>)[field];
  switch (requirement.kind) {
    case "flag":
      return read(requirement.field) === true;
    case "equals":
      return read(requirement.field) === requirement.value;
    case "not":
      return !holds(requirement.operand, config);
    case "and":
      return requirement.operands.every((operand) => holds(operand, config));
    case "or":
      return requirement.operands.some((operand) => holds(operand, config));
    default: {
      const unreachable: never = requirement;
      return refuse(
        "requirement-malformed",
        `${describeValue(unreachable)} reached evaluation unvalidated — validateRequirement ` +
          "runs on every node before any posture is asked, so this is an invariant break",
      );
    }
  }
}

// ---------------------------------------------------------------------------
// The projection
// ---------------------------------------------------------------------------

/** One served topic: the recomposed text plus the sections that survived. */
interface ServedTopic {
  readonly text: string;
  readonly sections: readonly GuidanceSection[];
}

/**
 * What one deployment is taught: the served corpus and the served diagnostic
 * registry, composed together from one posture so the two renderers cannot drift.
 *
 * `posture` is `undefined` for exactly one value — {@link PRE_CAPABILITY_PROJECTION},
 * the surface that predates this leg. Every projection a caller can compose
 * carries a resolved configuration.
 */
/** Catalog knowledge/membership/policy identity selected onto a serving projection. */
export interface ServedCatalogIdentity {
  readonly knowledgeId: string;
  readonly membershipId: string;
  readonly policyId: string;
}

export interface ServingProjection {
  /** The resolved deployment posture, or `undefined` for the pre-capability surface. */
  readonly posture: FeatureFlags | undefined;
  /** The version of the instruction set guidance it serves (`GuidanceSet.version`). */
  readonly version: string;
  /** Served topics by name. A withheld topic is absent, not empty. */
  readonly topics: ReadonlyMap<string, ServedTopic>;
  /** The served topic names, sorted — the `available` roster a topic miss offers. */
  readonly topicNames: readonly string[];
  /** Served registry rows by code. A withheld row is absent. */
  readonly registry: ReadonlyMap<string, RegistryEntry>;
  /**
   * Selected catalog projection identity. `null` when this surface does not
   * serve catalog retrieval; production project-service always selects one.
   */
  readonly catalog: ServedCatalogIdentity | null;
}

/** Public capability report; blob availability is independent of the database. */
export interface GuidanceDeploymentPosture {
  readonly authEnabled: FeatureFlags["authEnabled"];
  readonly blobStorageEnabled: FeatureFlags["storageEnabled"];
  readonly authSignup: FeatureFlags["authSignup"];
}

export function guidanceDeploymentPosture(config: FeatureFlags): GuidanceDeploymentPosture {
  return Object.freeze({
    authEnabled: config.authEnabled,
    blobStorageEnabled: config.storageEnabled,
    authSignup: config.authSignup,
  });
}

/** A served guidance slice, with the posture it was served under, or a coded miss. */
export type ServedGuidanceSlice =
  | {
      readonly text: string;
      readonly version: string;
      readonly posture?: GuidanceDeploymentPosture;
    }
  | { readonly diagnostic: WireDiagnostic };

/** A served registry row, or the coded miss that stands in for a withheld one. */
export type ServedExplain = RegistryEntry | { readonly diagnostic: WireDiagnostic };

/**
 * The registry fields a protocol boundary may use to validate diagnostic identity.
 * This projection keeps registry data behind this module's single raw-corpus
 * read instead of giving each protocol its own path to `registry/diagnostics`.
 */
export interface RegisteredDiagnosticContract {
  readonly fault: RegistryEntry["fault"];
  readonly repairId: RegistryEntry["repairId"];
}

export function registeredDiagnosticContract(
  code: string,
): RegisteredDiagnosticContract | undefined {
  const entry = own(REGISTRY, code);
  return entry === undefined
    ? undefined
    : Object.freeze({ fault: entry.fault, repairId: entry.repairId });
}

/** A `system` row stops the agent for review unless it is marked `retry` or `notice`. */
export function registryRowStops(row: Pick<RegistryEntry, "fault" | "retry" | "notice">): boolean {
  return row.fault === "system" && row.retry !== true && row.notice !== true;
}

/** The guide fields of a registered code's row, or `undefined` for a code the registry does not hold. */
export function registeredDiagnosticGuide(code: string): DiagnosticGuideRowV1 | undefined {
  const entry = own(REGISTRY, code);
  if (entry === undefined) return undefined;
  return {
    ...(entry.fix === undefined ? {} : { fix: entry.fix }),
    stop: registryRowStops(entry),
    ...(typeof entry.topic === "string" ? { topic: entry.topic } : {}),
  };
}

/** Verify one served explanation row without exposing the raw registry corpus. */
export function matchesRegisteredDiagnosticExplanation(
  requestedCode: string,
  candidate: RegistryEntry,
): boolean {
  const entry = own(REGISTRY, requestedCode);
  return (
    entry !== undefined &&
    candidate.code === requestedCode &&
    candidate.meaning === entry.meaning &&
    candidate.fault === entry.fault &&
    candidate.repairId === entry.repairId &&
    candidate.fix === entry.fix &&
    candidate.retry === entry.retry &&
    candidate.notice === entry.notice &&
    candidate.requires === entry.requires &&
    Object.hasOwn(candidate, "topic") === Object.hasOwn(entry, "topic") &&
    candidate.topic === entry.topic
  );
}

/** The registered codes this exact serving projection withholds, sorted. */
export function unservedRegisteredDiagnosticCodes(
  projection: ServingProjection,
): readonly string[] {
  return Object.freeze(
    Object.keys(REGISTRY)
      .filter((code) => !projection.registry.has(code))
      .sort(),
  );
}

/**
 * THE ONE READER of a caller's configuration object.
 *
 * Every known field is read exactly once, through ordinary property access — the
 * same access `resolveFeatureFlags` would have made, so a value on a
 * prototype is seen here rather than slipping past a check that only looked at
 * own properties. The result is a null-prototype snapshot holding only the fields
 * the caller actually stated, and it is the ONLY value anything downstream sees.
 *
 * Consequences, all of them deliberate:
 *
 *   · a getter is invoked once, so the value checked is the value used;
 *   · a field whose value is `undefined` is absence, exactly as omitting it is;
 *   · an explicit `null` survives into the snapshot, so the domain check refuses
 *     it instead of `??` quietly replacing it with a default;
 *   · keys outside the deployment vocabulary are dropped rather than refused —
 *     a host may carry its own fields, and they cannot change what is served;
 *   · a frozen object, a class instance and a plain literal all read alike,
 *     because nothing here inspects the shape of what it was handed;
 *   · a read that THROWS is a coded refusal, not the host's exception escaping.
 *     The message path was made total before the read path was, and an asymmetry
 *     like that is what gets found later.
 *
 * IT WALKS THE PROTOTYPE CHAIN, AND THAT IS A DECISION, NOT AN ACCIDENT. Ordinary
 * property access is what `resolveFeatureFlags` has always done, so reading
 * the same way is what makes "one reader" true rather than merely tidy. The
 * alternative was measured: an own-properties-only read takes
 * `Object.create({authEnabled: true})` from **55 served headings to 52** — it
 * would silently UNDER-teach a host that put its posture on a prototype, which is
 * the same class of quiet wrong the domain check exists to stop, pointing the
 * other way. Class instances keep their own fields either way, so nothing is
 * bought by narrowing. Chain-walk is the non-narrowing choice; recorded here so
 * the next person to ask does not have to re-derive it.
 */
function suppliedFields(config: FeatureFlags | undefined): Readonly<Record<string, unknown>> {
  const snapshot: Record<string, unknown> = Object.create(null);
  if (config === undefined || config === null) return snapshot;
  const source = config as unknown as Record<string, unknown>;
  for (const field of Object.keys(FIELD_DOMAINS)) {
    let value: unknown;
    try {
      value = source[field];
    } catch (thrown) {
      let detail = "an unprintable error";
      try {
        detail =
          thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : describeValue(thrown);
      } catch {
        // A poisoned error object cannot stop the refusal from being coded.
      }
      refuse(
        "deployment-field-unreadable",
        `reading hostCapabilities.${field} threw (${detail}). A configuration this ` +
          "boundary cannot read is one it cannot check, and serving under a posture " +
          "nobody could state is the failure every other refusal here exists to stop",
      );
    }
    if (value === undefined) continue;
    snapshot[field] = value;
  }
  return snapshot;
}

/**
 * Compose the projection one deployment receives. `undefined` is the **no host
 * capabilities** input and it composes the CLOSED projection — the same one an
 * explicit all-off configuration composes, never a fourth behaviour and never a
 * permissive one.
 *
 * The configuration is resolved before projection — absent is off, which is
 * total. What resolution cannot see is a field whose VALUE is a typo
 * (`authSignup: "Invite"`), which would make an `equals` predicate always false
 * and withhold `InviteMember` from a deployment that meant to serve it; that is
 * why the domain check runs at the one place a host's value enters the boundary.
 *
 * THE HOST'S OBJECT IS READ ONCE, BY ONE READER, and that is a repair rather than
 * a rule. There were briefly two: the domain gate read OWN properties while
 * `resolveFeatureFlags` read through the prototype chain, so a value living
 * only on a prototype was never domain-checked and was then adopted — the very
 * `authSignup: "Invite"` case the gate exists to refuse, reachable by a different
 * route. The lesson is not "check prototypes too": two readers of "what the host
 * supplied" will always be separable by SOME shape, and the next one would be
 * found the same way. So {@link suppliedFields} is the only place a caller's
 * object is touched, and everything downstream — the domain check, resolution,
 * the projection — reads its plain snapshot.
 *
 * Reading once also removes a difference nobody had noticed: a getter that
 * answers differently on successive reads used to be CHECKED with one value and
 * USED with another.
 *
 * `undefined` and omission are absence, because `PartialFeatureFlags` types
 * every field optional and an omitted field is the documented way to say "off".
 * An explicitly supplied `null` is not: it is a host stating a value the
 * requirement vocabulary does not have, and it refuses. A whole-argument `null`
 * (`projectionFor(null as never)`) is treated as omission and composes the CLOSED
 * projection — "the host described no capabilities" is what that argument says,
 * and the answer to it is the same closed surface `undefined` gets.
 */
export function projectionFor(
  config: FeatureFlags | undefined,
  guidance: GuidanceSet = DEFAULT_GUIDANCE_SET,
): ServingProjection {
  const supplied = suppliedFields(config);
  for (const [field, domain] of Object.entries(FIELD_DOMAINS)) {
    const value = own(supplied, field);
    if (value === undefined) continue; // absent: the frozen default fills it
    if (!domain.includes(value)) {
      refuse(
        "deployment-field-out-of-domain",
        `hostCapabilities.${field} is ${describeValue(value)}, outside its ` +
          `domain [${domain.map(describeValue).join(", ")}]. A value the requirement ` +
          "vocabulary does not know silently withholds every artifact that names the field. " +
          "Omit the field to mean off; `null` is not the same statement as omission",
      );
    }
  }
  return compose(resolveFeatureFlags(supplied), guidance);
}

/** Unfiltered guidance and diagnostics for offline inspection. */
export function preCapabilityProjection(): ServingProjection {
  return compose(undefined, DEFAULT_GUIDANCE_SET);
}

/** One more `#` on each Markdown heading line outside a code fence. */
function demoteHeadings(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
      return !fenced && /^#{1,5} /u.test(line) ? `#${line}` : line;
    })
    .join("\n");
}

/**
 * The text an include line (`<!-- include: <topic> ["<Section>"] -->`) pastes from `guidance`:
 * `<guidance topic="<topic>">`, the named section or every section of the topic in order, and
 * `</guidance>`, each on its own line, so the end tag closes the included text. Each section is
 * trimmed, its `## <heading>` line written `### <topic>: <heading>` and every heading inside it one
 * level lower (outside code fences), one blank line from the next. Included text is the same for
 * every posture, so a section or passage the contract gates cannot be included and throws, as do
 * an unknown topic or section. The topic itself may be gated: the include's conditions hold
 * `topic:<topic>` (`scripts/gen-prompt-fragments.mjs`).
 */
export function includedGuidanceV1(guidance: GuidanceSet, topic: string, section?: string): string {
  const served = own(guidance.topics, topic);
  if (served === undefined) throw new TypeError(`include: ${topic} is not a guidance topic`);
  const sections =
    section === undefined
      ? served.sections
      : served.sections.filter((candidate) => candidate.heading === section);
  if (sections.length === 0)
    throw new TypeError(`include: topic ${topic} has no section "${section ?? ""}"`);
  const gatedSections = own(guidance.contract.sections, topic) ?? {};
  const passages = guidance.contract.passages.filter((passage) => passage.topic === topic);
  const body = sections
    .map(({ heading, text }) => {
      if (own(gatedSections, heading) !== undefined)
        throw new TypeError(
          `include: topic ${topic} section "${heading}" is served only to some deployments`,
        );
      if (passages.some((passage) => text.includes(passage.text)))
        throw new TypeError(
          `include: topic ${topic} section "${heading}" holds a passage served only to some deployments`,
        );
      const trimmed = text.trim();
      const newline = trimmed.indexOf("\n");
      const rest = newline === -1 ? "" : demoteHeadings(trimmed.slice(newline));
      return `### ${topic}: ${heading}${rest}`;
    })
    .join("\n\n");
  return `<guidance topic="${topic}">\n${body}\n</guidance>`;
}

/**
 * `projection` serving instruction set guidance `guidance` instead: the same posture, topic
 * roster and catalog. Topics are fixed, so only their text and sections change.
 */
export function withGuidanceSet(
  projection: ServingProjection,
  guidance: GuidanceSet,
): ServingProjection {
  const composed = compose(projection.posture, guidance);
  const topics = new Map(composed.topics);
  const catalog = projection.topics.get(CATALOG_TOPIC);
  if (catalog !== undefined && !topics.has(CATALOG_TOPIC)) topics.set(CATALOG_TOPIC, catalog);
  return {
    ...composed,
    topics,
    topicNames: projection.topicNames,
    catalog: projection.catalog,
  };
}

/**
 * Serve a topic, or one heading-prefixed section of it, through a projection.
 * Section matching is exact-first then by heading prefix, over the
 * FILTERED sections — so a withheld heading misses on the direct section path
 * exactly as it is absent from the whole-text path.
 */
export function serveGuidance(
  topic: string,
  section: string | undefined,
  projection: ServingProjection,
): ServedGuidanceSlice {
  const served = projection.topics.get(topic);
  if (served === undefined) {
    const taughtBy = uniquelyTeachingTopic(topic, projection);
    return {
      diagnostic: unknownTopicDiagnostic(topic, projection.topicNames, taughtBy),
    };
  }
  if (section === undefined) return hit(served.text, projection);
  const match =
    served.sections.find((s) => s.heading === section) ??
    served.sections.find((s) => s.heading.startsWith(section));
  if (match === undefined) {
    const headings = served.sections.map((s) => s.heading).sort();
    return { diagnostic: unknownSectionDiagnostic(section, headings) };
  }
  return hit(match.text, projection);
}

/** A whole topic longer than this reaches an agent as its outline: one such read cost 62 KB. */
const WHOLE_TOPIC_LIMIT_BYTES = 16_384;

/**
 * What an agent's whole-topic read of `topic` answers when the topic is too long to read at once:
 * its opening and the names of its sections. Undefined when the topic is short enough, or has no
 * sections here, as the catalog, whose composed serving answers its `directory` section.
 */
export function guidanceTopicOutlineV1(
  topic: string,
  projection: ServingProjection,
): string | undefined {
  const served = projection.topics.get(topic);
  if (served === undefined || served.sections.length === 0) return undefined;
  const bytes = new TextEncoder().encode(served.text).length;
  if (bytes <= WHOLE_TOPIC_LIMIT_BYTES) return undefined;
  const opening = served.text.slice(0, served.text.indexOf(served.sections[0]!.text)).trimEnd();
  const sections = served.sections.map((section) => `- ${section.heading}`).join("\n");
  return `${opening}\n\nThis topic is ${Math.round(bytes / 1024)} KB, so this is its outline. Read a section with get_guidance {topic, section}:\n\n${sections}`;
}

/** The sole served topic whose body names the missed topic, if there is one. */
function uniquelyTeachingTopic(topic: string, projection: ServingProjection): string | undefined {
  let match: string | undefined;
  for (const [name, served] of projection.topics) {
    if (!served.text.includes(topic)) continue;
    if (match !== undefined) return undefined;
    match = name;
  }
  return match;
}

function hit(text: string, projection: ServingProjection): ServedGuidanceSlice {
  return projection.posture === undefined
    ? { text, version: projection.version }
    : {
        text,
        version: projection.version,
        posture: guidanceDeploymentPosture(projection.posture),
      };
}

/**
 * The catalog contracts this projection TEACHES — the enumerator every other
 * channel derives its own question from: a contract joins the projection,
 * or carries a written exclusion with a proving test.
 *
 * THE ANSWER IS THE COMPOSED CATALOG, NOT A SECOND EVALUATION. The `catalog`
 * topic's surviving sections ARE the served roster: {@link compose} filters them
 * against `SERVING_CONTRACT.sections.catalog`, so the set is exactly what the
 * guidance channel teaches. Re-evaluating the requirements
 * here instead would be the second reader this module exists to not have: the two
 * would agree today and drift the first time either side is edited.
 *
 * AN ENUMERATOR, NOT A PREDICATE, and deliberately so. A caller derives
 * `has(name)` from this in one line; the reverse — a `servesContract(name)`
 * boolean — cannot answer "what IS served", which is what a refusal message and a
 * repair roster both need.
 *
 * PRE-CAPABILITY IS THE WHOLE ROSTER. `preCapabilityProjection()` withholds
 * nothing, so this returns all 58 names and any gate derived from it admits
 * everything. That is no longer any server's default —
 * `ServerOptions.servingProjection` defaults to the session's own posture — and it
 * remains the surface the fluency measurement rig is served, deliberately.
 *
 * NO CATALOG TOPIC MEANS NO CONTRACTS. A projection that does not teach the
 * catalog at all teaches no contract name, so the empty set is the honest answer
 * rather than a missing-data special case, and a gate derived from it refuses
 * rather than admits. Unreachable today — `SERVING_CONTRACT.topics` gates
 * `storage` and nothing else — and stated so the direction is on the record.
 */
export function servedContracts(projection: ServingProjection): ReadonlySet<string> {
  const catalog = projection.topics.get(CATALOG_TOPIC);
  if (catalog === undefined) return new Set<string>();
  const contracts = new Set(catalog.sections.map((section) => section.heading));
  if (projection.posture !== undefined) {
    for (const component of BASE_AUTHORING_MANIFEST.catalogComponents) contracts.add(component);
  }
  return contracts;
}

/** One advertised roster entry: a served topic and what its own text says it is for. */
export interface ServedTopicSummary {
  readonly topic: string;
  /** The tail of the topic's `# <topic> — <purpose>` opening line; absent if it has none. */
  readonly purpose?: string;
}

/**
 * The served roster, each topic carrying the purpose its OWN text states — what
 * the `get_guidance` tool advertises so an agent can pick a topic instead of guessing
 * one (V0.1 evaluation contract, pre-cohort qualification item 3: *"the
 * advertised topic catalog and tool description must match the actual
 * registry"*).
 *
 * THE PURPOSE IS READ, NEVER KEPT. Every topic's text opens
 * `# <topic> — <purpose>`, so the corpus stays the only place that says what a
 * topic is for. A table in this module would be a second source of truth and
 * would drift from the corpus the first time either side was edited — the same
 * defect class as re-evaluating the requirements in {@link servedContracts}.
 *
 * FAIL CLOSED IS "NAME ONLY", NOT "OMIT". A topic whose text does not open in
 * that form still has to be reachable: dropping it would advertise a roster
 * SMALLER than the one served, which is precisely the failure the advertisement
 * exists to remove. It contributes its name and no invented purpose.
 *
 * NOT A HARDCODED POPULATION. What that decision refuses is a
 * count stated where the population is not in view; this reads
 * {@link ServingProjection.topics} itself — the same map {@link serveGuidance}
 * answers from, and the same set its KST_GUIDANCE_TOPIC_NOT_FOUND repair already lists.
 */
export function servedTopicRoster(projection: ServingProjection): readonly ServedTopicSummary[] {
  return projection.topicNames.map((topic) => {
    const text = projection.topics.get(topic)?.text ?? "";
    const heading = text.split("\n").find((line) => line.trim().length > 0) ?? "";
    const separator = heading.indexOf(" — ");
    if (!heading.startsWith("# ") || separator === -1) return { topic };
    const purpose = heading.slice(separator + " — ".length).trim();
    return purpose.length === 0 ? { topic } : { topic, purpose };
  });
}

/**
 * Explain a diagnostic code through the same projection `serveGuidance` reads. A
 * withheld row is the same guidance-topic miss an unknown code takes — the
 * agent gets one repair vocabulary, and a row it is not taught is indistinguishable
 * from a row that does not exist, which is what "not taught" means. A code miss
 * offers no roster: `available` is empty.
 *
 * This changes what the agent is TAUGHT, never what a gate admits.
 */
export function explainForPosture(code: string, projection: ServingProjection): ServedExplain {
  const entry = projection.registry.get(code);
  if (entry !== undefined) return entry;
  return { diagnostic: unknownTopicDiagnostic(code, []) };
}

/**
 * Stamp catalog identity and advertise `catalog` on an existing generated
 * projection. The generated corpus still withholds its obsolete component-contract
 * topic; retrieval is dispatched through the composed guidance surface.
 */
export function withCatalogServing(
  projection: ServingProjection,
  catalog: ServedCatalogIdentity,
  advertisement: {
    readonly purpose: string;
    readonly topicNames: readonly string[];
  },
): ServingProjection {
  const topicNames = Object.freeze([...advertisement.topicNames]);
  const topics = new Map(projection.topics);
  if (!topics.has("catalog")) {
    topics.set("catalog", {
      text: `# catalog — ${advertisement.purpose}`,
      sections: Object.freeze([]),
    });
  }
  return {
    posture: projection.posture,
    version: projection.version,
    topics,
    topicNames,
    registry: projection.registry,
    catalog: Object.freeze({
      knowledgeId: catalog.knowledgeId,
      membershipId: catalog.membershipId,
      policyId: catalog.policyId,
    }),
  };
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

function compose(posture: FeatureFlags | undefined, guidance: GuidanceSet): ServingProjection {
  const { topics: corpus, contract } = guidance;
  /** Whether this posture satisfies a requirement. The pre-capability surface
   *  satisfies every one of them — one code path, not a second serving mode. */
  const serves = (requirement: CapabilityRequirement, where: string): boolean => {
    validateRequirement(requirement, where);
    return posture === undefined || holds(requirement, posture);
  };

  const registry = composeRegistry(serves, contract);

  const topics = new Map<string, ServedTopic>();
  for (const [name, topic] of Object.entries(corpus)) {
    const whole = own(contract.topics, name);
    if (whole !== undefined && !serves(whole, `topic \`${name}\``)) continue;

    const sectionRequirements = own(contract.sections, name) ?? {};
    const withheld: GuidanceSection[] = [];
    let sections: GuidanceSection[] = [];
    for (const section of topic.sections) {
      const requirement = own(sectionRequirements, section.heading);
      if (requirement !== undefined && !serves(requirement, `${name}/${section.heading}`)) {
        withheld.push(section);
        continue;
      }
      sections.push(section);
    }

    const withheldPassages = contract.passages
      .filter((passage) => passage.topic === name)
      .filter((passage, index) => !serves(passage.requires, `${name} passage #${index}`));

    // THE TOPIC'S TEXT IS EDITED, NOT REBUILT FROM ITS SECTIONS. Both would agree
    // over a consistent record — the generator builds the text and the sections
    // from one `lines` array — but they fail differently when the record is not
    // consistent: a rebuild silently drops anything the sections do not cover
    // (content after the last heading, most obviously), while an edit leaves
    // whatever it did not recognise exactly where it was. So there is ONE removal
    // mechanism, a contiguous run of lines, and a withheld section is removed by
    // the same call a withheld passage is. At a posture that withholds nothing
    // this loop does not run and the served text is the record, by identity
    // rather than by a recomposition that happens to come out equal.
    let text = topic.text;
    for (const section of withheld) text = removeLineRun(text, section.text.split("\n"));
    for (const passage of withheldPassages) {
      const lines = passage.text.split("\n");
      text = removeLineRun(text, lines);
      sections = sections.map((s) => ({ heading: s.heading, text: removeLineRun(s.text, lines) }));
    }

    // The invariant, checked rather than argued: nothing this posture withholds
    // may survive in what it is served. Removal is keyed on line runs and on the
    // generated one-line-per-code shape, and both are shapes the corpus could
    // move under; this is what stops a moved shape from teaching a withheld
    // artifact in silence.
    for (const section of withheld) {
      if (text.includes(section.text)) {
        refuse(
          "withheld-passage-survived",
          `topic \`${name}\` still carries the \`${section.heading}\` section this posture ` +
            "withholds. A section is removed by matching its lines exactly, so it survived " +
            "because the topic's text and its section records no longer agree",
        );
      }
    }
    for (const passage of withheldPassages) {
      if (text.includes(passage.text)) {
        refuse(
          "withheld-passage-survived",
          `topic \`${name}\` still carries a passage this posture withholds. The passage is a ` +
            "run of lines and is removed by matching those lines exactly, so it survived " +
            "because the corpus no longer holds them contiguously — regenerate the projection " +
            "contract from the corpus that is actually served",
        );
      }
    }
    topics.set(name, { text, sections });
  }

  return {
    posture,
    version: guidance.version,
    topics,
    topicNames: [...topics.keys()].sort(),
    registry,
    catalog: null,
  };
}

/**
 * The served registry rows.
 *
 * `SERVING_CONTRACT.codes` gates the per-code explanations. Registry requirement
 * text and generated predicates must agree. Every other `REGISTRY` row is served.
 */
function composeRegistry(
  serves: (requirement: CapabilityRequirement, where: string) => boolean,
  contract: GuidanceSet["contract"],
): ReadonlyMap<string, RegistryEntry> {
  const served = new Map<string, RegistryEntry>();
  for (const entry of Object.values(REGISTRY)) {
    const requirement = own(contract.codes, entry.code);
    const spelledInRow = entry.requires !== undefined && entry.requires !== null;
    if ((requirement !== undefined) !== spelledInRow) {
      refuse(
        "code-requirement-disagrees",
        `${entry.code} is ${requirement === undefined ? "ungated" : "gated"} in ` +
          `SERVING_CONTRACT.codes but its registry row ${spelledInRow ? "carries" : "carries no"} ` +
          "`requires` text. `SERVING_CONTRACT.codes` is generated from the registry's `requires`; " +
          "a disagreement means one renderer is reading a fact the other does not have",
      );
    }
    if (requirement !== undefined && !serves(requirement, `code ${entry.code}`)) continue;
    served.set(entry.code, entry);
  }
  return served;
}

/** Validate one sorted, unique roster of registered codes. */
export function isRegisteredDiagnosticUnservedCodeRoster(
  unservedCodes: readonly string[],
): boolean {
  return !unservedCodes.some(
    (code, index) =>
      typeof code !== "string" ||
      own(REGISTRY, code) === undefined ||
      (index > 0 && unservedCodes[index - 1]! >= code),
  );
}

/**
 * Validate a miss against the exact active registered-code projection: the requested code is
 * unknown or withheld, and the miss offers no roster.
 */
export function matchesRegisteredDiagnosticMiss(
  requestedCode: string,
  available: readonly string[],
  unservedCodes: readonly string[],
): boolean {
  return (
    isRegisteredDiagnosticUnservedCodeRoster(unservedCodes) &&
    (own(REGISTRY, requestedCode) === undefined || unservedCodes.includes(requestedCode)) &&
    available.length === 0
  );
}

/** Drop the first contiguous run of `run` from `text`'s lines. Absent = unchanged;
 *  the caller checks the invariant afterwards, because a passage inside a section
 *  that was itself withheld is legitimately absent here. */
function removeLineRun(text: string, run: readonly string[]): string {
  if (run.length === 0) return text;
  const lines = text.split("\n");
  for (let i = 0; i + run.length <= lines.length; i += 1) {
    if (run.every((line, offset) => lines[i + offset] === line)) {
      lines.splice(i, run.length);
      return lines.join("\n");
    }
  }
  return text;
}
