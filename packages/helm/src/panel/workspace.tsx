// Helm workspace region: the program list, and one open program at a time. It fills Helm's
// Programs tab; without the shell it sits above the conversation log behind a Programs toggle.
// Never inside the log, so appending or scrolling messages never re-creates a tool. The panel keeps
// this region mounted while it is hidden.
//
// The list shows each program's name, id and badge (`programBadge`); choosing one opens it. An open
// program shows a header (back to the list, its name, badge, and a menu: Change with the agent,
// Open its conversation, Close program), what needs attention (Unsaved with Save and Discard; the
// status alerts with Cancel run, Retry or Repair), then its views: Tool, Source and History.
// Going back to the list keeps opened programs mounted; Close program unmounts one.
// Each tool mounts through the bundled `karst/programs` `Program`, under
// Helm root's owner: it sees no page-level providers, only exported application modules
// and server functions. The standalone panel (no application running) never calls the provider.
//
// The `karst/programs` module (`@karst/client-runtime/programs`) is bundled:
// the panel ships both in the release's `karst/helm` export and in the frozen standalone panel,
// and that module only reads the page global provider.
//
// Each open tool shows its status (`program-status.tsx`: the service's generation read and the
// mount's own status, settled and running apart; alerts above the views, the record under
// History) and explicit controls. Every control names its
// exact target: Cancel the displayed run, Retry and Repair against the displayed head, Restore
// against the head the history displayed. Nothing runs without a click, and a refusal is shown
// with its code.
//
// An unsaved (ephemeral) program is marked Unsaved on its list row and its header.
// Its tool offers Save, against the settled head the status read displayed,
// and Discard, which ends it: its mount stops with KST_PROGRAM_ENDED and every later reference reports it.
// Neither shows once the program is saved or ended.
// The Source view shows the program's head source as read-only text, read through the author's
// workspace route while the view shows.
// Closing a tab disposes its mount (releasing the activation) and never cancels a
// run; a reopened tool reads the run's status again. "Change with the agent" prefills the creating
// conversation's composer and selects that conversation; it starts nothing. Both it and
// "Open its conversation" switch Helm to its Chat tab.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import {
  Badge,
  Button,
  Callout,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  readableLabel,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@karst/catalog";

import { Program } from "@karst/client-runtime/programs";
import { PROGRAM_WORKSPACE_CHANGED_EVENT } from "@karst/chat/program-changed-event";
import {
  type ProgramWorkspaceDiscardV1,
  type ProgramWorkspaceGenerationV1,
  type ProgramWorkspaceHistoryV1,
  type ProgramWorkspaceRestoreV1,
  type ProgramWorkspaceSaveV1,
  type ProgramWorkspaceStartV1,
} from "../workspace-protocol";
import { CenteredFailure, CenteredLoading } from "./centered-state";
import { prefillComposerDraft } from "./composer";
import { showHelmTab } from "./helm-shell";
import { HelmIcon } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import {
  ownProgramMountStatus,
  programBadge,
  programStatusLines,
  ProgramStatusText,
  splitStatusLines,
  type ProgramBadge,
  type ProgramGenerationView,
  type ProgramMountStatus,
  type ProgramRefusal,
} from "./program-status";
import {
  CARD_FOLD_ROW_CLASS,
  CARD_FOLD_TRIGGER_CLASS,
  FoldChevron,
  RowCard,
  CardRow,
  TitledSection,
} from "./settings-layout";
import type { HelmBinding } from "./use-helm";
import type { WorkspaceResult } from "./workspace-channel";
import type { HelmWorkspace, ProgramSourceView } from "./workspace-model";

/**
 * Why an open tool waits instead of mounting. A waiting state is expected, not a fault, so it is
 * a UI state rather than a diagnostic: `application-not-running` while the standalone panel shows
 * (before the first successful boot, after `rollback-failed`); the tool mounts when the embedded
 * panel takes over.
 */
type WorkspaceToolWaiting = "application-not-running";

/** Run states the runner retries (`program-generation.ts` `RETRYABLE`). */
const RETRYABLE: ReadonlySet<string> = new Set(["exhausted", "failed", "interrupted", "cancelled"]);
/** The repair runner's `problem` bound. */
const REPAIR_PROBLEM_MAX_CHARS = 8 * 1024;

