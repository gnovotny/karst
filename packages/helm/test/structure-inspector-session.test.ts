import { describe, expect, test } from "vitest";
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import type {
  ApplicationElementFactsV1,
  ApplicationProjectionDiagnosticV1,
  ApplicationProjectionElementReplyV1,
  ApplicationProjectionWriteOutcomeV1,
  ApplicationProjectionWriteRequestV1,
} from "../src/projection-protocol";
import type { ApplicationReply } from "../src/panel/application-channel";
import type { ProjectionChannel } from "../src/panel/projection-channel";
import type { SourceTargetCatalogInstanceReadV1 } from "@karst/authoring-surface/source-target-contract";
import type { OperationConfirmOutcome } from "@karst/chat/operation-confirmation";
import {
  createStructureInspectorSession,
  type StructureConfirmV1,
  type StructureGestureMemoryV1,
} from "../src/panel/structure-inspector-session";
import {
  structureConfirmOutcomeV1,
  type StructureConfirmOutcomeV1,
} from "../src/panel/structure-gesture";
import type {
  ApplicationElementSiteV1,
  ApplicationNodeDetailV1,
  ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import { indexProjectionGraph } from "../src/panel/projection-model";
import {
  buildProjectionStructureV1,
  type ProjectionStructureRowV1,
} from "../src/panel/projection-structure";
import type { ProjectionSelectionMoveEventV1 } from "../src/panel/projection-structure-selection";
import type { StructureMoveIntentV1 } from "../src/panel/structure-move-plan";
import type {
  LocalPreviewEventV1,
  LocalPreviewPortV1,
} from "@karst/client-runtime/local-preview-port";
import type { LocalLiteralSlotV1 } from "@karst/nf-core";
import type { ProjectionServedReleaseV1 } from "../src/panel/projection-page-links";
import { basisOf, selectorOf } from "./projection-fixture";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const roster = (seq: number) => `b3:${String(seq).repeat(32)}` as const;
const at = (seq: number, siteId: string): AuthoredSiteAddress =>
  ({
    rosterId: roster(seq),
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/card.tsx", localName: "Card" },
      },
      siteId,
    },
  }) as AuthoredSiteAddress;

// Card's `<button variant="primary" onClick={open}>Open</button>`, rendered once.
const BUTTON = at(1, "s2");
const facts = (
  address: AuthoredSiteAddress,
  over: Partial<ApplicationElementFactsV1> = {},
): ApplicationElementFactsV1 => ({
  address,
  tag: { kind: "intrinsic", tag: "button" },
  spread: false,
  content: { kind: "text", text: "Open" },
  holder: { kind: "element", parent: at(1, "s1") },
  attributes: [
    { name: "variant", spreadAfter: false, value: "string", text: "primary" },
    { name: "onClick", spreadAfter: false, value: "expression" },
  ],
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
  slots: [],
  ...over,
});
const VIEW = [{ kind: "content.set", text: "View" }] as const;
const viewEdit = { field: "content", what: "Text of <button>", input: "View", intents: VIEW };

const saved = (seq: number): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "served",
  value: {
    revision: 1,
    outcome: "saved",
    basis: basisOf(seq),
    application: { entries: [] },
    diagnostics: [],
  },
});
const unchanged = (seq: number): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "served",
  value: {
    revision: 1,
    outcome: "unchanged",
    basis: basisOf(seq),
    application: { entries: [] },
    diagnostics: [],
  },
});
const refused = (code: string): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "refused",
  diagnostics: [
    { code, fault: "user", message: `refused ${code}` } satisfies ApplicationProjectionDiagnosticV1,
  ],
});
const UNKNOWN: ApplicationReply<ApplicationProjectionWriteOutcomeV1> = {
  kind: "unknown",
  message: "The change may not have been saved: fetch failed",
};
const UNAVAILABLE: ApplicationReply<ApplicationProjectionWriteOutcomeV1> = { kind: "unavailable" };
const OPERATION = `ati1_b3:${"a".repeat(32)}`;
const MISFITS = {
  operationId: OPERATION,
  assessmentId: `aa2_b3:${"1".repeat(32)}` as const,
  reasons: ["reshape"],
  misfits: [{ id: "m1" }] as never,
};
const confirmRequired = (
  confirmation: object,
): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "served",
  value: {
    revision: 1,
    outcome: "confirmation-required",
    basis: basisOf(1),
    confirmation,
    diagnostics: [],
  } as never,
});
/** The instance `i:hero1` mounting the selected element: a literal `title` slot. */
const HERO: SourceTargetCatalogInstanceReadV1 = {
  record: {
    id: "i:hero1",
    item: "library:Hero",
    version: `v:${"1".repeat(32)}`,
    seal: `b3:${"0".repeat(32)}`,
    fills: { title: { kind: "literal", value: "Deals" } },
  },
  root: { path: "src/hero.tsx", name: "Hero" },
  members: [],
  status: { integrity: "clean", item: "resolved", upgrade: "none" },
};

/** Hero's template read: `title` filled, `subtitle` left empty at insert. */
const HERO_READ = {
  kind: "read",
  template: { library: "Hero" },
  description: null,
  slots: [
    { id: "title", kind: "literal", required: true, type: "string", dependsOn: [] },
    { id: "subtitle", kind: "literal", required: false, type: "string", dependsOn: [] },
  ],
  diagnostics: [],
};

/** A session over a channel whose writes the test answers, an in-memory session storage and manual timers. */
function harness(
  options: {
    memory?: StructureGestureMemoryV1;
    facts?: Partial<ApplicationElementFactsV1>;
    confirm?: StructureConfirmV1;
    port?: LocalPreviewPortV1;
    /** A catalog answer to use before the Hero fixture's. */
    catalog?: (query: Parameters<ProjectionChannel["catalog"]>[0]) => unknown;
  } = {},
) {
  let seq = 1;
  const writes: ApplicationProjectionWriteRequestV1[] = [];
  const answers: ((reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>) => void)[] = [];
  const elements: unknown[] = [];
  const catalogs: unknown[] = [];
  const timers: (() => void)[] = [];
  let refreshes = 0;
  let ids = 0;
  const channel: ProjectionChannel = {
    graph: async () => ({ kind: "unavailable" }),
    read: async () => ({ kind: "unavailable" }),
    element: async (address) => {
      elements.push(address);
      const value: ApplicationProjectionElementReplyV1 = {
        revision: 1,
        outcome: "element",
        basis: basisOf(seq),
        element: facts(address as AuthoredSiteAddress, options.facts),
      };
      return { kind: "served", value };
    },
    catalog: async (query) => {
      catalogs.push(query);
      const result =
        options.catalog?.(query) ??
        (query.kind === "instance" && query.id === HERO.record.id
          ? { kind: "instance", instance: HERO }
          : query.kind === "read" &&
              "library" in query.template &&
              query.template.library === "Hero"
            ? HERO_READ
            : undefined);
      return result === undefined
        ? { kind: "unavailable" }
        : {
            kind: "served",
            value: {
              revision: 1,
              outcome: "catalog",
              basis: basisOf(seq),
              result: result as never,
            },
          };
    },
    write: (request) => {
      writes.push(request);
      return new Promise((resolve) => {
        answers.push(resolve);
      });
    },
    rebase: async () => ({ kind: "unavailable" }),
    check: async () => ({ kind: "unavailable" }),
  };
  const memory = options.memory ?? memoryOf();
  const session = createStructureInspectorSession({
    channel,
    refresh: () => {
      refreshes += 1;
    },
    graph: () => ({ modules: { card: "src/card.tsx" } }),
    requestId: () => `r${String(++ids)}`,
    memory,
    ...(options.confirm === undefined ? {} : { confirm: () => options.confirm! }),
    ...(options.port === undefined ? {} : { port: () => options.port }),
    setTimer: (run) => {
      timers.push(run);
      return () => {
        timers.splice(timers.indexOf(run), 1);
      };
    },
  });
  return {
    session,
    writes,
    elements,
    catalogs,
    memory,
    timers,
    refreshes: () => refreshes,
    moveHead: (next: number) => {
      seq = next;
    },
    /** Answer the oldest write still out. */
    answer: async (reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>) => {
      answers.shift()!(reply);
      await settle();
    },
    fire: async () => {
      for (const run of timers.splice(0)) run();
      await settle();
    },
    select: async (serial: number, address: AuthoredSiteAddress | null = BUTTON, graph = "g1") => {
      session.setTarget({ serial, address, graph: address === null ? null : graph });
      await settle();
    },
  };
}

