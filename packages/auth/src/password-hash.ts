// The password hashing seam: Node's argon2id at OWASP's first-choice minimum. The encoded form
// describes its own parameters, so a later change of them keeps existing hashes verifiable.
import { argon2, timingSafeEqual } from "node:crypto";

const ALGORITHM = "argon2id";
const VERSION = 19;
const MEMORY_KIB = 19_456;
const PASSES = 2;
const PARALLELISM = 1;
const SALT_BYTES = 16;
const TAG_BYTES = 32;

const ENCODED = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/u;

interface Argon2Cost {
  readonly memory: number;
  readonly passes: number;
  readonly parallelism: number;
}

function derive(password: string, nonce: Uint8Array, tagLength: number, cost: Argon2Cost) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2(ALGORITHM, { message: password, nonce, tagLength, ...cost }, (error, tag) =>
      error === null ? resolve(tag) : reject(error),
    );
  });
}

const unpadded = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/=+$/u, "");

export async function hashPassword(password: string): Promise<string> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const cost = { memory: MEMORY_KIB, passes: PASSES, parallelism: PARALLELISM };
  const tag = await derive(password, salt, TAG_BYTES, cost);
  return `$${ALGORITHM}$v=${VERSION}$m=${cost.memory},t=${cost.passes},p=${cost.parallelism}$${unpadded(salt)}$${unpadded(tag)}`;
}

/** A stored value this module did not write verifies as false. */
export async function verifyPassword(input: { hash: string; password: string }): Promise<boolean> {
  const match = ENCODED.exec(input.hash);
  if (match === null) return false;
  const expected = Buffer.from(match[5]!, "base64");
  const actual = await derive(input.password, Buffer.from(match[4]!, "base64"), expected.length, {
    memory: Number(match[1]),
    passes: Number(match[2]),
    parallelism: Number(match[3]),
  });
  return timingSafeEqual(actual, expected);
}
