import type { Worker } from "playwright";

/** The browser runtime's process and thread Workers among the page's Workers. */
export function runtimeWorkers(workers: readonly Worker[]): Worker[] {
  return workers.filter((worker) =>
    /^\/host\/image-v\/[0-9a-f]{64}\/host\/browser-node\/node\.js$/u.test(
      new URL(worker.url()).pathname,
    ),
  );
}

/**
 * Runtime Workers that outlive a revision: the main threads of the service, Pi, the MCP proxy and
 * the checker. The application's server process (the host child) is excluded: the revision that
 * gives a project its first database binding starts a new one. So are thread Workers: the host
 * child's spare server Worker carries its own entry, and the next generation boots on it
 * (execution.md, server execution). Every runtime Worker loads the same script, so the role is
 * read from the process entry point.
 */
export async function revisionStableRuntimeWorkers(workers: readonly Worker[]): Promise<Worker[]> {
  const stable: Worker[] = [];
  for (const worker of runtimeWorkers(workers)) {
    const identity = await worker.evaluate(() => {
      const guest = (
        globalThis as { process?: { argv?: string[]; getBuiltinModule?(id: string): unknown } }
      ).process;
      const threads = guest?.getBuiltinModule?.("node:worker_threads") as
        | { isMainThread?: boolean }
        | undefined;
      return { entry: guest?.argv?.[1] ?? "", main: threads?.isMainThread === true };
    });
    if (identity.main && !identity.entry.includes("project-service-host-child"))
      stable.push(worker);
  }
  return stable;
}

/**
 * The runtime Worker whose process entry (`process.argv[1]`) ends with `entry`: the main thread of
 * that process, or with `main` false a thread running that entry (as the Pi Worker or the
 * authoring thread run their own).
 */
export async function runtimeWorker(
  workers: readonly Worker[],
  entry: string,
  main = true,
): Promise<Worker> {
  for (const worker of runtimeWorkers(workers)) {
    const identity = await worker
      .evaluate(() => {
        const guest = (
          globalThis as {
            process?: { argv?: string[]; getBuiltinModule?(id: string): unknown };
          }
        ).process;
        const threads = guest?.getBuiltinModule?.("node:worker_threads") as
          | { isMainThread?: boolean }
          | undefined;
        return { entry: guest?.argv?.[1] ?? "", main: threads?.isMainThread === true };
      })
      .catch(() => undefined);
    if (identity?.main === main && identity.entry.endsWith(entry)) return worker;
  }
  throw new Error(`no runtime ${main ? "process" : "thread"} Worker runs ${entry}`);
}

/** The main thread of the service process (its entry is the Karst CLI) or of the host child. */
export function runtimeProcessWorker(
  workers: readonly Worker[],
  role: "service" | "host",
): Promise<Worker> {
  return runtimeWorker(
    workers,
    role === "host" ? "/karst/dist/project-service-host-child.js" : "/karst/dist/bin.js",
  );
}

/**
 * Installs a counting work sink (`@karst/crypto` `work.ts`) in a runtime process Worker, once. The
 * product reports to it from then on; marks are kept, spans dropped.
 */
export async function observeWork(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    if (global.__karstWorkSinkV1 !== undefined) return;
    const counts: Record<string, number> = {};
    const marks: { name: string; fields: Record<string, unknown> }[] = [];
    global.__karstWorkSinkV1 = {
      counts,
      marks,
      count(name: string, amount: number) {
        counts[name] = (counts[name] ?? 0) + amount;
      },
      span() {},
      mark(name: string, fields?: Record<string, unknown>) {
        marks.push({ name, fields: { ...fields } });
      },
    };
  });
}

/** The counts an {@link observeWork} sink holds whose names start with `prefix`. */
export async function workCounts(worker: Worker, prefix: string): Promise<Record<string, number>> {
  return await worker.evaluate((wanted) => {
    const sink = (globalThis as { __karstWorkSinkV1?: { counts: Record<string, number> } })
      .__karstWorkSinkV1;
    if (sink === undefined) throw new Error("no work sink in this Worker");
    return Object.fromEntries(
      Object.entries(sink.counts).filter(([name]) => name.startsWith(wanted)),
    );
  }, prefix);
}

/** The fields of each mark named `name` an {@link observeWork} sink holds, in order. */
export async function workMarks(worker: Worker, name: string): Promise<Record<string, unknown>[]> {
  return await worker.evaluate((wanted) => {
    const sink = (
      globalThis as {
        __karstWorkSinkV1?: { marks: { name: string; fields: Record<string, unknown> }[] };
      }
    ).__karstWorkSinkV1;
    if (sink === undefined) throw new Error("no work sink in this Worker");
    return sink.marks.filter((mark) => mark.name === wanted).map((mark) => mark.fields);
  }, name);
}
