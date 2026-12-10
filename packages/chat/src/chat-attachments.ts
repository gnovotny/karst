// Attachments for Helm's composer: images and UTF-8 text files, prepared in the browser before
// send.
//
// Ported from EmDash Build (https://github.com/emdash-cms/emdash-build, MIT, Copyright 2026
// Cloudflare, Inc.; license text in packages/helm/src/panel/emdash-upstream/LICENSE):
// `src/client/photo-attachments.ts` (`preparePhoto`, `MAX_PHOTOS`, `fitsPhotoBudget`) and
// `src/client/components/Composer.tsx` (`addPhotos`, `pastePhotos`), the latter moved out of the
// component into pure functions. Karst's changes:
// - Long edge 1568 px, not 1024: Anthropic's standard-tier long edge. Scaling uses the canvas's
//   high smoothing quality, so a downscaled screenshot's text stays legible.
// - PNG when the decoded image has a transparent pixel, so a logo keeps its transparency; JPEG at
//   quality 0.8 otherwise. JPEG is chosen only for an image with no transparent pixel, so
//   upstream's white fill under it is the identity and is not drawn.
// - Each image is bounded on its own, at 1,500,000 base64 characters; upstream bounded the
//   message's total (`fitsPhotoBudget`, 1.2 M characters). A PNG over it is drawn again smaller
//   from the bitmap until it fits, so a detailed logo is not refused; a JPEG over it refuses.
// - An encoder that does not answer with the asked format (a canvas too large, an unsupported
//   type) refuses, rather than send another format under the asked type.
// - The canvas is emptied after each image, so its pixels are freed before the next one.
// - Text files: any file that decodes as strict UTF-8 with no NUL byte, whatever its extension,
//   SVG included (it is text, and never drawn). Their text shares 128 KiB a message, counted as
//   JSON-encoded UTF-8 bytes, so escaping cannot push the command body over its bound. A file
//   over the budget is not read whole: its first 8 KiB say whether it is text at all.
// - Four attachments a message, images and files together, re-checked whenever attachments join
//   a draft (`fitAttachments`), so concurrent adds and a restored send need no serialising.
//   Upstream serialised adds instead.
// - A file that does not prepare is reported by name and reason, since a JPEG over the limit must
//   say why; upstream said only "Some photos couldn't be read."
// - The paste rule applies to every pasted file, not only images.
// - No session storage copy: unsent attachments live in page memory (`composer-store.ts`).
// - The wire shapes are Pi's image block and `{name, text}` (`protocol.ts`), not the AI SDK's
//   `FileUIPart`.
//
// Example: a person pastes a 2880x1800 screenshot and drops `notes.md`. `addAttachments` prepares
// both in order: the screenshot becomes a 1568x980 JPEG, `notes.md` its text. Send reads them
// through `attachmentsToSend`, which refuses while an add is still preparing.
//
// Type imports only: the browser test serves this file to Chrome with its types stripped. The
// limits equal `protocol.ts`'s (`chat-attachments.test.ts` checks).

import type { HelmFileAttachmentV1, HelmImageAttachmentV1 } from "./protocol";

/** Attachments a message, images and files together (upstream `MAX_PHOTOS`; `HELM_ATTACHMENTS_MAX`). */
export const MAX_ATTACHMENTS = 4;
/** Files one add tries, so a large drop of ones that do not attach is not read whole. */
const MAX_TRIED = 4 * MAX_ATTACHMENTS;
/** An image's long edge after scaling: Anthropic's standard-tier long edge. */
export const MAX_IMAGE_EDGE = 1568;
/** JPEG encoder quality. */
export const JPEG_QUALITY = 0.8;
/** Base64 characters an image, after encoding (`HELM_IMAGE_BASE64_MAX_CHARS`). */
export const MAX_IMAGE_BASE64_CHARS = 1_500_000;
/** UTF-8 bytes of `JSON.stringify(text)` that a message's files share (`HELM_FILES_MAX_BYTES`). */
export const MAX_FILE_TEXT_BYTES = 128 * 1024;
/** UTF-8 bytes in a file's name (`HELM_FILE_NAME_MAX_BYTES`). */
export const MAX_FILE_NAME_BYTES = 255;
/** How much of a file over the budget is read to tell text from binary. */
const SNIFF_BYTES = 8 * 1024;

