// Reading a Helm conversation's attachments back from Pi's session file, which holds them as sent
// (`docs/specs/helm.md#transport`): images as image blocks of user messages, text files as
// `karst-attachments` custom entries. Karst keeps no second copy, so the panel's images, Retry's
// files, the `bash` `/attachments` mount and a save by attachment id all read here.
//
// An image is named two ways. The panel names it by its user message's Pi timestamp and the block's
// content index, which `HelmState` already holds:
//
//     GET /__karst/conversations/<id>/images/1764240000123/1
//       → the line holding `"timestamp":1764240000123`, a `role: "user"` message, content[1]
//
// The agent names it by the attachment id its message's `<karst-attachments>` block lists; the
// id's position among the listed images is its position among the message's image blocks, and
// only while the two counts agree (`listedImageIndex`). A file is named by its id alone.
//
// Each read parses only the lines that hold its needle (the timestamp or the id), never the whole
// file: a session file may hold 24 MiB of image base64. FILE · COMMENT
// (security-finding-triage): each read still reads the whole file once, so repeated calls cost
// CPU and I/O (`docs/specs/helm.md#limits`: a reload fetching 80 images of a 32 MB file takes
// 8 to 10 s, under its 30 s ceiling). No index until a number asks for one.
import { readdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";

import { listedImageIndex } from "@karst/chat/attachments-block";
import { readClassifierContextBlock } from "@karst/chat/classifier-context-block";
import { HELM_ATTACHMENT_ID_PATTERN } from "@karst/chat/protocol";

import { helmAttachmentUnreadable, type ProjectServiceDiagnosticError } from "./diagnostics.js";

/**
 * The custom session entry the page record writes for a message's text files (`{files: [{id,
 * name, text}]}`, the text as sent; `PI_ATTACHMENTS_CUSTOM_TYPE` in `pi-mcp-extension.ts`).
 */
const ATTACHMENTS_CUSTOM_TYPE = "karst-attachments";
/** A session header line is short; the first read covers it. */
const HEADER_READ_BYTES = 64 * 1024;

/**
 * What a read names: an image by its message's timestamp and content index, any attachment by id,
 * or only a file by id (the file route, which never reads a user message).
 */
export type ConversationAttachmentQuery =
  | { readonly kind: "image"; readonly timestamp: number; readonly index: number }
  | { readonly kind: "id" | "file"; readonly id: string };

/** An attachment as sent: an image's base64, or a file's name and text. */
export type ConversationAttachment =
  | { readonly kind: "image"; readonly mimeType: "image/png" | "image/jpeg"; readonly data: string }
  | { readonly kind: "file"; readonly id: string; readonly name: string; readonly text: string };

/**
 * A read's answer: the attachment; `missing` when nothing, or more than one different attachment,
 * answers the query (never a guess); or a coded refusal (KST_HELM_ATTACHMENT_UNREADABLE).
 */
export type ConversationAttachmentRead =
  | ConversationAttachment
  | { readonly kind: "missing" }
  | { readonly kind: "refused"; readonly diagnostic: ProjectServiceDiagnosticError };

const MISSING = Object.freeze({ kind: "missing" as const });

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const missingFile = (error: unknown): boolean =>
  record(error) && (error.code === "ENOENT" || error.code === "ENOTDIR");

/** The first line of `path`, or undefined when it has none within the first read. */
async function headerLine(path: string): Promise<string | undefined> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(HEADER_READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_READ_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const end = text.indexOf("\n");
    return end < 0 ? undefined : text.slice(0, end);
  } finally {
    await handle.close();
  }
}

/**
 * The session file of conversation `id` in the store `directory`, found by name and confirmed by
 * its header: Pi names a session file `<time>_<id>.jsonl`. Undefined when none is there (a chat
 * whose first exchange is not written yet included); KST_HELM_ATTACHMENT_UNREADABLE
 * `duplicate-session` when two files carry the id. It never lists the store through Pi, which
 * parses every session file whole.
 */
export async function conversationSessionFile(
  directory: string,
  id: string,
): Promise<string | ProjectServiceDiagnosticError | undefined> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (missingFile(error)) return undefined;
    throw error;
  }
  const found: string[] = [];
  for (const name of names) {
    if (name !== `${id}.jsonl` && !name.endsWith(`_${id}.jsonl`)) continue;
    const path = join(directory, name);
    let header: unknown;
    try {
      header = JSON.parse((await headerLine(path)) ?? "null");
    } catch {
      continue;
    }
    if (record(header) && header.type === "session" && header.id === id) found.push(path);
  }
  if (found.length > 1)
    return helmAttachmentUnreadable(
      "duplicate-session",
      `${String(found.length)} session files in the conversation store carry conversation ${id}`,
    );
  return found[0];
}

/** The text of `path`; undefined when the file is gone (Pi has not written it yet). */
async function sessionText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (missingFile(error)) return undefined;
    throw error;
  }
}

/**
 * The entries of `text` on lines holding `needle`, parsed; `boundary` additionally requires the
 * character after the needle not to continue it (a number's next digit). A line that does not
 * parse (one Pi is still appending) is skipped.
 */
