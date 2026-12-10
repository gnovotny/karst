import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  nodeProjectRootFileSystem,
  validateProjectRoot,
  type ValidatedProjectRoot,
} from "../src/index.js";
import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";

/** Shared by the history-sourced opening test files (default and slow lane). */
const roots: string[] = [];

export async function removeHistorySourcedRoots(): Promise<void> {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

export function trackHistorySourcedRoot(root: string): void {
  roots.push(root);
}

export async function historySourcedProject(
  nativeFilesystem: boolean | undefined,
): Promise<ValidatedProjectRoot> {
  const root = await mkdtemp(join(tmpdir(), "karst-history-sourced-"));
  roots.push(root);
  // The empty starter's routing, which its opening and its folder copy are compiled under.
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      ...(nativeFilesystem === undefined ? {} : { authoring: { nativeFilesystem } }),
      routing: readStarter("empty", CHECKOUT_STARTERS).routing,
      agent: { protocols: ["patch"] },
    })}\n`,
  );
  return validateProjectRoot(root, nodeProjectRootFileSystem);
}

export function historySourcedHistoryRoot(selected: ValidatedProjectRoot): string {
  return join(selected.karstDirectory, "state", "accepted-history");
}

export function historySourcedOpeningPath(selected: ValidatedProjectRoot): string {
  return join(selected.karstDirectory, "opening.json");
}

/** The exact bytes `karst create --no-native-filesystem` writes. */
export async function writeHistorySourcedOpening(
  selected: ValidatedProjectRoot,
  starter: string,
): Promise<void> {
  await mkdir(selected.karstDirectory, { recursive: true });
  await writeFile(
    historySourcedOpeningPath(selected),
    starterOpeningText(readStarter(starter, CHECKOUT_STARTERS)),
  );
}
