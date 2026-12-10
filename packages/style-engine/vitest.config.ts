import { defineConfig } from "vitest/config";
import { sharedTest, offDefaultUnder } from "../../vitest.shared";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    ...sharedTest,
    // Adding to SLOW_TESTS without this exclude reschedules nothing: lint-test-gates only
    // proves the union, so a file left in both lanes still runs twice.
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/style-engine")],
  },
});
