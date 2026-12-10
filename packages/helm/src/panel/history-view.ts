// History's view selection outside History's panel: the dock's View revision and Back to latest, and a
// Send's return to the latest revision. What shows is read from History's status, as History's panel
// reads it, and a change goes through History's own `view_revision`, so History's bar ("Viewing #N ·
// authoring paused") and its rules apply unchanged. Plain TS.
//
// A Send while an older revision shows does not send (HUMAN ruling, two steps): it asks History for
// the latest, whose promotion reloads every open document, and the draft stays through the composer
// store's own persistence. Before asking, it leaves a per-tab marker (`ReturnMarker`: the chat, its
// attachment count and the time). The next document reads it once into page memory
// (`ReturnRecord`) and removes it from storage at History's first status; while that status read
// latest, every composer showing the chat's draft says "Back on the latest revision. Try again."
// until a send from that chat, a Dismiss or an edit uses the record up. Nothing is sent by itself.
// While the latest shows and no view runs on the page, a send goes. The sends that pass no
// composer take the same return (`returnFirst`): a question's or the classifier's answer, a
// replay's Play.

import type {
  BrowserHistoryRequestV1,
  BrowserHistoryStatusV1,
} from "@karst/authoring-surface/project-history-browser";
import type { ActivityTurn } from "@karst/chat/activity-model";
import type { QuestionChannel } from "@karst/chat/program-question";
import type { HelmConnection } from "@karst/chat/state";
import { createTabStorage, type TabStorage } from "@karst/chat/tab-storage";
import { createSignal, onCleanup, type Accessor } from "solid-js";

import {
  historyViewsInFlight,
  RELOAD_WAIT_MS,
  watchHistoryViews,
  type HistoryChannel,
  type HistoryCommandResult,
} from "./history-channel";
import { operationId } from "./history-restore";
import { revisionPages, type HistorySelector, type RevisionPageRead } from "./history-undo";

export type ViewTarget = Extract<BrowserHistoryRequestV1, { kind: "view_revision" }>["target"];
type Selection = BrowserHistoryStatusV1["selection"];

/** History's `view_revision` for `target`, under a fresh operation id: the request its panel sends. */
function viewRequest(target: ViewTarget): BrowserHistoryRequestV1 {
  return { kind: "view_revision", operationId: operationId(), target };
}

const LATEST: ViewTarget = Object.freeze({ kind: "latest" });

/** How long a Send waits for History's first status. */
const STATUS_WAIT_MS = 5_000;
/** How long the return's marker shows its line in the next document. */
export const RETURN_MARKER_MS = 60_000;
/** The tab storage key of the return's marker. */
export const RETURN_MARKER_KEY = "karst.helm.returned-to-latest.v1";
/** The page memory of the marker, shared by every panel and bundle of the document. */
const PAGE_RETURN = Symbol.for("karst.helm.returned-to-latest.v1");

/** What a composer says: why a message stays unsent, and the line after the return's reload. */
export const SEND_LINES = Object.freeze({
  switching: "Not sent: the page is switching revisions.",
  noStatus: "Not sent: couldn't tell which revision the page shows.",
  failed: "Not sent: couldn't return to the latest revision.",
  noReload: "Not sent: the page didn't reload. Reload it, then send.",
  returned: "Back on the latest revision. Try again.",
  returnedAttachments: "Back on the latest revision. Add the attachments again.",
});

/** A Send returned this chat (null: the new chat's draft) to the latest at `at`, ms since the epoch. */
export interface ReturnMarker {
  readonly chat: string | null;
  /** The draft's attachments, which the reload drops. */
  readonly attachments: number;
  readonly at: number;
}

/** The stored marker; null for anything else. */
export function decodeReturnMarker(raw: string | null): ReturnMarker | null {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<ReturnMarker> | null;
    return value !== null &&
      (value.chat === null || typeof value.chat === "string") &&
      typeof value.attachments === "number" &&
      typeof value.at === "number"
      ? { chat: value.chat, attachments: value.attachments, at: value.at }
      : null;
  } catch {
    return null;
  }
}

