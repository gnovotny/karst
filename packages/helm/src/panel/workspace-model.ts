// Helm workspace's state: which
// tools this tab has open, the project's program list, and the tool cards' saved results.
//
// The open-tools list is per tab. It lives in `sessionStorage` and on a page global, so it
// survives a reload and the standalone→embedded panel handover (two bundles, one document).
// Only the list is kept: a tool's state is reconstructed when it mounts.
//
// Each panel bundle has its own model over the shared list; a model reads the list again before it
// changes it or posts from it, as the other bundle may have changed it since.
//
// While a tool is open, this tab's client holds its program (`channel.view`): opening a tool posts
// its view open, closing it or its eviction at the bound posts it closed. A model posts its
// restored tools open when it starts and every open tool again on a feed (re)open, so a failed open
// is retried; the service ignores repeats. Unmounting a panel posts nothing: the other bundle may
// still show the tools, and the client's end releases what it held.

import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";

import { PROGRAM_WORKSPACE_CHANGED_EVENT } from "@karst/chat/program-changed-event";
import type { ProgramSourceFile } from "@karst/authoring-surface/program-id";
import { PROGRAM_SAVE_TOOLS, programSaveOf } from "@karst/chat/program-links";
import type { HelmMessage, HelmState, HelmToolPart } from "@karst/chat/state";
import {
  ownProgramWorkspaceProgramIdV1,
  type ProgramWorkspaceProgramV1,
} from "../workspace-protocol";
import { HELM_STORAGE_KEYS, readStored, writeStored } from "./storage";
import type { WorkspaceChannel } from "./workspace-channel";

/** Page global shared by the standalone and the embedded panel bundles. */
export const HELM_WORKSPACE_GLOBAL: unique symbol = Symbol.for("karst.helm.workspace.v1");
const HELM_WORKSPACE_MAX_TOOLS = 16;

interface WorkspaceMemory {
  readonly open: readonly string[];
  /** The program shown; null shows the program list (open tools stay mounted behind it). */
  readonly selected: string | null;
}

const EMPTY: WorkspaceMemory = Object.freeze({ open: Object.freeze([]), selected: null });

function ownMemory(value: unknown): WorkspaceMemory | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as { open?: unknown; selected?: unknown };
  if (!Array.isArray(row.open)) return null;
  const open: string[] = [];
  for (const id of row.open) {
    try {
      const owned = ownProgramWorkspaceProgramIdV1(id);
      if (!open.includes(owned)) open.push(owned);
    } catch {
      return null;
    }
  }
  if (open.length > HELM_WORKSPACE_MAX_TOOLS) return null;
  const selected =
    typeof row.selected === "string" && open.includes(row.selected) ? row.selected : null;
  return Object.freeze({ open: Object.freeze(open), selected });
}

/** The page global first (the other panel bundle's latest write), then this tab's storage. */
function readWorkspaceMemory(): WorkspaceMemory {
  const held = ownMemory((globalThis as Record<PropertyKey, unknown>)[HELM_WORKSPACE_GLOBAL]);
  if (held !== null) return held;
  const stored = readStored(HELM_STORAGE_KEYS.workspace);
  if (stored === null) return EMPTY;
  try {
    return ownMemory(JSON.parse(stored)) ?? EMPTY;
  } catch {
    return EMPTY;
  }
}

function writeWorkspaceMemory(memory: WorkspaceMemory): void {
  const value = Object.freeze({ open: Object.freeze([...memory.open]), selected: memory.selected });
  try {
    (globalThis as Record<PropertyKey, unknown>)[HELM_WORKSPACE_GLOBAL] = value;
  } catch {
    // A frozen global keeps storage as the only copy.
  }
  writeStored(HELM_STORAGE_KEYS.workspace, JSON.stringify(value));
}

// ── The workspace ──────────────────────────────────────────────────────────────────────────────

type ProgramsView =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly programs: readonly ProgramWorkspaceProgramV1[] }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The selected program's head source, shown on request. `failed` carries a transport message or a
 * refusal as `CODE: message`. A program's source is untrusted member text; it is only ever shown
 * as text.
 */
export type ProgramSourceView =
  | { readonly kind: "closed" }
  | { readonly kind: "loading"; readonly programId: string }
  | { readonly kind: "failed"; readonly programId: string; readonly message: string }
  | {
      readonly kind: "read";
      readonly programId: string;
      readonly revisionId: string;
      readonly isHead: boolean;
      readonly files: readonly ProgramSourceFile[];
    };

