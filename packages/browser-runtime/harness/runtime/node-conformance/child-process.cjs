// child_process.spawn of node with an absolute script path: the one form browser-node runs.
// A piped round trip, a missing program, a killed child, the order of `exit` and `close`, output
// a slow parent reads (all of it reaches the parent before `close`), stdin after the child
// exited, and a throwing `exit` listener.
// Every other form, and every option the runtime cannot honor, refuses. The script spawns
// itself with a role argument for each child.
const childProcess = require("child_process");
const { spawn } = childProcess;
const { check, checkAsync, report } = require("./common.cjs");

const role = process.argv[2];
if (role === "quiet") {
  // Ends at once.
} else if (role === "echo") {
  // Reads stdin to its end, then answers what it saw and exits 3.
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    process.stdout.write(
      JSON.stringify({
        input: input.toUpperCase(),
        argv: process.argv.length,
        env: process.env.CONFORMANCE_ONLY ?? null,
        inherited: process.env.CONFORMANCE_PARENT ?? null,
        cwd: process.cwd() === process.env.CONFORMANCE_CWD,
      }),
    );
    process.exitCode = 3;
  });
} else if (role === "big") {
  // Writes 1 MiB in 64 chunks and ends. (Node itself drops what a pipe has not taken at a
  // `process.exit`; browser-node keeps it, so only an ordinary end is compared here.)
  for (let chunk = 0; chunk < 64; chunk++) process.stdout.write("x".repeat(16 * 1024));
} else if (role === "wait") {
  // Says it is ready, then stays alive until killed.
  setInterval(() => {}, 1000);
  process.stdout.write("ready\n");
} else {
  /** Spawns a child and records its events, in order, until `close`. */
  const run = (args, options, drive) =>
    new Promise((resolve) => {
      const events = [];
      let stdout = "";
      let child;
      try {
        child = spawn(process.execPath, args, options);
      } catch (error) {
        resolve({ threw: error.code ?? error.name });
        return;
      }
      events.push(`pid ${typeof child.pid}`);
      child.on("spawn", () => events.push("spawn"));
      child.on("error", (error) => events.push(`error ${error.code}`));
      child.on("exit", (code, signal) => events.push(`exit ${code} ${signal}`));
      child.on("close", (code, signal) => {
        events.push(`close ${code} ${signal}`);
        resolve({ events, stdout });
      });
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        stdout += chunk;
        drive?.(child, stdout);
      });
      if (child.stdin) drive?.(child, undefined);
    });

  void (async () => {
    // Node runs each; browser-node refuses each member, coded.
    check("exec, execFile, execSync, execFileSync, spawnSync and fork", () => {
      const outcome = (start) => {
        try {
          start();
          return "started";
        } catch (error) {
          return error.code;
        }
      };
      const node = process.execPath;
      const quiet = [__filename, "quiet"];
      const command = `"${node}" "${__filename}" quiet`;
      return [
        outcome(() => childProcess.exec(command)),
        outcome(() => childProcess.execFile(node, quiet)),
        outcome(() => childProcess.execSync(command)),
        outcome(() => childProcess.execFileSync(node, quiet)),
        outcome(() => childProcess.spawnSync(node, quiet)),
        outcome(() => childProcess.fork(__filename, ["quiet"])),
      ];
    });
    // Node honors each; browser-node refuses each on use, coded.
    check(
      "shell, timeout, signal, detached, a descriptor other than 0-2 and a fourth stdio",
      () => {
        const fs = require("fs");
        const file = require("path").join(require("os").tmpdir(), `conformance-${process.pid}.out`);
        const fd = fs.openSync(file, "w");
        const outcome = (options) => {
          try {
            spawn(process.execPath, [__filename, "quiet"], options).on("error", () => {});
            return "started";
          } catch (error) {
            return error.code;
          }
        };
        try {
          return [
            outcome({ shell: true }),
            outcome({ timeout: 60_000 }),
            outcome({ signal: new AbortController().signal }),
            outcome({ detached: true }),
            outcome({ stdio: ["ignore", fd, "ignore"] }),
            outcome({ stdio: ["ignore", "ignore", "ignore", "ipc"] }),
          ];
        } finally {
          fs.closeSync(fd);
        }
      },
    );
    process.env.CONFORMANCE_PARENT = "parent";
    await checkAsync(
      "spawn node: piped stdin and stdout, env replaced, exit then close",
      async () => {
        const { events, stdout } = await run(
          [__filename, "echo"],
          {
            stdio: ["pipe", "pipe", "inherit"],
            env: { CONFORMANCE_ONLY: "only", CONFORMANCE_CWD: process.cwd() },
          },
          (child, out) => {
            if (out === undefined) child.stdin.end("round trip");
          },
        );
        return { events, child: JSON.parse(stdout) };
      },
    );
    await checkAsync("spawn node: env omitted inherits the parent's", async () => {
      const { stdout } = await run(
        [__filename, "echo"],
        { stdio: ["pipe", "pipe", "inherit"] },
        (child, out) => {
          if (out === undefined) child.stdin.end("");
        },
      );
      return JSON.parse(stdout).inherited;
    });
    await checkAsync(
      "spawn of a missing program: no throw, error ENOENT, then close",
      () =>
        new Promise((resolve) => {
          const events = [];
          let returned = false;
          const child = spawn("karst-conformance-no-such-program", []);
          returned = true;
          events.push(`pid ${typeof child.pid}`);
          child.on("error", (error) => events.push(`error ${error.code} after-return ${returned}`));
          child.on("exit", (code, signal) => events.push(`exit ${code} ${signal}`));
          child.on("close", () => {
            events.push("close");
            resolve(events);
          });
        }),
    );
    await checkAsync(
      "a reader that resumes 1.5 s late still gets every byte before close",
      () =>
        new Promise((resolve) => {
          const events = [];
          let bytes = 0;
          const child = spawn(process.execPath, [__filename, "big"], {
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
    );
    await checkAsync(
      "stdin of an exited child is destroyed and a write fails",
      () =>
        new Promise((resolve) => {
          const child = spawn(process.execPath, [__filename, "quiet"], {
            stdio: ["pipe", "ignore", "ignore"],
          });
          child.stdin.on("error", () => {});
          child.on("exit", () => {
            const destroyed = child.stdin.destroyed;
            child.stdin.write("late", (error) => resolve({ destroyed, write: error?.code }));
          });
        }),
    );
    await checkAsync(
      "a throwing exit listener is the parent's uncaught exception",
      () =>
        new Promise((resolve) => {
          const events = [];
          const listeners = process.listeners("uncaughtException");
          process.removeAllListeners("uncaughtException");
          process.on("uncaughtException", (error) => events.push(`uncaught ${error.message}`));
          const child = spawn(process.execPath, [__filename, "quiet"], { stdio: "ignore" });
          child.on("exit", (code) => {
            events.push(`exit ${code}`);
            throw new Error("from-exit");
          });
          setTimeout(() => {
            process.removeAllListeners("uncaughtException");
            for (const listener of listeners) process.on("uncaughtException", listener);
            resolve(events);
          }, 1000);
        }),
    );
    await checkAsync("kill(): exit with SIGTERM, then close", async () => {
      let killed = false;
      const { events } = await run(
        [__filename, "wait"],
        { stdio: ["ignore", "pipe", "inherit"] },
        (child, out) => {
          if (!killed && out?.includes("ready")) {
            killed = true;
            child.kill();
          }
        },
      );
      return events;
    });
    await checkAsync("kill(0) probes a live child without ending it", async () => {
      let probe;
      const { events } = await run(
        [__filename, "wait"],
        { stdio: ["ignore", "pipe", "inherit"] },
        (child, out) => {
          if (probe === undefined && out?.includes("ready")) {
            probe = [child.kill(0), child.killed, child.exitCode];
            child.kill("SIGKILL");
          }
        },
      );
      return { probe, events };
    });
    report();
  })();
}
