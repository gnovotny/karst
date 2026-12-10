// A launched child that lives until its `lifeline` launch ring ends, as the host child does. It
// reports `watching` and then `lifeline-ended` on the byte channel `argv[3]`, and exits.
"use strict";
const { createChildChannels, createDuplexChannel } = require("/t/seams.cjs");

const keepAlive = setInterval(() => {}, 2 ** 30);
void (async () => {
  const report = await createDuplexChannel().connect(process.argv[3]);
  const lifeline = createChildChannels([{ name: "lifeline", direction: "to-child" }]).readable(
    "lifeline",
  );
  const lost = () => {
    clearInterval(keepAlive);
    report.end("lifeline-ended\n", () => process.exit(0));
  };
  lifeline.once("end", lost);
  lifeline.once("error", lost);
  lifeline.resume();
  report.write("watching\n");
})();
