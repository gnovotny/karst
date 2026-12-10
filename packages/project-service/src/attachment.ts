import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { agentAttachmentRefused } from "./diagnostics.js";
import type { ProjectAcceptedHeadStatus } from "./control-protocol.js";

/** Live lease identity. Snapshot and composition artifacts exist only in the reply. */
interface ProjectAgentAttachmentLease {
  readonly attachmentId: string;
  readonly credential: string;
  readonly acceptedHead: ProjectAcceptedHeadStatus;
}

interface LiveAgentAttachment extends ProjectAgentAttachmentLease {
  readonly consumed: boolean;
  readonly incarnation: number;
}

export interface BoundAgentAttachment {
  readonly attachmentId: string;
  readonly credential: string;
  readonly incarnation: number;
}

interface AttachmentEntry {
  live: LiveAgentAttachment;
  close: (() => void) | null;
  dying: boolean;
  inFlight: number;
  idleWaiters: Array<() => void>;
}

/** A grant's identity: what a rollback or detach names. */
export interface AgentGrantIdentityV1 {
  readonly attachmentId: string;
  readonly credential: string;
}

/**
 * The registry's state as Helm displays it, whole: the live grant ids in grant order, and every
 * held id (live, then socket-retired). Data; the `agent-attachments` event carries it.
 */
export interface AgentAttachmentsV1 {
  readonly live: readonly string[];
  readonly held: readonly string[];
}

export const NO_AGENT_ATTACHMENTS: AgentAttachmentsV1 = Object.freeze({
  live: Object.freeze([]),
  held: Object.freeze([]),
});

export interface AgentAttachmentRegistry {
  /** The first live grant. */
  readonly live: LiveAgentAttachment | null;
  readonly attachmentIds: readonly string[];
  get(attachmentId: string): LiveAgentAttachment | null;
  /** Authenticate an active or socket-retired grant for an explicit terminal detach. */
  authorize(input: { readonly attachmentId: string; readonly credential: string }): void;
  attach(acceptedHead: ProjectAcceptedHeadStatus): ProjectAgentAttachmentLease;
  consume(credential: string): LiveAgentAttachment;
  isLive(bound: BoundAgentAttachment): boolean;
  beginWork(bound: BoundAgentAttachment): boolean;
  endWork(bound: BoundAgentAttachment): void;
  /** Resolves once the live grant has no tool call in flight, or is no longer held. */
  workDrained(attachmentId: string): Promise<void>;
  bindSocket(bound: BoundAgentAttachment, close: () => void): void;
  /** Roll back an exact unconsumed control grant that was never delivered. */
  rollback(input: { readonly attachmentId: string; readonly credential: string }): boolean;
  /** Returns true only when this call released the named grant's hold, live or socket-retired. */
  detach(input: { readonly attachmentId: string; readonly credential: string }): Promise<boolean>;
  /**
   * Socket-retired grants still held once their detach grace ({@link UndetachedGrantWatch})
   * passed with no `detach-agent`. A late detach, Helm's release of a conversation grant, or a
   * service restart still releases one.
   */
  readonly undetachedIds: readonly string[];
  /** An authorized detach of this grant is under way: its grace no longer runs. */
  detaching(attachmentId: string): void;
  /** Disconnect: retire only the named incarnation after its work drains. */
  release(incarnation: number): Promise<boolean>;
  stop(): void;
  drainAndClear(): Promise<void>;
  clear(): void;
}

/**
 * How long a socket-retired grant waits for its caller's `detach-agent` before it is reported:
 * `karst agent` detaches once its provider process has exited, which can follow the socket's close
 * by a few seconds (a provider that ignores SIGTERM is killed after 5 s).
 */
export const UNDETACHED_GRANT_GRACE_MS = 10_000;

/** Reports a socket-retired grant that no detach released within `graceMs`. */
export interface UndetachedGrantWatch {
  readonly graceMs: number;
  report(attachmentId: string): void;
}

interface RetiredGrant {
  readonly credential: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  undetached: boolean;
}

/**
 * `changed` receives the whole {@link AgentAttachmentsV1} in the task of each change (a grant, a
 * drop or a socket retirement), before the call that made it returns or settles. A consume changes
 * nothing it carries.
 */
