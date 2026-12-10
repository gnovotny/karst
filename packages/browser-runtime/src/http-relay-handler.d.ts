/** The upstream URL when the HTTP relay admits it: `https:`, port 443, a listed host, no userinfo. */
export declare function admittedTarget(value: string): URL | undefined;
/** Handles one `POST /relay`; `upstream` is the `fetch` that reaches the host. */
export declare function handleRelay(
  request: Request,
  env?: unknown,
  upstream?: (request: Request) => Promise<Response>,
): Promise<Response>;
