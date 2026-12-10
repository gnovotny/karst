// Host-side image assembly. These bundles select the pinned packages' browser glue;
// initialization and synchronous scanner/transform calls still run inside the browser Worker.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export interface BrowserProviderBundles {
  readonly lightning: string;
  readonly esbuild: string;
  readonly oxide: string;
  readonly oxideWorker: string;
  readonly sqliteWorker: string;
}

function replaceOnce(source: string, before: string, after: string): string {
  if (source.split(before).length !== 2) {
    throw new Error(`pinned browser provider entry changed: ${before}`);
  }
  return source.replace(before, after);
}

// esbuild-wasm's browser service runs Go in the current JS realm with worker:false.
// Its private Go fs object can use the guest's path operations, but opening a guest fd
// from a Go fs callback returns EINVAL. Give that private object read-only handles
// backed by exact guest file bytes, then leave package resolution to esbuild itself.
const ESBUILD_GUEST_FS = `
      const karstNodeFs = require('node:fs');
      const karstGuestFs = Object.fromEntries(Object.entries(karstNodeFs)
        .map(([key, value]) => [key, typeof value === 'function' ? value.bind(karstNodeFs) : value]));
      const karstHandles = new Map();
      let karstNextFd = 1000000;
      const karstClose = karstGuestFs.close;
      const karstFstat = karstGuestFs.fstat;
      karstGuestFs.open = (path, flags, mode, callback) => {
        try {
          if (flags !== 0 && flags !== karstGuestFs.constants.O_DIRECTORY) {
            const error = new Error('esbuild guest filesystem is read-only');
            error.code = 'EACCES';
            callback(error);
            return;
          }
          const stat = karstNodeFs.statSync(path);
          if (flags === karstGuestFs.constants.O_DIRECTORY && !stat.isDirectory()) {
            const error = new Error('not a directory');
            error.code = 'ENOTDIR';
            callback(error);
            return;
          }
          const fd = karstNextFd++;
          karstHandles.set(fd, { stat, bytes: stat.isFile() ? karstNodeFs.readFileSync(path) : null, position: 0 });
          callback(null, fd);
        } catch (error) { callback(error); }
      };
      karstGuestFs.fstat = (fd, callback) => {
        const handle = karstHandles.get(fd);
        return handle === undefined ? karstFstat(fd, callback) : callback(null, handle.stat);
      };
      karstGuestFs.close = (fd, callback) => {
        if (!karstHandles.has(fd)) return karstClose(fd, callback);
        karstHandles.delete(fd);
        callback(null);
      };
      karstGuestFs.read = (fd, buffer, offset, length, position, callback) => {
        const handle = karstHandles.get(fd);
        if (handle === undefined) return karstNodeFs.read(fd, buffer, offset, length, position, callback);
        if (handle.bytes === null) {
          const error = new Error('is a directory');
          error.code = 'EISDIR';
          callback(error);
          return;
        }
        const at = position === null ? handle.position : position;
        const count = Math.max(0, Math.min(length, handle.bytes.length - at));
        buffer.set(handle.bytes.subarray(at, at + count), offset);
        if (position === null) handle.position = at + count;
        callback(null, count, buffer);
      };
      let globalThis = { fs: karstGuestFs, process: require('node:process'), path: require('node:path') };`;

