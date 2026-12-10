/**
 * Explicitly permissive ID registry ports for tests whose subject is not the create check: no ID is
 * ever marked or live, so every create is allowed and every program is held by the durable store. Tests of the registry itself use `createProgramIds`.
 */
import type { ProgramIds } from "../src/program-ids.js";

export const permissiveProgramIdsForTest: Pick<
  ProgramIds,
  "exclusive" | "createRefusal" | "live" | "ended" | "ephemeral" | "saved" | "nameFor" | "ownerOf"
> = Object.freeze({
  exclusive: (_programId, operation) => operation(),
  createRefusal: () => null,
  live: () => false,
  ended: () => null,
  ephemeral: () => false,
  saved: () => undefined,
  nameFor: () => null,
  ownerOf: () => null,
});

export const permissiveCreateCheckForTest = (): null => null;
