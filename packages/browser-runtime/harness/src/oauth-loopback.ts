// The loopback OAuth callback for a local karstbox (dogfood). Sign in with ChatGPT and Codex's
// browser login redirect the visitor's tab to `http://127.0.0.1:1455/auth/callback` (Codex:
// `localhost:1455`), and OpenAI accepts no other redirect. In the browser runtime Pi's own listener
// is not on the machine's loopback, so the tab ends on a page that cannot load and the visitor
// pastes its address. A local launcher can listen there instead: it redirects the tab to the
// karstbox's return page with the full callback address, which the page posts to the
// karstbox tab and Helm's settings panel answers Pi's paste prompt with (Helm
// `src/panel/oauth-return.ts`). The panel accepts it only for a pending sign-in whose
// `redirect_uri` it matches, as it checks a paste; Pi still checks `state`.
import { createServer, type Server } from "node:http";

/** The port Pi's loopback OAuth logins redirect to. */
export const OAUTH_LOOPBACK_PORT = 1455;

export interface OAuthLoopback {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  close(): Promise<void>;
}

/**
 * Listens on `127.0.0.1:<port>` and redirects each callback (a GET carrying `code` or `error`) to
 * `returnPage(callback)`, where `callback` is the address the tab asked for, with the host it named
 * (`127.0.0.1` or `localhost`: Pi compares the origin). Anything else is a 404.
 */
export async function startOAuthLoopback(options: {
  readonly returnPage: (callback: string) => string;
  readonly port?: number;
}): Promise<OAuthLoopback> {
  const server: Server = createServer((request, response) => {
    const host = /^(?:127\.0\.0\.1|localhost):\d+$/u.test(request.headers.host ?? "")
      ? request.headers.host!
      : null;
    const callback = host === null ? null : new URL(request.url ?? "/", `http://${host}`);
    if (
      request.method !== "GET" ||
      callback === null ||
      !(callback.searchParams.has("code") || callback.searchParams.has("error"))
    ) {
      response
        .writeHead(404, { "content-type": "text/plain; charset=utf-8" })
        .end("Not a sign-in callback.\n");
      return;
    }
    response
      .writeHead(302, { location: options.returnPage(callback.href), "cache-control": "no-store" })
      .end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? OAUTH_LOOPBACK_PORT, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as { port: number };
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
