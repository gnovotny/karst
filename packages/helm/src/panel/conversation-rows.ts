import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

import type { HelmCommandFailure } from "@karst/chat/binding";
import type { HelmSessionRowV1, HelmSessionSetAsideV1 } from "@karst/chat/protocol";
import {
  instructionSelectionTitle,
  instructionSetTitle,
  type SettingsInstructionSetsV1,
} from "@karst/chat/settings-protocol";
import type { HelmBinding } from "./use-helm";

export interface ConversationRows {
  readonly sessions: Accessor<readonly HelmSessionRowV1[]>;
  readonly loading: Accessor<boolean>;
  /** Whether a list has answered yet; until then `sessions` holds no row. */
  readonly loaded: Accessor<boolean>;
  /** Why the last list failed; null when it did not. */
  readonly failure: Accessor<string | null>;
  /** Working state the service moved aside at open, as the last list named it; null for none. */
  readonly setAside: Accessor<readonly HelmSessionSetAsideV1[] | null>;
  refresh(connected?: boolean): Promise<void>;
}

/** The line Helm's chat list shows for one folder of working state the service moved aside. */
export function setAsideText(row: HelmSessionSetAsideV1): string {
  return `${row.label} could not be read and were moved to ${row.folder}.`;
}

/**
 * The project's conversation rows. The stream opens only once the Helm service is available: load
 * then, and again after reconnect, a conversation change or its first message; disconnect invalidates any list response
 * still in flight. A hidden panel loads nothing. One list serves the picker and the controls that follow the selected row's policy.
 */
export function createConversationRows(
  binding: HelmBinding,
  shown: Accessor<boolean>,
): ConversationRows {
  const [sessions, setSessions] = createSignal<readonly HelmSessionRowV1[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [setAside, setSetAside] = createSignal<readonly HelmSessionSetAsideV1[] | null>(null);
  let requestSequence = 0;
  let previousKey: string | undefined;

  const refresh = async (connected = binding.view().link === "open"): Promise<void> => {
    const sequence = ++requestSequence;
    setLoading(connected);
    setFailure(null);
    if (!connected) return;
    const result = await binding.list();
    if (sequence !== requestSequence) return;
    setLoading(false);
    if (!result.ok) {
      setFailure(failureText(result.failure));
      return;
    }
    setSessions(result.list.sessions);
    setLoaded(true);
    setSetAside(result.list.setAside ?? null);
  };

  // Field by field: only the fields below re-run this effect's key.
  const state = () => binding.stateFields;
  createEffect(
    () =>
      JSON.stringify([
        shown() && binding.viewFields.link === "open",
        binding.conversationId(),
        state().contextToken,
        state().session?.id,
        state().session?.name,
        // A new chat's row names its first message once it has one: list once more then.
        state().messages.length > 0,
      ]),
    (key) => {
      if (key === previousKey) return;
      previousKey = key;
      const [connected] = JSON.parse(key) as [boolean];
      void refresh(connected);
    },
  );
  onCleanup(() => {
    requestSequence += 1;
  });
  return { sessions, loading, loaded, failure, setAside, refresh };
}

export function failureText(failure: HelmCommandFailure): string {
  return failure.kind === "diagnostic"
    ? `${failure.diagnostic.code}: ${failure.diagnostic.message}`
    : failure.kind === "pi"
      ? failure.error
      : failure.message;
}

/**
 * A row's title: its application's name, its own name, its first message, else "New chat" (rows
 * alike are told apart by their detail's time).
 */
/** The title of a conversation with no name, application or message yet. */
export const NEW_CHAT_LABEL = "New chat";
/** The title of a selected conversation whose row and snapshot have not arrived yet. */
export const LOADING_CHAT_LABEL = "Loading chat…";

export function rowLabel(row: HelmSessionRowV1): string {
  const application = row.owner?.kind === "application" ? row.owner.name : undefined;
  return application || row.name || row.preview || NEW_CHAT_LABEL;
}

/**
 * The picker's title for the selected conversation. `loading`: its snapshot or the row list is
 * still on its way, so the title is not yet known.
 *
 * Example: after a reload with a stored selection, the title reads "Loading chat…" until the list
 * names the row ("chat") or the snapshot names the session; "Current chat" is only a delivered
 * conversation that has neither.
 */
export function selectedLabel(
  conversationId: string | null,
  rows: readonly HelmSessionRowV1[],
  sessionName: string | undefined,
  loading: boolean,
): string {
  if (conversationId === null) return NEW_CHAT_LABEL;
  const row = rows.find((item) => item.id === conversationId);
  if (row !== undefined) return rowLabel(row);
  return sessionName ?? (loading ? LOADING_CHAT_LABEL : "Current chat");
}

/**
 * The dock strip's title after its line: the selected conversation's name, or none while the
 * label is a placeholder. A new chat has no name yet, and a loading one's line already reads
 * "Loading chat…", which the title would repeat.
 */
export function dockTitle(
  conversationId: string | null,
  rows: readonly HelmSessionRowV1[],
  sessionName: string | undefined,
  loading: boolean,
): string {
  const label = selectedLabel(conversationId, rows, sessionName, loading);
  return label === NEW_CHAT_LABEL || label === LOADING_CHAT_LABEL ? "" : label;
}

const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** When the conversation last changed, relative to now; empty when unknown. */
function relativeTime(at: string | null): string {
  if (at === null) return "";
  const diff = new Date(at).getTime() - Date.now();
  if (Number.isNaN(diff)) return "";
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of UNITS)
    if (Math.abs(diff) >= size) return format.format(Math.round(diff / size), unit);
  return "just now";
}

/**
 * A row's kind and state, then its first message when the title is a name. A chat on instruction
 * options other than the project's names them: as the composer's picker reads them when `sets`
 * (the launch reply's) is known, else each option's title.
 */
export function rowDetail(
  row: HelmSessionRowV1,
  selected: string | null,
  sets?: Pick<SettingsInstructionSetsV1, "options" | "groups">,
): string {
  const instructions = (selection: readonly string[]): string =>
    sets === undefined
      ? selection.map(instructionSetTitle).join(" · ") || "Default"
      : instructionSelectionTitle(sets, selection);
  const named =
    row.name !== undefined || (row.owner?.kind === "application" && row.owner.name !== undefined);
  return [
    named && row.preview !== rowLabel(row) ? row.preview : "",
    row.owner?.kind === "program"
      ? `Program ${row.owner.programId}`
      : row.owner?.kind === "application"
        ? "Application chat"
        : "",
    row.instructionSet === undefined ? "" : `Instructions ${instructions(row.instructionSet)}`,
    row.busy === true && row.id !== selected ? "Running" : "",
    row.interrupted === true ? "Interrupted" : "",
    row.inUse === true && !row.active ? "In use by a terminal" : "",
    relativeTime(row.modified),
  ]
    .filter((part) => part !== "")
    .join(" · ");
}
