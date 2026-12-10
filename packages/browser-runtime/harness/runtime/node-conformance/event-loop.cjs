// Event-loop ordering: the order in which callbacks run, recorded per case.
// Each case logs labels and settles after the loop has had time to drain; cases run one at a time
// so they cannot interleave. Case values are deterministic under Node. `setTimeout(0)` versus
// `setImmediate` from the main module is not (it depends on process start time), so only the I/O
// callback form is asserted. The report is written from the `exit` handler: a long `unref`'d timer
// that kept the process alive would leave no RESULT line at all.
const fs = require("fs");
const EventEmitter = require("events");

const results = {};
const SETTLE_MS = 100;
function ordering(name, start, settle = SETTLE_MS) {
  return new Promise((resolve) => {
    const log = [];
    const push = (label) => log.push(label);
    try {
      start(push);
    } catch (error) {
      push(`threw ${error?.code ?? error?.name}`);
    }
    setTimeout(() => {
      results[name] = { value: log };
      resolve();
    }, settle);
  });
}
// Runs `body` from inside a macrotask of the given kind.
const inTimer = (body) => setTimeout(body, 0);
const inImmediate = (body) => setImmediate(body);

const cases = [];
const add = (name, start, settle) => cases.push(() => ordering(name, start, settle));

// process.nextTick versus promise microtasks.
add("nextTick before promise, main module", (push) => {
  void Promise.resolve().then(() => push("promise"));
  process.nextTick(() => push("tick"));
  push("sync");
});
add("nextTick before promise, in timer", (push) =>
  inTimer(() => {
    void Promise.resolve().then(() => push("promise"));
    process.nextTick(() => push("tick"));
    push("sync");
  }),
);
add("nextTick before promise, in immediate", (push) =>
  inImmediate(() => {
    void Promise.resolve().then(() => push("promise"));
    process.nextTick(() => push("tick"));
    push("sync");
  }),
);
add("nextTick queued inside a microtask", (push) =>
  inTimer(() => {
    void Promise.resolve()
      .then(() => {
        push("promise 1");
        process.nextTick(() => push("tick from promise"));
      })
      .then(() => push("promise 2"));
    void Promise.resolve().then(() => push("promise 3"));
  }),
);
add("microtask queued inside a nextTick", (push) =>
  inTimer(() => {
    process.nextTick(() => {
      push("tick 1");
      void Promise.resolve().then(() => push("promise from tick"));
      process.nextTick(() => push("tick 2"));
    });
    process.nextTick(() => push("tick 3"));
    void Promise.resolve().then(() => push("promise"));
  }),
);
add("nested nextTick drains before microtasks", (push) =>
  inTimer(() => {
    void Promise.resolve().then(() => push("promise"));
    process.nextTick(() => {
      push("tick 1");
      process.nextTick(() => {
        push("tick 2");
        process.nextTick(() => push("tick 3"));
      });
    });
  }),
);
add("queueMicrotask versus promise and nextTick", (push) =>
  inTimer(() => {
    queueMicrotask(() => push("queueMicrotask 1"));
    void Promise.resolve().then(() => push("promise"));
    queueMicrotask(() => push("queueMicrotask 2"));
    process.nextTick(() => push("tick"));
  }),
);
add("queueMicrotask nested", (push) =>
  inTimer(() => {
    queueMicrotask(() => {
      push("a");
      queueMicrotask(() => push("a.1"));
    });
    queueMicrotask(() => push("b"));
    void Promise.resolve().then(() => push("c"));
  }),
);
add("queueMicrotask throw is uncaughtException", (push) => {
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.once("uncaughtException", (error) => {
    push(`uncaught ${error.message}`);
    for (const listener of listeners) process.on("uncaughtException", listener);
  });
  inTimer(() => {
    queueMicrotask(() => {
      throw new Error("from-microtask");
    });
    queueMicrotask(() => push("next microtask still runs"));
  });
});

