/**
 * The inspector's local previews (visual editor Stage 4, plan §9.7): which field input previews in
 * the editing page, the value it shows, and how a field's candidate follows its gesture. Pure
 * transitions that return the port calls to make; the inspector session makes them on the page's
 * local preview port (`@karst/client-runtime/local-preview-port`) and feeds its events back.
 *
 * Problem: the person types "Quarterly results" into an `h1`'s text field. Today the page changes
 * only after Enter and a save, about a second later. The element facts offer a `text` slot for the
 * sole text child, so each input sends its value to the port, which installs a candidate showing it;
 * Enter commits that value, writes as today, and hands the write's outcome to the port, which
 * compares the saved release with the candidate (D23).
 *
 * Example: input "Q" opens the slot (`open`) and sends `{kind: "text", text: "Q"}` (`value`); "Qu"
 * sends `value` again. Enter: `commit` with the same value, then the write `r1`; its reply `saved`
 * at basis B waits until history status serves B, then `outcome({saved, release})`.
 *
 * - **Eligibility** is checked when a candidate opens (design §5): a port on the page, a slot for the
 *   control in the facts, no agent turn holding the writer and no unsettled gesture (D15), the
 *   facts' revision served and the selected row's output current at it, and the edit in scope or
 *   definition mode taken (D16). Values that follow are not checked again: the candidate's output
 *   is `provisional` to page observation. The port checks the running unit and agent previews, and
 *   refuses to open once a mismatch turned it off. Anything else saves through the host as today.
 * - **Value** is the one the commit writes: the attribute's literal (`structureAttributeLiteralV1`),
 *   or the text; null when the field holds none (an empty text, `-` in a number field), which ends
 *   the candidate and shows the saved page.
 * - **Lifetime.** Esc, a blur without a change, a new selection or an agent turn ends the open
 *   candidate. A commit hands it to the write; any reply but `saved` ends it at once, and `saved`
 *   waits for the release that serves the saved revision.
 * - **Events.** `failed` and `mismatch` show their diagnostics and keep the input; a mismatch turns
 *   previews off for the page. `ended` is silent.
 */
import type { AuthoredSiteRef } from "@karst/atlas";
import type {
  LocalPreviewEventV1,
  LocalPreviewOutcomeV1,
} from "@karst/client-runtime/local-preview-port";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type { LocalLiteralSlotV1, LocalLiteralValueV1 } from "@karst/nf-core";

import type {
  ApplicationElementAttributeV1,
  ApplicationProjectionElementReplyV1,
  ApplicationProjectionWriteOutcomeV1,
} from "../projection-protocol";
import type { ApplicationReply } from "./application-channel";
import {
  projectionReleaseOfBasisV1,
  type ProjectionServedReleaseV1,
} from "./projection-page-links";
import type { ProjectionRowJoinV1 } from "./projection-structure-page";
import type { ProjectionStructureBoxV1 } from "./projection-structure-selection";
import {
  structureDefinitionOfV1,
  structureElementGateV1,
  structureLiteralSourceV1,
  type StructureDefinitionModeV1,
  type StructureLiteralV1,
} from "./structure-edit-plan";

/** A literal attribute field's text as the literal it writes; null when it holds none (`-`, `1e`, empty in a number field). */
export function structureAttributeLiteralV1(
  attribute: ApplicationElementAttributeV1,
  text: string,
): StructureLiteralV1 | null {
  if (attribute.value === "number") {
    const number = Number(text);
    return text.trim() === "" || Number.isNaN(number) ? null : { kind: "number", number };
  }
  return { kind: "string", text };
}

/** The control a field edits: a literal attribute, or the content's sole text. */
export type StructurePreviewSourceV1 =
  | { readonly kind: "attribute"; readonly attribute: ApplicationElementAttributeV1 }
  | { readonly kind: "content" };

/** The slot target a control's candidate replaces. */
export type StructurePreviewTargetV1 = LocalLiteralSlotV1["target"];

export function structurePreviewTargetOfV1(
  source: StructurePreviewSourceV1,
): StructurePreviewTargetV1 {
  return source.kind === "content"
    ? { kind: "text" }
    : { kind: "attribute", name: source.attribute.name };
}

/**
 * The value a field's `text` previews: the literal or text its commit writes; null when the field
 * holds none, or a literal no source spells (a non-finite number, which the planner refuses), or
 * empty text (the executor refuses an empty text node).
 */
export function structurePreviewValueV1(
  source: StructurePreviewSourceV1,
  text: string,
): LocalLiteralValueV1 | null {
  if (source.kind === "content") return text === "" ? null : { kind: "text", text };
  const literal = structureAttributeLiteralV1(source.attribute, text);
  return literal === null || structureLiteralSourceV1(literal) === undefined ? null : literal;
}

