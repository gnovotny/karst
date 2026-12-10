/** The Program ID and a program's source file: one definition for the contract, the service and Helm. */
export const PROGRAM_ID_MAX = 64;
export const PROGRAM_ID_PATTERN = "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$" as const;
const PROGRAM_ID = new RegExp(PROGRAM_ID_PATTERN, "u");

/** Caller-selected stable Program ID: a lowercase kebab slug of 1..64 characters. */
export type ProgramId = string;

export interface ProgramSourceFile {
  readonly path: string;
  readonly source: string;
}

export function ownProgramId(value: unknown, at = "programId"): ProgramId {
  if (typeof value !== "string" || value.length > PROGRAM_ID_MAX || !PROGRAM_ID.test(value)) {
    throw new TypeError(
      `${at} must be a lowercase kebab-case slug of 1..${PROGRAM_ID_MAX} characters`,
    );
  }
  return value;
}