/** A prepared image with what its thumbnail needs. */
export interface PreparedImage {
  readonly kind: "image";
  /** The source file's name, for the thumbnail's label. */
  readonly name: string;
  readonly image: HelmImageAttachmentV1;
  /** Size after scaling, as sent. */
  readonly width: number;
  readonly height: number;
}

/** A prepared text file with what its chip needs. */
export interface PreparedFile {
  readonly kind: "file";
  readonly file: HelmFileAttachmentV1;
  /** UTF-8 bytes of the text, as the file had them. */
  readonly size: number;
  /** Its share of `MAX_FILE_TEXT_BYTES`. */
  readonly budget: number;
}

export type PreparedAttachment = PreparedImage | PreparedFile;

/** A refusal whose message is fit to show the person. Never holds file content. */
export class AttachmentRefusal extends Error {}

const utf8 = new TextEncoder();

/** UTF-8 bytes of `value`. */
export function utf8Bytes(value: string): number {
  return utf8.encode(value).length;
}

/**
 * A file's share of the text budget: the UTF-8 bytes of its JSON string, quotes included, so
 * escaping cannot push the command body over its bound. The name is not counted: the body bound
 * holds each attachment's frame (its keys and a worst-case name) apart from the budget.
 */
export function fileTextBudget(text: string): number {
  return utf8Bytes(JSON.stringify(text));
}

/** A file's bytes as text: strict UTF-8 with no NUL byte, a byte order mark kept; else undefined. */
export function decodeTextFile(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

const notText = (name: string): AttachmentRefusal =>
  new AttachmentRefusal(`${name} is not an image or a UTF-8 text file.`);

/** Reads a dropped, chosen or pasted file as a text attachment, or refuses with the reason. */
export async function prepareTextFile(file: File): Promise<PreparedFile> {
  const nameBytes = utf8Bytes(file.name);
  if (nameBytes === 0) throw new AttachmentRefusal("A file without a name cannot be attached.");
  if (nameBytes > MAX_FILE_NAME_BYTES)
    throw new AttachmentRefusal(`A file name is limited to ${MAX_FILE_NAME_BYTES} bytes.`);
  // A file far over the budget is not read whole; its start says whether it is text at all, so a
  // large binary file is named as one rather than as too much text. A streaming decode holds back a
  // character the cut splits instead of refusing it.
  if (file.size > MAX_FILE_TEXT_BYTES) {
    const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
    if (head.includes(0)) throw notText(file.name);
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    } catch {
      throw notText(file.name);
    }
    throw tooLargeText(file.name);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = decodeTextFile(bytes);
  if (text === undefined) throw notText(file.name);
  const budget = fileTextBudget(text);
  if (budget > MAX_FILE_TEXT_BYTES) throw tooLargeText(file.name);
  return { kind: "file", file: { name: file.name, text }, size: bytes.length, budget };
}

const tooLargeText = (name: string): AttachmentRefusal =>
  new AttachmentRefusal(`${name} is over the ${MAX_FILE_TEXT_BYTES / 1024} KiB of text a message.`);

/** Whether any pixel of RGBA `pixels` is not fully opaque. */
export function hasTransparentPixel(pixels: Uint8ClampedArray): boolean {
  for (let alpha = 3; alpha < pixels.length; alpha += 4) if (pixels[alpha] !== 255) return true;
  return false;
}

/** The size that fits `width` x `height` within `edge` on its long side, never enlarged. */
export function scaledSize(
  width: number,
  height: number,
  edge = MAX_IMAGE_EDGE,
): { readonly width: number; readonly height: number } {
  const scale = Math.min(1, edge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** The canvas's pixels as base64 of `mimeType`; refuses when the encoder answers another format. */
function encoded(
  canvas: HTMLCanvasElement,
  mimeType: HelmImageAttachmentV1["mimeType"],
  name: string,
): string {
  const url = canvas.toDataURL(mimeType, JPEG_QUALITY);
  const prefix = `data:${mimeType};base64,`;
  if (!url.startsWith(prefix)) throw new AttachmentRefusal(`${name} could not be encoded.`);
  return url.slice(prefix.length);
}

/**
 * Decode an image file and re-encode it as a bounded PNG or JPEG (upstream `preparePhoto`). An
 * animation sends its first frame, which `createImageBitmap` decodes. Anything that does not
 * decode refuses.
 */
export async function preparePhoto(file: File): Promise<PreparedImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AttachmentRefusal(`${file.name} could not be read as an image.`);
  }
  const canvas = document.createElement("canvas");
  try {
    let { width, height } = scaledSize(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    const draw = (): void => {
      canvas.width = width;
      canvas.height = height;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, width, height);
    };
    draw();
    if (!hasTransparentPixel(context.getImageData(0, 0, width, height).data)) {
      const data = encoded(canvas, "image/jpeg", file.name);
      if (data.length > MAX_IMAGE_BASE64_CHARS)
        throw new AttachmentRefusal(`${file.name} is too large to attach.`);
      return image(file.name, "image/jpeg", data, width, height);
    }
    // A PNG keeps its transparency. One over the limit is drawn again from the bitmap, its long
    // edge smaller by the square root of its overshoot (and at least a tenth), until it fits.
    let data = encoded(canvas, "image/png", file.name);
    while (data.length > MAX_IMAGE_BASE64_CHARS) {
      const shrink = Math.min(0.9, Math.sqrt(MAX_IMAGE_BASE64_CHARS / data.length));
      ({ width, height } = scaledSize(
        bitmap.width,
        bitmap.height,
        Math.floor(Math.max(width, height) * shrink),
      ));
      draw();
      data = encoded(canvas, "image/png", file.name);
    }
    return image(file.name, "image/png", data, width, height);
  } finally {
    bitmap.close();
    // An emptied canvas frees its pixels now, not when it is collected.
    canvas.width = 0;
    canvas.height = 0;
  }
}

const image = (
  name: string,
  mimeType: HelmImageAttachmentV1["mimeType"],
  data: string,
  width: number,
  height: number,
): PreparedImage => ({
  kind: "image",
  name,
  image: { type: "image", mimeType, data },
  width,
  height,
});

/** A raster image file goes through `preparePhoto`; any other file, SVG included, through `prepareTextFile`. */
export function prepareAttachment(file: File): Promise<PreparedAttachment> {
  return file.type.startsWith("image/") && file.type !== "image/svg+xml"
    ? preparePhoto(file)
    : prepareTextFile(file);
}

/** An image's bytes as a Blob, for an object URL behind its thumbnail. The caller revokes the URL. */
export function imageBlob(image: HelmImageAttachmentV1): Blob {
  const binary = atob(image.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: image.mimeType });
}

