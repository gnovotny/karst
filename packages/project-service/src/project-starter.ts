/**
 * The starter a project records, read from its `.karst/starter.json` or `.karst/opening.json`.
 * Serving reads the starter's title from here, so this module imports no authoring code.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseStarterManifest,
  parseStarterRecord,
  PROJECT_OPENING_SCHEMA,
  STARTER_NAME,
  STARTER_RECORD_PATH,
  starterPlaceholders,
  starterPlaceholdersOf,
  startersDirectory,
  type StarterFile,
} from "@karst/catalog/starters";
import type { ValidatedProjectRoot } from "./project-root.js";

/** `karst create` writes a history-sourced project's opening here, in `.karst/`; karstbox too. */
export const OPENING_FILE = "opening.json";

/**
 * The placeholder files of the starter the project records, path to the starter's text: a page
 * fill at the URL of one still byte-identical to it replaces it. None without a starter
 * (`projectStarter`).
 */
export function recordedStarterPlaceholders(
  project: Pick<ValidatedProjectRoot, "root">,
): ReadonlyMap<string, string> {
  return projectStarter(project)?.placeholders() ?? new Map();
}

/** The starter a project records (`projectStarter`), its name and its placeholder files. */
interface ProjectStarter {
  readonly name: string;
  readonly placeholders: () => ReadonlyMap<string, string>;
}

/**
 * The starter the project records: its `.karst/starter.json` (`parseStarterRecord`, which
 * `karst create` and `pnpm spawn --source` write), placeholders from this release's starter;
 * without that file, its `.karst/opening.json` (`openingStarter`; karstbox writes the opening and
 * no record), placeholders from the opening's files. Null for an invalid record, and with neither
 * file.
 */
function projectStarter(project: Pick<ValidatedProjectRoot, "root">): ProjectStarter | null {
  let text: string;
  try {
    text = readFileSync(join(project.root, STARTER_RECORD_PATH), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? openingStarter(project) : null;
  }
  let name: string;
  try {
    name = parseStarterRecord(text).starter;
  } catch {
    return null;
  }
  return { name, placeholders: () => starterPlaceholders(name, startersDirectory()) };
}

/**
 * The starter of the project's `.karst/opening.json`: its `starter` and its `files`, the only keys
 * read, so the opening's other checks stay `readProjectOpening`'s. Null when the file is absent,
 * not JSON, of another schema, or either key is malformed.
 */
function openingStarter(project: Pick<ValidatedProjectRoot, "root">): ProjectStarter | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(project.root, ".karst", OPENING_FILE), "utf8"));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { schema, starter, files } = value as Record<string, unknown>;
  if (
    schema !== PROJECT_OPENING_SCHEMA ||
    typeof starter !== "string" ||
    !STARTER_NAME.test(starter) ||
    !Array.isArray(files) ||
    !files.every(
      (file: unknown) =>
        typeof file === "object" &&
        file !== null &&
        typeof (file as StarterFile).path === "string" &&
        typeof (file as StarterFile).content === "string",
    )
  )
    return null;
  return { name: starter, placeholders: () => starterPlaceholdersOf(starter, files) };
}

/**
 * Browser history status `untouchedStarter`: the recorded starter's name (`projectStarter`: its
 * record, else its opening) while no revision since
 * the opening changed its content (`openingContentKept`: only library swaps and upgrade or
 * configuration successors followed it), else null. Reset rewrites the record only while the
 * service is closed, so the record is read once per run, on the first read while the content is
 * the opening's.
 */
export function untouchedStarterReader(
  project: Pick<ValidatedProjectRoot, "root">,
  history: { openingContentKept(): boolean },
): () => string | null {
  // Undefined until read; no starter (null) is not read again.
  let starter: string | null | undefined;
  return () => {
    if (!history.openingContentKept()) return null;
    if (starter === undefined) starter = projectStarter(project)?.name ?? null;
    return starter;
  };
}

/**
 * The recorded starter (`projectStarter`) of a project that has never opened: it holds no accepted
 * history file yet, so its first opening is fresh and its content is the starter's. Null once a
 * history file exists, and without a recorded starter.
 */
export function unopenedStarter(
  project: Pick<ValidatedProjectRoot, "root" | "karstDirectory">,
): string | null {
  if (existsSync(join(project.karstDirectory, "state", "accepted-history", "history.sqlite")))
    return null;
  return projectStarter(project)?.name ?? null;
}

/**
 * The title of the starter the project records (`projectStarter`), for Settings' Reset row: this
 * release's `starter.json` title for it, else its name; null without a recorded starter. Read once
 * per run: Reset rewrites the record only while the service is closed.
 */
export function recordedStarterTitleReader(
  project: Pick<ValidatedProjectRoot, "root">,
): () => string | null {
  let title: string | null | undefined;
  return () => {
    if (title !== undefined) return title;
    const name = projectStarter(project)?.name ?? null;
    if (name === null) return (title = null);
    try {
      const manifest = JSON.parse(
        readFileSync(join(startersDirectory(), name, "starter.json"), "utf8"),
      ) as unknown;
      title = parseStarterManifest(manifest).title ?? name;
    } catch {
      title = name;
    }
    return title;
  };
}
