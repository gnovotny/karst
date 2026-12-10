// `process.exit` from an `exit` listener ends the process with the new code at once.
process.on("exit", (code) => {
  process.stdout.write(`exit ${code}\n`);
  process.exit(5);
});
process.on("exit", (code) => process.stdout.write(`second listener ${code}\n`));
setTimeout(() => process.exit(3), 5);
