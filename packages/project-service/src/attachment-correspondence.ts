/**
 * Authored-site rebasing between two accepted bases, for attachment requalification and Helm's
 * selection rebase (`application-site-rebase.ts`).
 *
 * Both read only site pairing (`AttachmentCorrespondenceV1`). This walks
 * accepted history backwards from `to` along each revision's retained direct correspondence
 * index and parts until it reaches `from`, then rebases exactly the requested references forward
 * through every link. A reference follows its target only through `preserve`/`break` rows, and is
 * paired `break` when any link it passed broke: requalification pairs through both, Helm's
 * selection rebase keeps only `preserve`. A `remove` row, a missing row or two rows (ambiguous) are
 * reported as such by each caller; two paths that reach one site are two rows.
 *
 * The walk has no step bound: it ends at `from` or at the project's opening revision, which has
 * no predecessor. Each rebaser caches the links and predecessors it loaded, so successive walks
 * over the same history read each accepted revision once.
 *
 * Outcomes. `paired` carries the rows. `disconnected` means the history between the bases cannot
 * be walked and will not become walkable by retrying: `from` is not an ancestor of `to`, a
 * predecessor roster or a retained index is absent, or a link does not join. Callers report
 * it as a user condition that re-declaring against the current roster repairs. `unavailable`
 * means the history could not be read now (held, or an IO failure) and is retried.
 *
 * The index and parts are content-addressed history values. Missing or corrupt parts refuse
 * with KST_HISTORY_INTEGRITY_FAILED; their absence never becomes a removal.
 */
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { AttachmentCorrespondenceV1 } from "@karst/client-compiler";
import {
  AcceptedProjectCorrespondenceError,
  authoredSiteRefKey,
  readProjectCorrespondencePartRowsV1,
  type StoredAuthoredSiteTransitionRowV1,
  type AuthoredSiteRef,
  type ProjectCorrespondenceIndexV1,
} from "@karst/atlas";

export type AttachmentCorrespondenceHistoryV1 = Pick<
  NativeAcceptedProjectHistory,
  "loadAcceptedRevision" | "loadAuthoredSiteRoster"
>;

export type AttachmentDisconnectedReasonV1 =
  | "not-ancestor"
  | "history-absent"
  | "chain-mismatch"
  | "step-limit";

export type AttachmentRebaseResultV1 =
  | { readonly kind: "paired"; readonly correspondence: AttachmentCorrespondenceV1 }
  | { readonly kind: "disconnected"; readonly reason: AttachmentDisconnectedReasonV1 }
  | { readonly kind: "unavailable" };

interface AttachmentRebaseRequestV1 {
  readonly from: AcceptedProjectRevisionV3;
  readonly to: AcceptedProjectRevisionV3;
  readonly refs: readonly AuthoredSiteRef[];
  /** Optional bound on links walked; unbounded by default. */
  readonly maxSteps?: number;
}

type RetainedCorrespondence = ProjectCorrespondenceIndexV1 & {
  readonly authoredSites: readonly StoredAuthoredSiteTransitionRowV1[];
};

type Selector = Pick<AcceptedProjectRevisionV3, "acceptedRevisionId" | "acceptedRecordId">;
type Head = AcceptedProjectRevisionV3["head"];

const sameHead = (
  left: Head,
  right: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  },
): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;
const sameSelector = (left: Selector, right: Selector): boolean =>
  left.acceptedRevisionId === right.acceptedRevisionId &&
  left.acceptedRecordId === right.acceptedRecordId;

/** Entries each rebaser keeps per cache; well above any history a host walks repeatedly. */
const CACHE_ENTRIES = 8192;

class Disconnected {
  constructor(readonly reason: AttachmentDisconnectedReasonV1) {}
}
class Unavailable {}

function remember<K, V>(cache: Map<K, V>, key: K, value: V): V {
  cache.set(key, value);
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  return value;
}

export type AttachmentSiteRebaserV1 = (
  request: AttachmentRebaseRequestV1,
) => Promise<AttachmentRebaseResultV1>;

