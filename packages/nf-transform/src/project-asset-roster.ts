/**
 * The project asset roster: which `src/` and `public/` files are assets, their media types, and how
 * their bytes decide them. `public/` holds every roster type; elsewhere (`src/`) only the types a
 * stylesheet `url()` can reach. A binary type is decided by its magic number; a text type must be
 * UTF-8 with no NUL byte. Either way the type must be the one the path suffix names.
 */

const TEXT = true;
const BINARY = false;

/** Suffix, media type, text. One media type may have several suffixes (`.jpg`/`.jpeg`, `.ogg`/`.opus`). */
const ROSTER_V2 = [
  [".png", "image/png", BINARY],
  [".jpg", "image/jpeg", BINARY],
  [".jpeg", "image/jpeg", BINARY],
  [".gif", "image/gif", BINARY],
  [".webp", "image/webp", BINARY],
  [".avif", "image/avif", BINARY],
  [".ico", "image/vnd.microsoft.icon", BINARY],
  [".svg", "image/svg+xml", TEXT],
  [".woff", "font/woff", BINARY],
  [".woff2", "font/woff2", BINARY],
  [".ogg", "audio/ogg", BINARY],
  [".opus", "audio/ogg", BINARY],
  [".mp3", "audio/mpeg", BINARY],
  [".wav", "audio/wav", BINARY],
  [".m4a", "audio/mp4", BINARY],
  [".aac", "audio/aac", BINARY],
  [".flac", "audio/flac", BINARY],
  [".weba", "audio/webm", BINARY],
  [".json", "application/json", TEXT],
  [".txt", "text/plain", TEXT],
  [".csv", "text/csv", TEXT],
  [".xml", "application/xml", TEXT],
  [".obj", "model/obj", TEXT],
  [".mtl", "model/mtl", TEXT],
  [".gltf", "model/gltf+json", TEXT],
  [".glb", "model/gltf-binary", BINARY],
] as const;

export type ProjectAssetMimeV2 = (typeof ROSTER_V2)[number][1];
type TextMimeV2 = Extract<(typeof ROSTER_V2)[number], readonly [string, string, true]>[1];
/** A served `content-type`: text types name their UTF-8 charset. */
export type ProjectAssetContentTypeV2 =
  | Exclude<ProjectAssetMimeV2, TextMimeV2>
  | `${TextMimeV2}; charset=utf-8`;

export const PROJECT_ASSET_MIME_ROSTER_V2: readonly ProjectAssetMimeV2[] = Object.freeze([
  ...new Set(ROSTER_V2.map(([, mime]) => mime)),
]);

const MIME_BY_SUFFIX: ReadonlyMap<string, ProjectAssetMimeV2> = new Map(
  ROSTER_V2.map(([suffix, mime]) => [suffix, mime]),
);
const MIMES: ReadonlySet<string> = new Set(PROJECT_ASSET_MIME_ROSTER_V2);
const TEXT_MIMES: ReadonlySet<string> = new Set(
  ROSTER_V2.filter(([, , text]) => text).map(([, mime]) => mime),
);

/** The types outside `public/`: those a stylesheet `url()` can reach. */
const STYLE_REACHABLE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "font/woff",
  "font/woff2",
]);

/**
 * The largest object accepted history stores (`@karst/authoring` `accepted-project-history/objects.ts`
 * reads it from here). History holds each asset's bytes once, as its own `asset` object, so this
 * bounds one asset, not one save.
 */
export const ACCEPTED_HISTORY_OBJECT_LIMITS_V1 = Object.freeze({ envelopeBytes: 16 * 1024 * 1024 });
/**
 * The envelope head of an `asset` object, the one history object that holds an asset's bytes: the
 * domain `accepted-history-object-v2\0` (27 bytes), the kind `asset` behind a 4-byte length, an
 * empty root list (4) and the payload's 4-byte length.
 */
const ASSET_OBJECT_HEAD_BYTES = 27 + 4 + "asset".length + 4 + 4;

/**
 * Bounds on a project's assets: `count` and `bytes` together (the gate's and the host image's one
 * limit, which one save may reach), and `fileBytes` per file, the largest payload an asset's object
 * holds.
 */
export const PROJECT_ASSET_LIMITS_V2 = Object.freeze({
  count: 4_096,
  bytes: 32_000_000,
  fileBytes: ACCEPTED_HISTORY_OBJECT_LIMITS_V1.envelopeBytes - ASSET_OBJECT_HEAD_BYTES,
});

export function isProjectAssetMimeV2(value: unknown): value is ProjectAssetMimeV2 {
  return typeof value === "string" && MIMES.has(value);
}

/**
 * The media type a file name's suffix names in any folder, in any letter case (`.JPG` is
 * `image/jpeg`); a change hint reads only this.
 */
export function projectAssetMimeForSuffixV2(path: string): ProjectAssetMimeV2 | undefined {
  const dot = path.lastIndexOf(".");
  return dot <= path.lastIndexOf("/")
    ? undefined
    : MIME_BY_SUFFIX.get(path.slice(dot).toLowerCase());
}

/**
 * The media type a project path's suffix names, or `undefined` when the path is no project asset:
 * outside `public/` only a style-reachable type is.
 */
export function projectAssetMimeForPathV2(path: string): ProjectAssetMimeV2 | undefined {
  const mime = projectAssetMimeForSuffixV2(path);
  return mime !== undefined && (path.startsWith("public/") || STYLE_REACHABLE_MIMES.has(mime))
    ? mime
    : undefined;
}

