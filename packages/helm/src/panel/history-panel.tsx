// The History tab: the conversation's activity, the version bar of a historical view, the status
// lines behind a disclosure, and the revision and milestone lists, each row opening its detail in
// place. Rows, sections and the disclosure take Helm's settings layout; the lists' load, empty and
// failure states are `list-status.tsx`; a milestone's rarer actions sit in a "…" menu
// (`history-actions.ts`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogIcon,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Callout,
  CalloutContent,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextField,
  TextFieldInput,
  TextFieldLabel,
  TextFieldTextArea,
} from "@karst/catalog";
import { showHelmToast } from "./helm-toaster";
import {
  shortRevisionId,
  type BrowserHistoryStatusV1,
  type BrowserHistoryValueV1,
  type BrowserHistoryRequestV1,
} from "@karst/authoring-surface/project-history-browser";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import { helmPageChannel } from "@karst/chat/binding";
import { createBottomFollower } from "@karst/chat/follow-bottom";
import { Notices } from "@karst/chat/transcript";
import { copyText } from "./accounts-model";
import { HELM_SHELL_CHANGED_EVENT, helmTabVisible } from "./helm-shell";
import { HelmIcon } from "./helm-icons";
import { ModeBar } from "./helm-mode-bar";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { historyOutcomeToasts, milestoneActions, type MilestoneActionId } from "./history-actions";
import {
  type HistoryChannel,
  type HistoryCommandResult,
  historyPageChannel,
} from "./history-channel";
import { historyStatusDetails, revisionDetails } from "./history-details";
import {
  type HistoryEditBuffer,
  type HistoryPanelMemory,
  readHistoryPanelMemory,
  writeHistoryPanelMemory,
} from "./history-memory";
import { RestoreConfirmDialog } from "./history-restore-confirm";
import {
  createRestoreQuestion,
  operationId,
  restoreRequest,
  runRestore,
  type RestoreRequest,
} from "./history-restore";
import {
  historyRunning,
  historyStatusSummary,
  historyViewMeta,
  historyViewRows,
  nextBrowserRevision,
  revisionTime,
  type BrowserRevision,
  type HistoryInstallation,
  type RevisionText,
} from "./history-status";
import { selectorKey } from "./history-undo";
import { ListFailure, ListLoading, ListMessage } from "./list-status";
import { helmPageSelection } from "./selection";
import {
  TAB_BODY_CLASS,
  CARD_FOLD_ROW_CLASS,
  CARD_FOLD_TRIGGER_CLASS,
  FoldChevron,
  RowCard,
  CardRow,
  TitledSection,
} from "./settings-layout";
import { useHelmBinding } from "./use-helm";

type Selector = NonNullable<BrowserHistoryStatusV1["latest"]>;
type RevisionPage = Extract<BrowserHistoryValueV1, { kind: "revisions" }>["page"];
type MilestonePage = Extract<BrowserHistoryValueV1, { kind: "milestones" }>["page"];
type MemberPage = Extract<BrowserHistoryValueV1, { kind: "milestone-members" }>["page"];
type Revision = Extract<BrowserHistoryValueV1, { kind: "revision" }>["revision"];
type Milestone = Extract<BrowserHistoryValueV1, { kind: "milestone" }>["milestone"];

export type { HistoryInstallation } from "./history-status";
export interface HistoryPanelMount {
  dispose(): void;
  prepareReload(): boolean;
  setInstalled(observation: HistoryInstallation): void;
}
export interface HistoryPanelOptions {
  readonly channel?: HistoryChannel;
}

const UNSAVED =
  "Browser storage could not preserve history input. Keep this page open, copy it, or free storage and retry.";

function diagnosticText(
  diagnostics: readonly {
    readonly code: string;
    readonly message: string;
    readonly repair: { readonly id: string };
  }[],
): string {
  return diagnostics.map((d) => `${d.code}: ${d.message} (${d.repair.id})`).join("; ");
}
function validTitle(value: string, max: number): boolean {
  return value.trim().length > 0 && new TextEncoder().encode(value.trim()).length <= max;
}
function validDescription(value: string): boolean {
  return new TextEncoder().encode(value).length <= 4096;
}
/** A Status row before the first status arrives. */
const LOADING: RevisionText = { prefix: "Loading", revisionId: null, suffix: "" };
/** The shown revision of a historical view, once its annotation is read: its title and `#N`. */
interface ViewedRevision {
  readonly title: string;
  readonly sequence: number;
}
/** Writes `text` to the clipboard and says so in a toast. */
function copyToClipboard(text: string, done: string): void {
  copyText(navigator.clipboard, text).then(
    () => showHelmToast({ title: done }),
    () => showHelmToast({ variant: "error", title: "Could not copy" }),
  );
}
/**
 * A revision's short hash: the full revision id on hover, a click copies it. It sits above a
 * row trigger's cover, so a click on it copies without opening the row. Its id may change or go
 * (null hides it) without the span being made again.
 */
function RevisionHash(props: { readonly id: string | null; readonly length: number }): JSX.Element {
  return (
    <span
      class="relative z-10 cursor-copy font-mono hover:text-foreground"
      title={props.id ?? undefined}
      hidden={props.id === null}
      data-history-hash=""
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        if (props.id !== null) copyToClipboard(props.id, "Revision id copied");
      }}
    >
      {props.id === null ? "" : shortRevisionId(props.id, props.length)}
    </span>
  );
}
/** A `RevisionText` line with its copyable hash; its parts update in place. */
function RevisionLine(props: {
  readonly text: RevisionText | null;
  readonly length: number;
}): JSX.Element {
  return (
    <>
      {props.text?.prefix ?? ""}
      <RevisionHash id={props.text?.revisionId ?? null} length={props.length} />
      {props.text?.suffix ?? ""}
    </>
  );
}

/** A revision's acceptance time: the day's time or the date, the full timestamp on hover. */
function AcceptedTime(props: { readonly at: number }): JSX.Element {
  const time = () => revisionTime(props.at, Date.now());
  return <span title={time().title}>{time().text}</span>;
}

/**
 * A row that opens its detail in place: Settings's link row, its title over a muted meta line, its
 * badges and chevron at the end. The badges (catalog divs) sit beside the trigger, not in it; the
 * trigger's `::after` covers the row, so the row answers anywhere on it.
 */
