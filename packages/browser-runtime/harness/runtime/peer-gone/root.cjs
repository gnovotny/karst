// The root process of the peer-gone browser proof: every case
// ends a peer's process or thread while its messages may still be in flight (or unread), and
// records what arrived and how the receiving side ended. Prints one `RESULT` line.
"use strict";
const {
  allocatePid,
  createStartTime,
  createDuplexChannel,
  createHttpEndpoints,
  createWorkerFactory,
  browserProcess,
} = require("/t/seams.cjs");

const ENTRY = "/runtime/peer-gone-entry.js";
const COUNT = 64;
const SIZE = 16 * 1024;
const CASE_MS = 20_000;
const keepAlive = setInterval(() => {}, 2 ** 30);
const channel = createDuplexChannel();
const http = createHttpEndpoints();
const exits = new Map();
/** browser-node's channel to the page: process launch and signals, and each child's `exit`. */
const pageChannel = process.getBuiltinModule("browser-node/channel");
pageChannel.on("browser-node:runtime", (event) => {
  if (event?.t === "exit") exits.get(event.pid)?.(event);
});

function within(promise, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what}: no outcome within ${CASE_MS} ms`)),
      CASE_MS,
    );
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function launch(script, args) {
  const pid = allocatePid(browserProcess().pidCounter);
  const exited = new Promise((resolve) => exits.set(pid, resolve));
  await pageChannel.request("browser-node:launch", {
    pid,
    startTime: createStartTime(),
    argv: ["node", ENTRY, script, ...args.map(String)],
    env: {},
    cwd: "/",
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  return {
    pid,
    exited,
    kill: () => pageChannel.request("browser-node:signal", { pid, signal: "SIGKILL" }),
  };
}

/** How many whole chunks arrived, and whether chunk k is `SIZE` bytes of k % 251 for each. */
function chunksOf(bytes) {
  let intact = bytes.length % SIZE === 0;
  for (let offset = 0; intact && offset < bytes.length; offset += 1) {
    if (bytes[offset] !== Math.floor(offset / SIZE) % 251) intact = false;
  }
  return { chunks: Math.floor(bytes.length / SIZE), intact };
}

async function channelCase(mode) {
  const address = `/peer-gone/${mode}`;
  const control = `/peer-gone/${mode}-control`;
  let child;
  let settle;
  const outcome = new Promise((resolve) => {
    settle = resolve;
  });
  await channel.listen(address, { allowHalfOpen: true }, (connection) => {
    const parts = [];
    connection.on("data", (chunk) => parts.push(chunk));
    connection.on("end", () => {
      settle({ ended: true, bytes: Buffer.concat(parts) });
      connection.destroy();
    });
    connection.on("error", (error) =>
      settle({ error: error.code ?? String(error), bytes: Buffer.concat(parts) }),
    );
  });
  await channel.listen(control, { allowHalfOpen: true }, (connection) => {
    // Every chunk was written; they may still be in flight when the kill lands.
    connection.once("data", () => {
      void child.kill();
    });
  });
  child = await launch("/t/writer.cjs", [address, control, mode, COUNT, SIZE]);
  const { bytes, ...rest } = await within(outcome, `channel ${mode}`);
  const exit = await within(child.exited, `channel ${mode} exit`);
  return { ...rest, ...chunksOf(bytes), exit: { code: exit.code, signal: exit.signal } };
}

async function threadCase(mode) {
  const handle = createWorkerFactory()(new URL(`file://${ENTRY}`), {
    argv: ["/t/thread.cjs", mode, COUNT, 1024],
  });
  const order = [];
  const errors = [];
  const exited = new Promise((resolve) => {
    handle.subscribe({
      message(value) {
        order.push(value.index);
        if (mode === "terminate" && order.length === 1) void handle.terminate();
      },
      error: (error) => errors.push(error.message),
      exit: (code) => {
        order.push(`exit:${code}`);
        resolve(code);
      },
    });
  });
  const code = await within(exited, `thread ${mode}`);
  const messages = order.slice(0, -1);
  return {
    code,
    errors,
    received: messages.length,
    last: order.at(-1),
    inOrder: messages.every((value, index) => value === index),
  };
}

/**
 * A thread launches a child that holds a lifeline ring to it and is terminated: the page closes the
 * ring's parent end, so the child exits while this process, the thread's, lives on.
 */
