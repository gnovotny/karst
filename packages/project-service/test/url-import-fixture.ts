/**
 * A loopback HTTP server of URL-import modules for vendoring tests. It
 * counts the requests of each path, so a test sees which URLs were fetched again.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface UrlModuleRoute {
  readonly body: string;
  readonly status?: number;
  readonly types?: string;
  readonly contentType?: string;
}

export interface UrlModuleServer {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  /** Requests per path. */
  readonly requests: Map<string, number>;
  close(): Promise<void>;
}

export async function startUrlModuleServer(
  routes: Readonly<Record<string, UrlModuleRoute>>,
): Promise<UrlModuleServer> {
  const requests = new Map<string, number>();
  const server: Server = createServer((request, response) => {
    const path = request.url ?? "/";
    requests.set(path, (requests.get(path) ?? 0) + 1);
    const route = routes[path];
    if (route === undefined) {
      response.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    response
      .writeHead(route.status ?? 200, {
        "content-type": route.contentType ?? "text/javascript; charset=utf-8",
        ...(route.types === undefined ? {} : { "x-typescript-types": route.types }),
      })
      .end(route.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * The modules of the vendoring journey: `a.js` imports `b.js` relatively, a root-relative
 * `c.js` dynamically and Solid from a CDN, which the vendored copy imports by name; `typed.js`
 * names its declarations, which import another declaration file and Solid's types from a CDN.
 */
export const URL_IMPORT_ROUTES: Readonly<Record<string, UrlModuleRoute>> = {
  "/lib/a.js": {
    body: [
      'import { b } from "./b.js";',
      'import { createSignal } from "https://esm.sh/solid-js@1.9/es2022/solid-js.mjs";',
      "export const greet = () => `${b}:${typeof createSignal}`;",
      'export const later = () => import("/lib/c.js");',
      "",
    ].join("\n"),
  },
  "/lib/b.js": { body: 'export const b = "vendored";\n' },
  "/lib/c.js": { body: 'export const c = "lazy";\n' },
  "/typed/mod.js": { body: "export const answer = 42;\n", types: "./mod.d.ts" },
  "/typed/mod.d.ts": {
    body: [
      'export type { Shape } from "./shape";',
      'import type { JSX } from "https://esm.sh/solid-js@1.9/types/jsx.d.ts";',
      "export declare const answer: number;",
      "export type Element = JSX.Element;",
      "",
    ].join("\n"),
  },
  "/typed/shape": { body: "export interface Shape { readonly value: number }\n" },
  "/broken/root.js": { body: 'import "./gone.js";\nexport const x = 1;\n' },
};
