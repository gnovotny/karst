// A worker_threads thread: posts `count` numbered messages on its parentPort, then exits at once
// ("exit") or waits for its parent to terminate it ("terminate").
"use strict";
const { parentPort } = require("worker_threads");

const [mode, count, size] = process.argv.slice(3);
const payload = "x".repeat(Number(size));
for (let index = 0; index < Number(count); index += 1) parentPort.postMessage({ index, payload });
if (mode === "exit") process.exit(0);
setInterval(() => {}, 2 ** 30);
