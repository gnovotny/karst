// A throw from an `exit` listener prints the error and ends the process with 1; `exit` is not
// emitted again and later listeners do not run.
let runs = 0;
process.on("exit", (code) => {
  process.stdout.write(`exit ${code} ${++runs}\n`);
  throw new Error("in exit");
});
process.on("exit", (code) => process.stdout.write(`second listener ${code}\n`));
process.stdout.write("main\n");