// Timers versus setImmediate.
add("setTimeout 0 vs setImmediate in fs.readFile callback", (push) => {
  fs.readFile(__filename, () => {
    setTimeout(() => push("timeout"), 0);
    setImmediate(() => push("immediate"));
  });
});
add("setTimeout 0 vs setImmediate in fs.stat callback", (push) => {
  fs.stat(__filename, () => {
    setTimeout(() => push("timeout"), 0);
    setImmediate(() => push("immediate"));
  });
});
add("setImmediate before a 5ms timer from the main module", (push) => {
  setTimeout(() => push("timeout 5"), 5);
  setImmediate(() => push("immediate"));
});
add("setTimeout 0 vs setImmediate inside a timer", (push) =>
  inTimer(() => {
    setTimeout(() => push("timeout"), 0);
    setImmediate(() => push("immediate"));
  }),
);
add("setImmediate chain interleaves with nextTick", (push) =>
  setImmediate(() => {
    push("imm 1");
    process.nextTick(() => push("tick after imm 1"));
    setImmediate(() => {
      push("imm 1.1");
      process.nextTick(() => push("tick after imm 1.1"));
    });
    setImmediate(() => push("imm 1.2"));
    void Promise.resolve().then(() => push("promise after imm 1"));
  }),
);
add("immediates queued together run in order", (push) => {
  setImmediate(() => {
    push("imm 1");
    process.nextTick(() => push("tick 1"));
  });
  setImmediate(() => {
    push("imm 2");
    process.nextTick(() => push("tick 2"));
  });
  setImmediate(() => {
    push("imm 3");
    void Promise.resolve().then(() => push("promise 3"));
  });
});
add("nextTick and microtasks run between timers", (push) => {
  setTimeout(() => {
    push("timer 1");
    process.nextTick(() => push("tick 1"));
    void Promise.resolve().then(() => push("promise 1"));
  }, 10);
  setTimeout(() => {
    push("timer 2");
    process.nextTick(() => push("tick 2"));
    void Promise.resolve().then(() => push("promise 2"));
  }, 10);
});
add("timers with equal delay run in creation order", (push) => {
  for (const label of ["a", "b", "c", "d"]) setTimeout(() => push(label), 5);
});
add("timers with unequal delay run by delay", (push) => {
  setTimeout(() => push("30"), 30);
  setTimeout(() => push("10"), 10);
  setTimeout(() => push("20"), 20);
  setTimeout(() => push("0"), 0);
});
add("timer 0 and timer 1 coerce to the same delay", (push) => {
  setTimeout(() => push("one"), 1);
  setTimeout(() => push("zero"), 0);
  setTimeout(() => push("none"));
});
add("setInterval ticks then stops when cleared", (push) => {
  let count = 0;
  const interval = setInterval(() => {
    push(`interval ${++count}`);
    if (count === 3) clearInterval(interval);
  }, 5);
});
add("setTimeout passes arguments", (push) =>
  inTimer(() => {
    setTimeout((a, b) => push(`${a}${b}`), 1, "x", "y");
    setImmediate((a, b) => push(`${a}${b}`), "p", "q");
  }),
);
// clearTimeout and clearImmediate from callbacks.
add("clearTimeout from an earlier callback in the same tick", (push) => {
  const second = setTimeout(() => push("second"), 5);
  setTimeout(() => {
    push("first");
    clearTimeout(second);
  }, 5);
  // `second` was created earlier, so it must run first; the clear then misses it.
  setTimeout(() => push("third"), 5);
});
add("clearTimeout of a later same-delay timer", (push) => {
  let later;
  setTimeout(() => {
    push("first");
    clearTimeout(later);
  }, 5);
  later = setTimeout(() => push("later"), 5);
  setTimeout(() => push("third"), 5);
});
add("clearImmediate of a later immediate", (push) => {
  let later;
  setImmediate(() => {
    push("first");
    clearImmediate(later);
  });
  later = setImmediate(() => push("later"));
  setImmediate(() => push("third"));
});
add("clearImmediate from a timer before it runs", (push) => {
  const immediate = setImmediate(() => push("immediate"));
  clearImmediate(immediate);
  push("cleared");
});
add("clearTimeout of itself and of an already fired timer", (push) => {
  const handle = setTimeout(() => {
    push("fired");
    clearTimeout(handle);
    setTimeout(() => push("after self clear"), 1);
  }, 1);
});
add("clearInterval from inside its own callback", (push) => {
  let count = 0;
  const handle = setInterval(() => {
    push(`tick ${++count}`);
    clearInterval(handle);
  }, 2);
});
add("clear with a non-handle is harmless", (push) => {
  clearTimeout(undefined);
  clearTimeout(null);
  clearTimeout(12345);
  clearImmediate(undefined);
  setImmediate(() => push("ran"));
});
add(
  "timer refresh restarts the delay",
  (push) => {
    const slow = setTimeout(() => push("slow 60"), 60);
    setTimeout(() => {
      push("refresh at 40");
      slow.refresh();
    }, 40);
    setTimeout(() => push("fast 80"), 80);
  },
  200,
);
add("timer handle surface", (push) => {
  const timer = setTimeout(() => {}, 1);
  push(`hasRef ${timer.hasRef()}`);
  push(`unref returns self ${timer.unref() === timer}`);
  push(`hasRef ${timer.hasRef()}`);
  push(`ref returns self ${timer.ref() === timer}`);
  push(`number coercion ${typeof +timer}`);
  clearTimeout(timer);
});

