/** Boot DDL starts with the Karst namespace, then the package-owned riders that need it. */
import { describe, expect, it } from "vitest";

import { INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import { applyBootDdl, KARST_NAMESPACE_DDL } from "../src/main.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import { SIGNING_KEY_DDL } from "../src/storage/signing-key.js";

describe("applyBootDdl", () => {
  it("issues the namespace then package-owned DDL riders in order", async () => {
    const seen: string[] = [];
    await applyBootDdl({
      query: async (sql: string) => {
        seen.push(sql);
        return {};
      },
    });
    expect(seen).toEqual([
      KARST_NAMESPACE_DDL,
      SIGNING_KEY_DDL,
      STORAGE_DDL,
      INVOCATION_JOURNAL_DDL,
    ]);
  });
});
