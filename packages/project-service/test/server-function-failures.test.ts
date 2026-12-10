import { PassThrough } from "node:stream";
import {
  serveProjectServiceHostChildHandlerFailures,
  writeProjectServiceHostChildHandlerFailure,
} from "@karst/app-host/project-service-child-channels";
import { expect, it } from "vitest";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import {
  createServerFunctionFailures,
  readServerFailuresToolV1,
} from "../src/server-function-failures.js";

const row = (index: number, text = `failure ${index}`) => ({
  entry: "save",
  invocationId: `inv:${index}`,
  text,
});

it("keeps the latest failures for the tool and writes each one as an escaped note", async () => {
  const events: ProjectActivityEventV1[] = [];
  const failures = createServerFunctionFailures(
    (event) => events.push(event),
    () => new Date("2026-11-04T00:00:00.000Z"),
  );
  failures.record(row(0, "bad \u001b[31minput\nnext"));
  expect(events).toEqual([
    {
      kind: "note",
      component: "server",
      level: "error",
      message: "save failed: bad \\u001b[31minput\\u000anext",
      detail: { invocationId: "inv:0" },
    },
  ]);
  for (let index = 1; index <= 25; index += 1) failures.record(row(index));
  const result = (await readServerFailuresToolV1(failures)()) as {
    readonly failures: readonly { readonly invocationId: string; readonly at: string }[];
  };
  expect(result).toMatchObject({ revision: 1, outcome: "ok" });
  expect(result.failures.map((failure) => failure.invocationId)).toEqual(
    Array.from({ length: 20 }, (_, offset) => `inv:${offset + 6}`),
  );
  expect(result.failures[0]?.at).toBe("2026-11-04T00:00:00.000Z");
});

it("keeps an HTTP entry's failure, which has no invocation id", async () => {
  const events: ProjectActivityEventV1[] = [];
  const failures = createServerFunctionFailures((event) => events.push(event));
  const stream = new PassThrough();
  const served = serveProjectServiceHostChildHandlerFailures(stream, (failure) =>
    failures.record(failure),
  );
  const channels = {
    writeSync: (_name: string, line: string) => stream.write(line),
  } as unknown as Parameters<typeof writeProjectServiceHostChildHandlerFailure>[0];
  writeProjectServiceHostChildHandlerFailure(channels, { entry: "GET /api/x", text: "boom" });
  stream.end();
  await served;
  expect(failures.read()).toEqual([{ at: expect.any(String), entry: "GET /api/x", text: "boom" }]);
  expect(events).toEqual([
    { kind: "note", component: "server", level: "error", message: "GET /api/x failed: boom" },
  ]);
});

it("bounds a row where it enters the service", () => {
  const failures = createServerFunctionFailures(() => {});
  failures.record(row(0, "x".repeat(3000)));
  expect(failures.read()[0]?.text).toHaveLength(2000);
});

it("carries a failure whose text holds a line separator as one row", async () => {
  const stream = new PassThrough();
  const received: unknown[] = [];
  const served = serveProjectServiceHostChildHandlerFailures(stream, (row) => received.push(row));
  const channels = {
    writeSync: (_name: string, line: string) => stream.write(line),
  } as unknown as Parameters<typeof writeProjectServiceHostChildHandlerFailure>[0];
  const failure = row(0, "before\u2028between\u2029after");
  writeProjectServiceHostChildHandlerFailure(channels, failure);
  stream.end();
  await served;
  expect(received).toEqual([failure]);
});
