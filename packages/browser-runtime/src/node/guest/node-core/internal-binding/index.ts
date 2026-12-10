// JS replacement for node's `internalBinding(name)` C++ bridge. Resolves the
// names that bundled `node_core/lib/*.js` modules ask for. Anything unmapped
// throws so we notice at runtime rather than silently producing undefined.
//
// To support a new upstream module, add an entry here.

import constants from "./constants";
import streamWrap from "./stream_wrap";
import tcpWrap, { caresWrap, pipeWrap } from "./tcp_wrap";
import uv from "./uv";
import url from "./url";
import urlPattern from "./url_pattern";
import encodingBinding from "./encoding_binding";
import utilBinding from "./util";
import bufferBinding from "./buffer";
import httpParser from "./http_parser/index.js";
import cryptoBinding from "./crypto";
import traceEvents from "./trace_events";
import types from "./types";
import config from "./config";
import timers from "./timers";
import asyncContextFrame from "./async_context_frame";
import fsBinding, { fsDirBinding } from "./fs";
import icu from "./icu";
import os from "./os";
import credentials from "./credentials";

// Resolved lazily, in two stages, because this module is unavoidably inside a
// cycle: `./crypto` pulls in node-core lib modules that reach
// `internal/util/inspect`, whose own top level calls `internalBinding('util')`.
// A plain `const bindings = {...}` read too early is `undefined` (the bundle's
// strictExecutionOrder turns module-level `const` into lazily assigned `var`)
// whenever the bundler orders that caller first — and which side wins shifts with
// any change to the fs or stream subgraphs.
//
// So: the lookup object is built on first call (not at module scope), and each
// entry is a thunk, so a binding module still in TDZ is only read when that
// specific binding is asked for. Every binding needed during bootstrap (util,
// types, constants, trace_events, timers, async_context_frame, uv) is a leaf
// module that sorts before this one; the heavy one (crypto) is only ever
// requested long after.
let lookup: Record<string, () => any> | undefined;

const permission = { has: () => true, drop: () => {} };
// `internal/timers` destructures it at load and queues a fired timer's async-context store
// cleanup after the callback's microtasks; the browser's microtask queue is V8's.
const taskQueue = { enqueueMicrotask: (callback: () => void) => queueMicrotask(callback) };

function buildLookup(): Record<string, () => any> {
  return {
    constants: () => constants,
    stream_wrap: () => streamWrap,
    tcp_wrap: () => tcpWrap,
    pipe_wrap: () => pipeWrap,
    cares_wrap: () => caresWrap,
    timers: () => timers,
    // AsyncContextFrame (upstream internal/async_context_frame.js) destructures
    // get/setContinuationPreservedEmbedderData at load and uses them as
    // current()/set(). `--async-context-frame` is enabled (see lib/internal/
    // options.js), so these are live: they read/write the shared holder that the
    // microtask and nextTick patches also mutate. See ./async_context_frame.
    async_context_frame: () => asyncContextFrame,
    uv: () => uv,
    url: () => url,
    url_pattern: () => urlPattern,
    encoding_binding: () => encodingBinding,
    util: () => utilBinding,
    // A leaf like `util`, so it is safe to resolve during bootstrap —
    // `internal/util/comparisons` reaches for it at its own top level.
    buffer: () => bufferBinding,
    http_parser: () => httpParser,
    crypto: () => cryptoBinding,
    trace_events: () => traceEvents,
    types: () => types,
    config: () => config,
    icu: () => icu,
    os: () => os,
    credentials: () => credentials,
    fs: () => fsBinding,
    fs_dir: () => fsDirBinding,
    // `internal/process/permission` reads it at load; the permission model is never enabled.
    permission: () => permission,
    task_queue: () => taskQueue,
  };
}

function internalBinding(name: string): any {
  lookup ??= buildLookup();
  const resolve = lookup[name];
  if (resolve === undefined) {
    throw new Error(`internalBinding('${name}') is not implemented in this runtime`);
  }
  const binding = resolve();
  if (binding === undefined) {
    throw new Error(
      `internalBinding('${name}') resolved to undefined — its module is ` +
        `probably still initializing (import cycle)`,
    );
  }
  return binding;
}

export default internalBinding;
