import { afterEach, describe, expect, it, vi } from "vitest";

import { readClosedSse, type ClosedSseBounds, type ClosedSseRecord } from "../src/closed-sse";

const encoder = new TextEncoder();
const MIB = 1024 * 1024;
/** The release-event bound: one immutable asset. */
const RAISED = 8 * MIB;

afterEach(() => {
  vi.restoreAllMocks();
});

function sse(
  chunks: readonly Uint8Array[],
  headers: Record<string, string> = { "content-type": "text/event-stream" },
): Response {
  let next = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (next < chunks.length) controller.enqueue(chunks[next++]!);
        else controller.close();
      },
    }),
    { headers },
  );
}

function split(bytes: Uint8Array, size: number): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.byteLength; at += size) chunks.push(bytes.slice(at, at + size));
  return chunks;
}

async function readAll(response: Response, bounds: ClosedSseBounds): Promise<ClosedSseRecord[]> {
  const out: ClosedSseRecord[] = [];
  for await (const record of readClosedSse(response, bounds, (value) => String(value), "test"))
    out.push(record);
  return out;
}

const wide: ClosedSseBounds = { maxEventBytes: RAISED, maxFieldBytes: RAISED };
const frame = (data: string, id = "e1", event = "release") =>
  `id: ${id}\nevent: ${event}\ndata: ${data}\n\n`;

