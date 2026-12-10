/**
 * Upload safety pipeline — clean-room magic-byte sniffer + declared-vs-grant
 * check + sniffed-truth content type. NEVER copy upstream "dangerous
 * types" list text. Fail-closed typed refusals; no diagnostic minted. Pure — no
 * ambient I/O or clock.
 */

import { assertGrantAllowsSize, assertGrantAllowsType, type GrantClaims } from "./grant.js";

// ── Typed fail-closed errors ────────────────────────────────────────────────

export type SafetyErrorReason =
  | "dangerous-magic"
  | "html-polyglot"
  | "grant-type-mismatch"
  | "over-max"
  | "unknown-type";

const SAFETY_ERROR_MESSAGE = "upload safety check failed";

export class SafetyError extends Error {
  readonly reason: SafetyErrorReason;
  constructor(reason: SafetyErrorReason) {
    super(SAFETY_ERROR_MESSAGE);
    this.name = "SafetyError";
    this.reason = reason;
  }
}

// ── Sniff result ────────────────────────────────────────────────────────────

export type SniffResult = {
  /**
   * Canonical MIME the ledger MUST store (sniffed truth).
   * `null` = unrecognized empty / no classification → refuse as unknown-type.
   */
  readonly sniffedContentType: string | null;
  /** True when upload must be refused (executable / scriptable polyglot). */
  readonly dangerous: boolean;
};

// ── Byte helpers (clean-room) ───────────────────────────────────────────────

function startsWith(bytes: Uint8Array, sig: readonly number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (bytes[i] !== sig[i]) return false;
  }
  return true;
}

/** Scan for executable magics at any offset (polyglot detection). */
function containsExecMagic(bytes: Uint8Array): boolean {
  const n = bytes.length;
  for (let i = 0; i < n; i++) {
    const b0 = bytes[i];
    if (b0 === 0x4d && i + 1 < n && bytes[i + 1] === 0x5a) return true; // MZ
    if (
      b0 === 0x7f &&
      i + 3 < n &&
      bytes[i + 1] === 0x45 &&
      bytes[i + 2] === 0x4c &&
      bytes[i + 3] === 0x46
    ) {
      return true; // ELF
    }
    if (b0 === 0xfe && i + 3 < n) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (b1 === 0xed && b2 === 0xfa && (b3 === 0xce || b3 === 0xcf)) return true;
    }
    if (
      b0 === 0xce &&
      i + 3 < n &&
      bytes[i + 1] === 0xfa &&
      bytes[i + 2] === 0xed &&
      bytes[i + 3] === 0xfe
    ) {
      return true;
    }
    if (
      b0 === 0xcf &&
      i + 3 < n &&
      bytes[i + 1] === 0xfa &&
      bytes[i + 2] === 0xed &&
      bytes[i + 3] === 0xfe
    ) {
      return true;
    }
    if (
      b0 === 0xca &&
      i + 3 < n &&
      bytes[i + 1] === 0xfe &&
      bytes[i + 2] === 0xba &&
      bytes[i + 3] === 0xbe
    ) {
      return true; // CAFEBABE
    }
  }
  return false;
}

/**
 * Skip leading UTF-8 BOM, ASCII whitespace, and an optional `<?xml …?>` prolog
 * so markup detection still finds `<svg` / HTML after preamble.
 *
 * Fail-closed: if `<?xml` is present but its closing `?>` is NOT
 * found within the 512-byte scan window, set `unclosedXmlProlog` so the caller
 * never falls through to `text/plain` instead of SVG.
 */