function memoryOf(
  text: string | null = null,
): StructureGestureMemoryV1 & { text: string | null; fail: "no" | "refuse" | "throw" } {
  const memory = {
    text,
    fail: "no" as "no" | "refuse" | "throw",
    read: () => memory.text,
    write: (next: string | null) => {
      if (memory.fail === "throw") throw new Error("QuotaExceededError");
      if (memory.fail === "refuse") return false;
      memory.text = next;
      return true;
    },
  };
  return memory;
}

/** A `confirm_operation` the test answers. */
function confirmer() {
  const sent: string[] = [];
  const answers: ((outcome: StructureConfirmOutcomeV1) => void)[] = [];
  const confirm: StructureConfirmV1 = (operationId) => {
    sent.push(operationId);
    return new Promise((resolve) => {
      answers.push(resolve);
    });
  };
  return {
    confirm,
    sent,
    answer: async (outcome: StructureConfirmOutcomeV1) => {
      answers.shift()!(outcome);
      await settle();
    },
  };
}

describe("structure inspector gestures", () => {
  test("one completed gesture is one write with a fresh requestId, against the facts' basis", async () => {
    const h = harness();
    await h.select(1);
    expect(h.session.blocked()).toBeNull();
    expect(h.session.editElement(viewEdit)).toMatchObject({ kind: "write" });
    expect(h.writes).toEqual([
      {
        requestId: "r1",
        basis: basisOf(1),
        operations: [
          {
            kind: "jsx.content.set",
            target: formatAuthoredSiteHandle(BUTTON),
            content: { kind: "text", text: "View" },
          },
        ],
      },
    ]);
    await h.answer(saved(2));
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "saved" });
    // The save moved the graph: the store reads it again, and the selection follows it (D13).
    expect(h.refreshes()).toBe(1);
    h.session.editElement({
      field: "attribute:variant",
      what: "variant of <button>",
      input: "ghost",
      intents: [
        { kind: "attribute.set", name: "variant", value: { kind: "string", text: "ghost" } },
      ],
    });
    expect(h.writes.map((write) => write.requestId)).toEqual(["r1", "r2"]);
    expect(h.writes[1]!.operations).toEqual([
      {
        kind: "jsx.property.set",
        target: formatAuthoredSiteHandle(BUTTON),
        name: "variant",
        valueExpression: '"ghost"',
      },
    ]);
  });

  test("every editing control is disabled while a gesture is pending, and nothing is queued", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement(viewEdit);
    expect(h.session.blocked()).toBe("pending");
    expect(h.session.editElement({ ...viewEdit, input: "Again" })).toBeNull();
    expect(
      h.session.submit({
        field: "palette",
        what: "Insert Badge",
        input: null,
        basis: basisOf(1),
        operations: [
          {
            kind: "jsx.content.set",
            target: formatAuthoredSiteHandle(BUTTON),
            content: { kind: "text", text: "x" },
          },
        ],
      }),
    ).toBe(false);
    expect(h.writes).toHaveLength(1);
    await h.answer(saved(2));
    expect(h.session.blocked()).toBeNull();
    expect(h.writes).toHaveLength(1);
  });

  test("a refusal keeps the person's input and sends nothing more", async () => {
    const h = harness();
    await h.select(1);
    h.session.setDraft("content", "View");
    h.session.editElement(viewEdit);
    await h.answer(refused("KST_EDIT_SCOPE_AMBIGUOUS"));
    expect(h.session.gesture()).toMatchObject({
      phase: "refused",
      stale: false,
      message: "KST_EDIT_SCOPE_AMBIGUOUS: refused KST_EDIT_SCOPE_AMBIGUOUS",
      gesture: { field: "content", input: "View" },
    });
    expect(h.session.draft("content")).toBe("View");
    expect(h.session.blocked()).toBeNull();
    await h.fire();
    expect(h.writes).toHaveLength(1);
    expect(h.refreshes()).toBe(0);
    // Cancel drops it.
    h.session.cancel();
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.draft("content")).toBeUndefined();
  });

  test("a stale basis rebases the selection first, then reads the facts again, and keeps the input without resending", async () => {
    const h = harness();
    await h.select(1);
    h.session.setDraft("content", "View");
    h.session.editElement(viewEdit);
    h.moveHead(2);
    await h.answer(refused("KST_SOURCE_TARGET_STALE"));
    expect(h.refreshes()).toBe(1);
    // The facts are not read again at the old address: the graph read moves the selection first.
    expect(h.elements).toEqual([BUTTON]);
    await h.select(1, null);
    expect(h.session.blocked()).toBe("following");
    // The rebase followed the button to the new revision; the same selection reads its facts there.
    await h.select(1, at(2, "s3"), "g2");
    expect(h.elements).toEqual([BUTTON, at(2, "s3")]);
    expect(h.session.facts()).toMatchObject({
      phase: "ready",
      reply: { basis: basisOf(2), element: { address: at(2, "s3") } },
    });
    expect(h.session.gesture()).toMatchObject({ phase: "refused", stale: true });
    expect(h.session.draft("content")).toBe("View");
    await h.fire();
    expect(h.writes).toHaveLength(1);
    // The person commits it again: a new gesture against the new facts.
    h.session.editElement(viewEdit);
    expect(h.writes[1]).toMatchObject({
      requestId: "r2",
      basis: basisOf(2),
      operations: [{ target: formatAuthoredSiteHandle(at(2, "s3")) }],
    });
  });

  test("an unknown outcome is sent again with the same body and requestId, and shows as unknown until it settles", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement(viewEdit);
    await h.answer(UNKNOWN);
    expect(h.session.gesture()).toMatchObject({ phase: "unknown", sending: false });
    expect(h.session.blocked()).toBe("unknown");
    expect(h.session.editElement({ ...viewEdit, input: "Other" })).toBeNull();
    await h.fire();
    expect(h.writes).toHaveLength(2);
    expect(h.writes[1]).toBe(h.writes[0]);
    expect(h.session.gesture()).toMatchObject({ phase: "unknown", sending: true });
    await h.answer(UNKNOWN);
    await h.fire();
    expect(h.writes.map((write) => write.requestId)).toEqual(["r1", "r1", "r1"]);
    // The stored outcome comes back: saved, never shown as refused.
    await h.answer(saved(2));
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "saved" });
    expect(h.refreshes()).toBe(1);
  });

  test("a late reply for a gesture the person left is a notice, not applied to the new selection", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement(viewEdit);
    const other = at(1, "s7");
    await h.select(2, other);
    h.session.setDraft("content", "Mine");
    // Still pending: the new selection's controls stay disabled until it settles.
    expect(h.session.blocked()).toBe("pending");
    await h.answer(refused("KST_EDIT_SCOPE_AMBIGUOUS"));
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toContain(
      'Text of <button>: nothing was saved. KST_EDIT_SCOPE_AMBIGUOUS: refused KST_EDIT_SCOPE_AMBIGUOUS Your input: "View"',
    );
    expect(h.session.draft("content")).toBe("Mine");
    expect(h.session.facts()).toMatchObject({
      phase: "ready",
      reply: { element: { address: other } },
    });
    expect(h.session.blocked()).toBeNull();

    // A save that lands after leaving is a notice too, and still has the graph read again.
    h.session.editElement({ ...viewEdit, input: "Mine" });
    await h.select(3, at(1, "s9"));
    await h.answer(saved(2));
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toBe("Text of <button>: saved.");
    expect(h.refreshes()).toBe(1);
  });

  test("unchanged saves nothing, reads the facts again and does not move the graph", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement({
      ...viewEdit,
      input: "Open",
      intents: [{ kind: "content.set", text: "Open" }],
    });
    await h.answer(unchanged(1));
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "unchanged" });
    expect(h.refreshes()).toBe(0);
    expect(h.elements).toEqual([BUTTON, BUTTON]);
  });

  test("a reload resumes an unsettled gesture by sending the same body and requestId", async () => {
    const memory = memoryOf();
    const first = harness({ memory });
    await first.select(1);
    first.session.setDraft("content", "View");
    first.session.editElement(viewEdit);
    expect(first.session.prepareReload()).toBe(true);
    expect(JSON.parse(memory.text!)).toEqual({
      request: first.writes[0],
      field: "content",
      input: "View",
      what: "Text of <button>",
    });
    first.session.dispose();

    const after = harness({ memory });
    expect(after.writes).toEqual([first.writes[0]]);
    expect(after.session.gesture()).toMatchObject({
      phase: "unknown",
      sending: true,
      gesture: { owner: null },
    });
    expect(after.session.blocked()).toBe("unknown");
    // No selection owns it after the reload: its outcome is a notice that names the input.
    await after.answer(refused("KST_EDIT_SCOPE_AMBIGUOUS"));
    expect(after.session.notice()).toContain('Your input: "View"');
    expect(after.session.gesture()).toEqual({ phase: "idle" });
    expect(memory.text).toBeNull();
  });

  test("the agent lock disables every control, and a write that raced the turn shows the route's refusal", async () => {
    const h = harness();
    await h.select(1);
    h.session.setLocked(true);
    expect(h.session.blocked()).toBe("locked");
    expect(h.session.editElement(viewEdit)).toBeNull();
    expect(h.writes).toHaveLength(0);
    h.session.setLocked(false);
    // The turn began before the status said so: the route refuses and saves nothing.
    h.session.editElement(viewEdit);
    await h.answer(refused("KST_HELM_EDIT_DURING_AGENT_TURN"));
    expect(h.session.gesture()).toMatchObject({
      phase: "refused",
      locked: true,
      message: "KST_HELM_EDIT_DURING_AGENT_TURN: refused KST_HELM_EDIT_DURING_AGENT_TURN",
    });
    expect(h.writes).toHaveLength(1);
  });

  test("a reasons-only confirmation is sent again with confirmation and a fresh requestId", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement(viewEdit);
    const confirmation = {
      operationId: `ati1_b3:${"a".repeat(32)}`,
      assessmentId: `aa2_b3:${"1".repeat(32)}` as const,
      reasons: ["remove-route"],
    };
    await h.answer({
      kind: "served",
      value: {
        revision: 1,
        outcome: "confirmation-required",
        basis: basisOf(1),
        confirmation,
        diagnostics: [],
      },
    });
    expect(h.session.gesture()).toMatchObject({ phase: "confirm" });
    h.session.confirmReasons();
    expect(h.writes[1]).toEqual({
      ...h.writes[0],
      requestId: "r2",
      confirmation: { assessmentId: confirmation.assessmentId, reasons: ["remove-route"] },
    });
    await h.answer(saved(2));
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "saved" });
  });

  test("a resend the route does not answer stays unknown and is asked again: the first send may have saved", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement(viewEdit);
    await h.answer(UNKNOWN);
    await h.fire();
    await h.answer(UNAVAILABLE);
    expect(h.session.gesture()).toMatchObject({ phase: "unknown", sending: false });
    expect(h.session.notice()).toBeNull();
    await h.fire();
    expect(h.writes.map((write) => write.requestId)).toEqual(["r1", "r1", "r1"]);
    await h.answer(saved(2));
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "saved" });

    // A first send the route does not answer did not run: refused, nothing saved.
    h.session.editElement({ ...viewEdit, input: "Again" });
    await h.answer(UNAVAILABLE);
    expect(h.session.gesture()).toMatchObject({
      phase: "refused",
      message: "The projection service is not available; nothing was saved.",
    });
  });

  test("a reload resume that the route does not answer stays unknown, and one that settles saved reads the graph and says so", async () => {
    const memory = memoryOf();
    const first = harness({ memory });
    await first.select(1);
    first.session.editElement(viewEdit);
    first.session.dispose();
    const after = harness({ memory });
    await after.answer(UNAVAILABLE);
    expect(after.session.gesture()).toMatchObject({ phase: "unknown", sending: false });
    expect(memory.text).not.toBeNull();
    await after.fire();
    await after.answer(saved(2));
    expect(after.session.gesture()).toEqual({ phase: "idle" });
    expect(after.session.notice()).toBe("Text of <button>: saved.");
    expect(after.refreshes()).toBe(1);
    expect(memory.text).toBeNull();
  });

  test("an unknown outcome that settles after the person moved the selection is a notice", async () => {
    const h = harness();
    await h.select(1);
    h.session.editElement(viewEdit);
    await h.answer(UNKNOWN);
    await h.select(2, at(1, "s7"));
    expect(h.session.blocked()).toBe("unknown");
    await h.fire();
    await h.answer(refused("KST_EDIT_SCOPE_AMBIGUOUS"));
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toContain(
      'Text of <button>: nothing was saved. KST_EDIT_SCOPE_AMBIGUOUS: refused KST_EDIT_SCOPE_AMBIGUOUS Your input: "View"',
    );
  });

  test("Stop asking says it may have saved and is no longer tracked, reads the graph again and drops the record", async () => {
    const memory = memoryOf();
    const h = harness({ memory });
    await h.select(1);
    h.session.editElement(viewEdit);
    await h.answer(UNKNOWN);
    expect(memory.text).not.toBeNull();
    h.session.discard();
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toBe(
      "Text of <button>: outcome not known; it may have saved. You stopped asking. This change is no longer tracked; " +
        'the graph is read again to show what did. Your input: "View"',
    );
    expect(h.refreshes()).toBe(1);
    expect(memory.text).toBeNull();
    await h.fire();
    expect(h.writes).toHaveLength(1);
  });

  test("leaving a refused or confirmation-required gesture names its input in a notice", async () => {
    const h = harness();
    await h.select(1);
    h.session.setDraft("content", "View");
    h.session.editElement(viewEdit);
    await h.answer(refused("KST_SOURCE_TARGET_STALE"));
    // The rebase found the button gone: the selection clears.
    await h.select(2, null);
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toBe(
      'Text of <button>: nothing was saved, and the selection moved on. Your input: "View"',
    );
    expect(h.session.draft("content")).toBeUndefined();

    await h.select(3);
    h.session.editElement(viewEdit);
    await h.answer(
      confirmRequired({
        operationId: OPERATION,
        assessmentId: `aa2_b3:${"1".repeat(32)}`,
        reasons: ["remove-route"],
      }),
    );
    await h.select(4, at(1, "s9"));
    expect(h.session.notice()).toContain(
      'nothing was saved, and the selection moved on. Your input: "View"',
    );
    // A done gesture leaves quietly.
    h.session.dismissNotice();
    h.session.editElement(viewEdit);
    await h.answer(saved(2));
    await h.select(5, at(1, "s2"));
    expect(h.session.notice()).toBeNull();
  });

  test("misfits: confirm_operation settles the gesture; a saved one for a selection the person left is a notice", async () => {
    const c = confirmer();
    const h = harness({ confirm: c.confirm });
    await h.select(1);
    h.session.editElement(viewEdit);
    await h.answer(confirmRequired(MISFITS));
    const confirm = h.session.confirmOperation()!;
    let answered: Promise<OperationConfirmOutcome> = confirm(OPERATION, { m1: "drop" } as never);
    await settle();
    expect(h.session.gesture()).toMatchObject({ phase: "confirm", confirming: true });
    expect(h.session.blocked()).toBe("confirming");
    await c.answer({ kind: "refused", message: "KST_CONFIRMATION_STALE: moved" });
    expect(await answered).toEqual({ kind: "refused", message: "KST_CONFIRMATION_STALE: moved" });
    expect(h.session.gesture()).toMatchObject({
      phase: "confirm",
      confirming: false,
      message: "KST_CONFIRMATION_STALE: moved",
    });
    answered = confirm(OPERATION, { m1: "drop" } as never);
    await settle();
    await c.answer({ kind: "saved" });
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "saved" });
    expect(h.refreshes()).toBe(1);

    // The person moved on while the confirmation was out.
    h.session.editElement(viewEdit);
    await h.answer(confirmRequired(MISFITS));
    void h.session.confirmOperation()!(OPERATION, {} as never);
    await settle();
    await h.select(2, at(1, "s7"));
    await c.answer({ kind: "saved" });
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toBe("Text of <button>: confirmed and saved.");
    expect(h.refreshes()).toBe(2);
  });

  test("a confirm_operation whose outcome is unknown is a notice that it may have saved, and the graph is read again", async () => {
    const c = confirmer();
    const h = harness({ confirm: c.confirm });
    await h.select(1);
    h.session.editElement(viewEdit);
    await h.answer(confirmRequired(MISFITS));
    const answered = h.session.confirmOperation()!(OPERATION, {} as never);
    await settle();
    await c.answer({ kind: "unknown", message: "fetch failed" });
    expect((await answered).kind).toBe("refused");
    expect(h.session.gesture()).toEqual({ phase: "idle" });
    expect(h.session.notice()).toContain(
      "Text of <button>: outcome not known; it may have saved. fetch failed This change is no longer tracked",
    );
    expect(h.refreshes()).toBe(1);
    expect(c.sent).toEqual([OPERATION]);
  });

  test("a reload while confirm_operation is out does not send it again: a notice, and the graph is read again", async () => {
    const memory = memoryOf();
    const c = confirmer();
    const first = harness({ memory, confirm: c.confirm });
    await first.select(1);
    first.session.editElement(viewEdit);
    await first.answer(confirmRequired(MISFITS));
    expect(memory.text).toBeNull();
    void first.session.confirmOperation()!(OPERATION, {} as never);
    await settle();
    expect(JSON.parse(memory.text!)).toMatchObject({ field: "content", confirming: OPERATION });
    first.session.dispose();

    const after = harness({ memory, confirm: c.confirm });
    expect(after.writes).toEqual([]);
    expect(c.sent).toEqual([OPERATION]);
    expect(after.session.gesture()).toEqual({ phase: "idle" });
    expect(after.session.notice()).toContain(
      "outcome not known; it may have saved. The page reloaded while its confirmation was out.",
    );
    expect(after.refreshes()).toBe(1);
    expect(memory.text).toBeNull();
  });

  test("a storage write that fails or throws is not reported kept, and is tried again", async () => {
    const memory = memoryOf();
    const h = harness({ memory });
    await h.select(1);
    memory.fail = "refuse";
    h.session.editElement(viewEdit);
    expect(memory.text).toBeNull();
    expect(h.session.prepareReload()).toBe(false);
    memory.fail = "throw";
    expect(h.session.prepareReload()).toBe(false);
    // The next change writes again once storage takes it.
    memory.fail = "no";
    await h.answer(UNKNOWN);
    expect(JSON.parse(memory.text!)).toMatchObject({ field: "content", input: "View" });
    expect(h.session.prepareReload()).toBe(true);
  });

  test("an owning instance is read, then its template under the recorded fills; an empty slot is written alone", async () => {
    const h = harness({ facts: { mount: "i:hero1" } });
    await h.select(1);
    await settle();
    expect(h.catalogs).toContainEqual({
      kind: "read",
      template: { library: "Hero" },
      fills: { title: { kind: "literal", value: "Deals" } },
    });
    expect(h.session.template("i:hero1")).toMatchObject({ phase: "ready", value: HERO_READ });
    expect(
      h.session.editInstance({
        field: "slot:i:hero1:subtitle",
        what: "Slot subtitle of i:hero1",
        input: "Q3",
        id: "i:hero1",
        intents: [{ kind: "slot.set", slot: "subtitle", value: { kind: "literal", value: "Q3" } }],
      }),
    ).toMatchObject({ kind: "write" });
    expect(h.writes[0]!.operations).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { fills: { subtitle: { kind: "literal", value: "Q3" } } },
      },
    ]);
  });

  test("a saved palette insert moves paletteSaves; a refused one or another field's save does not", async () => {
    const h = harness();
    await h.select(1);
    const insert = {
      field: "palette",
      what: "Insert TaskArea",
      input: { item: "TaskArea" },
      basis: basisOf(1),
      operations: [{ kind: "recipe.expand", recipe: "TaskArea", params: { area: "todo" } }],
    } as never;
    expect(h.session.paletteSaves()).toBe(0);
    h.session.submit(insert);
    await h.answer(refused("KST_RECIPE_PARAM_INVALID"));
    expect(h.session.paletteSaves()).toBe(0);
    h.session.cancel();
    h.session.editElement(viewEdit);
    await h.answer(saved(2));
    expect(h.session.paletteSaves()).toBe(0);
    h.session.submit(insert);
    await h.answer(saved(3));
    expect(h.session.paletteSaves()).toBe(1);
  });

  test("definition mode ends when the selection moves to another definition, and is kept inside it", async () => {
    const h = harness({ facts: { renderScope: { scope: "repeated", reason: "uses" } } });
    await h.select(1);
    expect(h.session.editElement(viewEdit)).toMatchObject({
      kind: "disabled",
      reason: "definition-mode",
    });
    h.session.enterMode();
    // The mode keeps the label it was taken with (the reference read is unavailable here).
    const taken = {
      definition: { path: "src/card.tsx", name: "Card" },
      label: "Edit definition: Card, uses unknown",
    };
    expect(h.session.mode()).toEqual(taken);
    await h.select(2, at(1, "s5"));
    expect(h.session.mode()).toEqual(taken);
    const sidebar: AuthoredSiteAddress = {
      rosterId: roster(1),
      ref: {
        container: {
          kind: "declaration",
          declaration: { scope: "module", modulePath: "src/sidebar.tsx", localName: "Sidebar" },
        },
        siteId: "s2",
      },
    } as AuthoredSiteAddress;
    await h.select(3, sidebar);
    expect(h.session.mode()).toBeUndefined();
  });

  test("an instance slot edit where the owned element does not render once waits for definition mode", async () => {
    const h = harness({
      facts: { mount: "i:hero1", renderScope: { scope: "repeated", reason: "loop" } },
    });
    await h.select(1);
    expect(h.session.instance("i:hero1")).toMatchObject({ phase: "ready" });
    const title = {
      field: "slot:i:hero1:title",
      what: "Slot title of i:hero1",
      input: "Leads",
      id: "i:hero1",
      intents: [{ kind: "slot.set", slot: "title", value: { kind: "literal", value: "Leads" } }],
    } as const;
    expect(h.session.editInstance(title)).toMatchObject({
      kind: "disabled",
      reason: "definition-mode",
    });
    expect(h.writes).toHaveLength(0);
    expect(h.session.label()).toMatchObject({ phase: "ready", label: { places: "every-item" } });
    h.session.enterMode();
    expect(h.session.editInstance(title)).toMatchObject({ kind: "write" });
    expect(h.writes[0]!.operations).toEqual([
      {
        kind: "instance.update",
        id: "i:hero1",
        changes: { fills: { title: { kind: "literal", value: "Leads" } } },
      },
    ]);
  });

  test("a component that renders once offers the mode an insertion inside it needs", async () => {
    const h = harness({ facts: { tag: { kind: "catalog", tag: "Dialog", component: "Dialog" } } });
    await h.select(1);
    expect(h.session.label()).toEqual({
      phase: "ready",
      label: {
        definition: { path: "src/card.tsx", name: "Card" },
        places: "inside",
        text: "Edit definition: Card, inside <Dialog>, which decides how often what it is handed renders",
      },
    });
    h.session.enterMode();
    expect(h.session.mode()).toEqual({
      definition: { path: "src/card.tsx", name: "Card" },
      label:
        "Edit definition: Card, inside <Dialog>, which decides how often what it is handed renders",
    });
    // An intrinsic element that renders once needs no mode for anything.
    const plain = harness();
    await plain.select(1);
    expect(plain.session.label()).toBeNull();
  });

  test("the palette's read epoch moves when the facts come back under another basis, or after a stale refusal", async () => {
    const h = harness();
    await h.select(1);
    const first = h.session.readEpoch();
    // The same basis read again (an unchanged gesture): no move.
    h.session.editElement({
      ...viewEdit,
      input: "Open",
      intents: [{ kind: "content.set", text: "Open" }],
    });
    await h.answer(unchanged(1));
    expect(h.session.readEpoch()).toBe(first);
    // A save elsewhere moved the head; the selection followed.
    h.moveHead(2);
    await h.select(1, at(2, "s2"), "g2");
    expect(h.session.readEpoch()).toBe(first + 1);
    h.session.submit({
      field: "palette",
      what: "Insert Badge",
      input: { item: "Badge" },
      basis: basisOf(1),
      operations: [
        {
          kind: "jsx.content.set",
          target: formatAuthoredSiteHandle(at(2, "s2")),
          content: { kind: "text", text: "x" },
        },
      ],
    });
    await h.answer(refused("KST_SOURCE_TARGET_STALE"));
    expect(h.session.readEpoch()).toBe(first + 2);
  });

  test("confirm_operation reads a failed request or uncertain as unknown, a refusal of the command as refused", () => {
    const text = () => "failed";
    expect(
      structureConfirmOutcomeV1(
        {
          ok: false,
          failure: {
            kind: "transport",
            requestId: null,
            command: "confirm_operation",
            message: "fetch failed",
          },
        },
        text,
      ),
    ).toEqual({ kind: "unknown", message: "fetch failed" });
    expect(
      structureConfirmOutcomeV1(
        {
          ok: false,
          failure: { kind: "pi", requestId: null, command: "confirm_operation", error: "no" },
        },
        text,
      ),
    ).toEqual({ kind: "refused", message: "failed" });
    const reply = (data: object) => ({
      ok: true as const,
      response: { id: "c1", ok: true as const, command: "confirm_operation", data } as never,
    });
    expect(
      structureConfirmOutcomeV1(reply({ status: "uncertain", diagnostics: [] }), text).kind,
    ).toBe("unknown");
    expect(structureConfirmOutcomeV1(reply({ status: "saved", diagnostics: [] }), text)).toEqual({
      kind: "saved",
    });
    expect(
      structureConfirmOutcomeV1(reply({ status: "unavailable", diagnostics: [] }), text).kind,
    ).toBe("refused");
  });
});

