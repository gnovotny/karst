// Minimal `internal/url` override. Upstream is ~1700 lines built around the
// C++ URL parser and pulls in path/buffer/blob/crypto bindings; we expose
// the names that upstream `lib/url.js` (and other audited node-core
// consumers) actually destructure, backed by globalThis.URL.

import { toUnicode } from "../../internal-binding/encoding_binding";
import path from "path";

const URL = globalThis.URL;
const URLSearchParams = globalThis.URLSearchParams;

function isURL(value) {
  return value instanceof URL;
}

const isURLInstance = isURL;

function getURLHref(url) {
  return url.href;
}

function nodeError(Base, code, message) {
  const error = new Base(message);
  error.code = code;
  return error;
}

// Upstream's POSIX rules: a file URL names a local path, so a host is refused, and so is an
// encoded "/", which would otherwise decode into a different path than the one the URL names.
function fileURLToPath(url) {
  const u = url instanceof URL ? url : new URL(url);
  if (u.protocol !== "file:") {
    throw nodeError(TypeError, "ERR_INVALID_URL_SCHEME", "The URL must be of scheme file");
  }
  if (u.hostname !== "") {
    throw nodeError(
      TypeError,
      "ERR_INVALID_FILE_URL_HOST",
      'File URL host must be "localhost" or empty on linux',
    );
  }
  if (/%2f/i.test(u.pathname)) {
    throw nodeError(
      TypeError,
      "ERR_INVALID_FILE_URL_PATH",
      "File URL path must not include encoded / characters",
    );
  }
  return decodeURIComponent(u.pathname);
}

function fileURLToPathBuffer(url) {
  // We don't have node:buffer-backed paths here; return a string and let the
  // caller coerce. Callers in our audited tree expect a Buffer; if one ever
  // shows up we'll surface that here.
  return fileURLToPath(url);
}

// Upstream resolves against the cwd and escapes the characters the URL parser would otherwise
// read as structure (`?`, `#`), as an escape (`%`), or strip (`\n`, `\r`, `\t`), so the URL
// converts back to the same path. The parser percent-encodes everything else.
const PATH_ESCAPES = {
  "%": "%25",
  "\\": "%5C",
  "\n": "%0A",
  "\r": "%0D",
  "\t": "%09",
  "?": "%3F",
  "#": "%23",
};

function pathToFileURL(filepath) {
  let resolved = path.resolve(filepath);
  if (filepath.endsWith("/") && !resolved.endsWith("/")) resolved += "/";
  return new URL("file://" + resolved.replace(/[%\\\n\r\t?#]/g, (char) => PATH_ESCAPES[char]));
}

function toPathIfFileURL(input) {
  if (!isURL(input)) return input;
  return fileURLToPath(input);
}

function URLParse(input, base) {
  return URL.parse(input, base);
}

// Node sets the domain as the hostname of a `ws:` URL and answers "" when the setter fails. The
// browser's setter ignores an invalid name, which leaves the placeholder host in place, so a name
// is refused only when it leaves two different placeholders unchanged.
function hostnameOf(domain) {
  const x = new URL("ws://x");
  x.hostname = domain;
  if (x.hostname !== "x") return x.hostname;
  const y = new URL("ws://y");
  y.hostname = domain;
  return y.hostname === "y" ? "" : "x";
}

function domainToASCII(domain) {
  if (arguments.length < 1) throw new TypeError("domain is required");
  return hostnameOf(String(domain));
}

function domainToUnicode(domain) {
  if (arguments.length < 1) throw new TypeError("domain is required");
  const ascii = hostnameOf(String(domain));
  return ascii === "" ? "" : toUnicode(ascii);
}

function urlToHttpOptions(url) {
  const { hostname, pathname, port, username, password, search } = url;
  const options = {
    __proto__: null,
    ...url,
    protocol: url.protocol,
    hostname: hostname && hostname[0] === "[" ? hostname.slice(1, -1) : hostname,
    hash: url.hash,
    search: search,
    pathname: pathname,
    path: `${pathname || ""}${search || ""}`,
    href: url.href,
  };
  if (port !== "") {
    options.port = Number(port);
  }
  if (username || password) {
    options.auth = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
  }
  return options;
}

const unsafeProtocol = new Set(["javascript", "javascript:"]);
const hostlessProtocol = new Set(["javascript", "javascript:"]);
const slashedProtocol = new Set([
  "http",
  "http:",
  "https",
  "https:",
  "ftp",
  "ftp:",
  "gopher",
  "gopher:",
  "file",
  "file:",
  "ws",
  "ws:",
  "wss",
  "wss:",
]);

// Returns the serialized origin of a URL (string or URL). Used by
// internal/http2 initOriginSet.
function getURLOrigin(url) {
  return (typeof url === "string" ? new URL(url) : url).origin;
}

export {
  URL,
  URLSearchParams,
  URLParse,
  isURL,
  isURLInstance,
  getURLHref,
  getURLOrigin,
  fileURLToPath,
  fileURLToPathBuffer,
  pathToFileURL,
  toPathIfFileURL,
  domainToASCII,
  domainToUnicode,
  urlToHttpOptions,
  unsafeProtocol,
  hostlessProtocol,
  slashedProtocol,
};

export default {
  URL,
  URLSearchParams,
  URLParse,
  isURL,
  isURLInstance,
  getURLHref,
  getURLOrigin,
  fileURLToPath,
  fileURLToPathBuffer,
  pathToFileURL,
  toPathIfFileURL,
  domainToASCII,
  domainToUnicode,
  urlToHttpOptions,
  unsafeProtocol,
  hostlessProtocol,
  slashedProtocol,
};