/** What an add or restore attached, in the order given, and a notice per one it did not. */
export interface AttachmentAddition {
  readonly added: readonly PreparedAttachment[];
  readonly notices: readonly string[];
}

const slotsNotice = (): string => `Attach up to ${MAX_ATTACHMENTS} images or files a message.`;

/** The text budget `attachments` spend. */
const spent = (attachments: readonly PreparedAttachment[]): number =>
  attachments.reduce((total, item) => total + (item.kind === "file" ? item.budget : 0), 0);

/**
 * Which of `incoming` join a draft holding `current`, in order: as many as the free slots allow,
 * and each text file only while the shared budget holds (upstream `fitsPhotoBudget`); a notice for
 * those left out. Synchronous, so a caller fits against the draft as it is when it appends.
 */
export function fitAttachments(
  current: readonly PreparedAttachment[],
  incoming: readonly PreparedAttachment[],
): AttachmentAddition {
  const notices: string[] = [];
  const added: PreparedAttachment[] = [];
  let slots = Math.max(0, MAX_ATTACHMENTS - current.length);
  let budget = spent(current);
  for (const item of incoming) {
    if (slots === 0) {
      if (!notices.includes(slotsNotice())) notices.push(slotsNotice());
      continue;
    }
    if (item.kind === "file") {
      if (budget + item.budget > MAX_FILE_TEXT_BYTES) {
        notices.push(tooLargeText(item.file.name).message);
        continue;
      }
      budget += item.budget;
    }
    slots -= 1;
    added.push(item);
  }
  return { added, notices };
}

const sameContent = (left: PreparedAttachment, right: PreparedAttachment): boolean =>
  left.kind === "image"
    ? right.kind === "image" &&
      left.image.mimeType === right.image.mimeType &&
      left.image.data === right.image.data
    : right.kind === "file" && left.file.text === right.file.text;

/**
 * Which of the added `incoming` join a draft holding `current`, in order: those that fit
 * (`fitAttachments`) and whose content neither it nor an earlier joined one has, whatever their
 * names. A restored send is fitted alone, so its copy of an attachment does not keep it from its
 * draft.
 */