function Waiting(props: {
  readonly reason: WorkspaceToolWaiting;
  readonly programId: string;
}): JSX.Element {
  return (
    <div
      role="status"
      data-helm-workspace-tool-waiting={props.reason}
      class="p-4 text-xs text-muted-foreground"
    >
      The application is not running, so {props.programId} waits. It opens when the application
      runs.
    </div>
  );
}

function ToolMount(props: {
  readonly programId: string;
  readonly applicationAccess: boolean;
  readonly onStatus: (status: ProgramMountStatus | null) => void;
}): JSX.Element {
  if (!untrack(() => props.applicationAccess)) {
    return <Waiting reason="application-not-running" programId={untrack(() => props.programId)} />;
  }
  return (
    <div data-helm-workspace-tool-mount={untrack(() => props.programId)} class="p-3">
      {/* The workspace's own Repair (`helm-repair`) replaces the notice's application-origin one. */}
      <Program
        id={untrack(() => props.programId)}
        repair={false}
        onStatus={(status: unknown) => props.onStatus(ownProgramMountStatus(status))}
        fallback={<p class="text-xs text-muted-foreground">Loading tool…</p>}
      />
    </div>
  );
}

type HistoryView =
  | { readonly kind: "closed" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "read"; readonly history: ProgramWorkspaceHistoryV1 };

/** A control's answer other than a refusal (the status shows refusals). */
type ControlNotice = { readonly tone: "plain" | "error"; readonly text: string };

/**
 * Mount errors a model repair can address: the served runtime's `REPAIRABLE_STOP_CODES`
 * (compatibility KST_PROGRAM_ACTIVATION_NOT_READY/KST_PROGRAM_SUSPENDED/KST_PROGRAM_IMAGE_NOT_CURRENT; the program's client faults KST_PROGRAM_CLIENT_JSX_UNSUPPORTED–KST_PROGRAM_CLIENT_ENTRY_INVALID), restated, plus
 * KST_PROGRAM_CLIENT_UPDATE_FAILED, an in-place update that failed and reverted while the instance runs. Host, gateway
 * and image faults are not the program's and offer no Repair. The workspace test asserts the
 * correspondence.
 */
export const WORKSPACE_REPAIRABLE_CODES: ReadonlySet<string> = new Set([
  "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED",
  "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED",
  "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
  "KST_PROGRAM_CLIENT_ENTRY_INVALID",
  "KST_PROGRAM_ACTIVATION_NOT_READY",
  "KST_PROGRAM_SUSPENDED",
  "KST_PROGRAM_CLIENT_UPDATE_FAILED",
  "KST_PROGRAM_IMAGE_NOT_CURRENT",
]);

function mountNeedsRepair(mount: ProgramMountStatus | null): boolean {
  // A starting mount that waits (KST_PROGRAM_ACTIVATION_NOT_READY settling) is not a fault yet.
  return (
    mount !== null &&
    mount.phase !== "starting" &&
    ((mount.error ?? []).some((row) => WORKSPACE_REPAIRABLE_CODES.has(row.code)) ||
      mount.compatibility === "suspended")
  );
}

function problemOf(mount: ProgramMountStatus | null): string | undefined {
  const text = (mount?.error ?? [])
    .map((row) => row.message ?? row.code)
    .join("\n")
    .slice(0, REPAIR_PROBLEM_MAX_CHARS);
  return text.trim().length === 0 ? undefined : text;
}

interface ToolPanelProps {
  readonly programId: string;
  readonly workspace: HelmWorkspace;
  readonly binding: HelmBinding;
  readonly applicationAccess: boolean;
  readonly selected: boolean;
  /** The tool fills the Programs tab rather than sharing the panel with the conversation. */
  readonly fill: boolean;
}

