import { describe, expect, test } from "vitest";

import { derive } from "../src/module";

describe("grouped variable declarations", () => {
  test("derives each grouped JSX declaration as its own declaration", async () => {
    const source = "const first = <div>one</div>, second = <span>two</span>;";
    const module = await derive(source);
    expect(module.source).toBe(source);
    expect(
      module.nf.children.map((statement) => [statement.kind, statement.children[2]?.kind]),
    ).toEqual([
      ["VarDecl", "Element"],
      ["VarDecl", "Element"],
    ]);
  });
});
