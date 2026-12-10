// Karst fork: `setContextHook` (README "Recorded change set", context.ts row). While a hook is set,
// a read records its context id on the reading owner; each new record reports the key it provides,
// so a nested provider of an equal value is told apart from an inherited one.
import { afterEach, describe, expect, it } from "vitest";
import {
  createContext,
  createOwner,
  createRoot,
  getContext,
  getOwner,
  runWithOwner,
  setContext,
  setContextHook,
} from "../signals/src/index.js";

afterEach(() => setContextHook(null));

describe("setContextHook", () => {
  it("records each read's context on its owner and reports each provider's record and key", () => {
    const Theme = createContext("light");
    const Size = createContext("small");
    const provided: [object, symbol | string][] = [];
    setContextHook({ provided: (record, key) => provided.push([record, key]) });
    createRoot(() => {
      const outer = createOwner();
      runWithOwner(outer, () => setContext(Theme, "dark"));
      const inner = runWithOwner(outer, () => createOwner())!;
      runWithOwner(inner, () => setContext(Theme, "dark"));
      expect(runWithOwner(inner, () => getContext(Theme))).toBe("dark");
      expect(inner._contextReads).toBe(Theme.id);
      expect(outer._contextReads).toBeUndefined();
      // A repeat read keeps one id; a second context makes a list.
      runWithOwner(inner, () => [getContext(Theme), getContext(Size), getContext(Size)]);
      expect(inner._contextReads).toEqual([Theme.id, Size.id]);
      // Both records provide the context, although the inner one holds the inherited value.
      expect(provided).toEqual([
        [outer._context, Theme.id],
        [inner._context, Theme.id],
      ]);
    });
  });

  it("records a read of the default, and nothing while no hook is set", () => {
    const Theme = createContext("light");
    createRoot(() => {
      expect(getContext(Theme)).toBe("light");
      expect(getOwner()!._contextReads).toBeUndefined();
      setContextHook({ provided: () => {} });
      expect(getContext(Theme)).toBe("light");
      expect(getOwner()!._contextReads).toBe(Theme.id);
    });
  });
});