/** The `content-type` a project asset is served with: text types name their UTF-8 charset. */
export function projectAssetContentTypeV2(mime: ProjectAssetMimeV2): ProjectAssetContentTypeV2 {
  return (TEXT_MIMES.has(mime) ? `${mime}; charset=utf-8` : mime) as ProjectAssetContentTypeV2;
}

/**
 * The asset's media type, or `undefined` when its bytes do not hold the type its suffix names
 * (an empty file holds none).
 */
export function projectAssetMimeOfV2(
  path: string,
  bytes: Uint8Array,
): ProjectAssetMimeV2 | undefined {
  const mime = projectAssetMimeForPathV2(path);
  if (mime === undefined || bytes.byteLength === 0) return undefined;
  if (TEXT_MIMES.has(mime)) return isUtf8WithoutNul(bytes) ? mime : undefined;
  const sniffed = binaryAssetMimeFromBytes(bytes);
  if (sniffed === mime) return mime;
  // An ID3 tag may precede ADTS AAC; a generic MP4 brand may name an `.m4a`.
  if (mime === "audio/aac" && sniffed === "audio/mpeg" && isAdts(bytes, id3TagLength(bytes)))
    return mime;
  if (mime === "audio/mp4" && ftypBrands(bytes)?.some((brand) => GENERIC_MP4.has(brand)) === true)
    return mime;
  return undefined;
}

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

function isUtf8WithoutNul(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    UTF8_FATAL.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function ascii(text: string): readonly number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR = ascii("IHDR");
const FTYP = ascii("ftyp");
const RIFF = ascii("RIFF");
const EBML = [0x1a, 0x45, 0xdf, 0xa3] as const;
const WEBM = ascii("webm");

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (offset + signature.length > bytes.byteLength) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

function be32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) * 0x1000000 +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  );
}

function fontContainer(bytes: Uint8Array, signature: string): boolean {
  return (
    bytes.byteLength >= 44 &&
    startsWith(bytes, ascii(signature)) &&
    be32(bytes, 8) === bytes.byteLength &&
    bytes[14] === 0 &&
    bytes[15] === 0
  );
}

const GENERIC_MP4: ReadonlySet<string> = new Set(["isom", "iso2", "mp41", "mp42"]);

/** The length of a leading ID3v2 tag, footer included; 0 without one. */
function id3TagLength(bytes: Uint8Array): number {
  if (bytes.byteLength < 10 || !startsWith(bytes, ascii("ID3"))) return 0;
  const size =
    ((bytes[6]! & 0x7f) << 21) |
    ((bytes[7]! & 0x7f) << 14) |
    ((bytes[8]! & 0x7f) << 7) |
    (bytes[9]! & 0x7f);
  return 10 + size + ((bytes[5]! & 0x10) === 0 ? 0 : 10);
}

/** An ADTS frame header: a 12-bit sync and layer 00. */
function isAdts(bytes: Uint8Array, offset: number): boolean {
  return bytes[offset] === 0xff && ((bytes[offset + 1] ?? 0) & 0xf6) === 0xf0;
}

/** An ISO base media `ftyp` box: its major brand and compatible brands. */
function ftypBrands(bytes: Uint8Array): readonly string[] | undefined {
  if (bytes.byteLength < 12 || !startsWith(bytes, FTYP, 4)) return undefined;
  const end = Math.min(be32(bytes, 0), bytes.byteLength);
  const brands = [String.fromCharCode(...bytes.subarray(8, 12))];
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(String.fromCharCode(...bytes.subarray(offset, offset + 4)));
  }
  return brands;
}

function includesAt(bytes: Uint8Array, needle: readonly number[], end: number): boolean {
  for (let offset = 0; offset + needle.length <= end; offset += 1) {
    if (startsWith(bytes, needle, offset)) return true;
  }
  return false;
}

/**
 * The binary media type the bytes' magic number names, from byte 0, never from a path. Text
 * types have no magic number and are absent here.
 */
export function binaryAssetMimeFromBytes(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, PNG_SIGNATURE) && startsWith(bytes, IHDR, 12)) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (fontContainer(bytes, "wOFF")) return "font/woff";
  if (fontContainer(bytes, "wOF2")) return "font/woff2";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, RIFF) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  if (startsWith(bytes, RIFF) && startsWith(bytes, ascii("WAVE"), 8)) return "audio/wav";
  const brands = ftypBrands(bytes);
  if (brands !== undefined) {
    const major = brands[0]!.toLowerCase();
    if (major === "avif" || major === "avis") return "image/avif";
    if (brands.includes("M4A ")) return "audio/mp4";
    return undefined;
  }
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/vnd.microsoft.icon";
  if (startsWith(bytes, ascii("OggS"))) return "audio/ogg";
  if (startsWith(bytes, ascii("fLaC"))) return "audio/flac";
  if (startsWith(bytes, ascii("ID3"))) return "audio/mpeg";
  if (bytes[0] === 0xff && bytes.byteLength >= 2) {
    const second = bytes[1]!;
    if (isAdts(bytes, 0)) return "audio/aac";
    // An MPEG audio frame: an 11-bit sync, a version other than the reserved 01 and a layer
    // other than the reserved 00.
    if ((second & 0xe0) === 0xe0 && (second & 0x18) !== 0x08 && (second & 0x06) !== 0) {
      return "audio/mpeg";
    }
  }
  if (startsWith(bytes, EBML) && includesAt(bytes, WEBM, Math.min(bytes.byteLength, 64))) {
    return "audio/webm";
  }
  if (startsWith(bytes, ascii("glTF"))) return "model/gltf-binary";
  return undefined;
}
