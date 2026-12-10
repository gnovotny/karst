/**
 * Program ID registry ("IDs, markers and create checks").
 *
 * The host mints every ephemeral Program ID: a slug of the request plus a long random suffix,
 * minted again while it collides with any marked, live, recorded or durable ID. Before a minted
 * program can settle anything, its marker (persistence and creating invocation, never source) is
 * written durably in its generation record; a failed write refuses the create.
 *
 * The registry holds, in memory:
 * - the marked IDs, rebuilt at startup from every generation record (`recover`). A record that
 *   does not decode counts as marked: its ID is refused (KST_PROGRAM_GENERATION_RECORD_UNREADABLE), because what it held cannot be
 *   ruled out;
 * - the invocation index, from creating invocation to minted ID, so a retried create returns the
 *   same program. Keys carry their surface (`programInvocationKey`): conversation
 *   invocation IDs identify their creates; application creates use the name index. The key
 *   is what the marker stores, so the index is rebuilt from the markers, and after a restart a
 *   retried ephemeral create finds its ended program and reports KST_PROGRAM_ENDED instead of minting
 *   another;
 * - one lock per ID (`exclusive`), held from a durable create's check through its save and from a
 *   mint through its marker write;
 * - each `user` program's owner (`ownerOf`), from its marker and its durable pointer;
 * - the names, keyed by owner and name (`programNameKey`): each user has their own, and a user's
 *   mount falls back to the project's (`resolveMount`).
 *
 * Live and ended-in-process programs belong to the lifetimes owner (`program-lifetimes.ts`);
 * an ephemeral marker whose program is not live ended, by Discard, release or a restart. A live
 * program (`live`) is held by the program service's memory store.
 *
 * Every check here applies only to an ID without a durable head: a durable head always overrides
 * the marker, so callers read the head first (or let the durable store refuse an existing one).
 * Until `recover` has run every create refuses (KST_PROGRAM_GENERATION_REFUSED `generation-unavailable`). Saving an
 * ephemeral program does not create and is exempt; `saved` makes it not live without
 * ending it.
 */
import { randomToken } from "@karst/crypto";

import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";

import {
  ProgramGenerationStoreError,
  type FsProgramGenerationStore,
  type ProgramGenerationListEntry,
  type ProgramMarker,
  type ProgramRunOrigin,
} from "./program-generation-store.js";
import { generationUnavailable, programGenerationRefusalDiagnostic } from "./program-ingress.js";
import { programEndedDiagnostic, type ProgramLifetimes } from "./program-lifetimes.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import { ownProgramName, type ProgramRevisionId } from "./program-records.js";
import { PROGRAM_HEAD_CONFLICT, ProgramStoreError, type ProgramStore } from "./program-store.js";

/** Random bytes of a minted suffix: 16 hex characters. */
const SUFFIX_BYTES = 8;
/** The slug stays short enough for `program-` plus the suffix within the 64-byte Program ID. */
const SLUG_MAX = 39;
/** Mints tried before a create refuses; a 64-bit suffix collides only by fault. */
const MINT_ATTEMPTS = 8;

/** A kebab slug of the prompt's first words plus a random suffix, valid as a Program ID. */
export function mintProgramId(prompt: string, suffix: string): ProgramId {
  const words = (prompt.toLowerCase().match(/[a-z0-9]+/gu) ?? []).slice(0, 4);
  let slug = "";
  for (const word of words) {
    const next = slug === "" ? word.slice(0, SLUG_MAX) : `${slug}-${word}`;
    if (next.length > SLUG_MAX) break;
    slug = next;
  }
  if (!/^[a-z]/u.test(slug)) slug = slug === "" ? "program" : `program-${slug}`;
  return ownProgramId(`${slug}-${suffix}`);
}

/** The surface a create invocation arrives on; each has its own ID space. */
type ProgramInvocationSurface = "conversation";

/** The index key (and marker `invocation`) of a create invocation on a surface. */
function programInvocationKey(surface: ProgramInvocationSurface, id: string): string {
  return `${surface}:${id}`;
}

/** The key of a name in one owner's set; a null owner is the project's. `name` is already owned. */
export function programNameKey(owner: string | null, name: string): string {
  return JSON.stringify([owner, name]);
}

