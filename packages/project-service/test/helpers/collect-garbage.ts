// A full collection through the inspector, so a test can check a WeakRef target is unreachable.
import { Session } from "node:inspector/promises";

export async function collectGarbage(): Promise<void> {
  // WeakRef targets survive the job that created them.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const inspector = new Session();
  inspector.connect();
  try {
    await inspector.post("HeapProfiler.collectGarbage");
    await inspector.post("HeapProfiler.collectGarbage");
  } finally {
    inspector.disconnect();
  }
}
