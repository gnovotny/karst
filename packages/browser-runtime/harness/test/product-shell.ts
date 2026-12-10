// Step 8 support: the real product page, served on the harness app origin.
//
// The page a visitor sees is the project-browser gateway's shell document plus the project it
// serves, produced by `karst start` on a scaffolded project (the same checkout-service composition
// the CLI product tests use, over the generated project-service runtime fixture). This file starts
// that product unchanged and puts a reverse proxy in front of it on the app origin, so the browser
// loads exactly the product's bytes under the app origin's COOP/COEP.
//
// The gateway binds its served origin to its own port: it refuses a Host or Origin naming another
// port and writes its origin into the bootstrap JSON, and the shell refuses any path outside that
// origin. The proxy therefore rewrites Host/Origin/Referer on the way in and the product origin to
// the app origin in textual responses on the way out, and counts every rewrite for the record.
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Transform, type TransformCallback } from "node:stream";
import { StringDecoder } from "node:string_decoder";

import type { RouteHandler } from "../src/harness";
import { REPOSITORY_ROOT } from "../../src/image";

const PACKAGES = resolve(REPOSITORY_ROOT, "packages");
export const FIXTURE_FROZEN = resolve(
  REPOSITORY_ROOT,
  ".karst/test-fixtures/project-service-runtime/frozen",
);

/**
 * The subset of `packages/cli/test/helpers/product-vertical.ts` used here, typed by hand: a type
 * import pulls the CLI and Solid kernel graphs into this package's typecheck, which fails there.
 */
interface ProductVertical {
  scaffoldStarter(): Promise<string>;
  startDev(
    root: string,
    port: number,
    options: {
      readonly helmExport?: string;
      readonly readinessTimeoutMs?: number;
    },
  ): Promise<{ readonly browserUrl: string; stdout: string; stderr: string }>;
  cleanupProductVertical(): Promise<void>;
}

export interface RunningProduct {
  readonly origin: string;
  /** Text the project application renders once its modules ran in the page. */
  readonly marker: string;
  close(): Promise<void>;
}

const MARKER = "step 8 project application";
const STARTER_PAGE_LINE = '  return <main class="min-h-screen" />;';

/**
 * Scaffold the starter project, make it render a marker, and run `karst start` on it with the
 * real Helm export (the checkout fixture's `karst/helm` is a stand-in that
 * renders nothing; the release ships the real one).
 */