async function threadChildCase() {
  const address = "/peer-gone/lifeline-report";
  let report = "";
  let watching;
  const watched = new Promise((resolve) => {
    watching = resolve;
  });
  let settle;
  const reported = new Promise((resolve) => {
    settle = resolve;
  });
  await channel.listen(address, { allowHalfOpen: true }, (connection) => {
    connection.on("data", (chunk) => {
      report += chunk.toString();
      if (report.startsWith("watching\n")) watching();
    });
    connection.on("end", () => {
      settle();
      connection.destroy();
    });
    connection.on("error", () => settle());
  });
  const handle = createWorkerFactory()(new URL(`file://${ENTRY}`), {
    argv: ["/t/launching-thread.cjs", address],
  });
  let pid;
  const threadExited = new Promise((resolve) => {
    handle.subscribe({
      message(value) {
        pid = value.pid;
      },
      error() {},
      exit: resolve,
    });
  });
  // The child watches its lifeline before its launcher is terminated.
  await within(watched, "lifeline child start");
  void handle.terminate();
  const threadCode = await within(threadExited, "launching thread exit");
  await within(reported, "lifeline child report");
  // The child's `exit` goes to its launcher, which ended: watch its pid on the page instead.
  const childExited = (async () => {
    while ((await pageChannel.request("browser-node:signal", { pid, signal: 0 })) === true)
      await new Promise((resolve) => setTimeout(resolve, 50));
  })();
  await within(childExited, "orphaned child exit");
  return { threadCode, report, childExited: true };
}

async function fetchWhenServed(url) {
  for (;;) {
    try {
      return await http.fetch(url);
    } catch (error) {
      if (error?.cause?.code !== "ECONNREFUSED") throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function httpServerCase(mode, port) {
  const child = await launch("/t/http-server.cjs", [port, mode, SIZE]);
  const response = await within(
    fetchWhenServed(`http://127.0.0.1:${port}/`),
    `http server ${mode} fetch`,
  );
  const reader = response.body.getReader();
  const chunks = [];
  let error;
  try {
    for (;;) {
      const { value, done } = await within(reader.read(), `http server ${mode} body`);
      if (done) break;
      chunks.push(`${String.fromCharCode(value[0])}:${value.byteLength}`);
      if (mode === "kill" && chunks.length === 1) await child.kill();
    }
  } catch (caught) {
    error = caught?.code ?? String(caught?.message ?? caught);
  }
  return { status: response.status, chunks, error };
}

async function httpClientCase(mode, port) {
  let child;
  let settle;
  const outcome = new Promise((resolve) => {
    settle = resolve;
  });
  const serving = await http.serve({ port }, async (request) => {
    const reader = request.body.getReader();
    const first = await reader.read();
    if (mode === "kill") void child.kill();
    let bodyError;
    try {
      for (;;) if ((await reader.read()).done) break;
    } catch (error) {
      bodyError = error?.code ?? String(error);
    }
    if (!request.signal.aborted)
      await new Promise((resolve) =>
        request.signal.addEventListener("abort", resolve, { once: true }),
      );
    settle({
      first: new TextDecoder().decode(first.value),
      bodyError,
      aborted: request.signal.aborted,
    });
    return new Response("late");
  });
  child = await launch("/t/http-client.cjs", [port, mode]);
  const result = await within(outcome, `http client ${mode}`);
  void serving.close();
  return result;
}

/**
 * A child writes `COUNT` chunks of `SIZE` bytes and calls `process.exit` while this parent has
 * its stdout paused for 1.5 s, three times the guest's exit flush bound: every byte, then close.
 */
function slowStdoutCase() {
  return within(
    new Promise((resolve) => {
      const events = [];
      let bytes = 0;
      const child = require("child_process").spawn("node", [ENTRY, "/t/burst.cjs", COUNT, SIZE], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      child.stdout.on("data", (chunk) => (bytes += chunk.length));
      child.stdout.pause();
      setTimeout(() => child.stdout.resume(), 1500);
      child.on("exit", (code) => events.push(`exit ${code}`));
      child.on("close", (code) => {
        events.push(`close ${code}`);
        resolve({ events, bytes });
      });
    }),
    "slow stdout reader",
  );
}

const CASES = [
  ["slowStdout", slowStdoutCase],
  ["channelExit", () => channelCase("exit")],
  ["channelKill", () => channelCase("kill")],
  ["threadExit", () => threadCase("exit")],
  ["threadTerminate", () => threadCase("terminate")],
  ["threadChild", threadChildCase],
  ["httpServerExit", () => httpServerCase("exit", 4101)],
  ["httpServerKill", () => httpServerCase("kill", 4102)],
  ["httpClientExit", () => httpClientCase("exit", 4103)],
  ["httpClientKill", () => httpClientCase("kill", 4104)],
];

void (async () => {
  const result = {};
  for (const [name, run] of CASES) {
    try {
      result[name] = await run();
    } catch (error) {
      result[name] = { failed: String(error?.stack ?? error) };
    }
  }
  clearInterval(keepAlive);
  process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
  setInterval(() => {}, 2 ** 30);
})();
