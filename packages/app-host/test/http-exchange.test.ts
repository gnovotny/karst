// The host's answer side of one HTTP exchange: finite replies, pull-based
// streamed bodies, reader departure and a route that never answers.
import { describe, expect, it } from "vitest";

import {
  createHostResponse,
  HOST_RESPONSE_HIGH_WATER_BYTES,
  serveHostExchange,
} from "../src/http-exchange.js";

describe("HostResponse", () => {
  it("reports backpressure at the high-water mark and resumes when the reader pulls", async () => {
    const { response, result } = createHostResponse();
    response.open(200, { "content-type": "application/x-ndjson" });
    const answer = await result;
    const chunk = new Uint8Array(HOST_RESPONSE_HIGH_WATER_BYTES / 2);
    expect(response.write(chunk)).toBe(true);
    expect(response.write(chunk)).toBe(false);
    expect(response.bufferedBytes).toBe(HOST_RESPONSE_HIGH_WATER_BYTES);
    let resumed = 0;
    response.onWritable(() => {
      resumed += 1;
    });
    const reader = answer.body!.getReader();
    await reader.read();
    await reader.read();
    expect(resumed).toBeGreaterThan(0);
    expect(response.bufferedBytes).toBe(0);
    const closed = new Promise<void>((resolve) => response.onClosed(resolve));
    response.close();
    expect((await reader.read()).done).toBe(true);
    await closed;
    expect(response.aborted).toBe(false);
  });

  it("aborts and closes when the reader cancels the streamed body", async () => {
    const { response, result } = createHostResponse();
    response.open(200);
    const closed = new Promise<void>((resolve) => response.onClosed(resolve));
    await (await result).body!.cancel();
    await closed;
    expect(response.aborted).toBe(true);
    expect(response.signal.aborted).toBe(true);
    expect(response.write("late")).toBe(false);
  });

  it("aborts when the client's request signal aborts mid-stream", async () => {
    const client = new AbortController();
    const { response, result } = createHostResponse(client.signal);
    response.open(200);
    const reader = (await result).body!.getReader();
    client.abort();
    expect(response.aborted).toBe(true);
    await expect(reader.read()).rejects.toThrow("client went away");
  });

  it("stays uncommitted when the answer cannot be constructed", async () => {
    const { response, result } = createHostResponse();
    expect(() => response.respond(99)).toThrow(RangeError);
    expect(response.committed).toBe(false);
    response.respond(500, { "content-type": "text/plain" }, "failed");
    expect((await result).status).toBe(500);
  });

  it("cuts the exchange when aborted before any status line", async () => {
    const { response, result } = createHostResponse();
    response.abort();
    expect((await result).type).toBe("error");
  });
});

describe("serveHostExchange", () => {
  it("hands a route that returns without answering to the failure answer", async () => {
    const failures: unknown[] = [];
    const answer = await serveHostExchange(
      new Request("http://127.0.0.1/x?y=1", { method: "POST", body: "{}" }),
      async (req) => {
        expect(req.url).toBe("/x?y=1");
      },
      (res, error) => {
        failures.push(error);
        res.respond(500);
      },
    );
    expect(answer.status).toBe(500);
    expect(failures).toHaveLength(1);
  });

  it("resolves a client that left before any answer when the route returns unanswered", async () => {
    const client = new AbortController();
    const request = new Request("http://127.0.0.1/", { signal: client.signal });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answered = serveHostExchange(
      request,
      async () => {
        client.abort();
        await held;
      },
      () => {
        throw new Error("failure answer failed");
      },
    );
    release();
    expect((await answered).type).toBe("error");
  });

  it("cuts the exchange when the failure answer itself throws", async () => {
    const answer = await serveHostExchange(
      new Request("http://127.0.0.1/"),
      async () => {
        throw new Error("route failed");
      },
      () => {
        throw new Error("failure answer failed");
      },
    );
    expect(answer.type).toBe("error");
  });
});
