import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { CLIENT_DATA_PATH, CLIENT_MODULE_PATH } from "./paths.mjs";

const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export async function serveMemory({ files, port = 0 }) {
  const requests = [];
  const handler = (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const p = decodeURIComponent(url.pathname);
    if (p === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (
      p.startsWith("/m/") &&
      (url.search !== "" || !(CLIENT_MODULE_PATH.test(p) || CLIENT_DATA_PATH.test(p)))
    ) {
      requests.push({ path: p, status: 404, search: url.search });
      res.writeHead(404, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end(`invalid content-addressed module path: ${p}${url.search}`);
      return;
    }
    const body = files[p];
    if (body === undefined) {
      requests.push({ path: p, status: 404, search: url.search });
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(`not found: ${p}`);
      return;
    }
    const ext = path.extname(p);
    const buf = typeof body === "string" ? Buffer.from(body) : body;
    requests.push({ path: p, status: 200, search: url.search });
    res.writeHead(200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "content-length": buf.length,
      "cache-control": p.startsWith("/m/") ? "public, max-age=31536000, immutable" : "no-store",
    });
    res.end(buf);
  };
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const addr = server.address();
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    requests,
    async close() {
      await new Promise((r) => server.close(r));
    },
  };
}

export function readIfFile(filePath) {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return undefined;
  return readFileSync(filePath);
}
