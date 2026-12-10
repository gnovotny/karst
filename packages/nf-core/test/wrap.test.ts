import { isCanonicalId } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import { wrapFnAsModule } from "@karst/nf-core";

import { n, tree } from "./helpers"; // ir ships no parser; sibling tests (codec/fuel) build NF nodes with this synthetic builder

describe("wrapFnAsModule (the executor wrapper)", () => {
  const fn = (name: string, literal: string) =>
    tree(
      n(
        "FuncDecl",
        [name],
        [
          n("ParamList", [], [n("Param", ["ctx"])]),
          n("Block", [], [n("Return", [], [n("NumLit", [literal])])]),
        ],
      ),
    );

  it("wraps a FuncDecl into Module [FuncDecl, ExprStmt(Ident(name))]", () => {
    // A committed fn is a bare FuncDecl (`function archiveAll(ctx, n) { ctx.record(n); }`),
    // built here as synthetic NF — wrapFnAsModule reads only kind / atoms[0] / id.
    const fn = tree(
      n(
        "FuncDecl",
        ["archiveAll"],
        [n("ParamList", [], [n("Param", ["ctx"]), n("Param", ["n"])]), n("Block", [], [])],
      ),
    ); // the FuncDecl
    const m = wrapFnAsModule(fn);
    expect(m.kind).toBe("Module");
    expect(m.children[0]).toBe(fn); // the committed node itself, id untouched
    expect(m.children[1]!.kind).toBe("ExprStmt");
  });
  it("throws on non-FuncDecl input", () => {
    expect(() =>
      wrapFnAsModule(tree(n("Binary", ["+"], [n("NumLit", ["1"]), n("NumLit", ["1"])]))),
    ).toThrow();
  });

  it("retains the function name in the trailing identifier", () => {
    const module = wrapFnAsModule(fn("archiveAll", "1"));
    expect(module.children[1]!.children[0]).toMatchObject({
      kind: "Ident",
      atoms: ["archiveAll"],
    });
  });

  it("derives deterministic wrapper ids for the same committed function", () => {
    const committed = fn("archiveAll", "1");
    expect(wrapFnAsModule(committed)).toEqual(wrapFnAsModule(committed));
  });

  it("distinguishes wrappers for same-name functions with distinct committed ids", () => {
    const first = wrapFnAsModule(fn("archiveAll", "1"));
    const second = wrapFnAsModule(fn("archiveAll", "2"));
    expect(second.id).not.toBe(first.id);
    expect(second.children[1]!.id).not.toBe(first.children[1]!.id);
  });

  it("assigns format-valid ids to every synthesized wrapper node", () => {
    const committed = fn("archiveAll", "1");
    const module = wrapFnAsModule(committed);
    const synthesized = [module, module.children[1]!, module.children[1]!.children[0]!];
    expect(synthesized.every((node) => isCanonicalId("b3:", node.id))).toBe(true);
  });
});