export interface HelmWorkspace {
  readonly openIds: Accessor<readonly string[]>;
  readonly selected: Accessor<string | null>;
  readonly programs: Accessor<ProgramsView>;
  /** The selected program's source; closed whenever the selection changes. */
  readonly source: Accessor<ProgramSourceView>;
  /** Show the selected program's head source (a no-op while shown or nothing is selected), or hide it. */
  showSource(shown: boolean): void;
  /** Opens a program (mounting its tool) and shows it. */
  open(programId: string): void;
  /** Closes a program's tool; closing the shown one shows the list. */
  close(programId: string): void;
  select(programId: string): void;
  /** Shows the program list; open tools stay mounted. */
  showList(): void;
  /** Re-read the program list now. */
  refresh(): void;
  /** The listed row of an open or saved program, when the list has been read. */
  program(programId: string): ProgramWorkspaceProgramV1 | undefined;
  /** The gateway routes the tools' status and controls use. */
  readonly channel: WorkspaceChannel;
}

export interface WorkspaceOptions {
  /** The selected conversation's state. */
  readonly state: Accessor<HelmState>;
  /** The selected conversation. */
  readonly conversation: Accessor<string | null>;
  readonly channel: WorkspaceChannel;
  /** Whether the program list is shown; the list is read only while it or a tool is visible. */
  readonly listOpen: Accessor<boolean>;
}

/**
 * Owns the open-tools list and the program list for one panel mount. Opens a tool automatically
 * when this tab saw a standard source tool of its selected conversation report the first saved head:
 * a part already complete when first seen (a snapshot after reload or a switch) is not "live".
 */