/**
 * The line a composer showing `chat`'s draft says after the return's reload, or null: the marker
 * names that chat, is under `RETURN_MARKER_MS` old, and History's first status read latest
 * (`first`). Attachments the reload dropped are named.
 */
export function returnedLine(
  marker: ReturnMarker | null,
  first: Selection | null,
  chat: string | null,
  now: number,
): string | null {
  if (
    marker === null ||
    first?.mode !== "latest" ||
    marker.chat !== chat ||
    now < marker.at ||
    now - marker.at > RETURN_MARKER_MS
  )
    return null;
  return marker.attachments > 0 ? SEND_LINES.returnedAttachments : SEND_LINES.returned;
}

/**
 * The previous document's marker in this one's memory: read once, before any panel's first status
 * removes it from storage; `first` is History's first status's selection on the page, and `used`
 * ends the line (a send from the chat, a Dismiss, an edit).
 */
export interface ReturnRecord {
  readonly marker: ReturnMarker | null;
  first: Selection | null;
  used: boolean;
}

type PageReturnHolder = { [PAGE_RETURN]?: ReturnRecord };

/**
 * What History's answer to a return means: null when it selected the latest and the reload that
 * brings it is due; else the reason, `definite` when History said no (refused, held, another
 * revision on show) rather than the answer being lost.
 */
export function returnReason(
  outcome: HistoryCommandResult,
): { readonly reason: string; readonly definite: boolean } | null {
  if (outcome.kind === "refused") return { reason: coded(outcome.diagnostics), definite: true };
  // The route decodes a view request's answer as a view; anything else is no answer to it.
  if (outcome.kind === "unknown" || outcome.value.kind !== "view")
    return { reason: SEND_LINES.failed, definite: false };
  const value = outcome.value;
  if ((value.currentSelection ?? value.selection).mode !== "latest")
    return { reason: SEND_LINES.failed, definite: true };
  const activation = value.activation;
  return typeof activation === "object" && activation.kind === "held"
    ? { reason: coded(activation.diagnostics), definite: true }
    : null;
}

/** The failed line with the diagnostics' codes, when there are any. */
function coded(rows: readonly { readonly code: string }[] | undefined): string {
  return rows === undefined || rows.length === 0
    ? SEND_LINES.failed
    : `Not sent: couldn't return to the latest revision (${rows.map((row) => row.code).join(", ")}).`;
}

/** A Send's draft as `beforeSend` sees it. */
export interface ReturnSend {
  readonly chat: string | null;
  readonly attachments: number;
  /** Runs once the Send returns instead of sending, before History is asked. */
  readonly onReturn?: () => void;
}

/** What `beforeSend` needs of History and of this document. */
export interface SendGatePort {
  /** History's status now; null before the first. */
  readonly status: () => BrowserHistoryStatusV1 | null;
  /** The first status, or null after `ms`. */
  readonly firstStatus: (ms: number) => Promise<BrowserHistoryStatusV1 | null>;
  /** Whether a view runs on the page (View revision, Back to latest, History's panel). */
  readonly viewing: () => boolean;
  /** History's `view_revision`; one not answered within `RELOAD_WAIT_MS` resolves `unknown`. */
  readonly view: (target: ViewTarget) => Promise<HistoryCommandResult>;
  /** Writes, or with null removes, the return's marker. */
  readonly mark: (marker: ReturnMarker | null) => void;
  readonly now: () => number;
  /** Resolves after `ms`; a document that reloads meanwhile never sees it. */
  readonly wait: (ms: number) => Promise<void>;
  /** The send starts to wait (called at most once, before the first wait). */
  readonly waiting: () => void;
}

/**
 * What a Send does first. Resolves null when the message goes now: History's status reads latest
 * and no view runs on the page. A view in flight may be about to show an older revision: the
 * message stays unsent, and no second view starts. A status not arrived yet is waited for,
 * `STATUS_WAIT_MS` at most. While an older revision shows, the Send leaves the marker, asks History
 * for the latest and never sends: the reload ends this document. Still here after a refusal, a lost
 * answer (the port bounds the view's wait) or `RELOAD_WAIT_MS`, it resolves the reason; a definite refusal removes the marker, while
 * a lost answer or a missing reload leaves it for a reload that may still come.
 */