// ---------------------------------------------------------------------------------------------
// Moves

const inApp = (seq: number, siteId: string): AuthoredSiteAddress =>
  ({
    rosterId: roster(seq),
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/app.tsx", localName: "App" },
      },
      siteId,
    },
  }) as AuthoredSiteAddress;
const siteOf = (
  address: (seq: number, siteId: string) => AuthoredSiteAddress,
  siteId: string,
  tag: string,
  parent?: string,
): ApplicationElementSiteV1 => ({
  address: address(1, siteId),
  head: { kind: "intrinsic", tag },
  ...(parent === undefined ? {} : { parent: address(1, parent) }),
  direct: parent !== undefined,
  line: 1,
});
/** Card: `<div> s1 › <button> s2, <span> s3, <p> s4`; App: `<main> s1 › <section> s2`. */
const MOVE_DETAILS = new Map<ApplicationNodeIdV1, readonly ApplicationElementSiteV1[]>([
  [
    "decl:card#Card",
    [
      siteOf(at, "s1", "div"),
      siteOf(at, "s2", "button", "s1"),
      siteOf(at, "s3", "span", "s1"),
      siteOf(at, "s4", "p", "s1"),
    ],
  ],
  ["decl:app#App", [siteOf(inApp, "s1", "main"), siteOf(inApp, "s2", "section", "s1")]],
]);
const MOVE_ROWS = [
  { id: "decl:card#Card", kind: "component", name: "Card" },
  { id: "decl:app#App", kind: "screen", name: "App" },
] as const;
const MOVE_TREE = buildProjectionStructureV1({
  index: indexProjectionGraph({
    basis: basisOf(1),
    rows: MOVE_ROWS,
    edges: [],
    modules: { card: "src/card.tsx", app: "src/app.tsx" },
  }),
  roots: ["decl:card#Card", "decl:app#App"],
  read: (node) => {
    const elements = MOVE_DETAILS.get(node);
    if (elements === undefined) return undefined;
    const detail: ApplicationNodeDetailV1 = {
      outcome: "read",
      node: MOVE_ROWS.find((row) => row.id === node)!,
      edges: [],
      elements,
      sites: [],
    };
    return { phase: "ready", detail, more: "idle" };
  },
  expanded: new Set(),
});
const moveRow = (address: AuthoredSiteAddress): ProjectionStructureRowV1 =>
  [...MOVE_TREE.rows.values()].find(
    (row) => formatAuthoredSiteHandle(row.site.address) === formatAuthoredSiteHandle(address),
  )!;
