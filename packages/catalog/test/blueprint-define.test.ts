// Blueprint helpers: slot names and value kinds are typed from the generated template slots, so the
// catalog typecheck (`pnpm catalog:check`) refuses each `@ts-expect-error` line below if it ever
// stops being an error. The runtime cases pin the values the blueprint generator reads.
import { describe, expect, it } from "vitest";

import {
  BLUEPRINT_NODE,
  blueprint,
  columnsOf,
  expr,
  param,
  scope,
  template,
  when,
} from "../src/blueprints/define";
import MasterDetail from "../src/blueprints/master-detail";

describe("blueprint slot types", () => {
  it("refuses wrong slots and value kinds at typecheck", () => {
    const list = {
      titleField: "name",
      detailField: "email",
      sortDescending: false,
      presentation: "table",
    } as const;
    template("RecordList", list);
    template("RecordList", {
      ...list,
      titleField: param("title"),
      presentation: param("presentation"),
    });
    // @ts-expect-error unknown slot
    template("RecordList", { ...list, titelField: "name" });
    // @ts-expect-error unknown template
    template("RecordLists", list);
    // @ts-expect-error a literal union slot takes one of its values
    template("RecordList", { ...list, presentation: "grid" });
    // @ts-expect-error a required slot is missing
    template("RecordList", { titleField: "name", detailField: "email", sortDescending: false });
    // @ts-expect-error a scope-binding slot takes scope(), not a literal
    template("RemoveRecordAction", { rowId: "row" });
    // @ts-expect-error a literal slot takes no scope binding
    template("RecordList", { ...list, emptyText: scope("query") });
    template("CollectionPage", {
      collection: "contacts",
      // @ts-expect-error CollectionPage.list admits only RecordList
      list: template("RecordDetail", { id: scope("id") }),
    });
    template("RecordPage", {
      collection: "contacts",
      // @ts-expect-error a required child slot cannot be toggled off
      detail: when("on", template("RecordDetail", { id: scope("id") })),
    });
    // @ts-expect-error a scope-binding slot takes no parameter
    template("RecordDetail", { id: param("id") });
    // @ts-expect-error a slot the fill completes from the schema takes no value
    template("RecordList", { ...list, groupOrder: ["a"] });
    template("RecordList", { ...list, where: { status: { equals: "active" } } });
    template("Selection", {
      // @ts-expect-error a page template is a part root, never a child
      list: template("CollectionPage", { collection: "c", list: template("RecordList", list) }),
      detail: template("RecordDetail", { id: scope("selectedId") }),
    });
    template("RowCount", { label: "Rows", rows: scope("rows"), value: expr("rows.length") });
    // A row-keys slot takes computed columns; detailField is optional.
    template("RecordList", {
      titleField: "name",
      sortDescending: false,
      presentation: "table",
      columns: columnsOf("fields", "titleField"),
    });
    // @ts-expect-error columnsOf fills only a row-keys slot
    template("RecordList", { ...list, emptyText: columnsOf("fields", "titleField") });
  });
});

describe("blueprint values", () => {
  it("tags helper values for the generator", () => {
    expect(param("collection")).toEqual({ [BLUEPRINT_NODE]: "param", name: "collection" });
    expect(param.enum({ values: ["a", "b"], default: "a" })).toEqual({
      [BLUEPRINT_NODE]: "param-decl",
      kind: "enum",
      values: ["a", "b"],
      default: "a",
    });
    const node = template("RemoveRecordAction", { rowId: scope("rowId") });
    expect(node).toEqual({
      [BLUEPRINT_NODE]: "template",
      template: "RemoveRecordAction",
      fills: { rowId: { [BLUEPRINT_NODE]: "scope", name: "rowId" } },
    });
    expect(when("withRemove", node)).toEqual({
      [BLUEPRINT_NODE]: "when",
      toggle: "withRemove",
      node,
    });
    expect(columnsOf("fields", "titleField")).toEqual({
      [BLUEPRINT_NODE]: "columns-of",
      fields: "fields",
      title: "titleField",
    });
    const defined = blueprint({ name: "X", description: "x", params: {}, parts: { main: node } });
    expect(defined[BLUEPRINT_NODE]).toBe("blueprint");
    expect(Object.isFrozen(defined)).toBe(true);
  });

  it("library blueprints are blueprint values", () => {
    expect(MasterDetail[BLUEPRINT_NODE]).toBe("blueprint");
    expect(Object.keys(MasterDetail.parts)).toEqual(["main"]);
  });
});
