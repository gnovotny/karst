import { randomToken } from "@karst/crypto";
import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

import type { LocatedProjectRoot } from "./project-root.js";

import { DEFAULT_AGENT_PROVIDER_HARNESS } from "./agent-provider-capabilities.js";
import {
  ProviderCommandError,
  resolveProviderSelection,
  type ProviderSelectionDefaults,
  type ResolvedProviderSelection,
} from "./agent-provider-command.js";

const PREFERENCES_FORMAT = 1 as const;
const PREFERENCES_MAX_BYTES = 4_096;

/**
 * A saved launch preference. Without `model`, a Pi launch takes the observed default
 * (`defaultPiSelection`) each time, so a defaulted model is never pinned.
 */
export interface RememberedProviderSelection {
  readonly harness: ResolvedProviderSelection["harness"];
  readonly model?: string;
  readonly reasoning: string;
}

export interface AgentProviderPreferencesStore {
  read(project: LocatedProjectRoot): Promise<RememberedProviderSelection | null>;
  replace(project: LocatedProjectRoot, selection: RememberedProviderSelection): Promise<void>;
}

/** Where one project's launch preference lives: a real directory and the file inside it. */
export interface AgentProviderPreferencesLocation {
  readonly directory: string;
  readonly path: string;
  /**
   * The directory is in Edge's in-memory namespace (the browser runtime), whose directory fsync
   * fails with EISDIR after the rename has landed. The file bytes are synced before the rename.
   */
  readonly browserDirectory?: boolean;
}

/** Local projects: `.karst/state/agent-provider.json`. */
function projectPreferencesLocation(project: LocatedProjectRoot): AgentProviderPreferencesLocation {
  const directory = join(project.karstDirectory, "state");
  return { directory, path: join(directory, "agent-provider.json") };
}

function exactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function ownPreferences(value: unknown): RememberedProviderSelection {
  if (
    !(
      exactKeys(value, ["format", "harness", "model", "reasoning"]) ||
      exactKeys(value, ["format", "harness", "reasoning"])
    ) ||
    value.format !== PREFERENCES_FORMAT
  ) {
    throw new ProviderCommandError(
      "invalid-provider-setting",
      "saved agent provider preferences are malformed or unsupported",
    );
  }
  // The resolver checks every field; a file without a model has only harness and reasoning to check.
  const resolved = resolveProviderSelection({
    harness: value.harness,
    model: "model" in value ? value.model : "unsaved",
    reasoning: value.reasoning,
  });
  return "model" in value
    ? resolved
    : Object.freeze({ harness: resolved.harness, reasoning: resolved.reasoning });
}

function serialized(selection: RememberedProviderSelection): string {
  return `${JSON.stringify({
    format: PREFERENCES_FORMAT,
    harness: selection.harness,
    ...(selection.model === undefined ? {} : { model: selection.model }),
    reasoning: selection.reasoning,
  })}\n`;
}

async function requireRealDirectory(directory: string, label: string): Promise<string> {
  let stats;
  try {
    stats = await lstat(directory);
  } catch (error) {
    throw new ProviderCommandError(
      "invalid-provider-setting",
      `${label} is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new ProviderCommandError("invalid-provider-setting", `${label} must be a real directory`);
  }
  return directory;
}

/**
 * The file-backed launch preference. Local projects keep it in `.karst/state`; the browser
 * karstbox passes a location under its Pi profile directory.
 */
export function nodeAgentProviderPreferencesStore(
  locate?: (project: LocatedProjectRoot) => AgentProviderPreferencesLocation,
): AgentProviderPreferencesStore {
  const location = (project: LocatedProjectRoot) =>
    locate?.(project) ?? projectPreferencesLocation(project);
  const label = locate === undefined ? ".karst/state" : "the launch preference directory";
  return Object.freeze({
    async read(project: LocatedProjectRoot) {
      const { directory, path } = location(project);
      await requireRealDirectory(directory, label);
      let stats;
      try {
        stats = await lstat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      if (!stats.isFile() || stats.isSymbolicLink()) {
        throw new ProviderCommandError(
          "invalid-provider-setting",
          "saved agent provider preferences must be a regular file",
        );
      }
      const source = await readFile(path, "utf8");
      if (
        Buffer.byteLength(source, "utf8") > PREFERENCES_MAX_BYTES ||
        !source.endsWith("\n") ||
        source.slice(0, -1).includes("\n")
      ) {
        throw new ProviderCommandError(
          "invalid-provider-setting",
          "saved agent provider preferences have invalid framing",
        );
      }
      try {
        return ownPreferences(JSON.parse(source));
      } catch (error) {
        if (error instanceof ProviderCommandError) throw error;
        throw new ProviderCommandError(
          "invalid-provider-setting",
          "saved agent provider preferences are not valid JSON",
        );
      }
    },
    async replace(project: LocatedProjectRoot, selection: RememberedProviderSelection) {
      const { directory, path, browserDirectory = false } = location(project);
      const stateDirectory = await requireRealDirectory(directory, label);
      const temporary = `${path}.${randomToken(8, "hex")}.tmp`;
      const file = await open(temporary, "wx", 0o600);
      let closed = false;
      let renamed = false;
      try {
        await file.writeFile(serialized(selection), "utf8");
        await file.sync();
        await file.close();
        closed = true;
        await rename(temporary, path);
        renamed = true;
        const directory = await open(stateDirectory, "r");
        try {
          await directory.sync();
        } catch (error) {
          if (!browserDirectory || (error as NodeJS.ErrnoException).code !== "EISDIR") throw error;
        } finally {
          await directory.close();
        }
      } finally {
        if (!closed) await file.close().catch(() => undefined);
        if (!renamed) await unlink(temporary).catch(() => undefined);
      }
    },
  });
}

/** `piDefaults` fills a Pi selection that neither `input` nor `remembered` names. */
export function rememberedProviderSelection(
  input: {
    readonly harness?: unknown;
    readonly model?: unknown;
    readonly reasoning?: unknown;
  },
  remembered: RememberedProviderSelection | null,
  piDefaults?: ProviderSelectionDefaults,
): ResolvedProviderSelection {
  const harness = input.harness ?? remembered?.harness;
  const sameHarness = remembered !== null && harness === remembered.harness;
  return resolveProviderSelection(
    {
      harness,
      model: input.model ?? (sameHarness ? remembered.model : undefined),
      reasoning: input.reasoning ?? (sameHarness ? remembered.reasoning : undefined),
    },
    piDefaults,
  );
}

/** Whether `rememberedProviderSelection` would need Pi's defaults for this input. */
export function needsPiDefaults(
  input: { readonly harness?: unknown; readonly model?: unknown },
  remembered: RememberedProviderSelection | null,
): boolean {
  const harness = input.harness ?? remembered?.harness ?? DEFAULT_AGENT_PROVIDER_HARNESS;
  return (
    harness === "pi" &&
    input.model == null &&
    (remembered?.harness !== "pi" || remembered.model === undefined)
  );
}

/** What a launch saves: a defaulted Pi model is left out, so the next launch takes the newest. */
export function savedProviderSelection(
  selection: ResolvedProviderSelection,
  defaulted: boolean,
): RememberedProviderSelection {
  return defaulted
    ? Object.freeze({ harness: selection.harness, reasoning: selection.reasoning })
    : selection;
}

export function sameProviderSelection(
  left: RememberedProviderSelection | null,
  right: RememberedProviderSelection,
): boolean {
  return (
    left !== null &&
    left.harness === right.harness &&
    left.model === right.model &&
    left.reasoning === right.reasoning
  );
}
