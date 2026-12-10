/**
 * Helm's Resources source on the Node runtime: `GET /__karst/project/resources`
 * (`project-resources-protocol.ts`) read every {@link RESOURCE_POLL_MS} while the footer or the tab
 * watches and the page is visible, with the karstbox bridge's `watchResources` shape. The next read
 * waits for the last answer; the last watcher leaving, or the page hiding, stops the timer and drops
 * a read on its way. A read without a sample (no answer, a refusal, a malformed one) calls the
 * watchers' `onMissed`, and the last sample ages into stale. The parser is closed: an unknown key or an impossible figure refuses the whole sample.
 */
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import { closed, parseFigure, type Figure } from "@karst/client-runtime/karstbox-bridge";
import {
  PROJECT_RESOURCES_PATH,
  type NodeResourceProcessV1,
  type NodeResourceSampleV1,
} from "../project-resources-protocol";
import type { ResourceSource } from "./resources-model";

export const RESOURCE_POLL_MS = 2_000;

const isBytes = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
const isShare = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
const isPercent = (raw: unknown): raw is number => isShare(raw) && raw <= 100;
const isMemory = (
  raw: unknown,
): raw is { usedBytes: number; totalBytes: number; source: "linux" | "fallback" } => {
  const memory = closed(raw, ["usedBytes", "totalBytes", "source"]);
  return (
    memory !== null &&
    isBytes(memory.usedBytes) &&
    isBytes(memory.totalBytes) &&
    memory.totalBytes > 0 &&
    memory.usedBytes <= memory.totalBytes &&
    (memory.source === "linux" || memory.source === "fallback")
  );
};

function parseRow(value: unknown): NodeResourceProcessV1 | null {
  const row = closed(value, [
    "key",
    "kind",
    "label",
    "memoryBytes",
    "cpuPercentOfCore",
    "busyPercent",
  ]);
  if (row === null || typeof row.key !== "string" || typeof row.label !== "string") return null;
  const memoryBytes = parseFigure(row.memoryBytes, isBytes);
  if (memoryBytes === null) return null;
  const base = { key: row.key, label: row.label, memoryBytes };
  if (row.kind === "process" && row.busyPercent === undefined) {
    const cpuPercentOfCore = parseFigure(row.cpuPercentOfCore, isShare);
    return cpuPercentOfCore === null ? null : { ...base, kind: "process", cpuPercentOfCore };
  }
  if (row.kind === "thread" && row.cpuPercentOfCore === undefined) {
    const busyPercent = parseFigure(row.busyPercent, isPercent);
    return busyPercent === null ? null : { ...base, kind: "thread", busyPercent };
  }
  return null;
}

/** The route's sample when every figure is well formed and possible, or null. */
export function parseNodeResourceSample(value: unknown): NodeResourceSampleV1 | null {
  const raw = closed(value, ["at", "runtime", "machine", "processes"]);
  if (
    raw === null ||
    raw.runtime !== "node" ||
    typeof raw.at !== "number" ||
    !Number.isFinite(raw.at) ||
    !Array.isArray(raw.processes)
  )
    return null;
  const machine = closed(raw.machine, ["logicalCores", "cpuPercent", "memory"]);
  if (
    machine === null ||
    !Number.isSafeInteger(machine.logicalCores) ||
    (machine.logicalCores as number) < 1
  )
    return null;
  const cpuPercent: Figure<number> | null = parseFigure(machine.cpuPercent, isPercent);
  const memory = parseFigure(machine.memory, isMemory);
  if (cpuPercent === null || memory === null) return null;
  const processes: NodeResourceProcessV1[] = [];
  const keys = new Set<string>();
  for (const entry of raw.processes as unknown[]) {
    const row = parseRow(entry);
    if (row === null || keys.has(row.key)) return null;
    keys.add(row.key);
    processes.push(row);
  }
  return {
    at: raw.at,
    runtime: "node",
    machine: { logicalCores: machine.logicalCores as number, cpuPercent, memory },
    processes,
  };
}

export interface ResourcePollerDependencies {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
  readonly visible: () => boolean;
  /** Hears the page's visibility changes until the returned stop. */
  readonly onVisibility: (listener: () => void) => () => void;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

export function createResourcePoller(dependencies: ResourcePollerDependencies): ResourceSource {
  const watchers = new Set<{
    readonly sample: (sample: NodeResourceSampleV1) => void;
    readonly missed?: (reachable: boolean) => void;
  }>();
  let unlisten: (() => void) | undefined;
  /** The running poll: its timer and its read on the way. Absent while stopped. */
  let running: { timer?: unknown; readonly abort: AbortController } | undefined;

  const read = async (poll: NonNullable<typeof running>): Promise<void> => {
    let sample: NodeResourceSampleV1 | null = null;
    let reachable = true;
    const clientId = dependencies.clientId();
    if (clientId !== null)
      try {
        reachable = false;
        const response = await dependencies.fetch(PROJECT_RESOURCES_PATH, {
          headers: { [HELM_CLIENT_HEADER]: clientId },
          cache: "no-store",
          signal: poll.abort.signal,
        });
        reachable = true;
        if (response.status === 200) sample = parseNodeResourceSample(await response.json());
      } catch {
        // No answer, a cut or unreadable body, or aborted: nothing to deliver.
      }
    if (running !== poll) return;
    for (const watcher of [...watchers])
      if (sample === null) watcher.missed?.(reachable);
      else watcher.sample(sample);
    poll.timer = dependencies.setTimeout(() => void read(poll), RESOURCE_POLL_MS);
  };

  const sync = (): void => {
    if (watchers.size > 0) unlisten ??= dependencies.onVisibility(sync);
    else {
      unlisten?.();
      unlisten = undefined;
    }
    const want = watchers.size > 0 && dependencies.visible();
    if (want && running === undefined) {
      running = { abort: new AbortController() };
      void read(running);
    } else if (!want && running !== undefined) {
      dependencies.clearTimeout(running.timer);
      running.abort.abort();
      running = undefined;
    }
  };

  return {
    watchResources(_mode, listener, onMissed) {
      const watcher = { sample: listener, missed: onMissed };
      watchers.add(watcher);
      sync();
      return () => {
        if (!watchers.delete(watcher)) return;
        sync();
      };
    },
  };
}

const PAGE_POLLERS = new WeakMap<Document, ResourceSource>();

/** The document's one poller, shared by the footer and the tab. */
export function routeResourceSource(document: Document): ResourceSource {
  let poller = PAGE_POLLERS.get(document);
  if (poller === undefined) {
    const view = document.defaultView!;
    poller = createResourcePoller({
      fetch: (url, init) => view.fetch(url, init),
      clientId: () => readHelmClientId(document),
      visible: () => document.visibilityState === "visible",
      onVisibility: (listener) => {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
      setTimeout: (run, ms) => view.setTimeout(run, ms),
      clearTimeout: (timer) => view.clearTimeout(timer as number),
    });
    PAGE_POLLERS.set(document, poller);
  }
  return poller;
}
