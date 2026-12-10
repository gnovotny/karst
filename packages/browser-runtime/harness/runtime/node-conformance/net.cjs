const net = require("net");
const { checkAsync, report } = require("./common.cjs");
void (async () => {
  // S6
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    server.accepted = socket;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await checkAsync(
    "socket setTimeout fires on an idle connection",
    () =>
      new Promise((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        const timer = setTimeout(() => {
          socket.destroy();
          resolve("no timeout");
        }, 1500);
        socket.setTimeout(100, () => {
          clearTimeout(timer);
          socket.destroy();
          resolve("timeout");
        });
      }),
  );
  await checkAsync(
    "peer of destroy() sees end/close, not error",
    () =>
      new Promise((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        const events = [];
        socket.on("error", (error) => events.push(`error:${error.code ?? error.message}`));
        socket.on("end", () => events.push("end"));
        socket.on("close", () => {
          events.push("close");
          resolve(events.join(","));
        });
        socket.on("connect", () => setTimeout(() => server.accepted.destroy(), 50));
      }),
  );
  await checkAsync(
    "write after the peer destroyed",
    () =>
      new Promise((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.on("error", (error) => resolve(`error:${error.code}`));
        socket.on("close", () => resolve("close"));
        socket.on("connect", () =>
          setTimeout(() => {
            server.accepted.destroy();
            setTimeout(() => {
              socket.write("x");
              setTimeout(() => socket.write("y"), 50);
            }, 50);
          }, 50),
        );
      }),
  );
  await checkAsync(
    "a throwing data handler is uncaught and the socket reads on",
    () =>
      new Promise((resolve) => {
        const events = [];
        const listeners = process.listeners("uncaughtException");
        process.removeAllListeners("uncaughtException");
        process.on("uncaughtException", (error) => events.push(`uncaught ${error.message}`));
        const restore = () => {
          process.removeAllListeners("uncaughtException");
          for (const listener of listeners) process.on("uncaughtException", listener);
        };
        const sender = net.createServer((socket) => {
          socket.write("a");
          setTimeout(() => socket.end("b"), 50);
        });
        sender.listen(0, "127.0.0.1", () => {
          const socket = net.connect(sender.address().port, "127.0.0.1");
          socket.on("data", (data) => {
            events.push(`data ${data.toString()}`);
            if (data.toString() === "a") throw new Error("from-data");
          });
          socket.on("error", (error) => events.push(`error ${error.code ?? error.message}`));
          socket.on("end", () => events.push("end"));
          socket.on("close", () => {
            sender.close();
            restore();
            resolve(events.join(","));
          });
        });
      }),
  );
  await checkAsync(
    "resetAndDestroy reaches the peer as ECONNRESET",
    () =>
      new Promise((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        const events = [];
        socket.on("error", (error) => events.push(`error:${error.code}`));
        socket.on("end", () => events.push("end"));
        socket.on("close", () => resolve(events.join(",")));
        socket.on("connect", () => setTimeout(() => server.accepted.resetAndDestroy(), 50));
      }),
  );
  await checkAsync(
    "setTimeout(0) turns the idle timer off",
    () =>
      new Promise((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.setTimeout(100, () => resolve("timeout"));
        socket.setTimeout(0);
        setTimeout(() => {
          socket.destroy();
          resolve("no timeout");
        }, 400);
      }),
  );
  await checkAsync(
    "a buffer reused after each write arrives as written",
    () =>
      new Promise((resolve) => {
        const received = [];
        const sink = net.createServer((socket) => {
          socket.on("data", (data) => received.push(data.toString()));
          socket.on("end", () => {
            sink.close();
            resolve(received.join(""));
          });
        });
        sink.listen(0, "127.0.0.1", () => {
          const socket = net.connect(sink.address().port, "127.0.0.1", () => {
            const bytes = Buffer.alloc(2);
            for (const text of ["ab", "cd", "ef", "gh"]) {
              bytes.write(text);
              socket.write(bytes);
            }
            socket.end();
          });
        });
      }),
  );
  await checkAsync(
    "a server that closes in its connection handler still completes that connection",
    () =>
      new Promise((resolve) => {
        const events = [];
        let pending = 2;
        const done = () => --pending === 0 && resolve(events);
        const once = net.createServer((socket) => {
          once.close(() => done());
          socket.end("bye");
        });
        once.listen(0, "127.0.0.1", () => {
          const socket = net.connect(once.address().port, "127.0.0.1");
          socket.on("connect", () => events.push("connect"));
          socket.on("data", (data) => events.push(`data ${String(data)}`));
          socket.on("error", (error) => events.push(`error ${error.code}`));
          socket.on("end", () => events.push("end"));
          socket.on("close", () => {
            events.push("close");
            done();
          });
        });
      }),
  );
  server.close();
  report();
})();
