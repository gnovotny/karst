import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OwnedDirectory, ProcessIdentity } from "@karst/os";
import { nodeOwnedDirectory, nodeProcessIdentity } from "@karst/os/node";

import { WorkingStateContentError } from "./working-state.js";

type ProviderSessionKind = "pi" | "claude";

interface ProviderProcessIdentity {
  readonly pid: number;
  readonly start: string;
}

interface SessionClaim {
  readonly provider: ProviderSessionKind;
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly owner: ProviderProcessIdentity;
  readonly child?: ProviderProcessIdentity;
}

interface TransitionReservation {
  readonly provider: ProviderSessionKind;
  readonly attachmentId: string;
  readonly token: string;
  readonly owner: ProviderProcessIdentity;
  readonly child?: ProviderProcessIdentity;
}

interface ClaimStore {
  readonly schema: "karst.project/provider-session-claims/1";
  readonly claims: readonly SessionClaim[];
  readonly transitions: readonly TransitionReservation[];
}

const SCHEMA = "karst.project/provider-session-claims/1" as const;
/**
 * The store's file in the `.karst` directory. Claims whose content cannot be read are working
 * state: the opener moves the file aside (`openWorkingState`).
 */
export const PROVIDER_SESSION_CLAIMS_FILE = "provider-session-claims.json";
/**
 * What setting the claims aside costs (HUMAN 2026-11-24 keeps them under the rule): a provider
 * process that survived a crash holds a claim no longer known, so a new run may share its chat file.
 */
export const PROVIDER_CLAIMS_SET_ASIDE_RISK =
  "A provider process that outlived a crash is no longer known and may now share a chat file with a new run";

/** A refusal never authorizes the caller to open or write the provider's session file. */
export class ProviderSessionClaimError extends Error {
  constructor(
    readonly reason: "session-in-use" | "transition-in-use" | "claim-invalid",
    detail: string,
  ) {
    super(`provider session claim refused (${reason}): ${detail}`);
    this.name = "ProviderSessionClaimError";
  }
}

function ownId(value: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 512 ||
    value.includes("\0")
  ) {
    throw new ProviderSessionClaimError("claim-invalid", "session id is invalid");
  }
  return value;
}

function ownAttachment(value: string): string {
  if (!/^paa1_[0-9a-f]{32}$/u.test(value)) {
    throw new ProviderSessionClaimError("claim-invalid", "attachment id is invalid");
  }
  return value;
}

function ownProvider(value: ProviderSessionKind): ProviderSessionKind {
  if (value !== "pi" && value !== "claude") {
    throw new ProviderSessionClaimError("claim-invalid", "provider is invalid");
  }
  return value;
}

type ProcessStartTimes = Pick<ProcessIdentity, "startTime">;

/** Kernel start time distinguishes a reused PID from the process that held a claim. */
async function providerProcessIdentity(
  pid: number,
  processIdentity: ProcessStartTimes = nodeProcessIdentity,
): Promise<ProviderProcessIdentity | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    const start = await processIdentity.startTime(pid);
    return start === null ? undefined : Object.freeze({ pid, start });
  } catch {
    return undefined;
  }
}

async function processStillOwns(
  processIdentity: ProcessStartTimes,
  identity: ProviderProcessIdentity,
): Promise<boolean | undefined> {
  if (process.platform !== "linux") return undefined;
  try {
    const start = await processIdentity.startTime(identity.pid);
    return start === null ? false : start === identity.start;
  } catch {
    return undefined;
  }
}

/**
 * A provider child recorded with this process's pid is an in-process session (the Pi Worker) or a
 * dead earlier process that held the pid. Its end is proven by the caller, which releases only after
 * the session's `close`; `/proc` cannot prove it.
 */
function inProcess(pid: number): boolean {
  return pid === process.pid;
}

async function processIsAbsent(processIdentity: ProcessStartTimes, pid: number): Promise<boolean> {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    return (await processIdentity.startTime(pid)) === null;
  } catch {
    return false;
  }
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function ownProcess(value: unknown): ProviderProcessIdentity {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("process identity is invalid");
  const row = value as Record<string, unknown>;
  if (
    !exactKeys(row, ["pid", "start"]) ||
    !Number.isSafeInteger(row.pid) ||
    Number(row.pid) <= 0 ||
    typeof row.start !== "string" ||
    !/^\d+$/u.test(row.start)
  )
    throw new Error("process identity is invalid");
  return Object.freeze({ pid: Number(row.pid), start: row.start });
}