function DetailRow<T>(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly marks: Readonly<Record<string, string>>;
  readonly action: string;
  readonly title: JSX.Element;
  readonly meta: JSX.Element;
  readonly badges?: JSX.Element;
  readonly loadingLabel: string;
  readonly detail: T | null;
  readonly children: (detail: () => T) => JSX.Element;
}): JSX.Element {
  // The badges are outside the trigger, so they describe it rather than name it.
  const badges = `history-row-badges-${createUniqueId()}`;
  return (
    <Collapsible
      open={props.open}
      onOpenChange={props.onOpenChange}
      class={CARD_FOLD_ROW_CLASS}
      {...props.marks}
    >
      <div
        class="group/trigger relative flex min-h-13 items-center gap-3 px-4 py-2 hover:bg-accent has-[>button:focus-visible]:ring-1 has-[>button:focus-visible]:ring-inset has-[>button:focus-visible]:ring-ring"
        data-expanded={props.open ? "" : undefined}
      >
        <CollapsibleTrigger
          class="grid min-w-0 flex-1 gap-0.5 text-left after:absolute after:inset-0 focus-visible:outline-none"
          data-history-action={props.action}
          aria-describedby={badges}
        >
          <span class="truncate text-sm font-medium text-foreground">{props.title}</span>
          <span class="truncate text-xs text-muted-foreground">{props.meta}</span>
        </CollapsibleTrigger>
        <span class="flex shrink-0 items-center gap-2 text-muted-foreground">
          <span id={badges} class="flex items-center gap-2 empty:hidden">
            {props.badges}
          </span>
          <FoldChevron />
        </span>
      </div>
      <CollapsiblePanel class="border-t border-border">
        <Show
          when={props.detail}
          fallback={
            <div class="p-4">
              <ListLoading label={props.loadingLabel} rows={2} size="sm" />
            </div>
          }
        >
          {(detail) => props.children(detail)}
        </Show>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** The "load older" row: centred, 32 px, the button showing `loading`. */
function LoadMore(props: {
  readonly action: string;
  readonly label: string;
  readonly loading: boolean;
  readonly onLoad: () => void;
}): JSX.Element {
  return (
    <div class="flex h-8 items-center justify-center">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-history-action={props.action}
        loading={props.loading}
        onClick={() => props.onLoad()}
      >
        {props.label}
      </Button>
    </div>
  );
}

/**
 * The selected conversation's notices (compaction, retries, extension errors and messages). The
 * integrated chat leaves them out, so this is their only place; the section shows once one arrives,
 * its log mounted before, so that the first notice is announced.
 */
function ConversationActivity(): JSX.Element {
  const binding = useHelmBinding(helmPageChannel(), helmPageSelection());
  const notices = () => binding.state().notices;
  const bottom = createBottomFollower();
  createEffect(notices, bottom.follow);
  return (
    <TitledSection
      title="Conversation activity"
      data-history-activity=""
      class={notices().length === 0 ? "hidden" : undefined}
    >
      <div
        ref={bottom.ref}
        role="log"
        aria-live="polite"
        aria-label="Conversation activity"
        class="max-h-48 space-y-1 overflow-y-auto px-1"
      >
        <Notices notices={notices()} />
      </div>
    </TitledSection>
  );
}

/**
 * A label / value row of the Status disclosure. For the browser tests, `selection` marks the
 * Showing value and `installed` a value about this browser, carrying its installation phase.
 */
function StatusRow(props: {
  readonly label: string;
  readonly hidden?: boolean;
  readonly selection?: boolean;
  readonly installed?: string | undefined;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <CardRow
      size="compact"
      hidden={props.hidden}
      title={props.label}
      description={
        <span
          class="break-all"
          data-history-selection={props.selection ? "" : undefined}
          data-history-installed={props.installed}
        >
          {props.children}
        </span>
      }
    />
  );
}

/** Ungrouped's option id: Kobalte's Select takes an empty key for no selection. */
const UNGROUPED = "~ungrouped";

/** A choice of the revision detail's milestone Select; `UNGROUPED` is Ungrouped. */
interface MilestoneOption {
  readonly id: string;
  readonly title: string;
}

/** The revisions or milestones list, as the panel pages through it. */
interface HistoryList<Page extends RevisionPage | MilestonePage> {
  readonly noun: string;
  readonly page: () => Page | null;
  readonly set: (page: Page) => void;
  readonly query: (
    cursor: Page["nextCursor"] | undefined,
  ) => Extract<BrowserHistoryRequestV1, { kind: "read_history" }>["query"];
  readonly pick: (value: BrowserHistoryValueV1 | null) => Page | undefined;
}

function HistoryPanel(props: {
  readonly channel: HistoryChannel;
  readonly memory: () => HistoryPanelMemory;
  readonly setMemory: (next: HistoryPanelMemory) => boolean;
  readonly installed: () => HistoryInstallation;
}): JSX.Element {
  const visible = (): boolean => helmTabVisible(document, "history");
  const [status, setStatus] = createSignal<BrowserHistoryStatusV1 | null>(null);
  const [viewed, setViewed] = createSignal<ViewedRevision | null>(null);
  // The revision this browser's build was last seen serving: it names `#N` after the server moves on.
  const [browserRevision, setBrowserRevision] = createSignal<BrowserRevision | null>(null);
  const [revisions, setRevisions] = createSignal<RevisionPage | null>(null);
  const [milestones, setMilestones] = createSignal<MilestonePage | null>(null);
  const [members, setMembers] = createSignal<MemberPage | null>(null);
  const [revision, setRevision] = createSignal<Revision | null>(null);
  const [milestone, setMilestone] = createSignal<Milestone | null>(null);
  // The revision and the milestone whose details show; a revision opens in either list.
  const [openRevision, setOpenRevision] = createSignal<Selector | null>(null);
  const [openMilestone, setOpenMilestone] = createSignal<string | null>(null);
  // The new milestone row, open while its draft holds text.
  const [creating, setCreating] = createSignal(
    untrack(() => {
      const draft = props.memory().edits["milestone:new"];
      return draft !== undefined && (draft.title !== "" || draft.description !== "");
    }),
  );
  const [loadingMore, setLoadingMore] = createSignal<"revisions" | "milestones" | "members" | null>(
    null,
  );
  const [busy, setBusy] = createSignal(false);
  // The button whose request `busy` runs; a replayed request has none.
  const [sentBy, setSentBy] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [review, setReview] = createSignal<{
    target: RestoreRequest["target"];
    expectedSelection?: BrowserHistoryStatusV1["selection"];
    expectedLatest: Selector | null;
    label: string;
  } | null>(null);
  // The running restore's question; the dialog asks it in place of the review.
  const question = createRestoreQuestion();
  const confirmation = question.question;
  // The milestone whose Delete group asks for confirmation.
  const [deleting, setDeleting] = createSignal<Milestone | null>(null);
  const [statusOpen, setStatusOpen] = createSignal(false);
  let panel: HTMLElement | undefined;
  /** Focus a closed or removed row dropped on the body goes to `selector`, once it renders. */
  const refocus = (selector: string): void => {
    requestAnimationFrame(() => {
      if (document.activeElement === null || document.activeElement === document.body)
        panel?.querySelector<HTMLElement>(selector)?.focus();
    });
  };
  const NEW_MILESTONE_BUTTON = '[data-history-action="new-milestone"]';
  const milestoneTrigger = (id: string): string =>
    `[data-history-milestone="${id}"] [data-history-action="milestone-detail"]`;
  // The milestone a confirmed delete removes: the dialog returns focus to its row, not to its "…"
  // menu, and the delete then moves focus on. Cancel and Escape return to the "…" menu.
  let deleteRow = "";
  let readGeneration = 0;
  let statusEpoch = 0;
  let disposed = false;
  let refreshInFlight: Promise<void> | null = null;
  let refreshAgain = false;

  const remember = (next: HistoryPanelMemory): boolean => {
    const saved = props.setMemory(next);
    if (!saved) setError(UNSAVED);
    return saved;
  };
  const edit = (key: string, initial: HistoryEditBuffer): HistoryEditBuffer =>
    props.memory().edits[key] ?? initial;
  const changeEdit = (
    key: string,
    initial: HistoryEditBuffer,
    changes: Partial<HistoryEditBuffer>,
  ): void => {
    const prior = edit(key, initial);
    remember({
      ...props.memory(),
      edits: { ...props.memory().edits, [key]: { ...prior, ...changes } },
    });
  };
  const clearEdit = (key: string): void => {
    const edits = { ...props.memory().edits };
    delete edits[key];
    remember({ ...props.memory(), edits });
  };
  const read = async (
    request: Extract<BrowserHistoryRequestV1, { kind: "read_history" }>,
  ): Promise<BrowserHistoryValueV1 | null> => {
    const outcome = await props.channel.send(request);
    if (disposed) return null;
    if (outcome.kind === "served") return outcome.value;
    setError(outcome.kind === "refused" ? diagnosticText(outcome.diagnostics) : outcome.message);
    return null;
  };
  const loadStatus = async (generation: number): Promise<void> => {
    const before = statusEpoch;
    const value = await read({ kind: "read_history", query: { kind: "status" } });
    if (generation === readGeneration && before === statusEpoch && value?.kind === "status")
      setStatus(value.status);
  };
  const loadViewTitle = async (): Promise<void> => {
    const choice = status()?.selection;
    if (choice?.mode !== "historical") {
      setViewed(null);
      return;
    }
    const target = choice.target;
    const value = await read({
      kind: "read_history",
      query: { kind: "revision", selector: target },
    });
    const now = status()?.selection;
    if (
      now?.mode === "historical" &&
      selectorKey(now.target) === selectorKey(target) &&
      value?.kind === "revision"
    ) {
      setViewed({ title: value.revision.title, sequence: value.revision.sequence });
    }
  };
  /** A list's first page, or with `more` its next; a list that moved under its cursor restarts. */
  const loadList = async <Page extends RevisionPage | MilestonePage>(
    list: HistoryList<Page>,
    more = false,
  ): Promise<void> => {
    const before = list.page();
    if (more && before?.nextCursor === null) return;
    const generation = readGeneration;
    const page = list.pick(
      await read({ kind: "read_history", query: list.query(more ? before?.nextCursor : null) }),
    );
    if (generation !== readGeneration || page === undefined) {
      if (more && generation === readGeneration) {
        setNotice(`The ${list.noun} list changed. It restarted at the newest ${list.noun}.`);
        await loadList(list);
      }
      return;
    }
    if (more && before !== null && page.observationVersion !== before.observationVersion)
      setNotice(`The ${list.noun} list changed. It restarted at the newest ${list.noun}.`);
    else if (more && before !== null)
      return list.set({ ...page, entries: [...before.entries, ...page.entries] });
    list.set(page);
  };
  const revisionList: HistoryList<RevisionPage> = {
    noun: "revision",
    page: revisions,
    set: setRevisions,
    query: (cursor) => ({ kind: "revisions", limit: 20, ...(cursor ? { cursor } : {}) }),
    pick: (value) => (value?.kind === "revisions" ? value.page : undefined),
  };
  const milestoneList: HistoryList<MilestonePage> = {
    noun: "milestone",
    page: milestones,
    set: setMilestones,
    query: (cursor) => ({ kind: "milestones", limit: 20, ...(cursor ? { cursor } : {}) }),
    pick: (value) => (value?.kind === "milestones" ? value.page : undefined),
  };
  const loadRevisionDetail = async (selector = openRevision()): Promise<void> => {
    if (selector === null) return;
    const generation = readGeneration;
    const value = await read({ kind: "read_history", query: { kind: "revision", selector } });
    const current = openRevision();
    if (
      generation === readGeneration &&
      value?.kind === "revision" &&
      current !== null &&
      selectorKey(current) === selectorKey(selector)
    )
      setRevision(value.revision);
  };
  const loadMilestoneDetail = async (id = openMilestone()): Promise<void> => {
    if (id === null) return;
    const generation = readGeneration;
    const outcome = await props.channel.send({
      kind: "read_history",
      query: { kind: "milestone", milestoneId: id },
    });
    if (disposed || generation !== readGeneration || openMilestone() !== id) return;
    if (outcome.kind === "served" && outcome.value.kind === "milestone")
      setMilestone(outcome.value.milestone);
    else if (outcome.kind === "refused") {
      setError(diagnosticText(outcome.diagnostics));
      if (outcome.diagnostics.some((d) => d.repair.params.reason === "missing-milestone")) {
        setOpenMilestone(null);
        setNotice("This milestone was deleted. Its unsaved edit text is retained in this browser.");
      }
    } else if (outcome.kind === "unknown") setError(outcome.message);
  };
  const loadMembers = async (id: string, more = false): Promise<void> => {
    const before = members();
    const generation = readGeneration;
    const value = await read({
      kind: "read_history",
      query: {
        kind: "milestone-members",
        milestoneId: id,
        limit: 20,
        ...(more && before?.nextCursor ? { cursor: before.nextCursor } : {}),
      },
    });
    if (generation !== readGeneration || openMilestone() !== id) return;
    if (value?.kind !== "milestone-members") {
      if (more) {
        setNotice("Membership changed. Restarting this member list.");
        await loadMembers(id, false);
      }
      return;
    }
    if (more && before !== null && value.page.observationVersion === before.observationVersion) {
      setMembers({ ...value.page, entries: [...before.entries, ...value.page.entries] });
    } else {
      setMembers(value.page);
      if (more) setNotice("Membership changed. The list restarted.");
    }
  };
  /** Runs a "Load more"; its button shows `loading` until the page lands. */
  const more = async (list: "revisions" | "milestones" | "members", load: () => Promise<void>) => {
    setLoadingMore(list);
    try {
      await load();
    } finally {
      if (!disposed) setLoadingMore(null);
    }
  };
  const refresh = (): Promise<void> => {
    if (disposed || !visible()) return Promise.resolve();
    if (refreshInFlight !== null) {
      refreshAgain = true;
      return refreshInFlight;
    }
    refreshInFlight = (async () => {
      do {
        refreshAgain = false;
        const generation = ++readGeneration;
        setLoading(true);
        await Promise.all([
          loadStatus(generation),
          loadList(revisionList),
          loadList(milestoneList),
          loadRevisionDetail(),
          loadMilestoneDetail(),
        ]);
        await loadViewTitle();
        const id = openMilestone();
        if (id !== null) await loadMembers(id);
        if (generation === readGeneration) setLoading(false);
      } while (refreshAgain && !disposed && visible());
      refreshInFlight = null;
    })();
    return refreshInFlight;
  };
  // After mount: the page channel replays a cached status at subscribe, and its writes are refused
  // in the component body. The replayed status is older than the mount's own read, so it starts no
  // second one.
  onSettled(() => {
    let replaying = true;
    const unsubscribe = props.channel.subscribe((next) => {
      const previous = status()?.selection;
      if (
        previous?.mode !== "historical" ||
        next.selection.mode !== "historical" ||
        selectorKey(previous.target) !== selectorKey(next.selection.target)
      )
        setViewed(null);
      statusEpoch += 1;
      setStatus(next);
      if (visible() && !replaying) void refresh();
    });
    replaying = false;
    return unsubscribe;
  });
  onCleanup(() => {
    disposed = true;
  });
  if (untrack(visible)) queueMicrotask(() => void refresh());

  let wasVisible = visible();
  const onControls = (): void => {
    const next = visible();
    if (next && !wasVisible) void refresh();
    wasVisible = next;
  };
  document.addEventListener(HELM_SHELL_CHANGED_EVENT, onControls);
  onCleanup(() => document.removeEventListener(HELM_SHELL_CHANGED_EVENT, onControls));

  /** Opens or closes a revision's detail; a closing detail keeps its data while it slides shut. */
  const toggleRevision = (selector: Selector, open: boolean): void => {
    if (!open) {
      setOpenRevision(null);
      return;
    }
    setOpenRevision(selector);
    void loadRevisionDetail(selector);
  };
  const toggleMilestone = (id: string, open: boolean): void => {
    if (!open) {
      setOpenMilestone(null);
      return;
    }
    setOpenMilestone(id);
    void loadMilestoneDetail(id);
    void loadMembers(id);
  };
  /** No change runs or awaits its outcome, and none unreadable is held; a replay retries the pending one. */
  const admits = (replay: boolean): boolean =>
    !busy() &&
    props.memory().invalidPending === null &&
    (replay || props.memory().pending === null);
  /** Sends `request` once it is remembered, so that a reload can retry its operation id. */
  const send = (request: Exclude<BrowserHistoryRequestV1, { kind: "read_history" }>) => {
    if (!remember({ ...props.memory(), pending: request }))
      return Promise.resolve<HistoryCommandResult>({ kind: "unknown", message: UNSAVED });
    // The restore dialog stays open, its action loading, until the outcome answers.
    setBusy(true);
    setError(null);
    setNotice(null);
    return props.channel.send(request);
  };
  const settle = async (
    request: Exclude<BrowserHistoryRequestV1, { kind: "read_history" }>,
    outcome: HistoryCommandResult,
  ): Promise<void> => {
    if (disposed) return; // The original request stays persisted for the next document to reconcile.
    // A failed request closes the restore dialog: its error, and Retry where it applies, show inline.
    if (outcome.kind === "unknown") {
      setError(outcome.message);
      setReview(null);
      question.close();
      setBusy(false);
      return;
    }
    if (outcome.kind === "refused") {
      remember({ ...props.memory(), pending: null });
      setError(diagnosticText(outcome.diagnostics));
      setReview(null);
      question.close();
      await refresh();
      if (!disposed) setBusy(false);
      return;
    }
    remember({ ...props.memory(), pending: null });
    // Where focus goes once the refreshed lists render, if the change dropped it on the body.
    let focusAfter: string | null = null;
    if (request.kind === "update_history") {
      const operation = request.operation;
      if (operation.kind === "annotate-revision")
        clearEdit(`revision:${selectorKey(operation.selector)}`);
      else if (operation.kind === "create-milestone") {
        clearEdit("milestone:new");
        setCreating(false);
        focusAfter = NEW_MILESTONE_BUTTON;
      } else if (operation.kind === "edit-milestone")
        clearEdit(`milestone:${operation.milestoneId}`);
      else if (operation.kind === "delete-milestone") {
        if (openMilestone() === operation.milestoneId) setOpenMilestone(null);
        // The row after the deleted one, else the one before, else the section's New milestone.
        const entries = milestones()?.entries ?? [];
        const at = entries.findIndex((item) => item.id === operation.milestoneId);
        const next = entries[at + 1] ?? entries[at - 1];
        focusAfter = next === undefined ? NEW_MILESTONE_BUTTON : milestoneTrigger(next.id);
      }
    }
    question.close();
    setReview(null);
    for (const toast of historyOutcomeToasts(outcome.value)) showHelmToast(toast);
    await refresh();
    if (disposed) return;
    setBusy(false);
    if (focusAfter !== null) refocus(focusAfter);
  };
  const submit = async (
    request: Exclude<BrowserHistoryRequestV1, { kind: "read_history" | "restore_revision" }>,
    replay = false,
  ): Promise<void> => {
    if (admits(replay)) await settle(request, await send(request));
  };
  /** A restore through the shared runner; its question opens in the restore dialog. */
  const restore = async (request: RestoreRequest, replay = false): Promise<void> => {
    if (!admits(replay)) return;
    const outcome = await runRestore(request, {
      send,
      ask: (next) => {
        if (disposed) return Promise.resolve(null);
        setBusy(false);
        return question.ask(next);
      },
    });
    if (outcome !== null) await settle(request, outcome);
  };
  const mutate = (
    operation: Extract<BrowserHistoryRequestV1, { kind: "update_history" }>["operation"],
  ): void => {
    void submit({ kind: "update_history", operationId: operationId(), operation });
  };
  const view = (
    target: Extract<BrowserHistoryRequestV1, { kind: "view_revision" }>["target"],
  ): void => {
    void submit({ kind: "view_revision", operationId: operationId(), target });
  };
  const retry = (): void => {
    const pending = props.memory().pending;
    if (pending === null || pending.kind === "read_history") return;
    void (pending.kind === "restore_revision" ? restore(pending, true) : submit(pending, true));
  };
  const revisionInitial = (item: Revision): HistoryEditBuffer => ({
    title: item.title,
    description: item.description ?? "",
    milestoneId: item.milestoneId,
    baseVersion: item.version,
  });
  const milestoneInitial = (item: Milestone): HistoryEditBuffer => ({
    title: item.title,
    description: item.description ?? "",
    baseVersion: item.version,
  });
  const NEW_MILESTONE: HistoryEditBuffer = { title: "", description: "" };
  const saveRevision = (item: Revision): void => {
    const key = `revision:${selectorKey(item.accepted)}`;
    const buffer = edit(key, revisionInitial(item));
    if (
      !validDescription(buffer.description) ||
      new TextEncoder().encode(buffer.title).length > 1024
    ) {
      setError("Revision title or description exceeds its text limit.");
      return;
    }
    mutate({
      kind: "annotate-revision",
      selector: item.accepted,
      expectedVersion: buffer.baseVersion ?? item.version,
      metadata: {
        title: buffer.title.trim() || null,
        description: buffer.description || null,
        milestoneId: buffer.milestoneId ?? null,
      },
    });
  };
  const saveMilestone = (item: Milestone): void => {
    const key = `milestone:${item.id}`;
    const buffer = edit(key, milestoneInitial(item));
    if (!validTitle(buffer.title, 256) || !validDescription(buffer.description)) {
      setError("Milestone title or description is invalid or exceeds its text limit.");
      return;
    }
    mutate({
      kind: "edit-milestone",
      milestoneId: item.id,
      expectedVersion: buffer.baseVersion ?? item.version,
      title: buffer.title.trim(),
      description: buffer.description || null,
    });
  };
  const createMilestone = (): void => {
    const buffer = edit("milestone:new", NEW_MILESTONE);
    if (!validTitle(buffer.title, 256) || !validDescription(buffer.description)) {
      setError("Milestone title or description is invalid or exceeds its text limit.");
      return;
    }
    mutate({
      kind: "create-milestone",
      title: buffer.title.trim(),
      description: buffer.description || null,
    });
  };
  const cancelCreate = (): void => {
    clearEdit("milestone:new");
    setCreating(false);
    refocus(NEW_MILESTONE_BUTTON);
  };
  const startRestore = (target: RestoreRequest["target"], label: string): void => {
    const current = status();
    // The latest this restore is planned against: a revision saved after it refuses the restore.
    setReview({
      target,
      label,
      expectedLatest: current?.latest ?? null,
      ...(target.kind === "view" && current !== null
        ? { expectedSelection: current.selection }
        : {}),
    });
    question.close();
  };
  const commitRestore = (): void => {
    const item = review();
    if (
      item === null ||
      item.expectedLatest === null ||
      (item.target.kind === "view" && item.expectedSelection === undefined)
    )
      return;
    void restore({
      ...restoreRequest(item.target, item.expectedLatest),
      ...(item.expectedSelection === undefined
        ? {}
        : { expectedSelection: item.expectedSelection }),
    });
  };
  const cancelRestore = (): void => {
    // Once continuation is dispatched, cancellation cannot establish that nothing happened.
    if (busy()) return;
    if (confirmation() !== null) remember({ ...props.memory(), pending: null });
    question.answer(null);
    setReview(null);
  };
  const pending = (): boolean =>
    busy() || props.memory().pending !== null || props.memory().invalidPending !== null;
  /** Whether the request the button named `action` sent is running: it shows `loading`. */
  const sending = (action: string): boolean => busy() && sentBy() === action;
  /** Every other button waits, disabled, while a request is pending. */
  const waits = (action: string): boolean => pending() && !sending(action);
  const sendAs = (action: string, handler: () => void) => (): void => {
    setSentBy(action);
    handler();
  };
  const viewRows = () => {
    const current = status();
    return current === null ? null : historyViewRows(current, viewed()?.sequence ?? null);
  };
  const running = () => {
    const current = status();
    return current === null ? null : historyRunning(current, props.installed(), browserRevision());
  };
  createEffect(
    () => [status(), props.installed()] as const,
    ([current, installed]) => {
      if (current !== null)
        setBrowserRevision((previous) => nextBrowserRevision(previous, current, installed));
    },
  );
  // A settled action names no sender, so a later run that no button started shows no button loading.
  createEffect(busy, (running) => {
    if (!running) setSentBy(null);
  });
  /** The revision the active application runs: viewing or restoring it changes nothing. */
  const isActive = (selector: Selector): boolean => {
    const active = status()?.active;
    return active != null && selectorKey(active.selector) === selectorKey(selector);
  };
  /** The loaded details of `selector`, kept after it closes so that the closing slide shows them. */
  const detailOf = (selector: Selector): Revision | null => {
    const item = revision();
    return item !== null && selectorKey(item.accepted) === selectorKey(selector) ? item : null;
  };
  const expanded = (selector: Selector): boolean => {
    const open = openRevision();
    return open !== null && selectorKey(open) === selectorKey(selector);
  };
  // The milestone Select's options, one object per id and title for the panel's life: a new value
  // object makes the Select choose again, and type-to-jump reads `title` (a string option's text
  // would be its id).
  const milestoneOptions = new Map<string, MilestoneOption>();
  const milestoneOption = (id: string, title: string): MilestoneOption => {
    const known = milestoneOptions.get(id);
    if (known?.title === title) return known;
    const option = { id, title };
    milestoneOptions.set(id, option);
    return option;
  };
  const milestoneTitle = (id: string): string =>
    milestones()?.entries.find((group) => group.id === id)?.title ?? "Milestone";
  /** The project's short hash length; 7 until the first status arrives. */
  const shortLength = (): number => status()?.shortLength ?? 7;

  /**
   * The title and description of a revision or milestone, and a revision's milestone; the text
   * lives in the browser's history memory until saved, and a version changed elsewhere is never
   * rebased silently.
   */
  const annotationForm = (form: {
    readonly key: () => string;
    readonly initial: () => HistoryEditBuffer;
    readonly version: () => number;
    readonly kind: "revision" | "milestone" | "new";
    /** A field's keys; the new row creates on Enter in the title and cancels on Escape. */
    readonly onKeyDown?: (event: KeyboardEvent, field: "title" | "description") => void;
  }): JSX.Element => {
    const buffer = () => edit(form.key(), form.initial());
    const change = (changes: Partial<HistoryEditBuffer>) =>
      changeEdit(form.key(), form.initial(), changes);
    // Milestone ids, "" for Ungrouped: strings, so a fresh list keeps the Select's choice.
    const options = (): MilestoneOption[] => {
      const chosen = buffer().milestoneId;
      const groups = milestones()?.entries ?? [];
      return [
        milestoneOption(UNGROUPED, "Ungrouped"),
        ...(chosen && !groups.some((group) => group.id === chosen)
          ? [milestoneOption(chosen, "Current group (load more to inspect)")]
          : []),
        ...groups.map((group) => milestoneOption(group.id, group.title)),
      ];
    };
    const changed = () => {
      const base = props.memory().edits[form.key()]?.baseVersion;
      return base !== undefined && base !== form.version();
    };
    return (
      <div class="grid gap-3">
        <TextField
          value={buffer().title}
          onChange={(title: string) => change({ title })}
          disabled={pending()}
        >
          <TextFieldLabel>Title</TextFieldLabel>
          <TextFieldInput
            data-history-input={`${form.kind}-title`}
            class="h-8"
            ref={(element: HTMLInputElement) => {
              if (form.kind === "new") requestAnimationFrame(() => element.focus());
            }}
            onKeyDown={(event: KeyboardEvent) => form.onKeyDown?.(event, "title")}
          />
        </TextField>
        <TextField
          value={buffer().description}
          onChange={(description: string) => change({ description })}
          disabled={pending()}
        >
          <TextFieldLabel>Description</TextFieldLabel>
          <TextFieldTextArea
            data-history-input={`${form.kind}-description`}
            onKeyDown={(event: KeyboardEvent) => form.onKeyDown?.(event, "description")}
          />
        </TextField>
        <Show when={form.kind === "revision"}>
          <div class="grid gap-1.5">
            <span class="text-xs font-medium">Milestone</span>
            <Select<MilestoneOption>
              options={options()}
              optionValue="id"
              optionTextValue="title"
              disallowEmptySelection
              value={options().find((option) => option.id === (buffer().milestoneId ?? UNGROUPED))}
              disabled={pending()}
              onChange={(option) => {
                if (option !== null && option.id !== (buffer().milestoneId ?? UNGROUPED))
                  change({ milestoneId: option.id === UNGROUPED ? null : option.id });
              }}
              itemComponent={(item) => (
                <SelectItem item={item.item}>{item.item.rawValue.title}</SelectItem>
              )}
            >
              <SelectTrigger
                aria-label="Revision milestone"
                data-history-input="revision-milestone"
                class="h-8 text-sm"
              >
                <SelectValue<MilestoneOption>>
                  {(state) => state.selectedOption()?.title}
                </SelectValue>
              </SelectTrigger>
              <SelectContent {...HELM_OVERLAY_MARKS} />
            </Select>
          </div>
        </Show>
        <Show when={changed()}>
          <Callout variant="warning" role="status">
            <CalloutContent>
              This {form.kind === "revision" ? "annotation" : "milestone"} changed elsewhere. Your
              text is kept; review it before using the current version.
            </CalloutContent>
            <div class="mt-2 flex">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-history-action={
                  form.kind === "revision" ? "rebase-revision" : "rebase-milestone"
                }
                disabled={pending()}
                onClick={() => change({ baseVersion: form.version() })}
              >
                Use current version
              </Button>
            </div>
          </Callout>
        </Show>
      </div>
    );
  };

  /** A revision's detail inside its row: its restore source, the annotation form and actions. */
  const revisionDetail = (item: () => Revision): JSX.Element => (
    <div data-history-revision-detail={selectorKey(item().accepted)} class="grid gap-3 p-4">
      <Show when={item().restoreProvenance}>
        {(provenance) => (
          <p class="text-xs text-muted-foreground">
            Restored from #{provenance().targetSequence}
            {(() => {
              const from = provenance();
              return from.kind === "milestone" ? ` via milestone ${from.milestoneTitle}` : "";
            })()}
          </p>
        )}
      </Show>
      {annotationForm({
        key: () => `revision:${selectorKey(item().accepted)}`,
        initial: () => revisionInitial(item()),
        version: () => item().version,
        kind: "revision",
      })}
      <div class="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          data-history-action="save-revision"
          disabled={waits("save-revision")}
          loading={sending("save-revision")}
          onClick={sendAs("save-revision", () => saveRevision(item()))}
        >
          Save annotation
        </Button>
        <Show when={!isActive(item().accepted)}>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-history-action="view-revision"
            disabled={waits("view-revision")}
            loading={sending("view-revision")}
            onClick={sendAs("view-revision", () =>
              view({ kind: "revision", selector: item().accepted }),
            )}
          >
            View revision
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-history-action="restore-revision"
            disabled={pending()}
            onClick={() =>
              startRestore(
                { kind: "revision", selector: item().accepted },
                `Restore #${item().sequence} ${item().title} as latest`,
              )
            }
          >
            Restore as latest
          </Button>
        </Show>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-history-action="copy-revision-details"
          onClick={() => copyToClipboard(revisionDetails(item()), "Details copied")}
        >
          Copy details
        </Button>
      </div>
    </div>
  );

  /** A revision row of the list or of a milestone's members; the row opens its detail. */
  const RevisionRow = (row: {
    readonly selector: Selector;
    readonly title: JSX.Element;
    readonly meta: JSX.Element;
    readonly member?: boolean;
  }): JSX.Element => (
    <DetailRow
      open={expanded(row.selector)}
      onOpenChange={(open) => toggleRevision(row.selector, open)}
      marks={{
        [row.member ? "data-history-member" : "data-history-revision"]: selectorKey(row.selector),
      }}
      action={row.member ? "member-detail" : "revision-detail"}
      title={row.title}
      meta={row.meta}
      badges={
        <Show when={isActive(row.selector)}>
          <Badge variant="secondary" data-history-active="">
            Active
          </Badge>
        </Show>
      }
      loadingLabel="Loading the revision"
      detail={detailOf(row.selector)}
    >
      {revisionDetail}
    </DetailRow>
  );

  /** A milestone's detail inside its row: ids, the form, its actions and its members. */
  const milestoneDetail = (item: () => Milestone): JSX.Element => {
    const actions = () =>
      milestoneActions(item(), {
        latest: (status()?.latest ?? null) !== null,
        isDefault: milestones()?.defaultMilestoneId === item().id,
      });
    const run: Record<MilestoneActionId, () => void> = {
      "save-milestone": () => saveMilestone(item()),
      "view-milestone": () => view({ kind: "milestone", milestoneId: item().id }),
      "restore-milestone": () =>
        startRestore(
          { kind: "milestone", milestoneId: item().id },
          item().returnTargetSequence === null
            ? `Restore ${item().title} return point as latest`
            : `Restore ${item().title} return point #${item().returnTargetSequence} as latest`,
        ),
      "complete-milestone": () =>
        mutate({
          kind: "complete-milestone",
          milestoneId: item().id,
          expectedVersion: item().version,
        }),
      "complete-milestone-latest": () => {
        const latest = status()?.latest;
        if (latest)
          mutate({
            kind: "complete-milestone",
            milestoneId: item().id,
            expectedVersion: item().version,
            target: latest,
          });
      },
      "reopen-milestone": () =>
        mutate({
          kind: "reopen-milestone",
          milestoneId: item().id,
          expectedVersion: item().version,
        }),
      "set-default-milestone": () =>
        mutate({ kind: "set-default-milestone", milestoneId: item().id }),
      "clear-default-milestone": () => mutate({ kind: "set-default-milestone", milestoneId: null }),
      "delete-milestone": () => setDeleting(item()),
    };
    // A restore and a delete ask first, so they send nothing yet and show no `loading`.
    const press = (action: MilestoneActionId) =>
      action === "restore-milestone" || action === "delete-milestone"
        ? run[action]
        : sendAs(action, run[action]);
    const menuSending = () =>
      actions().some((entry) => entry.place === "menu" && sending(entry.action));
    const page = () => {
      const current = members();
      return current?.milestoneId === item().id ? current : null;
    };
    return (
      <div data-history-milestone-detail={item().id} class="grid gap-3 p-4">
        <p class="text-xs text-muted-foreground">
          Return point:{" "}
          {item().returnTargetSequence === null ? "none" : `#${item().returnTargetSequence}`}
        </p>
        {annotationForm({
          key: () => `milestone:${item().id}`,
          initial: () => milestoneInitial(item()),
          version: () => item().version,
          kind: "milestone",
        })}
        <div class="flex flex-wrap items-center gap-2">
          <For each={actions().filter((entry) => entry.place === "button")}>
            {(entry) => (
              <Button
                type="button"
                size="sm"
                variant={entry.action === "save-milestone" ? "default" : "secondary"}
                data-history-action={entry.action}
                disabled={
                  !entry.enabled ||
                  (entry.action === "restore-milestone" ? pending() : waits(entry.action))
                }
                loading={sending(entry.action)}
                onClick={press(entry.action)}
              >
                {entry.label}
              </Button>
            )}
          </For>
          <DropdownMenu placement="bottom-end">
            <DropdownMenuTrigger
              as={Button}
              size="icon-sm"
              variant="ghost"
              aria-label={`More actions for ${item().title}`}
              data-history-action="milestone-menu"
              disabled={pending() && !menuSending()}
              loading={menuSending()}
            >
              <HelmIcon name="ellipsis" />
            </DropdownMenuTrigger>
            <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
              <For each={actions().filter((entry) => entry.place === "menu")}>
                {(entry) => (
                  <>
                    <Show when={entry.danger}>
                      <DropdownMenuSeparator />
                    </Show>
                    <DropdownMenuItem
                      data-history-action={entry.action}
                      disabled={!entry.enabled}
                      class={
                        entry.danger
                          ? "text-destructive focus:bg-destructive/16 focus:text-destructive"
                          : undefined
                      }
                      onSelect={press(entry.action)}
                    >
                      {entry.label}
                    </DropdownMenuItem>
                  </>
                )}
              </For>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <p class="text-xs text-muted-foreground">
          Completion records a return point, not application health.
        </p>
        <div class="grid gap-1.5">
          <h4 class="px-1 text-xs font-medium text-muted-foreground">Members</h4>
          <Show
            when={page()}
            fallback={<ListLoading label="Loading the members" rows={2} size="sm" />}
          >
            {(current) => (
              <Show
                when={current().entries.length > 0}
                fallback={<p class="px-1 text-xs text-muted-foreground">No members yet.</p>}
              >
                <RowCard class="overflow-hidden">
                  <For each={current().entries}>
                    {(member) => (
                      <RevisionRow
                        selector={member.selector}
                        title={`#${member.sequence}`}
                        meta={
                          <RevisionHash
                            id={member.selector.acceptedRevisionId}
                            length={shortLength()}
                          />
                        }
                        member
                      />
                    )}
                  </For>
                </RowCard>
                <Show when={current().nextCursor}>
                  <LoadMore
                    action="more-members"
                    label="Load more members"
                    loading={loadingMore() === "members"}
                    onLoad={() => void more("members", () => loadMembers(item().id, true))}
                  />
                </Show>
              </Show>
            )}
          </Show>
        </div>
      </div>
    );
  };

  /** The new milestone row: Enter creates and Escape cancels. */
  const newMilestoneRow = (): JSX.Element => (
    <RowCard data-history-new-milestone="">
      <div class="grid gap-3 p-4">
        {annotationForm({
          key: () => "milestone:new",
          initial: () => NEW_MILESTONE,
          version: () => 0,
          kind: "new",
          onKeyDown: (event, field) => {
            if (event.key === "Enter" && field === "title") {
              event.preventDefault();
              sendAs("create-milestone", createMilestone)();
            } else if (event.key === "Escape") {
              event.preventDefault();
              cancelCreate();
            }
          },
        })}
        <div class="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-history-action="cancel-milestone"
            disabled={sending("create-milestone")}
            onClick={cancelCreate}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            data-history-action="create-milestone"
            disabled={waits("create-milestone")}
            loading={sending("create-milestone")}
            onClick={sendAs("create-milestone", createMilestone)}
          >
            Create
          </Button>
        </div>
      </div>
    </RowCard>
  );

  return (
    <aside
      ref={panel}
      data-history-panel=""
      aria-label="Project history"
      class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
    >
      <Show when={status()?.selection.mode === "historical"}>
        {/* The bar over a historical view: what shows, that authoring is paused, Return and Restore. */}
        <ModeBar
          label="Historical view"
          icon="history"
          title={`Viewing ${viewed()?.title ?? "a revision"}`}
          meta={
            <RevisionLine
              text={(() => {
                const current = status();
                return current === null
                  ? null
                  : historyViewMeta(current, viewed()?.sequence ?? null);
              })()}
              length={shortLength()}
            />
          }
          note="Authoring paused"
          marks={{ "data-history-version-bar": "" }}
        >
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-history-action="return-latest"
            disabled={waits("return-latest")}
            loading={sending("return-latest")}
            onClick={sendAs("return-latest", () => view({ kind: "latest" }))}
          >
            <HelmIcon name="arrow-left" />
            Return to latest
          </Button>
          <Button
            type="button"
            size="sm"
            data-history-action="restore-view"
            disabled={pending()}
            onClick={() => {
              const shown = viewed();
              startRestore(
                { kind: "view" },
                shown === null
                  ? "Restore this view as latest"
                  : `Restore #${shown.sequence} ${shown.title} as latest`,
              );
            }}
          >
            Restore this view
          </Button>
        </ModeBar>
      </Show>
      <div data-history-body="" class={TAB_BODY_CLASS}>
        <ConversationActivity />
        <Show
          when={status() !== null}
          fallback={
            <Show when={!loading() && error()} fallback={<ListLoading label="Loading history" />}>
              {(message) => (
                <ListFailure
                  title="History could not load"
                  message={message()}
                  marks={{ "data-history-error": "" }}
                  retryMarks={{ "data-history-action": "retry-read" }}
                  onRetry={() => void refresh()}
                />
              )}
            </Show>
          }
        >
          <div class="grid gap-2 empty:hidden">
            <Show when={error()}>
              {(value) => (
                <Alert variant="destructive" data-history-error="">
                  <AlertDescription class="break-words">{value()}</AlertDescription>
                  <div class="mt-2 flex">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-history-action="retry-read"
                      loading={loading()}
                      onClick={() => void refresh()}
                    >
                      Retry
                    </Button>
                  </div>
                </Alert>
              )}
            </Show>
            <Show when={notice()}>
              {(value) => (
                <p
                  role="status"
                  data-history-notice=""
                  class="px-1 text-xs text-muted-foreground break-words"
                >
                  {value()}
                </p>
              )}
            </Show>
            <Show when={props.memory().pending !== null}>
              <Callout
                variant={busy() || confirmation() ? "default" : "warning"}
                data-history-pending=""
              >
                <CalloutContent>
                  {busy()
                    ? "History operation in progress…"
                    : confirmation()
                      ? "Restore needs confirmation."
                      : "Outcome unknown. Retry the original operation ID before another change."}
                </CalloutContent>
                <Show when={!busy() && confirmation() === null}>
                  <div class="mt-2 flex">
                    <Button
                      type="button"
                      size="sm"
                      data-history-action="retry-operation"
                      loading={sending("retry-operation")}
                      onClick={sendAs("retry-operation", retry)}
                    >
                      Retry original operation
                    </Button>
                  </div>
                </Show>
              </Callout>
            </Show>
            <Show when={props.memory().invalidPending}>
              {(raw) => (
                <Alert variant="destructive" data-history-invalid-pending="">
                  <AlertTitle>A saved operation cannot be decoded</AlertTitle>
                  <AlertDescription>
                    Your edits remain here. Copy its original bytes before discarding it.
                  </AlertDescription>
                  <pre class="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground">
                    {raw()}
                  </pre>
                  <div class="mt-2 flex">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-history-action="discard-invalid-operation"
                      onClick={() => remember({ ...props.memory(), invalidPending: null })}
                    >
                      Discard unreadable operation
                    </Button>
                  </div>
                </Alert>
              )}
            </Show>
          </div>
          <RowCard class="overflow-hidden">
            <Collapsible
              forceMount
              open={statusOpen()}
              onOpenChange={setStatusOpen}
              class={CARD_FOLD_ROW_CLASS}
            >
              <CollapsibleTrigger class={CARD_FOLD_TRIGGER_CLASS}>
                Status
                <span
                  class="flex items-center gap-2 text-xs font-normal text-muted-foreground"
                  data-history-summary=""
                >
                  {(() => {
                    const current = status();
                    return current === null
                      ? "Loading"
                      : historyStatusSummary(current, viewed()?.sequence ?? null);
                  })()}
                  <FoldChevron />
                </span>
              </CollapsibleTrigger>
              {/* Mounted while closed for its marks; inert and hidden from assistive tech then. */}
              <CollapsiblePanel
                class="border-t border-border"
                data-history-status=""
                inert={!statusOpen()}
                aria-hidden={statusOpen() ? undefined : "true"}
              >
                {/* Fixed rows with reactive text: an installation update creates no component. */}
                <StatusRow label="Latest">
                  <RevisionLine text={viewRows()?.latest ?? LOADING} length={shortLength()} />
                </StatusRow>
                <StatusRow label="Showing" selection>
                  <RevisionLine text={viewRows()?.showing ?? LOADING} length={shortLength()} />
                </StatusRow>
                <StatusRow
                  label="Running"
                  hidden={running()?.together == null}
                  installed={running()?.together == null ? undefined : props.installed().phase}
                >
                  {running()?.together ?? ""}
                </StatusRow>
                <StatusRow label="Server" hidden={running()?.together != null}>
                  {running()?.server ?? "Loading"}
                </StatusRow>
                <StatusRow
                  label="This browser"
                  hidden={running()?.together != null}
                  installed={running()?.together == null ? props.installed().phase : undefined}
                >
                  {running()?.browser ?? props.installed().phase}
                </StatusRow>
                <div class="flex justify-end px-3 py-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-history-action="copy-status-details"
                    disabled={status() === null}
                    onClick={() => {
                      const current = status();
                      if (current !== null)
                        copyToClipboard(
                          historyStatusDetails(current, props.installed()),
                          "Details copied",
                        );
                    }}
                  >
                    Copy details
                  </Button>
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </RowCard>
          <Tabs
            value={props.memory().section}
            onChange={(section: string) =>
              remember({
                ...props.memory(),
                section: section === "milestones" ? "milestones" : "revisions",
              })
            }
          >
            <TabsList aria-label="History sections" class="grid w-full grid-cols-2">
              <TabsTrigger value="revisions" data-history-action="revisions">
                Revisions
              </TabsTrigger>
              <TabsTrigger value="milestones" data-history-action="milestones">
                Milestones
              </TabsTrigger>
            </TabsList>
            <TabsContent value="revisions" class="mt-4 grid gap-2">
              <Show when={revisions()} fallback={<ListLoading label="Loading the revisions" />}>
                {(page) => (
                  <Show
                    when={page().entries.length > 0}
                    fallback={
                      <ListMessage
                        title="No revisions yet"
                        description="Each accepted change to the application is saved here."
                      />
                    }
                  >
                    <RowCard aria-label="Accepted revisions" class="overflow-hidden">
                      <For each={page().entries}>
                        {(entry) => (
                          <RevisionRow
                            selector={entry.annotation.accepted}
                            title={entry.annotation.title}
                            meta={
                              <>
                                #{entry.sequence} ·{" "}
                                <RevisionHash
                                  id={entry.annotation.accepted.acceptedRevisionId}
                                  length={shortLength()}
                                />
                                {" · "}
                                <AcceptedTime at={entry.annotation.acceptedAt} />
                                {` · ${entry.annotation.origin}`}
                                {entry.annotation.milestoneId
                                  ? ` · ${milestoneTitle(entry.annotation.milestoneId)}`
                                  : ""}
                              </>
                            }
                          />
                        )}
                      </For>
                    </RowCard>
                    <Show when={page().nextCursor}>
                      <LoadMore
                        action="more-revisions"
                        label="Load more revisions"
                        loading={loadingMore() === "revisions"}
                        onLoad={() => void more("revisions", () => loadList(revisionList, true))}
                      />
                    </Show>
                  </Show>
                )}
              </Show>
            </TabsContent>
            <TabsContent value="milestones" class="mt-4">
              <TitledSection
                title="Milestones"
                actions={
                  <IconButton
                    label="New milestone"
                    variant="ghost"
                    size="icon-xs"
                    tooltipMarks={HELM_OVERLAY_MARKS}
                    data-history-action="new-milestone"
                    disabled={creating()}
                    onClick={() => setCreating(true)}
                  >
                    <HelmIcon name="plus" />
                  </IconButton>
                }
              >
                <Show when={creating()}>{newMilestoneRow()}</Show>
                <Show when={milestones()} fallback={<ListLoading label="Loading the milestones" />}>
                  {(page) => (
                    <Show
                      when={page().entries.length > 0}
                      fallback={
                        <Show when={!creating()}>
                          <ListMessage
                            title="No milestones"
                            description="Group revisions into a milestone to mark a return point."
                          />
                        </Show>
                      }
                    >
                      <RowCard aria-label="Milestones" class="overflow-hidden">
                        <For each={page().entries}>
                          {(item) => (
                            <DetailRow
                              open={openMilestone() === item.id}
                              onOpenChange={(open) => toggleMilestone(item.id, open)}
                              marks={{ "data-history-milestone": item.id }}
                              action="milestone-detail"
                              title={item.title}
                              meta={`${item.memberCount} ${item.memberCount === 1 ? "member" : "members"}`}
                              badges={
                                <>
                                  <Show when={page().defaultMilestoneId === item.id}>
                                    <Badge variant="secondary">Default</Badge>
                                  </Show>
                                  <Badge variant={item.status === "open" ? "outline" : "success"}>
                                    {item.status === "open" ? "Open" : "Completed"}
                                  </Badge>
                                </>
                              }
                              loadingLabel="Loading the milestone"
                              detail={milestone()?.id === item.id ? milestone() : null}
                            >
                              {milestoneDetail}
                            </DetailRow>
                          )}
                        </For>
                      </RowCard>
                      <Show when={page().nextCursor}>
                        <LoadMore
                          action="more-milestones"
                          label="Load more milestones"
                          loading={loadingMore() === "milestones"}
                          onLoad={() =>
                            void more("milestones", () => loadList(milestoneList, true))
                          }
                        />
                      </Show>
                    </Show>
                  )}
                </Show>
              </TitledSection>
            </TabsContent>
          </Tabs>
        </Show>
      </div>
      <RestoreConfirmDialog
        open={review() !== null || confirmation() !== null}
        title={confirmation() === null ? "Restore as latest" : "Restore needs confirmation"}
        description={
          <>
            {review()?.label ??
              (() => {
                // A confirmation answered after this tab forgot its review names its target.
                const target = confirmation()?.target;
                return target === undefined
                  ? "Restore this revision as latest"
                  : `Restore ${shortRevisionId(target.acceptedRevisionId, shortLength())} as latest`;
              })()}
            .{" "}
            {confirmation() === null
              ? "Current application data is retained. Karst checks clean source and drafts before restoring."
              : "Answer what the restore asks before it goes on."}
          </>
        }
        assessment={question.assessment()}
        confirmLabel="Check and restore"
        holdLabel="Continue this restore"
        busy={busy()}
        loading={sending(confirmation() === null ? "confirm-restore" : "continue-restore")}
        actionAttribute="data-history-action"
        confirmAction={confirmation() === null ? "confirm-restore" : "continue-restore"}
        cancelAction={confirmation() === null ? "cancel-restore" : "cancel-confirmation"}
        onConfirm={(answer) => {
          if (answer === null) sendAs("confirm-restore", commitRestore)();
          else if (confirmation() !== null)
            sendAs("continue-restore", () => question.answer(answer))();
        }}
        onCancel={cancelRestore}
      />
      {/* A destructive confirmation with focus on Cancel: no milestone undelete exists. */}
      <AlertDialog
        open={deleting() !== null}
        onOpenChange={(open: boolean) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent
          showCloseButton={false}
          data-helm-overlay=""
          onCloseAutoFocus={(event: Event) => {
            if (deleteRow === "") return;
            event.preventDefault();
            panel?.querySelector<HTMLElement>(milestoneTrigger(deleteRow))?.focus();
            deleteRow = "";
          }}
        >
          <AlertDialogIcon variant="destructive">
            <HelmIcon name="trash" class="size-5" />
          </AlertDialogIcon>
          <AlertDialogTitle>Delete {deleting()?.title}?</AlertDialogTitle>
          <AlertDialogDescription class="text-sm">
            Its revisions stay in history and become ungrouped. A deleted milestone cannot be
            restored.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-history-action="cancel-delete-milestone"
              onClick={() => setDeleting(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              data-history-action="confirm-delete-milestone"
              onClick={() => {
                const item = deleting();
                deleteRow = item?.id ?? "";
                setDeleting(null);
                if (item !== null)
                  sendAs("delete-milestone", () =>
                    mutate({
                      kind: "delete-milestone",
                      milestoneId: item.id,
                      expectedVersion: item.version,
                    }),
                  )();
              }}
            >
              Delete group
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}

/** A current-shell mount, independent of the retained application and Helm. */
export function mountHistoryPanel(
  element: HTMLElement,
  options: HistoryPanelOptions = {},
): HistoryPanelMount {
  const channel = options.channel ?? historyPageChannel();
  let currentMemory = readHistoryPanelMemory();
  const [memory, setMemory] = createSignal(currentMemory);
  const [installed, setInstalled] = createSignal<HistoryInstallation>({
    phase: "waiting",
    versionId: null,
  });
  const updateMemory = (next: HistoryPanelMemory): boolean => {
    currentMemory = next;
    setMemory(next);
    return writeHistoryPanelMemory(next);
  };
  const dispose = render(
    () => (
      <HistoryPanel
        channel={channel}
        memory={() => {
          memory();
          return currentMemory;
        }}
        setMemory={updateMemory}
        installed={installed}
      />
    ),
    element,
  );
  return {
    dispose() {
      dispose();
      if (options.channel === undefined) channel.close();
    },
    prepareReload: () => writeHistoryPanelMemory(currentMemory),
    setInstalled,
  };
}
