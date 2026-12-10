import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";

import { loadFrozenProjectRuntimeInputs } from "../src/publication-frozen.js";
import { TEST_INSTALLED_RUNTIME_AUTHORITY } from "./project-dependencies-fixture.js";

describe("frozen runtime inputs", () => {
  // The library module's claimed hash and base64 text are not checked again: the manifest digest
  // of its file covers its bytes, so a changed module byte or file byte is refused there.
  test("binds each frozen file to its manifest digest and refuses a changed byte", async () => {
    const { library } = await loadFrozenProjectRuntimeInputs(TEST_INSTALLED_RUNTIME_AUTHORITY);
    expect(hashCanonicalId("b3:", library.bytes)).toBe(library.hash);

    const changes: Record<string, (path: string) => void> = {
      "client-library.json": (path) => {
        const record = JSON.parse(readFileSync(path, "utf8")) as { bytesBase64: string };
        const bytes = Buffer.from(record.bytesBase64, "base64");
        bytes[0] = bytes[0]! ^ 1;
        writeFileSync(path, JSON.stringify({ ...record, bytesBase64: bytes.toString("base64") }));
      },
      "shell.js": (path) => {
        const bytes = readFileSync(path);
        bytes[0] = bytes[0]! ^ 1;
        writeFileSync(path, bytes);
      },
    };
    for (const [name, change] of Object.entries(changes)) {
      const root = mkdtempSync(join(tmpdir(), "karst-frozen-"));
      try {
        cpSync(join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "frozen"), join(root, "frozen"), {
          recursive: true,
        });
        change(join(root, "frozen", name));
        const refused = await loadFrozenProjectRuntimeInputs({
          ...TEST_INSTALLED_RUNTIME_AUTHORITY,
          packageRoot: root,
        }).then(
          () => undefined,
          (error: unknown) => error as Error,
        );
        expect(refused?.message).toMatch(/accepted-frozen-input-invalid/);
        expect((refused?.cause as Error | undefined)?.message).toBe(
          `frozen ${name} content does not match its manifest`,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