/**
 * Whether the selected row's output is at the served release: an occurrence with current renderings
 * and none at another revision. The tree's join already requires the graph at the served revision.
 */
export function structurePreviewObservedV1<N>(join: ProjectionRowJoinV1<N> | undefined): boolean {
  return join?.kind === "occurrence" && join.count.kind === "rendered" && !join.count.otherRevision;
}

/** Why a control saves through the host without a candidate. */
type StructurePreviewHostReasonV1 =
  | "no-port"
  | "no-slot"
  | "agent-turn"
  | "blocked"
  | "basis"
  | "scope";

export type StructurePreviewEligibilityV1 =
  | { readonly kind: "open"; readonly slot: LocalLiteralSlotV1; readonly modulePath: string }
  | { readonly kind: "host"; readonly reason: StructurePreviewHostReasonV1 };

const sameTarget = (left: StructurePreviewTargetV1, right: StructurePreviewTargetV1): boolean =>
  left.kind === right.kind && (left.kind === "text" || left.name === (right as typeof left).name);

/** The facts' slot for `target`; undefined when none is offered. */
export function structurePreviewSlotV1(
  reply: ApplicationProjectionElementReplyV1,
  target: StructurePreviewTargetV1,
): LocalLiteralSlotV1 | undefined {
  return reply.element.slots.find((slot) => sameTarget(slot.target, target));
}

/**
 * Whether a candidate may open for `target` now (design §5). `blocked` is the inspector's block
 * (`locked` when an agent turn holds the writer); `current` whether the selected row's output is at
 * the served release (`structurePreviewObservedV1`).
 */
export function structurePreviewEligibilityV1(input: {
  readonly port: boolean;
  readonly reply: ApplicationProjectionElementReplyV1 | null;
  readonly target: StructurePreviewTargetV1;
  readonly blocked: string | null;
  readonly current: boolean;
  readonly served: ProjectionServedReleaseV1 | null;
  readonly mode: StructureDefinitionModeV1 | undefined;
}): StructurePreviewEligibilityV1 {
  const host = (reason: StructurePreviewHostReasonV1) => ({ kind: "host", reason }) as const;
  if (!input.port) return host("no-port");
  if (input.blocked === "locked") return host("agent-turn");
  if (input.blocked !== null || input.reply === null) return host("blocked");
  const slot = structurePreviewSlotV1(input.reply, input.target);
  if (slot === undefined) return host("no-slot");
  if (!input.current || projectionReleaseOfBasisV1(input.reply.basis, input.served) === undefined)
    return host("basis");
  if (structureElementGateV1(input.reply.element, input.mode).kind !== "open") return host("scope");
  return {
    kind: "open",
    slot,
    modulePath: structureDefinitionOfV1(input.reply.element.address).path,
  };
}

// ---------------------------------------------------------------------------------------------
// Transitions

/** One call on the port, in order. */
type StructurePreviewCallV1 =
  | { readonly kind: "open"; readonly slot: LocalLiteralSlotV1; readonly modulePath: string }
  | { readonly kind: "value"; readonly value: LocalLiteralValueV1 | null }
  | { readonly kind: "commit"; readonly value: LocalLiteralValueV1 }
  | { readonly kind: "outcome"; readonly outcome: LocalPreviewOutcomeV1 }
  | { readonly kind: "end" };

/** What the inspector shows of the previews: a failed install, or the mismatch that turned them off. */
export interface StructurePreviewProblemV1 {
  readonly kind: "failed" | "off";
  readonly message: string;
}

export interface StructurePreviewV1 {
  /** The field whose candidate is open, and the slot it opened. */
  readonly open: { readonly field: string; readonly slot: LocalLiteralSlotV1 } | null;
  /**
   * The committed write whose outcome the port waits for: its reply to `requestId`, then, once
   * saved, the served release of `basis`.
   */
  readonly awaiting:
    | { readonly phase: "reply"; readonly requestId: string }
    | { readonly phase: "served"; readonly basis: SourceTargetBasisV1 }
    | null;
  /** A candidate is installed and shows; `installs` counts them, so the highlight follows each. */
  readonly live: boolean;
  readonly installs: number;
  readonly problem: StructurePreviewProblemV1 | null;
  /** The port turned previews off for the page (a mismatch); nothing opens again. */
  readonly off: boolean;
}

