// Node-semantics `Request`, `Response` and `Headers` for the browser runtime.
// Browser-safe: no Node import.
//
// Problem: in a browser Worker, `new Request(url, { headers })` drops Cookie, Host, Origin and
// Referer (forbidden request headers) and `new Response(body, { headers })` drops Set-Cookie.
// Node's undici applies no such filtering, and Karst's fetch-style HTTP code reads and writes
// exactly those headers. A directly constructed `Headers` keeps every name in both.
//
// These classes extend the native ones and keep their own, unfiltered `Headers`; everything else
// (body, signal, URL, cloning of the body, `formData()`) is the native implementation, so bodies
// stay browser-native `ReadableStream`s that the transport can transfer. Differences from the
// native classes, each matching Node:
// - When native Request has no body streams (Firefox), its Body methods use a native Response.
// - `headers` keeps every name; a `Response.error()`/`Response.redirect()` response's headers and
//   `clone()`s of those are immutable (`TypeError("immutable")`).
// - A string URL must be absolute: Node has no base URL.
// - A body that is an async iterable and not a native stream (node-core `stream/web` streams,
//   Node `Readable`s) is read into a native byte stream, as undici does; it must not be locked.
// - `instanceof` accepts any native instance, so a native `Response` (browser-node's `fetch`)
//   is a `Response`, as every `fetch` result is in Node. Only the type matches: such a response
//   was built natively, so the browser already dropped its Set-Cookie headers, and nothing here
//   restores them.
//
// One set exists per realm: a bundled copy evaluated after `installFetchClasses` reuses it, so
// `instanceof` agrees across copies.

const KEY = Symbol.for("karst.browser.fetch-classes");
const REQUEST_INIT = Object.freeze([
  "method",
  "headers",
  "body",
  "referrer",
  "referrerPolicy",
  "mode",
  "credentials",
  "cache",
  "redirect",
  "integrity",
  "keepalive",
  "signal",
  "duplex",
  "priority",
  "window",
]);
const isInstance = Function.prototype[Symbol.hasInstance];

