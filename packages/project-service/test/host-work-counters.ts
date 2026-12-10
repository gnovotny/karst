import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PRELOAD = fileURLToPath(new URL("../../../tools/work-counters/preload.mjs", import.meta.url));

/**
 * The work counters of every process launched while this observation is open (a host child): each
 * inherits the measurement preload through `NODE_OPTIONS` and writes its snapshots under one
 * temporary folder. `close` restores the environment and removes the folder; stop the processes
 * first.
 */
export async function observeChildWorkCounters(prefix: string): Promise<{
  /** Each counter starting with `prefix`, summed over every process's latest snapshot. */
  counts(): Promise<Record<string, number>>;
  /**
   * The fields of every mark named `name`, from every process, in each process's order, with the
   * process's snapshot file as `process`.
   */
  marks(name: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}> {
  const work = await mkdtemp(join(tmpdir(), "karst-child-work-"));
  const saved = [
    ["NODE_OPTIONS", process.env.NODE_OPTIONS],
    ["KARST_WORK_OUTPUT", process.env.KARST_WORK_OUTPUT],
  ] as const;
  process.env.NODE_OPTIONS = `${saved[0][1] ?? ""} --import=${PRELOAD}`;
  process.env.KARST_WORK_OUTPUT = work;
  /** A process's snapshots, each a complete line: a read may land while one is being appended. */
  const snapshots = async (file: string) => {
    const text = await readFile(join(work, file), "utf8");
    return text
      .slice(0, text.lastIndexOf("\n") + 1)
      .split("\n")
      .filter((line) => line.length > 0);
  };
  return {
    async counts() {
      const total: Record<string, number> = {};
      for (const name of await readdir(work)) {
        if (!name.endsWith(".ndjson")) continue;
        const line = (await snapshots(name)).at(-1);
        if (line === undefined) continue;
        const last = JSON.parse(line) as { counts: Record<string, number> };
        for (const [counter, value] of Object.entries(last.counts))
          if (counter.startsWith(prefix)) total[counter] = (total[counter] ?? 0) + value;
      }
      return total;
    },
    async marks(name) {
      const found: Record<string, unknown>[] = [];
      for (const file of await readdir(work)) {
        if (!file.endsWith(".ndjson")) continue;
        for (const line of await snapshots(file)) {
          const snapshot = JSON.parse(line) as {
            marks?: { name: string; fields?: Record<string, unknown> }[];
          };
          for (const mark of snapshot.marks ?? [])
            if (mark.name === name) found.push({ ...mark.fields, process: file });
        }
      }
      return found;
    },
    async close() {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(work, { recursive: true, force: true });
    },
  };
}
