// Mirrors the executor bootstrap: transfer one private endpoint over parentPort, then serve on it.
import { MessageChannel, parentPort, workerData } from "node:worker_threads";

const { port1, port2 } = new MessageChannel();
parentPort.postMessage({ type: "control-port", port: port2 }, [port2]);
port1.on("message", (message) => {
  port1.postMessage({ echo: message, seed: workerData.seed });
});
