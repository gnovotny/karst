import type ts from "@typescript/typescript6";

import { sourceScanOf } from "./source-scan";

/** Canonical NF spelling for the React-shaped authoring alias. */
export function canonicalClassAttributeName(name: string): string {
  return name === "className" ? "class" : name;
}

/**
 * Spans of JSX attribute names spelled `className`, in source order. The
 * Auto-repair rewrites exactly these spans to `class`.
 */
export function classNameAttributeNameSpans(
  sourceFile: ts.SourceFile,
): readonly Readonly<{ start: number; end: number }>[] {
  return sourceScanOf(sourceFile).classNameSpans;
}
