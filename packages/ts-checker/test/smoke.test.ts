import { expect, test } from "vitest";

import { PACKAGE_NAME } from "../src/index";

test("@karst/ts-checker smoke", () => {
  expect(PACKAGE_NAME).toBe("@karst/ts-checker");
});
