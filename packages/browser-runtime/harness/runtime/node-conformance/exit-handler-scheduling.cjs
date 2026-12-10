// Work scheduled from an `exit` listener: microtasks still run, ticks, timers and immediates never
// do; an `exitCode` set there is the status.
process.on("exit", (code) => {
  process.stdout.write(`exit ${code}\n`);
  setTimeout(() => process.stdout.write("timer\n"), 0);
  setImmediate(() => process.stdout.write("immediate\n"));
  process.nextTick(() => process.stdout.write("tick\n"));
  void Promise.resolve().then(() => process.stdout.write("promise\n"));
  queueMicrotask(() => process.stdout.write("microtask\n"));
  process.exitCode = 9;
  process.stdout.write("exit handler end\n");
});
process.stdout.write("main\n");
