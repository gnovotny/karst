import { describe, expect, it } from "vitest";
import type { MountedInstanceV1 } from "@karst/atlas";
import type { LocalLiteralSlotV1 } from "@karst/nf-core";
import type {
  ApplicationElementFactsV1,
  ApplicationProjectionElementReplyV1,
} from "../src/projection-protocol";
import {
  buildProjectionStructureV1,
  projectionStructureRowKeyV1,
} from "../src/panel/projection-structure";
import {
  joinProjectionStructureV1,
  projectionRowCountTextV1,
  projectionStructurePageV1,
  type ProjectionRowJoinV1,
} from "../src/panel/projection-structure-page";
import {
  pickProjectionStructureV1,
  projectionRevealStopTextV1,
  projectionStructureBasesV1,
  projectionStructureOutlineV1,
  refreshProjectionStructureSelectionV1,
  selectProjectionStructureRowV1,
  type ProjectionStructureSelectionStateV1,
} from "../src/panel/projection-structure-selection";
import {
  commitStructurePreviewV1,
  endStructurePreviewV1,
  eventStructurePreviewV1,
  inputStructurePreviewV1,
  replyStructurePreviewV1,
  servedStructurePreviewV1,
  structurePreviewEligibilityV1,
  structurePreviewJoinV1,
  structurePreviewObservedV1,
  structurePreviewOutlineV1,
  structurePreviewValueV1,
  STRUCTURE_PREVIEW_CLOSED_V1,
  type StructurePreviewEligibilityV1,
} from "../src/panel/structure-local-preview";
import { basisOf, selectorOf } from "./projection-fixture";
import {
  contains,
  fakePage,
  GRAPH,
  handle,
  INDEX,
  keyOf,
  mounted,
  PAGE_DECL,
  readOf,
  ref,
  SERVED,
  type FakePage,
} from "./projection-structure-fixture";

const PAGE_NODE = "decl:pages#Page" as const;
const H1 = ref(PAGE_DECL, "s2");
const TEXT_SLOT: LocalLiteralSlotV1 = {
  target: { kind: "text" },
  kind: "text",
  moduleId: "b3:module",
  unitId: "b3:unit",
  path: [0, 3, 1],
};
const TITLE_SLOT: LocalLiteralSlotV1 = {
  target: { kind: "attribute", name: "title" },
  kind: "string",
  moduleId: "b3:module",
  unitId: "b3:unit",
  path: [0, 3, 0, 1],
};

/** Page's `<h1 title="Q3">Results</h1>`, rendered once, with its two slots, at revision 1. */
const facts = (
  over: Partial<ApplicationElementFactsV1> = {},
): ApplicationProjectionElementReplyV1 => ({
  revision: 1,
  outcome: "element",
  basis: basisOf(1),
  element: {
    address: { rosterId: `b3:${"e".repeat(64)}` as never, ref: H1 },
    tag: { kind: "intrinsic", tag: "h1" },
    attributes: [{ name: "title", spreadAfter: false, value: "string", text: "Q3" }],
    spread: false,
    content: { kind: "text", text: "Results" },
    holder: {
      kind: "element",
      parent: { rosterId: `b3:${"e".repeat(64)}` as never, ref: ref(PAGE_DECL, "s1") },
    },
    writable: true,
    executor: "interpreter",
    renderScope: { scope: "once" },
    slots: [TEXT_SLOT, TITLE_SLOT],
    ...over,
  },
});
const eligible = (over: Partial<Parameters<typeof structurePreviewEligibilityV1>[0]> = {}) =>
  structurePreviewEligibilityV1({
    port: true,
    reply: facts(),
    target: { kind: "text" },
    blocked: null,
    current: true,
    served: SERVED,
    mode: undefined,
    ...over,
  });
const OPEN: StructurePreviewEligibilityV1 = {
  kind: "open",
  slot: TEXT_SLOT,
  modulePath: "src/pages.tsx",
};
const text = (value: string) => ({ kind: "text", text: value }) as const;

