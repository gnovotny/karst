export { MAX_JSON_BODY_BYTES as SERVER_FUNCTION_MAX_BODY_BYTES } from "./json-body.js";

const SERVER_FUNCTION_PATH = "/_server";
const QUERY_INGRESS_ROUTE_PATH = "/_server/query-refresh";

/** RC5 owns both the fixed mount and its path-addressed function children. */
export function isServerFunctionPathname(pathname: string): boolean {
  if (pathname === QUERY_INGRESS_ROUTE_PATH) return false;
  return pathname === SERVER_FUNCTION_PATH || pathname.startsWith(`${SERVER_FUNCTION_PATH}/`);
}

/** Decode the one RC5 function identity carried by a bare or scripted path. */
export function serverFunctionIdFromPathname(pathname: string): string | undefined {
  const prefix = `${SERVER_FUNCTION_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const encoded = pathname.slice(prefix.length).replace(/^data\//, "");
  if (encoded.length === 0 || encoded.includes("/")) return undefined;
  try {
    const id = decodeURIComponent(encoded);
    return id.length === 0 ? undefined : id;
  } catch {
    return undefined;
  }
}