export async function startProduct(): Promise<RunningProduct> {
  const vertical = (await import(
    resolve(PACKAGES, "cli/test/helpers/product-vertical.ts")
  )) as ProductVertical;
  const { reserveLoopbackPort } = (await import(
    resolve(PACKAGES, "project-service/src/local-process-lifecycle.ts")
  )) as { reserveLoopbackPort(): Promise<number> };
  const exportDirectory = await mkdtemp(join(tmpdir(), "discovery-helm-export-"));
  try {
    const helmExport = await buildHelmExport(exportDirectory);
    const root = await vertical.scaffoldStarter();
    // The starter's home page serves `/`.
    const page = join(root, "src/routes/index.tsx");
    const source = await readFile(page, "utf8");
    if (!source.includes(STARTER_PAGE_LINE))
      throw new Error(`starter home page changed shape:\n${source}`);
    await writeFile(
      page,
      source.replace(STARTER_PAGE_LINE, `  return <main><h1 id="step8">${MARKER}</h1></main>;`),
    );
    const dev = await vertical.startDev(root, await reserveLoopbackPort(), {
      helmExport,
      readinessTimeoutMs: 300_000,
    });
    return {
      origin: new URL(dev.browserUrl).origin,
      marker: MARKER,
      close: async () => {
        await vertical.cleanupProductVertical();
        await rm(exportDirectory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await vertical.cleanupProductVertical();
    await rm(exportDirectory, { recursive: true, force: true });
    throw error;
  }
}

/** The shell's `karst/helm` panel module, built from the Helm sources. */
async function buildHelmExport(directory: string): Promise<string> {
  // The browser shell's esbuild builds its panel too; this package does not depend on esbuild.
  const { build } = createRequire(resolve(PACKAGES, "browser-shell/package.json"))("esbuild") as {
    build(options: Record<string, unknown>): Promise<{
      readonly metafile: {
        readonly outputs: Record<
          string,
          { readonly imports: readonly { readonly path: string }[] }
        >;
      };
    }>;
  };
  const { solidSourcePlugin } = (await import(resolve(PACKAGES, "browser-shell/build.mjs"))) as {
    solidSourcePlugin(): unknown;
  };
  const helmRoot = resolve(PACKAGES, "helm");
  const outfile = join(directory, "helm-export.js");
  const result = await build({
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    metafile: true,
    outfile,
    stdin: {
      contents: [
        `export { createHelmRoot, mountEmbeddedHelmPanel } from ${JSON.stringify(join(helmRoot, "src/panel/helm-root.tsx"))};`,
        `export { mountHelmPanel } from ${JSON.stringify(join(helmRoot, "src/panel/helm-panel.tsx"))};`,
        `export { mountHelmChrome } from ${JSON.stringify(join(helmRoot, "src/panel/helm-chrome.tsx"))};`,
        `export { mountHistoryPanel } from ${JSON.stringify(join(helmRoot, "src/panel/history-panel.tsx"))};`,
        `export { mountProvidersPanel } from ${JSON.stringify(join(helmRoot, "src/panel/providers-panel.tsx"))};`,
        `export { mountSettingsPanel } from ${JSON.stringify(join(helmRoot, "src/panel/settings-panel.tsx"))};`,
        `export { mountProjectionPanel } from ${JSON.stringify(join(helmRoot, "src/panel/projection-panel.tsx"))};`,
      ].join("\n"),
      resolveDir: helmRoot,
      sourcefile: "helm-export.ts",
      loader: "ts",
    },
    conditions: ["browser", "import"],
    external: ["solid-js", "@solidjs/web"],
    plugins: [solidSourcePlugin()],
    legalComments: "none",
    logLevel: "silent",
  });
  const imports = [
    ...new Set(
      Object.values(result.metafile.outputs).flatMap((output) =>
        output.imports.map(({ path }) => path),
      ),
    ),
  ].sort();
  if (JSON.stringify(imports) !== JSON.stringify(["@solidjs/web", "solid-js"])) {
    throw new Error(`helm export imports ${imports.join(",")}`);
  }
  return outfile;
}

export interface ProxyRecord {
  /** Response bodies by path (textual types only), for the static inventory. */
  readonly bodies: Map<string, { readonly contentType: string; text: string }>;
  /** Product-origin occurrences rewritten to the app origin, per path. */
  readonly rewrites: Map<string, number>;
  /** Isolation-relevant headers the product itself sent, per path. */
  readonly productHeaders: Map<string, Record<string, string>>;
}

const REWRITTEN_TYPES = ["text/html", "application/json", "text/event-stream", "text/plain"];
const RECORDED_TYPES = [
  ...REWRITTEN_TYPES,
  "text/javascript",
  "application/javascript",
  "text/css",
];
const ISOLATION_HEADERS = [
  "cross-origin-resource-policy",
  "cross-origin-embedder-policy",
  "cross-origin-opener-policy",
  "access-control-allow-origin",
  "content-security-policy",
];
const HOP_BY_HOP = ["connection", "keep-alive", "transfer-encoding", "proxy-connection"];
const BODY_LIMIT = 8 * 1024 * 1024;

/**
 * App-origin route that forwards everything to the product. The harness has already set the app
 * row (COOP/COEP) on the response; upstream headers are added, never replacing those two.
 */
export function productProxy(productOrigin: string, record: ProxyRecord): RouteHandler {
  const upstream = new URL(productOrigin);
  return (incoming, outgoing, origins) =>
    new Promise<boolean>((done) => {
      const path = incoming.url ?? "/";
      const headers: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(incoming.headers)) {
        // Identity encoding keeps bodies scannable; content encoding does not change COEP handling.
        if (value === undefined || HOP_BY_HOP.includes(name) || name === "accept-encoding")
          continue;
        headers[name] = value;
      }
      headers.host = upstream.host;
      if (headers.origin === origins.app) headers.origin = productOrigin;
      if (typeof headers.referer === "string" && headers.referer.startsWith(`${origins.app}/`)) {
        headers.referer = productOrigin + headers.referer.slice(origins.app.length);
      }
      const forwarded = httpRequest(
        {
          host: upstream.hostname,
          port: upstream.port,
          method: incoming.method,
          path,
          headers,
        },
        (response) => {
          const type = (response.headers["content-type"] ?? "").split(";", 1)[0]!.trim();
          const rewrite = REWRITTEN_TYPES.includes(type);
          const pathname = path.split("?", 1)[0]!;
          const isolation: Record<string, string> = {};
          for (const name of ISOLATION_HEADERS) {
            const value = response.headers[name];
            if (value !== undefined) isolation[name] = String(value);
          }
          if (Object.keys(isolation).length > 0) record.productHeaders.set(pathname, isolation);
          for (const [name, value] of Object.entries(response.headers)) {
            if (value === undefined || HOP_BY_HOP.includes(name)) continue;
            if (name === "cross-origin-opener-policy" || name === "cross-origin-embedder-policy")
              continue;
            if (rewrite && name === "content-length") continue;
            outgoing.setHeader(name, value);
          }
          outgoing.writeHead(response.statusCode ?? 502);
          const body = RECORDED_TYPES.includes(type) ? { contentType: type, text: "" } : undefined;
          if (body !== undefined) record.bodies.set(pathname, body);
          const decoder = new StringDecoder("utf8");
          const tap = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              if (body !== undefined && body.text.length < BODY_LIMIT)
                body.text += decoder.write(chunk);
              callback(null, chunk);
            },
          });
          const stream = rewrite
            ? response
                .pipe(
                  new OriginRewrite(productOrigin, origins.app, (count) => {
                    record.rewrites.set(pathname, (record.rewrites.get(pathname) ?? 0) + count);
                  }),
                )
                .pipe(tap)
            : response.pipe(tap);
          stream.pipe(outgoing);
          outgoing.on("close", () => response.destroy());
          done(true);
        },
      );
      forwarded.on("error", (error) => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end(`discovery proxy: ${error.message}`);
        done(true);
      });
      incoming.pipe(forwarded);
    });
}