describe("values", () => {
  const number = {
    kind: "attribute",
    attribute: { name: "count", spreadAfter: false, value: "number", number: 3 },
  } as const;
  const title = {
    kind: "attribute",
    attribute: { name: "title", spreadAfter: false, value: "string", text: "Q3" },
  } as const;

  it("is the value the commit writes: the literal for an attribute, the text for content", () => {
    expect(structurePreviewValueV1(number, "0x1F")).toEqual({ kind: "number", number: 31 });
    expect(structurePreviewValueV1(number, "-0")).toEqual({ kind: "number", number: -0 });
    expect(structurePreviewValueV1(title, "")).toEqual({ kind: "string", text: "" });
    expect(structurePreviewValueV1({ kind: "content" }, " Quarterly ")).toEqual(
      text(" Quarterly "),
    );
  });

  it("is null when the field holds none: `-`, `1e`, empty in a number field, a non-finite number, empty text", () => {
    for (const held of ["-", "1e", "", " ", "Infinity"])
      expect(structurePreviewValueV1(number, held)).toBeNull();
    expect(structurePreviewValueV1({ kind: "content" }, "")).toBeNull();
  });
});

describe("eligibility at open", () => {
  it("opens the facts' slot of the control, in the element's module", () => {
    expect(eligible()).toEqual(OPEN);
    expect(eligible({ target: { kind: "attribute", name: "title" } })).toEqual({
      ...OPEN,
      slot: TITLE_SLOT,
    });
  });

  it("saves through the host without a port, a slot, or with the gesture blocked", () => {
    expect(eligible({ port: false })).toEqual({ kind: "host", reason: "no-port" });
    expect(eligible({ target: { kind: "attribute", name: "id" } })).toEqual({
      kind: "host",
      reason: "no-slot",
    });
    expect(eligible({ reply: facts({ slots: [] }) })).toMatchObject({ reason: "no-slot" });
    expect(eligible({ blocked: "pending" })).toMatchObject({ reason: "blocked" });
    expect(eligible({ reply: null })).toMatchObject({ reason: "blocked" });
  });

  it("saves through the host while an agent turn holds the writer", () => {
    expect(eligible({ blocked: "locked" })).toEqual({ kind: "host", reason: "agent-turn" });
  });

  it("saves through the host unless the page shows the facts' revision", () => {
    expect(eligible({ current: false })).toEqual({ kind: "host", reason: "basis" });
    expect(eligible({ served: null })).toMatchObject({ reason: "basis" });
    expect(
      eligible({ served: { ...SERVED, selector: selectorOf(2) as typeof SERVED.selector } }),
    ).toMatchObject({ reason: "basis" });
  });

  it("saves through the host outside the gesture's scope until definition mode is taken", () => {
    const repeated = facts({ renderScope: { scope: "repeated", reason: "loop" } });
    expect(eligible({ reply: repeated })).toEqual({ kind: "host", reason: "scope" });
    expect(
      eligible({
        reply: repeated,
        mode: { definition: { path: "src/pages.tsx", name: "Page" } },
      }),
    ).toEqual(OPEN);
  });

  it("reads the selected row's output as current only at the served release", () => {
    const rendered = (otherRevision: boolean): ProjectionRowJoinV1<string> => ({
      kind: "occurrence",
      count: { kind: "rendered", rendered: 1, unplaced: 0, otherRevision },
      renderings: [],
      unplaced: [],
    });
    expect(structurePreviewObservedV1(rendered(false))).toBe(true);
    expect(structurePreviewObservedV1(rendered(true))).toBe(false);
    expect(
      structurePreviewObservedV1({
        kind: "occurrence",
        count: { kind: "basis-differs" },
        renderings: [],
        unplaced: [],
      }),
    ).toBe(false);
    expect(structurePreviewObservedV1({ kind: "source-only", reason: "basis-differs" })).toBe(
      false,
    );
    expect(structurePreviewObservedV1(undefined)).toBe(false);
  });
});

