import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ChildChannels } from "@karst/os";
import { expect, it } from "vitest";

import { runProjectServiceHostChild } from "../src/project-service-child.js";

const B3 = `b3:${"a".repeat(32)}`;
const TOKEN = "b".repeat(32);
const STORE = `opfs-ahp://.karst-pglite-${"c".repeat(32)}`;

function payload(storeName?: unknown): Record<string, unknown> {
  return {
    revision: 3,
    hostStaticIdentity: B3,
    runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
    token: TOKEN,
    host: "127.0.0.1",
    port: 3000,
    generation: 1,
    versionId: "version",
    manifestDigest: B3,
    productionHostBootEnvelope: {},
    artifactBase64: "eA==",
    runtimeManifest: {},
    pglite: {
      kind: "pglite-project",
      resourceManifestDigest: B3,
      socketPath: "127.0.0.1:3001",
      binding: {
        revision: 1,
        projectInstanceId: "local-app:fixture",
        incarnation: "1",
        token: TOKEN,
        manifestDigest: B3,
      },
      ...(storeName === undefined ? {} : { storeName }),
    },
  };
}

it("accepts the exact optional browser PGlite store in the host boot shape", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-pglite-host-shape-"));
  try {
    for (const [name, row, message] of [
      ["native", payload(), "child arguments differ from the boot envelope"],
      ["browser", payload(STORE), "child arguments differ from the boot envelope"],
      [
        "wrong-store",
        payload("opfs-ahp://.karst-pglite-wrong"),
        "project-service PGlite binding is invalid",
      ],
      [
        "extra-key",
        {
          ...payload(STORE),
          pglite: { ...(payload(STORE).pglite as object), alternateStore: STORE },
        },
        "project-service PGlite binding has an invalid shape",
      ],
    ] as const) {
      const file = join(root, `${name}.json`);
      await writeFile(file, JSON.stringify(row));
      // Deliberately wrong launch token stops immediately after envelope parsing. No child channels,
      // database or application are opened; reaching the argument mismatch proves shape acceptance.
      await expect(
        runProjectServiceHostChild(
          [
            "--project-service-child",
            file,
            join(root, "process.json"),
            "wrong-token",
            B3,
            "version",
            "1",
          ],
          { channels: {} as ChildChannels },
        ),
      ).rejects.toThrow(message);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
