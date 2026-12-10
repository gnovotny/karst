// worker_threads: a `MessagePort` that arrives in a message has Node's manners, wherever it was
// received. The same file is the thread; `workerData` names what it does with the port it gets.
const { Worker, MessageChannel, MessagePort, isMainThread, parentPort } = require("worker_threads");

/** What a received port offers a program. */
const shape = (port) => ({
  isPort: port instanceof MessagePort,
  on: typeof port.on,
  off: typeof port.off,
  ref: typeof port.ref,
  unref: typeof port.unref,
});

if (!isMainThread) {
  const { workerData } = require("worker_threads");
  // `once`: after this message `parentPort` holds nothing, so only the received port can.
  parentPort.once("message", ({ port }) => {
    switch (workerData) {
      case "shape":
        port.postMessage(shape(port));
        port.close();
        break;
      // A `message` listener on the received port keeps the thread alive, and gets the data.
      case "holds":
        port.on("message", (data) => {
          port.postMessage(`got ${data}`);
          port.close();
        });
        parentPort.postMessage("ready");
        break;
      // ...until it is unref'd: nobody posts to it, so a thread it held would hang.
      case "unref":
        port.on("message", (data) => port.postMessage(`got ${data}`));
        port.unref();
        break;
      // ...or transferred away, over `parentPort` or over a port this thread created.
      case "forward held":
        port.on("message", () => {});
        parentPort.postMessage({ port }, [port]);
        break;
      case "forward held locally": {
        port.on("message", () => {});
        const carrier = new MessageChannel();
        carrier.port1.postMessage({ port }, [port]);
        carrier.port1.close();
        break;
      }
      // A received port stays transferable.
      case "forward":
        parentPort.postMessage({ port }, [port]);
        break;
    }
  });
} else {
  const { checkAsync, report } = require("./common.cjs");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Posts one end of a new channel to the thread right after construction, as a start protocol
   * does, and records the first message on the other end ("none" if none) and the exit code;
   * "hang" if the thread has not exited in 5 s. The parent posts "hi" 300 ms after the thread said
   * it is ready, and closes a port the thread sends back.
   */
  const run = (mode) =>
    new Promise((resolve) => {
      const worker = new Worker(__filename, { workerData: mode });
      const { port1, port2 } = new MessageChannel();
      worker.postMessage({ port: port2 }, [port2]);
      let message = "none";
      port1.on("message", (data) => {
        message = data;
      });
      worker.on("message", (data) => {
        // Later than an unheld thread takes to exit.
        if (data === "ready") setTimeout(() => port1.postMessage("hi"), 300);
        else data.port.close();
      });
      const timer = setTimeout(() => {
        port1.close();
        resolve({ exit: "hang" });
        void worker.terminate();
      }, 5_000);
      worker.once("error", (error) => resolve({ error: error.message }));
      worker.once("exit", (code) => {
        clearTimeout(timer);
        void sleep(100).then(() => {
          port1.close();
          resolve({ message, exit: code });
        });
      });
    });

  /** The thread sends its received port back; the parent receives it and talks over it. */
  const forward = () =>
    new Promise((resolve) => {
      const worker = new Worker(__filename, { workerData: "forward" });
      const { port1, port2 } = new MessageChannel();
      worker.postMessage({ port: port2 }, [port2]);
      const timer = setTimeout(() => {
        port1.close();
        resolve({ exit: "hang" });
        void worker.terminate();
      }, 5_000);
      worker.once("message", ({ port }) => {
        const received = shape(port);
        port.once("message", (data) => {
          clearTimeout(timer);
          port.close();
          port1.close();
          resolve({ received, data });
        });
        port1.postMessage("hi");
      });
      worker.once("error", (error) => resolve({ error: error.message }));
    });

  /** A port received on a port this thread created, with no Worker involved. */
  const local = () =>
    new Promise((resolve) => {
      const carrier = new MessageChannel();
      const carried = new MessageChannel();
      carrier.port2.once("message", ({ port }) => {
        const received = shape(port);
        port.once("message", (data) => {
          for (const end of [carrier.port1, carrier.port2, carried.port1, port]) end.close();
          resolve({ received, data });
        });
        carried.port1.postMessage("hi");
      });
      carrier.port1.postMessage({ port: carried.port2 }, [carried.port2]);
    });

  void (async () => {
    await checkAsync("received in a thread: Node's manners", () => run("shape"));
    await checkAsync("received in a thread: a message listener holds it", () => run("holds"));
    await checkAsync("received in a thread: unref releases it", () => run("unref"));
    await checkAsync("received in a thread: transferred away, it releases it", () =>
      run("forward held"),
    );
    await checkAsync("received in a thread: transferred on a created port, it releases it", () =>
      run("forward held locally"),
    );
    await checkAsync("received from a thread: transferred on, Node's manners", forward);
    await checkAsync("received on a created port: Node's manners", local);
    report();
  })();
}
