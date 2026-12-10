import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

import { parseAst } from "rolldown/parseAst";

/** Opt-in builtin member trace build (`src/node/guest/trace.ts`); off by default. */
export const BROWSER_NODE_TRACE = process.env.KARST_BROWSER_NODE_TRACE === "1";

export function browserNodeBuildOptions({ packageRoot, nodeSourceRoot }) {
  const rootDir = packageRoot;
  const nodeRoot = nodeSourceRoot;
  const nodeLibRoot = path.join(nodeRoot, "lib");
  const nodeDepsRoot = path.join(nodeRoot, "deps");
  const runtimeRoot = path.join(rootDir, "src/node/guest/node-core/lib");
  const nodeCoreMarkerQuery = "?node-core-from-plugin=1";

  // Node `lib/` modules Karst never runs, cut from the bundle. Rolldown follows a lazy `require`
  // as eagerly as any other, so each would add its whole closure. A cut module builds to a stub:
  // reading any member gives a function, and calling that member or the stub itself refuses with
  // KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable` naming the public member. Each value is that member's owner.
  // Adding a module here needs a reason Karst does not reach it; `util.styleText` is used and
  // stays.
  const CUT = new Map([
    // util.MIMEType, util.MIMEParams
    ["internal/mime", "util"],
    // util.parseArgs (with its `utils`): only Karst's native `eject` command calls it; Pi parses
    // its CLI, `--mode rpc` included, with its own function.
    ["internal/util/parse_args/parse_args", "util"],
    // util.diff, which alone pulls internal/assert/myers_diff
    ["internal/util/diff", "util"],
    // util.debounce and util.throttle: the module is the function
    ["internal/util/debounce", "util.debounce"],
    ["internal/util/throttle", "util.throttle"],
    // util.setTraceSigInt: worker_threads and a SIGINT watchdog
    ["internal/util/trace_sigint", "util"],
    // stream/iter: reachable only behind --experimental-stream-iter, which browser-node never
    // sets (Readable's toAsyncStreamable, FileHandle.pull/pullSync/writer). A key ending in `/`
    // cuts every module under it.
    ["internal/streams/iter/", "stream/iter"],
    // fs.glob, fs.globSync and fs.promises.glob already refuse (guest/builtins/fs/index.ts); the
    // module's one other caller is path.matchesGlob, which no Karst package calls.
    ["internal/fs/glob", "glob"],
    // fs.watch, fs.watchFile, fs.unwatchFile and fs.promises.watch refuse
    // (guest/builtins/fs/index.ts); the spec says file watching is not in the runtime.
    // internal/fs/promises reads `kFSWatchStart` and `watch` from watchers at load, which the
    // stub answers with refusing functions. With glob's, this cut drops minimatch (watch's
    // `ignore` option was its last importer).
    ["internal/fs/watchers", "fs"],
    ["internal/fs/recursive_watch", "fs"],
    // crypto keeps hashes, HMAC, randomness, timingSafeEqual, secret keys, Argon2 (project
    // auth's password hash) and the browser's webcrypto. No browser path calls the other KDFs,
    // asymmetric keys, signatures, ciphers, Diffie-Hellman, X.509, KEM or MACs (most already
    // refused in the binding). crypto.js requires each of these at load and reads only function
    // and class members.
    ...[
      "pbkdf2",
      "scrypt",
      "hkdf",
      "keygen",
      "diffiehellman",
      "cipher",
      "sig",
      "provider_mac",
      "x509",
      "certificate",
      "kem",
      // Node-crypto CryptoKey and WebCrypto algorithm support, required lazily by keys.js and
      // util.js; node-crypto CryptoKeys refuse and `crypto.subtle` is the browser's own.
      "webidl",
      "mac",
      "aes",
      "chacha20_poly1305",
      "rsa",
      "ec",
      "cfrg",
      "ml_dsa",
      "ml_kem",
    ].map((name) => [`internal/crypto/${name}`, "crypto"]),
  ]);
  const cutKey = (source) => {
    if (CUT.has(source)) return source;
    for (const key of CUT.keys()) if (key.endsWith("/") && source.startsWith(key)) return key;
    return undefined;
  };
  const CUT_PREFIX = "\0browser-node-cut:";
  const LAYER_REFUSAL = path.join(rootDir, "src/node/guest/layer-refusal.ts");
  function cutPlugin() {
    return {
      name: "browser-node-cut",
      load(id) {
        if (!id.startsWith(CUT_PREFIX)) return null;
        const owner = JSON.stringify(CUT.get(cutKey(id.slice(CUT_PREFIX.length))));
        return `const { layerRefusal } = require(${JSON.stringify(LAYER_REFUSAL)});
const refuse = (subject) => function refuse() {
  throw layerRefusal("member-unavailable", subject);
};
module.exports = new Proxy(refuse(${owner}), {
  get(target, key) {
    if (typeof key === "symbol" || key === "__esModule" || key === "then") return undefined;
    return key === "prototype" ? target.prototype : refuse(${owner} + "." + key);
  },
});
`;
      },
    };
  }

  function nodeCorePlugin() {
    // Resolve `request` (e.g. "buffer", "fs/promises") against, in order:
    //   1. a runtime override under runtimeRoot
    //   2. the real node source under nodeLibRoot (with a marker so we don't
    //      recurse on it)
    // Returns null if neither resolves. The `selfId` parameter lets a runtime
    // override do a bare import of its own name (`lib/buffer.js` does
    // `import 'buffer'`) and have us skip the override and fall through to the
    // npm polyfill via nodeResolve.
    async function resolveNodeRequest(ctx, request, importer, selfId) {
      const runtimeRequest = path.join(runtimeRoot, request);
      const resolvedRuntimeModule = await ctx.resolve(runtimeRequest, importer, { skipSelf: true });
      if (resolvedRuntimeModule) {
        const id = resolvedRuntimeModule.id.split("?")[0];
        if (id !== selfId) return id;
        // The runtime override matched the importer itself — fall through
        // to nodeResolve so the npm polyfill (e.g. `buffer`) is used,
        // rather than looping back into upstream node's `lib/<request>.js`
        // (which itself depends on `internal/<request>.js` and would form
        // a cycle through this same override).
        return null;
      }

      const nodeLibRequest = `${path.join(nodeLibRoot, request)}${nodeCoreMarkerQuery}`;
      const resolved = await ctx.resolve(nodeLibRequest, importer, { skipSelf: true });
      if (resolved) {
        return resolved.id.split("?")[0];
      }

      return null;
    }

    return {
      name: "node-core-plugin",
      async resolveId(source, importer) {
        if (source.endsWith(nodeCoreMarkerQuery)) return null;
        if (path.isAbsolute(source)) return null;
        if (source.startsWith(".")) return null;
        if (cutKey(source) !== undefined) return CUT_PREFIX + source;

        // Explicit `internal/deps/foo` -> node_core/deps/foo. Used by node
        // runtime files to reach bundled deps like undici and minimatch.
        if (source.startsWith("internal/deps/")) {
          const depsRequest = source.slice("internal/deps/".length);
          const depsModule = path.join(nodeDepsRoot, depsRequest);
          const resolvedDepsModule = await this.resolve(depsModule, importer, { skipSelf: true });
          if (resolvedDepsModule) {
            return resolvedDepsModule.id.replace(/^\0/, "").split("?")[0];
          }
          return null;
        }

        // Explicit `internal/fs/foo` -> runtime override under internal/fs/,
        // falling through to upstream `node_core/lib/internal/fs/foo.js` if
        // no override exists. Overrides take precedence so unsupported fs
        // internals (`watchers`, `rimraf`, `cp`, ...) can be replaced with
        // loud throw-stubs while supported ones (`glob`, `utils`, ...) flow
        // through to the upstream implementation.
        if (source.startsWith("internal/fs/")) {
          const fsRequest = source.slice("internal/fs/".length);
          const fsModule = path.join(runtimeRoot, "internal", "fs", fsRequest);
          const resolvedFsModule = await this.resolve(fsModule, importer, { skipSelf: true });
          if (resolvedFsModule) return resolvedFsModule.id.split("?")[0];

          const nodeLibRequest = `${path.join(nodeLibRoot, "internal", "fs", fsRequest)}${nodeCoreMarkerQuery}`;
          const resolved = await this.resolve(nodeLibRequest, importer, { skipSelf: true });
          if (resolved) return resolved.id.split("?")[0];

          throw new Error(`Cannot resolve internal/fs/${fsRequest}`);
        }

        // Explicit `node-core:foo` is the only way our own (audited) source
        // is allowed to reach the node runtime. Any other usage from outside
        // the node tree falls through to the rest of the resolver chain
        // and will fail to resolve.
        if (source.startsWith("node-core:")) {
          const request = source.slice("node-core:".length);
          const resolved = await resolveNodeRequest(this, request, importer, null);
          if (resolved) return resolved;
          throw new Error(`Unsupported node-core module: ${request}`);
        }

        // Bare and `node:` imports are only relaxed when they originate from
        // inside the node runtime tree itself (upstream node_core sources, the
        // bundled `internal/deps/*` packages, our hand-written runtime
        // overrides) or from inside a third-party npm package — both are
        // expected to talk to node APIs without ceremony. Audited code in
        // src/node/guest/ must use `node-core:` instead, so an accidental bare
        // `import 'fs'` there fails the build.
        const importerInRelaxedZone = Boolean(
          importer &&
          (importer.startsWith(nodeLibRoot) ||
            importer.startsWith(nodeDepsRoot) ||
            importer.startsWith(runtimeRoot) ||
            importer.includes(`${path.sep}node_modules${path.sep}`)),
        );
        if (!importerInRelaxedZone) return null;

        const usesNodeProtocol = source.startsWith("node:");
        const request = usesNodeProtocol ? source.slice("node:".length) : source;

        // If a runtime override does a bare import of its own name
        // (`lib/buffer.js` does `import 'buffer'`), skip the override so
        // nodeResolve finds the npm polyfill instead of looping back here.
        const selfId =
          importer &&
          importer.startsWith(runtimeRoot) &&
          path.relative(runtimeRoot, importer).replace(/\.[mc]?js$/, "") === request
            ? importer
            : null;

        return resolveNodeRequest(this, request, importer, selfId);
      },
    };
  }

  // `require()` of an ES module. Rolldown returns the module's namespace object. The runtime overrides
  // are ES modules whose default export is often what Node's CommonJS lib expects `require` to return:
  // `internal/assert` exports `assert` and its callers call `require('internal/assert')(value)`.
  // Rollup's CommonJS plugin made that namespace callable (its `getAugmentedNamespace`), and so does
  // this: a required ES module whose default export is a function is answered by a function that calls
  // or constructs that default, carries its prototype and exposes every export as a getter. Other
  // namespaces pass through; they already carry `__esModule` and every export, as Rollup's did.
  const REQUIRED_ES_MODULE = "\0browser-node-required-es-module:";
  const AUGMENT = "\0browser-node-augmented-namespace";
  const AUGMENT_SOURCE = `module.exports = function augmentedNamespace(n) {
	var f = n.default;
	if (typeof f !== "function") return n;
	var a = function a() {
		var isInstance = false;
		try { isInstance = this instanceof a; } catch {}
		if (isInstance) return Reflect.construct(f, arguments, this.constructor);
		return f.apply(this, arguments);
	};
	a.prototype = f.prototype;
	Object.defineProperty(a, "__esModule", { value: true });
	Object.keys(n).forEach(function (k) {
		var d = Object.getOwnPropertyDescriptor(n, k);
		Object.defineProperty(a, k, d.get ? d : { enumerable: true, get: function () { return n[k]; } });
	});
	return a;
};
`;

  const MODULE_DECLARATIONS = new Set([
    "ImportDeclaration",
    "ExportNamedDeclaration",
    "ExportDefaultDeclaration",
    "ExportAllDeclaration",
  ]);

  function requiredEsModulePlugin() {
    // Whether a file is an ES module, from its own syntax. (`this.load` in resolveId would report
    // Rolldown's format but waits on import cycles.)
    const esModules = new Map();
    async function isEsModule(id) {
      if (!path.isAbsolute(id) || !/\.(?:m?js|ts)$/u.test(id)) return false;
      let known = esModules.get(id);
      if (known === undefined) {
        const program = parseAst(
          await readFile(id, "utf8"),
          { lang: id.endsWith(".ts") ? "ts" : "js", sourceType: "unambiguous" },
          id,
        );
        known =
          id.endsWith(".mjs") || program.body.some((node) => MODULE_DECLARATIONS.has(node.type));
        esModules.set(id, known);
      }
      return known;
    }
    return {
      name: "required-es-module",
      async resolveId(source, importer, options) {
        if (source === AUGMENT) return AUGMENT;
        if (options.kind !== "require-call" || importer?.startsWith(REQUIRED_ES_MODULE))
          return null;
        const resolved = await this.resolve(source, importer, {
          kind: "require-call",
          skipSelf: true,
        });
        if (resolved === null || resolved.external) return resolved;
        return (await isEsModule(resolved.id)) ? REQUIRED_ES_MODULE + resolved.id : resolved;
      },
      load(id) {
        if (id === AUGMENT) return AUGMENT_SOURCE;
        if (!id.startsWith(REQUIRED_ES_MODULE)) return null;
        const target = JSON.stringify(id.slice(REQUIRED_ES_MODULE.length));
        return `module.exports = require(${JSON.stringify(AUGMENT)})(require(${target}));\n`;
      },
    };
  }

  // KARST_BROWSER_NODE_TRACE=1 only: inject src/node/guest/trace.ts's builtin member trace. Each
  // edit is an exact source text; a missing one fails the build. Off, the options are unchanged.
  const TRACE = path.join(rootDir, "src/node/guest/trace.ts");
  const traceImport = (names) => `import { ${names} } from ${JSON.stringify(TRACE)};\n`;
  const TRACE_EDITS = new Map([
    ["src/node/guest/bootstrap.ts", [["", `import ${JSON.stringify(TRACE)};\n`]]],
    [
      "src/node/guest/builtins/index.ts",
      [
        [
          "export default internalModules;",
          traceImport("installRegistry as __bnTraceInstall") +
            "__bnTraceInstall(internalModules);\nexport default internalModules;",
        ],
      ],
    ],
    [
      "src/node/guest/module/resolve.ts",
      [
        ["", traceImport("traceModule as __bnTraceModule")],
        [
          "exports: (internalModules as any)[bare],",
          "exports: __bnTraceModule(bare, (internalModules as any)[bare]),",
        ],
        [
          "exports: (internalModules as any)[target],",
          "exports: __bnTraceModule(target, (internalModules as any)[target]),",
        ],
      ],
    ],
    [
      "src/node/guest/module/native.ts",
      [
        ["", traceImport("traceNamed as __bnTraceNamed")],
        [
          "const named = new Proxy(module, {",
          "const named = new Proxy(__bnTraceNamed(name, module), {",
        ],
      ],
    ],
    [
      "src/node/guest/module/globals.ts",
      [
        ["", traceImport("traceGlobal as __bnTraceGlobal")],
        [
          "process: internalModules.process,",
          'process: __bnTraceGlobal("process", internalModules.process),',
        ],
        [
          "Buffer: internalModules.buffer.Buffer,",
          'Buffer: __bnTraceGlobal("Buffer", internalModules.buffer.Buffer),',
        ],
      ],
    ],
    [
      "src/node/guest/index.ts",
      [
        ["", traceImport("traceEntry as __bnTraceEntry, flush as __bnTraceFlush")],
        [
          'if (entry.module === "esm") await esmImport(entry.target, true);',
          "__bnTraceEntry(entry.target, run.argv, run.thread !== undefined);\n" +
            '        if (entry.module === "esm") await esmImport(entry.target, true);',
        ],
        ["await flushConsole();", "__bnTraceFlush();\n      await flushConsole();"],
      ],
    ],
  ]);
  function tracePlugin() {
    return {
      name: "browser-node-trace",
      transform(code, id) {
        const edits = TRACE_EDITS.get(path.relative(rootDir, id.split("?")[0]));
        if (edits === undefined) return null;
        let out = code;
        for (const [from, to] of edits) {
          if (from === "") out = to + out;
          else if (out.split(from).length !== 2)
            throw new Error(`browser-node trace: ${id} has no single ${JSON.stringify(from)}`);
          else out = out.replace(from, () => to);
        }
        return { code: out };
      },
    };
  }

  // Every warning fails the build.
  function onLog(level, log, handler) {
    if (level === "warn") throw new Error(`browser-node build ${log.code}: ${log.message}`);
    handler(level, log);
  }

  return [
    {
      input: path.join(rootDir, "src/node/guest/bootstrap.ts"),
      output: {
        format: "es",
        // CommonJS interop leaves required ES modules lazily initialized, in first-use order.
        // bootstrap.ts depends on ES order: proxies, then Node's primordials, then the platform
        // primordials, all before the runtime graph.
        strictExecutionOrder: true,
      },
      // No `//#region <path>` markers: their paths are relative to the working directory and would
      // carry the checkout and Node source cache locations into the bundle bytes.
      experimental: { attachDebugInfo: "none" },
      platform: "browser",
      // The TypeScript transform takes its class-field semantics from the tsconfig. Its ES2022
      // target lowers nothing: the sources use no later syntax, and no transform target is set,
      // so Node's own lib is not lowered either.
      tsconfig: path.join(rootDir, "tsconfig.json"),
      onLog,
      resolve: {
        // Builtin names (`buffer`, `string_decoder`, `punycode`) resolve to their npm polyfills.
        mainFields: ["browser", "module", "main"],
        // An extensionless request prefers ESM `.mjs`, so Node's `internal/deps/acorn/...` bundles
        // acorn's `dist/*.mjs` rather than its UMD `dist/*.js`.
        extensions: [".mjs", ".js", ".json", ".ts"],
      },
      transform: {
        // Free references only. `primordials` occurs free only in Node's lib and the runtime
        // overrides (node-core/lib); TypeScript sources declare no such global, so the typecheck
        // rejects a free reference there.
        inject: {
          process: [
            path.join(rootDir, "src", "node", "guest", "builtins", "process.ts"),
            "default",
          ],
          internalBinding: [
            path.join(rootDir, "src", "node", "guest", "node-core", "internal-binding", "index.ts"),
            "default",
          ],
          primordials: [
            path.join(rootDir, "src", "node", "guest", "node-core", "primordials.ts"),
            "default",
          ],
        },
      },
      plugins: [
        requiredEsModulePlugin(),
        cutPlugin(),
        nodeCorePlugin(),
        ...(BROWSER_NODE_TRACE ? [tracePlugin()] : []),
        {
          // cjs-module-lexer's `exports` field routes ESM imports to the
          // wasm-backed `dist/lexer.mjs`, which throws "Not initialized"
          // unless `init()`/`initSync()` runs first. The Worker calls
          // `parse` synchronously (module/native.ts, resolve.ts), so route to the pure-JS
          // `lexer.js` (the package's `default` condition) instead.
          name: "cjs-module-lexer-sync",
          resolveId(source) {
            if (source !== "cjs-module-lexer") return null;
            return createRequire(import.meta.url).resolve("cjs-module-lexer");
          },
        },
      ],
    },
    {
      input: path.join(rootDir, "src/node/host/index.ts"),
      output: { format: "es" },
      experimental: { attachDebugInfo: "none" },
      platform: "browser",
      tsconfig: path.join(rootDir, "tsconfig.json"),
      onLog,
    },
  ];
}