function skipMarkupPreamble(bytes: Uint8Array): {
  rest: Uint8Array;
  unclosedXmlProlog: boolean;
} {
  let i = 0;
  // UTF-8 BOM EF BB BF
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }
  const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
  while (i < bytes.length && isWs(bytes[i]!)) i++;

  // Optional XML declaration <?xml …?>
  if (i + 5 <= bytes.length) {
    const head = leadingAscii(bytes, i, 512);
    if (head.toLowerCase().startsWith("<?xml")) {
      const end = head.indexOf("?>");
      if (end !== -1) {
        i += end + 2;
        while (i < bytes.length && isWs(bytes[i]!)) i++;
      } else {
        // Unclosed / oversized prolog in scan window — do not treat as text.
        return { rest: bytes, unclosedXmlProlog: true };
      }
    }
  }
  return {
    rest: i === 0 ? bytes : bytes.subarray(i),
    unclosedXmlProlog: false,
  };
}

/** Leading ASCII decode from offset (stops on NUL / high-bit). */
function leadingAscii(bytes: Uint8Array, start = 0, max = 256): string {
  const end = Math.min(bytes.length, start + max);
  let out = "";
  for (let i = start; i < end; i++) {
    const c = bytes[i]!;
    if (c === 0) break;
    if (c > 0x7f) break;
    out += String.fromCharCode(c);
  }
  return out;
}

/**
 * Real UTF-8 text validation. Control-byte filter + fatal TextDecoder.
 * Invalid UTF-8 / binary must NOT become text/plain.
 */
function decodeUtf8Text(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;
  // Reject NUL and C0 controls except tab/lf/cr.
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i]!;
    if (c === 0) return null;
    if (c < 0x09) return null;
    if (c === 0x0b || c === 0x0c) return null;
    if (c > 0x0d && c < 0x20) return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// ── Sniffer ─────────────────────────────────────────────────────────────────

/** Inspect ordinary single-disk ZIP entries, without inflating their contents. */
function sniffOfficeArchive(bytes: Uint8Array): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // EOCD has a 22-byte fixed header followed by at most 65535 comment bytes.
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  for (; end >= earliest; end--) {
    if (
      view.getUint32(end, true) === 0x06054b50 &&
      end + 22 + view.getUint16(end + 20, true) === bytes.length
    )
      break;
  }
  if (end < earliest) return null;
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryStart = view.getUint32(end + 16, true);
  // Split / ZIP64 archives are outside this sniffer's admitted format.
  if (
    view.getUint16(end + 4, true) !== 0 ||
    view.getUint16(end + 6, true) !== 0 ||
    count === 0xffff ||
    view.getUint16(end + 8, true) !== count ||
    directoryStart + directorySize !== end
  )
    return null;

  const names = new Set<string>();
  let offset = directoryStart;
  for (let entry = 0; entry < count; entry++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) return null;
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const next =
      offset +
      46 +
      nameLength +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    if (
      next > end ||
      (flags & 1) !== 0 ||
      (method !== 0 && method !== 8) ||
      view.getUint32(offset + 24, true) === 0xffffffff ||
      view.getUint16(offset + 34, true) !== 0 ||
      local + 30 > directoryStart ||
      view.getUint32(local, true) !== 0x04034b50
    )
      return null;
    const localNameLength = view.getUint16(local + 26, true);
    const dataStart = local + 30 + localNameLength + view.getUint16(local + 28, true);
    if (
      localNameLength !== nameLength ||
      dataStart + compressedSize > directoryStart ||
      view.getUint16(local + 6, true) !== flags ||
      view.getUint16(local + 8, true) !== method
    )
      return null;
    for (let i = 0; i < nameLength; i++) {
      if (bytes[local + 30 + i] !== bytes[offset + 46 + i]) return null;
    }
    names.add(new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength)));
    offset = next;
  }
  if (offset !== end || !names.has("[Content_Types].xml")) return null;
  const formats = [
    [
      "word/document.xml",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    ["xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    [
      "ppt/presentation.xml",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  ] as const;
  const matches = formats.filter(([part]) => names.has(part));
  return matches.length === 1 ? matches[0]![1] : null;
}

/** CSV has no magic: require comma-separated records with consistent field counts. */
function isCsv(text: string): boolean {
  let columns: number | undefined;
  let fields = 1;
  let fieldStart = true;
  let quoted = false;
  let closedQuote = false;
  const finishRecord = () => {
    columns ??= fields;
    const matches = fields > 1 && fields === columns;
    fields = 1;
    fieldStart = true;
    closedQuote = false;
    return matches;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else {
          quoted = false;
          closedQuote = true;
        }
      }
    } else if (c === ",") {
      fields++;
      fieldStart = true;
      closedQuote = false;
    } else if (c === "\n" || c === "\r") {
      if (!finishRecord()) return false;
      if (c === "\r" && text[i + 1] === "\n") i++;
      if (i === text.length - 1) return true;
    } else if (c === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else {
      if (closedQuote || c === '"') return false;
      fieldStart = false;
    }
  }
  return !quoted && finishRecord();
}

