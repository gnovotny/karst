import fs from "./fs";
import net from "./net";
import http from "./http";
import process from "./process";
import events from "./events";
import stream from "./stream";
import streamPromises from "./stream-promises";
import streamConsumers from "./stream-consumers";
import streamWeb from "./stream-web";
import buffer from "./buffer";
import path from "./path";
import pathPosix from "./path-posix";
import pathWin32 from "./path-win32";
import util from "./util";
import zlib from "./zlib";
import readline from "./readline";
import readlinePromises from "./readline-promises";
import childProcess from "./child_process";
import os from "./os";
import dns, { dnsPromises } from "./dns";
import timersPromises from "./timers-promises";
import tls from "./tls";
import https from "./https";
import crypto from "./crypto";
import url from "./url";
import stringDecoder from "./string_decoder";
import querystring from "./querystring";
import assert from "./assert";
import diagnosticsChannel from "./diagnostics_channel";
import workerThreads from "./worker_threads";
import vm from "./vm";
import constants from "./constants";
import http2 from "./http2";
import asyncHooks from "./async_hooks";
import console from "./console";
import timers from "./timers";
import utilTypes from "./util-types";
import perfHooks from "./perf_hooks";
import tty from "./tty";
import repl from "./repl";
import v8 from "./v8";
import { createRequire, Module, nodeModulePaths } from "../module/cjs";
import { request, on } from "../channels";
import { loaderModule } from "../module/redirect";
import { runtimeModule } from "../runtime";
import { registerHooks } from "../module/hooks";
import { NODE_BUILTIN_MODULES, nodeBuiltinName } from "./builtin-names";
// @ts-ignore
import punycode from "node-core:punycode";
import { isInsideNodeModules } from "../node-core/internal-binding/util";
import { nodePrimordials as p } from "../node-primordials";
import { platformPrimordials as platform } from "../platform-primordials";

// TODO
(performance as any).markResourceTiming = () => {};

let internalModules = {
  events,
  stream,
  "stream/promises": streamPromises,
  // Real node builtins in their own right, not aliases: `require("stream/consumers")` never
  // consults `stream`, so leaving them out sent the specifier to `node_modules` resolution and
  // then to an ENOENT on a path that was never going to exist.
  "stream/consumers": streamConsumers,
  "stream/web": streamWeb,
  buffer,
  path,
  "path/posix": pathPosix,
  "path/win32": pathWin32,
  util,
  "util/types": utilTypes,
  zlib,
  fs,
  net,
  http,
  "fs/promises": fs.promises,
  process,
  readline,
  repl,
  "readline/promises": readlinePromises,
  child_process: childProcess,
  os,
  dns,
  "dns/promises": dnsPromises,
  timers,
  "timers/promises": timersPromises,

  tls,
  crypto,
  url,
  string_decoder: stringDecoder,
  querystring,
  assert,
  "assert/strict": assert.strict,
  diagnostics_channel: diagnosticsChannel,
  worker_threads: workerThreads,
  https,
  vm,
  constants,

  perf_hooks: perfHooks,
  // `builtinModules` and the rest are filled in below: they need the finished registry, which does
  // not exist until this object literal closes.
  module: {
    createRequire: createRequire,
    builtinModules: null as any,
    // node's off-thread `register` hooks and ESM export syncing are not implemented; they are
    // called opportunistically, so they accept and do nothing rather than throw.
    register() {},
    // node's synchronous customization hooks (Karst patch): see ../module/hooks.ts.
    registerHooks,
    syncBuiltinESMExports() {},
    // There is no on-disk V8 code cache here, so the compile cache is never enabled, and
    // these answer exactly what node answers when it is disabled.
    constants: {
      compileCacheStatus: { FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 },
    },
    enableCompileCache() {
      return { status: 3, message: "the compile cache is not available in node-worker" };
    },
    getCompileCacheDir() {
      return undefined;
    },
    flushCompileCache() {},
  } as any,
  tty,
  v8,
  http2,
  async_hooks: asyncHooks,
  console,
};

/*
 * Two deprecated builtins, defined as node loads them: on first use, with node's warning then.
 * `punycode` is node's own module (the bundle evaluates it without the warning; see
 * node-patches/0005); `sys` is `util` itself.
 */
let punycodeWarned = false;
p.ObjectDefineProperty(internalModules, "punycode", {
  get() {
    if (!punycodeWarned) {
      punycodeWarned = true;
      if (!isInsideNodeModules())
        process.emitWarning(
          "The `punycode` module is deprecated. Please use a userland alternative instead.",
          "DeprecationWarning",
          "DEP0040",
        );
    }
    return punycode;
  },
  enumerable: true,
  configurable: true,
});
let sysWarned = false;
p.ObjectDefineProperty(internalModules, "sys", {
  get() {
    if (!sysWarned) {
      sysWarned = true;
      process.emitWarning(
        "sys is deprecated. Use `node:util` instead.",
        "DeprecationWarning",
        "DEP0025",
      );
    }
    return util;
  },
  enumerable: true,
  configurable: true,
});

/*
 * node's own list, not the modules implemented here (see ./builtin-names.ts): a program checking
 * whether something is a builtin is usually deciding whether to look in node_modules, and either
 * wrong answer sends it somewhere that does not exist.
 */
const builtinNames = p.ArrayPrototypeSlice(NODE_BUILTIN_MODULES);
const isBuiltin = (name: string) => nodeBuiltinName(platform.String(name)) !== undefined;

/*
 * Not a node builtin, and deliberately spelled so nobody could think it is: how a program asks
 * its host a question by name and hears its events. See ../channels.ts.
 *
 *   const answer = await require("browser-node/channel").request("karst:op", args);
 */
(internalModules as Record<string, unknown>)["browser-node/channel"] = {
  request,
  on,
};
// The host's ES-module redirect, set by its boot code (see ../module/redirect.ts).
(internalModules as Record<string, unknown>)["browser-node/loader"] = loaderModule;
(internalModules as Record<string, unknown>)["browser-node/runtime"] = runtimeModule;

internalModules["module"].builtinModules = builtinNames;
internalModules["module"].isBuiltin = isBuiltin;

/**
 * `module.Module`: the class of every CommonJS module record (see ../module/cjs.ts), with the
 * statics callers reach for — `createRequire`, `builtinModules`, `isBuiltin`, `_cache` (set in
 * ../module/cjs.ts, which this module loads ahead of) and `_nodeModulePaths`, which bundlers and test runners use to
 * reconstruct a resolution chain without doing the path walk themselves.
 */
p.ObjectAssign(Module, {
  createRequire,
  builtinModules: builtinNames,
  isBuiltin,
  _nodeModulePaths: nodeModulePaths,
});
internalModules["module"].Module = Module;
internalModules["module"]._nodeModulePaths = (
  Module as unknown as { _nodeModulePaths: unknown }
)._nodeModulePaths;

// Node 22+, and a feature-detection helper before it is anything else: it returns undefined for an
// unknown id rather than throwing, which is the whole reason callers prefer it to a bare `require`.
// Lives here rather than in ./process.ts because it needs this registry, and reaching for it from
// there would cycle back through this file.
(process as unknown as Record<string, unknown>).getBuiltinModule = (id: string) => {
  const name = p.StringPrototypeReplace(platform.String(id), /^node:/, "");
  return p.ObjectPrototypeHasOwnProperty(internalModules, name)
    ? (internalModules as Record<string, unknown>)[name]
    : undefined;
};

export default internalModules;
