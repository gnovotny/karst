import { expect, test } from "vitest";

import { PACKAGE_NAME } from "../src/index";

test("@karst/authoring-surface smoke", () => {
  expect(PACKAGE_NAME).toBe("@karst/authoring-surface");
});
