import { defineConfig } from "vitest/config";
import { sharedTest, offDefaultUnder } from "../../vitest.shared";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    ...sharedTest,
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/browser-runtime")],
    passWithNoTests: true,
  },
});