export function joinAttachments(
  current: readonly PreparedAttachment[],
  incoming: readonly PreparedAttachment[],
): AttachmentAddition {
  const added: PreparedAttachment[] = [];
  const notices = new Set<string>();
  for (const item of incoming) {
    const held = [...current, ...added];
    if (held.some((other) => sameContent(other, item))) {
      notices.add(`${item.kind === "image" ? item.name : item.file.name} is already attached.`);
      continue;
    }
    const fitted = fitAttachments(held, [item]);
    added.push(...fitted.added);
    for (const notice of fitted.notices) notices.add(notice);
  }
  return { added, notices: [...notices] };
}

/**
 * Prepare `files` for a draft holding `current()` (upstream `addPhotos`), read again after each
 * preparation, since other adds and removals may land meanwhile. Prepares as many at a time as
 * there are free slots, in order, and goes on while a file that did not prepare or join
 * (`joinAttachments`) left its slot free, up to `MAX_TRIED` files; each such file is reported with its reason. The caller
 * appends `added` after joining it again against the draft as it is then.
 */
export async function addAttachments(
  current: () => readonly PreparedAttachment[],
  files: readonly File[],
  prepare: (file: File) => Promise<PreparedAttachment> = prepareAttachment,
): Promise<AttachmentAddition> {
  const added: PreparedAttachment[] = [];
  const notices = new Set<string>();
  for (let next = 0; next < files.length;) {
    const free = MAX_ATTACHMENTS - current().length - added.length;
    if (free <= 0 || next >= MAX_TRIED) {
      notices.add(slotsNotice());
      break;
    }
    const batch = files.slice(next, Math.min(next + free, MAX_TRIED));
    next += batch.length;
    const results = await Promise.allSettled(batch.map((file) => prepare(file)));
    const prepared: PreparedAttachment[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") prepared.push(result.value);
      else
        notices.add(
          result.reason instanceof AttachmentRefusal
            ? result.reason.message
            : `${batch[index]!.name} could not be read.`,
        );
    });
    const joined = joinAttachments([...current(), ...added], prepared);
    added.push(...joined.added);
    for (const notice of joined.notices) notices.add(notice);
  }
  return { added, notices: [...notices] };
}

/**
 * The paste rule (upstream `pastePhotos`): which pasted files to attach, or undefined to let the
 * paste insert its text. Office apps and spreadsheets put a picture of the selection beside its
 * text; keep the text. Copied files carry only their names as text, so those attach. The caller
 * prevents the paste's default when this returns files.
 */
export function pastedAttachments<F extends { readonly name: string }>(
  files: readonly F[],
  text: string,
): readonly F[] | undefined {
  if (!files.length) return undefined;
  const names = new Set(files.map((file) => file.name));
  const trimmed = text.trim();
  if (trimmed && !trimmed.split(/\r?\n|\r/).every((line) => names.has(line.trim())))
    return undefined;
  return files;
}

/** A send's attachments as the commands carry them. Empty lists when there are none. */
export interface AttachmentsToSend {
  readonly images: readonly HelmImageAttachmentV1[];
  readonly files: readonly HelmFileAttachmentV1[];
}

/**
 * Send's readiness check: refuses while an add is still preparing, so Enter cannot send the text
 * alone, and while the draft holds more than a message carries (a moved draft joins two lists).
 * Otherwise the draft's images and files, each list in the draft's order.
 */
export function attachmentsToSend(
  attachments: readonly PreparedAttachment[],
  preparing: boolean,
):
  | { readonly ok: true; readonly value: AttachmentsToSend }
  | { readonly ok: false; readonly message: string } {
  if (preparing) return { ok: false, message: "Wait for the attachments to finish preparing." };
  if (attachments.length > MAX_ATTACHMENTS) return { ok: false, message: slotsNotice() };
  if (spent(attachments) > MAX_FILE_TEXT_BYTES)
    return {
      ok: false,
      message: `The files are over the ${MAX_FILE_TEXT_BYTES / 1024} KiB of text a message.`,
    };
  const images: HelmImageAttachmentV1[] = [];
  const files: HelmFileAttachmentV1[] = [];
  for (const item of attachments)
    if (item.kind === "image") images.push(item.image);
    else files.push(item.file);
  return { ok: true, value: { images, files } };
}

/** "1 attachment was" / "N attachments were", for a notice that names a count. */
export function attachmentCount(count: number): string {
  return count === 1 ? "1 attachment was" : `${String(count)} attachments were`;
}
