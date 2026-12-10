// The installed measurement preload's readiness lines, which the browser journeys wait on.
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

describe("installed measurement preload readiness lines", () => {
  const accepted = {
    kind: "project-readiness",
    milestone: "accepted-ready",
    state: "ready",
    readinessIdentity: 4,
    publisherProcessId: 7,
    observedAtNs: "1000000",
    receivedAtMs: 1,
  };
  const ready = {
    ...accepted,
    milestone: "authoring-ready",
    observedAtNs: "5000000",
    receivedAtMs: 5,
    work: { authoringCompletions: 1 },
  };

  it("forwards existing readiness on its own prefix while leaving the closed stream unchanged", async () => {
    const callbacks = new Map<string, (event: unknown) => void>();
    const lines: string[] = [];
    const preload = await readFile(
      new URL("../../web/installed-measurement-preload.cjs", import.meta.url),
      "utf8",
    );
    runInNewContext(preload, {
      require: () => ({
        channel: (name: string) => ({
          subscribe: (callback: (event: unknown) => void) => callbacks.set(name, callback),
        }),
      }),
      process: {
        pid: 7,
        hrtime: { bigint: () => 0n },
        stdout: { write: (line: string) => lines.push(line) },
      },
      Buffer,
    });
    lines.length = 0;
    const emit = callbacks.get("karst.installed.measurement.v1")!;
    const event = { ...ready, revision: 1 };
    emit(event);
    emit({
      kind: "dependency-epoch-work",
      phase: "service-ready",
      observedAtNs: "6000000",
      publisherProcessId: 7,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      `D7_READINESS_MEASUREMENT:${JSON.stringify({
        kind: event.kind,
        readinessIdentity: event.readinessIdentity,
        milestone: event.milestone,
        state: event.state,
        work: event.work,
        observedAtNs: event.observedAtNs,
        publisherProcessId: event.publisherProcessId,
      })}\n`,
    );
    expect(lines[1]).toBe(
      'T13_MEASUREMENT:{"kind":"dependency-epoch-work","observedAtNs":"6000000","publisherProcessId":7,"phase":"service-ready"}\n',
    );
  });

  it("carries a held milestone's coded diagnostics on its readiness line", async () => {
    const callbacks = new Map<string, (event: unknown) => void>();
    const lines: string[] = [];
    const preload = await readFile(
      new URL("../../web/installed-measurement-preload.cjs", import.meta.url),
      "utf8",
    );
    runInNewContext(preload, {
      require: () => ({
        channel: (name: string) => ({
          subscribe: (callback: (event: unknown) => void) => callbacks.set(name, callback),
        }),
      }),
      process: {
        pid: 7,
        hrtime: { bigint: () => 0n },
        stdout: { write: (line: string) => lines.push(line) },
      },
      Buffer,
    });
    lines.length = 0;
    const diagnostics = [
      {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: EPERM: operation not permitted",
        repair: { id: "report-system-fault", params: { phase: "transition" } },
      },
    ];
    callbacks.get("karst.installed.measurement.v1")!({
      ...ready,
      milestone: "serving-ready",
      state: "held",
      revision: 1,
      diagnostics,
    });
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0]!.slice("D7_READINESS_MEASUREMENT:".length)) as Record<
      string,
      unknown
    >;
    expect(row).toMatchObject({ milestone: "serving-ready", state: "held", diagnostics });
  });
});
