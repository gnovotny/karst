// Writes `count` chunks of `size` bytes to stdout, then `process.exit(0)` at once.
"use strict";
const [count, size] = process.argv.slice(3).map(Number);
for (let index = 0; index < count; index += 1) process.stdout.write("x".repeat(size));
process.exit(0);
