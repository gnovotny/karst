/**
 * Who reaches a program. `owner` is `ProgramIds.ownerOf`: a user id, or null for a project program.
 * Pure, and applied only with auth enabled. An author does not read or write another user's program: its
 * client code would run under the author's session, so authors reach its source through the
 * workspace routes alone (`docs/specs/accounts.md#program-reach`).
 */
import type { PlatformRole } from "@karst/auth";

export type ProgramTier = "author" | "authenticated" | "anonymous";

export interface ProgramCaller {
  readonly userId: string | null;
  readonly tier: ProgramTier;
}

export const ANONYMOUS_PROGRAM_CALLER: ProgramCaller = Object.freeze({
  userId: null,
  tier: "anonymous",
});

export const programTier = (role: PlatformRole | null): ProgramTier =>
  role === null ? "authenticated" : "author";

/**
 * What a conversation reaches programs as: its row's owner, or the author tier with no user. The row
 * decides, not the current role of whoever sends the turn.
 */
export const conversationProgramCaller = (ownerUserId: string | null | undefined): ProgramCaller =>
  ownerUserId == null
    ? Object.freeze({ userId: null, tier: "author" as const })
    : Object.freeze({ userId: ownerUserId, tier: "authenticated" as const });

/** The answer an absent program gets, which is what a refused caller gets too. */
export const absentProgramDiagnostic = (programId: string) =>
  Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: `Program ${programId} does not exist`,
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "missing", programId, currentHead: null }),
    }),
  });

/**
 * What a caller below the author tier gets for a project program it reads and cannot write, on the
 * routes that may tell the two apart: its existence is no secret from anyone who can read it.
 */
export const projectProgramUnwritableDiagnostic = Object.freeze({
  code: "KST_ROLE_REQUIRED",
  fault: "user" as const,
  message:
    "You cannot change this program: it is the project's, and changing it needs the author role.",
  repair: Object.freeze({
    id: "request-platform-role",
    params: Object.freeze({ role: "author" }),
  }),
});

/** Open, call, stream, status: a project program, or the caller's own. */
export const readsProgram = (owner: string | null, caller: ProgramCaller): boolean =>
  owner === null || owner === caller.userId;

/** Generate, repair, save, a question's answer: a project program's author, or the owner. */
export const writesProgram = (owner: string | null, caller: ProgramCaller): boolean =>
  owner === null ? caller.tier === "author" : owner === caller.userId;

/**
 * Whether a page's feed names this program's changes. An author's page hears a user's program too,
 * since Helm lists it; a question goes to who can answer it instead (`writesProgram`).
 */
export const seesProgramChanges = (owner: string | null, caller: ProgramCaller): boolean =>
  owner === null || owner === caller.userId || caller.tier === "author";
