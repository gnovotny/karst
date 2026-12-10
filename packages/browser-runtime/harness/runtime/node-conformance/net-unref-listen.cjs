// An unref'd server's `listen` callback runs even with nothing else pending: node binds
// synchronously and emits `listening` on the next tick, before the loop is found empty.
const net = require("net");
const http = require("http");
const server = net.createServer();
server.listen(0, "127.0.0.1", () =>
  process.stdout.write(`net listening ${typeof server.address().port}\n`),
);
server.unref();
const web = http.createServer();
web.listen(0, "127.0.0.1", () => process.stdout.write("http listening\n"));
web.unref();
process.on("exit", (code) => process.stdout.write(`exit ${code}\n`));