export function createHelmWorkspace(options: WorkspaceOptions): HelmWorkspace {
  const initial = readWorkspaceMemory();
  // Mirror what this mount starts from on the page global, so the other panel bundle finds it
  // even when storage becomes unavailable.
  writeWorkspaceMemory(initial);
  const [openIds, setOpenIds] = createSignal<readonly string[]>(initial.open);
  const [selected, setSelected] = createSignal<string | null>(initial.selected);
  const [programs, setPrograms] = createSignal<ProgramsView>({ kind: "idle" });
  const [source, setSource] = createSignal<ProgramSourceView>({ kind: "closed" });
  // The list's own copy: a Solid signal write is visible to reads only after the next flush, and a
  // second change in the same turn must build on the first.
  let memory = initial;
  // The program whose source is shown. A new read or a selection change overtakes any answer in flight.
  let sourceProgram: string | null = null;
  let sourceSequence = 0;
  const closeSource = (): void => {
    sourceSequence += 1;
    sourceProgram = null;
    setSource({ kind: "closed" });
  };
  const readSource = (programId: string): void => {
    const current = ++sourceSequence;
    if (untrack(source).kind !== "read") setSource({ kind: "loading", programId });
    void options.channel.source(programId).then((result) => {
      if (disposed || current !== sourceSequence) return;
      if (!result.ok) setSource({ kind: "failed", programId, message: result.message });
      else if (result.value.kind === "refused")
        setSource({
          kind: "failed",
          programId,
          message: result.value.diagnostics.map((row) => `${row.code}: ${row.message}`).join("; "),
        });
      else
        setSource({
          kind: "read",
          programId,
          revisionId: result.value.revisionId,
          isHead: result.value.isHead,
          files: result.value.files,
        });
    });
  };
  const showSource = (shown: boolean): void => {
    if (!shown) {
      closeSource();
      return;
    }
    if (sourceProgram !== null || memory.selected === null) return;
    sourceProgram = memory.selected;
    readSource(sourceProgram);
  };
  const adopt = (next: WorkspaceMemory): void => {
    if (next.selected !== memory.selected) closeSource();
    memory = next;
    setOpenIds(next.open);
    setSelected(next.selected);
  };
  const change = (next: WorkspaceMemory): void => {
    adopt(next);
    writeWorkspaceMemory(next);
  };
  /** The shared list's latest copy: the other panel bundle may have changed it. */
  const sync = (): void => {
    const shared = readWorkspaceMemory();
    if (
      shared.selected !== memory.selected ||
      shared.open.length !== memory.open.length ||
      shared.open.some((id, index) => id !== memory.open[index])
    )
      adopt(shared);
  };

  let sequence = 0;
  let disposed = false;
  const refresh = (): void => {
    const current = ++sequence;
    if (untrack(programs).kind !== "loaded") setPrograms({ kind: "loading" });
    void options.channel.programs().then((result) => {
      if (disposed || current !== sequence) return;
      setPrograms(
        result.ok
          ? { kind: "loaded", programs: result.value.programs }
          : { kind: "failed", message: result.message },
      );
    });
  };
  const wanted = (): boolean => memory.open.length > 0 || untrack(options.listOpen);
  let refreshQueued = false;
  const refreshSoon = (): void => {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      if (!disposed && wanted()) refresh();
    });
  };

  const view = (programId: string, shown: boolean): void => {
    void options.channel.view(programId, shown);
  };
  const open = (programId: string): void => {
    const id = ownProgramWorkspaceProgramIdV1(programId);
    sync();
    // The oldest tool closes when the bound is reached; the newest is the one asked for.
    const opened = !memory.open.includes(id);
    const next = opened ? [...memory.open, id].slice(-HELM_WORKSPACE_MAX_TOOLS) : memory.open;
    const evicted = memory.open.filter((kept) => !next.includes(kept));
    change({ open: next, selected: id });
    if (opened) view(id, true);
    for (const gone of evicted) view(gone, false);
    refreshSoon();
  };
  const close = (programId: string): void => {
    sync();
    if (!memory.open.includes(programId)) return;
    change({
      open: memory.open.filter((id) => id !== programId),
      selected: memory.selected === programId ? null : memory.selected,
    });
    view(programId, false);
  };
  const showList = (): void => {
    sync();
    change({ open: memory.open, selected: null });
  };
  const select = (programId: string): void => {
    sync();
    if (!memory.open.includes(programId)) return;
    change({ open: memory.open, selected: programId });
  };

  // Auto-open: tool calls of the selected conversation this tab saw pending or running. Selecting
  // another conversation forgets them, so a call that completed while this tab showed another
  // conversation is not "observed live" (its card still offers Open tool).
  const running = new Set<string>();
  let shownSession: string | null = null;
  let shownGeneration = 0;
  // The messages walked last time. A message is frozen, so one that is the same object at the same
  // index has the same parts, and walking it again changes nothing: its running calls are already
  // in `running` and its finished ones already left it. Only the messages a delta replaced are
  // walked, so a streamed delta's walk does not grow with the conversation. Selecting another
  // conversation clears `running` and walks every message again.
  let walked: readonly HelmMessage[] = [];
  createEffect(
    () => ({ messages: options.state().messages, sessionId: options.conversation() }),
    ({ messages, sessionId }) => {
      if (sessionId !== shownSession) {
        running.clear();
        walked = [];
        shownSession = sessionId;
        shownGeneration += 1;
      }
      const seen = walked;
      walked = messages;
      for (let index = 0; index < messages.length; index += 1) {
        const message = messages[index]!;
        if (message === seen[index] || message.role !== "assistant") continue;
        for (const part of message.parts)
          if (part.kind === "tool" && PROGRAM_SAVE_TOOLS.has(part.toolName))
            observe(part, sessionId);
      }
    },
  );
  function observe(part: HelmToolPart, sessionId: string | null): void {
    if (part.status === "pending" || part.status === "running") {
      running.add(part.toolCallId);
      return;
    }
    if (!running.delete(part.toolCallId)) return;
    const save = programSaveOf(part);
    if (save === null || sessionId === null) return;
    const generation = shownGeneration;
    // Saved results intentionally carry no fabricated predecessor. Current history proves
    // first creation, and an overtaken saved result must not open itself automatically.
    void options.channel
      .history(save.programId)
      .then((result) => {
        if (
          disposed ||
          generation !== shownGeneration ||
          untrack(options.conversation) !== sessionId ||
          !result.ok ||
          result.value.kind !== "history" ||
          result.value.head !== save.revisionId ||
          !result.value.revisions.some(
            (row) => row.revisionId === save.revisionId && row.baseRevisionId === null,
          )
        )
          return;
        open(save.programId);
      })
      .catch(() => undefined);
  }

  createEffect(options.listOpen, (listed) => {
    if (listed) refreshSoon();
  });
  if (typeof document !== "undefined") {
    const onChanged = (event: Event): void => {
      refreshSoon();
      const detail = (
        event as CustomEvent<{ readonly kind?: unknown; readonly programId?: unknown } | null>
      ).detail;
      if (detail?.kind === "feed-open") {
        sync();
        for (const id of memory.open) view(id, true);
      }
      if (
        sourceProgram !== null &&
        (detail?.kind === "feed-open" || detail?.programId === sourceProgram)
      )
        readSource(sourceProgram);
    };
    document.addEventListener(PROGRAM_WORKSPACE_CHANGED_EVENT, onChanged);
    onCleanup(() => document.removeEventListener(PROGRAM_WORKSPACE_CHANGED_EVENT, onChanged));
  }
  if (initial.open.length > 0) refreshSoon();
  for (const id of initial.open) view(id, true);
  onCleanup(() => {
    disposed = true;
  });

  return {
    openIds,
    selected,
    programs,
    source,
    showSource,
    showList,
    open,
    close,
    select,
    refresh: () => refreshSoon(),
    channel: options.channel,
    program(programId) {
      const view = programs();
      return view.kind === "loaded"
        ? view.programs.find((row) => row.programId === programId)
        : undefined;
    },
  };
}