export const STRUCTURE_PREVIEW_CLOSED_V1: StructurePreviewV1 = Object.freeze({
  open: null,
  awaiting: null,
  live: false,
  installs: 0,
  problem: null,
  off: false,
});

export interface StructurePreviewStepV1 {
  readonly preview: StructurePreviewV1;
  readonly calls: readonly StructurePreviewCallV1[];
}

const sameSlot = (left: LocalLiteralSlotV1, right: LocalLiteralSlotV1): boolean =>
  sameTarget(left.target, right.target) &&
  left.moduleId === right.moduleId &&
  left.unitId === right.unitId &&
  left.path.length === right.path.length &&
  left.path.every((step, at) => step === right.path[at]);

const still = (preview: StructurePreviewV1): StructurePreviewStepV1 => ({ preview, calls: [] });

/** A failed install's problem goes with the next candidate. */
const opened = (
  preview: StructurePreviewV1,
  field: string,
  slot: LocalLiteralSlotV1,
): StructurePreviewV1 => ({
  ...preview,
  open: { field, slot },
  problem: preview.problem?.kind === "failed" ? null : preview.problem,
});

/**
 * One input of `field`. An open candidate of the field whose slot the facts still offer takes the
 * value; otherwise the candidate opens when `eligibility` allows, and the value follows. While a
 * write is out (its controls are disabled) nothing is sent.
 */
export function inputStructurePreviewV1(
  preview: StructurePreviewV1,
  input: {
    readonly field: string;
    readonly eligibility: StructurePreviewEligibilityV1;
    /** The slot the facts offer the field now, eligible or not. */
    readonly slot: LocalLiteralSlotV1 | undefined;
    readonly value: LocalLiteralValueV1 | null;
  },
): StructurePreviewStepV1 {
  if (preview.off || preview.awaiting?.phase === "reply") return still(preview);
  const { open } = preview;
  const value = { kind: "value", value: input.value } as const;
  if (open?.field === input.field && input.slot !== undefined && sameSlot(open.slot, input.slot))
    return { preview, calls: [value] };
  const { eligibility } = input;
  if (eligibility.kind === "host")
    return open === null
      ? still(preview)
      : { preview: { ...preview, open: null }, calls: [{ kind: "end" }] };
  return {
    preview: opened(preview, input.field, eligibility.slot),
    calls: [{ kind: "open", slot: eligibility.slot, modulePath: eligibility.modulePath }, value],
  };
}

const outcomeCall = (outcome: LocalPreviewOutcomeV1): StructurePreviewCallV1 => ({
  kind: "outcome",
  outcome,
});

/**
 * `field` commits `value` in the write `requestId`. Its open candidate is committed (`value` null
 * ends it: the write saves what no candidate shows). A toggle passes `eligibility`: its one click
 * opens the candidate, sends the value and commits at once, so the preview covers the save.
 */
export function commitStructurePreviewV1(
  preview: StructurePreviewV1,
  input: {
    readonly field: string;
    readonly requestId: string;
    readonly value: LocalLiteralValueV1 | null;
    readonly eligibility?: StructurePreviewEligibilityV1;
  },
): StructurePreviewStepV1 {
  if (preview.off) return still(preview);
  let next = preview;
  const calls: StructurePreviewCallV1[] = [];
  const { eligibility } = input;
  if (eligibility?.kind === "open") {
    next = opened(next, input.field, eligibility.slot);
    calls.push(
      { kind: "open", slot: eligibility.slot, modulePath: eligibility.modulePath },
      { kind: "value", value: input.value },
    );
  }
  if (next.open?.field !== input.field)
    return next.open === null
      ? { preview: next, calls }
      : { preview: { ...next, open: null }, calls: [...calls, { kind: "end" }] };
  if (input.value === null)
    return { preview: { ...next, open: null }, calls: [...calls, { kind: "end" }] };
  // The port pairs outcomes with commits in order: an earlier commit still waiting (a save whose
  // release history status has not served yet) is answered before this one replaces it, and its
  // comparison is dropped.
  const superseded: StructurePreviewCallV1[] =
    preview.awaiting === null ? [] : [outcomeCall({ outcome: "uncertain" })];
  return {
    preview: { ...next, open: null, awaiting: { phase: "reply", requestId: input.requestId } },
    calls: [...superseded, ...calls, { kind: "commit", value: input.value }],
  };
}

/** End the open candidate: of `field` only (Esc, a blur without a change, a plan that sends nothing), or any. */
export function endStructurePreviewV1(
  preview: StructurePreviewV1,
  field?: string,
): StructurePreviewStepV1 {
  if (preview.open === null || (field !== undefined && preview.open.field !== field))
    return still(preview);
  return { preview: { ...preview, open: null }, calls: [{ kind: "end" }] };
}

