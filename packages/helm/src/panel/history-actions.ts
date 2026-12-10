// What History offers on a milestone, and where: the three actions a person takes most as buttons,
// the rest in the row's "…" menu. And how History and Undo/Redo report a settled request: as toasts.
// Plain TS, no JSX.

import type { BrowserHistoryValueV1 } from "@karst/authoring-surface/project-history-browser";

import type { HistoryCommandResult } from "./history-channel";

type Milestone = Extract<BrowserHistoryValueV1, { kind: "milestone" }>["milestone"];

/** A toast's content, as the catalog `showToast` takes it. */
export interface HistoryToast {
  readonly variant: "default" | "success" | "warning" | "error";
  readonly title: string;
  readonly description?: string;
}

const coded = (rows: readonly { readonly code: string; readonly message: string }[]): string =>
  rows.map((row) => `${row.code}: ${row.message}`).join(" ");

/**
 * The toasts for History's served change: a view, a restore and its warnings, or a saved edit. A
 * restore that asks for confirmation reports nothing: the dialog asks.
 */
export function historyOutcomeToasts(value: BrowserHistoryValueV1): readonly HistoryToast[] {
  if (value.kind === "view") {
    const activation = value.activation;
    if (activation === "superseded")
      return [{ variant: "warning", title: "A later view selection superseded this one." }];
    if (activation === "replayed")
      return [
        {
          variant: "default",
          title: "The original view operation already settled.",
          description: "The current selection was refreshed.",
        },
      ];
    return activation.kind === "held"
      ? [
          {
            variant: "warning",
            title: "View selected; activation held.",
            description: activation.reason ?? "unknown",
          },
        ]
      : [{ variant: "success", title: "View selected and application activated." }];
  }
  if (value.kind === "restore") {
    if (value.outcome === "confirmation-required") return [];
    const delivery = value.delivery;
    const source =
      delivery.sourceSynchronization.kind === "not-applicable"
        ? "No source folder"
        : `Source ${delivery.sourceSynchronization.kind}`;
    return [
      {
        variant: value.outcome === "accepted" ? "success" : "default",
        title: value.outcome === "accepted" ? "Restored as latest." : "Restore changed nothing.",
        description: `${source}; application ${delivery.application.kind}; serving ${delivery.servedPromotion.kind}.`,
      },
      ...(value.warnings !== undefined && value.warnings.length > 0
        ? [
            {
              variant: "warning" as const,
              title: "Restored with a warning",
              description: coded(value.warnings),
            },
          ]
        : []),
    ];
  }
  return [{ variant: "success", title: "History change saved." }];
}

/**
 * The toast for an Undo or Redo (`label`) that settled without a confirmation to ask: a refusal or
 * an unknown outcome as an error, an accepted step's warnings as a warning; null for a quiet success.
 */
export function historyStepToast(
  label: string,
  outcome: HistoryCommandResult,
): HistoryToast | null {
  if (outcome.kind === "unknown")
    return {
      variant: "error",
      title: `${label} outcome unknown`,
      description: `${outcome.message.replace(/[^.!?]$/u, "$&.")} Check History before trying again.`,
    };
  if (outcome.kind === "refused")
    return { variant: "error", title: `${label} refused`, description: coded(outcome.diagnostics) };
  const value = outcome.value;
  return value.kind === "restore" &&
    value.outcome !== "confirmation-required" &&
    value.warnings !== undefined &&
    value.warnings.length > 0
    ? {
        variant: "warning",
        title: `${label} applied with a warning`,
        description: coded(value.warnings),
      }
    : null;
}

export type MilestoneActionId =
  | "save-milestone"
  | "view-milestone"
  | "restore-milestone"
  | "complete-milestone"
  | "complete-milestone-latest"
  | "reopen-milestone"
  | "set-default-milestone"
  | "clear-default-milestone"
  | "delete-milestone";

export interface MilestoneAction {
  /** The control's `data-history-action`. */
  readonly action: MilestoneActionId;
  readonly label: string;
  /** A button beside Save, or an item of the "…" menu. */
  readonly place: "button" | "menu";
  /** False when the milestone's state rules it out; a running request disables the rest besides. */
  readonly enabled: boolean;
  /** Set on the destructive item, drawn after a separator. */
  readonly danger?: true;
}

/**
 * The actions offered on `milestone`, in order. Completion is offered while it is open, Reopen
 * once completed, the return point's view and restore once it has one. `latest`: history has an
 * accepted revision to complete at; `isDefault`: it is the default milestone.
 */
export function milestoneActions(
  milestone: Pick<Milestone, "status" | "memberCount" | "returnTarget">,
  context: { readonly latest: boolean; readonly isDefault: boolean },
): readonly MilestoneAction[] {
  const open = milestone.status === "open";
  const returning = milestone.returnTarget !== null;
  const offered: (MilestoneAction | false)[] = [
    { action: "save-milestone", label: "Save", place: "button", enabled: true },
    returning && {
      action: "view-milestone",
      label: "View return point",
      place: "button",
      enabled: true,
    },
    returning && {
      action: "restore-milestone",
      label: "Restore return point",
      place: "button",
      enabled: true,
    },
    open && {
      action: "complete-milestone",
      label: "Complete at latest member",
      place: "menu",
      enabled: milestone.memberCount > 0,
    },
    open && {
      action: "complete-milestone-latest",
      label: "Complete at latest accepted",
      place: "menu",
      enabled: context.latest,
    },
    !open && { action: "reopen-milestone", label: "Reopen", place: "menu", enabled: true },
    { action: "set-default-milestone", label: "Set as default", place: "menu", enabled: open },
    {
      action: "clear-default-milestone",
      label: "Clear default",
      place: "menu",
      enabled: context.isDefault,
    },
    {
      action: "delete-milestone",
      label: "Delete group",
      place: "menu",
      enabled: true,
      danger: true,
    },
  ];
  return offered.filter((entry): entry is MilestoneAction => entry !== false);
}
