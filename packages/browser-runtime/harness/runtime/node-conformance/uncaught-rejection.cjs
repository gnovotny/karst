// S1: an unhandled rejection with no listener prints the error and exits 1.
void Promise.reject(new Error("boom-rejection"));
setTimeout(() => process.stdout.write("still running\n"), 300);