const DIV = moveRow(at(1, "s1"));
const BUTTON_ROW = moveRow(at(1, "s2"));
const SPAN = moveRow(at(1, "s3"));
const P = moveRow(at(1, "s4"));
const SECTION = moveRow(inApp(1, "s2"));
const handleOf = (row: ProjectionStructureRowV1) => formatAuthoredSiteHandle(row.site.address);
const UP: StructureMoveIntentV1 = { kind: "up" };
const SPAN_FACTS: Partial<ApplicationElementFactsV1> = { tag: { kind: "intrinsic", tag: "span" } };

const savedMoved = (
  seq: number,
  address: AuthoredSiteAddress,
): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "served",
  value: {
    revision: 1,
    outcome: "saved",
    basis: basisOf(seq),
    application: { entries: [{ index: 0, outcome: "changed", moved: { address } }] },
    diagnostics: [],
  },
});

/** The span selected as serial 1 with the tree shown at `graph`, and the move events it reports. */
async function spanSelected(options: Parameters<typeof harness>[0] = {}) {
  const h = harness({ ...options, facts: { ...SPAN_FACTS, ...options.facts } });
  const events: ProjectionSelectionMoveEventV1[] = [];
  h.session.watchMoves((event) => events.push(event));
  await h.select(1, SPAN.site.address);
  const show = async (graph = "g1") => {
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: false, graph });
    await settle();
  };
  await show();
  return { ...h, events, show };
}