describe("a field's candidate", () => {
  const input = (preview = STRUCTURE_PREVIEW_CLOSED_V1, value: string | null = "Q") =>
    inputStructurePreviewV1(preview, {
      field: "content",
      eligibility: OPEN,
      slot: TEXT_SLOT,
      value: value === null ? null : text(value),
    });

  it("opens on the first input and sends every value after it, without checking again", () => {
    const first = input();
    expect(first.calls).toEqual([
      { kind: "open", slot: TEXT_SLOT, modulePath: "src/pages.tsx" },
      { kind: "value", value: text("Q") },
    ]);
    const next = inputStructurePreviewV1(first.preview, {
      field: "content",
      eligibility: { kind: "host", reason: "basis" },
      slot: TEXT_SLOT,
      value: text("Qu"),
    });
    expect(next.calls).toEqual([{ kind: "value", value: text("Qu") }]);
    expect(input(next.preview, null).calls).toEqual([{ kind: "value", value: null }]);
  });

  it("sends nothing for an ineligible open, and ends an open one whose slot the facts dropped", () => {
    const host = inputStructurePreviewV1(STRUCTURE_PREVIEW_CLOSED_V1, {
      field: "content",
      eligibility: { kind: "host", reason: "no-slot" },
      slot: undefined,
      value: text("Q"),
    });
    expect(host.calls).toEqual([]);
    const dropped = inputStructurePreviewV1(input().preview, {
      field: "content",
      eligibility: { kind: "host", reason: "no-slot" },
      slot: undefined,
      value: text("Q"),
    });
    expect(dropped.calls).toEqual([{ kind: "end" }]);
    expect(dropped.preview.open).toBeNull();
  });

  it("reopens for a slot of new facts, and for another field", () => {
    const moved = { ...TEXT_SLOT, unitId: "b3:unit2" };
    const reopened = inputStructurePreviewV1(input().preview, {
      field: "content",
      eligibility: { ...OPEN, slot: moved },
      slot: moved,
      value: text("Q"),
    });
    expect(reopened.calls[0]).toEqual({ kind: "open", slot: moved, modulePath: "src/pages.tsx" });
    const other = inputStructurePreviewV1(input().preview, {
      field: "attribute:title",
      eligibility: { ...OPEN, slot: TITLE_SLOT },
      slot: TITLE_SLOT,
      value: { kind: "string", text: "Q4" },
    });
    expect(other.calls[0]).toMatchObject({ kind: "open", slot: TITLE_SLOT });
    expect(other.preview.open?.field).toBe("attribute:title");
  });

  it("ends on Esc or an unchanged blur of its own field only", () => {
    const open = input().preview;
    expect(endStructurePreviewV1(open, "attribute:title").calls).toEqual([]);
    expect(endStructurePreviewV1(open, "content").calls).toEqual([{ kind: "end" }]);
    expect(endStructurePreviewV1(STRUCTURE_PREVIEW_CLOSED_V1, "content").calls).toEqual([]);
  });

  it("commits before the write, and sends nothing while the write is out", () => {
    const committed = commitStructurePreviewV1(input().preview, {
      field: "content",
      requestId: "r1",
      value: text("Quarterly"),
    });
    expect(committed.calls).toEqual([{ kind: "commit", value: text("Quarterly") }]);
    expect(committed.preview.awaiting).toEqual({ phase: "reply", requestId: "r1" });
    expect(input(committed.preview).calls).toEqual([]);
  });

  it("ends instead of committing a field that holds no value, and leaves an unopened field to the host", () => {
    const empty = commitStructurePreviewV1(input().preview, {
      field: "content",
      requestId: "r1",
      value: null,
    });
    expect(empty.calls).toEqual([{ kind: "end" }]);
    expect(empty.preview.awaiting).toBeNull();
    expect(
      commitStructurePreviewV1(STRUCTURE_PREVIEW_CLOSED_V1, {
        field: "content",
        requestId: "r1",
        value: text("Q"),
      }).calls,
    ).toEqual([]);
  });

  it("opens, sends and commits a toggle in one click; an ineligible toggle sends nothing", () => {
    const disabled = { kind: "boolean", boolean: true } as const;
    const slot = {
      ...TITLE_SLOT,
      target: { kind: "attribute", name: "disabled" },
      kind: "boolean",
    } as const;
    const click = commitStructurePreviewV1(STRUCTURE_PREVIEW_CLOSED_V1, {
      field: "attribute:disabled",
      requestId: "r1",
      value: disabled,
      eligibility: { kind: "open", slot, modulePath: "src/pages.tsx" },
    });
    expect(click.calls).toEqual([
      { kind: "open", slot, modulePath: "src/pages.tsx" },
      { kind: "value", value: disabled },
      { kind: "commit", value: disabled },
    ]);
    expect(
      commitStructurePreviewV1(STRUCTURE_PREVIEW_CLOSED_V1, {
        field: "attribute:disabled",
        requestId: "r1",
        value: disabled,
        eligibility: { kind: "host", reason: "agent-turn" },
      }).calls,
    ).toEqual([]);
  });
});

