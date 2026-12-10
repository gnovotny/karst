import { describe, expect, it } from "vitest";

import { CONVERSATION_PATHS_V1 } from "@karst/chat/protocol";

import { PROJECT_BROWSER_PATHS_V1 } from "../src/project-browser-protocol";
import {
  decodeStreamMuxClientFrame,
  decodeStreamMuxControlBatch,
  decodeStreamMuxServerFrame,
  encodeStreamMuxFrame,
  isStreamMuxRoute,
  splitStreamMuxText,
  STREAM_MUX_DATA_MAX_UNITS,
  STREAM_MUX_ROUTES,
  StreamMuxProtocolError,
  type StreamMuxClientFrame,
  type StreamMuxServerFrame,
} from "../src/stream-mux-protocol";

const MUX = "0123456789abcdef0123456789abcdef";

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof StreamMuxProtocolError) return error.code;
    throw error;
  }
  return undefined;
}

describe("stream mux frames", () => {
  it("round-trips every frame", () => {
    const server: StreamMuxServerFrame[] = [
      { t: "hello", v: 1, mux: MUX },
      { t: "open", s: 1, status: 200, headers: [["content-type", "text/event-stream"]] },
      { t: "data", s: 1, d: "data: x\n\n" },
      { t: "close", s: 1 },
      { t: "close", s: 2, error: "mux-path-refused" },
    ];
    for (const frame of server)
      expect(decodeStreamMuxServerFrame(encodeStreamMuxFrame(frame))).toEqual(frame);
    const client: StreamMuxClientFrame[] = [
      { t: "open", s: 1, method: "GET", path: "/__karst/project/events", headers: [] },
      {
        t: "open",
        s: 2,
        method: "POST",
        path: "/_server/query-refresh",
        headers: [["content-type", "application/json"]],
        body: '{"bindings":[]}',
      },
      { t: "close", s: 1 },
    ];
    for (const frame of client)
      expect(decodeStreamMuxClientFrame(JSON.parse(encodeStreamMuxFrame(frame)))).toEqual(frame);
    const batch = { mux: MUX, frames: client };
    expect(decodeStreamMuxControlBatch(JSON.parse(encodeStreamMuxFrame(batch)))).toEqual(batch);
  });

  it("refuses unknown types, extra or missing fields, bad ids and oversize data", () => {
    const refused = [
      '{"t":"ping","s":1}',
      '{"t":"data","s":1,"d":"x","extra":1}',
      '{"t":"data","s":1}',
      '{"t":"data","s":0,"d":"x"}',
      '{"t":"data","s":1.5,"d":"x"}',
      '{"t":"data","s":"1","d":"x"}',
      '{"t":"data","s":1,"d":""}',
      `{"t":"data","s":1,"d":"${"a".repeat(STREAM_MUX_DATA_MAX_UNITS + 1)}"}`,
      '{"t":"hello","v":1,"mux":"short"}',
      '{"t":"open","s":1,"status":101,"headers":[]}',
      '{"t":"open","s":1,"status":200,"headers":[["Content-Type","x"]]}',
      '{"t":"open","s":1,"status":200,"headers":[["transfer-encoding","chunked"]]}',
      '{"t":"close","s":1,"error":"Not A Code"}',
      "not json",
    ];
    for (const text of refused)
      expect(
        code(() => decodeStreamMuxServerFrame(text)),
        text,
      ).toBe("mux-frame-invalid");
    expect(
      code(() =>
        decodeStreamMuxClientFrame({
          t: "open",
          s: 1,
          method: "GET",
          path: "/x",
          headers: [],
          body: "",
        }),
      ),
    ).toBe("mux-frame-invalid");
    expect(
      code(() =>
        decodeStreamMuxClientFrame({ t: "open", s: 1, method: "PUT", path: "/x", headers: [] }),
      ),
    ).toBe("mux-frame-invalid");
    expect(code(() => decodeStreamMuxClientFrame({ t: "close", s: 1, error: "x" }))).toBe(
      "mux-frame-invalid",
    );
  });

  it("allows exactly the three stream routes", () => {
    expect(STREAM_MUX_ROUTES.map((route) => route.path)).toEqual([
      PROJECT_BROWSER_PATHS_V1.events,
      CONVERSATION_PATHS_V1.events,
      "/_server/query-refresh",
    ]);
    expect(isStreamMuxRoute("GET", "/__karst/project/events")).toBe(true);
    expect(isStreamMuxRoute("POST", "/_server/query-refresh")).toBe(true);
    expect(isStreamMuxRoute("POST", "/__karst/project/events")).toBe(false);
    expect(isStreamMuxRoute("GET", "/__karst/project/events?x=1")).toBe(false);
    expect(isStreamMuxRoute("GET", "/__karst/project/../project/events")).toBe(false);
    expect(isStreamMuxRoute("GET", "/__karst/conversations")).toBe(false);
  });

  it("refuses a whole batch for one bad frame", () => {
    const good = { t: "open", s: 1, method: "GET", path: "/__karst/project/events", headers: [] };
    expect(
      code(() => decodeStreamMuxControlBatch({ mux: MUX, frames: [good, { t: "close", s: -1 }] })),
    ).toBe("mux-batch-invalid");
    expect(code(() => decodeStreamMuxControlBatch({ mux: MUX, frames: [good, good] }))).toBe(
      "mux-batch-invalid",
    );
    expect(code(() => decodeStreamMuxControlBatch({ mux: MUX, frames: [] }))).toBe(
      "mux-batch-invalid",
    );
    expect(code(() => decodeStreamMuxControlBatch({ mux: "x", frames: [good] }))).toBe(
      "mux-batch-invalid",
    );
    expect(code(() => decodeStreamMuxControlBatch({ mux: MUX, frames: [good], x: 1 }))).toBe(
      "mux-batch-invalid",
    );
  });

  it("splits text without breaking surrogate pairs or bytes", () => {
    const text = `${"a".repeat(3)}😀b😀😀`;
    for (const max of [2, 3, 4, 5, 7]) {
      const pieces = splitStreamMuxText(text, max);
      expect(pieces.join("")).toBe(text);
      for (const piece of pieces) {
        expect(piece.length).toBeLessThanOrEqual(max);
        expect(piece.length).toBeGreaterThan(0);
        // A lone surrogate would encode as U+FFFD and change the bytes.
        expect(new TextDecoder().decode(new TextEncoder().encode(piece))).toBe(piece);
      }
      const bytes = pieces.map((piece) => new TextEncoder().encode(piece));
      const joined = new Uint8Array(bytes.reduce((sum, part) => sum + part.byteLength, 0));
      let at = 0;
      for (const part of bytes) {
        joined.set(part, at);
        at += part.byteLength;
      }
      expect(joined).toEqual(new TextEncoder().encode(text));
    }
    expect(splitStreamMuxText("")).toEqual([]);
  });
});
