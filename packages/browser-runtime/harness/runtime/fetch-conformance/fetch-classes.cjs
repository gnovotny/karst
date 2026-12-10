// Request/Response/Headers as Karst's fetch-style HTTP code uses them.
// Run under Node for the expected answer and in browser-node, after browser boot's
// `installFetchClasses`, for the actual one. Each case records a value or the thrown error's name.
const { Readable } = require("stream");

const results = {};
async function check(name, fn) {
  try {
    results[name] = { value: await fn() };
  } catch (error) {
    results[name] = { error: error?.name ?? String(error) };
  }
}
const list = (headers) => [...headers];
const URL_BASE = "http://127.0.0.1:4100";
const FORBIDDEN = [
  ["cookie", "a=1; b=2"],
  ["host", "app.test:3000"],
  ["origin", "http://app.test:3000"],
  ["referer", "http://app.test:3000/from"],
  ["x-kind", "plain"],
];
const COOKIES = [
  ["set-cookie", "a=1; HttpOnly"],
  ["set-cookie", "b=2; Path=/"],
  ["x-kind", "plain"],
];
const bytes = (text) => new TextEncoder().encode(text);

async function* generated() {
  yield "a";
  yield bytes("b");
  yield new Uint8Array(0);
  yield bytes("c").buffer;
}