export async function beforeSend(port: SendGatePort, send: ReturnSend): Promise<string | null> {
  if (port.viewing()) return SEND_LINES.switching;
  let status = port.status();
  if (status?.selection.mode === "latest") return null;
  port.waiting();
  status ??= await port.firstStatus(STATUS_WAIT_MS);
  if (status === null) return SEND_LINES.noStatus;
  if (port.viewing()) return SEND_LINES.switching;
  if (status.selection.mode === "latest") return null;
  port.mark({ chat: send.chat, attachments: send.attachments, at: port.now() });
  send.onReturn?.();
  const refused = returnReason(await port.view(LATEST));
  if (refused === null) {
    await port.wait(RELOAD_WAIT_MS);
    return SEND_LINES.noReload;
  }
  if (refused.definite) port.mark(null);
  return refused.reason;
}

/** History's view for Helm: its status, the view request with what runs, and a Send's return. */
export interface HistoryView {
  /** History's status from the page's stream; null until the first arrives. */
  readonly status: Accessor<BrowserHistoryStatusV1 | null>;
  /**
   * A view request runs on the page (the dock's, History's panel's; `historyViewsInFlight`), or a
   * Send waits on the return to the latest.
   */
  readonly busy: Accessor<boolean>;
  /** A Send waits on the return to the latest (`beforeSend`). */
  readonly returning: Accessor<boolean>;
  /** The entries History lists for the turns' saved revisions (`SavedRevisionReader`). */
  readonly savedRevisions: SavedRevisionReader;
  /** Shows `target` through History's `view_revision`. */
  view(target: ViewTarget): Promise<HistoryCommandResult>;
  /** `beforeSend` for a send; a send while one waits joins it. */
  beforeSend(send: ReturnSend): Promise<string | null>;
  /** The line composers showing `chat`'s draft say after the return (`returnedLine`), until used. */
  returned(chat: string | null): string | null;
  /** Uses the line up for `chat`: a send from it, a Dismiss, an edit. */
  returnedDone(chat: string | null): void;
}

export interface HistoryViewOptions {
  readonly storage?: TabStorage;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  /** Where the page memory lives (`ReturnRecord`); the global object by default. */
  readonly page?: object;
}

