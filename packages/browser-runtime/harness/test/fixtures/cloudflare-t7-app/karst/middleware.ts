// The server middleware chain (`start.middleware` in vite.config.ts). It serves the HTTP method
// exports of the route directory through `createAPIHandler`, each request in one database
// transaction, as in Karst: it begins at the handler's first database
// operation and commits when the handler returns its Response, before the response is sent; a
// throw rolls it back. A "use autocommit" handler commits each operation alone instead, so a
// throw leaves earlier writes. A GET that returns undefined falls through to its page after the
// transaction settled. Failures answer as Karst does: a method the path's module does not
// export is a coded 404 (KST_HTTP_ROUTE_NOT_FOUND), and a throwing handler a coded JSON error. Every other
// request passes down the chain unchanged.
import type { StartMiddleware } from "@solidjs/vite-plugin";
import { createAPIHandler, createAPIMatcher } from "filesystem-routing/api";
import { commitModeOf, runInRequestScope } from "karst/db/sqlite";
import routes, { type Handler } from "./http-routes";

const match = createAPIMatcher(routes);
const api = createAPIHandler(routes);
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];

type Failure = { readonly code?: unknown; readonly fault?: unknown; readonly message?: unknown; readonly repair?: unknown };

/** A handler failure as Karst answers it: a coded error keeps its diagnostic, any other throw is KST_UNCAUGHT_THROW. */
function failed(error: unknown): Response {
  const coded = typeof error === "object" && error !== null && typeof (error as Failure).code === "string" ? error as Failure : undefined;
  if (coded === undefined) {
    return Response.json({ ok: false, code: "KST_UNCAUGHT_THROW", fault: "user", message: String(error) }, { status: 400 });
  }
  const code = coded.code as string;
  const fault = coded.fault === "system" ? "system" : "user";
  const status = fault === "system" || code === "KST_CAPABILITY_USED_AFTER_RETURN" || code === "KST_REQUEST_TRANSACTION_ABORTED" ? 500
    : code === "KST_UNIQUE_FIELD_CONFLICT" || code === "KST_REFERENCE_CONSTRAINT_VIOLATED" || code === "KST_WRITE_TARGET_STALE" ? 409 : 400;
  return Response.json({ ok: false, code, fault, message: String(coded.message ?? code),
    ...(coded.repair === undefined ? {} : { repair: coded.repair }) }, { status });
}

/** A plugin middleware: it receives the request event, whose request is `event.request`. */
const httpRoutes: StartMiddleware = async (event, next) => {
  const request = event.request;
  const path = new URL(request.url).pathname;
  const matched = match(path, request.method);
  if (matched === undefined) {
    const document = (request.method === "GET" || request.method === "HEAD") && (request.headers.get("accept") ?? "").includes("text/html");
    if (document || !METHODS.some((method) => match(path, method) !== undefined)) return next();
    return Response.json({ ok: false, code: "KST_HTTP_ROUTE_NOT_FOUND", fault: "user", message: `no HTTP entry serves ${request.method} ${path}`,
      repair: { id: "http-route-not-found", params: { method: request.method, path, reason: "method" } } }, { status: 404 });
  }
  const handler = matched.handler as Handler;
  const fallThrough = new Response(null);
  let rendering = false;
  return runInRequestScope(
    { kind: "http", method: request.method, path: handler.path, file: handler.file, export: handler.export },
    () => api(request, () => fallThrough),
    (response) => {
      if (response !== fallThrough) return response;
      rendering = true;
      return next();
    },
    commitModeOf(handler.require()[handler.export]),
  ).catch((error: unknown) => {
    if (rendering) throw error;
    return failed(error);
  });
};

export default [httpRoutes];