// browser-node does not count a pending native body read as live work; hold the loop until RESULT.
const hold = setInterval(() => {}, 1 << 30);
void (async () => {
  // Construction keeps every request header: forbidden names included.
  await check("request headers", () =>
    list(new Request(`${URL_BASE}/p`, { headers: FORBIDDEN }).headers),
  );
  await check("request headers object", () =>
    list(new Request(`${URL_BASE}/p`, { headers: Object.fromEntries(FORBIDDEN) }).headers),
  );
  await check("request clone headers", () =>
    list(new Request(`${URL_BASE}/p`, { headers: FORBIDDEN }).clone().headers),
  );
  await check("request from request", () =>
    list(new Request(new Request(`${URL_BASE}/p`, { headers: FORBIDDEN })).headers),
  );
  await check("request from request with init", async () => {
    const original = new Request(`${URL_BASE}/p`, { headers: FORBIDDEN });
    const rebuilt = new Request(original, { method: "POST", body: "hi" });
    return { headers: list(rebuilt.headers), method: rebuilt.method, body: await rebuilt.text() };
  });
  await check("request from request replaces headers", () =>
    list(
      new Request(new Request(`${URL_BASE}/p`, { headers: FORBIDDEN }), {
        headers: { cookie: "c=3" },
      }).headers,
    ),
  );
  // projectBrowserHttpHandler: a new URL, the incoming headers object, signal and a byte body.
  await check("request rebuilt as the gateway does", async () => {
    const abort = new AbortController();
    const incoming = new Request(`${URL_BASE}/api`, {
      method: "POST",
      headers: [...FORBIDDEN, ["content-type", "application/json"]],
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes('{"a":1}'));
          c.close();
        },
      }),
      duplex: "half",
      signal: abort.signal,
    });
    const chunks = [];
    for await (const chunk of incoming.body) chunks.push(...chunk);
    const rebuilt = new Request(`http://app.test:3000/api?q=1`, {
      method: incoming.method,
      headers: incoming.headers,
      signal: incoming.signal,
      body: new Uint8Array(chunks),
    });
    abort.abort();
    return {
      url: rebuilt.url,
      headers: list(rebuilt.headers),
      json: await rebuilt.json(),
      aborted: rebuilt.signal.aborted,
    };
  });
  await check("request mutable headers", () => {
    const request = new Request(`${URL_BASE}/p`);
    request.headers.set("cookie", "z=9");
    return list(request.headers);
  });
  await check("request relative url", () => new Request("/relative").url);
  await check("request body content type", () => [
    new Request(URL_BASE, { method: "POST", body: "x" }).headers.get("content-type"),
    new Request(URL_BASE, { method: "POST", body: new URLSearchParams("a=1") }).headers.get(
      "content-type",
    ),
    new Request(URL_BASE, {
      method: "POST",
      body: "x",
      headers: { "content-type": "text/csv" },
    }).headers.get("content-type"),
  ]);
  await check("request multipart form", async () => {
    const form = new FormData();
    form.append("name", "value");
    form.append("file", new Blob(["text"], { type: "text/plain" }), "f.txt");
    const parsed = await new Request(URL_BASE, { method: "POST", body: form }).formData();
    return {
      name: parsed.get("name"),
      file: await parsed.get("file").text(),
      fileName: parsed.get("file").name,
    };
  });
  await check("request stream body", async () => {
    const request = new Request(URL_BASE, {
      method: "POST",
      duplex: "half",
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes("streamed"));
          c.close();
        },
      }),
    });
    return { duplex: request.duplex, text: await request.text() };
  });
  await check(
    "request stream body needs duplex",
    () =>
      new Request(URL_BASE, {
        method: "POST",
        body: new ReadableStream({
          start(c) {
            c.close();
          },
        }),
      }).method,
  );
  await check("request async iterable body", async () =>
    new Request(URL_BASE, { method: "POST", duplex: "half", body: generated() }).text(),
  );
  await check("request signal", () => {
    const abort = new AbortController();
    const request = new Request(URL_BASE, { signal: abort.signal });
    abort.abort();
    return request.signal.aborted;
  });
  // oxlint-disable-next-line unicorn/no-invalid-fetch-options -- the case checks that a GET body is refused
  await check("request get body", () => new Request(URL_BASE, { method: "GET", body: "x" }).method);
  await check("request body used", async () => {
    const request = new Request(URL_BASE, { method: "POST", body: "x" });
    await request.text();
    return [
      request.bodyUsed,
      await request.text().then(
        () => "read",
        (error) => error.name,
      ),
    ];
  });

  // Responses keep Set-Cookie; iteration and getSetCookie list each one.
  await check("response set-cookie", () => {
    const response = new Response("ok", { headers: COOKIES });
    return {
      list: list(response.headers),
      cookies: response.headers.getSetCookie(),
      get: response.headers.get("set-cookie"),
    };
  });
  await check("response set after construction", () => {
    const response = new Response("ok");
    response.headers.set("set-cookie", "c=3");
    response.headers.append("set-cookie", "d=4");
    return response.headers.getSetCookie();
  });
  await check("response clone set-cookie", async () => {
    const response = new Response("ok", { headers: COOKIES });
    const copy = response.clone();
    return {
      cookies: copy.headers.getSetCookie(),
      text: await copy.text(),
      original: await response.text(),
    };
  });
  await check("response content type", () => [
    new Response("x").headers.get("content-type"),
    new Response(new Blob(["x"], { type: "a/b" })).headers.get("content-type"),
    new Response(null).headers.get("content-type"),
  ]);
  await check("response stream body", async () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(bytes("s"));
          c.close();
        },
      }),
    ).text(),
  );
  await check("response async iterable body", async () => new Response(generated()).text());
  await check("response locked stream body", () => {
    const stream = new ReadableStream();
    stream.getReader();
    return new Response(stream).status;
  });
  await check("response status", () => {
    const response = new Response(null, { status: 204, statusText: "None" });
    return [response.status, response.statusText, response.ok, response.type, response.body];
  });
  await check("response bad status", () => new Response(null, { status: 600 }).status);
  await check(
    "response null body status with body",
    () => new Response("x", { status: 204 }).status,
  );
  await check("response error", () => {
    const response = Response.error();
    return {
      type: response.type,
      status: response.status,
      instance: response instanceof Response,
      headers: list(response.headers),
    };
  });
  await check("response error headers immutable", () => Response.error().headers.set("x", "1"));
  await check("response json", async () => {
    const response = Response.json({ a: 1 }, { status: 201, headers: { "set-cookie": "a=1" } });
    return {
      status: response.status,
      headers: list(response.headers),
      json: await response.json(),
      instance: response instanceof Response,
    };
  });
  await check("response json content type kept", () =>
    Response.json(1, { headers: { "content-type": "application/x" } }).headers.get("content-type"),
  );
  await check("response json undefined", () => Response.json(undefined).status);
  await check("response redirect", () => {
    const response = Response.redirect(`${URL_BASE}/next`, 303);
    return {
      status: response.status,
      headers: list(response.headers),
      instance: response instanceof Response,
    };
  });
  await check("response redirect immutable", () =>
    Response.redirect(`${URL_BASE}/next`).headers.delete("location"),
  );
  await check("response redirect relative", () => Response.redirect("/next").status);
  await check("response redirect status", () => Response.redirect(`${URL_BASE}/next`, 200).status);
  await check("response form", async () => [
    ...(await new Response(new URLSearchParams("a=1&b=2")).formData()),
  ]);
  // Node bodies: Buffers, node-core web streams (another realm in browser-node) and Readables.
  await check("request buffer body", async () =>
    new Request(URL_BASE, {
      method: "POST",
      body: Buffer.concat([Buffer.from("bu"), Buffer.from("f")]),
    }).text(),
  );
  await check("response stream/web body", async () => {
    const { ReadableStream: NodeReadableStream } = require("stream/web");
    return new Response(
      new NodeReadableStream({
        start(c) {
          c.enqueue(bytes("w"));
          c.close();
        },
      }),
    ).text();
  });
  await check("response Readable.toWeb body", async () =>
    new Response(Readable.toWeb(Readable.from([Buffer.from("t"), Buffer.from("w")]))).text(),
  );
  await check("response Readable body", async () =>
    new Response(Readable.from(["r", Buffer.from("d")])).text(),
  );
  await check(
    "response body is the global ReadableStream",
    () => new Response("x").body instanceof ReadableStream,
  );
  await check(
    "stream/web is the global ReadableStream",
    () => require("stream/web").ReadableStream === ReadableStream,
  );
  await check("Readable.fromWeb response body", async () => {
    let text = "";
    for await (const chunk of Readable.fromWeb(new Response("from web").body))
      text += Buffer.from(chunk).toString();
    return text;
  });

  // Headers alone.
  await check("headers forbidden", () => list(new Headers(FORBIDDEN)));
  await check("headers combine", () => {
    const headers = new Headers();
    headers.append("X-A", " one ");
    headers.append("x-a", "two");
    return [headers.get("x-a"), list(headers)];
  });
  await check("headers invalid name", () => new Headers({ "bad name": "x" }).get("bad name"));
  await check("headers invalid value", () => new Headers({ x: "a\nb" }).get("x"));
  await check("headers set-cookie sorted", () =>
    list(
      new Headers([
        ["set-cookie", "b=2"],
        ["a", "1"],
        ["set-cookie", "a=1"],
      ]),
    ),
  );

  await check("instanceof", () => {
    const request = new Request(URL_BASE);
    const response = new Response("x");
    return [
      request instanceof Request,
      response instanceof Response,
      request.headers instanceof Headers,
      response.headers instanceof Headers,
      request.clone() instanceof Request,
      response.clone() instanceof Response,
      new Request(request) instanceof Request,
    ];
  });
  process.stdout.write(`RESULT ${JSON.stringify(results)}\n`);
})().finally(() => clearInterval(hold));