/** Created once per panel; its status follows `channel` until the owner is disposed. */
export function createHistoryView(
  channel: HistoryChannel,
  options: HistoryViewOptions = {},
): HistoryView {
  const tab = options.storage ?? createTabStorage([RETURN_MARKER_KEY]);
  const now = options.now ?? Date.now;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // The previous document's marker, read by the page's first view: a panel mounting after another
  // one's first status finds it in page memory, not in storage.
  const record = (((options.page ?? globalThis) as PageReturnHolder)[PAGE_RETURN] ??= {
    marker: decodeReturnMarker(tab.read(RETURN_MARKER_KEY)),
    first: null,
    used: false,
  });
  // The status as the stream delivered it (a signal reads its last value only after a flush).
  let current: BrowserHistoryStatusV1 | null = null;
  const firstWaiters = new Set<(status: BrowserHistoryStatusV1) => void>();
  const [status, setStatus] = createSignal<BrowserHistoryStatusV1 | null>(null, {
    ownedWrite: true,
  });
  // The page channel replays its cached status at subscribe, inside this owned scope.
  onCleanup(
    channel.subscribe((next) => {
      if (current === null) {
        if (record.first === null) {
          record.first = next.selection;
          tab.write(RETURN_MARKER_KEY, null);
        }
        for (const resolve of firstWaiters) resolve(next);
        firstWaiters.clear();
      }
      current = next;
      setStatus(next);
    }),
  );
  // The page's view requests, any panel's, as a signal: the channel counts them.
  const viewing = (): boolean => historyViewsInFlight() > 0;
  const [pageViewing, setPageViewing] = createSignal(viewing(), { ownedWrite: true });
  onCleanup(watchHistoryViews(() => setPageViewing(viewing())));
  const view = (target: ViewTarget): Promise<HistoryCommandResult> =>
    channel.send(viewRequest(target));
  const [returning, setReturning] = createSignal(false, { ownedWrite: true });
  const port: SendGatePort = {
    status: () => current,
    firstStatus: (ms) =>
      Promise.race([
        new Promise<BrowserHistoryStatusV1>((resolve) => firstWaiters.add(resolve)),
        wait(ms).then(() => current),
      ]),
    viewing,
    // A return's view that does not answer within `RELOAD_WAIT_MS` is a lost answer: the Send
    // ends, and the sends after it ask again.
    view: (target) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const lost = new Promise<HistoryCommandResult>((resolve) => {
        timer = setTimeout(
          () => resolve({ kind: "unknown", message: "History did not answer." }),
          RELOAD_WAIT_MS,
        );
      });
      return Promise.race([view(target), lost]).finally(() => clearTimeout(timer));
    },
    mark: (next) => tab.write(RETURN_MARKER_KEY, next === null ? null : JSON.stringify(next)),
    now,
    wait,
    waiting: () => setReturning(true),
  };
  let sending: Promise<string | null> | null = null;
  return {
    status,
    busy: () => pageViewing() || returning(),
    returning,
    savedRevisions: createSavedRevisionReader(revisionPages(channel.send)),
    view,
    beforeSend(send) {
      sending ??= beforeSend(port, send).finally(() => {
        sending = null;
        setReturning(false);
      });
      return sending;
    },
    returned: (chat) =>
      record.used ? null : returnedLine(record.marker, record.first, chat, now()),
    returnedDone(chat) {
      if (record.marker?.chat === chat) record.used = true;
    },
  };
}

/**
 * Send's return (`beforeSend`) for a send in `chat` that passes no composer: a question's or the
 * classifier's answer, a replay's Play. Resolves null when it goes now, else why it stays unsent.
 * While an older revision shows it does not go: the page returns to the latest, and after the
 * reload the chat's composers say "Back on the latest revision. Try again." Without History's
 * view (the standalone panel) it goes.
 */
export function returnFirst(
  history: Pick<HistoryView, "beforeSend" | "returnedDone"> | null,
  chat: string | null,
): Promise<string | null> {
  if (history === null) return Promise.resolve(null);
  history.returnedDone(chat);
  return history.beforeSend({ chat, attachments: 0 });
}

/**
 * `channel` whose answers (submit, skip, cancel) first pass `gate` (`returnFirst`): a reason
 * throws, and the form shows it. A program's own failure report goes at once.
 */
export function gatedQuestionChannel(
  channel: QuestionChannel,
  gate: () => Promise<string | null>,
): QuestionChannel {
  const first = async (): Promise<void> => {
    const unsent = await gate();
    if (unsent !== null) throw new Error(unsent);
  };
  return {
    async submit(questionId, mountId, value) {
      await first();
      return channel.submit(questionId, mountId, value);
    },
    async cancel(questionId, mountId) {
      await first();
      return channel.cancel(questionId, mountId);
    },
    async skip(questionId, mountId) {
      await first();
      return channel.skip(questionId, mountId);
    },
    fail: (questionId, mountId, diagnostic) => channel.fail(questionId, mountId, diagnostic),
  };
}

/**
 * Whether a turn of the chat is under way, from the Send to its end: a turn runs, a message sent
 * is not in the log yet, or Pi is starting or running (a retry's gap after a failed settle too).
 */
export function turnUnderWay(
  turns: readonly ActivityTurn[],
  outgoing: number,
  connection: HelmConnection,
): boolean {
  return (
    outgoing > 0 ||
    connection === "starting" ||
    connection === "running" ||
    turns.some((turn) => turn.live)
  );
}

/**
 * Whether a turn's column offers View revision (or Back to latest) for its saved `revision`: not
 * while a turn of the chat is under way (`turnUnderWay`), a view runs on the page or a Send's
 * return runs (`busy`, `HistoryView.busy`), before History's first status, or for the revision the
 * app shows in latest mode (`showAppTarget`). Else the column shows the `#N` chip alone.
 */
