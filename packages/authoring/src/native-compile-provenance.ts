import {
  issuedSpansOfV1,
  NormalizeError,
  type NormFile,
  type SourceUseProvenanceRow,
} from "@karst/nf-transform";
import type { NormNode } from "@karst/nf-core";

/** An authored source span of a project module. */
export interface NativeSourceLocation {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

/** Compile-witness and detached action-occurrence conservation refusal. */
export const NATIVE_SOLID_DATA_COMPILE_CODE = "KST_COMPILE_WITNESS_INVALID" as const;

export type NativeCompileOccurrenceRefusal = (
  reason: "lost-reference" | "ambiguous",
  location: NativeSourceLocation,
) => never;

export function nativeOccurrenceIndices(path: string): readonly number[] | null {
  if (path === "root") return Object.freeze([]);
  if (!/^root(?:\.(?:0|[1-9]\d*))+$/u.test(path)) return null;
  const out = path.slice(5).split(".").map(Number);
  return out.every((value) => Number.isSafeInteger(value) && value >= 0)
    ? Object.freeze(out)
    : null;
}

export interface ExactNativeCompileOccurrence {
  readonly file: NormFile;
  readonly row: SourceUseProvenanceRow;
  readonly absolute: readonly number[];
  readonly node: NormNode;
  readonly declaration: NormNode;
  readonly declarationPath: string;
}

/** The one file among `files`, a project's files at one path, with authenticated provenance. */
export function exactNativeCompileFile(
  files: readonly NormFile[],
  location: NativeSourceLocation,
  refuse: NativeCompileOccurrenceRefusal,
): NormFile {
  if (files.length !== 1) refuse(files.length === 0 ? "lost-reference" : "ambiguous", location);
  const file = files[0]!;
  if (issuedSpansOfV1(file) === null) {
    throw new NormalizeError(
      "KST_INTERNAL_FAULT",
      `source-use provenance is not authenticated for ${file.path}`,
      {
        id: "report-system-fault",
        params: { reason: "unauthenticated-source-use-provenance", path: file.path },
      },
      { fault: "system" },
    );
  }
  return file;
}