/** A rebaser over one project's accepted history, caching every link and predecessor it reads. */
export function createAttachmentSiteRebaserV1(
  history: AttachmentCorrespondenceHistoryV1,
): AttachmentSiteRebaserV1 {
  /** Direct correspondence into an accepted record, by its record id. */
  const links = new Map<string, RetainedCorrespondence>();
  /** Accepted record by roster id. */
  const predecessors = new Map<string, AcceptedProjectRevisionV3>();

  async function directLink(accepted: AcceptedProjectRevisionV3): Promise<RetainedCorrespondence> {
    const cached = links.get(accepted.acceptedRecordId);
    if (cached !== undefined) return cached;
    const id = accepted.authoredSites.correspondenceId;
    // An opening revision has no predecessor: `from` was never on this chain.
    if (id === undefined) throw new Disconnected("not-ancestor");
    const loaded = await history.loadAcceptedRevision({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    });
    if (loaded.kind === "held") throw new Unavailable();
    if (loaded.kind !== "loaded") throw new Disconnected("history-absent");
    if (!sameSelector(loaded.value, accepted)) throw new Disconnected("chain-mismatch");
    // History decoded the index and parts once when it loaded this revision.
    const correspondence = loaded.material.correspondence;
    if (correspondence === undefined) throw new Disconnected("history-absent");
    const index = correspondence.index;
    if (
      index.kind !== "direct" ||
      index.correspondenceId !== id ||
      index.nextRosterId !== accepted.authoredSites.rosterId ||
      !sameHead(accepted.head, index.toHead)
    ) {
      throw new Disconnected("chain-mismatch");
    }
    const parts = new Map(correspondence.parts.map((part) => [part.partId, part]));
    const authoredSites = readProjectCorrespondencePartRowsV1(index, (id) => parts.get(id));
    return remember(links, accepted.acceptedRecordId, Object.freeze({ ...index, authoredSites }));
  }

  async function predecessor(
    link: ProjectCorrespondenceIndexV1,
  ): Promise<AcceptedProjectRevisionV3> {
    let previous = predecessors.get(link.previousRosterId);
    if (previous === undefined) {
      const loaded = await history.loadAuthoredSiteRoster(link.previousRosterId);
      if (loaded.kind === "held") throw new Unavailable();
      if (loaded.kind !== "loaded") throw new Disconnected("history-absent");
      previous = remember(predecessors, link.previousRosterId, loaded.value);
    }
    if (
      previous.authoredSites.rosterId !== link.previousRosterId ||
      !sameHead(previous.head, link.fromHead)
    ) {
      throw new Disconnected("chain-mismatch");
    }
    return previous;
  }

  return async (request) => {
    const walked: RetainedCorrespondence[] = [];
    try {
      let cursor = request.to;
      while (!sameSelector(cursor, request.from)) {
        if (request.maxSteps !== undefined && walked.length >= request.maxSteps)
          throw new Disconnected("step-limit");
        const link = await directLink(cursor);
        walked.push(link);
        if (
          link.previousRosterId === request.from.authoredSites.rosterId &&
          sameHead(request.from.head, link.fromHead)
        )
          break;
        cursor = await predecessor(link);
      }
    } catch (error) {
      if (error instanceof AcceptedProjectCorrespondenceError) throw error;
      if (error instanceof Disconnected)
        return Object.freeze({ kind: "disconnected", reason: error.reason });
      return Object.freeze({ kind: "unavailable" });
    }
    return Object.freeze({
      kind: "paired",
      correspondence: rebaseThrough(walked.reverse(), request.refs),
    });
  };
}

/**
 * Rebase `refs` forward through `links` (oldest first). Each path a ref takes is one row: a site
 * reached through any `break` link is paired `break`, identical `next` rows of one previous site in
 * one link (one declaring site with several binders) are one path, and paths that converge on one
 * site from different sites stay separate rows, so callers see the ambiguity. A site a row reached
 * that has no row in the next link reached nothing there, as an unpaired site is removed.
 */
function rebaseThrough(
  links: readonly RetainedCorrespondence[],
  refs: readonly AuthoredSiteRef[],
): AttachmentCorrespondenceV1 {
  const rows: AttachmentCorrespondenceV1["authoredSites"][number][] = [];
  for (const ref of refs) {
    // Each path `ref` has taken: the site it reached, and whether a `break` row led there.
    let current: readonly { readonly site: AuthoredSiteRef; readonly broke: boolean }[] = [
      { site: ref, broke: false },
    ];
    let removed = false;
    for (const [index, link] of links.entries()) {
      const next: { site: AuthoredSiteRef; broke: boolean }[] = [];
      for (const { site, broke } of current) {
        const key = authoredSiteRefKey(site);
        const reached = new Map<string, { site: AuthoredSiteRef; broke: boolean }>();
        let paired = false;
        for (const row of link.authoredSites) {
          if (row.kind === "add" || authoredSiteRefKey(row.previous) !== key) continue;
          paired = true;
          if (row.kind === "remove") {
            removed = true;
            continue;
          }
          const nextKey = authoredSiteRefKey(row.next);
          reached.set(nextKey, {
            site: row.next,
            broke: broke || row.kind === "break" || reached.get(nextKey)?.broke === true,
          });
        }
        // `ref` itself without a row is not a site of `from`'s roster: callers report no row.
        if (!paired && index > 0) removed = true;
        next.push(...reached.values());
      }
      current = next;
      if (current.length === 0) break;
    }
    for (const { site, broke } of current) {
      rows.push(
        Object.freeze({
          kind: broke ? ("break" as const) : ("preserve" as const),
          previous: ref,
          next: site,
        }),
      );
    }
    if (removed) rows.push(Object.freeze({ kind: "remove" as const, previous: ref }));
  }
  return Object.freeze({ authoredSites: Object.freeze(rows) });
}