describe("structure inspector child list append", () => {
  const COL = { library: "ColElement" };
  const GRID: SourceTargetCatalogInstanceReadV1 = {
    ...HERO,
    record: {
      ...HERO.record,
      id: "i:grid1",
      item: "library:GridElement",
      fills: {
        children: {
          kind: "child-list",
          items: [
            { key: "c:a", item: "library:ColElement", version: HERO.record.version, fills: {} },
          ],
        },
      },
    },
  };
  const GRID_READ = {
    kind: "read",
    template: { library: "GridElement" },
    description: null,
    slots: [
      {
        id: "children",
        kind: "child-list",
        required: false,
        type: null,
        dependsOn: [],
        candidates: [{ value: COL }],
      },
    ],
    diagnostics: [],
  };
  const LISTED = {
    kind: "listed",
    templates: [
      {
        template: COL,
        description: null,
        placements: [],
        requiredSlots: [],
      },
    ],
    blueprints: [],
    recipes: [],
    diagnostics: [],
  };
  const OFFERED = { offered: true, choices: [{ template: COL }] };
  const AT = { id: "i:grid1", slot: "children" };
  const gridCatalog = (query: Parameters<ProjectionChannel["catalog"]>[0]): unknown =>
    query.kind === "instance"
      ? { kind: "instance", instance: GRID }
      : query.kind === "read"
        ? GRID_READ
        : query.kind === "list"
          ? LISTED
          : undefined;
  const gridSelected = async () => {
    const h = await spanSelected({ facts: { mount: "i:grid1" }, catalog: gridCatalog });
    await settle();
    return h;
  };
  /** The one press the control's choice sends, as the form sends it. */
  const press = (h: Awaited<ReturnType<typeof gridSelected>>) => {
    const offer = h.session.listAppend(AT);
    if (!offer.offered) throw new Error(JSON.stringify(offer));
    return h.session.editInstance({
      field: "slot:i:grid1:children",
      what: "New ColElement in slot children of i:grid1",
      input: { append: "ColElement" },
      id: "i:grid1",
      intents: [offer.choices[0]!.intent],
    });
  };

  test("reads the catalog list only for a template with a child list, and one press saves one append", async () => {
    const plain = harness({ facts: { mount: "i:hero1" } });
    await plain.select(1);
    await settle();
    expect(plain.catalogs).not.toContainEqual({ kind: "list" });

    const h = await gridSelected();
    expect(h.catalogs.filter((query) => (query as { kind: string }).kind === "list")).toHaveLength(
      1,
    );
    expect(h.session.listAppend(AT)).toMatchObject(OFFERED);
    expect(press(h)).toMatchObject({ kind: "write" });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({ requestId: "r1", basis: basisOf(1) });
    expect(h.writes[0]!.operations).toEqual([
      {
        kind: "instance.update",
        id: "i:grid1",
        changes: {
          append: {
            template: { library: "GridElement" },
            slot: "children",
            children: [{ template: COL, fills: {} }],
          },
        },
      },
    ]);
  });

  test("is withdrawn while the write is out, and a refusal keeps the input and offers it again", async () => {
    const h = await gridSelected();
    press(h);
    expect(h.session.listAppend(AT)).toEqual({ offered: false, why: { reason: "blocked" } });
    await h.answer(refused("KST_APPEND_TARGET_NOT_UNIQUE"));
    expect(h.session.gesture()).toMatchObject({
      phase: "refused",
      gesture: { input: { append: "ColElement" } },
    });
    expect(h.session.listAppend(AT)).toMatchObject(OFFERED);
  });

  test("is withdrawn during an agent's turn, and the same press sends nothing", async () => {
    const h = await gridSelected();
    const offer = h.session.listAppend(AT);
    if (!offer.offered) throw new Error(JSON.stringify(offer));
    h.session.setLocked(true);
    expect(h.session.listAppend(AT)).toEqual({ offered: false, why: { reason: "blocked" } });
    expect(
      h.session.editInstance({
        field: "slot:i:grid1:children",
        what: "New child",
        input: null,
        id: "i:grid1",
        intents: [offer.choices[0]!.intent],
      }),
    ).toBeNull();
    expect(h.writes).toEqual([]);
    h.session.setLocked(false);
    expect(h.session.listAppend(AT)).toMatchObject(OFFERED);
  });

  test("is withdrawn while the selected row's output is from another revision", async () => {
    const h = await gridSelected();
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: true, graph: "g1" });
    await settle();
    expect(h.session.listAppend(AT)).toEqual({ offered: false, why: { reason: "basis-differs" } });
    // The flag is the selected row's: another row's output says nothing about this one.
    h.session.setTree({ rows: MOVE_TREE.rows, source: P, basisDiffers: true, graph: "g1" });
    await settle();
    expect(h.session.listAppend(AT)).toMatchObject(OFFERED);
  });

  test("is unread when the catalog list fails", async () => {
    const h = harness({
      facts: { mount: "i:grid1" },
      catalog: (query) => (query.kind === "list" ? undefined : gridCatalog(query)),
    });
    await h.select(1);
    await settle();
    expect(h.session.listAppend(AT)).toEqual({ offered: false, why: { reason: "unread" } });
  });
});

