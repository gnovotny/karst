// S11: worker_threads. The same file is the thread; `workerData` names what it does.
const fs = require("fs");
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");

if (!isMainThread) {
  const reply = (data) => {
    parentPort.postMessage(`got ${data}`);
    parentPort.close();
  };
  switch (typeof workerData === "object" ? (workerData.mode ?? "heartbeat") : workerData) {
    case "env":
      parentPort.postMessage(process.env.CONFORMANCE_THREAD_ENV ?? null);
      break;
    case "print":
      // More than one chunk, on both streams, and nobody asked for either.
      for (let line = 0; line < 200; line++)
        console.log(`thread-printed ${line} ${"x".repeat(100)}`);
      process.stderr.write("thread-stderr\n");
      break;
    // A `message` listener keeps the thread alive, however it was added.
    case "on":
      parentPort.on("message", reply);
      break;
    case "onmessage":
      parentPort.onmessage = (event) => reply(event.data);
      break;
    case "addEventListener":
      parentPort.addEventListener("message", (event) => reply(event.data));
      break;
    case "unref before on":
      parentPort.unref();
      parentPort.on("message", reply);
      break;
    case "removeAllListeners then on":
      parentPort.on("message", () => {});
      parentPort.removeAllListeners();
      parentPort.on("message", reply);
      break;
    // ...and stops doing so when unref'd or closed; `messageerror` alone never does.
    case "unref after on":
      parentPort.on("message", () => {});
      parentPort.unref();
      break;
    case "close after on":
      parentPort.on("message", () => {});
      parentPort.close();
      break;
    case "messageerror only":
      parentPort.on("messageerror", () => {});
      break;
    case "final messages close":
    case "final messages exit":
      parentPort.once("message", () => {
        for (let index = 0; index < 64; index++) parentPort.postMessage(index);
        if (workerData === "final messages exit") process.exit(0);
        else parentPort.close();
      });
      break;
    case "burst before terminate": {
      const posted = new Int32Array(workerData.posted);
      for (let index = 0; index < 64; index++) parentPort.postMessage(index);
      Atomics.store(posted, 0, 64);
      Atomics.notify(posted, 0);
      setInterval(() => {}, 1_000);
      break;
    }
    case "heartbeat": {
      let beat = 0;
      setInterval(() => fs.writeFileSync(workerData.heartbeat, String(++beat)), 10);
      break;
    }
  }
} else {
  const os = require("os");
  const path = require("path");
  const { checkAsync, report } = require("./common.cjs");
  process.env.CONFORMANCE_THREAD_ENV = "from-parent";
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * The thread's first message ("none" if it sent none) and its exit code; "hang" if it has not
   * exited in 5 s. With `send`, the parent posts "hi" 50 ms after `online`.
   */
  const run = (data, options = {}, send = false) =>
    new Promise((resolve) => {
      const worker = new Worker(__filename, { workerData: data, ...options });
      let message = "none";
      worker.once("message", (value) => {
        message = value;
      });
      if (send) worker.once("online", () => setTimeout(() => worker.postMessage("hi"), 50));
      const timer = setTimeout(() => {
        resolve({ exit: "hang" });
        void worker.terminate();
      }, 5_000);
      worker.once("error", (error) => resolve({ error: error.message }));
      worker.once("exit", (code) => {
        clearTimeout(timer);
        void sleep(100).then(() =>
          resolve(data === "print" ? { exit: code } : { message, exit: code }),
        );
      });
    });

  /** Snapshot taken inside `exit`: no wait can hide a final-message ordering defect. */
  const finalMessages = (mode) =>
    new Promise((resolve) => {
      const child = new Worker(__filename, { workerData: `final messages ${mode}` });
      const messages = [];
      child.on("message", (message) => messages.push(message));
      child.once("online", () => child.postMessage("post"));
      const timer = setTimeout(() => {
        resolve({ exit: "hang" });
        void child.terminate();
      }, 5_000);
      child.once("error", (error) => {
        clearTimeout(timer);
        resolve({ error: error.message });
      });
      child.once("exit", (exit) => {
        clearTimeout(timer);
        resolve({ messages: [...messages], exit });
      });
    });

  /** `online` precedes an async ESM entry's listener; that first post must remain queued. */
  const delayedListener = () =>
    new Promise((resolve) => {
      const entry = path.join(os.tmpdir(), `conformance-delayed-listener-${process.pid}.mjs`);
      fs.writeFileSync(
        entry,
        `
      import { parentPort } from "node:worker_threads";
      await new Promise(resolve => setTimeout(resolve, 100));
      parentPort.once("message", value => {
        parentPort.postMessage("got " + value);
        parentPort.close();
      });
    `,
      );
      const worker = new Worker(entry);
      const messages = [];
      worker.on("message", (value) => messages.push(value));
      worker.once("online", () => worker.postMessage("on online"));
      const timer = setTimeout(() => {
        resolve({ exit: "hang" });
        void worker.terminate();
      }, 5_000);
      worker.once("error", (error) => resolve({ error: error.message }));
      worker.once("exit", (exit) => {
        clearTimeout(timer);
        fs.rmSync(entry, { force: true });
        resolve({ messages: [...messages], exit });
      });
    });

  /** Observe successful child posts through shared memory, before dispatching any messages. */
  const burstBeforeTerminate = () =>
    new Promise((resolve) => {
      const posted = new Int32Array(new SharedArrayBuffer(4));
      const worker = new Worker(__filename, {
        workerData: { mode: "burst before terminate", posted: posted.buffer },
      });
      const messages = [];
      worker.on("message", (value) => messages.push(value));
      worker.once("online", () => {
        Atomics.wait(posted, 0, 0, 5_000);
        void worker.terminate();
      });
      const timer = setTimeout(() => {
        resolve({ exit: "hang" });
        void worker.terminate();
      }, 5_000);
      worker.once("error", (error) => resolve({ error: error.message }));
      worker.once("exit", (exit) => {
        clearTimeout(timer);
        resolve({ posted: Atomics.load(posted, 0), messages: [...messages], exit });
      });
    });

  /** `terminate()` before the thread is online: it never runs on, and nothing follows `exit`. */
  const earlyTerminate = async () => {
    const heartbeat = path.join(os.tmpdir(), `conformance-heartbeat-${process.pid}`);
    fs.rmSync(heartbeat, { force: true });
    const events = [];
    const worker = new Worker(__filename, { workerData: { heartbeat } });
    worker.on("online", () => events.push("online"));
    worker.on("exit", (code) => events.push(`exit ${code}`));
    events.push(`terminate ${await worker.terminate()}`);
    await sleep(300);
    const first = fs.existsSync(heartbeat) ? fs.readFileSync(heartbeat, "utf8") : "none";
    await sleep(300);
    const second = fs.existsSync(heartbeat) ? fs.readFileSync(heartbeat, "utf8") : "none";
    fs.rmSync(heartbeat, { force: true });
    return { events, stopped: first === second };
  };

  void (async () => {
    await checkAsync("thread env omitted inherits the parent's", () => run("env"));
    await checkAsync("thread env given replaces it", () => run("env", { env: { OTHER: "1" } }));
    await checkAsync("thread output not requested does not hold the thread", () => run("print"));
    for (const hold of [
      "on",
      "onmessage",
      "addEventListener",
      "unref before on",
      "removeAllListeners then on",
    ]) {
      await checkAsync(`port listener holds: ${hold}`, () => run(hold, {}, true));
    }
    for (const release of ["unref after on", "close after on", "messageerror only"]) {
      await checkAsync(`port releases: ${release}`, () => run(release));
    }
    await checkAsync("terminate before online stops the thread", earlyTerminate);
    await checkAsync(
      "exit listener added after terminate() still fires",
      () =>
        new Promise((resolve) => {
          const worker = new Worker(__filename, { workerData: "on" });
          const timer = setTimeout(() => resolve("no exit"), 2_000);
          void worker.terminate();
          worker.on("exit", (code) => {
            clearTimeout(timer);
            resolve(`exit ${code}`);
          });
        }),
    );
    await checkAsync("events.once(worker, exit) after terminate() resolves", async () => {
      const worker = new Worker(__filename, { workerData: "on" });
      const terminated = worker.terminate();
      const [code] = await Promise.race([
        require("events").once(worker, "exit"),
        sleep(2_000).then(() => ["timeout"]),
      ]);
      return { code, terminate: await terminated };
    });
    await checkAsync("online post survives delayed ESM listener", delayedListener);
    await checkAsync("successful thread posts precede terminate exit", burstBeforeTerminate);
    await checkAsync("thread final messages precede exit after close", () =>
      finalMessages("close"),
    );
    await checkAsync("thread final messages precede process.exit", () => finalMessages("exit"));
    report();
  })();
}
