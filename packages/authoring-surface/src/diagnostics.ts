import type { NormalizeError } from "@karst/nf-transform";

import { closestFirstV1 } from "@karst/nf-core/closest-names";

/**
 * Agent-surface and graph-admission diagnostics (docs/specs/diagnostics.md). Scaffold
 * diagnostics remain explainable for historical outcomes; the scaffold generator is removed.
 */

/**
 * Closed code space of `@karst/graph`'s `NormalizeError` — every code the
 * tsx admission lane can catch and surface as a structured refusal. Derived
 * from graph's authoritative type so additions cannot drift here.
 */
export type GraphNormalizeCode = NormalizeError["code"];

/** Codes this surface mints. */
type WireMintCode = "KST_GUIDANCE_TOPIC_NOT_FOUND";

/** Full diagnostic code union on the agent statement surface. */
type WireDiagnosticCode = GraphNormalizeCode | WireMintCode;

/**
 * A wire diagnostic, covering the codes
 * this surface mints and the graph codes the tsx
 * admission lane can emit from `NormalizeError`. Repair metadata is mandatory
 * `fault` is present when the diagnostic originates from a graph
 * `NormalizeError` so consumers can distinguish repair-authored-source (user)
 * from report-system-fault (system); wire-minted diagnostics omit it.
 */
export interface WireDiagnostic {
  readonly code: WireDiagnosticCode;
  readonly message: string;
  /**
   * Typed repair metadata. Optional per the spec's machine shape
   * (`repair?`): statement-lane fidelity refuses carry a
   * deliberate-no-repair marker at the throw site and surface ABSENT repair
   * here (never the internal marker, never a dishonest registry backfill).
   * An honest named repair id for that class is a registry-pass follow-up.
   */
  readonly repair?: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
  /** Graph-lane only: fault axis from `NormalizeError.fault`. */
  readonly fault?: "user" | "system";
  /**
   * Graph-lane optional path attribution when the throw site's repair params
   * carry a string `path` (NormalizeError itself has no path/loc fields).
   */
  readonly path?: string;
}

/**
 * The one mint point — assemble a `WireDiagnostic` from a code, a message, a
 * stable repair id, and the structured repair params. Kept tiny and total so the
 * parser reads as intent (`diag("KST_GUIDANCE_TOPIC_NOT_FOUND", …, "choose-available-topic", {topic, available, taughtBy?})`).
 */
export function diag(
  code: WireMintCode,
  message: string,
  repairId: string,
  params?: Readonly<Record<string, unknown>>,
): WireDiagnostic {
  return {
    code,
    message,
    repair: params === undefined ? { id: repairId } : { id: repairId, params },
  };
}

/**
 * KST_GUIDANCE_TOPIC_NOT_FOUND — a request names an unknown guidance topic; the available
 * topics are attached so the agent re-targets. Minted here for the guidance
 * server; the wire parser does not raise it.
 */
export function unknownTopicDiagnostic(
  topic: string,
  available: readonly string[],
  taughtBy?: string,
): WireDiagnostic {
  return diag(
    "KST_GUIDANCE_TOPIC_NOT_FOUND",
    `unknown guidance topic "${topic}"`,
    "choose-available-topic",
    {
      topic,
      available: [...available],
      ...(taughtBy === undefined ? {} : { taughtBy }),
    },
  );
}

/** A roster up to this long is attached whole; only the catalog's (about 900 names) is longer. */
const WHOLE_ROSTER_LIMIT = 20;
const CLOSEST_SECTIONS = 5;

/**
 * KST_GUIDANCE_TOPIC_NOT_FOUND for an unknown guidance `section`. A short roster is attached
 * whole; from the catalog's, the names closest to the request, and the message names the
 * catalog's directory read, which shows export names and family ids, not every section name.
 */
export function unknownSectionDiagnostic(
  section: string,
  available: readonly string[],
): WireDiagnostic {
  const whole = available.length <= WHOLE_ROSTER_LIMIT;
  return diag(
    "KST_GUIDANCE_TOPIC_NOT_FOUND",
    whole
      ? `unknown guidance section "${section}"`
      : `unknown guidance section "${section}"; \`available\` lists close names. For the full directory, call get_guidance {"topic": "catalog"} with no section, then ask for a section by export name (TextField) or family id (family/text-field).`,
    "choose-available-topic",
    { topic: section, available: whole ? [...available] : closestNames(section, available) },
  );
}

/** The catalog's namespace words: every name of a kind has one, so sharing it says nothing. */
const NAMESPACE_WORDS: ReadonlySet<string> = new Set(["component", "family", "full"]);

/**
 * The names sharing the most words with `request` (namespace words aside), then the fewest other
 * words, then the longest common prefix, then by name; a name sharing no word is left out.
 */
function closestNames(request: string, names: readonly string[]): string[] {
  return closestFirstV1(request, [...names].sort(), NAMESPACE_WORDS)
    .filter((row) => row.shared > 0)
    .slice(0, CLOSEST_SECTIONS)
    .map((row) => row.name);
}