describe("structure inspector moves", () => {
  test("an Alt+Arrow intent not offered writes nothing; a move is one gesture that disables the controls while out", async () => {
    const h = await spanSelected();
    // Out of Card's returned root: not offered, so the key (consumed by the tree) saves nothing.
    expect(h.session.move({ kind: "out" })).toMatchObject({
      kind: "not-offered",
      reason: "parent-not-direct",
    });
    expect(h.writes).toHaveLength(0);
    expect(h.session.movePlan(UP)).toMatchObject({ kind: "move", notice: "keeps-state" });
    h.session.move(UP);
    expect(h.writes).toEqual([
      {
        requestId: "r1",
        basis: basisOf(1),
        operations: [
          {
            kind: "jsx.move",
            target: handleOf(SPAN),
            parent: handleOf(DIV),
            placement: { kind: "before", sibling: handleOf(BUTTON_ROW) },
          },
        ],
      },
    ]);
    expect(h.events).toEqual([{ kind: "held", serial: 1 }]);
    // Pending: keys and buttons send nothing, and "Move to…" does not start.
    expect(h.session.blocked()).toBe("pending");
    expect(h.session.move({ kind: "down" })).toBeNull();
    h.session.startMoveTo();
    expect(h.session.moveTo()).toBeNull();
    expect(h.writes).toHaveLength(1);
  });

  test("a saved move reports the moved address for the selection, after an uncertain outcome too; one without it settles", async () => {
    const h = await spanSelected();
    h.session.move(UP);
    await h.answer(UNKNOWN);
    // Uncertain: the selection stays held until recovery answers.
    expect(h.events).toEqual([{ kind: "held", serial: 1 }]);
    await h.fire();
    const moved = at(2, "s2");
    await h.answer(savedMoved(2, moved));
    expect(h.events[1]).toEqual({
      kind: "saved",
      serial: 1,
      // The tree's graph basis (the harness's key for it).
      from: "g1",
      to: basisOf(2),
      address: moved,
      source: { key: SPAN.key, root: SPAN.root, chain: SPAN.chain, site: SPAN.site },
      // Within one parent the moved row shares the source's own chain.
      place: { key: SPAN.key, root: SPAN.root, chain: SPAN.chain, site: SPAN.site },
    });
    expect(h.refreshes()).toBe(1);

    h.session.move({ kind: "down" });
    await h.answer(saved(3));
    expect(h.events.slice(2)).toEqual([
      { kind: "held", serial: 1 },
      { kind: "settled", serial: 1 },
    ]);
  });

  test("a saved move's basis to follow from is the tree's graph, not a later head the facts were read at", async () => {
    const h = await spanSelected();
    h.moveHead(2);
    h.session.retryFacts();
    await settle();
    h.session.move(UP);
    expect(h.writes[0]!.basis).toEqual(basisOf(2));
    await h.answer(savedMoved(3, at(3, "s2")));
    expect(h.events[1]).toMatchObject({ kind: "saved", from: "g1", to: basisOf(3) });
  });

  test("a graph basis change of the tree ends Move to…: a chosen row's key may name another element there", async () => {
    const h = await spanSelected();
    h.session.startMoveTo();
    h.session.chooseDestination(P);
    // Another row set at the same basis keeps it.
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: false, graph: "g1" });
    expect(h.session.moveTo()).toEqual({ phase: "chosen", destination: P });
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: false, graph: "g2" });
    expect(h.session.moveTo()).toBeNull();
    h.session.startMoveTo();
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: false, graph: "g3" });
    expect(h.session.moveTo()).toBeNull();
  });

  test("a refused move keeps the selection and the input", async () => {
    const h = await spanSelected();
    h.session.move(UP);
    await h.answer(refused("KST_EDIT_OPERATION_REFUSED"));
    expect(h.session.gesture()).toMatchObject({
      phase: "refused",
      gesture: { field: "move", input: { move: "up" }, owner: 1 },
    });
    expect(h.session.target()).toMatchObject({ serial: 1, address: SPAN.site.address });
    expect(h.events).toEqual([
      { kind: "held", serial: 1 },
      { kind: "settled", serial: 1 },
    ]);
  });

  test("a candidate's facts are read through application/element when it becomes one, once per basis", async () => {
    const h = await spanSelected();
    // Into the button: its facts are read; the source's are the inspector's own.
    expect(h.elements).toEqual([SPAN.site.address, BUTTON_ROW.site.address]);
    expect(h.session.movePlan({ kind: "into" })).toMatchObject({
      kind: "move",
      notice: "starts-fresh",
      operation: { parent: handleOf(BUTTON_ROW), placement: { kind: "last" } },
    });
    await h.show();
    expect(h.elements).toHaveLength(2);
    // Another basis drops the kept facts; the plan checks until they are read again.
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: false, graph: "g2" });
    expect(h.session.movePlan({ kind: "into" })).toEqual({
      kind: "checking",
      rows: [BUTTON_ROW.key],
    });
    await settle();
    expect(h.elements).toEqual([
      SPAN.site.address,
      BUTTON_ROW.site.address,
      BUTTON_ROW.site.address,
    ]);
  });

  test("Move to… keeps the selection and definition mode while choosing, and ends on Esc and after one destination", async () => {
    const h = await spanSelected();
    h.session.enterMode();
    const mode = h.session.mode();
    expect(mode).toBeDefined();
    h.session.startMoveTo();
    expect(h.session.moveTo()).toEqual({ phase: "choosing" });
    expect(h.session.chooseDestination(P)).toBe(true);
    expect(h.session.moveTo()).toEqual({ phase: "chosen", destination: P });
    expect(h.session.target()).toMatchObject({ serial: 1, address: SPAN.site.address });
    expect(h.session.mode()).toBe(mode);
    // One destination: the next click selects as usual.
    expect(h.session.chooseDestination(BUTTON_ROW)).toBe(false);
    // The destination became a candidate: its facts are read, and its positions check meanwhile.
    expect(h.session.movePlan({ kind: "to", destination: P, position: "first" })).toMatchObject({
      kind: "checking",
    });
    await settle();
    expect(h.session.movePlan({ kind: "to", destination: P, position: "first" })).toMatchObject({
      kind: "move",
      operation: { parent: handleOf(P), placement: { kind: "first" } },
    });
    // Esc.
    expect(h.session.cancelMoveTo()).toBe(true);
    expect(h.session.moveTo()).toBeNull();
    expect(h.session.cancelMoveTo()).toBe(false);
    // A position sends the move and ends it.
    h.session.startMoveTo();
    h.session.chooseDestination(P);
    h.session.move({ kind: "to", destination: P, position: "first" });
    expect(h.session.moveTo()).toBeNull();
    expect(h.writes[0]!.operations).toEqual([
      {
        kind: "jsx.move",
        target: handleOf(SPAN),
        parent: handleOf(P),
        placement: { kind: "first" },
      },
    ]);
    await h.answer(refused("KST_EDIT_OPERATION_REFUSED"));
    // Another selection ends a "Move to…" in progress.
    h.session.startMoveTo();
    await h.select(2, P.site.address);
    expect(h.session.moveTo()).toBeNull();
  });

  test("a move's definition mode covers one ordered pair of ends; a different pair asks again", async () => {
    const h = await spanSelected({ facts: { renderScope: { scope: "repeated", reason: "uses" } } });
    const plan = h.session.movePlan(UP);
    if (plan?.kind !== "needs-mode") throw new Error(`expected needs-mode, got ${plan?.kind}`);
    await settle();
    const label = h.session.moveLabel(plan.ends);
    expect(label).toMatchObject({ phase: "ready" });
    expect(label.phase === "ready" ? label.label.text : "").toBe(
      "Edit definition: Card, uses unknown",
    );
    h.session.enterMoveMode(plan.ends);
    const card = { path: "src/card.tsx", name: "Card" };
    expect(h.session.moveMode()).toMatchObject({ source: card, destination: card });
    expect(h.session.movePlan(UP)).toMatchObject({
      kind: "move",
      operation: { scope: "all" },
    });
    // Into App's section: Card -> App is another pair.
    const to: StructureMoveIntentV1 = { kind: "to", destination: SECTION, position: "first" };
    h.session.startMoveTo();
    h.session.chooseDestination(SECTION);
    await settle();
    const other = h.session.movePlan(to);
    if (other?.kind !== "needs-mode") throw new Error(`expected needs-mode, got ${other?.kind}`);
    h.session.enterMoveMode(other.ends);
    expect(h.session.movePlan(to)).toMatchObject({ kind: "move", operation: { scope: "all" } });
    expect(h.session.movePlan(UP)).toMatchObject({ kind: "needs-mode" });
    // Kept while the selection is in either definition (a saved move selects it in App), ended outside both.
    await h.select(1, inApp(2, "s3"));
    expect(h.session.moveMode()).toMatchObject({ destination: { path: "src/app.tsx" } });
    const sidebar = {
      ...at(2, "s1"),
      ref: {
        ...at(2, "s1").ref,
        container: {
          kind: "declaration",
          declaration: { scope: "module", modulePath: "src/sidebar.tsx", localName: "Sidebar" },
        },
      },
    } as AuthoredSiteAddress;
    await h.select(2, sidebar);
    expect(h.session.moveMode()).toBeUndefined();
  });
});