/**
 * Read leading bytes against a clean-room magic-byte table.
 * Aligns MIME strings with `test/fixtures/magic-bytes.ts` corpus.
 */
export function sniff(bytes: Uint8Array): SniffResult {
  if (bytes.length === 0) {
    return { sniffedContentType: null, dangerous: true };
  }

  // Markup after BOM / whitespace / XML-decl — HTML-prefix + SVG first.
  const { rest: markupBytes, unclosedXmlProlog } = skipMarkupPreamble(bytes);
  // Unclosed/oversized <?xml prolog must never degrade to text/plain
  // (would lose the SVG classification and its serving policy).
  if (unclosedXmlProlog) {
    return {
      sniffedContentType: "application/octet-stream",
      dangerous: true,
    };
  }
  const text = leadingAscii(markupBytes);
  if (text.length > 0) {
    const lower = text.toLowerCase();
    // HTML doctype / <html / HTML comment prefix → text/html, refuse
    if (
      lower.startsWith("<!doctype html") ||
      lower.startsWith("<html") ||
      lower.startsWith("<!--")
    ) {
      return {
        sniffedContentType: "text/html",
        dangerous: true,
      };
    }
    // SVG is admissible under the sandboxed serving policy; executable polyglots refuse.
    if (lower.startsWith("<svg")) {
      const polyglot = containsExecMagic(bytes);
      return {
        sniffedContentType: "image/svg+xml",
        dangerous: polyglot,
      };
    }
  }

  // Dangerous executables / scripts at offset 0
  // PE / DOS MZ
  if (startsWith(bytes, [0x4d, 0x5a])) {
    return {
      sniffedContentType: "application/x-msdownload",
      dangerous: true,
    };
  }
  // ELF
  if (startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46])) {
    return {
      sniffedContentType: "application/x-elf",
      dangerous: true,
    };
  }
  // Mach-O 32-bit BE 0xFEEDFACE
  if (startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce])) {
    return {
      sniffedContentType: "application/x-mach-binary",
      dangerous: true,
    };
  }
  // Mach-O 32-bit LE 0xCEFAEDFE
  if (startsWith(bytes, [0xce, 0xfa, 0xed, 0xfe])) {
    return {
      sniffedContentType: "application/x-mach-binary",
      dangerous: true,
    };
  }
  // Mach-O 64-bit BE 0xFEEDFACF
  if (startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf])) {
    return {
      sniffedContentType: "application/x-mach-binary",
      dangerous: true,
    };
  }
  // Mach-O 64-bit LE 0xCFFAEDFE
  if (startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe])) {
    return {
      sniffedContentType: "application/x-mach-binary",
      dangerous: true,
    };
  }
  // 0xCAFEBABE — Java class / Mach-O fat collision
  if (startsWith(bytes, [0xca, 0xfe, 0xba, 0xbe])) {
    return {
      sniffedContentType: "application/java-vm",
      dangerous: true,
    };
  }
  // Shebang #!
  if (startsWith(bytes, [0x23, 0x21])) {
    return {
      sniffedContentType: "application/x-sh",
      dangerous: true,
    };
  }

  // Benign image / document magics
  // PNG 89 50 4E 47 0D 0A 1A 0A
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { sniffedContentType: "image/png", dangerous: false };
  }
  // JPEG SOI FF D8 FF
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { sniffedContentType: "image/jpeg", dangerous: false };
  }
  if (leadingAscii(bytes, 0, 6) === "GIF87a" || leadingAscii(bytes, 0, 6) === "GIF89a") {
    return { sniffedContentType: "image/gif", dangerous: false };
  }
  if (
    bytes.length >= 12 &&
    leadingAscii(bytes, 0, 4) === "RIFF" &&
    leadingAscii(bytes, 8, 4) === "WEBP"
  ) {
    return { sniffedContentType: "image/webp", dangerous: false };
  }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const officeType = sniffOfficeArchive(bytes);
    return {
      sniffedContentType: officeType ?? "application/octet-stream",
      dangerous: officeType === null,
    };
  }
  // PDF %PDF
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) {
    return {
      sniffedContentType: "application/pdf",
      dangerous: false,
    };
  }

  // Plain valid UTF-8 text (real UTF-8; invalid → fail-closed binary)
  const utf8 = decodeUtf8Text(bytes);
  if (utf8 !== null) {
    return {
      sniffedContentType: isCsv(utf8) ? "text/csv" : "text/plain",
      dangerous: false,
    };
  }

  // Unrecognized binary / invalid UTF-8 — fail closed as octet-stream
  return {
    sniffedContentType: "application/octet-stream",
    dangerous: true,
  };
}

