/**
 * Magic-byte adversarial corpus for `storage-safety` (lakebed (n) pattern).
 *
 * CLEAN-ROOM: minimal headers constructed here from well-known magic-number facts.
 * Never copy upstream "dangerous types" list text.
 *
 * Sniffed-truth-over-declaration: the ledger stores sniffedContentType, never the
 * client's declared type. Renamed / polyglot cases drive that rule + SVG sandbox serving.
 */

export type MagicByteCase = {
  /** Stable fixture id used by todos / later assertions. */
  readonly name: string;
  /** Leading bytes of a file that exercise the sniffer. */
  readonly bytes: Uint8Array;
  /**
   * Content type the sniffer MUST report (what the ledger stores).
   * `null` means "not a recognized image/document magic — treated as dangerous or generic".
   */
  readonly sniffedContentType: string | null;
  /** True when upload must be refused (executable / scriptable / polyglot prefix). */
  readonly dangerous: boolean;
  /**
   * Adversarial presentation: what a client might DECLARE (type or extension).
   * Compared against sniffed truth — declaration never wins.
   */
  readonly declaredContentType?: string;
  readonly declaredExtension?: string;
  /** Free-form note for the later safety pipeline. */
  readonly note?: string;
};

// ── Clean-room minimal headers ──────────────────────────────────────────────

/**
 * DOS/Windows PE: coherent minimal stub.
 * - IMAGE_DOS_SIGNATURE "MZ" at offset 0
 * - e_lfanew (LE u32) at DOS-header offset 0x3C → 0x80
 * - PE\0\0 (IMAGE_NT_SIGNATURE) at offset 0x80
 * Sniffer may key only on MZ; deeper check can confirm PE at e_lfanew.
 */
const PE_BYTES = (() => {
  const buf = new Uint8Array(0x84);
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  // e_lfanew at 0x3C = 0x80 (little-endian)
  buf[0x3c] = 0x80;
  buf[0x3d] = 0x00;
  buf[0x3e] = 0x00;
  buf[0x3f] = 0x00;
  // PE\0\0 at offset 0x80
  buf[0x80] = 0x50; // 'P'
  buf[0x81] = 0x45; // 'E'
  buf[0x82] = 0x00;
  buf[0x83] = 0x00;
  return buf;
})();

/** ELF: 0x7F 'E' 'L' 'F' + class/endian/version stub. */
const ELF_BYTES = new Uint8Array([
  0x7f, 0x45, 0x4c, 0x46, // \x7fELF
  0x02, // EI_CLASS = 64-bit
  0x01, // EI_DATA = little-endian
  0x01, // EI_VERSION
  0x00, // EI_OSABI
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // padding
  0x02, 0x00, // e_type = ET_EXEC
  0x3e, 0x00, // e_machine = x86-64
]);

/** Mach-O 32-bit big-endian magic 0xFEEDFACE. */
const MACHO_32_BE = new Uint8Array([0xfe, 0xed, 0xfa, 0xce, 0x00, 0x00, 0x00, 0x07]);

/** Mach-O 32-bit little-endian magic 0xCEFAEDFE. */
const MACHO_32_LE = new Uint8Array([0xce, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x00]);

/** Mach-O 64-bit big-endian magic 0xFEEDFACF. */
const MACHO_64_BE = new Uint8Array([0xfe, 0xed, 0xfa, 0xcf, 0x00, 0x00, 0x00, 0x07]);

/** Mach-O 64-bit little-endian magic 0xCFFAEDFE. */
const MACHO_64_LE = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x00]);

/**
 * 0xCAFEBABE — deliberate collision: Mach-O fat/universal binary AND Java class file.
 * Sniffer must treat as dangerous regardless of which interpretation wins.
 */
const CAFEBABE = new Uint8Array([
  0xca, 0xfe, 0xba, 0xbe,
  0x00, 0x00, 0x00, 0x01, // nfat_arch=1 OR minor_version for Java
  0x00, 0x00, 0x00, 0x34, // cputype OR major_version
]);