function entriesHolding(text: string, needle: string, boundary?: RegExp): unknown[] {
  const starts = new Set<number>();
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    if (boundary?.test(text.charAt(at + needle.length)) === true) continue;
    starts.add(text.lastIndexOf("\n", at) + 1);
  }
  const entries: unknown[] = [];
  for (const start of starts) {
    const end = text.indexOf("\n", start);
    try {
      entries.push(JSON.parse(text.slice(start, end < 0 ? text.length : end)));
    } catch {
      // A partial last line.
    }
  }
  return entries;
}

/** The message of a `message` entry whose role is `user`; undefined for every other entry. */
function userMessage(entry: unknown): Record<string, unknown> | undefined {
  if (!record(entry) || entry.type !== "message" || !record(entry.message)) return undefined;
  return entry.message.role === "user" ? entry.message : undefined;
}

function imageOf(block: unknown): ConversationAttachment | undefined {
  if (!record(block) || block.type !== "image" || typeof block.data !== "string") return undefined;
  return block.mimeType === "image/png" || block.mimeType === "image/jpeg"
    ? { kind: "image", mimeType: block.mimeType, data: block.data }
    : undefined;
}

/** The files of one `karst-attachments` entry's data, in order; malformed ones left out. */
function filesOf(data: unknown): Extract<ConversationAttachment, { kind: "file" }>[] {
  if (!record(data) || !Array.isArray(data.files)) return [];
  return data.files.flatMap((file: unknown) =>
    record(file) &&
    typeof file.id === "string" &&
    HELM_ATTACHMENT_ID_PATTERN.test(file.id) &&
    typeof file.name === "string" &&
    typeof file.text === "string"
      ? [{ kind: "file" as const, id: file.id, name: file.name, text: file.text }]
      : [],
  );
}

function attachmentEntry(entry: unknown): entry is Record<string, unknown> {
  return record(entry) && entry.type === "custom" && entry.customType === ATTACHMENTS_CUSTOM_TYPE;
}

/** The one attachment of `found`, compared by content; `missing` for none or two different ones. */
function single(found: readonly ConversationAttachment[]): ConversationAttachmentRead {
  const distinct = new Map(found.map((one) => [JSON.stringify(one), one]));
  return distinct.size === 1 ? [...distinct.values()][0]! : MISSING;
}

/**
 * Reads one attachment from the session file `path` (see the module comment). An image by
 * timestamp is the image block at `index` of a user message with that Pi timestamp; a tool
 * result or an assistant message sharing the timestamp is not read, and two user messages with
 * different images there answer `missing`. An id names a file of a `karst-attachments` entry, or
 * an image its user message's block lists, KST_HELM_ATTACHMENT_UNREADABLE `count-mismatch` when
 * that message holds another number of image blocks than it lists. A `file` query reads only
 * `karst-attachments` entries, so an image id answers `missing`.
 */
export async function readSessionAttachment(
  path: string,
  query: ConversationAttachmentQuery,
): Promise<ConversationAttachmentRead> {
  const text = await sessionText(path);
  if (text === undefined) return MISSING;
  if (query.kind === "image") {
    const found: ConversationAttachment[] = [];
    for (const entry of entriesHolding(text, `"timestamp":${String(query.timestamp)}`, /[\d.]/u)) {
      const message = userMessage(entry);
      if (message?.timestamp !== query.timestamp || !Array.isArray(message.content)) continue;
      const image = imageOf(message.content[query.index]);
      if (image !== undefined) found.push(image);
    }
    return single(found);
  }
  if (!HELM_ATTACHMENT_ID_PATTERN.test(query.id)) return MISSING;
  const found: ConversationAttachment[] = [];
  for (const entry of entriesHolding(text, query.id)) {
    if (attachmentEntry(entry)) {
      found.push(...filesOf(entry.data).filter((file) => file.id === query.id));
      continue;
    }
    if (query.kind === "file") continue;
    const message = userMessage(entry);
    if (message === undefined || !Array.isArray(message.content)) continue;
    const content = message.content as unknown[];
    const typed = content
      .flatMap((block) =>
        record(block) && block.type === "text" && typeof block.text === "string"
          ? [block.text]
          : [],
      )
      .join("\n");
    const listing = readClassifierContextBlock(typed)?.attachments;
    if (listing === undefined || listing === null) continue;
    const images = content.filter((block) => record(block) && block.type === "image");
    const index = listedImageIndex(listing, images.length, query.id);
    if (index === undefined) continue;
    if (index === "count-mismatch")
      return {
        kind: "refused",
        diagnostic: helmAttachmentUnreadable(
          "count-mismatch",
          `the message listing image ${query.id} lists ${String(listing.images.length)} images and holds ${String(images.length)}: Pi dropped an image it could not decode, so its ids name no bytes`,
        ),
      };
    const image = imageOf(images[index]);
    if (image !== undefined) found.push(image);
  }
  return single(found);
}

/**
 * Every file the session file `path` keeps in `karst-attachments` entries, in file order, one per
 * id; empty when the file is not written yet.
 */
export async function sessionAttachmentFiles(
  path: string,
): Promise<readonly Extract<ConversationAttachment, { kind: "file" }>[]> {
  const text = await sessionText(path);
  if (text === undefined) return [];
  const files = new Map<string, Extract<ConversationAttachment, { kind: "file" }>>();
  for (const entry of entriesHolding(text, `"customType":"${ATTACHMENTS_CUSTOM_TYPE}"`)) {
    if (!attachmentEntry(entry)) continue;
    for (const file of filesOf(entry.data)) if (!files.has(file.id)) files.set(file.id, file);
  }
  return [...files.values()];
}