export interface ProgramIdsPorts {
  readonly lifetimes: Pick<
    ProgramLifetimes,
    "has" | "ended" | "start" | "saved" | "subscribe" | "end"
  >;
  /** Durable heads: a minted ID must have none. */
  readonly durable: Pick<ProgramStore<unknown>, "open" | "list" | "detachName">;
  /** Generation records: a minted ID must have none; `mark` writes a conversation create's marker. */
  readonly generation: Pick<FsProgramGenerationStore, "open" | "mark">;
  /** The random suffix of a minted Program ID. */
  readonly mintSuffix?: () => string;
}

/** A create invocation's program, from the index. */
interface ProgramInvocation {
  readonly programId: ProgramId;
  readonly persistence: ProgramMarker["persistence"];
}

type ProgramMarkedCreateResult =
  | { readonly ok: true; readonly programId: ProgramId; readonly created: boolean }
  | {
      readonly ok: false;
      readonly programId: ProgramId | null;
      readonly diagnostic: ProgramDiagnosticV1;
    };

export interface ProgramNameChange {
  readonly kind: "bound" | "freed";
  readonly name: string;
  readonly programId: ProgramId;
  /** Whose name this is; null for the project's. */
  readonly ownerUserId: string | null;
}
/** The owners indexed since the previous change; `known` is `ownersKnown()`. */
export interface ProgramOwnersChangeV1 {
  readonly known: boolean;
  readonly owners: readonly (readonly [programId: ProgramId, ownerUserId: string])[];
}
type ProgramNameResetResult =
  | { readonly ok: true; readonly programId: ProgramId | null }
  | {
      readonly ok: false;
      readonly programId: ProgramId;
      readonly diagnostic: ProgramDiagnosticV1;
    };

export interface ProgramIds {
  /** Startup, after `recover`: bind each durable program's name and index its owner. */
  recoverNames(): Promise<void>;
  /**
   * The user this program belongs to, or null for a project program. An unknown ID reads null, and
   * the port it goes on to reach answers absent. The one read of a program's owner.
   */
  ownerOf(programId: ProgramId): string | null;
  /**
   * Both startup rebuilds succeeded. Until then a null `ownerOf` proves nothing, so the reach rule
   * must not read it as a project program.
   */
  ownersKnown(): boolean;
  /** The program this owner's own name holds; null `owner` is the project's. Nothing falls back. */
  resolveName(owner: string | null, name: string): ProgramId | null;
  /**
   * What a named mount shows: `owner`'s own program, then the project's. A no-role account passes their user
   * ID, and an author or a signed-out caller passes null, which reads the project's name alone.
   */
  resolveMount(owner: string | null, name: string): ProgramId | null;
  nameFor(programId: ProgramId): string | null;
  /** Bind the name in the set of the program's owner (`ownerOf`), so index the owner first. */
  bindName(name: string, programId: ProgramId): void;
  exclusiveName<T>(owner: string | null, name: string, operation: () => Promise<T>): Promise<T>;
  subscribeNames(listener: (change: ProgramNameChange) => void): () => void;
  /**
   * The owners indexed since the previous change, and `ownersKnown`: what serving's mirror
   * (`program-owners-mirror.ts`) applies. A listener joining after the first change misses owners.
   */
  subscribeOwners(listener: (change: ProgramOwnersChangeV1) => void): () => void;
  /** Free this owner's own name; unbound answers `programId: null` and frees nothing. */
  resetName(owner: string | null, name: string): Promise<ProgramNameResetResult>;
  /** Startup: rebuild the marked IDs and the invocation index from every generation record. Once. */
  recover(entries: readonly ProgramGenerationListEntry[]): void;
  recovered(): boolean;
  /** Run `operation` holding this ID's registry lock. Not reentrant. */
  exclusive<T>(programId: ProgramId, operation: () => Promise<T>): Promise<T>;
  /** A fresh ID for `hint` (a prompt) that no marker, live program, generation record or durable head uses. */
  mint(hint: string): Promise<ProgramId>;
  /** The program the create invocation made on this surface, when one is marked. */
  invocation(surface: ProgramInvocationSurface, id: string): ProgramInvocation | undefined;
  /**
   * Record a marker just written durably for a minted ID; an ephemeral program's lifetime record
   * starts after it, never before. `origin`: the reservation's run origin; an `application`
   * program counts references (`ProgramLifetimes.start`). A conversation create has none.
   */
  marked(programId: ProgramId, marker: ProgramMarker, origin?: ProgramRunOrigin): void;
  /**
   * After a marker write failed, settle it from the durable record: when the marker is there
   * (the write landed unconfirmed), record it as `marked` so a retry returns the program.
   * Returns whether the marker is recorded.
   */
  settleMarker(
    programId: ProgramId,
    marker: ProgramMarker,
    origin?: ProgramRunOrigin,
  ): Promise<boolean>;
  /** The ID carries an ephemeral marker. */
  ephemeral(programId: ProgramId): boolean;
  /**
   * The ID's ephemeral program is live: the program service settles and reads it in its memory
   * store, never the durable one. Saving and ending make it not live.
   */
  live(programId: ProgramId): boolean;
  /**
   * KST_PROGRAM_ENDED when the ID's ephemeral program is not live (it ended), else null. A program saved in
   * this process is not ended; after a restart only its durable head says so, so every caller
   * reads the head first (or asks the program service's `ended`, which does).
   */
  ended(programId: ProgramId): ProgramDiagnosticV1 | null;
  /**
   * The ID's ephemeral program was saved: its lifetime record is dropped without ending
   * it, and it is never reported ended again.
   */
  saved(programId: ProgramId): void;
  /**
   * Why a durable create of an ID with no durable head refuses: KST_PROGRAM_GENERATION_REFUSED (unrecovered), KST_PROGRAM_GENERATION_RECORD_UNREADABLE
   * (undecodable record), KST_PROGRAM_HEAD_CONFLICT `exists` (a live ephemeral program, reporting `settledHead`: its
   * settled in-memory head, null before its first settlement) or KST_PROGRAM_ENDED (ended); else null.
   */
  createRefusal(
    programId: ProgramId,
    settledHead: ProgramRevisionId | null,
  ): ProgramDiagnosticV1 | null;
  /** As `createRefusal`, for a generation run on an ID with no durable head: a live program may run. */
  runRefusal(programId: ProgramId): ProgramDiagnosticV1 | null;
  /**
   * A conversation's ephemeral create: mint, write the marker and start the
   * lifetime record; a repeated invocation returns its program, or KST_PROGRAM_ENDED once it ended.
   */
  createMarked(request: {
    readonly hint: string;
    readonly invocation: string;
    /** Joins or binds in the set of `ownerUserId`, never another owner's. */
    readonly name?: string;
    /** The user a new program belongs to; a repeated invocation keeps its program's owner. */
    readonly ownerUserId?: string;
  }): Promise<ProgramMarkedCreateResult>;
}

