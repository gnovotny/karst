import { createInterface } from "node:readline/promises";

import type { HelmSessionCatalogEntry } from "@karst/project-service";

export interface TerminalPiSessionChoice {
  readonly session: HelmSessionCatalogEntry;
  readonly inUse: boolean;
}

export class TerminalPiSessionSelectionError extends Error {
  constructor(
    readonly reason: "no-session" | "ambiguous" | "selection-unavailable",
    detail: string,
  ) {
    super(detail);
    this.name = "TerminalPiSessionSelectionError";
  }
}

/** The project's Helm chats are the only source of ids passed to --session-id. */
export function latestTerminalPiSession(
  sessions: readonly HelmSessionCatalogEntry[],
): HelmSessionCatalogEntry {
  if (sessions.length === 0) {
    throw new TerminalPiSessionSelectionError(
      "no-session",
      "there is no saved Pi conversation in this project",
    );
  }
  const ordered = [...sessions].sort(
    (left, right) => right.modified.localeCompare(left.modified) || left.id.localeCompare(right.id),
  );
  if (ordered.length > 1 && ordered[0]!.modified === ordered[1]!.modified) {
    throw new TerminalPiSessionSelectionError(
      "ambiguous",
      "the latest Pi conversation is ambiguous; choose one with --resume",
    );
  }
  return ordered[0]!;
}

/** Only terminal input chooses a row; no session id or path is accepted from the operator. */
export async function promptTerminalPiSession(
  choices: readonly TerminalPiSessionChoice[],
  out: (line: string) => void,
): Promise<string> {
  if (choices.length === 0) {
    throw new TerminalPiSessionSelectionError(
      "no-session",
      "there is no saved Pi conversation in this project",
    );
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new TerminalPiSessionSelectionError(
      "selection-unavailable",
      "--resume needs an interactive terminal",
    );
  }
  choices.forEach(({ session, inUse }, index) => {
    const title = session.name ?? (session.preview || session.id);
    out(`${index + 1}. ${title.slice(0, 80)}${inUse ? " [in use]" : ""}`);
  });
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let answer: string;
  try {
    answer = await prompt.question("Resume conversation number: ");
  } finally {
    prompt.close();
  }
  const index = Number(answer.trim()) - 1;
  if (!Number.isSafeInteger(index) || index < 0 || index >= choices.length) {
    throw new TerminalPiSessionSelectionError(
      "selection-unavailable",
      "no Pi conversation was selected",
    );
  }
  return choices[index]!.session.id;
}
