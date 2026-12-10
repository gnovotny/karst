/**
 * The equality guarantee of an applied NF operation outcome, as a value: cold normalization of the
 * texts the outcome wrote against the outcome's own module set. It returns the first difference
 * instead of throwing, so the round-trip property test can count and classify mismatches; the
 * gate's assert mode (`KARST_NF_PARITY=assert`, `@karst/authoring` `deriveProjectOperationsV1`)
 * throws on one.
 *
 * Per changed module: the text parses without a syntax diagnostic; `nf` with every id and content
 * id; `imports`; `unresolvedProjectImports`; the issued sidecar (`normalizationSidecarOfV1`: the
 * whole span table, comments, inline server function offsets, name rows); no cold rewrite and the
 * same class degrades. Per project: the module path set and every
 * module's NF id (the `projectIdOf` input) and import manifest, unchanged modules included. The
 * authored-site roster (`deriveAuthenticatedAuthoredSiteRows`, `@karst/authoring`) is a function of
 * each module's NF, import manifest and authored occurrences, so it is equal when these are.
 */
import ts from "@typescript/typescript6";
import { atomAt, atomCount, childAt, childCount, type NormNode } from "@karst/nf-core";

import { catalogRecordsOfModulesV1 } from "../catalog-record-nodes";
import { collectClassDegrades } from "../class-degrade";
import {
  normalizationSidecarOfV1,
  normalizeProjectModulesSync,
  type NormFile,
  type NormProject,
  type ProjectSource,
} from "../project";
import type { NfOperationsOutcomeV1 } from "./types";

type AppliedOutcome = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;
type ColdOptions = Parameters<typeof normalizeProjectModulesSync>[1];

/** The compared fields, in the order `nfOutcomeParityV1` checks them. */
export type NfParityFieldV1 =
  | "parse"
  | "nf.structure"
  | "nf.id"
  | "imports"
  | "unresolvedProjectImports"
  | "sidecar.missing"
  | `sidecar.${string}`
  | "rewrites"
  | "classDegrades"
  | "project.paths"
  | "project.unchanged-nf"
  | "project.unchanged-imports";

export interface NfParityMismatchV1 {
  readonly kind: "mismatch";
  readonly field: NfParityFieldV1;
  readonly path: string;
  /** For `nf.*`: the child-index path of the first differing node. */
  readonly at?: readonly number[];
  readonly actual: unknown;
  readonly expected: unknown;
}

export type NfParityResultV1 =
  | { readonly kind: "equal"; readonly cold: NormProject }
  | NfParityMismatchV1
  /** Cold normalization of the written texts refused: its code. */
  | { readonly kind: "cold-refused"; readonly code: string; readonly error: unknown };

/** The texts of the project after `outcome`, over `sources` (the texts `outcome` was applied to). */
export function nfOutcomeWrittenSourcesV1(
  outcome: AppliedOutcome,
  sources: ProjectSource,
): ProjectSource {
  const texts = new Map(sources.map((file) => [file.path, file.source]));
  for (const path of outcome.removed ?? []) texts.delete(path);
  for (const changed of outcome.changed) texts.set(changed.path, changed.text);
  return [...texts].map(([path, source]) => ({ path, source }));
}