// Async functions and await.
add("await ordering against nextTick and promises", (push) =>
  inTimer(() => {
    void (async () => {
      push("async start");
      // oxlint-disable-next-line typescript/await-thenable, unicorn/no-unnecessary-await -- the case measures the microtask tick an await of a plain value takes
      await null;
      push("after await 1");
      // oxlint-disable-next-line typescript/await-thenable, unicorn/no-unnecessary-await -- the case measures the microtask tick an await of a plain value takes
      await null;
      push("after await 2");
    })();
    void Promise.resolve()
      .then(() => push("promise 1"))
      .then(() => push("promise 2"));
    process.nextTick(() => push("tick"));
    push("sync end");
  }),
);
add("await of a thenable takes extra ticks", (push) =>
  inTimer(() => {
    const thenable = {
      then(resolve) {
        push("then called");
        resolve();
      },
    };
    void (async () => {
      // oxlint-disable-next-line typescript/await-thenable -- the case measures awaiting a non-promise thenable
      await thenable;
      push("after thenable");
    })();
    void Promise.resolve()
      .then(() => push("p1"))
      .then(() => push("p2"))
      .then(() => push("p3"));
  }),
);
add("async return of a promise takes extra ticks", (push) =>
  inTimer(() => {
    void (async () => Promise.resolve(1))().then(() => push("async returned promise"));
    void Promise.resolve()
      .then(() => push("p1"))
      .then(() => push("p2"))
      .then(() => push("p3"));
  }),
);
add("await across an immediate", (push) =>
  inTimer(() => {
    void (async () => {
      await new Promise((resolve) => setImmediate(resolve));
      push("after immediate");
      await new Promise((resolve) => setTimeout(resolve, 1));
      push("after timer");
    })();
    setImmediate(() => push("other immediate"));
  }),
);
add("timers/promises setTimeout and setImmediate", (push) => {
  const timers = require("timers/promises");
  void timers.setImmediate("i").then((value) => push(`immediate ${value}`));
  void timers.setTimeout(5, "t").then((value) => push(`timeout ${value}`));
  void Promise.resolve().then(() => push("promise"));
});

