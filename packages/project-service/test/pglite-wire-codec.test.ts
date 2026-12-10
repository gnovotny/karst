import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import {
  encodePGliteTransportFrame,
  ownPGliteTransportReply,
  PGliteTransportFrameDecoder,
} from "../src/pglite-protocol.js";

function decodeOne(bytes: Uint8Array): unknown {
  const decoder = new PGliteTransportFrameDecoder();
  const frames = decoder.push(bytes);
  decoder.finish();
  expect(frames).toHaveLength(1);
  return frames[0];
}

it("preserves SQL wire values across a separate Node process", async () => {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("./fixtures/pglite-wire-child.ts", import.meta.url))],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk) => stdout.push(chunk));
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const bytes = Uint8Array.from([0, 1, 127, 255]);
  const slice = Buffer.from([9, 8, 7, 6]).subarray(1, 3);
  const nested = Object.defineProperty({}, "__proto__", { value: "literal", enumerable: true });
  child.stdin.end(
    encodePGliteTransportFrame({
      revision: 1,
      kind: "query",
      requestId: 7,
      connectionId: "c7",
      sql: "select $1",
      params: [
        bytes,
        slice,
        new Date("2026-09-09T10:11:12.345Z"),
        9_007_199_254_740_993n,
        nested,
        undefined,
        -0,
        NaN,
        Infinity,
      ],
    }),
  );
  const timeout = setTimeout(() => child.kill("SIGTERM"), 10_000);
  let exitCode: number | null;
  try {
    exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  expect(exitCode, Buffer.concat(stderr).toString("utf8")).toBe(0);
  const reply = ownPGliteTransportReply(decodeOne(Buffer.concat(stdout)));
  expect(reply.ok).toBe(true);
  if (!reply.ok) return;
  const received = (reply.value as { rows: { received: unknown[] }[] }).rows[0]!.received;
  expect(received[0]).toEqual(bytes);
  expect(Buffer.isBuffer(received[1])).toBe(true);
  expect(received[1]).toEqual(slice);
  expect(received[2]).toBeInstanceOf(Date);
  expect((received[2] as Date).toISOString()).toBe("2026-09-09T10:11:12.345Z");
  expect(received[3]).toBe(9_007_199_254_740_993n);
  expect(Object.hasOwn(received[4]!, "__proto__")).toBe(true);
  expect((received[4] as Record<string, unknown>).__proto__).toBe("literal");
  expect(received[5]).toBeUndefined();
  expect(Object.is(received[6], -0)).toBe(true);
  expect(Number.isNaN(received[7])).toBe(true);
  expect(received[8]).toBe(Infinity);
}, 15_000);

it("refuses unsupported graphs and malformed tagged values", () => {
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  expect(() => encodePGliteTransportFrame(cyclic)).toThrow(TypeError);
  expect(() => encodePGliteTransportFrame(new Array(1))).toThrow(TypeError);
  expect(() => encodePGliteTransportFrame(new Date(NaN))).toThrow(TypeError);
  expect(() =>
    encodePGliteTransportFrame(
      Object.defineProperty({}, "value", {
        enumerable: true,
        get() {
          return "side effect";
        },
      }),
    ),
  ).toThrow(TypeError);
  const malformed = (value: unknown): Buffer => {
    const body = Buffer.from(JSON.stringify(["karst.pglite.portable-frame.v1", value]));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.byteLength);
    return Buffer.concat([header, body]);
  };
  expect(() =>
    decodeOne(
      malformed([
        "record",
        [
          ["a", ["null"]],
          ["a", ["null"]],
        ],
      ]),
    ),
  ).toThrow(TypeError);
  expect(() => decodeOne(malformed(["uint8", "@@"]))).toThrow(TypeError);
  expect(() => decodeOne(malformed(["unknown"]))).toThrow(TypeError);
});