/**
 * `ids` whose program locks count in the authoring gate: every write under a
 * program lock counts. A name lock writes nothing itself and does not count; a named create
 * takes its program's lock under it, which would wait for a dependency change that waits for the
 * name lock's hold.
 */
export function gateProgramWritesV1(
  ids: ProgramIds,
  shared: <T>(operation: () => Promise<T>) => Promise<T>,
): ProgramIds {
  return Object.freeze({
    ...ids,
    exclusive: <T>(programId: ProgramId, operation: () => Promise<T>) =>
      shared(() => ids.exclusive(programId, operation)),
  });
}

type Mark =
  | ProgramMarker
  | { readonly undecodable: ProgramGenerationStoreError; readonly file: string };

export function createProgramIds(ports: ProgramIdsPorts): ProgramIds {
  const mintSuffix = ports.mintSuffix ?? (() => randomToken(SUFFIX_BYTES, "hex"));
  const marks = new Map<ProgramId, Mark>();
  const owners = new Map<ProgramId, string>();
  const invocations = new Map<string, ProgramInvocation>();
  const locks = new Map<ProgramId, Promise<unknown>>();
  const creating = new Map<string, Promise<ProgramMarkedCreateResult>>();
  /** IDs saved in this process. */
  const savedIds = new Set<ProgramId>();
  const names = new Map<string, ProgramId>();
  const programNames = new Map<ProgramId, string>();
  const nameLocks = new Map<string, Promise<unknown>>();
  const nameListeners = new Set<(change: ProgramNameChange) => void>();
  const ownerListeners = new Set<(change: ProgramOwnersChangeV1) => void>();
  let recovered = false;
  let ownersRebuilt = false;
  /**
   * Owners indexed and not yet posted. Until owners are known (nothing reads one before), they post
   * only at the end of each startup rebuild, as one change; after, each posts as it is indexed.
   */
  const unposted: (readonly [ProgramId, string])[] = [];
  let postedKnown = false;

  function postOwners(): void {
    if (unposted.length === 0 && postedKnown === ownersRebuilt) return;
    postedKnown = ownersRebuilt;
    const change: ProgramOwnersChangeV1 = Object.freeze({
      known: ownersRebuilt,
      owners: Object.freeze(unposted.splice(0)),
    });
    for (const listener of [...ownerListeners]) {
      try {
        listener(change);
      } catch {
        /* Observation cannot change an owner. */
      }
    }
  }
  function indexOwner(programId: ProgramId, ownerUserId: string): void {
    if (owners.get(programId) === ownerUserId) return;
    owners.set(programId, ownerUserId);
    unposted.push(Object.freeze([programId, ownerUserId] as const));
    if (ownersRebuilt) postOwners();
  }

  function emitName(change: ProgramNameChange): void {
    for (const listener of [...nameListeners]) {
      try {
        listener(Object.freeze(change));
      } catch {
        /* Observation cannot change a binding. */
      }
    }
  }
  function freeName(programId: ProgramId): void {
    const name = programNames.get(programId);
    if (name === undefined) return;
    const ownerUserId = owners.get(programId) ?? null;
    names.delete(programNameKey(ownerUserId, name));
    programNames.delete(programId);
    emitName({ kind: "freed", name, programId, ownerUserId });
  }
  ports.lifetimes.subscribe((change) => freeName(change.programId));

  function index(programId: ProgramId, marker: ProgramMarker): void {
    marks.set(programId, marker);
    if (marker.ownerUserId !== undefined) indexOwner(programId, marker.ownerUserId);
    for (const key of [
      ...(marker.invocation === null ? [] : [marker.invocation]),
      ...(marker.joinedInvocations ?? []),
    ]) {
      invocations.set(key, Object.freeze({ programId, persistence: marker.persistence }));
    }
  }

  function ephemeral(programId: ProgramId): boolean {
    const mark = marks.get(programId);
    return mark !== undefined && "persistence" in mark && mark.persistence === "ephemeral";
  }

  function ended(programId: ProgramId): ProgramDiagnosticV1 | null {
    if (!ephemeral(programId) || ports.lifetimes.has(programId) || savedIds.has(programId))
      return null;
    return ports.lifetimes.ended(programId) ?? programEndedDiagnostic(programId, "restart");
  }

  function refusal(
    programId: ProgramId,
    live: { readonly settledHead: ProgramRevisionId | null } | "runs",
  ): ProgramDiagnosticV1 | null {
    if (!recovered)
      return programGenerationRefusalDiagnostic("generation-unavailable", programId, null);
    const mark = marks.get(programId);
    if (mark === undefined) return null;
    if ("undecodable" in mark) return generationUnavailable(programId, mark.undecodable, mark.file);
    if (mark.persistence !== "ephemeral") return null;
    if (!ports.lifetimes.has(programId)) return ended(programId);
    if (live === "runs") return null;
    return Object.freeze({
      code: PROGRAM_HEAD_CONFLICT,
      fault: "user" as const,
      message: `Program ${programId} already exists as an unsaved program`,
      repair: Object.freeze({
        id: "refresh-program-head",
        params: Object.freeze({ reason: "exists", programId, currentHead: live.settledHead }),
      }),
    });
  }

  async function taken(programId: ProgramId): Promise<boolean> {
    if (
      marks.has(programId) ||
      ports.lifetimes.has(programId) ||
      ports.lifetimes.ended(programId) !== null
    )
      return true;
    if ((await ports.durable.open(programId)) !== null) return true;
    try {
      return (await ports.generation.open(programId)) !== undefined;
    } catch (error) {
      if (error instanceof ProgramGenerationStoreError) return true;
      throw error;
    }
  }

  const ids: ProgramIds = {
    async recoverNames() {
      const programs = await ports.durable.list();
      // The pointer names the owner of a program whose generation record is absent or unreadable.
      for (const program of programs)
        if (program.ownerUserId !== undefined) indexOwner(program.programId, program.ownerUserId);
      ownersRebuilt = recovered;
      // Serving learns the owners before any name event of this rebuild.
      postOwners();
      for (const program of programs)
        if (program.name !== undefined) ids.bindName(program.name, program.programId);
    },
    ownerOf: (programId) => owners.get(programId) ?? null,
    ownersKnown: () => ownersRebuilt,
    resolveName: (owner, name) => names.get(programNameKey(owner, ownProgramName(name))) ?? null,
    resolveMount: (owner, name) =>
      (owner === null ? null : ids.resolveName(owner, name)) ?? ids.resolveName(null, name),
    nameFor: (programId) => programNames.get(programId) ?? null,
    bindName(name, programId) {
      const owned = ownProgramName(name);
      const ownerUserId = owners.get(programId) ?? null;
      const key = programNameKey(ownerUserId, owned);
      const existing = names.get(key);
      if (existing === programId) return;
      if (existing !== undefined || programNames.has(programId))
        throw new TypeError("Program name binding conflicts; reset the existing name first");
      names.set(key, programId);
      programNames.set(programId, owned);
      emitName({ kind: "bound", name: owned, programId, ownerUserId });
    },
    async exclusiveName(owner, name, operation) {
      const key = programNameKey(owner, ownProgramName(name));
      const previous = nameLocks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = previous.then(() => held);
      nameLocks.set(key, tail);
      await previous;
      try {
        return await operation();
      } finally {
        release();
        if (nameLocks.get(key) === tail) nameLocks.delete(key);
      }
    },
    subscribeNames(listener) {
      nameListeners.add(listener);
      return () => {
        nameListeners.delete(listener);
      };
    },
    subscribeOwners(listener) {
      ownerListeners.add(listener);
      return () => {
        ownerListeners.delete(listener);
      };
    },
    resetName(owner, name) {
      return ids.exclusiveName(owner, name, async () => {
        const programId = ids.resolveName(owner, name);
        if (programId === null) return Object.freeze({ ok: true as const, programId: null });
        try {
          // End waits for an in-flight save and settles its durable outcome before deciding.
          const ended = await ports.lifetimes.end(programId, "released");
          if (!ended.ok) return ended;
          if (ended.persistence === "durable") {
            await ids.exclusive(programId, () => ports.durable.detachName(programId));
            freeName(programId);
          }
          return Object.freeze({ ok: true as const, programId });
        } catch (error) {
          if (!(error instanceof ProgramStoreError)) throw error;
          return Object.freeze({ ok: false as const, programId, diagnostic: error.diagnostic });
        }
      });
    },
    recover(entries) {
      if (recovered) throw new TypeError("Program ID recovery runs once");
      for (const entry of entries) {
        if (entry.kind === "record") {
          if (entry.record.marker !== undefined) index(entry.record.programId, entry.record.marker);
        } else if (entry.programId !== null) {
          marks.set(entry.programId, Object.freeze({ undecodable: entry.error, file: entry.file }));
        }
      }
      recovered = true;
      postOwners();
    },
    recovered: () => recovered,
    async exclusive(programId, operation) {
      const previous = locks.get(programId) ?? Promise.resolve();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = previous.then(() => held);
      locks.set(programId, tail);
      await previous.catch(() => undefined);
      try {
        return await operation();
      } finally {
        release();
        if (locks.get(programId) === tail) locks.delete(programId);
      }
    },
    async mint(hint) {
      for (let attempt = 0; attempt < MINT_ATTEMPTS; attempt++) {
        const programId = mintProgramId(hint, mintSuffix());
        if (!(await taken(programId))) return programId;
      }
      throw new Error(`no free program ID after ${String(MINT_ATTEMPTS)} mints`);
    },
    invocation: (surface, id) => invocations.get(programInvocationKey(surface, id)),
    marked(programId, marker, origin) {
      index(programId, marker);
      if (marker.persistence === "ephemeral") ports.lifetimes.start(programId, origin);
    },
    async settleMarker(programId, marker, origin) {
      if (marks.has(programId)) return true;
      let record;
      try {
        record = await ports.generation.open(programId);
      } catch (error) {
        if (!(error instanceof ProgramGenerationStoreError)) throw error;
        // The marker may be on disk, unread. The ID was minted for this owner alone, so its owner
        // holds either way, and a marked program never reads as a project one.
        if (marker.ownerUserId !== undefined) indexOwner(programId, marker.ownerUserId);
        return false;
      }
      const written = record?.marker;
      if (
        written === undefined ||
        written.persistence !== marker.persistence ||
        written.invocation !== marker.invocation ||
        written.ownerUserId !== marker.ownerUserId
      ) {
        return false;
      }
      ids.marked(programId, written, origin);
      return true;
    },
    ephemeral,
    live: (programId) => ports.lifetimes.has(programId),
    ended,
    saved(programId) {
      savedIds.add(programId);
      ports.lifetimes.saved(programId);
    },
    createRefusal: (programId, settledHead) => refusal(programId, { settledHead }),
    runRefusal: (programId) => refusal(programId, "runs"),
    createMarked(request) {
      // A concurrent repeat of an invocation waits for the first instead of minting another.
      const key = programInvocationKey("conversation", request.invocation);
      const inFlight = creating.get(key);
      if (inFlight !== undefined) return inFlight;
      const owner = request.ownerUserId ?? null;
      const operation = async () => {
        const name = request.name === undefined ? undefined : ownProgramName(request.name);
        // An invocation owns its original identity even if its name was reset and rebound.
        if (invocations.has(key)) return createMarked(request, key);
        const existing = name === undefined ? null : ids.resolveName(owner, name);
        if (existing !== null) {
          try {
            const record = await ports.generation.open(existing);
            if (record?.marker === undefined)
              throw new ProgramGenerationStoreError(
                "not-found",
                "named create target has no marker",
                { programId: existing },
              );
            const marker = {
              ...record.marker,
              joinedInvocations: [...(record.marker.joinedInvocations ?? []), key],
            };
            index(
              existing,
              (await ports.generation.mark(existing, marker, { appendInvocations: true })).marker!,
            );
            return Object.freeze({ ok: true as const, programId: existing, created: false });
          } catch (error) {
            if (!(error instanceof ProgramGenerationStoreError)) throw error;
            // A landed but unconfirmed alias still owns this invocation's identity.
            const written = await ports.generation.open(existing).catch(() => undefined);
            if (written?.marker?.joinedInvocations?.includes(key)) index(existing, written.marker);
            return Object.freeze({
              ok: false as const,
              programId: existing,
              diagnostic: generationUnavailable(existing, error),
            });
          }
        }
        const result = await createMarked(request, key);
        if (name !== undefined) {
          // Bind a fresh marker, including a write that landed without confirmation. An exact
          // invocation replay keeps its identity but never resurrects a reset name.
          const programId = result.ok ? result.programId : invocations.get(key)?.programId;
          if (programId !== undefined) ids.bindName(name, programId);
        }
        return result;
      };
      const created = (
        request.name === undefined ? operation() : ids.exclusiveName(owner, request.name, operation)
      ).finally(() => creating.delete(key));
      creating.set(key, created);
      return created;
    },
  };

  async function createMarked(
    request: { readonly hint: string; readonly ownerUserId?: string },
    key: string,
  ): Promise<ProgramMarkedCreateResult> {
    if (!recovered) {
      return Object.freeze({
        ok: false as const,
        programId: null,
        diagnostic: programGenerationRefusalDiagnostic("generation-unavailable", null, null),
      });
    }
    const existing = invocations.get(key);
    if (existing !== undefined) {
      const diagnostic = ended(existing.programId);
      return Object.freeze(
        diagnostic === null || (await ports.durable.open(existing.programId)) !== null
          ? { ok: true as const, programId: existing.programId, created: false }
          : { ok: false as const, programId: existing.programId, diagnostic },
      );
    }
    const programId = await ids.mint(request.hint);
    return ids.exclusive(programId, async () => {
      const marker: ProgramMarker = Object.freeze({
        persistence: "ephemeral",
        invocation: key,
        ...(request.ownerUserId === undefined ? {} : { ownerUserId: request.ownerUserId }),
      });
      try {
        await ports.generation.mark(programId, marker);
      } catch (error) {
        // The marker did not write, or landed unconfirmed: a retry finds the program if it did.
        if (!(error instanceof ProgramGenerationStoreError)) throw error;
        await ids.settleMarker(programId, marker);
        return Object.freeze({
          ok: false as const,
          programId: null,
          diagnostic: generationUnavailable(programId, error),
        });
      }
      ids.marked(programId, marker);
      return Object.freeze({ ok: true as const, programId, created: true });
    });
  }
  return Object.freeze(ids);
}
