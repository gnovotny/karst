import { describe, expect, test } from "vitest";
import { cn } from "../src/solid/class-merge";

describe("cn", () => {
  test("author's class replaces the catalog's for the same property", () => {
    expect(cn("bg-blue-500", "bg-red-500")).toBe("bg-red-500");
  });
  test("padding shorthand is replaced, not duplicated", () => {
    expect(cn("p-4", "p-8")).toBe("p-8");
  });
  test("longhand narrows shorthand rather than replacing it", () => {
    expect(cn("p-4", "px-2")).toBe("p-4 px-2");
  });
  test("font-size and colour do not conflict", () => {
    expect(cn("text-base", "text-red-500")).toBe("text-base text-red-500");
  });
  test("variant contexts are independent", () => {
    expect(cn("bg-blue-500", "hover:bg-red-500")).toBe("bg-blue-500 hover:bg-red-500");
  });
  test("falsy inputs are dropped", () => {
    expect(cn("p-4", false, null, undefined, "m-2")).toBe("p-4 m-2");
  });
  test("REGRESSION: a minted name defeats the merge", () => {
    expect(cn("p-gutter", "p-4")).toBe("p-gutter p-4"); // both survive — override lost
  });
});
