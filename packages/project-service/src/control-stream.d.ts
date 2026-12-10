/** The export archive stream of the control method `export`; see `control-stream.js`. */
export const EXPORT_STREAM_LINE_MAX: number;

export class ExportStreamError extends Error {}

export interface ExportStreamEnd {
  readonly files: number;
  readonly bytes: number;
  /** Lower-case hex SHA-256 of every archive byte before the terminal line. */
  readonly sha256: string;
}

export function exportFileLine(path: string, size: number): Uint8Array;
export function exportEndLine(end: ExportStreamEnd): Uint8Array;
/** `error` is a control error reply's `error` object. */
export function exportErrorLine(
  error: { readonly code: string } & Record<string, unknown>,
): Uint8Array;

export function splitControlReply(bytes: Uint8Array): {
  readonly head: Uint8Array;
  readonly rest: Uint8Array;
};

export type ParsedExportArchive =
  | {
      readonly kind: "complete";
      readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
      readonly digested: Uint8Array;
      readonly end: ExportStreamEnd;
    }
  | { readonly kind: "error"; readonly error: { readonly code: string } & Record<string, unknown> };

export function parseExportArchive(rest: Uint8Array): ParsedExportArchive;
