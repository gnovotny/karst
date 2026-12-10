// This Worker's half of the module route: the page
// relays a request for one of this Worker's route URLs as `ctl.lower`, and the handler installed
// here answers it. `ctl.init` must carry the route; the native loader (native.ts) installs the
// handler then, once per Worker. With none installed a request fails with a coded error, never an
// empty module.

import type { LowerRequest } from "../../shared/wire/control";

/** A served module: `body` is UTF-8 text or bytes. */
export interface LowerAnswer {
  status: number;
  contentType: string;
  body: string | Uint8Array;
}

type LowerHandler = (request: LowerRequest) => LowerAnswer | Promise<LowerAnswer>;

const NULL_BODY = new Set([204, 205, 304]);

let handler: LowerHandler | undefined;
interface ModuleRoute {
  readonly thread: string;
  readonly moduleBase: string;
  /** The directory of the image's builtin shims. */
  readonly builtinBase: string;
}

let route: ModuleRoute | undefined;

function lowerError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** From `ctl.init`: this Worker's thread key, its page's route base and the image's shim directory. */
export function setModuleRoute(thread: unknown, moduleBase: unknown, builtinBase: unknown): void {
  if (
    typeof thread !== "string" ||
    typeof moduleBase !== "string" ||
    typeof builtinBase !== "string"
  )
    throw lowerError(
      "ERR_BROWSER_NODE_MODULE_ROUTE",
      "ctl.init must carry thread, moduleBase and builtinBase, as strings",
    );
  route = { thread, moduleBase, builtinBase };
}

/** This Worker's module route, set by `ctl.init`. */
export function moduleRoute(): ModuleRoute {
  if (route === undefined)
    throw lowerError(
      "ERR_BROWSER_NODE_MODULE_ROUTE",
      "this Worker has no module route before ctl.init",
    );
  return route;
}

export function setLowerHandler(fn: unknown): void {
  if (typeof fn !== "function")
    throw Object.assign(
      new TypeError(`The "handler" argument must be of type function. Received type ${typeof fn}`),
      { code: "ERR_INVALID_ARG_TYPE" },
    );
  if (handler !== undefined)
    throw lowerError(
      "ERR_BROWSER_NODE_LOWER_HANDLER_SET",
      "node-worker's module lowering handler is already set",
    );
  handler = fn as LowerHandler;
}

/**
 * Answer one `ctl.lower`: the handler's status and content type, and its body as the reply's one
 * part. A request for another thread, a missing handler and a malformed answer are coded errors.
 */
export async function answerLower(
  request: LowerRequest,
): Promise<{ value: { status: number; contentType: string }; parts: Uint8Array[] }> {
  if (route === undefined || request.thread !== route.thread)
    throw lowerError(
      "ERR_BROWSER_NODE_LOWER_THREAD",
      `module request for thread ${request.thread} reached ${route === undefined ? "a Worker with no thread" : `thread ${route.thread}`}`,
    );
  if (handler === undefined)
    throw lowerError(
      "ERR_BROWSER_NODE_LOWER_UNAVAILABLE",
      `no module lowering handler is installed to serve ${request.path}`,
    );
  const answer = await handler({
    thread: request.thread,
    kind: request.kind,
    path: request.path,
    query: request.query,
  });
  const { status, contentType, body } = answer ?? ({} as Partial<LowerAnswer>);
  // A `Response` with a body: 200-599 less the null-body statuses.
  if (
    !Number.isInteger(status) ||
    status! < 200 ||
    status! > 599 ||
    NULL_BODY.has(status!) ||
    typeof contentType !== "string" ||
    contentType === "" ||
    (typeof body !== "string" && !(body instanceof Uint8Array))
  )
    throw lowerError(
      "ERR_BROWSER_NODE_LOWER_ANSWER",
      `module lowering handler answered ${request.path} without a status for a body, a content type and a string or byte body`,
    );
  return {
    value: { status: status!, contentType },
    parts: [typeof body === "string" ? new TextEncoder().encode(body) : body],
  };
}