describe("closed SSE parser", () => {
  it("parses events however the bytes are chunked", async () => {
    const text = frame("one") + ": comment\n" + frame("two\ndata: lines", "e2", "other") + "\n";
    const bytes = encoder.encode(text);
    for (const size of [1, 2, 3, 7, bytes.byteLength]) {
      expect(await readAll(sse(split(bytes, size)), wide)).toEqual([
        { id: "e1", event: "release", data: "one" },
        { id: "e2", event: "other", data: "two\nlines" },
      ]);
    }
  });

  it("accepts CRLF lines, also when the pair is split across chunks", async () => {
    const bytes = encoder.encode("id: e1\r\nevent: release\r\ndata: x\r\n\r\n");
    expect(await readAll(sse(split(bytes, 1)), wide)).toEqual([
      { id: "e1", event: "release", data: "x" },
    ]);
    expect(await readAll(sse([bytes]), wide)).toEqual([{ id: "e1", event: "release", data: "x" }]);
  });

  it("decodes a multi-byte character split across chunks, and refuses invalid UTF-8", async () => {
    const text = frame("café € \u{1F600}");
    expect(await readAll(sse(split(encoder.encode(text), 1)), wide)).toEqual([
      { id: "e1", event: "release", data: "café € \u{1F600}" },
    ]);
    const invalid = Uint8Array.from([
      ...encoder.encode("id: e1\nevent: release\ndata: "),
      0xc3,
      0x28,
      0x0a,
      0x0a,
    ]);
    await expect(readAll(sse(split(invalid, 2)), wide)).rejects.toThrow();
  });

  it("refuses a malformed stream with the closed grammar's errors", async () => {
    await expect(
      readAll(new Response("x", { headers: { "content-type": "text/plain" } }), wide),
    ).rejects.toThrow(/invalid/);
    await expect(
      readAll(sse([encoder.encode("id: e1\nevent: release\ndata: x\n")]), wide),
    ).rejects.toThrow(/mid-event/);
    await expect(
      readAll(sse([encoder.encode("id: e1\nevent: release\n\n")]), wide),
    ).rejects.toThrow(/incomplete/);
    await expect(readAll(sse([encoder.encode("retry: 5\n\n")]), wide)).rejects.toThrow(
      /not allowed/,
    );
    await expect(readAll(sse([encoder.encode("id: a\nid: b\n")]), wide)).rejects.toThrow(
      /id field/,
    );
  });

  it("holds the field bound exactly: a line of that many bytes, newline included, passes and one more is refused", async () => {
    const maxFieldBytes = 64;
    const bounds = { maxEventBytes: 4096, maxFieldBytes };
    const withData = (bytes: number) =>
      `id: e1\nevent: release\ndata: ${"a".repeat(bytes - "data: ".length - 1)}\n\n`;
    for (const chunk of [1, 5, 4096]) {
      expect(
        await readAll(sse(split(encoder.encode(withData(maxFieldBytes)), chunk)), bounds),
      ).toHaveLength(1);
      await expect(
        readAll(sse(split(encoder.encode(withData(maxFieldBytes + 1)), chunk)), bounds),
      ).rejects.toThrow(/field bound/);
    }
    // A pending line already past the bound is refused before its terminator arrives.
    await expect(
      readAll(sse([encoder.encode(`data: ${"a".repeat(maxFieldBytes)}`)]), bounds),
    ).rejects.toThrow(/field bound/);
  });

  it("holds the event bound exactly across all of an event's lines", async () => {
    const lines = "id: e1\nevent: release\n";
    const bounds = (maxEventBytes: number) => ({ maxEventBytes, maxFieldBytes: maxEventBytes });
    const sized = (total: number) =>
      `${lines}data: ${"a".repeat(total - lines.length - "data: ".length - 2)}\n\n`;
    const total = 200;
    expect(encoder.encode(sized(total)).byteLength).toBe(total);
    expect(await readAll(sse(split(encoder.encode(sized(total)), 9)), bounds(total))).toHaveLength(
      1,
    );
    await expect(
      readAll(sse(split(encoder.encode(sized(total)), 9)), bounds(total - 1)),
    ).rejects.toThrow(/event bound/);
    // Each event is counted from its own first line.
    expect(
      await readAll(sse([encoder.encode(sized(total) + sized(total))]), bounds(total)),
    ).toHaveLength(2);
  });

  it("accepts an event up to the raised bound (one immutable asset) and refuses one above it", async () => {
    const fixed = "id: e1\nevent: release\ndata: ".length + "\n\n".length;
    const atBound = frame("x".repeat(RAISED - fixed));
    expect(encoder.encode(atBound).byteLength).toBe(RAISED);
    const records = await readAll(sse(split(encoder.encode(atBound), 64 * 1024)), wide);
    expect(records).toHaveLength(1);
    expect(records[0]!.data.length).toBe(RAISED - fixed);
    const above = frame("x".repeat(RAISED - fixed + 1));
    await expect(readAll(sse(split(encoder.encode(above), 64 * 1024)), wide)).rejects.toThrow(
      /bound/,
    );
  });

  // The parser used to re-scan, re-slice and re-encode its whole pending line on every chunk. These
  // assertions count the work instead of timing it: each chunk is scanned for the terminator once
  // (never the accumulated line), nothing is encoded, and a line is decoded once.
  describe("linear work", () => {
    async function measure(lineBytes: number, chunkSize: number) {
      const bytes = encoder.encode(frame("y".repeat(lineBytes)));
      const chunks = split(bytes, chunkSize);
      const response = sse(chunks);
      const scans: number[] = [];
      const indexOf = Uint8Array.prototype.indexOf;
      vi.spyOn(Uint8Array.prototype, "indexOf").mockImplementation(function (
        this: Uint8Array,
        ...args: Parameters<typeof indexOf>
      ) {
        scans.push(this.byteLength);
        return indexOf.apply(this, args);
      });
      const encodes = vi.spyOn(TextEncoder.prototype, "encode");
      const decoded: number[] = [];
      const decode = TextDecoder.prototype.decode;
      vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (
        this: TextDecoder,
        input?: AllowSharedBufferSource,
      ) {
        decoded.push(input === undefined ? 0 : (input as Uint8Array).byteLength);
        return decode.call(this, input);
      });
      const records = await readAll(response, wide);
      vi.restoreAllMocks();
      return {
        records,
        chunks: chunks.length,
        scans,
        encodeCalls: encodes.mock.calls.length,
        decoded,
        total: bytes.byteLength,
      };
    }

    it("scans each chunk once, never re-encodes, and decodes each line once", async () => {
      const chunkSize = 64;
      const { records, chunks, scans, encodeCalls, decoded, total } = await measure(
        256 * 1024,
        chunkSize,
      );
      expect(records).toHaveLength(1);
      expect(chunks).toBeGreaterThan(4000);
      expect(encodeCalls).toBe(0);
      // Each scan covers one chunk at most (never the pending line); one scan per chunk plus one per extra line end.
      expect(Math.max(...scans)).toBeLessThanOrEqual(chunkSize);
      expect(scans.length).toBeLessThanOrEqual(chunks + 4);
      expect(scans.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThanOrEqual(
        total + 4 * chunkSize,
      );
      // Four lines in the stream (id, event, data, blank), each decoded once.
      expect(decoded).toHaveLength(4);
      expect(decoded.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThanOrEqual(total);
    });

    it("does work proportional to the stream: 8 times the line costs 8 times the scans", async () => {
      const small = await measure(32 * 1024, 64);
      const large = await measure(256 * 1024, 64);
      expect(large.scans.length / small.scans.length).toBeLessThan(9);
      expect(
        large.scans.reduce((sum, bytes) => sum + bytes, 0) /
          small.scans.reduce((sum, bytes) => sum + bytes, 0),
      ).toBeLessThan(9);
    });
  });
});
