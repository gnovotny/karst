// The `<karst-attachments>` block the host appends to a message bound for Pi when the message
// carried images or text files. The host writes it; the host strips it before the classifier reads
// user messages; the panel splits it off the user's bubble. One format serves all three, so it
// lives here beside the other two host blocks (`page-context-block.ts`, `classifier-context-block.ts`).
//
//     <message as typed>
//
//     <karst-attachments>
//     <note>
//     - image 1 image/png 512x512 id 3f9a0c21b7d4
//     - file id 8e1d44a0c2f9 1234 bytes /attachments/8e1d44a0c2f9/notes.md
//     </karst-attachments>
//
// An image line comes first per image, in the order of the message's image blocks; its size is
// read from the image's header and left out when the header does not give one. A file line puts
// the id and size before the path, and the name last, so a name holding spaces cannot change which
// words are the id. A name is one line with host tags neutralised, so the block's own tags are the
// only ones. A file's text is never in the block: it is kept beside the conversation in a
// `karst-attachments` entry.

import { neutralHostTags } from "./page-context-block";

const BLOCK_OPEN = "<karst-attachments>";
const BLOCK_CLOSE = "</karst-attachments>";
const BLOCK_NOTE =
  "The user attached these with this message. The images follow this list, in this order. " +
  "To read a file, run `cat <path>` in bash. To save one into the project, call attachment_save with its id.";
/** Where a file attachment is read in Karst's `bash`: `/attachments/<id>/<name>`. */
export const ATTACHMENTS_MOUNT = "/attachments";

/** An image as the block lists it: its place among the message's images is its index. */
export interface ListedImageV1 {
  readonly id: string;
  readonly mimeType: string;
  /** From the image's header; absent when the header gives none. */
  readonly width?: number;
  readonly height?: number;
}

/** A file as the block lists it: `bytes` is the UTF-8 length of its text. */
export interface ListedFileV1 {
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
}

export interface AttachmentListingV1 {
  readonly images: readonly ListedImageV1[];
  readonly files: readonly ListedFileV1[];
}

/**
 * A name as the block writes it: one line, host tags neutralised. Every control character (U+0085
 * among them) and the Unicode line and paragraph separators become a space, since a reader may
 * break a line at any of them.
 */
export function listedFileName(name: string): string {
  return neutralHostTags(name.replace(/[\p{Cc}\u2028\u2029]+/gu, " "));
}

/** A file's path in Karst's `bash`, by its listed name. */
export function attachmentPath(file: Pick<ListedFileV1, "id" | "name">): string {
  return `${ATTACHMENTS_MOUNT}/${file.id}/${listedFileName(file.name)}`;
}

/** The delimited block: the note, then a line per image, then a line per file. */
export function attachmentsBlock(listing: AttachmentListingV1): string {
  return [
    BLOCK_OPEN,
    BLOCK_NOTE,
    ...listing.images.map(
      (image, index) =>
        `- image ${String(index + 1)} ${image.mimeType}` +
        (image.width === undefined || image.height === undefined
          ? ""
          : ` ${String(image.width)}x${String(image.height)}`) +
        ` id ${image.id}`,
    ),
    ...listing.files.map(
      (file) => `- file id ${file.id} ${String(file.bytes)} bytes ${attachmentPath(file)}`,
    ),
    BLOCK_CLOSE,
  ].join("\n");
}

/** The message Pi receives: the text with its other host blocks, then the attachments block. */
export function appendAttachmentsBlock(message: string, block: string): string {
  return `${message}\n\n${block}`;
}

/**
 * The text before an attachments block the host appended at the end of `text`, and the block's
 * lines; undefined when `text` does not end with one (a block without the host's note is the
 * user's and stays part of the message).
 */
