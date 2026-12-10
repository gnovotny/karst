/**
 * Canonical multi-file project printer. Every import statement is an NF node:
 * each file prints its module exactly as NF holds it, spelling
 * import targets against the file's path and the project path set.
 */
import { isImportStatement, moduleCodeStatementsV1, moduleStatements } from "@karst/nf-core";

import type { ImportBinding } from "./normalize";
import { printModule, type PrintedNameSpan, type PrintedOccurrenceSpan } from "./print";
import type {
  PrintedCommentRecordV1,
  PrintedSourceCommentsV1,
  SourceCommentTableV1,
} from "./source-comments";
import { NormalizeError } from "./proto";
import {
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceCommentsOf,
  sourceCommentFingerprintV1,
  type NormFile,
  type NormProject,
} from "./project";
import { projectPathSet } from "@karst/nf-core";
import type { ProjectPathLookup } from "@karst/nf-core";

/**
 * One named binding for print: `imported` or `imported as local`.
 * Alphabetical by imported name (then local).
 */
export function formatNamedImport(binding: ImportBinding): string {
  return binding.local === binding.imported
    ? binding.imported
    : `${binding.imported} as ${binding.local}`;
}

export interface PrintProjectMetadataV1 {
  /** The comments the print wrote, for `issuePrintedSourceCommentsV1`; absent without a comment table. */
  readonly comments?: PrintedSourceCommentsV1;
  readonly imports: readonly ImportBinding[];
  /** The name tokens the print wrote. */
  readonly names: readonly PrintedNameSpan[];
  /** Where the directive prologue ends (`printModule`'s `onPrologueEnd`). */
  readonly prologueEnd: number;
}

/**
 * True when the NF already carries a named export (identity-bearing `export`
 * on a top-level decl). Such files are external modules without a marker.
 */
export function hasModuleExport(file: Pick<NormFile, "nf">): boolean {
  for (const stmt of moduleStatements(file.nf)) {
    if (isImportStatement(stmt)) return true;
    if (stmt.exported === true || stmt.defaultExport === true) return true;
  }
  return false;
}

/**
 * Derived module-marker spelling. Print dressing only — never stored in NF.
 * Emitted exactly when a printed file would otherwise be a TypeScript script
 * (no import statements and no named exports), so private decls stay file-scoped.
 */
const MODULE_MARKER = "export {};\n";

/** A comment table with the exact source its rows' offsets refer to. */
export interface PrintCommentBasisV1 {
  readonly source: string;
  readonly table: SourceCommentTableV1;
}

/** Comment bases bound to files the NF operation executor issued (not normalization). */
const ISSUED_COMMENT_BASES = new WeakMap<NormFile, PrintCommentBasisV1>();

/**
 * @internal Bind the comment table that the NF operation executor remapped
 * onto its edited file, so every later print of that exact file object keeps
 * the comments. Package-private; not re-exported from the package barrel.
 */
export function bindIssuedCommentBasisV1(file: NormFile, basis: PrintCommentBasisV1): void {
  ISSUED_COMMENT_BASES.set(file, basis);
}

/**
 * The comment table a print of `file` reinserts, with its source: the
 * normalization-issued table, or the one the NF executor bound to the file.
 */
export function printCommentBasisOf(file: NormFile): PrintCommentBasisV1 | null {
  const authenticated = authenticatedSourceCommentsOf(file);
  if (authenticated !== null) {
    const source = authenticatedAuthoredSourceTextOf(file);
    return source === null ? null : { source, table: authenticated };
  }
  return ISSUED_COMMENT_BASES.get(file) ?? null;
}

/**
 * Fan-out canonical project print. Per file: the module as NF holds it, its import targets
 * spelled from the file's path against `knownPaths`. File order matches `project.files`
 * (canonical path order). A file with no import statement and no export receives a deterministic
 * empty `export {};` so it is an external module under ordinary TypeScript (Sol fix5 Important 1).
 *
 * `knownPaths` is the complete project module path set that specifiers resolve against. It
 * defaults to `project.files`; a caller printing a subset passes the whole project's path set.
 *
 * Comments come from the file's normalization-issued table or, for a file the
 * NF operation executor issued, the table it bound (`printCommentBasisOf`).
 *
 * A file in `moved` prints as the module at its new path, and every import of a moved module
 * names its new path; `knownPaths` is then the project's path set after the move.
 */
export function printProject(
  project: NormProject,
  knownPaths: ProjectPathLookup = projectPathSet(project.files),
  observePrinted?: (
    file: NormFile,
    text: string,
    spans: readonly PrintedOccurrenceSpan[],
    metadata: PrintProjectMetadataV1,
  ) => void,
  moved?: ReadonlyMap<string, string>,
): ReadonlyArray<{ path: string; text: string }> {
  return project.files.map((file) => {
    const basis = printCommentBasisOf(file);
    let occurrenceSpans: readonly PrintedOccurrenceSpan[] = [];
    let names: readonly PrintedNameSpan[] = [];
    let printedComments: PrintedCommentRecordV1 | undefined;
    let prologueEnd = 0;
    let text = printModule(file.nf, {
      specifiers: {
        modulePath: moved?.get(file.path) ?? file.path,
        knownPaths,
        ...(moved === undefined ? {} : { moved }),
      },
      comments: basis ?? undefined,
      onComments: (printed) => {
        printedComments = printed;
      },
      onOccurrenceSpans: (spans) => {
        occurrenceSpans = spans;
      },
      ...(observePrinted === undefined
        ? {}
        : {
            onNameSpans: (spans: readonly PrintedNameSpan[]) => {
              names = spans;
            },
            onPrologueEnd: (offset: number) => {
              prologueEnd = offset;
            },
          }),
    });
    // Already a module via imports or named exports → no redundant marker. A module of only its
    // assembly record has no declaration to keep file-scoped and prints just the record.
    if (
      !hasModuleExport(file) &&
      (moduleCodeStatementsV1(file.nf).length > 0 || moduleStatements(file.nf).length === 0)
    ) {
      text = text.endsWith("\n") ? `${text}${MODULE_MARKER}` : `${text}\n${MODULE_MARKER}`;
    }
    if (basis === null && (file.sourceComments?.rows.length ?? 0) > 0) {
      throw new NormalizeError(
        "KST_COMMENT_PLACEMENT_UNSUPPORTED",
        `cannot print comments in ${file.path}: source-bound table is unauthenticated`,
        {
          id: "edit-comment-placement",
          params: {
            path: file.path,
            start: 0,
            end: 0,
            reason: "attachment-mismatch",
          },
        },
      );
    }
    if (observePrinted !== undefined) {
      observePrinted(file, text, occurrenceSpans, {
        ...(basis === null || printedComments === undefined
          ? {}
          : {
              comments: {
                ...printedComments,
                path: basis.table.path,
                sourceFingerprint: sourceCommentFingerprintV1(text),
              },
            }),
        imports: file.imports,
        prologueEnd,
        names,
      });
    }
    return { path: file.path, text };
  });
}
