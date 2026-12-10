/** Which imports the gate treats as foreign code, and what the open tier grants it. */
import type { ImportBinding } from "@karst/nf-transform";
import { describe, expect, it } from "vitest";

import { foreignImportsOf, OPEN_TIER_GRANTS } from "../src/foreign-imports";

const binding = (specifier: string, imported: string, local: string): ImportBinding => ({
  specifier,
  imported,
  local,
});

describe("foreign-import seams", () => {
  it("keeps only imports that the NF resolver cannot name as project paths", () => {
    expect(
      foreignImportsOf(
        "app/main.tsx",
        [
          binding("./lib", "helper", "helper"),
          binding("../shared/up", "up", "up"),
          binding("@kobalte/core", "Dialog", "Dialog"),
          binding("tailwind-merge", "twMerge", "cn"),
        ],
        new Set(["app/main.tsx", "app/lib.ts", "shared/up.ts"]),
      ),
    ).toEqual([
      { local: "Dialog", imported: "Dialog", specifier: "@kobalte/core" },
      { local: "cn", imported: "twMerge", specifier: "tailwind-merge" },
    ]);
  });

  it("does not treat reserved capability modules as foreign code", () => {
    expect(
      foreignImportsOf(
        "app/main.tsx",
        [
          binding("karst/db", "DB", "DB"),
          binding("karst/storage", "Storage", "Store"),
          binding("tailwind-merge", "twMerge", "cn"),
        ],
        new Set(["app/main.tsx"]),
      ),
    ).toEqual([{ local: "cn", imported: "twMerge", specifier: "tailwind-merge" }]);
  });

  it("keeps the open-tier grant roster frozen and explicit", () => {
    expect(OPEN_TIER_GRANTS).toEqual([{ grant: "*" }]);
    expect(Object.isFrozen(OPEN_TIER_GRANTS)).toBe(true);
  });
});
