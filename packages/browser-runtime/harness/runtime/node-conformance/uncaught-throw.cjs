// S1: a throw in a callback with no listener prints the error and exits 1.
setTimeout(() => {
  throw new Error("boom-uncaught");
}, 10);
setTimeout(() => process.stdout.write("still running\n"), 300);
