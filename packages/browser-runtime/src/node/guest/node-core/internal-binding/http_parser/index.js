// `internalBinding('http_parser')` without llhttp. `_http_common.js` reads
// `methods`, `allMethods` and the `HTTPParser` constants at load, and an
// `http.Server` tracks its connections in a `ConnectionsList` once it listens,
// so `node:http` loads, clients send requests and servers accept connections.
// Parsing refuses: `execute()` returns KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable` the
// way llhttp returns a parse error, so a client request emits 'error' and a
// server emits 'clientError'.

// @ts-ignore — relative reach into the runtime buffer shim (Buffer isn't a
// global in the worker).
import nodeBuffer from "../../../builtins/buffer";
import { layerRefusal } from "../../../layer-refusal";

const allMethods = Object.freeze([
  "DELETE",
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "CONNECT",
  "OPTIONS",
  "TRACE",
  "COPY",
  "LOCK",
  "MKCOL",
  "MOVE",
  "PROPFIND",
  "PROPPATCH",
  "SEARCH",
  "UNLOCK",
  "BIND",
  "REBIND",
  "UNBIND",
  "ACL",
  "REPORT",
  "MKACTIVITY",
  "CHECKOUT",
  "MERGE",
  "M-SEARCH",
  "NOTIFY",
  "SUBSCRIBE",
  "UNSUBSCRIBE",
  "PATCH",
  "PURGE",
  "MKCALENDAR",
  "LINK",
  "UNLINK",
  "SOURCE",
  "PRI",
  "DESCRIBE",
  "ANNOUNCE",
  "SETUP",
  "PLAY",
  "PAUSE",
  "TEARDOWN",
  "GET_PARAMETER",
  "SET_PARAMETER",
  "REDIRECT",
  "RECORD",
  "FLUSH",
  "QUERY",
]);

const methods = Object.freeze(allMethods.filter((_, index) => index <= 33 || index === 46));

// No parser is ever attached, so every list is empty.
class ConnectionsList {
  all() {
    return [];
  }

  idle() {
    return [];
  }

  active() {
    return [];
  }

  expired() {
    return [];
  }
}

// The calls node's http lib makes on a parser. No bytes are ever accepted, so
// finish() has nothing incomplete to report: a connection closed before any
// data ends as it does in node.
class HTTPParser {
  initialize(_type, _resource, _maxHeaderSize, _lenient, _connections) {}

  execute(_data) {
    return layerRefusal("member-unavailable", "http HTTP/1 parsing");
  }

  finish() {
    return undefined;
  }

  getCurrentBuffer() {
    return nodeBuffer.Buffer.alloc(0);
  }

  close() {}

  free() {}

  remove() {}

  pause() {}

  resume() {}

  consume(_handle) {}

  unconsume() {}
}

HTTPParser.BOTH = 0;
HTTPParser.REQUEST = 1;
HTTPParser.RESPONSE = 2;

HTTPParser.kOnMessageBegin = 0;
HTTPParser.kOnHeaders = 1;
HTTPParser.kOnHeadersComplete = 2;
HTTPParser.kOnBody = 3;
HTTPParser.kOnMessageComplete = 4;
HTTPParser.kOnExecute = 5;
HTTPParser.kOnTimeout = 6;

HTTPParser.kLenientNone = 0;
HTTPParser.kLenientHeaders = 1 << 0;
HTTPParser.kLenientChunkedLength = 1 << 1;
HTTPParser.kLenientKeepAlive = 1 << 2;
HTTPParser.kLenientTransferEncoding = 1 << 3;
HTTPParser.kLenientVersion = 1 << 4;
HTTPParser.kLenientDataAfterClose = 1 << 5;
HTTPParser.kLenientOptionalLFAfterCR = 1 << 6;
HTTPParser.kLenientOptionalCRLFAfterChunk = 1 << 7;
HTTPParser.kLenientOptionalCRBeforeLF = 1 << 8;
HTTPParser.kLenientSpacesAfterChunkSize = 1 << 9;
HTTPParser.kLenientAll =
  HTTPParser.kLenientHeaders |
  HTTPParser.kLenientChunkedLength |
  HTTPParser.kLenientKeepAlive |
  HTTPParser.kLenientTransferEncoding |
  HTTPParser.kLenientVersion |
  HTTPParser.kLenientDataAfterClose |
  HTTPParser.kLenientOptionalLFAfterCR |
  HTTPParser.kLenientOptionalCRLFAfterChunk |
  HTTPParser.kLenientOptionalCRBeforeLF |
  HTTPParser.kLenientSpacesAfterChunkSize;

export { ConnectionsList, HTTPParser, allMethods, methods };

export default {
  ConnectionsList,
  HTTPParser,
  allMethods,
  methods,
};