describe("the write's outcome", () => {
  const committed = commitStructurePreviewV1(
    { ...STRUCTURE_PREVIEW_CLOSED_V1, open: { field: "content", slot: TEXT_SLOT } },
    { field: "content", requestId: "r1", value: text("Q") },
  ).preview;
  const served2 = { ...SERVED, selector: selectorOf(2) as typeof SERVED.selector };
  const release = {
    versionId: SERVED.versionId,
    clientImageId: SERVED.clientImageId,
    serverCursor: SERVED.promotionCursor,
  };
  const saved = {
    kind: "served",
    value: {
      revision: 1,
      outcome: "saved",
      basis: basisOf(2),
      application: { entries: [] },
      diagnostics: [],
    },
  } as const;

  it("passes `saved` with the release serving the saved revision, once history status serves it", () => {
    const waiting = replyStructurePreviewV1(committed, "r1", saved, SERVED);
    expect(waiting.calls).toEqual([]);
    expect(waiting.preview.awaiting).toEqual({ phase: "served", basis: basisOf(2) });
    expect(servedStructurePreviewV1(waiting.preview, SERVED).calls).toEqual([]);
    const passed = servedStructurePreviewV1(waiting.preview, served2);
    expect(passed.calls).toEqual([{ kind: "outcome", outcome: { outcome: "saved", release } }]);
    expect(passed.preview.awaiting).toBeNull();
    // Served before the reply arrived.
    expect(replyStructurePreviewV1(committed, "r1", saved, served2).calls).toEqual([
      { kind: "outcome", outcome: { outcome: "saved", release } },
    ]);
  });

  it("answers a save still waiting for its release before a later commit replaces it", () => {
    const waiting = replyStructurePreviewV1(committed, "r1", saved, SERVED).preview;
    const next = commitStructurePreviewV1(
      { ...waiting, open: { field: "content", slot: TEXT_SLOT } },
      { field: "content", requestId: "r2", value: text("Qu") },
    );
    // The port pairs outcomes with commits in order: r1's comes first, and is not compared.
    expect(next.calls).toEqual([
      { kind: "outcome", outcome: { outcome: "uncertain" } },
      { kind: "commit", value: text("Qu") },
    ]);
    expect(next.preview.awaiting).toEqual({ phase: "reply", requestId: "r2" });
  });

  it("passes every other reply at once; a reply to another request changes nothing", () => {
    const outcomeOf = (reply: Parameters<typeof replyStructurePreviewV1>[2]) =>
      replyStructurePreviewV1(committed, "r1", reply, SERVED).calls;
    expect(
      outcomeOf({ kind: "served", value: { ...saved.value, outcome: "unchanged" } as never }),
    ).toEqual([{ kind: "outcome", outcome: { outcome: "unchanged" } }]);
    expect(
      outcomeOf({
        kind: "served",
        value: { ...saved.value, outcome: "confirmation-required" } as never,
      }),
    ).toEqual([{ kind: "outcome", outcome: { outcome: "confirmation-required" } }]);
    for (const code of [
      "KST_SOURCE_TARGET_STALE",
      "KST_HELM_EDIT_DURING_AGENT_TURN",
      "KST_EDIT_SCOPE_AMBIGUOUS",
    ])
      expect(
        outcomeOf({ kind: "refused", diagnostics: [{ code, fault: "user", message: code }] }),
      ).toEqual([{ kind: "outcome", outcome: { outcome: "refused" } }]);
    expect(outcomeOf({ kind: "unavailable" })).toEqual([
      { kind: "outcome", outcome: { outcome: "refused" } },
    ]);
    expect(outcomeOf({ kind: "unknown", message: "fetch failed" })).toEqual([
      { kind: "outcome", outcome: { outcome: "uncertain" } },
    ]);
    expect(replyStructurePreviewV1(committed, "r2", saved, served2).calls).toEqual([]);
  });
});

