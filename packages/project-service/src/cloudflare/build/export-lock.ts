import { parseLockfile, type Lockfile, type LockfileFiles } from "@karst/dependencies/lockfile";

import { buildFault } from "./refusal.js";

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml"] as const;

/** The export's lockfile; the build reads no other. */
export function exportLock(tree: ReadonlyMap<string, Uint8Array>): Lockfile {
  const files: { -readonly [name in keyof LockfileFiles]: Uint8Array } = {};
  for (const name of LOCKFILES) {
    const bytes = tree.get(name);
    if (bytes !== undefined) files[name] = bytes;
  }
  const lock = parseLockfile(files);
  if (lock === null)
    throw buildFault("cloudflare-build", "the export holds no lockfile the build reads");
  return lock;
}
