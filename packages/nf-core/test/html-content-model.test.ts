import { describe, expect, it } from "vitest";

import {
  intrinsicContentModel,
  intrinsicDescendantModel,
  intrinsicHoldsContent,
  intrinsicParentModel,
} from "../src/html-content-model";

const reason = (parent: string, child: string, grandparent?: string): string | undefined => {
  const verdict = intrinsicContentModel(parent, child, grandparent);
  return verdict.kind === "refused" ? verdict.reason : undefined;
};
const below = (ancestor: string, descendant: string): string | undefined => {
  const verdict = intrinsicDescendantModel(ancestor, descendant);
  return verdict.kind === "refused" ? verdict.reason : undefined;
};

const TABLE_CHILDREN = ["caption", "colgroup", "thead", "tbody", "tfoot", "tr"];

describe("HTML nesting an element placement must keep", () => {
  it("refuses a block inside an element that holds phrasing content only, and says where the parser moves it", () => {
    for (const parent of [
      "p",
      "h1",
      "h6",
      "span",
      "label",
      "strong",
      "em",
      "small",
      "button",
      "pre",
    ]) {
      for (const child of ["div", "p", "ul", "section", "table", "h2", "form"])
        expect(reason(parent, child), `${parent} > ${child}`).toBeDefined();
    }
    expect(reason("p", "div")).toBe(
      "the HTML parser ends a <p> where a block starts, so <div> would land after it",
    );
    expect(reason("span", "div")).toBe(
      "a <span> may hold only inline content, and <div> is a block",
    );
    for (const child of ["span", "a", "strong", "img", "br", "input", "svg", "my-widget"])
      expect(reason("p", child), child).toBeUndefined();
  });

  it("refuses an interactive element inside a link or a button", () => {
    for (const parent of ["a", "button"]) {
      for (const child of [
        "a",
        "button",
        "input",
        "select",
        "textarea",
        "label",
        "details",
        "iframe",
      ])
        expect(reason(parent, child), `${parent} > ${child}`).toBeDefined();
    }
    expect(reason("a", "button")).toBe(
      "an <a> may not hold an interactive element such as <button>",
    );
    // A link is transparent: a block inside it is not refused here.
    for (const child of ["div", "span", "img", "video"])
      expect(reason("a", child), child).toBeUndefined();
  });

  it("refuses any element inside a void element or an element that holds only text", () => {
    for (const parent of ["br", "hr"])
      expect(reason(parent, "span"), parent).toBe(`a <${parent}> holds no content`);
    for (const parent of ["img", "input"])
      expect(reason(parent, "span"), parent).toBe(`an <${parent}> holds no content`);
    for (const parent of ["textarea", "title", "script", "style"])
      expect(reason(parent, "b"), parent).toBe(`a <${parent}> holds only text`);
  });

  it("refuses a child a parent does not hold: table parts, select options, list items and description groups", () => {
    expect(reason("table", "div")).toBe(
      "a <table> holds only <caption>, <colgroup>, <thead>, <tbody>, <tfoot>, <tr>, and the HTML parser moves anything else out",
    );
    for (const child of TABLE_CHILDREN) expect(reason("table", child), child).toBeUndefined();
    for (const parent of ["thead", "tbody", "tfoot"]) {
      expect(reason(parent, "tr"), parent).toBeUndefined();
      expect(reason(parent, "td"), parent).toBeDefined();
    }
    expect(reason("tr", "td")).toBeUndefined();
    expect(reason("tr", "th")).toBeUndefined();
    expect(reason("tr", "div")).toMatch(
      /^a <tr> holds only <td>, <th>, and the HTML parser moves anything else out$/u,
    );
    expect(reason("colgroup", "col")).toBeUndefined();
    expect(reason("colgroup", "div")).toBeDefined();
    expect(reason("select", "option")).toBeUndefined();
    expect(reason("select", "optgroup")).toBeUndefined();
    expect(reason("select", "div")).toBe("a <select> holds only <option>, <optgroup>");
    expect(reason("optgroup", "option")).toBeUndefined();
    expect(reason("optgroup", "span")).toBeDefined();
    for (const parent of ["ul", "ol", "menu"]) {
      expect(reason(parent, "li"), parent).toBeUndefined();
      expect(reason(parent, "div"), parent).toBe(
        `${parent === "ol" ? "an" : "a"} <${parent}> holds only <li>`,
      );
    }
    for (const child of ["dt", "dd", "div"]) expect(reason("dl", child), child).toBeUndefined();
    expect(reason("dl", "p")).toBe("a <dl> holds only <dt>, <dd>, <div>");
  });

  it("refuses a child outside the parent it belongs in", () => {
    for (const child of ["td", "th"])
      expect(reason("div", child), child).toBe(
        `a <${child}> belongs directly in <tr>, and the HTML parser moves or drops it anywhere else`,
      );
    expect(reason("div", "tr")).toBe(
      "a <tr> belongs directly in <table>, <thead>, <tbody>, <tfoot>, and the HTML parser moves or drops it anywhere else",
    );
    for (const child of ["caption", "thead", "tbody", "tfoot", "colgroup"])
      expect(reason("section", child), child).toMatch(/^a <\w+> belongs directly in <table>, /u);
    expect(reason("div", "li")).toBe("a <li> belongs directly in <ul>, <ol>, <menu>");
    for (const parent of ["select", "optgroup", "datalist"])
      expect(reason(parent, "option"), parent).toBeUndefined();
    expect(reason("div", "option")).toBe(
      "an <option> belongs directly in <select>, <optgroup>, <datalist>",
    );
    // A description term or detail belongs in a `<dl>`, or in a `<div>` that is a child of one.
    for (const child of ["dt", "dd"]) {
      expect(reason("div", child, "dl"), child).toBeUndefined();
      expect(reason("div", child, "section"), child).toBe(
        `a <${child}> belongs directly in <dl> (or a <div> in one)`,
      );
      expect(reason("div", child), child).toBeDefined();
    }
  });

  it("refuses an item directly in an item and a form anywhere in a form", () => {
    expect(reason("li", "li")).toBe(
      "the HTML parser ends an <li> where another starts, so the new one would land after it",
    );
    expect(reason("li", "ul")).toBeUndefined();
    expect(reason("form", "form")).toBe("the HTML parser drops a <form> inside a <form>");
  });

  it("applies only the rules that bind every descendant to an ancestor further out", () => {
    expect(below("form", "form")).toBeDefined();
    expect(below("a", "input")).toBeDefined();
    expect(below("p", "div")).toBeDefined();
    // Child rules do not reach past the parent: an item of a nested list, a cell of a nested table.
    for (const [ancestor, descendant] of [
      ["li", "li"],
      ["ul", "div"],
      ["table", "div"],
      ["div", "td"],
      ["br", "span"],
      ["textarea", "b"],
    ]) {
      expect(below(ancestor!, descendant!), `${ancestor} ... ${descendant}`).toBeUndefined();
    }
  });

  it("names void and text-only elements as holding no elements, and every other tag as holding some", () => {
    for (const tag of ["img", "input", "br", "hr", "textarea", "title", "script", "style"])
      expect(intrinsicHoldsContent(tag), tag).toBe(false);
    for (const tag of ["div", "ul", "my-widget"])
      expect(intrinsicHoldsContent(tag), tag).toBe(true);
  });

  it("refuses a child of unknown tag only where the parent holds no content, only text or only certain children", () => {
    expect(intrinsicParentModel("hr")).toEqual({
      kind: "refused",
      reason: "a <hr> holds no content",
    });
    expect(intrinsicParentModel("textarea")).toEqual({
      kind: "refused",
      reason: "a <textarea> holds only text",
    });
    expect(intrinsicParentModel("ul")).toEqual({
      kind: "refused",
      reason: "a <ul> holds only <li>",
    });
    for (const parent of ["table", "tr", "select", "dl", "ol"])
      expect(intrinsicParentModel(parent).kind, parent).toBe("refused");
    for (const parent of ["div", "p", "li", "section", "my-widget"])
      expect(intrinsicParentModel(parent), parent).toEqual({ kind: "allowed" });
  });

  it("allows every pair the table does not list", () => {
    for (const [parent, child] of [
      ["div", "div"],
      ["section", "p"],
      ["li", "ul"],
      ["main", "button"],
      ["my-widget", "div"],
      ["svg", "path"],
      ["td", "table"],
    ]) {
      expect(intrinsicContentModel(parent!, child!), `${parent} > ${child}`).toEqual({
        kind: "allowed",
      });
    }
  });
});