/** Streaming string replace; holds back one needle length so a match split across chunks is kept. */
class OriginRewrite extends Transform {
  #tail = "";
  readonly #decoder = new StringDecoder("utf8");
  constructor(
    private readonly from: string,
    private readonly to: string,
    private readonly counted: (count: number) => void,
  ) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    const text = this.#tail + this.#decoder.write(chunk);
    // Hold back only a suffix that could start a match: a stream event must not wait for the
    // next one just because the needle is long.
    let keep = Math.min(text.length, this.from.length - 1);
    while (keep > 0 && !text.endsWith(this.from.slice(0, keep))) keep -= 1;
    const [emit, tail] = this.#replaceUpTo(text, text.length - keep);
    this.#tail = tail;
    callback(null, emit);
  }

  override _flush(callback: TransformCallback): void {
    const rest = this.#tail + this.#decoder.end();
    const [emit] = this.#replaceUpTo(rest, rest.length);
    callback(null, emit);
  }

  /** Replace matches that start before `limit`; return the emitted text and the unconsumed rest. */
  #replaceUpTo(text: string, limit: number): [string, string] {
    let out = "";
    let at = 0;
    let count = 0;
    for (;;) {
      const found = text.indexOf(this.from, at);
      if (found < 0 || found >= limit) break;
      out += text.slice(at, found) + this.to;
      at = found + this.from.length;
      count += 1;
    }
    if (count > 0) this.counted(count);
    const cut = Math.max(at, limit);
    return [out + text.slice(at, cut), text.slice(cut)];
  }
}

/**
 * A fourth origin with no isolation headers, standing in for a third-party CDN. Negative and
 * positive controls: it proves the capture sees a COEP block, and which header lifts it.
 */
export interface ControlServer {
  readonly origin: string;
  close(): Promise<void>;
}

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

