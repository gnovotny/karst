/**
 * Edit on the page: a chat's picked element selected in Structure and, where its source allows, its
 * text typed over in place (`structure-page-text.ts`). The request (`requestPageElementEdit`) waits
 * until this tab, whose module loads at its first show, takes it.
 *
 * - **Select.** Once the graph is read and no release is on its way (`structure-page-arrival.ts`),
 *   the element goes through Structure's own pick
 *   (`ProjectionStructureActions.reveal`); a stop shows its reason.
 * - **Type.** With the selection's facts read and the inspector free, the text starts when the
 *   content is one text or none, the gate is open and the element's DOM is exactly that text. An
 *   element rendered more than once waits for "Edit definition". Otherwise `notice` says why.
 * - **Save** is the inspector's content gesture, without a local preview: a candidate would replace
 *   the element. The page keeps the typed text until the saved release replaces it, and shows the
 *   saved text again on any other outcome.
 * - **Lost** text (the element left the page, its text changed, an agent's turn started) is dropped
 *   with a notice.
 *
 * Example: Edit on "Your recipes" opens Structure on its `h1` with the caret in the heading; "My
 * recipes" and Enter is one revision.
 */
import type { AuthoredSiteAddress } from "@karst/atlas";
import { createEffect, createSignal, onCleanup, onSettled, untrack, type Accessor } from "solid-js";

import { PROJECTION_STALE_CODE } from "./projection-model";
import type { ProjectionPageEnvironment } from "./projection-page-actions";
import type { ProjectionStore } from "./projection-store";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import { PAGE_ELEMENT_EDIT_EVENT, takePageElementEdit } from "./helm-shell";
import {
  structureElementGateV1,
  structurePlanProblemTextV1,
  type StructureEditPlanV1,
} from "./structure-edit-plan";
import { decideSelectionRebaseV1 } from "./selection-rebase";
import { structureGestureBusyV1 } from "./structure-gesture";
import {
  STRUCTURE_INSPECTOR_BLOCK_TEXT,
  type StructureInspectorSession,
} from "./structure-inspector-session";
import { STRUCTURE_PICK_AGAIN_TEXT, useStructurePageArrival } from "./structure-page-arrival";
import {
  startStructurePageTextV1,
  structurePageTextFitsV1,
  type StructurePageTextEndV1,
  type StructurePageTextV1,
} from "./structure-page-text";

const LOST: Readonly<Record<"removed" | "changed" | "agent" | "selection", string>> = {
  removed: "the element left the page.",
  changed: "the page changed it meanwhile.",
  agent: "an agent started editing.",
  selection: "another element was selected.",
};
const lostText = (why: keyof typeof LOST, typed: boolean): string =>
  `${typed ? "Text not saved" : "Editing stopped"}: ${LOST[why]}`;
const NOT_PLAIN = "This content can't be typed over on the page.";

/** The element's text in the source now; null when it is not known. */
async function savedText(
  channel: StructureInspectorSession["channel"],
  address: AuthoredSiteAddress,
): Promise<string | null> {
  const textOf = (reply: Awaited<ReturnType<typeof channel.element>>): string | null =>
    reply.kind === "served" && reply.value.element.content.kind === "text"
      ? reply.value.element.content.text
      : null;
  const read = await channel.element(address);
  if (read.kind === "served") return textOf(read);
  // A later revision: the address goes to it through the rebase route first.
  const stale =
    read.kind === "refused" && read.diagnostics.some((item) => item.code === PROJECTION_STALE_CODE);
  if (!stale) return null;
  const graph = await channel.graph();
  if (graph.kind !== "served") return null;
  const sent = { to: graph.value.basis, addresses: [address] };
  const decision = decideSelectionRebaseV1({
    current: sent.to,
    chain: sent.addresses,
    sent,
    reply: await channel.rebase(sent),
  });
  return decision.kind === "rebased" ? textOf(await channel.element(decision.chain[0]!)) : null;
}

export interface StructurePageEdit {
  /** Why an edit did not start or save. */
  readonly notice: Accessor<string | null>;
  /** The last Edit whose element was selected, a new object each; its handle follows it. */
  readonly chosen: Accessor<{ readonly element: Element } | null>;
  /** End the typing as a press elsewhere does. */
  finish(): void;
}

