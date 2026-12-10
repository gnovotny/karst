// Program links in tool cards: a tool call that saved a program
// names it. Where a view provides `ProgramLinksContext` (the Helm panel opens the program's tool in
// its workspace), the row offers "Open tool"; without it the row names the program as plain text.

import { createContext } from "solid-js";

import type { HelmToolCall } from "./state";
import { mcpObjectOf } from "./tool-result";

/** Opens a saved program's tool; provided by the view that can show it. */
export interface ProgramLinks {
  open(programId: string): void;
}

/** Tool cards read this context; null (the default) renders saved programs as plain text. */
export const ProgramLinksContext = createContext<ProgramLinks | null>(null);

/** The program ID contract (`PROGRAM_ID_PATTERN`, `@karst/authoring-surface/program-id`). */
const PROGRAM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const PROGRAM_ID_MAX = 64;

function programIdOf(value: unknown): string {
  if (typeof value !== "string" || value.length > PROGRAM_ID_MAX || !PROGRAM_ID.test(value)) {
    throw new TypeError("programId is not a Program ID");
  }
  return value;
}

/** The tools whose saved result names a program a program link can open. */
export const PROGRAM_SAVE_TOOLS: ReadonlySet<string> = new Set([
  "apply_patch",
  "source_edit",
  "bash",
  "accept_draft",
  "set_program_profile",
  "recover_write",
  "application_write",
]);

export interface ProgramSave {
  readonly programId: string;
  readonly revisionId: `mpr1_b3:${string}`;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A standard tool's actual saved program basis. Refused, uncertain and project results do not
 * describe a saved program revision; creation is verified separately from current saved history.
 * An ephemeral program's save (a question's form) names none: it ends with its invocation, and
 * opening it afterwards fails KST_PROGRAM_ENDED.
 */
export function programSaveOf(part: HelmToolCall): ProgramSave | null {
  if (!PROGRAM_SAVE_TOOLS.has(part.toolName) || part.status !== "completed") return null;
  const details = record(record(part.result)?.details);
  if (details?.mcpTool !== part.toolName) return null;
  const result = record(details.result);
  if (result === null || result.isError === true || !Array.isArray(result.content)) return null;
  const outer = mcpObjectOf(result);
  const response =
    part.toolName === "recover_write" && outer?.outcome === "recovered"
      ? record(outer.result)
      : part.toolName === "bash"
        ? Array.isArray(outer?.rows) && outer.rows.length === 1
          ? record(record(outer.rows[0])?.edit)
          : null
        : outer;
  const target = record(response?.target),
    basis = record(response?.basis),
    savedBasis = record(response?.savedBasis),
    draft = record(response?.draft);
  if (
    response?.revision !== 1 ||
    response.status !== "saved" ||
    response.persistence === "ephemeral" ||
    target?.kind !== "program" ||
    Object.keys(target).length !== 2 ||
    savedBasis?.kind !== "program" ||
    savedBasis.intent !== "update" ||
    Object.keys(savedBasis).length !== 3 ||
    typeof savedBasis.head !== "string" ||
    !/^mpr1_b3:[0-9a-f]{32}$/u.test(savedBasis.head) ||
    basis?.kind !== "program" ||
    basis.intent !== "update" ||
    basis.head !== savedBasis.head ||
    draft?.dirty !== false ||
    draft.invalidated !== false ||
    !Number.isSafeInteger(draft.generation) ||
    (draft.generation as number) < 0 ||
    !Array.isArray(response.diagnostics)
  )
    return null;
  try {
    return Object.freeze({
      programId: programIdOf(target.programId),
      revisionId: savedBasis.head as `mpr1_b3:${string}`,
    });
  } catch {
    return null;
  }
}