export function createAgentAttachmentRegistry(
  socketPath: string,
  changed?: (state: AgentAttachmentsV1) => void,
  watch?: UndetachedGrantWatch,
): AgentAttachmentRegistry {
  const entries = new Map<string, AttachmentEntry>();
  const retired = new Map<string, RetiredGrant>();
  const forget = (attachmentId: string): boolean => {
    const grant = retired.get(attachmentId);
    if (grant === undefined) return false;
    clearTimeout(grant.timer);
    return retired.delete(attachmentId);
  };
  const forgetAll = (): void => {
    for (const grant of retired.values()) clearTimeout(grant.timer);
    retired.clear();
  };
  const incarnations = new Map<number, AttachmentEntry>();
  let nextIncarnation = 0;
  let stopped = false;
  let state = NO_AGENT_ATTACHMENTS;
  const post = (): void => {
    const live = [...entries.keys()];
    state = Object.freeze({
      live: Object.freeze(live),
      held: Object.freeze([...live, ...retired.keys()]),
    });
    changed?.(state);
  };

  const matching = (bound: BoundAgentAttachment): AttachmentEntry | undefined => {
    const entry = entries.get(bound.attachmentId);
    return entry?.live.consumed &&
      entry.live.credential === bound.credential &&
      entry.live.incarnation === bound.incarnation
      ? entry
      : undefined;
  };
  const wakeIdle = (entry: AttachmentEntry): void => {
    if (entry.inFlight !== 0) return;
    const waiters = entry.idleWaiters.splice(0);
    for (const waiter of waiters) waiter();
  };
  const waitForIdle = (entry: AttachmentEntry): Promise<void> =>
    entry.inFlight === 0
      ? Promise.resolve()
      : new Promise((resolve) => {
          entry.idleWaiters.push(resolve);
        });
  const drop = (entry: AttachmentEntry, closeSocket: boolean): boolean => {
    if (entries.get(entry.live.attachmentId) !== entry) return false;
    entries.delete(entry.live.attachmentId);
    incarnations.delete(entry.live.incarnation);
    const close = entry.close;
    entry.close = null;
    // A dropped grant does no more work: nobody waits on it any longer.
    for (const waiter of entry.idleWaiters.splice(0)) waiter();
    if (closeSocket) close?.();
    return true;
  };
  const retire = async (
    entry: AttachmentEntry | undefined,
    closeSocket: boolean,
    tombstone = false,
  ): Promise<boolean> => {
    if (entry === undefined || entries.get(entry.live.attachmentId) !== entry) return false;
    entry.dying = true;
    await waitForIdle(entry);
    if (!drop(entry, closeSocket)) return false;
    // Recorded in the same turn as the drop, so a concurrent detach that loses it finds the tombstone.
    if (tombstone) {
      const attachmentId = entry.live.attachmentId;
      const grant: RetiredGrant = {
        credential: entry.live.credential,
        timer: undefined,
        undetached: false,
      };
      // A closing runtime reports nothing: its close releases every grant.
      if (watch !== undefined && !stopped) {
        grant.timer = setTimeout(() => {
          if (stopped || retired.get(attachmentId) !== grant) return;
          grant.undetached = true;
          watch.report(attachmentId);
        }, watch.graceMs);
        // A held grant never keeps the process alive.
        grant.timer.unref?.();
      }
      retired.set(attachmentId, grant);
    }
    post();
    return true;
  };

  return Object.freeze({
    get live() {
      return entries.values().next().value?.live ?? null;
    },
    get attachmentIds() {
      return state.held;
    },
    get undetachedIds() {
      return [...retired].filter(([, grant]) => grant.undetached).map(([id]) => id);
    },
    get(attachmentId: string) {
      return entries.get(attachmentId)?.live ?? null;
    },
    authorize(input: { readonly attachmentId: string; readonly credential: string }) {
      const credential =
        entries.get(input.attachmentId)?.live.credential ??
        retired.get(input.attachmentId)?.credential;
      if (credential === undefined) {
        throw agentAttachmentRefused(socketPath, "unknown-attachment", "attachment id is not held");
      }
      if (credential !== input.credential) {
        throw agentAttachmentRefused(
          socketPath,
          "invalid-credential",
          "detach credential does not match the attachment",
        );
      }
    },
    attach(acceptedHead: ProjectAcceptedHeadStatus): ProjectAgentAttachmentLease {
      if (stopped) throw agentAttachmentRefused(socketPath, "held", "project runtime is closing");
      const live = Object.freeze({
        attachmentId: `paa1_${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
        credential: globalThis.crypto.randomUUID().replaceAll("-", ""),
        acceptedHead,
        consumed: false,
        incarnation: ++nextIncarnation,
      });
      const entry: AttachmentEntry = {
        live,
        close: null,
        dying: false,
        inFlight: 0,
        idleWaiters: [],
      };
      entries.set(live.attachmentId, entry);
      incarnations.set(live.incarnation, entry);
      post();
      return Object.freeze({
        attachmentId: live.attachmentId,
        credential: live.credential,
        acceptedHead: live.acceptedHead,
      });
    },
    consume(credential: string): LiveAgentAttachment {
      const entry = [...entries.values()].find(
        (candidate) => candidate.live.credential === credential,
      );
      if (entry === undefined) {
        throw agentAttachmentRefused(
          socketPath,
          entries.size === 0 ? "no-live-attachment" : "invalid-credential",
          "agent credential does not match a live attachment",
        );
      }
      if (entry.live.consumed) {
        throw agentAttachmentRefused(
          socketPath,
          "invalid-credential",
          "agent credential has already been consumed",
        );
      }
      if (stopped || entry.dying) {
        throw agentAttachmentRefused(
          socketPath,
          "no-live-attachment",
          "no mutable-agent attachment is live",
        );
      }
      entry.live = Object.freeze({ ...entry.live, consumed: true });
      return entry.live;
    },
    isLive(bound: BoundAgentAttachment): boolean {
      const entry = matching(bound);
      return entry !== undefined && !entry.dying && !stopped;
    },
    beginWork(bound: BoundAgentAttachment): boolean {
      const entry = matching(bound);
      if (entry === undefined || entry.dying || stopped) return false;
      entry.inFlight += 1;
      return true;
    },
    endWork(bound: BoundAgentAttachment): void {
      const entry = matching(bound);
      if (entry === undefined || entry.inFlight === 0) return;
      entry.inFlight -= 1;
      wakeIdle(entry);
    },
    workDrained(attachmentId: string): Promise<void> {
      const entry = entries.get(attachmentId);
      return entry === undefined ? Promise.resolve() : waitForIdle(entry);
    },
    bindSocket(bound: BoundAgentAttachment, close: () => void): void {
      const entry = matching(bound);
      if (entry !== undefined && !entry.dying && !stopped && entry.close === null)
        entry.close = close;
    },
    rollback(input: { readonly attachmentId: string; readonly credential: string }): boolean {
      const entry = entries.get(input.attachmentId);
      if (
        entry === undefined ||
        entry.live.consumed ||
        entry.live.credential !== input.credential ||
        !drop(entry, false)
      )
        return false;
      post();
      return true;
    },
    async detach(input: {
      readonly attachmentId: string;
      readonly credential: string;
    }): Promise<boolean> {
      if (retired.has(input.attachmentId)) {
        this.authorize(input);
        forget(input.attachmentId);
        post();
        return true;
      }
      const entry = entries.get(input.attachmentId);
      if (entry === undefined) {
        throw agentAttachmentRefused(
          socketPath,
          entries.size === 0 ? "no-live-attachment" : "unknown-attachment",
          "attachment id is not live",
        );
      }
      if (entry.live.credential !== input.credential) {
        throw agentAttachmentRefused(
          socketPath,
          "invalid-credential",
          "detach credential does not match the attachment",
        );
      }
      if (await retire(entry, true)) return true;
      // A concurrent socket-loss release won the drain; this terminal detach consumes its tombstone.
      if (!forget(input.attachmentId)) return false;
      post();
      return true;
    },
    async release(incarnation: number): Promise<boolean> {
      return retire(incarnations.get(incarnation), false, true);
    },
    detaching(attachmentId: string) {
      const grant = retired.get(attachmentId);
      if (grant === undefined) return;
      clearTimeout(grant.timer);
      grant.timer = undefined;
    },
    stop() {
      stopped = true;
      for (const grant of retired.values()) {
        clearTimeout(grant.timer);
        grant.timer = undefined;
      }
    },
    async drainAndClear() {
      stopped = true;
      const live = [...entries.values()];
      await Promise.all(live.map((entry) => retire(entry, true)));
      if (retired.size === 0) return;
      forgetAll();
      post();
    },
    clear() {
      stopped = true;
      if (entries.size === 0 && retired.size === 0) return;
      for (const entry of [...entries.values()]) drop(entry, true);
      forgetAll();
      post();
    },
  });
}

/**
 * Releases a Helm conversation's grant, deciding on the registry's live state in the same step:
 * an unconsumed grant (Pi never connected its extension) rolls back exactly; a consumed or
 * socket-retired one detaches. A detach refused as `unknown-attachment` or `no-live-attachment`
 * means socket loss or an earlier release already released it, so the release answers done; any
 * other refusal (`invalid-credential`: Helm holds a wrong credential) propagates. Authoring answers
 * it as one request: Helm's copy of the registry may lag, so it never decides a release.
 *
 * `rollbackAgent` must reach `registry.rollback` before its first `await` (the runtime's does): the
 * check and the rollback then run in one task, so a consume cannot land between them.
 */
export async function releaseAgentGrant(
  registry: Pick<AgentAttachmentRegistry, "get">,
  release: {
    rollbackAgent(grant: AgentGrantIdentityV1): void | Promise<void>;
    detachAgent(grant: AgentGrantIdentityV1): Promise<void>;
  },
  grant: AgentGrantIdentityV1,
): Promise<void> {
  const identity = { attachmentId: grant.attachmentId, credential: grant.credential };
  if (registry.get(grant.attachmentId)?.consumed === false) {
    await release.rollbackAgent(identity);
    return;
  }
  try {
    await release.detachAgent(identity);
  } catch (error) {
    const repair = isProjectDiagnosticError(error) ? error.repair : undefined;
    if (
      repair?.id === "release-or-wait-for-agent-attachment" &&
      (repair.params.reason === "unknown-attachment" ||
        repair.params.reason === "no-live-attachment")
    )
      return;
    throw error;
  }
}
