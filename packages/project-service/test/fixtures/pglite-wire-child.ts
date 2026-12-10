import { stdin, stdout } from "node:process";

import {
  encodePGliteTransportFrame,
  ownPGliteTransportRequest,
  PGliteTransportFrameDecoder,
} from "../../src/pglite-protocol.js";

const decoder = new PGliteTransportFrameDecoder();
const frames: unknown[] = [];
for await (const chunk of stdin) frames.push(...decoder.push(chunk));
decoder.finish();
if (frames.length !== 1) throw new TypeError("expected one cross-process PGlite frame");
const request = ownPGliteTransportRequest(frames[0]);
if (request.kind !== "query") throw new TypeError("expected a query frame");
stdout.write(encodePGliteTransportFrame({ revision: 1, kind: "reply", requestId: request.requestId,
  ok: true, value: { rows: [{ received: request.params }], affectedRows: 1 } }));
