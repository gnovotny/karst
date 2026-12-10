import { hashCanonicalId, isCanonicalId } from "@karst/crypto";

export interface RetainedStylesheetImport {
  readonly specifier: string;
  readonly virtualPath: string;
  readonly contentId: `b3:${string}`;
}

export interface RetainedStylesheet {
  readonly canonicalCss: string;
  readonly imports: readonly RetainedStylesheetImport[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const DOMAIN = "stylesheet-nf-v1";

/** Existing stylesheet identity preimage: big-endian uint32 length-prefixed UTF-8 fields. */
export function encodeRetainedStylesheet(value: RetainedStylesheet): Uint8Array {
  const strings = [DOMAIN, value.canonicalCss, String(value.imports.length)];
  for (const item of value.imports) {
    if (!isCanonicalId("b3:", item.contentId))
      throw new TypeError("invalid stylesheet import content id");
    strings.push(item.specifier, item.virtualPath, item.contentId);
  }
  const encoded = strings.map((value) => {
    if (typeof value !== "string")
      throw new TypeError("stylesheet identity requires UTF-8 strings");
    const bytes = encoder.encode(value);
    if (decoder.decode(bytes) !== value) throw new TypeError("invalid stylesheet identity UTF-8");
    return bytes;
  });
  const byteLength = encoded.reduce((total, value) => total + 4 + value.byteLength, 0);
  const output = new Uint8Array(byteLength);
  const view = new DataView(output.buffer);
  let offset = 0;
  for (const value of encoded) {
    view.setUint32(offset, value.byteLength);
    offset += 4;
    output.set(value, offset);
    offset += value.byteLength;
  }
  return output;
}

/** Checks retained normalized CSS/import bytes; source semantics were certified by the gate. */
export function decodeRetainedStylesheet(
  bytes: Uint8Array,
  expectedId: string,
): RetainedStylesheet {
  if (
    !(bytes instanceof Uint8Array) ||
    !isCanonicalId("b3:", expectedId) ||
    hashCanonicalId("b3:", bytes) !== expectedId
  ) {
    throw new TypeError("retained stylesheet identity mismatch");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const read = (): string => {
    if (offset + 4 > bytes.length) throw new TypeError("truncated stylesheet identity field");
    const length = view.getUint32(offset);
    offset += 4;
    if (offset + length > bytes.length) throw new TypeError("truncated stylesheet identity text");
    const value = decoder.decode(bytes.subarray(offset, offset + length));
    offset += length;
    return value;
  };
  if (read() !== DOMAIN) throw new TypeError("invalid stylesheet identity domain");
  const canonicalCss = read();
  const rawCount = read();
  const count = Number(rawCount);
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    String(count) !== rawCount ||
    count > (bytes.length - offset) / 12
  )
    throw new TypeError("invalid stylesheet import count");
  const imports: RetainedStylesheetImport[] = [];
  for (let i = 0; i < count; i++) {
    const specifier = read(),
      virtualPath = read(),
      contentId = read();
    if (!isCanonicalId("b3:", contentId))
      throw new TypeError("invalid stylesheet import content id");
    imports.push(Object.freeze({ specifier, virtualPath, contentId }));
  }
  if (offset !== bytes.length) throw new TypeError("trailing stylesheet identity bytes");
  return Object.freeze({ canonicalCss, imports: Object.freeze(imports) });
}
