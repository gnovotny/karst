// A worker_threads thread that launches a child holding a `lifeline` launch ring, keeps the ring's
// parent end open, posts the child's pid and waits to be terminated. The child reports on the byte
// channel `argv[3]`.
"use strict";
const { parentPort } = require("worker_threads");
const { createProcessRuntime } = require("/t/seams.cjs");

const { launcher } = createProcessRuntime();
const child = launcher.launch({
  program: { kind: "runtime-script", path: "/runtime/peer-gone-entry.js" },
  args: ["/t/lifeline-child.cjs", process.argv[3]],
  layout: [{ name: "lifeline", direction: "to-child" }],
});
child.writable("lifeline");
parentPort.postMessage({ pid: child.processId });
setInterval(() => {}, 2 ** 30);