describe("port events", () => {
  const diagnostic = (code: string) => ({
    code,
    fault: "system" as const,
    repairId: "report-system-fault",
    message: `${code} the preview`,
    params: {},
  });

  it("shows a failed install until the next one shows; the session stays open", () => {
    const open = { ...STRUCTURE_PREVIEW_CLOSED_V1, open: { field: "content", slot: TEXT_SLOT } };
    const failed = eventStructurePreviewV1(open, {
      kind: "failed",
      diagnostic: diagnostic("KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE"),
    });
    expect(failed.problem).toEqual({
      kind: "failed",
      message: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE the preview",
    });
    expect(failed.open).toEqual(open.open);
    const installed = eventStructurePreviewV1(failed, { kind: "installed", moduleId: "b3:m2" });
    expect(installed).toMatchObject({ problem: null, live: true, installs: 1 });
  });

  it("turns previews off on a mismatch, with its diagnostic; nothing opens after", () => {
    const off = eventStructurePreviewV1(
      { ...STRUCTURE_PREVIEW_CLOSED_V1, awaiting: { phase: "served", basis: basisOf(2) } },
      { kind: "mismatch", diagnostic: diagnostic("KST_LOCAL_PREVIEW_MISMATCH") },
    );
    expect(off).toMatchObject({
      off: true,
      awaiting: null,
      problem: { kind: "off", message: "KST_LOCAL_PREVIEW_MISMATCH the preview" },
    });
    expect(
      inputStructurePreviewV1(off, {
        field: "content",
        eligibility: OPEN,
        slot: TEXT_SLOT,
        value: text("Q"),
      }).calls,
    ).toEqual([]);
  });

  it("is silent when the candidate ends, whatever ended it", () => {
    const live = eventStructurePreviewV1(STRUCTURE_PREVIEW_CLOSED_V1, {
      kind: "installed",
      moduleId: "b3:m2",
    });
    for (const reason of ["agent-preview", "release", "refused"] as const)
      expect(eventStructurePreviewV1(live, { kind: "ended", reason })).toMatchObject({
        live: false,
        problem: null,
      });
  });
});

