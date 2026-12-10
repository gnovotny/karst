// The generation runner's program child requests as a message port carries them: each request's
// arguments, but its signal, and its answer cross a structured clone, and each member that crossed
// is recorded in the caller's set.
import type {
  ProgramChildMembersV1,
  ProgramChildRequestV1,
  ProgramChildStateV1,
} from "../../src/program-generation.js";

/** Every member of the request, in the order a run reaches them. */
export const PROGRAM_CHILD_MEMBERS = [
  "hold",
  "holdWriter",
  "classifierTurn",
  "awaitClassifierReply",
  "routedCommand",
  "turnsIdle",
  "abortTurn",
  "releaseWriter",
  "release",
] as const satisfies readonly (keyof ProgramChildMembersV1)[];

/** `request` with its arguments and answer each structured-cloned, recording the member. */
export function crossingProgramChild(
  request: ProgramChildRequestV1,
  crossed: Set<string>,
): ProgramChildRequestV1 {
  const call = request as (member: string, ...args: unknown[]) => Promise<unknown>;
  return (async (member: string, ...args: unknown[]) => {
    const last = args.at(-1);
    const signal = last instanceof AbortSignal ? [last] : [];
    const data = signal.length === 0 ? args : args.slice(0, -1);
    const answer = await call(member, ...structuredClone(data), ...signal);
    crossed.add(member);
    return structuredClone(answer);
  }) as ProgramChildRequestV1;
}

/** The request over an object of members, crossing a clone. */
export function programChildRequestOver(
  members: ProgramChildMembersV1,
  crossed: Set<string> = new Set(),
): ProgramChildRequestV1 {
  return crossingProgramChild(
    ((member: keyof ProgramChildMembersV1, ...args: unknown[]) =>
      (members[member] as (...args: unknown[]) => Promise<unknown>)(
        ...args,
      )) as ProgramChildRequestV1,
    crossed,
  );
}

const IDLE: ProgramChildStateV1 = { connection: "idle", contextToken: null };

/**
 * A data-only child: `members` answer, else an idle child that holds, routes every turn to Pi,
 * accepts every command and settles at once; a classifier question's wait throws.
 */
export function fakeProgramChild(
  members: Partial<ProgramChildMembersV1> = {},
): ProgramChildRequestV1 {
  return programChildRequestOver({
    hold: async () => ({ state: IDLE }),
    release: async () => undefined,
    holdWriter: async () => ({ refusal: null, state: IDLE }),
    releaseWriter: async () => ({ state: IDLE }),
    classifierTurn: async () => ({ step: { kind: "pi" }, state: IDLE }),
    awaitClassifierReply: async () => {
      throw new TypeError("this child has no classifier question to wait on");
    },
    routedCommand: async (_programId, request) => ({
      response: { id: request.id, ok: true, command: "prompt" },
      state: IDLE,
    }),
    abortTurn: async () => ({ state: IDLE }),
    turnsIdle: async () => ({ piError: null, state: IDLE }),
    ...members,
  });
}
