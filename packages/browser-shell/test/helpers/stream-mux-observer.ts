/**
 * Browser tests' view of a page's stream mux. The page's feed, conversations and query-refresh
 * streams run as virtual streams inside one carrier (`GET /__karst/mux`), opened and closed by
 * control POSTs (`POST /__karst/mux/control`), so a page's network log shows neither their URLs nor
 * their answers. These helpers read the frames instead:
 *
 * - {@link streamMuxOpensOf}: in Node, the `open` frames one Playwright request carries. It keeps
 *   the order of `page.on("request")`, so a recorder can log a virtual open where the direct request
 *   used to be.
 * - {@link addStreamMuxObserver}: an init script that records every virtual stream of the document
 *   (open, head status, close), can hold a path's `data` frames, and can gate each `open` on a
 *   Playwright binding before it reaches the gateway. {@link virtualStreams} reads the record. It
 *   covers one document: a reload starts an empty record, as the old document's streams ended.
 */
import type { Page } from "playwright";
import {
  STREAM_MUX_CONTROL_PATH,
  STREAM_MUX_PATH,
  type StreamMuxClientFrame,
} from "../../src/stream-mux-protocol";

/** An `open` frame as a request record: headers as lowercase names to values. */
export interface StreamMuxOpen {
  readonly s: number;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** One virtual stream of the page's current document, as the page saw it. */
export interface VirtualStream {
  /** `<mux session>:<stream id>`, unique within the document. */
  readonly key: string;
  readonly s: number;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The head's status, once the page received it. */
  readonly status?: number;
  /** The server closed it, the page sent `close`, or its carrier ended. */
  readonly closed: boolean;
  /** The server's close code, or `carrier-ended` when the carrier ended under it. */
  readonly error?: string;
}

/** The `open` frames a Playwright request carries: none unless it is a mux control POST. */
export function streamMuxOpensOf(request: {
  method(): string;
  url(): string;
  postData(): string | null;
}): readonly StreamMuxOpen[] {
  if (request.method() !== "POST" || new URL(request.url()).pathname !== STREAM_MUX_CONTROL_PATH)
    return [];
  const batch = JSON.parse(request.postData() ?? "null") as {
    frames: readonly StreamMuxClientFrame[];
  };
  return batch.frames.flatMap((frame) =>
    frame.t === "open"
      ? [
          {
            s: frame.s,
            method: frame.method,
            path: frame.path,
            headers: Object.fromEntries(frame.headers),
            ...(frame.body === undefined ? {} : { body: frame.body }),
          },
        ]
      : [],
  );
}

interface ObserverOptions {
  readonly carrier: string;
  readonly control: string;
  /** A binding (`exposeFunction`) each `open` awaits, with its path, before the gateway sees it. */
  readonly gate?: string;
}

/**
 * Init script: wraps `fetch` before the shell binds it. Control POSTs are recorded (and, with a
 * gate, split so that each `open` waits on the gate while the frames before it go on). A 200
 * carrier is re-emitted event by event, recording heads and closes, and holding a held path's
 * `data` frames (and any frame of that stream queued behind them) until release.
 */
function observeStreamMux(options: ObserverOptions): void {
  type Stream = {
    key: string;
    s: number;
    method: string;
    path: string;
    headers: Record<string, string>;
    status?: number;
    closed: boolean;
    error?: string;
  };
  type Frame = { t: string; s: number; status?: number; error?: string };
  type Queued = { stream: Stream; frame: Frame; line: string; emit: (line: string) => void };
  const scope = globalThis as unknown as Record<string, unknown> & { fetch: typeof fetch };
  const original = scope.fetch.bind(scope);
  const streams = new Map<string, Stream>();
  const holds = new Set<string>();
  const queued: Queued[] = [];
  const state = {
    held: 0,
    streams: () => [...streams.values()],
    hold: (path: string) => void holds.add(path),
    release: (path: string) => {
      holds.delete(path);
      for (const entry of queued.filter((row) => row.stream.path === path)) {
        queued.splice(queued.indexOf(entry), 1);
        observe(entry.stream, entry.frame);
        entry.emit(entry.line);
      }
    },
  };
  scope.__karstStreamMux = state;
  const observe = (stream: Stream, frame: Frame) => {
    if (frame.t === "open") stream.status = frame.status;
    if (frame.t === "close" && !stream.closed) {
      stream.closed = true;
      if (frame.error !== undefined) stream.error = frame.error;
    }
  };
  const encoder = new TextEncoder();

  const control = async (input: RequestInfo | URL, init: RequestInit): Promise<Response> => {
    const batch = JSON.parse(init.body as string) as {
      mux: string;
      frames: (Frame & { method?: string; path?: string; headers?: [string, string][] })[];
    };
    const send = (frames: typeof batch.frames) => {
      for (const frame of frames) {
        const key = `${batch.mux}:${String(frame.s)}`;
        if (frame.t === "open")
          streams.set(key, {
            key,
            s: frame.s,
            method: frame.method!,
            path: frame.path!,
            headers: Object.fromEntries(frame.headers!),
            closed: false,
          });
        else if (streams.has(key)) streams.get(key)!.closed = true;
      }
      return original(input, {
        ...init,
        body: JSON.stringify({ mux: batch.mux, frames }),
      });
    };
    const gate = options.gate === undefined ? undefined : scope[options.gate];
    if (typeof gate !== "function") return send(batch.frames);
    let part: typeof batch.frames = [];
    for (const frame of batch.frames) {
      if (frame.t === "open") {
        if (part.length > 0) {
          const answer = await send(part);
          if (answer.status !== 204) return answer;
          part = [];
        }
        await (gate as (path: string) => Promise<void>)(frame.path!);
      }
      part.push(frame);
    }
    return send(part);
  };

  const carrier = (response: Response): Response => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let mux: string | undefined;
    let rest = "";
    let open = true;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (line: string) => {
          if (open) controller.enqueue(encoder.encode(`${line}\n\n`));
        };
        const end = () => {
          open = false;
          for (const stream of streams.values())
            if (stream.key.startsWith(`${mux}:`) && !stream.closed) {
              stream.closed = true;
              stream.error = "carrier-ended";
            }
        };
        const take = (line: string) => {
          if (!line.startsWith("data:")) {
            if (line !== "") emit(line);
            return;
          }
          const frame = JSON.parse(line.slice(5)) as Frame & { mux?: string };
          if (frame.t === "hello") {
            mux = frame.mux;
            emit(line);
            return;
          }
          const stream = streams.get(`${mux}:${String(frame.s)}`);
          if (stream === undefined) {
            emit(line);
            return;
          }
          const behind = queued.some((row) => row.stream === stream);
          if (behind || (frame.t === "data" && holds.has(stream.path))) {
            if (frame.t === "data") state.held += 1;
            queued.push({ stream, frame, line, emit });
            return;
          }
          observe(stream, frame);
          emit(line);
        };
        void (async () => {
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
              rest = lines.pop()!;
              for (const line of lines) take(line);
            }
            end();
            controller.close();
          } catch (error) {
            end();
            controller.error(error);
          }
        })();
      },
      cancel(reason) {
        open = false;
        return reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  scope.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.pathname === options.control && typeof init?.body === "string")
      return control(input, init);
    const response = await original(input, init);
    if (
      method === "GET" &&
      url.pathname === options.carrier &&
      response.status === 200 &&
      response.body !== null
    )
      return carrier(response);
    return response;
  };
}

/**
 * Installs the observer on `target` before its documents run. `gate` names a binding already
 * exposed on `target`; each virtual `open` awaits it with its path before the gateway sees it.
 */
export async function addStreamMuxObserver(
  target: {
    addInitScript(
      script: (options: ObserverOptions) => void,
      arg: ObserverOptions,
    ): Promise<unknown>;
  },
  gate?: string,
): Promise<void> {
  await target.addInitScript(observeStreamMux, {
    carrier: STREAM_MUX_PATH,
    control: STREAM_MUX_CONTROL_PATH,
    ...(gate === undefined ? {} : { gate }),
  } satisfies ObserverOptions);
}

/** The current document's virtual streams, in open order; with `path`, only that path's. */
export async function virtualStreams(page: Page, path?: string): Promise<VirtualStream[]> {
  const streams = await page.evaluate(() =>
    (
      globalThis as unknown as { __karstStreamMux: { streams(): VirtualStream[] } }
    ).__karstStreamMux.streams(),
  );
  return path === undefined ? streams : streams.filter((stream) => stream.path === path);
}
