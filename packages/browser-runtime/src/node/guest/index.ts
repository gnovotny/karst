// bootstrap.ts loads upstream primordials before this runtime graph.
import "./early-import";

import type { ControlCall } from "../shared/wire/control";
import { KIND_CONTROL } from "../shared/wire/kinds";
import { makeDispatcher } from "../shared/wire/router";

// Applied before a run's module is required; see the `ctl.execute` handler.
import { initThread } from "./builtins/worker_threads";
import { installRuntime } from "./runtime";
import type { Entry, InitializerContext, RunOptions } from "../shared/types";
import { setCWD } from "./state";
import { captureCjsBuiltins, require, requireMain } from "./module/cjs";
import { esmImport } from "./module/esm";
import { answerLower, setModuleRoute } from "./module/lower-handler";
import { enableNativeModules } from "./module/native";
import { captureResolverBuiltins, configureLoadSet, flushLoadSet } from "./module/resolve";
// Imported, not the injected free `process`: an injected import would precede ./early-import.
import nodeProcess, {
  callbackScope,
  finishRun,
  setArgv,
  setEnv,
  startRun,
  takeExitCode,
} from "./builtins/process";
// Node's pre-execution step: `util.debuglog` sections come from the run's `NODE_DEBUG`.
// @ts-ignore resolved by the worker build.
import { initializeDebugEnv } from "node-core:internal/util/debuglog";
// @ts-ignore resolved by the worker build.
import { emitWarning, onWarning } from "node-core:internal/process/warning";
import { ProcessExit } from "./exit";
import { flushConsole, initConsole, setIsTTY } from "./console";
import { bootstrap, wire } from "./port";
import { drain, installPlatformRefs, refCount, setKeepaliveEnabled } from "./keepalive";
// Imported for its side effect: the module registers the `chan` dispatcher on the
// router as it evaluates. A leaf module — a Map and two functions — so a direct edge
// from the entry is safe.
import "./channels";
// Registers the resource monitor's runtime events (memory figures, the lateness probe) at boot, so
// an event the page posts once the Worker is ready finds its listener.
import "./resources";
// A leaf module (no `process`, no primordials), so a direct edge from the entry is safe here
// where an edge into the fs barrel would not be.
import { initTransport } from "./builtins/fs/transport";

// Node's bootstrap: `process.emitWarning` and the default `'warning'` listener that prints it.
nodeProcess.emitWarning = emitWarning;
nodeProcess.on("warning", onWarning);

// Control is one dispatcher among the kinds now, registered on the same router that
// answers filesystem and process messages. It used to be `setMessageHandler` — a second
// envelope with its own inflight map, its own error shape and its own way of telling a
// reply from a request.
wire.router.register(
  KIND_CONTROL,
  makeDispatcher<ControlCall>(KIND_CONTROL, async (m, _parts, attachments) => {
    if (m.op === "ctl.init") {
      captureResolverBuiltins();
      configureLoadSet(m.loadSet);
      setModuleRoute(m.thread, m.moduleBase, m.builtinBase);
      enableNativeModules();
      captureCjsBuiltins();
      setCWD(m.cwd);
      setIsTTY(m.isTTY);
      initializeDebugEnv(nodeProcess.env.NODE_DEBUG);
      initConsole({ isTTY: m.isTTY });
      setKeepaliveEnabled(!!m.keepalive);
      // Preserve the platform wasm entry points for packages running in this worker.
      // Epoxy itself now loads on the page.
      installPlatformRefs();

      // A shared-memory sync channel rides the bootstrap after the wire port.
      let capabilities = initTransport(m.vfs, attachments[0] as MessagePort | undefined);
      return { value: { capabilities } };
    }
    if (m.op === "ctl.execute") {
      const run = attachments[m.optionsAttachment] as RunOptions;
      setArgv(run.argv ?? ["node", m.target]);
      if (run.env) setEnv(run.env);
      initializeDebugEnv(nodeProcess.env.NODE_DEBUG);
      startRun();
      /*
       * Before the module, not after: `require("worker_threads").parentPort` is read at
       * module scope, so by the time the first line runs the port has to be a port. The
       * page makes that possible by awaiting `chan.open` before sending this call, and
       * `workerData` rides as a structured-cloned attachment because JSON would flatten a
       * Map or a typed array into something else.
       */
      installRuntime(run.runtime);
      initThread(run.thread);

      let exitCode: number;
      try {
        let entry: Entry = { target: m.target, module: m.module };
        if (run.initializer) {
          if (!run.runtime) throw new Error("runtime initializer requires a run context");
          const initializer =
            run.initializer.module === "esm"
              ? await esmImport(run.initializer.target)
              : require(run.initializer.target);
          if (typeof initializer?.initialize !== "function")
            throw new Error("runtime initializer exports no initialize function");
          const context: InitializerContext = { ...run.runtime, ...entry };
          const selected = (await initializer.initialize(context)) as Entry | undefined;
          if (selected !== undefined) {
            if (
              typeof selected?.target !== "string" ||
              (selected.module !== "cjs" && selected.module !== "esm")
            ) {
              throw Object.assign(new Error("runtime initializer returned an invalid entry"), {
                code: "ERR_BROWSER_NODE_INITIALIZER",
              });
            }
            entry = selected;
          }
        }
        if (entry.module === "esm") await esmImport(entry.target, true);
        else if (entry.module === "cjs") {
          // The main module is a callback like any other: its ticks run before the
          // microtasks it queued, which run before the run finishes. An ES module by its metadata
          // or syntax runs as the entry.
          const esModule = await Promise.resolve(callbackScope(() => requireMain(entry.target)));
          if (esModule !== undefined) await esmImport(esModule, true);
        }
        await finishRun(drain, refCount);
        exitCode = takeExitCode();
      } catch (err) {
        // `process.exit` does not wait for the event loop, so this deliberately
        // skips the drain a normal return goes through. The page is terminating
        // us anyway; replying keeps the exit code correct for a caller that
        // chooses not to.
        if (!(err instanceof ProcessExit)) throw err;
        exitCode = err.code;
      }

      // Before the reply, after which the host may end this worker.
      flushLoadSet();

      // Everything the program printed has to be across the boundary before the reply,
      // because the reply is what lets the host tear this worker down.
      await flushConsole();

      return { value: { exitCode } };
    }
    // Answered during a run: a native import the run awaits is what asks.
    if (m.op === "ctl.lower") {
      return answerLower(m);
    }

    // The worker-to-page half of the kind — `ctl.exiting`, `ctl.exit` — is answered
    // by the page, never here.
    throw Object.assign(new Error(`control op ${(m as { op: string }).op} is not for the worker`), {
      code: "ENOSYS",
    });
  }),
);

// Nothing is announced at startup any more. There used to be a `hi` message the page
// waited for before sending `init`, which is a handshake the platform already provides:
// a `postMessage` to a worker whose script has not finished evaluating is queued, not
// dropped. So the page posts the bootstrap immediately and the reply to `ctl.init` is the
// readiness signal — one round trip instead of two.
bootstrap();
