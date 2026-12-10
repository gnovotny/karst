# browser-node provenance

browser-node (`packages/browser-runtime/src/node/`) is a hard fork of [HeyPuter/node-worker](https://github.com/HeyPuter/node-worker)
at commit `8d0ab87f3977f0c22c8b4bd948ff2d090b95d35f`. Its license is AGPL-3.0-only;
the original notice is retained in `LICENSE`. Karst may copy and modify this code under
special permission from its authors, recorded by HUMAN on 2026-10-03.

The imported source includes the former Karst patches 0001–0020, applied in order. All
268 source files matched the previously built patched checkout before the Puter filesystem,
identity/authentication, peer transport and Service Worker paths were removed. Changes to this
fork are ordinary source commits; there is no node-worker upstream download pin or patch stack.

The upstream npm patch for `buffer@6.0.3` is retained through the workspace's declared
`patchedDependencies` at `patches/buffer@6.0.3.patch`. It implements Node's `base64url`
encoding, including the mutable-state identifiers the service process creates during startup,
and runs UTF-8 and base64 conversion on the platform's codecs (`TextDecoder`, `TextEncoder`,
`Uint8Array` `toBase64` and `fromBase64`), whose UTF-8 and base64 strings and bytes are Node's;
`byteLength` for base64 and `hex` decoding keep the package's own results.

Node JavaScript source remains a separate pinned input: Node v26.13.0, commit
`18b32a3b1552e199a01f1a8d9fd64aa756d3b75b`, fetched from its official source archive.
The package's `node-pins.json` records the archive URL and SHA-256, and its `node-patches/`
contains the small Node JavaScript patch set. Its `scripts/build-browser-node.mjs`,
`scripts/browser-node-build-options.mjs` and `scripts/prepare-node-source.mjs` build the bundles. Node source is cached outside this package and is not vendored.

Two files are not fork code: `guest/builtins/http2-constants.ts` is generated from Node's own
`http2.constants`, and `guest/relay/epoxy-wasm.d.ts` is epoxy's MIT typings
(`docs/THIRD-PARTY-LICENSES.md`).

The fork carries no wasm. The upstream OpenSSL/zlib/Brotli/llhttp/nghttp2 binding wasm and its
Emscripten recipe were removed: the crypto binding runs on `@noble/hashes` and `@noble/curves`,
and HTTP/1 parsing refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable`.

browser-node implements only what Karst, the generated project runtime, PGlite, the Pi agent
and the guest relay use (plan v1-browser-node-without-rewriter R7). `zlib` and `http2` keep only
their constants, `perf_hooks` only `performance`, `v8` only `getHeapStatistics` (upstream's member, restored
2026-11-24 for the resource monitor and reading the page's measured figure); `vm`, `repl` and `dns` are names only;
`net.BlockList`, `fs.glob` and `fs.Utf8Stream` were removed; `net` is Node's own `lib/net.js`, whose
servers listen on loopback inside the Worker. Each removed member
refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable` (`guest/builtins/unavailable-builtin.ts`).

The upstream Rust/Oxc module rewriter (SystemJS lowering and `await` wrapping) and SystemJS were
removed: the browser loads every ES module natively from
a URL (`guest/module/native.ts`), and CommonJS runs with only its dynamic `import`
keywords renamed (`guest/module/cjs.ts`).

The JavaScript bundles are workspace outputs, built by Rolldown through the release build cache.
The image carries those exact release outputs under `host/browser-node/`. Epoxy remains the
image's separately pinned network input, including its subscription-host relay route.

## vivari: the `net` bindings

`guest/node-core/internal-binding/tcp_wrap.ts` (`tcp_wrap`, `pipe_wrap`, `cares_wrap`) is adapted
from [vivari](https://github.com/maitrungduc1410/vivari) (MIT, "Copyright (c) 2026 Duc Trung Mai
and Vivari contributors"; notice in the file header), from `master` retrieved with `npx opensrc` on
2026-11-06 (a source snapshot without a commit id). Taken: the in-process loopback
TCP handle of `packages/runtime/node/bindings/net.js` (port registry, linked peer handles, inbox and
read pump, EOF and read-error delivery, close in a later phase than the ticks) and `parseIPv6` from
`bindings/ip.js`. Adapted: Node 26.13's StreamBase write contract (`writeBuffer(null, data)` returns
0 or a `WriteWrap`), `reset()` for `resetAndDestroy`, `onread` user buffers, Karst's keepalive in
place of vivari's liveness counter, and the guest relay (epoxy) as the transport for any
non-local address and for `tls`. vivari's kernel, cross-process pipe relay and Unix-socket loopback
were not taken; `pipe_wrap.Pipe` refuses KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
