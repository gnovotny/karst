/**
 * Fail-closed by grammar and source-derived authority recognition.
 * These tests exercise normalization and derivation directly;
 * the retired Session submit path is not part of this contract.
 */
import type { NormalizeError } from "@karst/nf-transform/proto";
import { describe, expect, test } from "vitest";

import { derive } from "../src/module";
import { ELEMENT_GROUPS } from "../../nf-transform/test/fixtures/groups";

const rejectDerive = async (source: string, code: NormalizeError["code"]): Promise<void> => {
  const error = await derive(source).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toMatchObject({ code });
};

describe("authority and expression smuggling are fail-closed", () => {
  test("a module-level element root remains a valid source shape", async () => {
    const graphRoot = ELEMENT_GROUPS.find((group) => group.name === "element-single-root")
      ?.variants[0];
    if (!graphRoot) throw new Error("graph element-single-root fixture is missing");
    await derive(graphRoot);
  });

  test("a server function-body element is rejected before derivation", async () => {
    await rejectDerive(
      'async function sneaky() { "use server"; const nested = <Stack />; return nested; }',
      "KST_JSX_IN_SERVER_CODE",
    );
  });
});
