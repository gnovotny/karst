/**
 * A loopback npm registry whose package versions carry chosen publish dates, so a test can place
 * versions before and after a release's resolution cutoff without waiting. It serves full
 * packuments (with `time`) for every request and in-memory tarballs; npm and pnpm install from it.
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

import { npmPackArchive } from "./runtime-archive.js";

export interface DatedPackage {
  readonly name: string;
  readonly version: string;
  readonly published: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

export interface DatedRegistry {
  readonly url: string;
  close(): Promise<void>;
}

export async function startDatedRegistry(
  packages: readonly DatedPackage[],
): Promise<DatedRegistry> {
  const tarballs = new Map<string, Uint8Array>();
  const documents = new Map<string, Record<string, unknown>>();
  let url = "";
  const server: Server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0]!.slice(1));
    const tarball = tarballs.get(path);
    if (tarball !== undefined) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(tarball);
      return;
    }
    const document = documents.get(path);
    if (document === undefined) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end('{"error":"not found"}');
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(document));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("registry has no port");
  url = `http://127.0.0.1:${address.port}/`;
  for (const row of packages) {
    const manifest = {
      name: row.name,
      version: row.version,
      ...(row.dependencies === undefined ? {} : { dependencies: row.dependencies }),
    };
    const bytes = npmPackArchive(manifest);
    const file = `${row.name}/-/${row.name.split("/").at(-1)}-${row.version}.tgz`;
    tarballs.set(file, bytes);
    const document = documents.get(row.name) ?? {
      name: row.name,
      "dist-tags": {},
      versions: {},
      time: {},
    };
    (document.versions as Record<string, unknown>)[row.version] = {
      ...manifest,
      dist: {
        tarball: `${url}${file}`,
        shasum: createHash("sha1").update(bytes).digest("hex"),
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      },
    };
    const time = document.time as Record<string, string>;
    time[row.version] = row.published;
    const dates = Object.entries(time).filter(([key]) => key !== "created" && key !== "modified");
    time.created = dates.map(([, date]) => date).sort()[0]!;
    time.modified = dates
      .map(([, date]) => date)
      .sort()
      .at(-1)!;
    const latest = dates.sort(([, a], [, b]) => a.localeCompare(b)).at(-1)![0];
    (document["dist-tags"] as Record<string, string>).latest = latest;
    documents.set(row.name, document);
  }
  return {
    url,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      }),
  };
}