export function peelAttachmentsBlock(
  text: string,
): { readonly message: string; readonly lines: readonly string[] } | undefined {
  const at = text.lastIndexOf(`\n\n${BLOCK_OPEN}\n`);
  if (at < 0 || !text.endsWith(`\n${BLOCK_CLOSE}`)) return undefined;
  const lines = text
    .slice(at + BLOCK_OPEN.length + 3, text.length - BLOCK_CLOSE.length - 1)
    .split("\n");
  if (lines[0] !== BLOCK_NOTE) return undefined;
  return { message: text.slice(0, at), lines: lines.slice(1) };
}

const IMAGE_LINE = /^- image ([1-9]\d*) (image\/(?:png|jpeg))(?: (\d+)x(\d+))? id (\S+)$/u;
const FILE_LINE = /^- file id (\S+) (\d+) bytes (.+)$/u;

/** The listing a block's lines state; undefined when a line is not one the host writes. */
export function readAttachmentLines(lines: readonly string[]): AttachmentListingV1 | undefined {
  const images: ListedImageV1[] = [];
  const files: ListedFileV1[] = [];
  for (const line of lines) {
    const image = IMAGE_LINE.exec(line);
    if (image !== null) {
      if (Number(image[1]) !== images.length + 1 || files.length > 0) return undefined;
      images.push({
        id: image[5]!,
        mimeType: image[2]!,
        ...(image[3] === undefined ? {} : { width: Number(image[3]), height: Number(image[4]) }),
      });
      continue;
    }
    const file = FILE_LINE.exec(line);
    if (file === null) return undefined;
    const id = file[1]!;
    const path = file[3]!;
    const prefix = `${ATTACHMENTS_MOUNT}/${id}/`;
    if (!path.startsWith(prefix) || path.length === prefix.length) return undefined;
    files.push({ id, bytes: Number(file[2]), name: path.slice(prefix.length) });
  }
  return { images, files };
}

/** Pi's line after a message whose image it dropped or changed (`processImage`, Pi 1.7.0). */
const IMAGE_HINT = /^\[Image\b[^\n]*\]$/u;

/**
 * The text before the trailing run of Pi's image hint lines (`[Image omitted: ...]`), which Pi
 * appends after the whole message, host blocks included, when it drops an image it cannot decode;
 * the text unchanged when it ends with none.
 */
export function peelImageHints(text: string): {
  readonly message: string;
  readonly hints: readonly string[];
} {
  const at = text.lastIndexOf("\n\n");
  if (at < 0) return { message: text, hints: [] };
  const hints = text.slice(at + 2).split("\n");
  if (!hints.every((line) => IMAGE_HINT.test(line))) return { message: text, hints: [] };
  return { message: text.slice(0, at), hints };
}

/**
 * Which image block of a message an attachment id names: its index among the message's image
 * blocks. A listed image and an image block are matched by order, and only when the message holds
 * as many image blocks as the block lists: Pi drops an image it cannot decode, after which the
 * order no longer says which bytes are which. `count-mismatch` then, for every image id of that
 * message, rather than an index that could name another image's bytes; undefined when the
 * listing names no image with `id`.
 */
export function listedImageIndex(
  listing: AttachmentListingV1,
  imageBlocks: number,
  id: string,
): number | "count-mismatch" | undefined {
  const index = listing.images.findIndex((image) => image.id === id);
  if (index < 0) return undefined;
  return imageBlocks === listing.images.length ? index : "count-mismatch";
}

/**
 * An image's width and height from its header: a PNG's `IHDR`, a JPEG's first start-of-frame
 * marker. Undefined when the bytes do not hold one.
 */
export function imageHeaderSize(
  mimeType: string,
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mimeType === "image/png") {
    // Signature (8), IHDR length (4) and type (4), then width and height.
    if (bytes.length < 24 || String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR")
      return undefined;
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (mimeType !== "image/jpeg") return undefined;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Markers without a length: TEM and restart markers.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = view.getUint16(at + 2);
    if (length < 2) return undefined;
    // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > bytes.length) return undefined;
      const height = view.getUint16(at + 5);
      const width = view.getUint16(at + 7);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    // Start of scan: the frame header was not before it.
    if (marker === 0xda) return undefined;
    at += 2 + length;
  }
  return undefined;
}
