// HTTP/1 over loopback. Node parses both sides; node-worker has no HTTP parser, so its refusal must
// reach the request as an 'error' and the server as a 'clientError', never as an uncaught exception.
// The server half is Pi's OpenRouter OAuth callback server: `listen(0, "127.0.0.1")` must bind a
// port it reports, accept a loopback connection and close.
const http = require("http");
const net = require("net");
const { checkAsync, check, report } = require("./common.cjs");

const uncaught = [];
process.on("uncaughtException", (error) => uncaught.push(error?.code ?? error?.message));

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

void (async () => {
  // A raw server that answers any request, so only the client parses.
  const raw = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () =>
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"),
    );
  });
  const rawPort = await listen(raw);
  await checkAsync(
    "client request",
    () =>
      new Promise((resolve, reject) => {
        http
          .get({ host: "127.0.0.1", port: rawPort, path: "/" }, (response) => {
            response.resume();
            response.on("end", () => resolve(response.statusCode));
          })
          .on("error", reject);
      }),
  );
  raw.close();

  // An http server fed by a raw client, so only the server parses.
  const server = http.createServer((request, response) => response.end("ok"));
  const port = await listen(server);
  check("server listen(0) port", () => Number.isInteger(port) && port > 0);
  check("server address", () => ({ ...server.address(), port: typeof server.address().port }));
  const connections = [];
  server.on("connection", () => connections.push("connection"));
  await checkAsync(
    "server request",
    () =>
      new Promise((resolve) => {
        server.on("request", () => resolve("request"));
        server.on("clientError", (error, socket) => {
          socket.destroy();
          resolve(`clientError ${error.code}`);
        });
        const socket = net.connect(port, "127.0.0.1", () =>
          socket.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
        );
        socket.on("error", () => {});
        socket.resume();
      }),
  );
  check("server connections", () => connections);
  await checkAsync(
    "server close",
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve(server.listening))),
      ),
  );

  await new Promise((resolve) => setTimeout(resolve, 50));
  check("uncaught", () => uncaught);
  report();
})();