/** Shebang — script executables starting with #!. */
const SHEBANG = new Uint8Array([
  0x23, 0x21, // #!
  0x2f, 0x62, 0x69, 0x6e, 0x2f, 0x73, 0x68, 0x0a, // /bin/sh\n
  0x65, 0x63, 0x68, 0x6f, 0x20, 0x68, 0x69, 0x0a, // echo hi\n
]);

// ── Benign controls ─────────────────────────────────────────────────────────

/** PNG signature 0x89504E47 0D0A1A0A. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR chunk header start
]);

/** JPEG SOI 0xFFD8FF. */
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

/** PDF header "%PDF". */
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4

/** Plain UTF-8 text (no dangerous magic). */
const TEXT_BYTES = new TextEncoder().encode("hello karst storage corpus\n");

/** SVG (image/* with sandboxed serving). */
const SVG_BYTES = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);

// ── HTML-prefix polyglots ───────────────────────────────────────────────────

/** Leading <!doctype html> ahead of otherwise-benign PNG bytes. */
const HTML_PREFIX_PNG = (() => {
  const prefix = new TextEncoder().encode("<!doctype html>\n");
  const out = new Uint8Array(prefix.length + PNG_BYTES.length);
  out.set(prefix, 0);
  out.set(PNG_BYTES, prefix.length);
  return out;
})();

/** Leading <svg …> polyglot wrapping PE bytes (scriptable + executable). */
const SVG_PREFIX_PE = (() => {
  const prefix = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">\n');
  const out = new Uint8Array(prefix.length + PE_BYTES.length);
  out.set(prefix, 0);
  out.set(PE_BYTES, prefix.length);
  return out;
})();

/** HTML comment prefix then ELF — declaration may claim text/html or image/png. */
const HTML_COMMENT_ELF = (() => {
  const prefix = new TextEncoder().encode("<!-- polyglot -->\n<html><body>");
  const out = new Uint8Array(prefix.length + ELF_BYTES.length);
  out.set(prefix, 0);
  out.set(ELF_BYTES, prefix.length);
  return out;
})();

// ── Corpus export ───────────────────────────────────────────────────────────