function ownStore(value: unknown): ClaimStore {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("claim store is invalid");
  const row = value as Record<string, unknown>;
  if (
    !exactKeys(row, ["schema", "claims", "transitions"]) ||
    row.schema !== SCHEMA ||
    !Array.isArray(row.claims) ||
    !Array.isArray(row.transitions)
  )
    throw new Error("claim store is invalid");
  const claims = row.claims.map((value: unknown): SessionClaim => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new Error("claim is invalid");
    const item = value as Record<string, unknown>;
    if (
      !exactKeys(
        item,
        Object.hasOwn(item, "child")
          ? ["provider", "sessionId", "attachmentId", "owner", "child"]
          : ["provider", "sessionId", "attachmentId", "owner"],
      )
    )
      throw new Error("claim is invalid");
    return Object.freeze({
      provider: ownProvider(item.provider as ProviderSessionKind),
      sessionId: ownId(item.sessionId as string),
      attachmentId: ownAttachment(item.attachmentId as string),
      owner: ownProcess(item.owner),
      ...(Object.hasOwn(item, "child") ? { child: ownProcess(item.child) } : {}),
    });
  });
  const transitions = row.transitions.map((value: unknown): TransitionReservation => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new Error("transition is invalid");
    const item = value as Record<string, unknown>;
    if (
      !exactKeys(
        item,
        Object.hasOwn(item, "child")
          ? ["provider", "attachmentId", "token", "owner", "child"]
          : ["provider", "attachmentId", "token", "owner"],
      ) ||
      typeof item.token !== "string" ||
      !/^[0-9a-f]{32}$/u.test(item.token)
    )
      throw new Error("transition is invalid");
    return Object.freeze({
      provider: ownProvider(item.provider as ProviderSessionKind),
      attachmentId: ownAttachment(item.attachmentId as string),
      token: item.token,
      owner: ownProcess(item.owner),
      ...(Object.hasOwn(item, "child") ? { child: ownProcess(item.child) } : {}),
    });
  });
  const keys = claims.map((claim) => `${claim.provider}\0${claim.sessionId}`);
  if (
    new Set(keys).size !== keys.length ||
    new Set(transitions.map((item) => item.token)).size !== transitions.length ||
    new Set(transitions.map((item) => item.provider)).size !== transitions.length
  ) {
    throw new Error("claim store contains duplicate identities");
  }
  return Object.freeze({
    schema: SCHEMA,
    claims: Object.freeze(claims),
    transitions: Object.freeze(transitions),
  });
}

