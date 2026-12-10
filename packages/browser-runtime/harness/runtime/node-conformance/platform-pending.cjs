// A program whose only remaining work is a pending Web Crypto digest or a Blob or Response body
// read (here over a compression stream) keeps running until it settles: Node runs that work on
// handles and its thread pool. the browser runtime's dependency install awaits a digest and a gunzip
// read after its last download.
const bytes = new Uint8Array(8 << 20);
let seed = 1;
for (let index = 0; index < bytes.length; index++) {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  bytes[index] = seed >>> 24;
}
const through = (data, transform) =>
  new Response(new Blob([data]).stream().pipeThrough(transform)).arrayBuffer();

void crypto.subtle
  .digest("SHA-512", bytes)
  .then((digest) => {
    process.stdout.write(`digest ${digest.byteLength}\n`);
    return through(bytes, new CompressionStream("gzip"));
  })
  .then((gzip) => {
    process.stdout.write(`gzip ${gzip.byteLength < bytes.length + 4096}\n`);
    return through(gzip, new DecompressionStream("gzip"));
  })
  .then((plain) => {
    process.stdout.write(`gunzip ${plain.byteLength}\n`);
    return new Blob([bytes]).arrayBuffer();
  })
  .then((copy) => process.stdout.write(`blob ${copy.byteLength}\n`));