describe("tree and canvas while a candidate shows", () => {
  const STRUCTURE = buildProjectionStructureV1({
    index: INDEX,
    roots: [PAGE_NODE],
    read: readOf(),
    expanded: new Set(),
  });
  const H1_KEY = projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, "s2"));
  const H1_ROW = STRUCTURE.rows.get(H1_KEY)!;
  /** The page instance rendering its h1 at `main/h1`. */
  const pageOf = (): FakePage => {
    const instance = handle();
    const instancesList: MountedInstanceV1[] = [mounted(instance, null, PAGE_DECL, [])];
    return fakePage({
      instancesList,
      renderings: [{ kind: "intrinsic", site: H1, instance, roots: ["main/h1"] }],
    });
  };
  const joinOf = (page: FakePage) =>
    joinProjectionStructureV1(
      projectionStructurePageV1({ graph: GRAPH, served: SERVED, observation: page, contains }),
      STRUCTURE,
    );
  const countOf = (join: ReadonlyMap<string, ProjectionRowJoinV1<string>>) => {
    const value = join.get(H1_KEY);
    return value?.kind === "occurrence" ? projectionRowCountTextV1(value.count) : value?.kind;
  };

  it("keeps the last current join and its counts while held, and recomputes when it ends", () => {
    const page = pageOf();
    const before = joinOf(page);
    expect(countOf(before)).toBe("1 rendered");
    // A batch while the candidate shows: the observation sees no committed h1 output.
    page.renderings = [];
    let computed = 0;
    const compute = () => {
      computed += 1;
      return joinOf(page);
    };
    const held = structurePreviewJoinV1({ held: true, last: before, compute });
    expect(held).toBe(before);
    expect(countOf(held)).toBe("1 rendered");
    expect(computed).toBe(0);
    const after = structurePreviewJoinV1({ held: false, last: held, compute });
    expect(countOf(after)).toBe("none observed");
    // Nothing to keep yet: computed.
    expect(countOf(structurePreviewJoinV1({ held: true, last: null, compute }))).toBe(
      "none observed",
    );
  });

  it("keeps the selection on the saved row and outlines the candidate's nodes while it shows", () => {
    const page = pageOf();
    const context = {
      index: INDEX,
      read: readOf(),
      roots: [PAGE_NODE],
      served: SERVED,
      observation: page,
      contains,
    };
    const selected = selectProjectionStructureRowV1<string>(
      H1_ROW,
      projectionStructureBasesV1(context),
    );
    // A batch while the candidate shows leaves the row selected.
    expect(refreshProjectionStructureSelectionV1(selected, context).selection?.row.key).toBe(
      H1_KEY,
    );
    const nodes = (site: typeof H1) => (site === H1 ? ["main/h1-candidate"] : []);
    expect(structurePreviewOutlineV1(true, H1, nodes)).toEqual([
      { roots: ["main/h1-candidate"], tone: "selected" },
    ]);
    // The candidate rendered nothing for the site: no box over the saved output it replaced.
    expect(structurePreviewOutlineV1(true, ref(PAGE_DECL, "s9"), nodes)).toEqual([]);
    // Without a candidate the selection's own outline applies.
    expect(structurePreviewOutlineV1(false, H1, nodes)).toBeNull();
    expect(projectionStructureOutlineV1(selected.selection, joinOf(page).get(H1_KEY))).toEqual([
      { roots: ["main/h1"], tone: "selected" },
    ]);
  });

  it("refuses a durable selection of candidate output: the pick stops and the selection stays", () => {
    const page = pageOf();
    const bases = projectionStructureBasesV1({ index: INDEX, served: SERVED, observation: page });
    const selected: ProjectionStructureSelectionStateV1<string> = selectProjectionStructureRowV1(
      H1_ROW,
      bases,
    );
    const picked = pickProjectionStructureV1(selected, {
      node: "main/h1-candidate",
      resolution: { kind: "unavailable", reason: "provisional" },
      bases,
    });
    expect(picked.selection).toBe(selected.selection);
    expect(picked.reveal).toBeNull();
    expect(picked.stopped).toEqual({ reason: "unavailable", cause: "provisional" });
    expect(projectionRevealStopTextV1(picked.stopped!)).toMatch(/unsaved preview/);
    // Any other pick replaces the selection with its reveal, as before.
    const other = pickProjectionStructureV1(selected, {
      node: "main/x",
      resolution: { kind: "unavailable", reason: "unregistered-node" },
      bases,
    });
    expect(other.selection).toBeNull();
    expect(other.reveal).not.toBeNull();
  });
});
