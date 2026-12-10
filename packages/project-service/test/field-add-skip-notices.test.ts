import type { ApplicationFieldPlaceV1 } from "@karst/authoring-surface/application-projection-contract";
import { describe, expect, test } from "vitest";
import { fieldAddBadgeNoticesV1, skippedFieldAddNoticesV1 } from "../src/template-slot-pointers.js";

const PART = { kind: "child-template", key: "c:list", template: { library: "RecordList" } };
/** A part's `override` row whose update writes `slot` of its list child alone. */
const override = (slot: string, value: unknown): ApplicationFieldPlaceV1 => ({
  instance: "i:part",
  address: `list/${slot}`,
  template: "library:RecordList",
  outcome: "skipped",
  reason: "override",
  update: {
    kind: "instance.update",
    id: "i:part",
    changes: {
      override: true,
      fills: { list: { ...PART, fills: { [slot]: { kind: "literal", value } } } },
    },
  },
});
const skip = (
  reason: Extract<ApplicationFieldPlaceV1, { readonly reason: string }>["reason"],
  rest: object = {},
): ApplicationFieldPlaceV1 => ({
  instance: "i:x",
  address: "columns",
  template: "library:RecordList",
  outcome: "skipped",
  reason,
  ...rest,
});

describe("a saved field add's skip notices", () => {
  test("one instance's update rows merge into one instance.update that writes every skipped list", () => {
    const [row, ...rest] = skippedFieldAddNoticesV1({
      files: [],
      places: [override("columns", ["a"]), override("detailFields", ["b"])],
    });
    expect(rest).toEqual([]);
    const update = {
      kind: "instance.update",
      id: "i:part",
      changes: {
        override: true,
        fills: {
          list: {
            ...PART,
            fills: {
              columns: { kind: "literal", value: ["a"] },
              detailFields: { kind: "literal", value: ["b"] },
            },
          },
        },
      },
    };
    expect(row!.message).toBe(
      `Saved, but this collection.field.add did not add its new fields to list/columns (RecordList) and list/detailFields (RecordList) of template instance i:part: an override or blueprint value of its assembly part holds them.\nTo add them, send application_write with ${JSON.stringify(update)}.`,
    );
    expect(row!.repair).toEqual({
      id: "write-skipped-field-lists",
      params: {
        id: "i:part",
        reasons: ["override"],
        addresses: ["list/columns", "list/detailFields"],
        update,
      },
    });
  });

  test("a place without an update is a hand edit of the lists; skips that leave no list the fields belong in get none", () => {
    const rows = skippedFieldAddNoticesV1({
      files: [],
      places: [
        skip("filter"),
        skip("kind"),
        skip("cards"),
        skip("removed"),
        { module: "src/hand.tsx", outcome: "skipped", reason: "hand-written" },
        // A place without an update whose hand edits conflict: nothing to send.
        skip("blocked", {
          repair: { code: "KST_TEMPLATE_INSTANCE_DIVERGED", message: "diverged" },
        }),
        { instance: "i:x", address: "columns", template: "library:RecordList", outcome: "written" },
        skip("borrowed"),
        // An instance whose update refuses for another cause: its repair, then the update.
        skip("blocked", {
          instance: "i:z",
          repair: {
            code: "KST_TEMPLATE_UNAVAILABLE",
            message: "Template RecordList is unavailable.",
          },
          update: { kind: "instance.update", id: "i:z", changes: { fills: {} } },
        }),
      ],
    });
    expect(rows.map((row) => row.message)).toEqual([
      "Saved, but this collection.field.add did not add its new fields to columns (RecordList) of template instance i:x: the instance is a part of an assembly that does not own this collection, and that assembly's blueprint or an override of the part sets these lists or leaves them on their default columns.\nTo show them there, add them to those lists in the code of i:x by hand. A later instance.update of i:x keeps those hand edits.",
      'Saved, but this collection.field.add did not add its new fields to columns (RecordList) of template instance i:z: its update refuses: Template RecordList is unavailable.\nAfter that repair, send application_write with {"kind":"instance.update","id":"i:z","changes":{"fills":{}}}.',
    ]);
  });

  test("a borrowing part's list a parameter feeds names that parameter and its assembly.update, not a hand edit", () => {
    const update = {
      kind: "assembly.update",
      id: "a:board",
      changes: {
        params: {
          listColumns: [
            { key: "title", header: "Title" },
            { key: "resolvedAt", header: "Resolved at" },
          ],
        },
      },
    };
    const [row, ...rest] = skippedFieldAddNoticesV1({
      files: [],
      places: [skip("borrowed", { address: "list/columns", update })],
    });
    expect(rest).toEqual([]);
    expect(row!.message.split("\n")).toEqual([
      "Saved, but this collection.field.add did not add its new fields to list/columns (RecordList) of template instance i:x: the instance is a part of an assembly that does not own this collection, and that assembly's listColumns parameter sets these lists.",
      `If the request wants list/columns (RecordList) to show the new fields, send application_write with this operation in operations: ${JSON.stringify(update)}. If it leaves them out on purpose, leave it.`,
    ]);
    expect(row!.repair!.params).toMatchObject({ reasons: ["borrowed"], update });
  });

  test("a blocked list names the cause its update's refusal gives: conflicting hand edits, a deleted member, a comment with no place", () => {
    const update = {
      kind: "instance.update",
      id: "i:x",
      changes: {
        repair: { kind: "replace", discardEdits: true },
        fills: { columns: { kind: "literal", value: ["a"] } },
      },
    };
    const first = (code: string) =>
      skippedFieldAddNoticesV1({
        files: [],
        places: [skip("blocked", { repair: { code, message: "Refused." }, update })],
      })[0]!.message.split("\n")[0];
    expect(first("KST_TEMPLATE_INSTANCE_DIVERGED")).toBe(
      "Saved, but this collection.field.add did not add its new fields to columns (RecordList) of template instance i:x: a hand edit in the instance changed these lists where the new entries go.",
    );
    expect(first("KST_TEMPLATE_INSTANCE_MEMBER_MISSING")).toBe(
      "Saved, but this collection.field.add did not add its new fields to columns (RecordList) of template instance i:x: a hand edit deleted a member of the instance.",
    );
    expect(first("KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE")).toBe(
      "Saved, but this collection.field.add did not add its new fields to columns (RecordList) of template instance i:x: a comment in the instance's code has no place in the updated code.",
    );
  });

  test("one instance's lists skipped for two reasons are one notice: a line per reason, the update for the lists that have one and a hand edit for the others", () => {
    const fills = { columns: { kind: "literal", value: ["a"] } };
    const [row, ...rest] = skippedFieldAddNoticesV1({
      files: [],
      places: [
        skip("default-list", {
          update: { kind: "instance.update", id: "i:x", changes: { fills } },
        }),
        skip("steps", { address: "actions[0]/fields", template: "library:CreateRecordAction" }),
      ],
    });
    expect(rest).toEqual([]);
    expect(row!.message.split("\n")).toEqual([
      "Saved, but this collection.field.add did not add its new fields to these lists of template instance i:x:",
      "- columns (RecordList): the list shows its default columns, which a new field does not join.",
      "- actions[0]/fields (CreateRecordAction): the create form is split into steps, and a new input would be in none.",
      'To add them to columns (RecordList), send application_write with {"kind":"instance.update","id":"i:x","changes":{"fills":{"columns":{"kind":"literal","value":["a"]}}}}.',
      "To show them in actions[0]/fields (CreateRecordAction), add them to those lists in the code of i:x by hand. A later instance.update of i:x keeps those hand edits.",
    ]);
    expect(row!.repair!.params).toMatchObject({
      reasons: ["default-list", "steps"],
      addresses: ["columns", "actions[0]/fields"],
    });
  });

  test("badges rows are the badge notice's, not a skip", () => {
    expect(
      skippedFieldAddNoticesV1({
        files: [],
        places: [skip("badges", { update: { kind: "assembly.update", id: "a:menu" } })],
      }),
    ).toEqual([]);
  });
});

