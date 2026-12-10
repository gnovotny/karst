// S1: listeners receive both, and the process keeps running.
process.on("uncaughtException", (error, origin) =>
  process.stdout.write(`uncaughtException ${error.message} ${origin}\n`),
);
process.on("unhandledRejection", (reason) =>
  process.stdout.write(`unhandledRejection ${reason.message}\n`),
);
setTimeout(() => {
  throw new Error("thrown");
}, 10);
void Promise.reject(new Error("rejected"));
setTimeout(() => process.stdout.write("still running\n"), 100);
