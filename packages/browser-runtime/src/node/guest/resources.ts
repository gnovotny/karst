// The page's resource monitor reaches every guest on its runtime events, from the Worker's boot:
// `{ t: "memory", memory }` carries this process's measured figure to the memory readers
// (`builtins/memory.ts`), `{ t: "lateness", on }` starts or stops the lateness probe, which reports
// its worst lateness to the page (`browser-node:lateness`). The probe's timer is the native one,
// outside the keepalive count, and its report is not a loop operation: neither keeps a process
// alive.
import { KIND_CHAN } from "../shared/wire/kinds";
import { on } from "./channels";
import { unrefClearTimeout, unrefSetTimeout } from "./keepalive";
import { createLatenessProbe } from "./lateness";
import { call } from "./port";
import { setMeasuredMemory } from "./builtins/memory";

/** The measurement harnesses' work sink (`@karst/crypto` `work.ts`): counts each probe tick. */
const WORK_SINK = "__karstWorkSinkV1";

const probe = createLatenessProbe({
  setTimeout: (callback, ms) => unrefSetTimeout(callback, ms),
  clearTimeout: (timer) => unrefClearTimeout(timer as ReturnType<typeof unrefSetTimeout>),
  now: () => performance.now(),
  report(worstMs) {
    call(
      KIND_CHAN,
      { op: "chan.request", name: "browser-node:lateness", valueAttachment: 0 },
      { attach: [{ worstMs }] },
    ).catch(() => {
      /* the page stopped listening or the Worker is ending: the next report says it again */
    });
  },
  onTick() {
    (globalThis as { [WORK_SINK]?: { count(name: string, amount: number): void } })[
      WORK_SINK
    ]?.count("browser-node.lateness.tick", 1);
  },
});

on("browser-node:runtime", (event) => {
  const message = event as { t?: unknown; on?: unknown; memory?: unknown };
  if (message.t === "memory") setMeasuredMemory(message.memory);
  else if (message.t === "lateness") {
    if (message.on === true) probe.start();
    else probe.stop();
  }
});