describe("a saved field add's badge notices", () => {
  const badges = (instance: string, id: string, value: object[]): ApplicationFieldPlaceV1 => ({
    instance,
    address: "list/badges",
    template: "library:RecordList",
    outcome: "skipped",
    reason: "badges",
    update: { kind: "assembly.update", id, changes: { params: { badges: value } } },
  });

  test("the badges rows of one assembly are one notice naming its badges assembly.update, with the label step, an example and a check", () => {
    const vegan = [{ field: "vegan", label: "Vegan" }];
    const update = {
      kind: "assembly.update",
      id: "a:menu",
      changes: { params: { badges: vegan } },
    };
    const rows = fieldAddBadgeNoticesV1({
      files: [],
      places: [
        badges("i:main", "a:menu", vegan),
        badges("i:public", "a:menu", vegan),
        // Other skips are the skip notice's.
        skip("default-list"),
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.message.split("\n")).toEqual([
      "Saved. Assembly a:menu can also show vegan as a label beside the title of each record whose field is true, in its lists: its badges parameter does not list it yet.",
      `If the request wants a label, set "label" in the vegan entry of this operation to the text the request asks for, such as "label":"Plant-based" for a "Plant-based" label, or keep "Vegan" when it names no text, then send application_write with it in operations: ${JSON.stringify(update)}. Before sending, check that the vegan entry has the label text you chose. If the request wants no label, leave it.`,
    ]);
    expect(rows[0]!.repair).toEqual({
      id: "show-field-badge",
      params: { id: "a:menu", fields: ["vegan"], paths: [], update },
    });
  });

  test("several new booleans share the update; each assembly has its own notice", () => {
    const both = [
      { field: "vegan", label: "Vegan" },
      { field: "glutenFree", label: "Gluten free" },
    ];
    const rows = fieldAddBadgeNoticesV1({
      files: [],
      places: [badges("i:main", "a:menu", both), badges("i:other", "a:other", both)],
    });
    expect(rows.map((row) => row.repair?.params?.id)).toEqual(["a:menu", "a:other"]);
    expect(rows[0]!.message).toContain(
      'Assembly a:menu can also show vegan and glutenFree as a label beside the title of each record whose field is true, in its lists: its badges parameter does not list them yet.\nIf the request wants labels, set "label" in the vegan and glutenFree entries of this operation',
    );
    expect(rows[0]!.message).toContain("or keep the given labels when it names no text");
    expect(rows[0]!.message).toContain(
      "check that the vegan and glutenFree entries have the label text you chose.",
    );
  });

  test("two field adds of one write that reach one assembly merge their badges into its one update", () => {
    const [row, ...rest] = fieldAddBadgeNoticesV1({
      files: [],
      places: [
        badges("i:main", "a:menu", [{ field: "vegan", label: "Vegan" }]),
        badges("i:main", "a:menu", [{ field: "spicy", label: "Spicy" }]),
      ],
    });
    expect(rest).toEqual([]);
    expect(row!.repair!.params).toMatchObject({
      fields: ["vegan", "spicy"],
      update: {
        changes: {
          params: {
            badges: [
              { field: "vegan", label: "Vegan" },
              { field: "spicy", label: "Spicy" },
            ],
          },
        },
      },
    });
  });
});
