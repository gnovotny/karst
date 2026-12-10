import { expect, test } from "vitest";

import { PACKAGE_NAME } from "../src/index";

test("@karst/client-runtime smoke", async () => {
  expect(PACKAGE_NAME).toBe("@karst/client-runtime");
});