export function showAppOffered(
  revision: SavedRevision | undefined,
  state: {
    readonly status: BrowserHistoryStatusV1 | null;
    readonly busy: boolean;
    readonly turnRunning: boolean;
    /** `SavedRevisionReader.current` for the status's latest. */
    readonly current?: string | null;
  },
): boolean {
  return (
    revision !== undefined &&
    !state.busy &&
    !state.turnRunning &&
    showAppTarget(revision, state.status, state.current ?? null) !== null
  );
}

/** A revision a turn saved, as History lists it: its selector and its `#N`. */
export interface SavedRevision {
  readonly selector: HistorySelector;
  readonly sequence: number;
}

/** The revisions finished turns saved, each once, oldest first. */
export function savedRevisionIds(turns: readonly ActivityTurn[]): readonly string[] {
  const ids = new Set<string>();
  for (const turn of turns)
    if (!turn.live && turn.savedRevision !== null) ids.add(turn.savedRevision);
  return [...ids];
}

/**
 * History's entries for revision ids, kept for the page: an entry's `#N` never changes. A read
 * searches History's list, newest first, only for the ids not found yet, and skips an id the whole
 * list did not name while History's latest is the one it had then. An unreadable page or a list
 * that changed between pages keeps what the earlier pages found; the rest is searched at the next
 * read (the turns or History's latest change). Reads run one at a time.
 */
export interface SavedRevisionReader {
  read(ids: readonly string[], latest: string | null): Promise<ReadonlyMap<string, SavedRevision>>;
  /**
   * The revision whose app History's latest `latest` shows: the newest entry on the list's first
   * page that Karst alone did not make (`KARST_ONLY_ORIGINS`), so a turn's revision followed only
   * by Karst's updates counts as the latest. `latest` itself when the page holds none, does not start at `latest` or cannot be
   * read; null for no latest. One page per new latest.
   */
  current(latest: string | null): Promise<string | null>;
}

/**
 * Origins of revisions Karst alone made, which leave the app's own source as it was: `karst` (a
 * start or upgrade that changed only Karst's derivation context) and `library` (a changed Helm or
 * catalog library link alone).
 */
const KARST_ONLY_ORIGINS: ReadonlySet<string> = new Set(["karst", "library"]);

export function createSavedRevisionReader(read: RevisionPageRead): SavedRevisionReader {
  const found = new Map<string, SavedRevision>();
  // Ids the whole list did not name, each with History's latest then.
  const unlisted = new Map<string, string | null>();
  const search = async (
    ids: readonly string[],
    latest: string | null,
  ): Promise<ReadonlyMap<string, SavedRevision>> => {
    const missing = new Set(
      ids.filter((id) => !found.has(id) && !(unlisted.has(id) && unlisted.get(id) === latest)),
    );
    let cursor: Parameters<RevisionPageRead>[0] = null;
    let observation: number | undefined;
    while (missing.size > 0) {
      const page = await read(cursor);
      if (page === null || (observation !== undefined && page.observationVersion !== observation))
        break;
      observation = page.observationVersion;
      for (const entry of page.entries) {
        const id = entry.annotation.accepted.acceptedRevisionId;
        if (!missing.delete(id)) continue;
        found.set(id, { selector: entry.annotation.accepted, sequence: entry.sequence });
        unlisted.delete(id);
      }
      if (page.nextCursor === null) {
        for (const id of missing) unlisted.set(id, latest);
        break;
      }
      cursor = page.nextCursor;
    }
    const shown = new Map<string, SavedRevision>();
    for (const id of ids) {
      const entry = found.get(id);
      if (entry !== undefined) shown.set(id, entry);
    }
    return shown;
  };
  let known: { readonly latest: string; readonly id: string } | null = null;
  const findCurrent = async (latest: string | null): Promise<string | null> => {
    if (latest === null) return null;
    if (known?.latest === latest) return known.id;
    const page = await read(null);
    if (page?.entries[0]?.annotation.accepted.acceptedRevisionId !== latest) return latest;
    const own = page.entries.find((entry) => !KARST_ONLY_ORIGINS.has(entry.annotation.origin));
    known = { latest, id: own?.annotation.accepted.acceptedRevisionId ?? latest };
    return known.id;
  };
  let queue: Promise<unknown> = Promise.resolve();
  // Reads run one at a time; one that throws fails its own caller, not the reads after it.
  const queued = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next;
  };
  return {
    read: (ids, latest) => queued(() => search(ids, latest)),
    current: (latest) => queued(() => findCurrent(latest)),
  };
}

