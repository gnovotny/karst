// PNG images for tests that send pictures through a real Pi, which decodes a sent image (Photon)
// and drops one it cannot read.

import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

/**
 * A `side` x `side` RGB PNG of random pixels, stored uncompressed: its size is fixed by `side`
 * (3 bytes a pixel), and no two calls return the same bytes. Base64.
 */
export function noisePngBase64(side: number): string {
  const row = 1 + side * 3;
  const pixels = randomBytes(row * side);
  // Filter type 0 (none) at the start of each row.
  for (let y = 0; y < side; y += 1) pixels[y * row] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