// EventEmitter inside microtasks.
add("emit is synchronous inside a microtask", (push) =>
  inTimer(() => {
    const emitter = new EventEmitter();
    emitter.on("e", () => push("listener 1"));
    emitter.on("e", () => {
      push("listener 2");
      process.nextTick(() => push("tick from listener"));
    });
    emitter.once("e", () => push("once"));
    void Promise.resolve().then(() => {
      push("before emit");
      emitter.emit("e");
      push("after emit");
    });
    void Promise.resolve().then(() => {
      push("promise 2");
      emitter.emit("e");
    });
  }),
);
add("emit from nextTick and listener queued microtask", (push) =>
  inTimer(() => {
    const emitter = new EventEmitter();
    emitter.on("e", (n) => {
      push(`listener ${n}`);
      void Promise.resolve().then(() => push(`promise ${n}`));
    });
    process.nextTick(() => {
      emitter.emit("e", 1);
      push("end tick");
    });
    process.nextTick(() => {
      emitter.emit("e", 2);
    });
  }),
);
add("listener added during emit is not called, removed one still is", (push) => {
  const emitter = new EventEmitter();
  const late = () => push("late");
  const second = () => push("second");
  emitter.on("e", () => {
    push("first");
    emitter.on("e", late);
    emitter.off("e", second);
  });
  emitter.on("e", second);
  emitter.emit("e");
  emitter.emit("e");
});
add("events.once resolves after emit in a later microtask", (push) =>
  inTimer(() => {
    const emitter = new EventEmitter();
    void require("events")
      .once(emitter, "e")
      .then(([value]) => push(`once resolved ${value}`));
    void Promise.resolve().then(() => push("p1"));
    emitter.emit("e", 7);
    push("after emit");
  }),
);
add("stream write callbacks run after nextTick", (push) =>
  inTimer(() => {
    const { Writable } = require("stream");
    const sink = new Writable({
      write(chunk, encoding, callback) {
        push("write");
        callback();
      },
    });
    sink.write("a", () => push("write callback"));
    process.nextTick(() => push("tick"));
    void Promise.resolve().then(() => push("promise"));
    push("sync");
  }),
);
add("fs.promises resolves after nextTick and ready promises", (push) =>
  inTimer(() => {
    void fs.promises.stat(__filename).then(() => push("fs.promises"));
    void Promise.resolve().then(() => push("promise"));
    process.nextTick(() => push("tick"));
  }),
);

// I/O callbacks run their ticks before their microtasks, whichever was queued first (node's
// MakeCallback), as timers and immediates do.
const both = (push) => (first) => {
  if (first === "tick") process.nextTick(() => push("tick"));
  void Promise.resolve().then(() => push("promise"));
  if (first === "promise") process.nextTick(() => push("tick"));
  push("sync");
};
for (const first of ["tick", "promise"]) {
  add(`${first} first in an fs callback`, (push) => fs.stat(__filename, () => both(push)(first)));
  add(
    `${first} first in a socket data callback`,
    (push) => {
      const net = require("net");
      const server = net.createServer((socket) => socket.end("x"));
      server.listen(0, "127.0.0.1", () => {
        const client = net.connect(server.address().port, "127.0.0.1");
        client.once("data", () => both(push)(first));
        client.on("close", () => server.close());
      });
    },
    400,
  );
  add(`${first} first in a MessagePort message`, (push) => {
    const { port1, port2 } = new (require("worker_threads").MessageChannel)();
    port1.once("message", () => {
      both(push)(first);
      port1.close();
    });
    port2.postMessage("m");
  });
}

add("fs callback throw is one uncaughtException", (push) => {
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error, origin) => push(`uncaught ${error.message} ${origin}`));
  setTimeout(() => {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  }, 80);
  let calls = 0;
  fs.stat(__filename, () => {
    push(`callback ${++calls}`);
    throw new Error("from-fs");
  });
});

// Process lifetime. The report is written from `exit`, so a loop that never ended shows as a timeout.
let beforeExitRuns = 0;
const beforeExitLog = [];
process.on("beforeExit", () => {
  beforeExitRuns++;
  beforeExitLog.push(`beforeExit ${beforeExitRuns}`);
  if (beforeExitRuns === 1) {
    setTimeout(() => beforeExitLog.push("timer scheduled in beforeExit"), 5);
    process.nextTick(() => beforeExitLog.push("tick scheduled in beforeExit"));
    void Promise.resolve().then(() => beforeExitLog.push("promise scheduled in beforeExit"));
  }
});
process.on("beforeExit", () => beforeExitLog.push(`second listener ${beforeExitRuns}`));
process.on("exit", (code) => {
  results["beforeExit rounds and order"] = { value: beforeExitLog };
  results["exit code at exit"] = { value: code };
  // An unref'd timer far in the future must not keep the process alive; it never fires.
  results["unref timer never fired"] = { value: !unrefFired };
  process.stdout.write(`RESULT ${JSON.stringify(results)}\n`);
});
let unrefFired = false;
setTimeout(() => {
  unrefFired = true;
}, 60_000).unref();
setInterval(() => {
  unrefFired = true;
}, 60_000).unref();
setImmediate(() => {}).unref();

void (async () => {
  for (const run of cases) await run();
})();
