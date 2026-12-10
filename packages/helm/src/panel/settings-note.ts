/**
 * Every line Settings shows for an outcome: plain text,
 * diagnostics, or both. `NoteText` (`diagnostic-text.tsx`) renders it. A plain module, so the
 * section models that build notes load without the DOM.
 */
export interface DiagnosticLike {
  readonly code: string;
  readonly message: string;
}

/** `text`, then each diagnostic message first. Either part may be empty. */
export interface SettingsNote {
  readonly text: string;
  readonly diagnostics: readonly DiagnosticLike[];
}

export const settingsNote = (
  text: string,
  diagnostics: readonly DiagnosticLike[] = [],
): SettingsNote => ({ text, diagnostics });

/** One note holding each distinct text and diagnostic of `notes`, in order. */
export function mergeNotes(notes: readonly SettingsNote[]): SettingsNote {
  const texts = [...new Set(notes.map((note) => note.text).filter((text) => text !== ""))];
  const seen = new Set<string>();
  const diagnostics = notes
    .flatMap((note) => note.diagnostics)
    .filter((item) => {
      const key = `${item.code}\n${item.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return settingsNote(texts.join(" "), diagnostics);
}
