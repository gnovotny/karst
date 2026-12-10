import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import type { RuntimePaths } from "../index.js";

export const nodeRuntimePaths: RuntimePaths = Object.freeze({
  homeDirectory: () => homedir(),
  scratchDirectory: (prefix: string) => mkdtempSync(join(tmpdir(), prefix)),
});
