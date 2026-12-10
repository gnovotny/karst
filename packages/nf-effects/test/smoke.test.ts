import { expect, test } from "vitest";

import { PACKAGE_NAME } from "../src/index";

test("@karst/nf-effects smoke", () => {
  expect(PACKAGE_NAME).toBe("@karst/nf-effects");
});