/**
 * Strict structural equality of the compared values, which are primitives, arrays and plain
 * objects; a key holding `undefined` differs from an absent one. Any other object throws, so a new
 * field kind cannot compare equal silently.
 */
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null)
    return false;
  for (const value of [left, right]) {
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
      throw new TypeError("NF parity compares only arrays and plain objects");
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right as readonly unknown[];
    return left.length === other.length && left.every((item, index) => same(item, other[index]));
  }
  const leftKeys = Object.keys(left);
  const rightKeys = new Set(Object.keys(right));
  return (
    leftKeys.length === rightKeys.size &&
    leftKeys.every(
      (key) =>
        rightKeys.has(key) &&
        same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

function parseDiagnosticsOf(path: string, text: string): readonly string[] {
  const parsed = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    false,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  ) as ts.SourceFile & { readonly parseDiagnostics: readonly ts.Diagnostic[] };
  return parsed.parseDiagnostics.map((diagnostic) =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
  );
}

/**
 * The first node where `actual` and `expected` differ: by structure (kind, atoms, export flags,
 * child count) first, then by id.
 */
function firstNfDifference(
  actual: NormNode,
  expected: NormNode,
): { readonly field: "nf.structure" | "nf.id"; readonly at: readonly number[] } | undefined {
  const sameAtoms = (a: NormNode, b: NormNode): boolean => {
    if (atomCount(a) !== atomCount(b)) return false;
    for (let index = 0; index < atomCount(a); index++)
      if (atomAt(a, index) !== atomAt(b, index)) return false;
    return true;
  };
  const structural = (a: NormNode, b: NormNode, at: number[]): number[] | undefined => {
    if (
      a.kind !== b.kind ||
      !sameAtoms(a, b) ||
      a.exported !== b.exported ||
      a.defaultExport !== b.defaultExport ||
      childCount(a) !== childCount(b)
    )
      return at;
    for (let index = 0; index < childCount(a); index++) {
      const found = structural(childAt(a, index), childAt(b, index), [...at, index]);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const shape = structural(actual, expected, []);
  if (shape !== undefined) return { field: "nf.structure", at: shape };
  const ids = (a: NormNode, b: NormNode, at: number[]): number[] | undefined => {
    for (let index = 0; index < childCount(a); index++) {
      const found = ids(childAt(a, index), childAt(b, index), [...at, index]);
      if (found !== undefined) return found;
    }
    return a.id === b.id ? undefined : at;
  };
  const id = ids(actual, expected, []);
  return id === undefined ? undefined : { field: "nf.id", at: id };
}

type IssuedFileDifference = Omit<NfParityMismatchV1, "kind" | "path">;

/**
 * The first field where `own`, an issued file, differs from `other`, a file of the same module: NF
 * structure and ids, imports, unresolved project imports, the issued sidecar (`own` must have one).
 */
function issuedFileDifference(own: NormFile, other: NormFile): IssuedFileDifference | undefined {
  const nf = firstNfDifference(own.nf, other.nf);
  if (nf !== undefined) return { field: nf.field, at: nf.at, actual: own.nf, expected: other.nf };
  if (!same(own.imports, other.imports))
    return { field: "imports", actual: own.imports, expected: other.imports };
  if (!same(own.unresolvedProjectImports, other.unresolvedProjectImports))
    return {
      field: "unresolvedProjectImports",
      actual: own.unresolvedProjectImports,
      expected: other.unresolvedProjectImports,
    };
  const sidecar = normalizationSidecarOfV1(own);
  const otherSidecar = normalizationSidecarOfV1(other);
  if (sidecar === undefined) return { field: "sidecar.missing", actual: undefined, expected: {} };
  for (const key of new Set([...Object.keys(sidecar), ...Object.keys(otherSidecar ?? {})])) {
    const left = (sidecar as unknown as Record<string, unknown>)[key];
    const right = (otherSidecar as unknown as Record<string, unknown> | undefined)?.[key];
    if (!same(left, right)) return { field: `sidecar.${key}`, actual: left, expected: right };
  }
  return undefined;
}

/**
 * Whether `a` and `b`, two issued files of one module, are equal in every field
 * `nfModuleParityV1` compares with cold normalization, so each has the other's parity verdict.
 */
export function nfIssuedFilesEqualV1(a: NormFile, b: NormFile): boolean {
  return a === b || issuedFileDifference(a, b) === undefined;
}

/**
 * The first parity field where `changed`, a module an outcome wrote, differs from `cold`, the
 * normalization of its written text: NF structure and ids, imports, unresolved project imports,
 * the issued sidecar, cold rewrites of the path absent from `basisRewrites`, class degrades.
 * `coldProject` is the normalization `cold` belongs to. The text's parse is not checked here.
 */
export function nfModuleParityV1(
  changed: AppliedOutcome["changed"][number],
  cold: NormFile,
  coldProject: Pick<NormProject, "rewrites" | "classDegrades">,
  basisRewrites: NormProject["rewrites"] = [],
): NfParityMismatchV1 | undefined {
  const mismatch = (difference: IssuedFileDifference): NfParityMismatchV1 => ({
    kind: "mismatch",
    path: changed.path,
    ...difference,
  });
  const issued = issuedFileDifference(changed.file, cold);
  if (issued !== undefined) return mismatch(issued);
  const rewrites = coldProject.rewrites.filter(
    (rewrite) =>
      rewrite.path === changed.path && !basisRewrites.some((basis) => same(basis, rewrite)),
  );
  if (rewrites.length > 0) return mismatch({ field: "rewrites", actual: [], expected: rewrites });
  const degrades = collectClassDegrades(changed.path, changed.file.nf);
  const coldDegrades = coldProject.classDegrades.filter((degrade) => degrade.path === changed.path);
  if (!same(degrades, coldDegrades))
    return mismatch({ field: "classDegrades", actual: degrades, expected: coldDegrades });
  return undefined;
}

/**
 * Cold-normalizes `written`, the complete module texts of the project `outcome` wrote
 * (`nfOutcomeWrittenSourcesV1`), and compares it with `outcome`. `options` are the cold
 * normalization options; catalog records resolve first from the records the outcome's markers
 * name. `basisRewrites` are cold rewrites the basis already had.
 */
export function nfOutcomeParityV1(
  outcome: AppliedOutcome,
  written: ProjectSource,
  options: ColdOptions,
  basisRewrites: NormProject["rewrites"] = [],
  /** The complete module set the outcome stands for; the outcome's own by default. */
  files: readonly NormFile[] = outcome.files,
): NfParityResultV1 {
  const mismatch = (
    field: NfParityFieldV1,
    path: string,
    actual: unknown,
    expected: unknown,
  ): NfParityMismatchV1 => ({ kind: "mismatch", field, path, actual, expected });
  for (const changed of outcome.changed) {
    const diagnostics = parseDiagnosticsOf(changed.path, changed.text);
    if (diagnostics.length > 0) return mismatch("parse", changed.path, diagnostics, []);
  }
  let cold: NormProject;
  try {
    cold = normalizeProjectModulesSync(written, {
      ...options,
      catalogRecords: catalogRecordsOfFilesV1(files, options.catalogRecords),
    });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "throw";
    return { kind: "cold-refused", code, error };
  }
  const coldByPath = new Map(cold.files.map((file) => [file.path, file]));
  const ownByPath = new Map(files.map((file) => [file.path, file]));
  const coldPaths = [...coldByPath.keys()].sort();
  const ownPaths = [...ownByPath.keys()].sort();
  if (!same(coldPaths, ownPaths)) return mismatch("project.paths", "", ownPaths, coldPaths);
  for (const changed of outcome.changed) {
    const found = nfModuleParityV1(changed, coldByPath.get(changed.path)!, cold, basisRewrites);
    if (found !== undefined) return found;
  }
  const changedPaths = new Set(outcome.changed.map((changed) => changed.path));
  for (const path of ownPaths) {
    if (changedPaths.has(path)) continue;
    const own = ownByPath.get(path)!;
    const file = coldByPath.get(path)!;
    if (own.nf.id !== file.nf.id)
      return mismatch("project.unchanged-nf", path, own.nf.id, file.nf.id);
    if (!same(own.imports, file.imports))
      return mismatch("project.unchanged-imports", path, own.imports, file.imports);
  }
  return { kind: "equal", cold };
}

/**
 * The record resolver of a cold normalization of `files`' written texts: the records their
 * markers name, as a write stores them, then `fallback`.
 */
export function catalogRecordsOfFilesV1(
  files: readonly NormFile[],
  fallback: ColdOptions["catalogRecords"],
): ColdOptions["catalogRecords"] {
  const records = catalogRecordsOfModulesV1(files.map((file) => file.nf));
  return (digest) => records.get(digest) ?? fallback(digest);
}