/**
 * The revision the app shows while History is in historical mode: the active application's
 * (`status.active`), else the latest. A held view leaves the application before it in place, so
 * this is not always the selected one. Null in latest mode.
 */
function shownRevisionId(status: BrowserHistoryStatusV1 | null): string | null {
  if (status?.selection.mode !== "historical") return null;
  return status.active?.selector.acceptedRevisionId ?? status.latest?.acceptedRevisionId ?? null;
}

/**
 * The revision History selected but holds (`activation.kind` "held": it could not start it, for
 * any reason); null otherwise.
 */
function heldRevisionId(status: BrowserHistoryStatusV1 | null): string | null {
  const selection = status?.selection;
  return selection?.mode === "historical" && status?.activation?.kind === "held"
    ? selection.target.acceptedRevisionId
    : null;
}

/** The last finished turn that saved revision `id`; null for none. */
function savingTurnKey(turns: readonly ActivityTurn[], id: string | null): string | null {
  if (id === null) return null;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]!;
    if (!turn.live && turn.savedRevision === id) return turn.key;
  }
  return null;
}

/**
 * The column on show while History is in historical mode: the last finished turn that saved the
 * revision the app shows (`shownRevisionId`). Null in latest mode, and when no turn saved it.
 */
export function viewingTurnKey(
  turns: readonly ActivityTurn[],
  status: BrowserHistoryStatusV1 | null,
): string | null {
  return savingTurnKey(turns, shownRevisionId(status));
}

/**
 * The column that offers Back to latest while History is in historical mode: the one on show
 * (`viewingTurnKey`), else the last finished turn that saved the latest, whose chip stays unmarked.
 */
export function backTurnKey(
  turns: readonly ActivityTurn[],
  status: BrowserHistoryStatusV1 | null,
  current: string | null = null,
): string | null {
  if (shownRevisionId(status) === null) return null;
  return (
    viewingTurnKey(turns, status) ??
    savingTurnKey(turns, status?.latest?.acceptedRevisionId ?? null) ??
    savingTurnKey(turns, current)
  );
}

/**
 * The last finished turn that saved the revision History selected but holds: its column keeps
 * View revision and says so (`heldViewLine`) until History's selection changes.
 */
export function heldTurnKey(
  turns: readonly ActivityTurn[],
  status: BrowserHistoryStatusV1 | null,
): string | null {
  return savingTurnKey(turns, heldRevisionId(status));
}

/** What a column whose revision `#N` History holds says; History's bar gives the reason. */
export function heldViewLine(revision: string): string {
  return `Couldn't show ${revision}.`;
}

/**
 * What a column's button asks History for: the latest for the revision the app shows and for the
 * latest while History is in historical mode, else that revision; null for the latest in latest
 * mode (nothing to show), and before History's first status (what shows is not known). `current`
 * (`SavedRevisionReader.current`) counts as the latest: only Karst's updates follow it.
 */
export function showAppTarget(
  revision: SavedRevision,
  status: BrowserHistoryStatusV1 | null,
  current: string | null = null,
): ViewTarget | null {
  if (status === null) return null;
  const id = revision.selector.acceptedRevisionId;
  const latest = id === status.latest?.acceptedRevisionId || (current !== null && id === current);
  const shown = shownRevisionId(status);
  if (shown === null) return latest ? null : { kind: "revision", selector: revision.selector };
  return id === shown || latest ? LATEST : { kind: "revision", selector: revision.selector };
}
