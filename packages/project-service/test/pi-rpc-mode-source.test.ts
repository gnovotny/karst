// `src/pi-rpc-mode.js` is a copy of four files of the pinned Pi with its process bindings made
// parameters (its header lists the changes). A Pi bump that changes any of them fails here, so the
// copy is compared with Pi's new files before the bump lands; then record the new digests.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { PINNED_PI_VERSION } from "../src/agent-provider-capabilities.js";

/** SHA-256 of each copied Pi file, as Pi `COPIED_FROM_PI_VERSION` ships it. */
const COPIED_FROM_PI_VERSION = "1.7.0";
const COPIED_FILES: Readonly<Record<string, string>> = {
  "modes/rpc/rpc-mode.js": "ac22c3fc51f351427a575a703706bc72a191271d736fdd213c55a7e4ca50e20e",
  "modes/json-event.js": "5f3756470739fa4a1595feeaf1ce2dfd29e36a2cffd9e642f914fc23f540d606",
  "modes/rpc/jsonl.js": "c00e7bade41885f585ddc9bdb8cc3f2f2741f85cdfd2d65eb66ea0632a8e36df",
  "modes/interactive/theme/theme.js":
    "7bd38c95978644387b95cb864e7d4826a3f7e8e7ba0f7c3dc6917a54c5f55497",
};

it("pi-rpc-mode.js was copied from the pinned Pi's current files", async () => {
  const dist = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
  const changed: string[] = [];
  for (const [path, digest] of Object.entries(COPIED_FILES)) {
    const bytes = await readFile(join(dist, path));
    if (createHash("sha256").update(bytes).digest("hex") !== digest) changed.push(`dist/${path}`);
  }
  expect(
    { pinned: PINNED_PI_VERSION, changed },
    `Pi ${PINNED_PI_VERSION} changed files src/pi-rpc-mode.js copies from Pi ` +
      `${COPIED_FROM_PI_VERSION}: compare them with the copy, port the changes, then update ` +
      `COPIED_FROM_PI_VERSION, the digests here and the copy's header`,
  ).toEqual({ pinned: COPIED_FROM_PI_VERSION, changed: [] });
});
