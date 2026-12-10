// A stored user message read back (`sent-references.ts`): the spellings its host blocks name, as
// the host wrote them (`appendAttachedContext`, `pageContextBlock`), old `application-node` blocks
// and messages with no block included.
import { describe, expect, test } from "vitest";

import { catalogPick, filePick, nodePick } from "../src/chat-pick";
import { spellingIndex } from "../src/chat-references";
import { appendAttachedContext } from "../src/classifier-context-block";
import { appendPageContextBlock, pageContextBlock } from "../src/page-context-block";
import { sentMessage } from "../src/sent-references";

const MESSAGE = "make @Header use the colour from @brand.css, like @Button on @customers";
const NODES = [{ id: "route:/customers", kind: "route", name: "Customers" }];
const stored = appendPageContextBlock(
  appendAttachedContext(MESSAGE, NODES, [
    { kind: "element", spelling: "@Header", selection: 0 },
    { kind: "file", spelling: "@brand.css", path: "src/styles/brand.css" },
    { kind: "catalog", spelling: "@Button", name: "Button" },
    { kind: "node", spelling: "@customers", node: 0 },
  ]),
  pageContextBlock([
    "Snapshot: p3",
    'Route: "/"; title: "Shop"; status: current',
    'Selected @Header "Shop": intrinsic src/components/header.tsx Header s2 (project)',
  ]),
);

describe("a stored message's references", () => {
  test("each kind, from the host's own blocks", () => {
    expect(stored).toContain("- reference @brand.css file src/styles/brand.css");
    expect(sentMessage(stored)).toEqual({
      message: MESSAGE,
      references: [
        { kind: "pick", spelling: "@brand.css", pick: filePick("src/styles/brand.css") },
        { kind: "pick", spelling: "@Button", pick: catalogPick("Button") },
        {
          kind: "pick",
          spelling: "@customers",
          pick: nodePick({ id: "route:/customers", kind: "route", name: "Customers" }),
        },
        {
          kind: "element",
          spelling: "@Header",
          detail: '"Shop": intrinsic src/components/header.tsx Header s2 (project)',
        },
      ],
    });
  });

  test("an old message's application-node block names no spelling; a message without blocks none", () => {
    const old = appendAttachedContext("rename these", [
      { id: "collection:orders", kind: "collection", name: "orders" },
    ]);
    expect(old).toContain("- application-node collection collection:orders orders");
    expect(sentMessage(old)).toEqual({ message: "rename these", references: [] });
    expect(sentMessage("plain @Button text")).toEqual({
      message: "plain @Button text",
      references: [],
    });
    const oldPage = appendPageContextBlock(
      "what is this?",
      pageContextBlock(['Selected "Shop": intrinsic src/a.tsx A s1 (project)']),
    );
    expect(sentMessage(oldPage)).toEqual({ message: "what is this?", references: [] });
  });

  test("an element not kept by the receipt is still named; a spelling not once in the text is not", () => {
    const text = appendPageContextBlock(
      "fix @Header and @Header",
      pageContextBlock(["Selected @Header: not kept with this page context"]),
    );
    expect(sentMessage(text).references).toEqual([]);
    const kept = appendPageContextBlock(
      "fix @Header",
      pageContextBlock(["Selected @Header: not kept with this page context"]),
    );
    expect(sentMessage(kept).references).toEqual([
      { kind: "element", spelling: "@Header", detail: "not kept with this page context" },
    ]);
  });

  test("a block the user typed without the host's note is text", () => {
    const typed = `look @x\n\n<karst-context>\n- reference @x file a.ts\n</karst-context>`;
    expect(sentMessage(typed).references).toEqual([]);
  });
});

describe("spellings", () => {
  test("a spelling's index is its whole-token place", () => {
    expect(spellingIndex("a@b @b @b.c", "@b")).toBe(4);
    expect(spellingIndex("@b.c", "@b")).toBe(-1);
  });
});