// ── Upload check (declared + sniffed + grant) ───────────────────────────────

export type CheckUploadInput = {
  readonly declaredType: string;
  readonly filename?: string;
  readonly bytes: Uint8Array;
  readonly grant: Pick<GrantClaims, "allowedTypes" | "maxBytes">;
};

export type CheckUploadResult = {
  /** Sniffed truth for ledger `contentType` — never the declaration. */
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sniffed: SniffResult;
};

/**
 * Dual check: magic-byte refuse + grant allowedTypes (declared AND sniffed)
 * + maxBytes. Returns sniffed truth for storage.
 *
 * Order: size → declared grant gate → sniff → unknown-type → dangerous/polyglot
 * → sniffed grant gate. Either grant gate or magic check alone is insufficient.
 */
export function checkUpload(input: CheckUploadInput): CheckUploadResult {
  const sizeBytes = input.bytes.byteLength;

  try {
    assertGrantAllowsSize(input.grant, sizeBytes);
  } catch {
    throw new SafetyError("over-max");
  }

  // Grant gate on DECLARED type before sniff (upload Content-Type header)
  try {
    assertGrantAllowsType(input.grant, input.declaredType, input.filename);
  } catch {
    throw new SafetyError("grant-type-mismatch");
  }

  const sniffed = sniff(input.bytes);

  // Minor: unknown-type reachable when sniffer yields null (empty body)
  if (sniffed.sniffedContentType === null) {
    throw new SafetyError("unknown-type");
  }

  if (sniffed.dangerous) {
    // HTML / comment / polyglot SVG vs bare executable / binary
    const ct = sniffed.sniffedContentType;
    if (ct === "text/html") throw new SafetyError("html-polyglot");
    if (ct === "image/svg+xml") throw new SafetyError("html-polyglot");
    throw new SafetyError("dangerous-magic");
  }

  // Sniffed type must also be admitted by the grant (sniffed truth + grant gate)
  try {
    assertGrantAllowsType(input.grant, sniffed.sniffedContentType, input.filename);
  } catch {
    throw new SafetyError("grant-type-mismatch");
  }

  return {
    contentType: sniffed.sniffedContentType,
    sizeBytes,
    sniffed,
  };
}
