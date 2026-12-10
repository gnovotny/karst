// A stand-in for the image's fzstd (`supervisor.test.ts`), decoding with Node's zstd.
import { zstdDecompressSync } from "node:zlib";

export function decompress(bytes) {
  return new Uint8Array(zstdDecompressSync(bytes));
}
