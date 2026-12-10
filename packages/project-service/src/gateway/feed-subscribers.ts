/**
 * The gateway's open feeds, and each client's clock toward its end (Client delivery: Gateway,
 * Clients). A client with no open feed for the grace, counted from its document's serve or its last
 * feed's close, ends through `end`. Every feed opens and closes through this set's `add`, `delete`
 * and `clear`, so the clocks follow the feeds by construction.
 */
import type { ProjectBrowserClientIdV1 } from "@karst/browser-shell/project-browser-protocol";
import type { ProjectBootstrapClock } from "../project-bootstrap-lifetime.js";
import type { Subscriber } from "./shared.js";

/** How long a client lives without an open feed (ruling 9, `plan/archive/ephemeral-program-holders.md`). */
export const PROJECT_BROWSER_CLIENT_GRACE_MS = 600_000;

export class FeedSubscribers extends Set<Subscriber> {
  /** Open feeds per client; a client is absent once its last feed closed. */
  readonly #open = new Map<ProjectBrowserClientIdV1, number>();
  /** The running clock of each client with no open feed, as its cancel function. */
  readonly #clocks = new Map<ProjectBrowserClientIdV1, () => void>();
  readonly #clock: ProjectBootstrapClock;
  readonly #graceMs: number;
  readonly #end: (clientId: ProjectBrowserClientIdV1) => void;
  /** The gateway closed: no clock starts again. */
  #closed = false;

  constructor(
    clock: ProjectBootstrapClock,
    graceMs: number,
    end: (clientId: ProjectBrowserClientIdV1) => void,
  ) {
    super();
    this.#clock = clock;
    this.#graceMs = graceMs;
    this.#end = end;
  }

  override add(subscriber: Subscriber): this {
    if (!this.has(subscriber)) {
      const open = (this.#open.get(subscriber.clientId) ?? 0) + 1;
      this.#open.set(subscriber.clientId, open);
      if (open === 1) this.forget(subscriber.clientId);
    }
    return super.add(subscriber);
  }

  override delete(subscriber: Subscriber): boolean {
    if (!super.delete(subscriber)) return false;
    const open = this.#open.get(subscriber.clientId)! - 1;
    if (open > 0) this.#open.set(subscriber.clientId, open);
    else {
      this.#open.delete(subscriber.clientId);
      this.noFeed(subscriber.clientId);
    }
    return true;
  }

  override clear(): void {
    const clientIds = [...this.#open.keys()];
    super.clear();
    this.#open.clear();
    for (const clientId of clientIds) this.noFeed(clientId);
  }

  /** The client has no open feed from now (its document was just served): its clock starts. */
  noFeed(clientId: ProjectBrowserClientIdV1): void {
    if (this.#closed || this.#open.has(clientId)) return;
    this.forget(clientId);
    this.#clocks.set(
      clientId,
      this.#clock.schedule(this.#graceMs, () => {
        this.#clocks.delete(clientId);
        this.#end(clientId);
      }),
    );
  }

  /** Stops the client's clock: a feed opened, or the gateway forgot the client otherwise. */
  forget(clientId: ProjectBrowserClientIdV1): void {
    this.#clocks.get(clientId)?.();
    this.#clocks.delete(clientId);
  }

  /** Stops every clock: the gateway forgot all its clients. */
  forgetAll(): void {
    for (const cancel of this.#clocks.values()) cancel();
    this.#clocks.clear();
  }

  /** The gateway closed: every clock stops, and none starts again (a feed closing after it). */
  close(): void {
    this.#closed = true;
    this.forgetAll();
  }
}
