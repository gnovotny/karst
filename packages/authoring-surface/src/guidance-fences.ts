/**
 * The lexical contract for fences in generated guidance.
 *
 * This deliberately does not parse CommonMark. The generated corpus permits
 * exactly one paired fence-delimiter spelling, so every reader can discover
 * fences without maintaining an open-ended list of Markdown containers and
 * indents.
 */

export type DeclaredTsxFenceTag = "tsx" | "tsx-reject" | "tsx-sketch";

export type TsxFenceTagClassification =
  | { readonly kind: "declared"; readonly tag: DeclaredTsxFenceTag; readonly normalized: string }
  | { readonly kind: "unrecognized"; readonly normalized: string }
  | { readonly kind: "not-tsx"; readonly normalized: string };

const DECLARED_TSX_FENCE_TAGS = new Set<DeclaredTsxFenceTag>(["tsx", "tsx-reject", "tsx-sketch"]);

/** Normalize and classify the info string on a strict guidance fence. */
export function classifyTsxFenceInfo(info: string): TsxFenceTagClassification {
  const trimmed = info.trim();
  const tokenEnd = trimmed.search(/\s/);
  const rawToken = tokenEnd === -1 ? trimmed : trimmed.slice(0, tokenEnd);
  const suffix = tokenEnd === -1 ? "" : trimmed.slice(tokenEnd).trim();
  const token = rawToken.toLowerCase();
  const normalized = suffix === "" ? token : `${token} ${suffix}`;

  if (!token.startsWith("tsx")) return { kind: "not-tsx", normalized };
  if (suffix === "" && DECLARED_TSX_FENCE_TAGS.has(token as DeclaredTsxFenceTag)) {
    return { kind: "declared", tag: token as DeclaredTsxFenceTag, normalized };
  }
  return { kind: "unrecognized", normalized };
}

export interface GuidanceFenceViolation {
  readonly line: number;
  readonly reason: string;
}

export interface GuidanceTextSurface {
  readonly topic: string;
  readonly section: string;
  readonly text: string;
}

/**
 * A permitted delimiter is column-zero, exactly three backticks, followed by
 * an optional info string that contains no further backtick. A triple-tilde
 * run anywhere on the same line also makes the line invalid.
 */
function isStrictDelimiterLine(line: string): boolean {
  return !line.includes("\r") && /^```[^`]*$/.test(line) && !/~{3,}/.test(line);
}

/** A strict delimiter whose entire info-string position is whitespace. */
function isBareStrictDelimiterLine(line: string): boolean {
  return isStrictDelimiterLine(line) && line.slice(3).trim() === "";
}

export interface StrictGuidanceFence {
  /** One-based opener line. */
  readonly line: number;
  /** One-based closing line. */
  readonly endLine: number;
  readonly info: string;
  readonly source: string;
}

export interface StrictGuidanceFenceParse {
  /** Paired fences, empty when any lexical or pairing violation exists. */
  readonly fences: readonly StrictGuidanceFence[];
  readonly violations: readonly GuidanceFenceViolation[];
}

/**
 * Parse the generated-corpus fence property once for validation and discovery.
 * This is a lexical rule, not an enumeration of Markdown constructs: any line
 * containing a run of at least three backticks or tildes must itself be the one
 * permitted delimiter form, and carriage returns are forbidden everywhere.
 *
 * Extraction is fail-closed for malformed input. In particular, an unclosed
 * fence is never returned and an info-bearing delimiter encountered while open
 * starts a new candidate rather than being swallowed into its predecessor.
 */
export function parseStrictGuidanceFences(markdown: string): StrictGuidanceFenceParse {
  const fences: StrictGuidanceFence[] = [];
  const violations: GuidanceFenceViolation[] = [];
  const lines = markdown.split("\n");
  let open: { readonly line: number; readonly info: string; readonly body: string[] } | undefined;

  for (const [index, line] of lines.entries()) {
    if (line.includes("\r")) {
      violations.push({
        line: index + 1,
        reason: "contains a carriage return; served guidance uses LF line endings",
      });
    }
    if (/`{3,}|~{3,}/.test(line) && !isStrictDelimiterLine(line)) {
      violations.push({
        line: index + 1,
        reason:
          "contains a forbidden fence run; only exactly three column-zero backticks " +
          "with an optional info string containing no backtick or triple-tilde run are permitted",
      });
    }
    if (!isStrictDelimiterLine(line)) {
      if (open !== undefined) open.body.push(line);
      continue;
    }

    if (open === undefined) {
      open = { line: index + 1, info: line.slice(3).trim(), body: [] };
    } else if (isBareStrictDelimiterLine(line)) {
      fences.push({
        line: open.line,
        endLine: index + 1,
        info: open.info,
        source: open.body.join("\n").trimEnd(),
      });
      open = undefined;
    } else {
      violations.push({
        line: index + 1,
        reason: "an open fence must be closed by a bare delimiter; info strings are not permitted",
      });
      open = { line: index + 1, info: line.slice(3).trim(), body: [] };
    }

    continue;
  }

  if (open !== undefined) {
    violations.push({
      line: open.line,
      reason: "opening fence has no matching bare closing delimiter",
    });
  }

  return { fences: violations.length === 0 ? fences : [], violations };
}

/** Validate the generated-corpus fence property with the shared parser. */
export function strictGuidanceFenceViolations(markdown: string): readonly GuidanceFenceViolation[] {
  return parseStrictGuidanceFences(markdown).violations;
}

/** Refuse a set of served text surfaces with a location for every bad line. */
export function assertStrictGuidanceSurfaces(
  surfaces: readonly GuidanceTextSurface[],
  prefix = "guidance-fences",
): void {
  const failures = surfaces.flatMap((surface) =>
    strictGuidanceFenceViolations(surface.text).map(
      (violation) =>
        `${prefix}: ${surface.topic} ${surface.section} line ${violation.line}: ` +
        violation.reason,
    ),
  );
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

/**
 * Discover paired delimiters admitted by the shared lexical parser. Malformed
 * input yields no fences, whether or not a caller validated it first.
 */
export function extractStrictGuidanceFences(markdown: string): readonly StrictGuidanceFence[] {
  return parseStrictGuidanceFences(markdown).fences;
}