export async function startControlServer(): Promise<ControlServer> {
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://control");
    if (url.pathname === "/isolation.html") {
      // A top-level page with the given COEP that loads `pixel` (no CORP, no CORS) and embeds the
      // sandbox iframe: the COEP-credentialless alternative to require-corp on the app origin.
      response.setHeader("cross-origin-opener-policy", "same-origin");
      response.setHeader(
        "cross-origin-embedder-policy",
        url.searchParams.get("coep") ?? "require-corp",
      );
      response.setHeader("content-type", "text/html; charset=utf-8");
      const pixel = JSON.stringify(url.searchParams.get("pixel") ?? "");
      const sandbox = (url.searchParams.get("sandbox") ?? "").replace(/"/gu, "");
      response.end(`<!doctype html><meta charset="utf-8"><script>
window.pixelLoaded = new Promise((done) => {
  const image = new Image();
  image.onload = () => done(true);
  image.onerror = () => done(false);
  image.src = ${pixel};
});
</script><iframe id="sandbox" allow="cross-origin-isolated" src="${sandbox}"></iframe>`);
      return;
    }
    if (url.searchParams.get("corp") !== null) {
      response.setHeader("cross-origin-resource-policy", url.searchParams.get("corp")!);
    }
    if (url.searchParams.get("cors") !== null)
      response.setHeader("access-control-allow-origin", "*");
    response.setHeader("content-type", "image/png");
    response.end(PIXEL);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

export interface StaticReference {
  readonly url: string;
  readonly kind: string;
  readonly sources: readonly string[];
  readonly context: string;
}

export interface StaticInventory {
  readonly references: readonly StaticReference[];
  /** No known kind: a human must read the context before the record can claim anything. */
  readonly unclassified: readonly StaticReference[];
  /** The product origin in a proxied body the proxy did not rewrite: the proxy misrepresents it. */
  readonly productOrigin: readonly StaticReference[];
}

/**
 * URLs in text, classified. Only a reference the browser would request matters under COEP;
 * namespace URIs and help strings are listed so the inventory is complete and checkable. A prefix
 * matches only at a URL boundary, so `https://action` does not cover `https://actions.example`.
 */
const KNOWN_REFERENCES: readonly { readonly prefix: string; readonly kind: string }[] = [
  { prefix: "http://www.w3.org/", kind: "XML namespace URI, never fetched" },
  {
    prefix: "https://github.com/solidjs/solid",
    kind: "Solid dev error-message link text, never fetched",
  },
  {
    prefix: "https://github.com/markedjs/marked",
    kind: "marked error-message text, never fetched",
  },
  { prefix: "https://tailwindcss.com", kind: "Tailwind license banner comment, never fetched" },
  {
    prefix: "https://action",
    kind: "Solid Router action-id pseudo-origin, resolved in page, never fetched",
  },
];
const KNOWN_EXACT: Readonly<Record<string, string>> = {
  "http://": "scheme prefix string (marked autolink builds an <a href>), never fetched",
  "http://sr": "Solid Router base URL for parsing relative paths, never fetched",
  "http://localhost":
    "base URL for new URL() when location is absent (client library length bound), never fetched",
  "http://localhost/":
    "base URL for new URL() when location is absent (UI route parsing), never fetched",
};

/** Absolute http(s) and ws(s) URLs, and protocol-relative `//host.tld` after a quote, `(` or `=`. */
const URL_PATTERNS = [
  /\b(?:https?|wss?):\/\/[^\s"'`)<>\\,;]*/gu,
  /(?<=["'`(=]\s*)\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/[^\s"'`)<>\\,;]*)?/giu,
];

function atBoundary(url: string, prefix: string): boolean {
  if (!url.startsWith(prefix)) return false;
  const rest = url.slice(prefix.length);
  return prefix.endsWith("/") || rest === "" || rest === "." || /^[/?#]/u.test(rest);
}

export function staticReferences(
  sources: ReadonlyMap<string, string>,
  options: { readonly ignoredOrigins: readonly string[]; readonly productOrigin: string },
): StaticInventory {
  const found = new Map<string, { kind: string; sources: Set<string>; context: string }>();
  const productHost = options.productOrigin.replace(/^https?:/u, "");
  for (const [source, text] of sources) {
    for (const pattern of URL_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const url = match[0];
        if (options.ignoredOrigins.some((origin) => atBoundary(url, origin))) continue;
        const context = text.slice(Math.max(0, match.index - 60), match.index + url.length + 40);
        const kind =
          atBoundary(url, options.productOrigin) || atBoundary(url, productHost)
            ? "PRODUCT ORIGIN: absolute product URL the proxy did not rewrite"
            : (KNOWN_EXACT[url] ??
              KNOWN_REFERENCES.find((row) => atBoundary(url, row.prefix))?.kind ??
              "UNCLASSIFIED: review whether the page fetches it");
        const entry = found.get(url) ?? { kind, sources: new Set(), context };
        entry.sources.add(source);
        found.set(url, entry);
      }
    }
  }
  const references = [...found]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([url, entry]) => ({
      url,
      kind: entry.kind,
      sources: [...entry.sources].sort(),
      context: entry.context,
    }));
  return {
    references,
    unclassified: references.filter((reference) => reference.kind.startsWith("UNCLASSIFIED")),
    productOrigin: references.filter((reference) => reference.kind.startsWith("PRODUCT ORIGIN")),
  };
}

/** The frozen browser assets release assembly produces, as text (the library JSON decoded). */
export async function frozenTexts(): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const visit = async (directory: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await visit(path, `${name}/`);
      else if (entry.name === "client-library.json") {
        const library = JSON.parse(await readFile(path, "utf8")) as { bytesBase64: string };
        texts.set(
          `frozen/${name}#bytes`,
          Buffer.from(library.bytesBase64, "base64").toString("utf8"),
        );
      } else if (/\.(?:html|js|css|json)$/u.test(entry.name)) {
        texts.set(`frozen/${name}`, await readFile(path, "utf8"));
      }
    }
  };
  await visit(FIXTURE_FROZEN, "");
  return texts;
}

export interface FixtureIdentity {
  readonly directory: string;
  /** sha256 of the files that pin the served shell and runtime assets. */
  readonly sha256: Readonly<Record<string, string>>;
  /** The project-browser shell manifest, which names every shell asset path the page may load. */
  readonly shellManifest: Readonly<
    Record<string, { readonly path: string; readonly contentId: string }>
  >;
}

const FIXTURE_COMMAND = "pnpm test:fixture:project-service-runtime";

/**
 * Pin the generated fixture the product serves from, and refuse a stale one: the project-browser
 * shell is rebuilt from the checkout and its manifest must equal the fixture's. The page under
 * audit is that shell, so a stale fixture would audit bytes the product no longer serves.
 */
export async function fixtureIdentity(): Promise<FixtureIdentity> {
  const pinned = ["frozen-manifest.json", "project-browser/project-shell-assets.v5.json"];
  const sha256: Record<string, string> = {};
  for (const name of pinned) {
    const bytes = await readFile(join(FIXTURE_FROZEN, name)).catch((error: unknown) => {
      throw new Error(
        `project-service runtime fixture is missing ${name}; run \`${FIXTURE_COMMAND}\``,
        { cause: error },
      );
    });
    sha256[`frozen/${name}`] = createHash("sha256").update(bytes).digest("hex");
  }
  const fixtureManifest = JSON.parse(
    await readFile(join(FIXTURE_FROZEN, "project-browser/project-shell-assets.v5.json"), "utf8"),
  ) as Record<string, unknown>;
  const scratch = await mkdtemp(join(tmpdir(), "discovery-shell-bundle-"));
  try {
    const { buildProjectBrowserBundle } = (await import(
      resolve(PACKAGES, "browser-shell/build.mjs")
    )) as {
      buildProjectBrowserBundle(options: {
        assetsDirectory: string;
        manifestPath: string;
      }): Promise<{ manifest: unknown }>;
    };
    const { manifest } = await buildProjectBrowserBundle({
      assetsDirectory: join(scratch, "assets"),
      manifestPath: join(scratch, "project-shell-assets.v5.json"),
    });
    if (JSON.stringify(manifest) !== JSON.stringify(fixtureManifest)) {
      throw new Error(
        `project-service runtime fixture is stale: its project-browser shell differs from the checkout; ` +
          `run \`${FIXTURE_COMMAND}\`\nfixture: ${JSON.stringify(fixtureManifest)}\ncheckout: ${JSON.stringify(manifest)}`,
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  const shellManifest = Object.fromEntries(
    Object.entries(fixtureManifest)
      .filter(([, value]) => typeof value === "object" && value !== null)
      .map(([member, value]) => {
        const asset = value as { path: string; contentId: string };
        return [member, { path: asset.path, contentId: asset.contentId }];
      }),
  );
  return { directory: ".karst/test-fixtures/project-service-runtime", sha256, shellManifest };
}
