// Saving Settings' Appearance rows through the app stylesheet routes (`app-stylesheet-protocol.ts`).
// The text edits are `@karst/authoring-surface/app-stylesheet`'s, which app.update uses too
// (`docs/specs/styling.md#app-color-mode`).

import { AppStylesheetFormError } from "@karst/authoring-surface/app-stylesheet";

import type { AppStylesheetReplyV1 } from "../app-stylesheet-protocol";
import { settingsNote, type SettingsNote } from "./settings-note";
import type { AppStylesheetChannel } from "./app-stylesheet-channel";
import type { ApplicationReply } from "./application-channel";

/** What saving an app stylesheet edit came to: the sheet as the gate left it, or why not. */
export type AppStylesheetSaveV1 =
  | { readonly kind: "saved" | "unchanged"; readonly sheet: AppStylesheetReplyV1 }
  /** Why not: the gate's diagnostics, or a message. */
  | { readonly kind: "failed"; readonly problem: SettingsNote };

/** A reply that is no sheet, as the problem Settings shows. */
function failure(reply: Exclude<ApplicationReply<unknown>, { kind: "served" }>): SettingsNote {
  return reply.kind === "refused"
    ? settingsNote("", reply.diagnostics)
    : settingsNote(reply.kind === "unavailable" ? "Not available in this runtime." : reply.message);
}

/** The app stylesheet at the accepted head, or why it cannot be read. */
export async function readAppStylesheet(
  channel: AppStylesheetChannel,
): Promise<AppStylesheetReplyV1 | { readonly problem: SettingsNote }> {
  const read = await channel.stylesheet();
  return read.kind === "served" ? read.value : { problem: failure(read) };
}

/** Whether a write was refused only because the head moved past the basis it was read at. */
function staleOnly(reply: ApplicationReply<unknown>): boolean {
  return (
    reply.kind === "refused" &&
    reply.diagnostics.length > 0 &&
    reply.diagnostics.every((diagnostic) => diagnostic.code === "KST_SOURCE_TARGET_STALE")
  );
}

/**
 * Reads the app stylesheet at the accepted head, applies `edit` to its text and saves the result
 * as one revision titled `title`, at the basis it read. An edit that changes nothing saves nothing,
 * and one that throws `AppStylesheetFormError` fails with its message.
 * A stale refusal (another revision was accepted between the read and the write, e.g. an automatic
 * dependency change) rereads and applies `edit` at the new head once more, under a new request id
 * from `requestId`; `edit` runs on the text it reads, so the retry keeps the other revision's change.
 */
export async function saveAppStylesheet(
  channel: AppStylesheetChannel,
  edit: (text: string) => string,
  title: string,
  requestId: () => string,
): Promise<AppStylesheetSaveV1> {
  for (let attempt = 0; ; attempt++) {
    const sheet = await readAppStylesheet(channel);
    if ("problem" in sheet) return { kind: "failed", problem: sheet.problem };
    let text: string;
    try {
      text = edit(sheet.text);
    } catch (error) {
      // A sheet the shared rules cannot edit (an outweighing root rule, an unclosed comment).
      if (error instanceof AppStylesheetFormError)
        return { kind: "failed", problem: settingsNote(error.message) };
      throw error;
    }
    if (text === sheet.text) return { kind: "unchanged", sheet };
    const written = await channel.writeStylesheet({
      requestId: requestId(),
      basis: sheet.basis,
      path: sheet.path,
      text,
      title,
    });
    if (written.kind === "served")
      return { kind: written.value.outcome, sheet: { ...sheet, basis: written.value.basis, text } };
    if (attempt > 0 || !staleOnly(written)) return { kind: "failed", problem: failure(written) };
  }
}
