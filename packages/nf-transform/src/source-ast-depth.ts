/**
 * Counted AST-depth + ingress-budget guard (F-1 / M-1 / FM-1).
 *
 * Lives in its own module so `normalizeSource` can refuse over-depth / oversize
 * source without evaluating the multi-file project module.
 */
import ts from "@typescript/typescript6";

import { ACCEPTED_PROJECT_SOURCE_LIMITS_V1 } from "@karst/atlas";

import { MAX_NF_DEPTH, NormalizeError } from "./proto";
import { recordSourceParse } from "./source-parse-observer";
import { createSourceScanner } from "./source-scan";

/**
 * Ingress source-byte cap for project admission (M-1 / FM-1).
 *
 * The malformed-binding envelope is smaller than this cap — clean modules are
 * intentionally allowed past it (see
 * project-nf "parse-clean files larger than malformed limits"). Project
 * admission therefore uses a higher hard ceiling (16× the binding budget) so
 * untrusted multi-megabyte blobs still refuse without collapsing the clean-path
 * contract. Applied both per-file and as an aggregate across the project
 * envelope (many-small-files cannot bypass). Resource exhaustion → KST_PROJECT_TOO_LARGE
 * (`reduce-or-split-project` with `{axis,limit,actual}`); nesting depth stays KST_SOURCE_NESTING_DEPTH_EXCEEDED.
 */
export const MAX_PROJECT_SOURCE_UTF8_BYTES =
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxAggregateSourceBytes;

/**
 * Ingress AST node-count budget for the F-1 iterative guard (M-1 / FM-1).
 * Primary defense for wide flat sources and enormous array/object literals:
 * DFS work is O(nodes) and unbounded without this.
 *
 * Enforced per-file and as a project aggregate. Exhaustion → KST_PROJECT_TOO_LARGE (not KST_SOURCE_NESTING_DEPTH_EXCEEDED).
 */
export const MAX_PROJECT_SOURCE_AST_NODES = 250_000;

// oxlint-disable-next-line eslint/no-control-regex -- the range bound is the ASCII floor, not a control-character match
const NON_ASCII_CODE_UNIT = /[^\x00-\x7f]/;
const REGEXP_EXEC = RegExp.prototype.exec;

/** Count UTF-8 bytes without allocating an encoded copy of the input. */
export function utf8ByteLength(text: string): number {
  const firstNonAscii = Reflect.apply(REGEXP_EXEC, NON_ASCII_CODE_UNIT, [
    text,
  ]) as RegExpExecArray | null;
  if (firstNonAscii === null) return text.length;
  let bytes = firstNonAscii.index;
  for (let i = firstNonAscii.index; i < text.length; i++) {
    const cu = text.charCodeAt(i);
    if (cu <= 0x7f) bytes += 1;
    else if (cu <= 0x7ff) bytes += 2;
    else if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function failDepth(): never {
  throw new NormalizeError(
    "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
    `source nesting exceeds the normal-form depth bound (${MAX_NF_DEPTH}); split the expression or reduce nesting`,
  );
}

/** Clean-source resource exhaustion (bytes / nodes / files) — KST_PROJECT_TOO_LARGE, not KST_SOURCE_NESTING_DEPTH_EXCEEDED. */
export function failResource(
  axis: "utf8-bytes" | "ast-nodes" | "files",
  limit: number,
  actual: number,
): never {
  throw new NormalizeError(
    "KST_PROJECT_TOO_LARGE",
    `project source ${axis} envelope exceeded (limit ${limit}, actual ${actual})`,
    {
      id: "reduce-or-split-project",
      params: { axis, limit, actual },
    },
  );
}

/**
 * Counted AST-depth + ingress-budget guard at the project entry (F-1 / M-1 / FM-1).
 *
 * Walks the TS AST with iterative DFS (`forEachChild` edges, statements enter
 * at depth 0) — the same shape classic `enforceMaxNfDepth` uses — so type
 * annotations (visited as TypeNode children) cannot escape via host
 * `printer.printNode` stack overflow as a raw `RangeError`. Host
 * `createSourceFile` overflow is re-coded to KST_SOURCE_NESTING_DEPTH_EXCEEDED here as well.
 *
 * Resource envelopes (UTF-8 bytes, AST node count) refuse with **KST_PROJECT_TOO_LARGE**
 * (`reduce-or-split-project` `{axis,limit,actual}`). Nesting depth alone stays
 * **KST_SOURCE_NESTING_DEPTH_EXCEEDED** (`bound-recursion-depth`). Wide flat modules and enormous
 * array/object literals otherwise fill the DFS stack without ever tripping depth.
 *
 * Returns the parsed `SourceFile` plus measured counters so project admission
 * can accumulate an aggregate envelope across files.
 *
 * `normalize.ts` stays free of this fence-wave's churn (typeText still uses the
 * printer; this pre-walk refuses over-depth/oversize first).
 */
export function enforceSourceAstDepth(source: string): {
  readonly sf: ts.SourceFile;
  readonly utf8Bytes: number;
  readonly nodeCount: number;
} {
  return enforceSourceAstDepthFromMeasuredBytes(source, utf8ByteLength(source));
}

function scriptKindForFileName(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".ts")) return ts.ScriptKind.TS;
  return ts.ScriptKind.TSX;
}

/**
 * With `scan`, the guard's walk also records the tree's `sourceScanOf` facts; a caller that keeps
 * the returned tree sets it, so no later pass walks the tree for them.
 */
export function enforceSourceAstDepthFromMeasuredBytes(
  source: string,
  utf8Bytes: number,
  fileName = "module.tsx",
  scan = false,
): {
  readonly sf: ts.SourceFile;
  readonly utf8Bytes: number;
  readonly nodeCount: number;
} {
  if (utf8Bytes > MAX_PROJECT_SOURCE_UTF8_BYTES) {
    failResource("utf8-bytes", MAX_PROJECT_SOURCE_UTF8_BYTES, utf8Bytes);
  }

  let sf: ts.SourceFile;
  try {
    recordSourceParse();
    sf = ts.createSourceFile(
      fileName.endsWith(".ts") && !fileName.endsWith(".tsx") ? "module.ts" : "module.tsx",
      source,
      ts.ScriptTarget.Latest,
      true,
      scriptKindForFileName(fileName),
    );
  } catch (e) {
    if (e instanceof RangeError) failDepth();
    throw e;
  }
  const scanner = scan ? createSourceScanner(sf) : undefined;
  const stack: { node: ts.Node; d: number }[] = [];
  for (const stmt of sf.statements) stack.push({ node: stmt, d: 0 });
  let nodeCount = 0;
  while (stack.length > 0) {
    const { node, d } = stack.pop()!;
    nodeCount += 1;
    if (nodeCount > MAX_PROJECT_SOURCE_AST_NODES) {
      failResource("ast-nodes", MAX_PROJECT_SOURCE_AST_NODES, nodeCount);
    }
    if (d > MAX_NF_DEPTH) failDepth();
    scanner?.visit(node);
    const kids: ts.Node[] = [];
    ts.forEachChild(node, (c) => {
      kids.push(c);
    });
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i]!, d: d + 1 });
  }
  // Only a tree that passed the guard records its scan.
  scanner?.finish(sf);
  return { sf, utf8Bytes, nodeCount };
}