function ToolPanel(props: ToolPanelProps): JSX.Element {
  const id = untrack(() => props.programId);
  const workspace = props.workspace;
  const channel = workspace.channel;
  const [generation, setGeneration] = createSignal<ProgramGenerationView>({ kind: "unread" });
  const [mount, setMount] = createSignal<ProgramMountStatus | null>(null);
  const [refusal, setRefusal] = createSignal<ProgramRefusal | null>(null);
  // The saved head as the shown refusal knew it (a head conflict's current head, else the displayed
  // one). A status read showing another head means the refusal is stale, and it is cleared.
  let refusalHead: string | null | undefined;
  const [notice, setNotice] = createSignal<ControlNotice | null>(null);
  const [pending, setPending] = createSignal(false);
  // The button whose control `pending` runs: it shows `loading`, the others wait disabled.
  const [sentBy, setSentBy] = createSignal<string | null>(null);
  const sending = (action: string): boolean => pending() && sentBy() === action;
  const waits = (action: string): boolean => pending() && sentBy() !== action;
  const sendAs = (action: string, handler: () => void) => (): void => {
    setSentBy(action);
    handler();
  };
  // A settled action names no sender, so a later run that no button started shows no button loading.
  createEffect(pending, (running) => {
    if (!running) setSentBy(null);
  });
  const [history, setHistory] = createSignal<HistoryView>({ kind: "closed" });
  // Signal writes are read back only after the next flush; these flags close same-task repeats.
  let pendingNow = false;
  let historyOpen = false;
  let disposed = false;

  // The service side: read now (a reopened tab discovers a run that kept going), on every change
  // event naming this program or a feed (re)connect, and after every control answer.
  let readSequence = 0;
  let readQueued = false;
  const readStatus = (): void => {
    if (readQueued) return;
    readQueued = true;
    queueMicrotask(() => {
      readQueued = false;
      if (disposed) return;
      const sequence = ++readSequence;
      void channel.generation(id).then((result) => {
        if (disposed || sequence !== readSequence) return;
        setGeneration(
          result.ok
            ? { kind: "read", status: result.value }
            : { kind: "failed", message: result.message },
        );
        if (
          result.ok &&
          result.value.generationUnavailable === undefined &&
          refusalHead !== undefined &&
          result.value.head !== refusalHead
        ) {
          showRefusal(null);
        }
      });
    });
  };
  let historySequence = 0;
  const readHistory = (): void => {
    const sequence = ++historySequence;
    if (untrack(history).kind !== "read") setHistory({ kind: "loading" });
    void channel.history(id).then((result) => {
      if (disposed || !historyOpen || sequence !== historySequence) return;
      setHistory(
        result.ok
          ? { kind: "read", history: result.value }
          : { kind: "failed", message: result.message },
      );
    });
  };
  readStatus();
  if (typeof document !== "undefined") {
    const onChanged = (event: Event): void => {
      const detail = (
        event as CustomEvent<{ readonly kind?: unknown; readonly programId?: unknown } | null>
      ).detail;
      if (detail?.kind !== "feed-open" && detail?.programId !== id) return;
      readStatus();
      if (historyOpen) readHistory();
    };
    document.addEventListener(PROGRAM_WORKSPACE_CHANGED_EVENT, onChanged);
    onCleanup(() => document.removeEventListener(PROGRAM_WORKSPACE_CHANGED_EVENT, onChanged));
  }
  onCleanup(() => {
    disposed = true;
  });

  /** The workspace shows one program's source, the selected one. */
  const sourceView = (): ProgramSourceView => {
    const view = workspace.source();
    return view.kind !== "closed" && view.programId === id ? view : { kind: "closed" };
  };

  /** The service's last read, when it read the program. */
  const read = (): ProgramWorkspaceGenerationV1 | null => {
    const view = generation();
    return view.kind === "read" && view.status.generationUnavailable === undefined
      ? view.status
      : null;
  };
  const run = () => read()?.run ?? null;

  const showRefusal = (next: ProgramRefusal | null): void => {
    if (next === null) refusalHead = undefined;
    else {
      const params = next.diagnostics[0].repair.params ?? {};
      const conflict =
        typeof params.currentHead === "string" || params.currentHead === null
          ? params.currentHead
          : undefined;
      refusalHead =
        conflict !== undefined
          ? conflict
          : next.currentHead !== undefined
            ? next.currentHead
            : (untrack(read)?.head ?? null);
    }
    setRefusal(next);
  };

  /** One control request at a time; its answer is shown, then the status is read again. */
  async function control<T>(
    send: () => Promise<WorkspaceResult<T>>,
    settle: (value: T) => void,
  ): Promise<void> {
    if (pendingNow) return;
    pendingNow = true;
    setPending(true);
    showRefusal(null);
    setNotice(null);
    const result = await send();
    pendingNow = false;
    if (disposed) return;
    setPending(false);
    if (result.ok) settle(result.value);
    else setNotice({ tone: "error", text: result.message });
    readStatus();
  }
  const started =
    (action: string) =>
    (answer: ProgramWorkspaceStartV1): void => {
      if (answer.kind === "refused")
        showRefusal({ diagnostics: [answer.diagnostic], run: answer.run });
      else setNotice({ tone: "plain", text: `${action} started run ${answer.runId}.` });
    };

  const cancel = (): void => {
    const current = run();
    if (current?.status !== "running") return;
    void control(
      () => channel.cancel({ programId: id, runId: current.runId }),
      (answer) => {
        if (answer.kind === "refused")
          showRefusal({ diagnostics: [answer.diagnostic], run: answer.run });
        else
          setNotice({
            tone: "plain",
            text: `Cancel of run ${answer.runId} accepted; the run settles shortly.`,
          });
      },
    );
  };
  const retry = (): void => {
    const status = read();
    if (status === null || status.run === null || !RETRYABLE.has(status.run.status)) return;
    void control(
      () => channel.retry({ programId: id, expectedHead: status.head }),
      started("Retry"),
    );
  };
  const repair = (): void => {
    const head = read()?.head ?? null;
    if (head === null) return;
    const problem = problemOf(untrack(mount));
    void control(
      () =>
        channel.repair({
          programId: id,
          expectedHead: head,
          ...(problem === undefined ? {} : { problem }),
        }),
      started("Repair"),
    );
  };
  /** Save the displayed settled head of an unsaved program. */
  const save = (): void => {
    const status = read();
    if (status?.persistence !== "ephemeral" || status.settledHead === null) return;
    const expectedHead = status.settledHead;
    void control(
      () => channel.save({ programId: id, expectedHead }),
      (answer: ProgramWorkspaceSaveV1) => {
        if (answer.kind === "refused")
          showRefusal({ diagnostics: [answer.diagnostic], run: answer.run });
        else
          setNotice({
            tone: "plain",
            text: `Saved revision ${answer.savedHead}; the program is kept.`,
          });
        workspace.refresh();
      },
    );
  };
  /** End an unsaved program: its mount stops and later references report KST_PROGRAM_ENDED. */
  const discard = (): void => {
    if (read()?.persistence !== "ephemeral") return;
    void control(
      () => channel.discard(id),
      (answer: ProgramWorkspaceDiscardV1) => {
        if (answer.kind === "refused") showRefusal({ diagnostics: answer.diagnostics, run: null });
        else
          setNotice({
            tone: "plain",
            text:
              answer.persistence === "ephemeral"
                ? `Discarded ${id}; the program has ended.`
                : `${id} is saved, so Discard changed nothing.`,
          });
        workspace.refresh();
      },
    );
  };
  const restore = (revisionId: string, expectedHead: string): void => {
    void control(
      () => channel.restore({ programId: id, revisionId, expectedHead }),
      (answer: ProgramWorkspaceRestoreV1) => {
        if (answer.kind === "saved") {
          setNotice({
            tone: "plain",
            text: `Restored ${revisionId} as the new head revision ${answer.revisionId}.`,
          });
        } else {
          showRefusal({
            diagnostics: answer.diagnostics,
            run: null,
            ...(answer.kind === "refused" && answer.currentHead !== undefined
              ? { currentHead: answer.currentHead }
              : {}),
          });
        }
        if (historyOpen) readHistory();
      },
    );
  };

  /** The creating conversation first, else the program's own conversation. */
  const conversation = (): string | null => {
    const row = workspace.program(id);
    return row?.creatingConversation?.sessionId ?? row?.conversation?.sessionId ?? null;
  };
  const shownConversation = (): string | null => props.binding.conversationId();
  /** Selecting is client-side: the panel subscribes the conversation; no command is sent. */
  const showConversation = (): void => {
    const sessionId = conversation();
    if (sessionId === null) return;
    setNotice(null);
    props.binding.select(sessionId);
    showHelmTab(document, "chat");
  };
  const changeTool = (): void => {
    const sessionId = conversation();
    if (sessionId === null) return;
    const head = read()?.head ?? workspace.program(id)?.head ?? null;
    prefillComposerDraft(
      sessionId,
      `Change program ${id}${head === null ? "" : ` (expected head ${head})`}: `,
    );
    setNotice(null);
    if (sessionId !== untrack(shownConversation)) props.binding.select(sessionId);
    showHelmTab(document, "chat");
  };

  const name = readableLabel(id);
  const retryOffered = (): boolean => RETRYABLE.has(run()?.status ?? "");
  const repairOffered = (): boolean =>
    (read()?.head ?? null) !== null && run()?.status !== "running" && mountNeedsRepair(mount());
  const status = createMemo(() =>
    splitStatusLines(
      programStatusLines({ generation: generation(), mount: mount(), refusal: refusal() }),
      retryOffered(),
    ),
  );
  const badge = (): ProgramBadge | null => {
    const status = read();
    const row = workspace.program(id);
    if (status !== null)
      return programBadge({
        head: status.head,
        persistence: status.persistence,
        runStatus: status.run?.status ?? null,
      });
    return row === undefined
      ? null
      : programBadge({
          head: row.head,
          persistence: row.persistence,
          runStatus: row.generation?.run?.status ?? null,
        });
  };
  const unsaved = (): boolean => read()?.persistence === "ephemeral";
  const attention = (): boolean =>
    status().alerts.length > 0 || run()?.status === "running" || retryOffered() || repairOffered();

  // The program's views. The tool stays mounted under Source and History; History reads the
  // revisions while it shows, and Source asks the workspace for the head source while it shows.
  const [view, setView] = createSignal<ProgramView>("tool");
  createEffect(view, (shown) => {
    historyOpen = shown === "history";
    if (historyOpen) readHistory();
    else {
      historySequence += 1;
      setHistory({ kind: "closed" });
    }
  });
  createEffect(
    () => props.selected && view() === "source",
    (shown) => {
      if (shown) workspace.showSource(true);
      else if (untrack(() => props.selected)) workspace.showSource(false);
    },
  );

  return (
    <div
      role="region"
      aria-label={name}
      data-helm-workspace-tool={id}
      class={
        !props.selected
          ? "hidden"
          : props.fill
            ? "flex min-h-0 flex-1 flex-col"
            : "flex min-h-0 flex-col"
      }
    >
      <header class="flex shrink-0 items-center gap-2 border-b border-sidebar-border py-2 pl-2 pr-3">
        <IconButton
          variant="ghost"
          label="All programs"
          tooltipMarks={HELM_OVERLAY_MARKS}
          data-helm-action="program-list"
          onClick={() => workspace.showList()}
        >
          <HelmIcon name="arrow-left" />
        </IconButton>
        <div class="grid min-w-0 flex-1">
          <h2 class="truncate text-sm font-semibold">{name}</h2>
          <p class="truncate font-mono text-xs text-muted-foreground">{id}</p>
        </div>
        <Show when={badge()}>{(shown) => <ProgramBadgeView badge={shown()} />}</Show>
        <DropdownMenu placement="bottom-end">
          <DropdownMenuTrigger
            as={Button}
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`More actions for ${name}`}
            data-helm-action="program-menu"
          >
            <HelmIcon name="ellipsis" />
          </DropdownMenuTrigger>
          <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
            <DropdownMenuItem
              data-helm-action="change-tool"
              disabled={conversation() === null}
              onSelect={changeTool}
            >
              Change with the agent
            </DropdownMenuItem>
            <DropdownMenuItem
              data-helm-action="tool-conversation"
              disabled={conversation() === null || conversation() === shownConversation()}
              onSelect={showConversation}
            >
              Open its conversation
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* Closing disposes the tool's mount and never cancels its generation run. */}
            <DropdownMenuItem
              data-helm-action="close-tool"
              data-program={id}
              onSelect={() => workspace.close(id)}
            >
              Close program
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div
        class={
          props.fill
            ? "chat-messages-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-7 pt-4 text-sm [scrollbar-gutter:stable]"
            : "max-h-96 space-y-3 overflow-y-auto px-3 py-3 text-sm"
        }
      >
        <Show when={unsaved()}>
          <Callout data-helm-unsaved={id} class="flex flex-wrap items-center gap-2 text-xs">
            <p class="min-w-0 flex-[1_1_12rem]">
              Not saved yet. Save keeps it; Discard, a restart or 10 minutes with no page open ends
              it.
            </p>
            <div class="flex gap-2">
              <Show when={read()?.settledHead !== null}>
                <Button
                  type="button"
                  size="sm"
                  data-helm-action="save-program"
                  data-program={id}
                  disabled={waits("save-program")}
                  loading={sending("save-program")}
                  onClick={sendAs("save-program", save)}
                >
                  Save
                </Button>
              </Show>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-helm-action="discard-program"
                data-program={id}
                disabled={waits("discard-program")}
                loading={sending("discard-program")}
                onClick={sendAs("discard-program", discard)}
              >
                Discard
              </Button>
            </div>
          </Callout>
        </Show>
        <Show when={attention()}>
          <Callout
            variant={status().alerts.some((line) => line.tone === "error") ? "error" : "default"}
            data-program-status=""
            class="grid gap-2 text-xs"
          >
            <For each={status().alerts}>
              {(line) => <ProgramStatusText line={line} class="break-words" />}
            </For>
            <Show when={run()?.status === "running" || retryOffered() || repairOffered()}>
              <div class="flex flex-wrap gap-2">
                <Show when={run()?.status === "running"}>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-helm-action="cancel-run"
                    data-program={id}
                    disabled={waits("cancel-run")}
                    loading={sending("cancel-run")}
                    onClick={sendAs("cancel-run", cancel)}
                  >
                    Cancel run
                  </Button>
                </Show>
                <Show when={retryOffered()}>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-helm-action="retry-run"
                    data-program={id}
                    disabled={waits("retry-run")}
                    loading={sending("retry-run")}
                    onClick={sendAs("retry-run", retry)}
                  >
                    Retry
                  </Button>
                </Show>
                <Show when={repairOffered()}>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-helm-action="repair-program"
                    data-program={id}
                    disabled={waits("repair-program")}
                    loading={sending("repair-program")}
                    onClick={sendAs("repair-program", repair)}
                  >
                    Repair
                  </Button>
                </Show>
              </div>
            </Show>
          </Callout>
        </Show>
        <Show when={notice()}>
          {(value) => (
            <p
              role={value().tone === "error" ? "alert" : "status"}
              data-helm-workspace-notice={value().tone}
              class={
                value().tone === "error"
                  ? "break-words px-1 text-xs text-destructive"
                  : "break-words px-1 text-xs text-muted-foreground"
              }
            >
              {value().text}
            </p>
          )}
        </Show>
        <Tabs value={view()} onChange={(value: string) => setView(programView(value))}>
          <TabsList aria-label={`${name} views`} class="grid w-full grid-cols-3">
            <TabsTrigger value="tool" data-helm-action="tool-view">
              Tool
            </TabsTrigger>
            <TabsTrigger value="source" data-helm-action="tool-source">
              Source
            </TabsTrigger>
            <TabsTrigger value="history" data-helm-action="tool-history">
              History
            </TabsTrigger>
          </TabsList>
          <TabsContent
            value="tool"
            forceMount
            class="mt-3 hidden rounded-xl border border-border bg-background data-[selected]:block"
          >
            <ToolMount
              programId={id}
              applicationAccess={props.applicationAccess}
              onStatus={setMount}
            />
          </TabsContent>
          <TabsContent value="source" class="mt-3 grid gap-3">
            <SourceView view={sourceView()} />
          </TabsContent>
          {/* Mounted while hidden: the status record is always on the page. */}
          <TabsContent value="history" forceMount class="mt-3 hidden gap-5 data-[selected]:grid">
            <TitledSection title="Status">
              <RowCard class="py-1.5">
                <For each={status().details}>
                  {(line) => (
                    <ProgramStatusText
                      line={line}
                      class="break-all px-4 py-1.5 text-xs text-muted-foreground"
                    />
                  )}
                </For>
              </RowCard>
            </TitledSection>
            <TitledSection title="Revisions">
              <RevisionList
                history={history()}
                waits={waits}
                sending={sending}
                restore={(revisionId, head) =>
                  sendAs(`restore:${revisionId}`, () => restore(revisionId, head))()
                }
              />
            </TitledSection>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

type ProgramView = "tool" | "source" | "history";
const programView = (value: string): ProgramView =>
  value === "source" || value === "history" ? value : "tool";

function ProgramBadgeView(props: { readonly badge: ProgramBadge }): JSX.Element {
  return (
    <Badge
      data-helm-program-badge={props.badge.state}
      variant={
        props.badge.state === "failed"
          ? "error"
          : props.badge.state === "unsaved"
            ? "warning"
            : props.badge.state === "generating"
              ? "secondary"
              : "outline"
      }
      class="shrink-0"
    >
      {props.badge.label}
    </Badge>
  );
}

/** A revision id cut to its scheme and first hash characters; the full id is the title. */
const shortRevision = (revisionId: string): string => {
  const at = revisionId.lastIndexOf(":");
  return at < 0 || revisionId.length - at <= 13 ? revisionId : `${revisionId.slice(0, at + 13)}…`;
};

function RevisionList(props: {
  readonly history: HistoryView;
  readonly waits: (action: string) => boolean;
  readonly sending: (action: string) => boolean;
  readonly restore: (revisionId: string, head: string) => void;
}): JSX.Element {
  const listed = () =>
    props.history.kind === "read" && props.history.history.kind === "history"
      ? props.history.history
      : null;
  const failure = (): string | null => {
    const view = props.history;
    if (view.kind === "failed") return view.message;
    if (view.kind === "read" && view.history.kind === "refused")
      return view.history.diagnostics.map((row) => `${row.code}: ${row.message}`).join("; ");
    return null;
  };
  return (
    <Show
      when={listed()}
      fallback={
        <Show
          when={failure()}
          fallback={<CenteredLoading label="Loading revisions" class="h-auto" />}
        >
          {(message) => (
            <p role="alert" class="break-words px-1 text-xs text-destructive">
              {message()}
            </p>
          )}
        </Show>
      }
    >
      {(shown) => (
        <RowCard data-helm-tool-history="" data-helm-history-head={shown().head}>
          <For each={shown().revisions}>
            {(row) => (
              <CardRow
                size="compact"
                data-helm-history-revision={row.revisionId}
                title={
                  <span title={row.revisionId} class="font-mono text-xs">
                    {shortRevision(row.revisionId)}
                  </span>
                }
              >
                <Show
                  when={row.revisionId === shown().head}
                  fallback={
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-helm-action="restore-revision"
                      data-revision={row.revisionId}
                      disabled={props.waits(`restore:${row.revisionId}`)}
                      loading={props.sending(`restore:${row.revisionId}`)}
                      onClick={() => props.restore(row.revisionId, shown().head)}
                    >
                      Restore
                    </Button>
                  }
                >
                  <Badge variant="outline">Current</Badge>
                </Show>
              </CardRow>
            )}
          </For>
        </RowCard>
      )}
    </Show>
  );
}

function SourceView(props: { readonly view: ProgramSourceView }): JSX.Element {
  const read = () => (props.view.kind === "read" ? props.view : null);
  return (
    <Show
      when={read()}
      fallback={
        <Show
          when={props.view.kind === "failed" ? props.view.message : null}
          fallback={<CenteredLoading label="Loading source" class="h-auto" />}
        >
          {(message) => (
            <p role="alert" class="break-words px-1 text-xs text-destructive">
              {message()}
            </p>
          )}
        </Show>
      }
    >
      {(shown) => (
        <div data-helm-tool-source="" class="grid gap-3">
          <p
            data-helm-source-revision={shown().revisionId}
            title={shown().revisionId}
            class="px-1 text-xs text-muted-foreground"
          >
            {shown().isHead ? "Current revision" : "Revision"}{" "}
            <span class="font-mono">{shortRevision(shown().revisionId)}</span>
          </p>
          <For each={shown().files}>
            {(file) => (
              <section
                data-helm-source-file={file.path}
                class="min-w-0 overflow-hidden rounded-xl border border-border bg-background"
              >
                <h3 class="break-all border-b border-border px-3 py-2 font-mono text-xs text-muted-foreground">
                  {file.path}
                </h3>
                <pre class="overflow-x-auto p-3 font-mono text-xs leading-relaxed whitespace-pre">
                  {file.source}
                </pre>
              </section>
            )}
          </For>
        </div>
      )}
    </Show>
  );
}

export interface WorkspaceRegionProps {
  readonly workspace: HelmWorkspace;
  readonly binding: HelmBinding;
  /** Fixed per panel mount: only the embedded panel mounts tools. */
  readonly applicationAccess: boolean;
  /** The panel is hidden: the region stays mounted and is not displayed. */
  readonly hidden: boolean;
  readonly listOpen: boolean;
  /** Absent in the Programs tab, which shows the list without a toggle and lets tools fill it. */
  readonly onListOpen?: (open: boolean) => void;
}

/** The program list: each program's name, id and badge; choosing one opens and shows it. */
function ProgramList(props: { readonly workspace: HelmWorkspace; readonly fill: boolean }) {
  const workspace = props.workspace;
  const programs = () => {
    const view = workspace.programs();
    return view.kind === "loaded" ? view.programs : null;
  };
  return (
    <div
      data-helm-program-list=""
      class={
        props.fill
          ? "chat-messages-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-7 pt-5 text-sm [scrollbar-gutter:stable]"
          : "max-h-72 overflow-y-auto px-3 pb-3 text-sm"
      }
    >
      <Show
        when={programs()}
        fallback={
          <Show
            when={(() => {
              const view = workspace.programs();
              return view.kind === "failed" ? view.message : null;
            })()}
            fallback={<CenteredLoading label="Loading programs" />}
          >
            {(message) => (
              <CenteredFailure>
                <p>{message()}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => workspace.refresh()}
                >
                  Reload programs
                </Button>
              </CenteredFailure>
            )}
          </Show>
        }
      >
        {(listed) => (
          <Show
            when={listed().length > 0}
            fallback={
              <div
                data-helm-program-empty=""
                class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
              >
                <HelmIcon name="blocks" class="size-6 text-muted-foreground" />
                <p class="font-medium">No programs yet</p>
                <p class="max-w-64 text-xs text-muted-foreground">Ask the agent to build one.</p>
              </div>
            }
          >
            <TitledSection title="Programs">
              <RowCard class="overflow-hidden">
                <For each={listed()}>
                  {(row) => {
                    const shown = () =>
                      programBadge({
                        head: row.head,
                        persistence: row.persistence,
                        runStatus: row.generation?.run?.status ?? null,
                      });
                    return (
                      <div data-helm-program={row.programId} class={CARD_FOLD_ROW_CLASS}>
                        <Button
                          variant="unstyled"
                          data-helm-action="open-program"
                          disabled={row.head === null}
                          class={cn(
                            CARD_FOLD_TRIGGER_CLASS,
                            "h-auto min-h-14 whitespace-normal py-2.5 disabled:cursor-default disabled:opacity-100 disabled:hover:bg-transparent",
                          )}
                          onClick={() => workspace.open(row.programId)}
                        >
                          <span class="grid min-w-0 flex-1 gap-0.5">
                            <span class="truncate">{readableLabel(row.programId)}</span>
                            <span class="truncate font-mono text-xs font-normal text-muted-foreground">
                              {row.programId}
                            </span>
                          </span>
                          <Show when={shown()}>
                            {(badge) => <ProgramBadgeView badge={badge()} />}
                          </Show>
                          <Show when={row.head !== null}>
                            <FoldChevron />
                          </Show>
                        </Button>
                      </div>
                    );
                  }}
                </For>
              </RowCard>
            </TitledSection>
          </Show>
        )}
      </Show>
    </div>
  );
}

