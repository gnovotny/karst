// node:crypto randomness: node-worker fills it from the browser CSPRNG.
// Each case reports shape and range only, so random bytes compare equal under Node.
const crypto = require("crypto");
const { check, checkAsync, report } = require("./common.cjs");

const zero = (bytes) => bytes.every((byte) => byte === 0);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

void (async () => {
  // Past one 65536-byte getRandomValues call.
  check("randomBytes large", () => {
    const bytes = crypto.randomBytes(70_000);
    return [bytes.length, zero(bytes.subarray(65_536))];
  });
  check("randomFillSync range only", () => {
    const bytes = Buffer.alloc(140_000);
    crypto.randomFillSync(bytes, 10, 130_000);
    return [
      zero(bytes.subarray(0, 10)),
      zero(bytes.subarray(10, 130_010)),
      zero(bytes.subarray(130_010)),
    ];
  });
  check("randomFillSync offset view", () => {
    const buffer = new ArrayBuffer(32);
    crypto.randomFillSync(new Uint8Array(buffer, 8, 16));
    const bytes = new Uint8Array(buffer);
    return [zero(bytes.subarray(0, 8)), zero(bytes.subarray(8, 24)), zero(bytes.subarray(24))];
  });
  check("randomFillSync shared view", () =>
    zero(crypto.randomFillSync(new Uint8Array(new SharedArrayBuffer(64)))),
  );
  check("randomUUID", () => {
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    return [UUID.test(first), UUID.test(second), first !== second];
  });
  check("randomInt range", () =>
    Array.from({ length: 200 }, () => crypto.randomInt(10, 20)).every((n) => n >= 10 && n < 20),
  );
  check("randomBytes negative", () => crypto.randomBytes(-1));
  await checkAsync(
    "randomBytes callback",
    () =>
      new Promise((resolve, reject) => {
        crypto.randomBytes(32, (error, bytes) =>
          error ? reject(error) : resolve([bytes.length, zero(bytes)]),
        );
      }),
  );
  await checkAsync(
    "randomFill callback",
    () =>
      new Promise((resolve, reject) => {
        crypto.randomFill(new Uint32Array(8), (error, array) =>
          error ? reject(error) : resolve([array.length, zero(new Uint8Array(array.buffer))]),
        );
      }),
  );
  await checkAsync(
    "randomInt callback",
    () =>
      new Promise((resolve, reject) => {
        crypto.randomInt(5, (error, n) => (error ? reject(error) : resolve(n >= 0 && n < 5)));
      }),
  );
  report();
})();