describe("structure inspector drags", () => {
  test("binds a drag to the facts' basis, reads the hovered candidate's facts, and writes only the checked entry", async () => {
    const h = await spanSelected();
    expect(h.session.dragContext()).toEqual({
      blocked: null,
      owner: 1,
      basis: basisOf(1),
      graph: "g1",
    });
    const intent = { kind: "to", destination: P, position: "first" } as const;
    expect(h.session.movePlan(intent)).toMatchObject({ kind: "checking" });
    h.session.hoverMove(intent);
    // The same candidate again reads nothing more.
    h.session.hoverMove({ ...intent });
    expect(h.elements.filter((address) => address === P.site.address)).toHaveLength(1);
    await settle();
    const plan = h.session.movePlan(intent);
    if (plan?.kind !== "move") throw new Error(`expected a move, got ${plan?.kind}`);
    const drop = { kind: "send", intent, operation: plan.operation, basis: basisOf(1) } as const;
    // Checked at another basis, or another entry: nothing is written.
    expect(h.session.dropMove({ ...drop, basis: basisOf(9) })).toBe("changed");
    expect(
      h.session.dropMove({
        ...drop,
        operation: { ...plan.operation, placement: { kind: "last" } },
      }),
    ).toBe("changed");
    expect(h.writes).toHaveLength(0);
    expect(h.session.dropMove(drop)).toBe("sent");
    expect(h.writes).toEqual([
      { requestId: "r1", basis: basisOf(1), operations: [plan.operation] },
    ]);
    // Pending: the next drop is blocked, as the drag's context says.
    expect(h.session.dragContext()).toMatchObject({ blocked: "pending" });
    expect(h.session.dropMove(drop)).toBe("blocked");
    expect(h.writes).toHaveLength(1);
  });

  test("a tree rebuilt at another graph drops the hovered candidate, and the drag's context names the graph", async () => {
    const h = await spanSelected();
    const intent = { kind: "to", destination: P, position: "first" } as const;
    h.session.hoverMove(intent);
    await settle();
    h.session.setTree({ rows: MOVE_TREE.rows, source: SPAN, basisDiffers: false, graph: "g2" });
    expect(h.session.dragContext()).toMatchObject({ graph: "g2" });
    const reads = h.elements.length;
    // The candidate is gone: the new basis reads nothing for it until the drag hovers again.
    await settle();
    expect(h.elements.filter((address) => address === P.site.address)).toHaveLength(1);
    h.session.hoverMove(intent);
    await settle();
    expect(h.elements.length).toBeGreaterThan(reads);
  });
});

/** A local preview port that records Helm's calls; the test emits its events. */
function previewPort() {
  const calls: unknown[][] = [];
  const listeners = new Set<(event: LocalPreviewEventV1) => void>();
  let off: Extract<ReturnType<LocalPreviewPortV1["open"]>, { opened: false }> | undefined;
  const port: LocalPreviewPortV1 = {
    open: (slot, modulePath) => {
      calls.push(["open", slot.target, modulePath]);
      return off ?? { opened: true };
    },
    value: (value) => calls.push(["value", value]),
    commit: (value) => calls.push(["commit", value]),
    outcome: (outcome) => calls.push(["outcome", outcome]),
    end: () => calls.push(["end"]),
    nodes: () => [],
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    port,
    calls,
    emit: (event: LocalPreviewEventV1) => {
      for (const listener of listeners) listener(event);
    },
    turnOff: (message: string) => {
      off = {
        opened: false,
        diagnostic: {
          code: "KST_LOCAL_PREVIEW_MISMATCH",
          fault: "system",
          repairId: "r",
          message,
          params: {},
        },
      };
    },
  };
}

const servedAt = (seq: number): ProjectionServedReleaseV1 => ({
  selector: selectorOf(seq) as ProjectionServedReleaseV1["selector"],
  versionId: `b3:v${String(seq)}`,
  clientImageId: `b3:img${String(seq)}`,
  promotionCursor: { epoch: "e", seq },
});
const slotOf = (target: LocalLiteralSlotV1["target"], kind: LocalLiteralSlotV1["kind"]) => ({
  target,
  kind,
  moduleId: "b3:module",
  unitId: "b3:unit",
  path: [0, 1],
});
const TEXT_SLOT = slotOf({ kind: "text" }, "text");
const DISABLED = {
  name: "disabled",
  spreadAfter: false,
  value: "boolean",
  boolean: false,
} as const;
const VARIANT = { name: "variant", spreadAfter: false, value: "string", text: "primary" } as const;
const SLOTTED: Partial<ApplicationElementFactsV1> = {
  executor: "interpreter",
  attributes: [VARIANT, DISABLED],
  slots: [
    TEXT_SLOT,
    slotOf({ kind: "attribute", name: "variant" }, "string"),
    slotOf({ kind: "attribute", name: "disabled" }, "boolean"),
  ],
};
const text = (value: string) => ({ kind: "text", text: value }) as const;
const CONTENT = { kind: "content" } as const;

/** A session over a recording port, on a page showing revision 1 with the selected button current. */
async function previewHarness(facts: Partial<ApplicationElementFactsV1> = SLOTTED) {
  const preview = previewPort();
  const h = harness({ facts, port: preview.port });
  h.session.setServed(servedAt(1));
  h.session.setObserved(true);
  await h.select(1);
  return { ...h, preview };
}
/** Type `values` into the button's text field, one input each, and commit the last. */
const typeContent = (h: Awaited<ReturnType<typeof previewHarness>>, ...values: string[]) => {
  for (const value of values) {
    h.session.setDraft("content", value);
    h.session.previewInput("content", CONTENT, value);
  }
};
const commitContent = (h: Awaited<ReturnType<typeof previewHarness>>, value: string) =>
  h.session.editElement({
    field: "content",
    what: "Text of <button>",
    input: value,
    intents: [{ kind: "content.set", text: value }],
    preview: { value: value === "" ? null : text(value) },
  });