export function WorkspaceRegion(props: WorkspaceRegionProps): JSX.Element {
  const workspace = props.workspace;
  const applicationAccess = untrack(() => props.applicationAccess);
  const toggle = untrack(() => props.onListOpen);
  const fill = toggle === undefined;

  return (
    <section
      data-helm-workspace=""
      aria-label="Programs"
      class={
        props.hidden
          ? "hidden"
          : fill
            ? "flex min-h-0 flex-1 flex-col"
            : "flex flex-col border-b border-sidebar-border"
      }
    >
      {toggle === undefined ? null : (
        <div class="flex items-center px-3 py-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-helm-action="programs"
            aria-expanded={props.listOpen ? "true" : "false"}
            onClick={() => toggle(!props.listOpen)}
          >
            <HelmIcon name="blocks" />
            Programs
          </Button>
        </div>
      )}
      <Show when={workspace.selected() === null && (fill || props.listOpen)}>
        <ProgramList workspace={workspace} fill={fill} />
      </Show>
      <For each={workspace.openIds()}>
        {(id) => (
          <ToolPanel
            programId={id}
            workspace={workspace}
            binding={props.binding}
            applicationAccess={applicationAccess}
            selected={workspace.selected() === id}
            fill={fill}
          />
        )}
      </For>
    </section>
  );
}
