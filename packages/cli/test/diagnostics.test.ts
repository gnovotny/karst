import { describe, expect, it } from "vitest";
import { diag5004 } from "../src/diagnostics.js";

describe("eject diagnostics", () => {
  it("carry stable codes and typed repair metadata", () => {
    expect(diag5004("out/foreign.txt").code).toBe("KST_EJECT_TARGET_EXISTS");
    expect(diag5004("x").repair).toEqual({ id: "clean-target", params: { path: "x" } });
    expect(diag5004("out/foreign.txt").path).toBe("out/foreign.txt");
  });
  it("messages name the violated invariant", () => {
    expect(diag5004("d").message).toMatch(/must be absent/u);
  });
});
