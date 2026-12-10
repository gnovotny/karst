/**
 * KST_OFF_TOKEN_COLOR: raw Tailwind palette and arbitrary color classes in a project whose selected theme
 * defines semantic color tokens. An informational note per source file, never a refusal. It reads
 * the candidate occurrences candidate discovery already produced; it scans no source.
 */
import type { ColdStyleDiagnostic } from "./cold-style-provider.js";
import type { CssNode } from "./css-graph.js";
import type { ResolvedCssClosure } from "./resolver.js";
import { projectMainStylesheet } from "./catalog-theme.js";
import { classColorOf, TAILWIND_PALETTE_NAMES, TAILWIND_PALETTE_STEPS } from "./class-roles.js";

const PALETTE_STEP = new RegExp(
  `^(?:${TAILWIND_PALETTE_NAMES.join("|")})-(?:${TAILWIND_PALETTE_STEPS.join("|")})$`,
  "u",
);
const NEUTRAL = new Set(["black", "white", "transparent", "current", "currentcolor", "inherit"]);

/**
 * A color utility whose value is a default palette step (`bg-emerald-600`, `hover:text-sky-800/80`)
 * or an arbitrary color literal (`bg-[#123456]`). Values reading a variable are token references.
 */
export function isOffTokenColorCandidate(candidate: string): boolean {
  const kind = classColorOf(candidate)?.kind;
  return kind === "palette" || kind === "literal";
}

/** Semantic color tokens of the selected theme and the stylesheet that overrides them. */
export interface OffTokenThemeV1 {
  /**
   * `--color-<token>` names that are not default palette steps or neutrals: the tokens raw page
   * colors map to first (`CORE_TOKENS`), then the rest by length.
   */
  readonly tokens: readonly string[];
  /** The variable each token reads (`--primary` for `--color-primary: var(--primary)`), in the same order. */
  readonly variables: readonly string[];
  /** The project stylesheet the CSS entry imports first; absent when the project has none. */
  readonly stylesheet?: string;
}

/** The tokens raw page colors map to, first in a theme's token order; the rest follow by length. */
const CORE_TOKENS = ["background", "foreground"]
  .concat(["card", "primary", "secondary", "muted", "accent", "destructive"])
  .flatMap((name) => (name.endsWith("ground") ? [name] : [name, `${name}-foreground`]))
  .concat("border");
const rank = (name: string) => {
  const index = CORE_TOKENS.indexOf(name.replace(/^--/u, ""));
  return index === -1 ? CORE_TOKENS.length : index;
};
const byRank = (left: string, right: string) =>
  rank(left) - rank(right) ||
  left.length - right.length ||
  (left < right ? -1 : left > right ? 1 : 0);

function themeColors(nodes: readonly CssNode[], inTheme: boolean, out: Map<string, string>): void {
  for (const node of nodes) {
    if (node.kind === "declaration") {
      if (inTheme && node.property.startsWith("--color-"))
        out.set(node.property.slice("--color-".length), node.value);
    } else if ((node.kind === "at-rule" || node.kind === "rule") && node.nodes !== undefined) {
      themeColors(node.nodes, inTheme || (node.kind === "at-rule" && node.name === "theme"), out);
    }
  }
}

/** The theme facts KST_OFF_TOKEN_COLOR needs, or undefined when the theme defines no semantic color token. */
export function offTokenThemeOf(closure: ResolvedCssClosure): OffTokenThemeV1 | undefined {
  const colors = new Map<string, string>();
  for (const file of closure.files) themeColors(file.graph.nodes, false, colors);
  const tokens: string[] = [];
  const variables = new Set<string>();
  for (const [name, value] of colors) {
    if (
      name.includes("*") ||
      NEUTRAL.has(name) ||
      PALETTE_STEP.test(name) ||
      value.trim() === "initial"
    )
      continue;
    tokens.push(name);
    variables.add(/^var\(\s*(--[\w-]+)\s*\)$/u.exec(value.trim())?.[1] ?? `--color-${name}`);
  }
  if (tokens.length === 0) return undefined;
  const stylesheet = projectMainStylesheet(closure);
  return Object.freeze({
    tokens: Object.freeze(tokens.sort(byRank)),
    variables: Object.freeze([...variables].sort(byRank)),
    ...(stylesheet === undefined ? {} : { stylesheet }),
  });
}

/** Off-token occurrences of one source file. */
export interface OffTokenFileV1 {
  readonly count: number;
  /** Its distinct classes, sorted. */
  readonly classes: readonly string[];
}

/**
 * Aggregates one file's `[path, candidate, site]` occurrence rows. Scanner rows carry a UTF-16
 * offset and NF rows an occurrence path; a scanner corpus records both, so only the rows of the
 * selected discovery mode are counted.
 */
export function offTokenFileOf(
  rows: readonly unknown[],
  mode: "nf" | "tailwind-scanner",
): OffTokenFileV1 | null {
  const site = mode === "nf" ? "string" : "number";
  let count = 0;
  const classes = new Set<string>();
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[2] !== site) continue;
    const candidate: unknown = row[1];
    if (typeof candidate !== "string" || !isOffTokenColorCandidate(candidate)) continue;
    count += 1;
    classes.add(candidate);
  }
  return count === 0 ? null : Object.freeze({ count, classes: Object.freeze([...classes].sort()) });
}

/** At most this many files carry a note; every note states the total. */
export const OFF_TOKEN_FILE_LIMIT = 8;

/** Prefix within a JSON byte budget; repair params cross surfaces bounding each string to 512 bytes. */
function sample(values: readonly string[], budget: number): readonly string[] {
  const out: string[] = [];
  for (const value of values) {
    if (JSON.stringify([...out, value]).length > budget) break;
    out.push(value);
  }
  return Object.freeze(out);
}

/** One KST_OFF_TOKEN_COLOR note per file (sorted by path), at most `OFF_TOKEN_FILE_LIMIT`. */
export function offTokenDiagnostics(
  theme: OffTokenThemeV1,
  files: readonly Readonly<{ readonly path: string; readonly file: OffTokenFileV1 }>[],
): readonly ColdStyleDiagnostic[] {
  if (files.length === 0) return Object.freeze([]);
  const tokens = sample(theme.tokens, 384);
  const variables = sample(theme.variables, 384);
  // The theme facts are the same for every file, so only the first row carries them.
  const themeParams = Object.freeze({
    tokens,
    variables,
    ...(theme.stylesheet === undefined ? {} : { stylesheet: theme.stylesheet }),
  });
  return Object.freeze(
    files.slice(0, OFF_TOKEN_FILE_LIMIT).map(({ path, file }, index) =>
      Object.freeze({
        code: "KST_OFF_TOKEN_COLOR",
        fault: "user" as const,
        message:
          `${file.count} raw palette or arbitrary color class occurrence(s) in ${path}; ` +
          `theme classes follow a theme change, a color the app reuses that the theme lacks earns a token in ${theme.stylesheet ?? "the main stylesheet"}, and a one-off color can stay as it is`,
        repair: Object.freeze({
          id: "map-to-token",
          params: Object.freeze({
            path,
            count: file.count,
            classes: sample(file.classes, 256),
            classCount: file.classes.length,
            fileCount: files.length,
            ...(index === 0 ? themeParams : {}),
          }),
        }),
      }),
    ),
  );
}
