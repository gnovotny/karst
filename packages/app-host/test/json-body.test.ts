import { afterEach, describe, expect, it, vi } from "vitest";

import {
  JsonBodyTooLargeError,
  MAX_JSON_BODY_BYTES,
  readJsonBody,
  type HttpBodySource,
} from "../src/json-body.js";

interface Probe {
  pulled: number;
  cancelled: boolean;
}

/** A request whose body is pulled chunk by chunk; `probe` records pulls and cancellation. */
function request(
  chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  headers: Readonly<Record<string, string>> = {},
  probe: Probe = { pulled: 0, cancelled: false },
): HttpBodySource {
  const iterator = (
    Symbol.asyncIterator in chunks
      ? (chunks as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
      : (chunks as Iterable<Uint8Array>)[Symbol.iterator]()
  ) as AsyncIterator<Uint8Array> | Iterator<Uint8Array>;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await iterator.next();
        if (next.done === true) {
          controller.close();
          return;
        }
        probe.pulled += 1;
        controller.enqueue(next.value);
      },
      cancel() {
        probe.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { headers, body };
}

function jsonAtByteLength(bytes: number): string {
  const shell = '{"value":""}';
  return `{"value":"${"a".repeat(bytes - Buffer.byteLength(shell))}"}`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bounded JSON request body reader", () => {
  it("owns a fixed 8 MiB ceiling", () => {
    expect(MAX_JSON_BODY_BYTES).toBe(8 * 1024 * 1024);
  });

  it("accepts an exact-limit Content-Length body", async () => {
    const raw = jsonAtByteLength(MAX_JSON_BODY_BYTES);

    const value = await readJsonBody(
      request([Buffer.from(raw)], { "content-length": String(MAX_JSON_BODY_BYTES) }),
    );

    expect(value).toEqual({
      value: "a".repeat(MAX_JSON_BODY_BYTES - Buffer.byteLength('{"value":""}')),
    });
  });

  it("rejects limit+1 Content-Length before reading", async () => {
    const probe: Probe = { pulled: 0, cancelled: false };
    const req = request(
      [Buffer.from("{}")],
      { "content-length": String(MAX_JSON_BODY_BYTES + 1) },
      probe,
    );

    await expect(readJsonBody(req)).rejects.toMatchObject({
      code: "KST_REQUEST_BODY_TOO_LARGE",
      fault: "user",
      repair: { id: "reduce-request-size" },
    });
    expect(probe.pulled).toBe(0);
  });

  it("accepts chunked input whose cumulative byte count is exactly the limit", async () => {
    const raw = Buffer.from(jsonAtByteLength(MAX_JSON_BODY_BYTES));
    const split = Math.floor(raw.byteLength / 2);

    const value = await readJsonBody(request([raw.subarray(0, split), raw.subarray(split)]));

    expect(value).toHaveProperty("value");
    expect((value as { value: string }).value).toHaveLength(
      MAX_JSON_BODY_BYTES - Buffer.byteLength('{"value":""}'),
    );
  });

  it("rejects the first chunk that crosses the cumulative limit and cancels the rest", async () => {
    const probe: Probe = { pulled: 0, cancelled: false };
    const req = request(
      [Buffer.alloc(MAX_JSON_BODY_BYTES, 0x20), Buffer.from("x"), Buffer.from("must-not-be-read")],
      {},
      probe,
    );

    await expect(readJsonBody(req)).rejects.toBeInstanceOf(JsonBodyTooLargeError);
    expect(probe.pulled).toBe(2);
    expect(probe.cancelled).toBe(true);
  });

  it("reads an absent body as the empty object", async () => {
    await expect(readJsonBody({ headers: {}, body: null })).resolves.toEqual({});
  });

  it("uses fatal UTF-8 decoding", async () => {
    await expect(readJsonBody(request([Uint8Array.of(0xc3, 0x28)]))).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it("preserves the existing empty-body object", async () => {
    await expect(readJsonBody(request([]))).resolves.toEqual({});
  });

  it("rejects malformed JSON for the caller's boundary adapter", async () => {
    await expect(readJsonBody(request([Buffer.from("{not-json")]))).rejects.toBeInstanceOf(
      SyntaxError,
    );
  });

  it("propagates reader stream errors for the caller's boundary adapter", async () => {
    const boom = new Error("stream failed");
    const chunks = (async function* () {
      yield Buffer.from("{");
      throw boom;
    })();

    await expect(readJsonBody(request(chunks))).rejects.toBe(boom);
  });
});
