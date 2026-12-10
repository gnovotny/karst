// packages/os/vitest.config.ts
import { defineConfig } from "vitest/config";
import { sharedTest } from "../../vitest.shared";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    ...sharedTest,
  },
});