/** Call under the tab's reactive owner. */
export function useStructurePageEdit(input: {
  readonly store: ProjectionStore;
  readonly page: ProjectionPageEnvironment;
  readonly actions: ProjectionStructureActions;
  readonly inspector: StructureInspectorSession;
  /** Show the selected node's page (Files gives its place back). */
  readonly outline: () => void;
}): StructurePageEdit {
  const { page, actions, inspector } = input;
  const { document } = page;
  const [notice, setNotice] = createSignal<string | null>(null, { ownedWrite: true });
  /** The selected element whose text has not started; `serial` null while its reveal runs. */
  const [asked, setAsked] = createSignal<{
    readonly element: Element;
    readonly serial: number | null;
    /** The selection's bases when it was first seen. */
    readonly bases?: object;
  } | null>(null, { ownedWrite: true });
  const [chosen, setChosen] = createSignal<{ readonly element: Element } | null>(null, {
    ownedWrite: true,
  });
  let editing: StructurePageTextV1 | undefined;
  /** The element `editing` types over. */
  let typingOn: Element | undefined;
  /** The write whose typed text the page shows; `unsure` once its outcome was unknown. */
  let shown:
    | {
        readonly requestId: string;
        readonly restore: () => void;
        readonly address: AuthoredSiteAddress;
        readonly typed: string;
        readonly element: Element;
        unsure: boolean;
      }
    | undefined;

  const arrival = useStructurePageArrival({
    ...input,
    notice: setNotice,
    arrived: (element, typed) => {
      if (!actions.reveal(element)) return;
      setChosen({ element });
      if (typed === true) setNotice("Text editing did not start: you were typing.");
      else setAsked({ element, serial: null });
    },
  });
  const take = (): void => {
    const element = takePageElementEdit(document);
    if (element === undefined) return;
    editing?.finish();
    if (untrack(actions.selecting)) actions.toggleSelect();
    input.outline();
    setNotice(null);
    setAsked(null);
    setChosen(null);
    arrival.begin(element);
  };
  document.addEventListener(PAGE_ELEMENT_EDIT_EVENT, take);
  onCleanup(() => document.removeEventListener(PAGE_ELEMENT_EDIT_EVENT, take));
  // Made before the tab loaded.
  onSettled(() => {
    take();
  });

  createEffect(page.visible, (visible, before) => {
    if (visible || before !== true) return;
    editing?.finish();
    arrival.cancel();
    setAsked(null);
    setChosen(null);
  });

  const ended = (
    serial: number,
    from: string,
    element: Element,
    end: StructurePageTextEndV1,
  ): void => {
    editing = undefined;
    typingOn = undefined;
    if (end.kind === "empty") setNotice("Text not saved: it can't be empty.");
    else if (end.kind === "lost") setNotice(lostText(end.why, end.typed));
    if (end.kind !== "commit") return;
    const facts = untrack(inspector.facts);
    const blocked = untrack(inspector.blocked);
    if (facts.phase !== "ready" || blocked !== null) {
      end.restore();
      setNotice(`Text not saved: ${STRUCTURE_INSPECTOR_BLOCK_TEXT[blocked ?? "facts"]}`);
      return;
    }
    // Never another element's text, nor over a source that changed while the person typed.
    const { content } = facts.reply.element;
    if (untrack(inspector.target)?.serial !== serial) {
      end.restore();
      setNotice(lostText("selection", true));
      return;
    }
    if ((content.kind === "text" ? content.text : content.kind === "none" ? "" : null) !== from) {
      end.restore();
      setNotice(lostText("changed", true));
      return;
    }
    // Kept in the inspector's field too, so a refusal keeps it there.
    inspector.setDraft("content", end.text);
    const plan = inspector.editElement({
      field: "content",
      what: `Text of <${facts.reply.element.tag.tag}>`,
      input: end.text,
      intents: [{ kind: "content.set", text: end.text }],
    });
    const gesture = untrack(inspector.gesture);
    if (plan?.kind === "write" && gesture.phase === "pending") {
      shown = {
        requestId: gesture.gesture.request.requestId,
        restore: end.restore,
        address: facts.reply.element.address,
        typed: end.text,
        element,
        unsure: false,
      };
      return;
    }
    inspector.setDraft("content", undefined);
    end.restore();
    setNotice(
      plan === null
        ? `Text not saved: ${STRUCTURE_INSPECTOR_BLOCK_TEXT.facts}`
        : structurePlanProblemTextV1(plan),
    );
  };

  /** What `asked` does now: start, wait with a reason (`mark`), end with one or silently (`drop`). */
  const next = () => {
    const current = asked();
    const { selection, reveal, rebase, stopped } = actions.selection();
    const target = inspector.target();
    const facts = inspector.facts();
    const blocked = inspector.blocked();
    const mode = inspector.mode();
    if (current === null) return null;
    // Pick takes the clicks: it was started after this Edit.
    if (actions.selecting()) return { kind: "drop" } as const;
    if (reveal !== null || rebase !== null) return null;
    // A release arrived while the element was being selected.
    if (stopped?.reason === "basis-changed" && current.serial === null)
      return { kind: "again" } as const;
    // A stop has its own text; another selection is the person's.
    if (
      stopped !== null ||
      selection === null ||
      (current.serial !== null && current.serial !== selection.serial)
    )
      return { kind: "drop" } as const;
    const { serial } = selection;
    if (blocked === "locked")
      return { kind: "end", text: STRUCTURE_INSPECTOR_BLOCK_TEXT.locked } as const;
    if (facts.phase === "failed") return { kind: "drop" } as const;
    if (blocked !== null || facts.phase !== "ready" || target?.serial !== serial)
      return current.serial === null
        ? ({ kind: "mark", serial, bases: selection.bases, text: null } as const)
        : null;
    const { element } = facts.reply;
    const { content } = element;
    const gate = structureElementGateV1(element, mode);
    if (content.kind === "other")
      return {
        kind: "end",
        text: structurePlanProblemTextV1({ kind: "disabled", reason: "content" }),
      } as const;
    if (gate.kind === "disabled")
      return {
        kind: gate.reason === "definition-mode" ? "mark" : "end",
        serial,
        bases: selection.bases,
        text: structurePlanProblemTextV1(gate as StructureEditPlanV1),
      } as const;
    const text = content.kind === "text" ? content.text : "";
    // A release since dropped the clicked rendering: its element is found again, or picked again.
    if (selection.rendered === null && current.serial !== null && current.bases !== selection.bases)
      return { kind: "again" } as const;
    // The facts are of the selected row, so it must be the row that rendered this element.
    return selection.rendered?.includes(current.element) === true &&
      structurePageTextFitsV1(current.element, text)
      ? ({ kind: "start", serial, text, element: current.element } as const)
      : ({
          kind: "end",
          text: current.element.isConnected ? NOT_PLAIN : STRUCTURE_PICK_AGAIN_TEXT,
        } as const);
  };
  createEffect(next, (step) => {
    if (step === null) return;
    if (step.kind === "mark") {
      setAsked((current) =>
        current === null || current.serial === step.serial
          ? current
          : { ...current, serial: step.serial, bases: step.bases },
      );
      setNotice(step.text);
      return;
    }
    setAsked(null);
    if (step.kind === "again") {
      setChosen(null);
      arrival.again();
      return;
    }
    setNotice(step.kind === "end" ? step.text : null);
    if (step.kind !== "start") return;
    const { serial, text } = step;
    typingOn = step.element;
    editing = startStructurePageTextV1({
      element: step.element,
      text,
      end: (end) => ended(serial, text, step.element, end),
    });
  });

  // An agent's turn takes the writer. Another selection is found at the save (`ended`).
  createEffect(inspector.locked, (locked) => {
    if (!locked || editing === undefined) return;
    setNotice(lostText("agent", editing.cancel()));
  });
  // The typed text stays while its write may save; once saved, the release brings it.
  createEffect(inspector.gesture, (state) => {
    if (shown === undefined) return;
    const own = state.phase !== "idle" && state.gesture.request.requestId === shown.requestId;
    if (own && (state.phase === "unknown" || (state.phase === "confirm" && state.confirming)))
      shown.unsure = true;
    if (own && structureGestureBusyV1(state)) return;
    const ended = shown;
    shown = undefined;
    // Of a selection the person left, a saved write ends idle too (`savedWrite`).
    if (untrack(inspector.savedWrite)?.requestId === ended.requestId) return;
    // An outcome no longer asked for may have saved: the source says which text to show.
    if (ended.unsure && state.phase === "idle")
      void savedText(inspector.channel, ended.address).then((text) => {
        // Not known, or typed over again meanwhile: the page stays as it is.
        if (text === null || text === ended.typed || typingOn === ended.element) return;
        ended.restore();
      });
    else ended.restore();
  });
  onCleanup(() => {
    editing?.cancel();
  });
  return { notice, chosen, finish: () => editing?.finish() };
}