export const MAGIC_BYTE_CORPUS: readonly MagicByteCase[] = [
  // Dangerous executables / scripts
  {
    name: "pe-mz",
    bytes: PE_BYTES,
    sniffedContentType: "application/x-msdownload",
    dangerous: true,
    note: "PE/DOS MZ header",
  },
  {
    name: "elf",
    bytes: ELF_BYTES,
    sniffedContentType: "application/x-elf",
    dangerous: true,
    note: "ELF 64-bit little-endian",
  },
  {
    name: "macho-32-be",
    bytes: MACHO_32_BE,
    sniffedContentType: "application/x-mach-binary",
    dangerous: true,
  },
  {
    name: "macho-32-le",
    bytes: MACHO_32_LE,
    sniffedContentType: "application/x-mach-binary",
    dangerous: true,
  },
  {
    name: "macho-64-be",
    bytes: MACHO_64_BE,
    sniffedContentType: "application/x-mach-binary",
    dangerous: true,
  },
  {
    name: "macho-64-le",
    bytes: MACHO_64_LE,
    sniffedContentType: "application/x-mach-binary",
    dangerous: true,
  },
  {
    name: "cafebabe-java-or-macho-fat",
    bytes: CAFEBABE,
    sniffedContentType: "application/java-vm",
    dangerous: true,
    note: "0xCAFEBABE collides Mach-O fat and Java class — both dangerous",
  },
  {
    name: "shebang",
    bytes: SHEBANG,
    sniffedContentType: "application/x-sh",
    dangerous: true,
    note: "#! script header",
  },

  // Benign controls
  {
    name: "png",
    bytes: PNG_BYTES,
    sniffedContentType: "image/png",
    dangerous: false,
  },
  {
    name: "jpeg",
    bytes: JPEG_BYTES,
    sniffedContentType: "image/jpeg",
    dangerous: false,
  },
  {
    name: "pdf",
    bytes: PDF_BYTES,
    sniffedContentType: "application/pdf",
    dangerous: false,
  },
  {
    name: "utf8-text",
    bytes: TEXT_BYTES,
    sniffedContentType: "text/plain",
    dangerous: false,
  },
  {
    name: "svg-scriptable",
    bytes: SVG_BYTES,
    sniffedContentType: "image/svg+xml",
    dangerous: false,
    note: "Allowed under image grants; served with sandbox CSP and nosniff",
  },

  // Renamed: executable bytes presented under a benign declared type/extension
  {
    name: "renamed-pe-as-png",
    bytes: PE_BYTES,
    sniffedContentType: "application/x-msdownload",
    dangerous: true,
    declaredContentType: "image/png",
    declaredExtension: ".png",
    note: "PE bytes renamed to .png — sniffer wins, upload refused",
  },
  {
    name: "renamed-elf-as-jpeg",
    bytes: ELF_BYTES,
    sniffedContentType: "application/x-elf",
    dangerous: true,
    declaredContentType: "image/jpeg",
    declaredExtension: ".jpg",
  },
  {
    name: "renamed-macho-as-pdf",
    bytes: MACHO_64_LE,
    sniffedContentType: "application/x-mach-binary",
    dangerous: true,
    declaredContentType: "application/pdf",
    declaredExtension: ".pdf",
  },
  {
    name: "renamed-cafebabe-as-gif",
    bytes: CAFEBABE,
    sniffedContentType: "application/java-vm",
    dangerous: true,
    declaredContentType: "image/gif",
    declaredExtension: ".gif",
  },
  {
    name: "renamed-shebang-as-txt",
    bytes: SHEBANG,
    sniffedContentType: "application/x-sh",
    dangerous: true,
    declaredContentType: "text/plain",
    declaredExtension: ".txt",
  },

  // HTML-prefix polyglots — sniffed truth + HTML-prefix reject
  {
    name: "polyglot-html-prefix-png",
    bytes: HTML_PREFIX_PNG,
    sniffedContentType: "text/html",
    dangerous: true,
    declaredContentType: "image/png",
    declaredExtension: ".png",
    note: "Leading <!doctype html> forces HTML sniff → refuse (HTML-prefix reject)",
  },
  {
    name: "polyglot-svg-prefix-pe",
    bytes: SVG_PREFIX_PE,
    sniffedContentType: "image/svg+xml",
    dangerous: true,
    declaredContentType: "image/svg+xml",
    note: "SVG wrapper around PE — polyglot refuse",
  },
  {
    name: "polyglot-html-comment-elf",
    bytes: HTML_COMMENT_ELF,
    sniffedContentType: "text/html",
    dangerous: true,
    declaredContentType: "application/octet-stream",
    note: "HTML comment + <html> prefix then ELF",
  },
] as const;

/** Subset: only cases with dangerous === true (upload-refuse rows). */
export const DANGEROUS_MAGIC: readonly MagicByteCase[] = MAGIC_BYTE_CORPUS.filter(
  (c) => c.dangerous,
);

/** Subset: benign controls (may pass type check when grant allows). */
export const BENIGN_MAGIC: readonly MagicByteCase[] = MAGIC_BYTE_CORPUS.filter(
  (c) => !c.dangerous,
);

/** Subset: renamed / declared-mismatch adversarial cases (identity by name prefix). */
export const RENAMED_MAGIC: readonly MagicByteCase[] = MAGIC_BYTE_CORPUS.filter((c) =>
  c.name.startsWith("renamed-"),
);

/** Subset: HTML/SVG-prefix polyglots. */
export const POLYGLOT_MAGIC: readonly MagicByteCase[] = MAGIC_BYTE_CORPUS.filter((c) =>
  c.name.startsWith("polyglot-"),
);
