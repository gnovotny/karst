import { gzipSync } from "node:zlib";

const encoder = new TextEncoder();

/** An `npm pack`-shaped archive: `package/package.json` holding `manifest`, as a gzipped tar. */
export function npmPackArchive(manifest: Readonly<Record<string, unknown>>): Uint8Array {
  const body = encoder.encode(JSON.stringify(manifest));
  const header = new Uint8Array(512);
  const put = (offset: number, value: string) => header.set(encoder.encode(value), offset);
  put(0, "package/package.json");
  put(100, "0000644\0");
  put(108, "0000000\0");
  put(116, "0000000\0");
  put(124, `${body.length.toString(8).padStart(11, "0")}\0`);
  put(136, "00000000000\0");
  put(148, "        ");
  put(156, "0");
  put(257, "ustar\u000000");
  put(
    148,
    `${header
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, "0")}\0 `,
  );
  return new Uint8Array(
    gzipSync(
      Buffer.concat([
        header,
        body,
        new Uint8Array((512 - (body.length % 512)) % 512),
        new Uint8Array(1024),
      ]),
    ),
  );
}

/** The release's runtime-only archive as test releases hand it out (`runtimeArchive`). */
export const RUNTIME_ARCHIVE = npmPackArchive({ name: "karst", version: "0.0.0-runtime" });
