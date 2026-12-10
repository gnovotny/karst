// The Packages section's text and requests, below the DOM.
import type {
  DependencyChangeResultV2,
  DependencyNewPackageV1,
  DependencyOperationV1,
  DependencyVersionChangeV2,
} from "@karst/authoring-surface/dependency-change-contract";

/** The add row's request: the name and range trimmed, an empty range and an unset Dev left out. */
export function addOperation(name: string, range: string, dev: boolean): DependencyOperationV1 {
  const packageRange = range.trim();
  return {
    kind: "add",
    name: name.trim(),
    ...(packageRange ? { range: packageRange } : {}),
    ...(dev ? { dev: true } : {}),
  };
}

const ACCEPTED: Record<DependencyChangeResultV2["origin"], string> = {
  add: "Package added.",
  remove: "Package removed.",
  update: "Packages updated.",
  observed: "File change applied.",
  restore: "Packages restored.",
  vendor: "URL imports vendored.",
};

const SETTLED: Record<Exclude<DependencyChangeResultV2["outcome"], "accepted">, string> = {
  unchanged: "Nothing to change.",
  "confirmation-required": "New packages wait for you.",
  refused: "Change refused.",
  declined: "Change declined.",
  superseded: "Replaced by a newer change.",
  held: "Change not run.",
};

/** How many moved packages an accepted change's line names before counting the rest. */
const NAMED_CHANGES = 3;

/**
 * A moved package: "zod 3.23.8" added, "ms 2.1.2 → 2.1.3" updated, "octokit removed", or
 * "octokit 4.0.0" on a line whose every package was removed (its verb says so).
 */
function versionWords(change: DependencyVersionChangeV2, allRemoved: boolean): string {
  if (change.to === null)
    return allRemoved ? `${change.name} ${change.from ?? ""}`.trimEnd() : `${change.name} removed`;
  return change.from === null
    ? `${change.name} ${change.to}`
    : `${change.name} ${change.from} → ${change.to}`;
}

/**
 * The status line of a change's outcome. An accepted one names the direct packages it moved
 * (`changed`): "Package added: zod 3.23.8."
 */
export function changeLine(result: DependencyChangeResultV2): string {
  if (result.outcome !== "accepted") return SETTLED[result.outcome];
  const line = ACCEPTED[result.origin];
  if (result.changed.length === 0) return line;
  const allRemoved = result.changed.every((change) => change.to === null);
  const named = result.changed
    .slice(0, NAMED_CHANGES)
    .map((change) => versionWords(change, allRemoved))
    .join(", ");
  const more = result.changed.length - NAMED_CHANGES;
  return `${line.slice(0, -1)}: ${named}${more > 0 ? ` and ${String(more)} more` : ""}.`;
}

/**
 * The held-change dialog: whether it is open, and the held change it last opened for. It opens by
 * itself once per held change, while the Settings tab shows; closing it leaves the change held.
 */
export interface HeldDialog {
  readonly open: boolean;
  readonly offered: string | null;
}

export const HELD_DIALOG_CLOSED: HeldDialog = { open: false, offered: null };

/** `dialog` after a status read or a tab change: `held` is the held change's id, null for none. */
export function heldDialog(dialog: HeldDialog, held: string | null, visible: boolean): HeldDialog {
  if (held === null) return dialog.open ? { ...dialog, open: false } : dialog;
  if (visible && dialog.offered !== held) return { open: true, offered: held };
  return dialog;
}

/** Review: open the dialog for `held`, which then does not open by itself again. */
export const reviewHeld = (held: string): HeldDialog => ({ open: true, offered: held });

/** One new package of a held change: name, versions, then its maintainers (none: listed none or the lookup failed). */
export function newPackageLine(item: DependencyNewPackageV1): string {
  const maintainers =
    item.maintainers.length === 0 ? "maintainers unknown" : item.maintainers.join(", ");
  return `${item.name} ${item.versions.join(", ")} · ${maintainers}`;
}