describe("local previews", () => {
  test("a field with a slot opens a candidate on its first input and sends every input's value", async () => {
    const h = await previewHarness();
    typeContent(h, "V", "Vi", "View");
    // The port coalesces the values to one install per frame (D24); Helm sends each.
    expect(h.preview.calls).toEqual([
      ["open", { kind: "text" }, "src/card.tsx"],
      ["value", text("V")],
      ["value", text("Vi")],
      ["value", text("View")],
    ]);
  });

  test("a field without a slot, or a page without a port, sends nothing and saves through the host", async () => {
    const h = await previewHarness({ ...SLOTTED, slots: [] });
    typeContent(h, "View");
    expect(commitContent(h, "View")).toMatchObject({ kind: "write" });
    expect(h.preview.calls).toEqual([]);
    expect(h.writes).toHaveLength(1);
    const bare = harness({ facts: SLOTTED });
    bare.session.setServed(servedAt(1));
    bare.session.setObserved(true);
    await bare.select(1);
    bare.session.previewInput("content", CONTENT, "View");
    expect(bare.session.preview().open).toBeNull();
  });

  test("commit commits the candidate, writes as today, and passes `saved` with the served release", async () => {
    const h = await previewHarness();
    typeContent(h, "View");
    expect(commitContent(h, "View")).toMatchObject({ kind: "write" });
    expect(h.preview.calls.slice(2)).toEqual([["commit", text("View")]]);
    expect(h.writes).toEqual([
      {
        requestId: "r1",
        basis: basisOf(1),
        operations: [
          {
            kind: "jsx.content.set",
            target: formatAuthoredSiteHandle(BUTTON),
            content: { kind: "text", text: "View" },
          },
        ],
      },
    ]);
    await h.answer(saved(2));
    expect(h.session.gesture()).toMatchObject({ phase: "done", outcome: "saved" });
    // The saved revision is not served yet: the port gets the outcome once it is.
    expect(h.preview.calls).toHaveLength(3);
    h.session.setServed(servedAt(2));
    expect(h.preview.calls.at(-1)).toEqual([
      "outcome",
      {
        outcome: "saved",
        release: {
          versionId: "b3:v2",
          clientImageId: "b3:img2",
          serverCursor: { epoch: "e", seq: 2 },
        },
      },
    ]);
  });

  test("a reply that did not save ends the candidate at once and keeps the input", async () => {
    for (const [reply, outcome] of [
      [refused("KST_SOURCE_TARGET_STALE"), "refused"],
      [refused("KST_HELM_EDIT_DURING_AGENT_TURN"), "refused"],
      [unchanged(1), "unchanged"],
      [UNKNOWN, "uncertain"],
    ] as const) {
      const h = await previewHarness();
      typeContent(h, "View");
      commitContent(h, "View");
      await h.answer(reply);
      expect(h.preview.calls.at(-1)).toEqual(["outcome", { outcome }]);
      if (outcome === "refused") expect(h.session.draft("content")).toBe("View");
    }
    const h = await previewHarness();
    typeContent(h, "View");
    commitContent(h, "View");
    await h.answer(confirmRequired(MISFITS));
    expect(h.preview.calls.at(-1)).toEqual(["outcome", { outcome: "confirmation-required" }]);
  });

  test("a boolean toggle opens, sends and commits in one click, then writes", async () => {
    const h = await previewHarness();
    h.session.editElement({
      field: "attribute:disabled",
      what: "disabled of <button>",
      input: true,
      intents: [
        { kind: "attribute.set", name: "disabled", value: { kind: "boolean", boolean: true } },
      ],
      preview: {
        value: { kind: "boolean", boolean: true },
        open: { kind: "attribute", name: "disabled" },
      },
    });
    expect(h.preview.calls).toEqual([
      ["open", { kind: "attribute", name: "disabled" }, "src/card.tsx"],
      ["value", { kind: "boolean", boolean: true }],
      ["commit", { kind: "boolean", boolean: true }],
    ]);
    expect(h.writes).toHaveLength(1);
  });

  test("a field holding no value sends null, and its commit ends the candidate instead", async () => {
    const h = await previewHarness();
    typeContent(h, "View", "");
    h.session.setDraft("attribute:variant", "");
    h.session.previewInput("attribute:variant", { kind: "attribute", attribute: VARIANT }, "");
    expect(h.preview.calls).toEqual([
      ["open", { kind: "text" }, "src/card.tsx"],
      ["value", text("View")],
      ["value", null],
      // An empty string attribute is a value.
      ["open", { kind: "attribute", name: "variant" }, "src/card.tsx"],
      ["value", { kind: "string", text: "" }],
    ]);
    typeContent(h, "");
    commitContent(h, "");
    expect(h.preview.calls.slice(-3)).toEqual([
      ["open", { kind: "text" }, "src/card.tsx"],
      ["value", null],
      ["end"],
    ]);
    expect(h.writes).toHaveLength(1);
  });

  test("Esc and a blur without a change end the field's candidate", async () => {
    const h = await previewHarness();
    typeContent(h, "View");
    h.session.previewEnd("attribute:variant");
    expect(h.preview.calls.at(-1)).toEqual(["value", text("View")]);
    h.session.previewEnd("content");
    expect(h.preview.calls.at(-1)).toEqual(["end"]);
    expect(h.session.preview().open).toBeNull();
    h.session.previewEnd("content");
    expect(h.preview.calls.filter((call) => call[0] === "end")).toHaveLength(1);
  });

  test("ineligible at open, nothing is sent: basis not current, agent turn, scope without the mode, previews off", async () => {
    const stale = await previewHarness();
    stale.session.setObserved(false);
    typeContent(stale, "View");
    stale.session.setObserved(true);
    stale.session.setServed(servedAt(2));
    typeContent(stale, "View");
    expect(stale.preview.calls).toEqual([]);

    const locked = await previewHarness();
    locked.session.setLocked(true);
    typeContent(locked, "View");
    expect(locked.preview.calls).toEqual([]);

    const repeated = await previewHarness({
      ...SLOTTED,
      renderScope: { scope: "repeated", reason: "loop" },
    });
    typeContent(repeated, "View");
    expect(repeated.preview.calls).toEqual([]);
    repeated.session.enterMode();
    typeContent(repeated, "View");
    expect(repeated.preview.calls[0]).toEqual(["open", { kind: "text" }, "src/card.tsx"]);

    const off = await previewHarness();
    off.preview.turnOff("KST_LOCAL_PREVIEW_MISMATCH previews are off");
    typeContent(off, "V", "Vi");
    expect(off.preview.calls).toEqual([["open", { kind: "text" }, "src/card.tsx"]]);
    expect(off.session.preview().problem).toEqual({
      kind: "off",
      message: "KST_LOCAL_PREVIEW_MISMATCH previews are off",
    });
    expect(commitContent(off, "Vi")).toMatchObject({ kind: "write" });
    expect(off.preview.calls).toHaveLength(1);
  });

  test("a new selection or an agent turn ends the open candidate", async () => {
    const h = await previewHarness();
    typeContent(h, "View");
    await h.select(2);
    expect(h.preview.calls.at(-1)).toEqual(["end"]);
    const turn = await previewHarness();
    typeContent(turn, "View");
    turn.session.setLocked(true);
    expect(turn.preview.calls.at(-1)).toEqual(["end"]);
  });

  test("`failed` and `mismatch` show their diagnostics and keep the input; `ended` is silent", async () => {
    const h = await previewHarness();
    typeContent(h, "View");
    h.preview.emit({ kind: "installed", moduleId: "b3:m2" });
    expect(h.session.preview().live).toBe(true);
    h.preview.emit({
      kind: "failed",
      diagnostic: {
        code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
        fault: "system",
        repairId: "r",
        message: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE cannot run in place",
        params: {},
      },
    });
    expect(h.session.preview()).toMatchObject({
      live: false,
      problem: {
        kind: "failed",
        message: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE cannot run in place",
      },
    });
    expect(h.session.draft("content")).toBe("View");
    // The session stays open: the next value goes to the same candidate.
    typeContent(h, "Views");
    expect(h.preview.calls.at(-1)).toEqual(["value", text("Views")]);
    h.preview.emit({ kind: "ended", reason: "agent-preview" });
    expect(h.session.preview().problem).toMatchObject({ kind: "failed" });
    expect(h.session.draft("content")).toBe("Views");

    commitContent(h, "Views");
    await h.answer(saved(2));
    h.session.setServed(servedAt(2));
    h.preview.emit({
      kind: "mismatch",
      diagnostic: {
        code: "KST_LOCAL_PREVIEW_MISMATCH",
        fault: "system",
        repairId: "r",
        message: "KST_LOCAL_PREVIEW_MISMATCH module ids differ",
        params: {},
      },
    });
    expect(h.session.preview()).toMatchObject({
      off: true,
      problem: { kind: "off", message: "KST_LOCAL_PREVIEW_MISMATCH module ids differ" },
    });
    const sent = h.preview.calls.length;
    h.session.previewInput("content", CONTENT, "Next");
    expect(h.preview.calls).toHaveLength(sent);
  });
});