/**
 * The reply to the write `requestId`. A refusal, `stale` and `locked` included, is `refused`; a
 * route that did not run (`unavailable` on a first send) saved nothing either; an unknown outcome is
 * `uncertain`. Each ends the candidate at once. `saved` passes the release serving the saved
 * revision, or waits for history status to serve it.
 */
export function replyStructurePreviewV1(
  preview: StructurePreviewV1,
  requestId: string,
  reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>,
  served: ProjectionServedReleaseV1 | null,
): StructurePreviewStepV1 {
  const { awaiting } = preview;
  if (awaiting?.phase !== "reply" || awaiting.requestId !== requestId) return still(preview);
  const done = (outcome: LocalPreviewOutcomeV1): StructurePreviewStepV1 => ({
    preview: { ...preview, awaiting: null },
    calls: [outcomeCall(outcome)],
  });
  switch (reply.kind) {
    case "served": {
      const { value } = reply;
      if (value.outcome !== "saved") return done({ outcome: value.outcome });
      const release = projectionReleaseOfBasisV1(value.basis, served);
      return release === undefined
        ? still({ ...preview, awaiting: { phase: "served", basis: value.basis } })
        : done({ outcome: "saved", release });
    }
    case "refused":
    case "unavailable":
      return done({ outcome: "refused" });
    case "unknown":
      return done({ outcome: "uncertain" });
  }
}

/** History status serves another release: a saved write waiting for its revision's release passes it. */
export function servedStructurePreviewV1(
  preview: StructurePreviewV1,
  served: ProjectionServedReleaseV1 | null,
): StructurePreviewStepV1 {
  const { awaiting } = preview;
  if (awaiting?.phase !== "served") return still(preview);
  const release = projectionReleaseOfBasisV1(awaiting.basis, served);
  return release === undefined
    ? still(preview)
    : {
        preview: { ...preview, awaiting: null },
        calls: [outcomeCall({ outcome: "saved", release })],
      };
}

/** The port refused to open, or a mismatch turned it off: previews are off for the page, and nothing waits on it. */
export function refusedStructurePreviewV1(
  preview: StructurePreviewV1,
  message: string,
): StructurePreviewV1 {
  return {
    ...preview,
    open: null,
    awaiting: null,
    live: false,
    off: true,
    problem: { kind: "off", message },
  };
}

/** A port event. */
export function eventStructurePreviewV1(
  preview: StructurePreviewV1,
  event: LocalPreviewEventV1,
): StructurePreviewV1 {
  switch (event.kind) {
    case "installed":
      return {
        ...preview,
        live: true,
        installs: preview.installs + 1,
        problem: preview.problem?.kind === "failed" ? null : preview.problem,
      };
    case "failed":
      return {
        ...preview,
        live: false,
        problem: { kind: "failed", message: event.diagnostic.message },
      };
    case "ended":
    case "reconciled":
      return preview.live ? { ...preview, live: false } : preview;
    case "mismatch":
      return refusedStructurePreviewV1(preview, event.diagnostic.message);
  }
}

/** What the inspector says of a preview problem; the input is kept either way. */
export function structurePreviewProblemTextV1(problem: StructurePreviewProblemV1): string {
  return problem.kind === "failed"
    ? `The preview could not show this value: ${problem.message}. The page shows the saved version; your input is kept.`
    : `Local previews are off for this page: ${problem.message}. Changes save as before, without a preview.`;
}

// ---------------------------------------------------------------------------------------------
// Tree and canvas while a candidate shows

/**
 * The join the tree shows: this batch's, or while a candidate shows the last one computed before
 * it. Candidate output is `provisional` to page observation, so a recompute would drop the counts
 * while the person types; the tree recomputes when the candidate ends.
 */
export function structurePreviewJoinV1<T>(input: {
  readonly held: boolean;
  readonly last: T | null;
  readonly compute: () => T;
}): T {
  return input.held && input.last !== null ? input.last : input.compute();
}

/**
 * The selection's outline while a candidate shows: one box per element the candidate rendered for
 * the selected site (`nodes`, the port's `nodes(site)`), none when it rendered none there; null
 * without a candidate, when the selection's own outline applies.
 */
export function structurePreviewOutlineV1<N>(
  live: boolean,
  site: AuthoredSiteRef | null,
  nodes: (site: AuthoredSiteRef) => readonly N[],
): readonly ProjectionStructureBoxV1<N>[] | null {
  if (!live || site === null) return null;
  return nodes(site).map((node) => ({ roots: [node], tone: "selected" }));
}