/** imageTree must already have been verified by the image builder. */
export async function buildBrowserProviderBundles(
  imageTree: string,
): Promise<BrowserProviderBundles> {
  const modules = join(resolve(imageTree), "node_modules");
  const oxideRoot = join(modules, "@tailwindcss/oxide-wasm32-wasi");
  const browserOptions = {
    bundle: true,
    platform: "browser",
    write: false,
    absWorkingDir: resolve(imageTree),
  } as const;
  const [lightning, esbuild, oxideWorker, oxide, sqliteWorker] = await Promise.all([
    build({
      ...browserOptions,
      entryPoints: [join(modules, "lightningcss-wasm/index.mjs")],
      format: "cjs",
    }),
    build({
      ...browserOptions,
      entryPoints: [join(modules, "esbuild-wasm/lib/browser.js")],
      format: "cjs",
      external: ["node:*"],
      // Go's memory views require browser codecs, rather than the guest's Node codecs.
      // Defines are lexical to this bundle; guest globals remain unchanged.
      define: { TextDecoder: "self.TextDecoder", TextEncoder: "self.TextEncoder" },
      plugins: [
        {
          name: "esbuild-guest-filesystem",
          setup(builder) {
            builder.onLoad({ filter: /esbuild-wasm\/lib\/browser\.js$/ }, async ({ path }) => {
              let source = await readFile(path, "utf8");
              source = replaceOnce(
                source,
                "      let globalThis = {};\n      for (let o = self;",
                `${ESBUILD_GUEST_FS}\n      for (let o = self;`,
              );
              const seam = source.indexOf(ESBUILD_GUEST_FS);
              if (seam < 0) throw new Error("pinned esbuild browser filesystem seam changed");
              const prefix = source.slice(0, seam);
              let service = source.slice(seam);
              service = replaceOnce(
                service,
                "        fs.writeSync = (fd, buffer) => {",
                `        const karstFileWrite = fs.write;
        fs.write = (fd, buffer, offset, length, position, callback) => {
          if (fd !== 1 && fd !== 2) return karstFileWrite(fd, buffer, offset, length, position, callback);
          try { callback(null, fs.writeSync(fd, buffer.subarray(offset, offset + length))); }
          catch (error) { callback(error); }
        };
        fs.writeSync = (fd, buffer) => {`,
              );
              service = replaceOnce(
                service,
                '            throw new Error("Bad write");',
                "            return karstNodeFs.writeSync(fd, buffer);",
              );
              service = replaceOnce(
                service,
                "        fs.read = (fd, buffer, offset, length, position, callback) => {",
                `        const karstFileRead = fs.read;
        fs.read = (fd, buffer, offset, length, position, callback) => {
          if (fd !== 0) return karstFileRead(fd, buffer, offset, length, position, callback);`,
              );
              return {
                contents: prefix + service,
                resolveDir: join(modules, "esbuild-wasm/lib"),
                loader: "js",
              };
            });
          },
        },
      ],
    }),
    build({
      ...browserOptions,
      entryPoints: [join(oxideRoot, "wasi-worker-browser.mjs")],
      format: "esm",
    }),
    build({
      ...browserOptions,
      entryPoints: [join(oxideRoot, "tailwindcss-oxide.wasi-browser.js")],
      format: "cjs",
      define: {
        // The browser entry's dependencies otherwise detect the guest's process object
        // and call Node Worker.on() on a browser Worker.
        process: "undefined",
        TextDecoder: "self.TextDecoder",
        TextEncoder: "self.TextEncoder",
        Worker: "self.Worker",
        URL: "self.URL",
        fetch: "self.fetch",
      },
      plugins: [
        {
          name: "oxide-explicit-initialization",
          setup(builder) {
            builder.onLoad({ filter: /tailwindcss-oxide\.wasi-browser\.js$/ }, async ({ path }) => {
              const source = await readFile(path, "utf8");
              const boundary = source.indexOf("export const { fs: __fs, vol: __volume } = memfs()");
              if (boundary < 0) throw new Error("pinned Oxide browser initializer changed");
              const imports = source.slice(0, boundary);
              let body = source.slice(boundary);
              body = replaceOnce(
                body,
                "export const { fs: __fs, vol: __volume } = memfs()",
                "const { fs: __fs, vol: __volume } = memfs()",
              );
              body = replaceOnce(body, "export default __napiModule.exports", "");
              body = replaceOnce(body, "export const Scanner = __napiModule.exports.Scanner", "");
              body = replaceOnce(
                body,
                "const __wasmUrl = new URL('./tailwindcss-oxide.wasm32-wasi.wasm', import.meta.url).href",
                "",
              );
              body = replaceOnce(
                body,
                "const __wasmFile = await fetch(__wasmUrl).then((res) => res.arrayBuffer())",
                "const __wasmFile = wasmBytes",
              );
              body = replaceOnce(
                body,
                "new URL('./wasi-worker-browser.mjs', import.meta.url)",
                "workerUrl",
              );
              body = replaceOnce(body, "return worker", "workers.push(worker); return worker");
              // An explicit async boundary lets the browser runtime load the CJS bundle without
              // relying on its incomplete ESM loader. The scanner remains sync.
              return {
                contents: `${imports}\nexport async function initialize(wasmBytes, workerUrl) {
                const workers = [];
                try {
                  ${body}
                  return { Scanner: __napiModule.exports.Scanner,
                    async ready() {
                      // The first scan starts emnapi's worker pool. Let its WASM
                      // load finish before a larger synchronous scan blocks the browser Worker.
                      new __napiModule.exports.Scanner({ sources: [] })
                        .scanFiles([{ content: 'x', extension: 'html' }]);
                      if (workers.length === 0 || workers.some(worker => !worker.whenLoaded)) {
                        throw new Error('Oxide worker readiness was not exposed by the pinned runtime');
                      }
                      await Promise.all(workers.map(worker => worker.whenLoaded));
                    },
                    dispose() { for (const worker of workers) worker.terminate(); } };
                } catch (error) {
                  for (const worker of workers) worker.terminate();
                  throw error;
                }
              }`,
                resolveDir: oxideRoot,
                loader: "js",
              };
            });
          },
        },
      ],
    }),
    // Workspace source, not a pin. Its dynamic import of sqlite-wasm is a URL, so it stays external.
    build({
      ...browserOptions,
      entryPoints: [fileURLToPath(new URL("./sqlite-worker.ts", import.meta.url))],
      format: "esm",
    }),
  ]);
  return {
    lightning: lightning.outputFiles[0]!.text,
    esbuild: esbuild.outputFiles[0]!.text,
    oxide: oxide.outputFiles[0]!.text,
    oxideWorker: oxideWorker.outputFiles[0]!.text,
    sqliteWorker: sqliteWorker.outputFiles[0]!.text,
  };
}