function define(realm) {
  const NativeRequest = realm.Request;
  const NativeResponse = realm.Response;
  const NativeHeaders = realm.Headers;
  const NativeReadableStream = realm.ReadableStream;
  const nativeRequestHeaders = Object.getOwnPropertyDescriptor(
    NativeRequest.prototype,
    "headers",
  ).get;
  const nativeResponseHeaders = Object.getOwnPropertyDescriptor(
    NativeResponse.prototype,
    "headers",
  ).get;
  const nativeBodies = [
    realm.ArrayBuffer,
    realm.Blob,
    realm.FormData,
    realm.URLSearchParams,
    NativeReadableStream,
  ].filter((type) => typeof type === "function");
  const encoder = new TextEncoder();
  const immutable = new WeakSet();
  const headersOf = new WeakMap();
  const requestBodies = new WeakMap();
  const nativeRequestStreams = "body" in NativeRequest.prototype;

  /** A native Firefox request exposes bytes only through its consuming Body methods. */
  function nativeRequestBody(request) {
    const copy = new NativeRequest(request);
    return new NativeReadableStream(
      {
        async pull(controller) {
          try {
            const bytes = new Uint8Array(await copy.arrayBuffer());
            if (bytes.byteLength > 0) controller.enqueue(bytes);
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      },
      { highWaterMark: 0 },
    );
  }

  function writable(headers) {
    if (immutable.has(headers)) throw new TypeError("immutable");
  }

  class Headers extends NativeHeaders {
    static [Symbol.hasInstance](value) {
      return isInstance.call(NativeHeaders, value);
    }

    append(name, value) {
      writable(this);
      return super.append(name, value);
    }

    set(name, value) {
      writable(this);
      return super.set(name, value);
    }

    delete(name) {
      writable(this);
      return super.delete(name);
    }
  }

  function frozen(headers) {
    immutable.add(headers);
    return headers;
  }

  /** Gives a native instance this module's prototype and `headers`. */
  function adopt(message, prototype, headers) {
    Object.setPrototypeOf(message, prototype);
    headersOf.set(message, headers);
    return message;
  }

  /** The Content-Type the native constructor derived from the body, when `headers` names none. */
  function bodyType(headers, nativeHeaders) {
    if (headers.has("content-type")) return;
    const type = nativeHeaders.get("content-type");
    if (type !== null) headers.set("content-type", type);
  }

  /** A copy of one byte chunk: a byte stream's `enqueue` detaches the buffer it is given. */
  function chunkBytes(chunk) {
    if (typeof chunk === "string") return encoder.encode(chunk);
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk.slice(0));
    if (ArrayBuffer.isView(chunk))
      return new Uint8Array(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    throw new TypeError("a body chunk must be a string, an ArrayBuffer or an ArrayBufferView");
  }

  /** undici's `ReadableStreamFrom`: a native byte stream over an async iterable. */
  function streamFrom(iterable) {
    let iterator;
    return new NativeReadableStream({
      type: "bytes",
      start() {
        iterator = iterable[Symbol.asyncIterator]();
      },
      async pull(controller) {
        for (;;) {
          const { done, value } = await iterator.next();
          if (done) {
            controller.close();
            controller.byobRequest?.respond(0);
            return;
          }
          const bytes = chunkBytes(value);
          if (bytes.byteLength > 0) {
            controller.enqueue(bytes);
            return;
          }
        }
      },
      async cancel(reason) {
        await iterator.return?.(reason);
      },
    });
  }

  /** A body the native constructors take as Node does. */
  function nodeBody(body) {
    if (body === null || typeof body !== "object") return body;
    if (ArrayBuffer.isView(body) || nativeBodies.some((type) => body instanceof type)) return body;
    if (typeof body[Symbol.asyncIterator] !== "function") return body;
    if (body.locked === true)
      throw new TypeError("Response body object should not be disturbed or locked");
    return streamFrom(body);
  }

  /** Node resolves no relative URL: there is no base. */
  function absolute(input) {
    const href = String(input);
    if (!URL.canParse(href)) throw new TypeError(`Failed to parse URL from ${href}`);
    return href;
  }

  class Request extends NativeRequest {
    static [Symbol.hasInstance](value) {
      return isInstance.call(NativeRequest, value);
    }

    // oxlint-disable-next-line typescript/no-useless-default-assignment -- Request.length is 1, per the Fetch standard
    constructor(input, init = undefined) {
      const fromRequest = isInstance.call(NativeRequest, input);
      if (!fromRequest) input = absolute(input);
      let options = init;
      let headers;
      if (init !== undefined && init !== null) {
        const given = init.headers;
        const body = init.body;
        const converted = nodeBody(body);
        if (given !== undefined) headers = new Headers(given);
        if (!nativeRequestStreams || given !== undefined || converted !== body) {
          // A materialized copy: the native constructor reads the same, already-converted members.
          options = {};
          for (const key of REQUEST_INIT) {
            const value = key === "headers" ? headers : key === "body" ? converted : init[key];
            if (value !== undefined) options[key] = value;
          }
        }
      }
      headers ??= new Headers(fromRequest ? input.headers : undefined);
      if (!nativeRequestStreams) {
        const supplied = nodeBody(options?.body);
        const inherited = supplied == null && fromRequest ? requestBodies.get(input) : undefined;
        const nativeSource =
          supplied == null &&
          fromRequest &&
          inherited === undefined &&
          input.method !== "GET" &&
          input.method !== "HEAD";
        const hasBody = supplied != null || inherited?.response.body != null || nativeSource;
        if (supplied instanceof NativeReadableStream) {
          if (options?.duplex !== "half" || options?.keepalive)
            throw new TypeError("a streamed request requires duplex half and no keepalive");
          if (options?.mode === "no-cors")
            throw new TypeError("a streamed request cannot use no-cors");
        }
        // Native Request still validates method, URL, signal and metadata. A byte marker lets it
        // reject GET/HEAD bodies without stringifying a ReadableStream as Firefox otherwise does.
        super(input, { ...options, body: hasBody ? new Uint8Array(0) : null });
        let body = supplied ?? null;
        if (inherited !== undefined && inherited.response.body !== null) {
          if (inherited.transferred || inherited.response.bodyUsed)
            throw new TypeError("Request body is already used");
          body = inherited.response.body.pipeThrough(new realm.TransformStream());
          inherited.transferred = true;
        } else if (nativeSource) body = nativeRequestBody(input);
        const response = new NativeResponse(body, { headers });
        bodyType(headers, response.headers);
        headersOf.set(this, headers);
        requestBodies.set(this, { response, transferred: false });
        return;
      }
      super(input, options);
      bodyType(headers, nativeRequestHeaders.call(this));
      headersOf.set(this, headers);
    }

    get headers() {
      return headersOf.get(this);
    }

    clone() {
      const body = requestBodies.get(this);
      const response = body?.response.clone();
      const copy = adopt(super.clone(), Request.prototype, new Headers(this.headers));
      if (response !== undefined) requestBodies.set(copy, { response, transferred: false });
      return copy;
    }
  }
  // Node reports the only supported duplex mode; Chrome's Request has no such getter.
  if (!("duplex" in NativeRequest.prototype)) {
    Object.defineProperty(Request.prototype, "duplex", {
      get() {
        return "half";
      },
      configurable: true,
      enumerable: true,
    });
  }
  if (!nativeRequestStreams) {
    Object.defineProperties(Request.prototype, {
      body: {
        get() {
          return requestBodies.get(this).response.body;
        },
        configurable: true,
        enumerable: true,
      },
      bodyUsed: {
        get() {
          const state = requestBodies.get(this);
          return state.transferred || state.response.bodyUsed;
        },
        configurable: true,
        enumerable: true,
      },
    });
    for (const method of ["arrayBuffer", "blob", "bytes", "formData", "json", "text"]) {
      if (typeof NativeResponse.prototype[method] !== "function") continue;
      Object.defineProperty(Request.prototype, method, {
        value: function (...args) {
          return requestBodies.get(this).response[method](...args);
        },
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }

  class Response extends NativeResponse {
    static [Symbol.hasInstance](value) {
      return isInstance.call(NativeResponse, value);
    }

    static error() {
      return adopt(NativeResponse.error(), Response.prototype, frozen(new Headers()));
    }

    static redirect(url, status = 302) {
      const native = NativeResponse.redirect(absolute(url), status);
      return adopt(
        native,
        Response.prototype,
        frozen(new Headers(nativeResponseHeaders.call(native))),
      );
    }

    // oxlint-disable-next-line typescript/no-useless-default-assignment -- Response.json.length is 1, per the Fetch standard
    static json(data, init = undefined) {
      const headers = new Headers(init?.headers);
      const native = NativeResponse.json(data, {
        status: init?.status,
        statusText: init?.statusText,
        headers,
      });
      bodyType(headers, nativeResponseHeaders.call(native));
      return adopt(native, Response.prototype, headers);
    }

    constructor(body = null, init) {
      const headers = new Headers(init?.headers);
      super(
        nodeBody(body),
        init === undefined || init === null
          ? init
          : { status: init.status, statusText: init.statusText, headers },
      );
      bodyType(headers, nativeResponseHeaders.call(this));
      headersOf.set(this, headers);
    }

    get headers() {
      return headersOf.get(this);
    }

    clone() {
      const headers = new Headers(this.headers);
      return adopt(
        super.clone(),
        Response.prototype,
        immutable.has(this.headers) ? frozen(headers) : headers,
      );
    }
  }

  return Object.freeze({ Request, Response, Headers });
}

const classes = globalThis[KEY] ?? define(globalThis);
if (globalThis[KEY] === undefined) Object.defineProperty(globalThis, KEY, { value: classes });

export const { Request, Response, Headers } = classes;

/** Makes these classes the realm's `Request`, `Response` and `Headers`, as native globals are defined. */
export function installFetchClasses(target = globalThis) {
  for (const [name, value] of Object.entries(classes)) {
    Object.defineProperty(target, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
}
