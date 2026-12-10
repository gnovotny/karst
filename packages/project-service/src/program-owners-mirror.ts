/**
 * Serving's copy of authoring's program owner index (`ProgramIds.ownerOf`/`ownersKnown`). The
 * reach rule, the page feed and Helm read a program's owner synchronously on every program request
 * and event; the index is authoring's, so serving reads this mirror, which only the `program-owners`
 * events on the authoring event port write.
 *
 * Owners only grow: an owner is indexed from a program's marker or durable pointer and never
 * removed. Each event carries the owners indexed since the previous one and whether both startup
 * rebuilds succeeded, so once owners are known the mirror equals the index as of the last event it
 * applied. Before, an owner reads nowhere (every reader refuses first).
 * It subscribes before the index exists (one per runtime open), so it misses none; the runtime posts
 * an empty change as it builds the index, so `indexed` tells "programs run" from "not yet known".
 */
import type { AuthoringEventsV1 } from "./authoring-events.js";

/** What the reach rule reads of program owners. */
export interface ProgramOwnersV1 {
  /** The user a program belongs to, or null for a project program and an unknown ID. */
  ownerOf(programId: string): string | null;
  /** Both startup rebuilds succeeded: until then a null owner proves nothing. */
  ownersKnown(): boolean;
}

export interface ProgramOwnersMirrorV1 extends ProgramOwnersV1 {
  /** A change arrived: authoring built its index (programs run). Its first change says so. */
  indexed(): boolean;
  /** Stops applying events. */
  stop(): void;
}

export function createProgramOwnersMirror(events: AuthoringEventsV1): ProgramOwnersMirrorV1 {
  const owners = new Map<string, string>();
  let known = false;
  let indexed = false;
  const stop = events.subscribe((event) => {
    if (event.kind !== "program-owners") return;
    for (const [programId, ownerUserId] of event.change.owners) owners.set(programId, ownerUserId);
    known = event.change.known;
    indexed = true;
  });
  return Object.freeze({
    ownerOf: (programId: string) => owners.get(programId) ?? null,
    ownersKnown: () => known,
    indexed: () => indexed,
    stop,
  });
}

/** An owner read before both startup rebuilds succeeded: null would prove nothing, so it throws. */
export function programOwnersUnknown(): Error {
  return Object.assign(
    new Error("Program owners are unknown: the program index was not rebuilt at startup"),
    {
      code: "KST_PROGRAM_STORE_RECORD_INVALID",
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason: "program-owners-unknown", record: "request" }),
      }),
    },
  );
}