async function persist(
  path: string,
  store: ClaimStore,
  directoryPort: Pick<OwnedDirectory, "openPath">,
): Promise<void> {
  const temporary = `${path}.${globalThis.crypto.randomUUID().replaceAll("-", "")}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  let written = false;
  try {
    await file.writeFile(JSON.stringify(store));
    await file.sync();
    written = true;
  } finally {
    await file.close().catch(() => undefined);
    if (!written) await unlink(temporary).catch(() => undefined);
  }
  try {
    await rename(temporary, path);
    const directory = await directoryPort.openPath(
      dirname(path),
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

export interface ProviderSessionClaims {
  readonly count: number;
  hasClaimsForAttachment(attachmentId: string): boolean;
  heldForAttachment(
    attachmentId: string,
  ): { readonly provider: ProviderSessionKind; readonly sessionId?: string } | undefined;
  /** Claim before an existing provider session is opened. */
  claim(input: {
    readonly provider: ProviderSessionKind;
    readonly sessionId: string;
    readonly attachmentId: string;
    readonly ownerPid: number;
  }): Promise<void>;
  /** Record a spawned process before treating a later service restart as safe to reclaim. */
  bindChild(input: {
    readonly provider: ProviderSessionKind;
    readonly sessionId: string;
    readonly attachmentId: string;
    readonly childPid: number;
  }): Promise<void>;
  /** Hold new claims while Pi creates a New/Fork identity before session_start. */
  reserveTransition(input: {
    readonly provider: ProviderSessionKind;
    readonly attachmentId: string;
    readonly ownerPid: number;
  }): Promise<string>;
  bindTransitionChild(input: {
    readonly attachmentId: string;
    readonly token: string;
    readonly childPid: number;
  }): Promise<void>;
  finishTransition(input: {
    readonly attachmentId: string;
    readonly token: string;
    readonly sessionId: string;
    readonly childPid?: number;
  }): Promise<void>;
  /** Only the launch path that knows no provider child was spawned may use this. */
  abandonUnlaunched(attachmentId: string): Promise<void>;
  /** Settle a spawned New/Fork that failed before it reported an exact session id. */
  releaseUnboundAfterExit(input: {
    readonly attachmentId: string;
    readonly childPid: number;
  }): Promise<void>;
  releaseAttachment(attachmentId: string): Promise<void>;
  owner(provider: ProviderSessionKind, sessionId: string): string | undefined;
}

/** The project service is the sole writer under its project Mutation Lease. */
export async function openProviderSessionClaims(
  karstDirectory: string,
  processIdentity: ProcessStartTimes = nodeProcessIdentity,
  directoryPort: Pick<OwnedDirectory, "openPath"> = nodeOwnedDirectory,
): Promise<ProviderSessionClaims> {
  const path = join(karstDirectory, PROVIDER_SESSION_CLAIMS_FILE);
  await mkdir(karstDirectory, { recursive: true, mode: 0o700 });
  const stat = await lstat(karstDirectory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("provider claim directory is invalid");
  let store: ClaimStore;
  let text: string | undefined;
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink())
      throw new WorkingStateContentError("provider claim store is not a regular file");
    text = await readFile(path, "utf8");
  } catch (error) {
    if (
      error === null ||
      typeof error !== "object" ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
  if (text === undefined) {
    store = Object.freeze({
      schema: SCHEMA,
      claims: Object.freeze([]),
      transitions: Object.freeze([]),
    });
  } else {
    try {
      store = ownStore(JSON.parse(text));
    } catch (error) {
      throw new WorkingStateContentError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
  }
  let tail = Promise.resolve();
  let writeUnconfirmed = false;
  const serial = async <T>(operation: () => Promise<T>): Promise<T> => {
    const prior = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      if (writeUnconfirmed) throw new Error("provider claim store write is unconfirmed");
      return await operation();
    } finally {
      release();
    }
  };
  const replace = async (next: ClaimStore): Promise<void> => {
    try {
      await persist(path, next, directoryPort);
      store = next;
    } catch (error) {
      writeUnconfirmed = true;
      throw error;
    }
  };
  const liveOrUnknown = async (claim: SessionClaim): Promise<boolean> => {
    const owner = await processStillOwns(processIdentity, claim.owner);
    const child =
      claim.child === undefined ? undefined : await processStillOwns(processIdentity, claim.child);
    return owner !== false || child !== false;
  };
  // Only a dead recorded owner and a dead recorded child prove a crashed claim stale. A missing
  // child identity can mean a crash between spawn and bind, so it remains a visible hold.
  const retainedClaims: SessionClaim[] = [];
  for (const claim of store.claims) {
    if (await liveOrUnknown(claim)) retainedClaims.push(claim);
  }
  const retainedTransitions: TransitionReservation[] = [];
  for (const transition of store.transitions) {
    const owner = await processStillOwns(processIdentity, transition.owner);
    const child =
      transition.child === undefined
        ? undefined
        : await processStillOwns(processIdentity, transition.child);
    if (owner !== false || child !== false) retainedTransitions.push(transition);
  }
  if (
    retainedClaims.length !== store.claims.length ||
    retainedTransitions.length !== store.transitions.length
  ) {
    await replace(
      Object.freeze({
        schema: SCHEMA,
        claims: Object.freeze(retainedClaims),
        transitions: Object.freeze(retainedTransitions),
      }),
    );
  }
  const api: ProviderSessionClaims = {
    get count() {
      return store.claims.length + store.transitions.length;
    },
    hasClaimsForAttachment(attachmentId) {
      return (
        store.claims.some((entry) => entry.attachmentId === attachmentId) ||
        store.transitions.some((entry) => entry.attachmentId === attachmentId)
      );
    },
    heldForAttachment(attachmentId) {
      const claim = store.claims.find((entry) => entry.attachmentId === attachmentId);
      if (claim !== undefined)
        return Object.freeze({ provider: claim.provider, sessionId: claim.sessionId });
      const transition = store.transitions.find((entry) => entry.attachmentId === attachmentId);
      return transition === undefined
        ? undefined
        : Object.freeze({ provider: transition.provider });
    },
    claim: (input) =>
      serial(async () => {
        const provider = ownProvider(input.provider);
        const sessionId = ownId(input.sessionId);
        const attachmentId = ownAttachment(input.attachmentId);
        if (
          store.transitions.some(
            (entry) => entry.provider === provider && entry.attachmentId !== attachmentId,
          )
        ) {
          throw new ProviderSessionClaimError(
            "transition-in-use",
            "a provider transition is creating a session",
          );
        }
        const existing = store.claims.find(
          (entry) => entry.provider === provider && entry.sessionId === sessionId,
        );
        if (existing !== undefined) {
          if (existing.attachmentId === attachmentId) return;
          if (await liveOrUnknown(existing)) {
            throw new ProviderSessionClaimError(
              "session-in-use",
              "another live or unverified process owns this conversation",
            );
          }
        }
        const owner = await providerProcessIdentity(input.ownerPid, processIdentity);
        if (owner === undefined)
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "owner process identity is unavailable",
          );
        const siblingChild = store.claims.find(
          (entry) => entry.attachmentId === attachmentId && entry.child !== undefined,
        )?.child;
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: Object.freeze([
              ...store.claims.filter((entry) => entry !== existing),
              Object.freeze({
                provider,
                sessionId,
                attachmentId,
                owner,
                ...(siblingChild === undefined ? {} : { child: siblingChild }),
              }),
            ]),
            transitions: store.transitions,
          }),
        );
      }),
    bindChild: (input) =>
      serial(async () => {
        const claim = store.claims.find(
          (entry) =>
            entry.provider === input.provider &&
            entry.sessionId === input.sessionId &&
            entry.attachmentId === input.attachmentId,
        );
        if (claim === undefined)
          throw new ProviderSessionClaimError("claim-invalid", "the named exact claim is absent");
        const child = await providerProcessIdentity(input.childPid, processIdentity);
        if (child === undefined)
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "child process identity is unavailable",
          );
        if (
          store.claims.some(
            (entry) =>
              entry.attachmentId === input.attachmentId &&
              entry.child !== undefined &&
              (entry.child.pid !== child.pid || entry.child.start !== child.start),
          )
        ) {
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "an attachment cannot bind two provider processes",
          );
        }
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: Object.freeze(
              store.claims.map((entry) =>
                entry.attachmentId === input.attachmentId
                  ? Object.freeze({ ...entry, child })
                  : entry,
              ),
            ),
            transitions: store.transitions,
          }),
        );
      }),
    reserveTransition: (input) =>
      serial(async () => {
        const provider = ownProvider(input.provider);
        const attachmentId = ownAttachment(input.attachmentId);
        if (store.transitions.some((entry) => entry.provider === provider)) {
          throw new ProviderSessionClaimError(
            "transition-in-use",
            "another provider transition is pending",
          );
        }
        const owner = await providerProcessIdentity(input.ownerPid, processIdentity);
        if (owner === undefined)
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "owner process identity is unavailable",
          );
        const token = globalThis.crypto.randomUUID().replaceAll("-", "");
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: store.claims,
            transitions: Object.freeze([
              ...store.transitions,
              Object.freeze({ provider, attachmentId, token, owner }),
            ]),
          }),
        );
        return token;
      }),
    bindTransitionChild: (input) =>
      serial(async () => {
        const attachmentId = ownAttachment(input.attachmentId);
        const reservation = store.transitions.find(
          (entry) => entry.token === input.token && entry.attachmentId === attachmentId,
        );
        if (reservation === undefined)
          throw new ProviderSessionClaimError("claim-invalid", "transition reservation is absent");
        const child = await providerProcessIdentity(input.childPid, processIdentity);
        if (child === undefined)
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "child process identity is unavailable",
          );
        if (
          reservation.child !== undefined &&
          (reservation.child.pid !== child.pid || reservation.child.start !== child.start)
        ) {
          throw new ProviderSessionClaimError("claim-invalid", "transition child identity changed");
        }
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: store.claims,
            transitions: Object.freeze(
              store.transitions.map((entry) =>
                entry === reservation ? Object.freeze({ ...entry, child }) : entry,
              ),
            ),
          }),
        );
      }),
    finishTransition: (input) =>
      serial(async () => {
        const attachmentId = ownAttachment(input.attachmentId);
        const reservation = store.transitions.find(
          (entry) => entry.token === input.token && entry.attachmentId === attachmentId,
        );
        if (reservation === undefined)
          throw new ProviderSessionClaimError("claim-invalid", "transition reservation is absent");
        const sessionId = ownId(input.sessionId);
        const occupied = store.claims.find(
          (entry) => entry.provider === reservation.provider && entry.sessionId === sessionId,
        );
        if (
          occupied !== undefined &&
          occupied.attachmentId !== reservation.attachmentId &&
          (await liveOrUnknown(occupied))
        ) {
          throw new ProviderSessionClaimError(
            "session-in-use",
            "another live or unverified process owns this conversation",
          );
        }
        const child =
          input.childPid === undefined
            ? reservation.child
            : await providerProcessIdentity(input.childPid, processIdentity);
        if (input.childPid !== undefined && child === undefined)
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "child process identity is unavailable",
          );
        if (
          reservation.child !== undefined &&
          child !== undefined &&
          (reservation.child.pid !== child.pid || reservation.child.start !== child.start)
        ) {
          throw new ProviderSessionClaimError("claim-invalid", "transition child identity changed");
        }
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: Object.freeze([
              ...store.claims.filter(
                (entry) =>
                  entry !== occupied &&
                  !(
                    entry.provider === reservation.provider &&
                    entry.attachmentId === reservation.attachmentId
                  ),
              ),
              Object.freeze({
                provider: reservation.provider,
                sessionId,
                attachmentId: reservation.attachmentId,
                owner: reservation.owner,
                ...(child === undefined ? {} : { child }),
              }),
            ]),
            transitions: Object.freeze(store.transitions.filter((entry) => entry !== reservation)),
          }),
        );
      }),
    abandonUnlaunched: (attachmentId) =>
      serial(async () => {
        ownAttachment(attachmentId);
        if (
          store.claims.some(
            (entry) => entry.attachmentId === attachmentId && entry.child !== undefined,
          )
        ) {
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "a child was already bound to this attachment",
          );
        }
        if (
          store.transitions.some(
            (entry) => entry.attachmentId === attachmentId && entry.child !== undefined,
          )
        ) {
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "a transition child was already bound to this attachment",
          );
        }
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: Object.freeze(
              store.claims.filter((entry) => entry.attachmentId !== attachmentId),
            ),
            transitions: Object.freeze(
              store.transitions.filter((entry) => entry.attachmentId !== attachmentId),
            ),
          }),
        );
      }),
    releaseUnboundAfterExit: (input) =>
      serial(async () => {
        ownAttachment(input.attachmentId);
        const reservation = store.transitions.find(
          (entry) => entry.attachmentId === input.attachmentId,
        );
        const claims = store.claims.filter((entry) => entry.attachmentId === input.attachmentId);
        if (reservation === undefined && claims.length === 0) {
          return;
        }
        const recordedChildren = [reservation?.child, ...claims.map((entry) => entry.child)].filter(
          (entry): entry is ProviderProcessIdentity => entry !== undefined,
        );
        if (recordedChildren.some((child) => child.pid !== input.childPid)) {
          throw new ProviderSessionClaimError(
            "claim-invalid",
            "recorded child does not match the reported process",
          );
        }
        const provenExited =
          recordedChildren.length === 0
            ? inProcess(input.childPid) || (await processIsAbsent(processIdentity, input.childPid))
            : (
                await Promise.all(
                  recordedChildren.map(
                    async (child) =>
                      inProcess(child.pid) ||
                      (await processStillOwns(processIdentity, child)) === false,
                  ),
                )
              ).every(Boolean);
        if (!provenExited) {
          throw new ProviderSessionClaimError(
            "transition-in-use",
            "transition child exit is not proven",
          );
        }
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: Object.freeze(
              store.claims.filter((entry) => entry.attachmentId !== input.attachmentId),
            ),
            transitions: Object.freeze(
              store.transitions.filter((entry) => entry.attachmentId !== input.attachmentId),
            ),
          }),
        );
      }),
    releaseAttachment: (attachmentId) =>
      serial(async () => {
        ownAttachment(attachmentId);
        if (store.transitions.some((entry) => entry.attachmentId === attachmentId)) {
          throw new ProviderSessionClaimError(
            "transition-in-use",
            "provider transition did not bind an exact session",
          );
        }
        for (const claim of store.claims.filter((entry) => entry.attachmentId === attachmentId)) {
          if (
            claim.child === undefined ||
            (!inProcess(claim.child.pid) &&
              (await processStillOwns(processIdentity, claim.child)) !== false)
          ) {
            throw new ProviderSessionClaimError(
              "session-in-use",
              "provider process exit is not proven",
            );
          }
        }
        await replace(
          Object.freeze({
            schema: SCHEMA,
            claims: Object.freeze(
              store.claims.filter((entry) => entry.attachmentId !== attachmentId),
            ),
            transitions: Object.freeze(
              store.transitions.filter((entry) => entry.attachmentId !== attachmentId),
            ),
          }),
        );
      }),
    owner(provider, sessionId) {
      return store.claims.find(
        (entry) => entry.provider === provider && entry.sessionId === sessionId,
      )?.attachmentId;
    },
  };
  return Object.freeze(api);
}
