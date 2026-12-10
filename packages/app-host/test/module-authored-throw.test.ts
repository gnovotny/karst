import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { RouteEntry } from "../src/artifact.js";
import * as moduleExecution from "../src/module-executor.js";

let executor: moduleExecution.ModuleExecutor | undefined;
let root: string | undefined;

afterEach(async () => {
  await executor?.disposeAll();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

it("preserves marked Error messages and throw identity across native Worker failures", async () => {
  root = await mkdtemp(join(tmpdir(), "karst-authored-throw-"));
  executor = new moduleExecution.ModuleExecutor({
    artifactRoot: root,
    tenantId: "test",
    deadlineMs: 2000,
  });
  const route: RouteEntry = {
    path: "run",
    handler: { kind: "module", module: "app/main.js", export: "run", id: "authored-throw" },
    envelope: { name: "run", effects: [] },
  };
  await executor.loadVersion(
    "authored",
    {
      "app/main.js": `
      import { createCapabilityNamespace, markAuthoredThrow, readAuthoredThrow } from "../__karst/runtime.js";
      const Gate = createCapabilityNamespace(["gate"]);
      export function run(mode) {
        if (mode === "failed-query-refusal") {
          return Gate.ping().catch((cause) => { throw new Error("Failed query: ping", { cause }); });
        }
        const error = new Error("Insufficient stock for Audit Beta.");
        if (mode === "marker-controls") {
          let getters = 0;
          let traps = 0;
          const getter = new Error("private");
          Object.defineProperty(getter, "message", { get() { getters++; return "private"; } });
          const proxy = new Proxy(error, { getPrototypeOf() { traps++; return Error.prototype; } });
          const fake = Object.assign(new Error("forged"), { code: "KST_UNCAUGHT_THROW", fault: "user" });
          const returnedSame = markAuthoredThrow(getter) === getter && markAuthoredThrow(proxy) === proxy;
          markAuthoredThrow(fake);
          markAuthoredThrow(error);
          error.message = "changed after throw snapshot";
          return { returnedSame, getters, traps,
            getterMarked: readAuthoredThrow(getter) !== undefined,
            proxyMarked: readAuthoredThrow(proxy) !== undefined,
            fakeMarked: readAuthoredThrow(fake) !== undefined,
            snapshot: readAuthoredThrow(error) };
        }
        if (mode === "coded-rethrow") throw markAuthoredThrow(Object.assign(error, {
          code: "KST_COLLECTION_OPERATION_INVALID", fault: "user",
          repair: { id: "correct-collection-operation", params: {
            reason: "invalid-value", operation: "update", collection: "task", path: "options.data.done",
          } },
        }));
        if (mode === "marked-coded-rethrow") {
          try { throw markAuthoredThrow(error); }
          catch (caught) {
            Object.assign(caught, { code: "KST_COLLECTION_OPERATION_INVALID", fault: "user",
              repair: { id: "correct-collection-operation", params: {
                reason: "invalid-value", operation: "update", collection: "task", path: "options.data.done",
              } } });
            throw markAuthoredThrow(caught);
          }
        }
        if (mode === "forged") throw markAuthoredThrow({ code: "KST_UNCAUGHT_THROW", fault: "user", thrown: "forged",
          repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } } });
        if (mode === "caught") {
          try { throw markAuthoredThrow(error); }
          catch (caught) { return caught === error; }
        }
        if (mode === "rethrow") {
          try { throw markAuthoredThrow(error); }
          catch (caught) { throw markAuthoredThrow(caught); }
        }
        if (mode === "rethrow-changed") {
          try { throw markAuthoredThrow(error); }
          catch (caught) { caught.message = "Rechecked stock."; throw markAuthoredThrow(caught); }
        }
        if (mode === "bounded") throw markAuthoredThrow(new Error("x".repeat(5000)));
        if (mode === "failed-query") throw new Error("Failed query: select 1\\nparams: private-value", {
          cause: new Error("no such column"),
        });
        if (mode === "text") throw "plain text";
        if (mode === "failed-query-text") throw "Failed query: select 1\\nparams: private-value";
        if (mode === "no-fault") throw Object.assign(new Error("no such file"), { code: "ENOENT" });
        throw markAuthoredThrow(error);
      }
    `,
    },
    [route],
  );
  const options = { event: { url: "http://karst.test/_server", method: "POST" } };
  await expect(
    executor.invoke("authored", "authored-throw", ["marker-controls"], options),
  ).resolves.toEqual({
    returnedSame: true,
    getters: 0,
    traps: 0,
    getterMarked: false,
    proxyMarked: false,
    fakeMarked: false,
    snapshot: "Error: Insufficient stock for Audit Beta.",
  });
  await expect(executor.invoke("authored", "authored-throw", ["caught"], options)).resolves.toBe(
    true,
  );
  for (const mode of ["normal", "rethrow"]) {
    const error = await executor
      .invoke("authored", "authored-throw", [mode], options)
      .catch((error: unknown) => error);
    expect(error).toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      thrown: "Error: Insufficient stock for Audit Beta.",
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    });
    expect(moduleExecution.isModuleAuthoredThrow(error)).toBe(true);
    expect(moduleExecution.isModuleExecutorRefusal(error)).toBe(false);
  }
  const bounded = await executor
    .invoke("authored", "authored-throw", ["bounded"], options)
    .catch((error: unknown) => error);
  expect(bounded).toMatchObject({
    code: "KST_UNCAUGHT_THROW",
    thrown: `Error: ${"x".repeat(5000)}`.slice(0, 4096),
  });
  const failedQuery = await executor
    .invoke("authored", "authored-throw", ["failed-query"], options)
    .catch((error: unknown) => error);
  expect(moduleExecution.moduleUncodedFailureText(failedQuery)).toBe(
    "Error: Failed query: select 1 (cause: Error: no such column)",
  );
  const text = await executor
    .invoke("authored", "authored-throw", ["text"], options)
    .catch((error: unknown) => error);
  expect(moduleExecution.moduleUncodedFailureText(text)).toBe("plain text");
  const failedQueryText = await executor
    .invoke("authored", "authored-throw", ["failed-query-text"], options)
    .catch((error: unknown) => error);
  expect(moduleExecution.moduleUncodedFailureText(failedQueryText)).toBe("Failed query: select 1");
  const noFault = await executor
    .invoke("authored", "authored-throw", ["no-fault"], options)
    .catch((error: unknown) => error);
  expect(moduleExecution.moduleUncodedFailureText(noFault)).toBe("Error: no such file");
  const hostFailure = await executor
    .invoke("authored", "authored-throw", ["failed-query-refusal"], {
      ...options,
      capabilityCall: async () => {
        throw new Error("connection lost");
      },
    })
    .catch((error: unknown) => error);
  expect(hostFailure).toMatchObject({ message: "Failed query: ping" });
  expect(moduleExecution.moduleUncodedFailureText(hostFailure)).toBeUndefined();
  expect(moduleExecution.moduleUncodedFailureText(bounded)).toBeUndefined();
  const coded = await executor
    .invoke("authored", "authored-throw", ["coded-rethrow"], options)
    .catch((error: unknown) => error);
  expect(moduleExecution.moduleUncodedFailureText(coded)).toBeUndefined();
  expect(coded).toMatchObject({
    code: "KST_COLLECTION_OPERATION_INVALID",
    repair: { id: "correct-collection-operation" },
  });
  expect(moduleExecution.isModuleAuthoredThrow(coded)).toBe(false);
  const recoded = await executor
    .invoke("authored", "authored-throw", ["marked-coded-rethrow"], options)
    .catch((error: unknown) => error);
  expect(recoded).toMatchObject({
    code: "KST_COLLECTION_OPERATION_INVALID",
    repair: { id: "correct-collection-operation" },
  });
  expect(moduleExecution.isModuleAuthoredThrow(recoded)).toBe(false);
  const forged = await executor
    .invoke("authored", "authored-throw", ["forged"], options)
    .catch((error: unknown) => error);
  expect(moduleExecution.isModuleAuthoredThrow(forged)).toBe(false);
  await expect(
    executor.invoke("authored", "authored-throw", ["rethrow-changed"], options),
  ).rejects.toMatchObject({
    code: "KST_UNCAUGHT_THROW",
    thrown: "Error: Rechecked stock.",
  });
});

it("carries a returned reload/respond selection and a thrown redirect, and refuses other thrown or unsupported response helpers (KST_SERVER_ACTION_RESPONSE_UNSUPPORTED)", async () => {
  root = await mkdtemp(join(tmpdir(), "karst-response-helper-"));
  executor = new moduleExecution.ModuleExecutor({
    artifactRoot: root,
    tenantId: "test",
    deadlineMs: 2000,
  });
  const route: RouteEntry = {
    path: "act",
    handler: { kind: "module", module: "app/main.js", export: "act", id: "response-helper" },
    envelope: { name: "act", effects: [] },
  };
  await executor.loadVersion(
    "helpers",
    {
      "app/main.js": `
      import { redirect, reload, respond } from "@solidjs/web";
      export function act(mode) {
        if (mode === "reload") return reload({ revalidate: ["orders[1]", "customers"] });
        if (mode === "reload-omitted") return reload();
        if (mode === "respond") return respond({ id: 1 }, { revalidate: [] });
        if (mode === "respond-keys") return respond(2, { revalidate: ["orders"] });
        if (mode === "respond-omitted") return respond(3);
        if (mode === "respond-status") return respond(4, { status: 201 });
        if (mode === "respond-header") return respond(5, { headers: { "x-extra": "1" } });
        if (mode === "redirect") return redirect("/elsewhere");
        if (mode === "status") return reload({ status: 201, revalidate: "orders" });
        if (mode === "header") return reload({ headers: { "x-extra": "1" } });
        // Headers accepts these; Node's setHeader would refuse them after commit.
        if (mode === "control") return reload({ revalidate: "orders\\x01" });
        if (mode === "delete") return respond(1, { revalidate: "orders\\x7f" });
        if (mode === "nested-respond") return respond(respond(1, { revalidate: [] }), { revalidate: [] });
        if (mode === "nested-reload") return respond(reload(), { revalidate: [] });
        if (mode === "throw") throw reload({ revalidate: "orders" });
        if (mode === "throw-respond") throw respond(6, { revalidate: "orders" });
        if (mode === "throw-redirect") throw redirect("/about");
        if (mode === "throw-redirect-selected") throw redirect("about", { status: 303, revalidate: "orders" });
        if (mode === "throw-redirect-script") throw redirect("javascript:alert(1)");
        if (mode === "throw-redirect-header") throw redirect("/about", { headers: { "x-extra": "1" } });
        if (mode === "throw-redirect-status") throw redirect("/about", 200);
        return { plain: true };
      }
    `,
    },
    [route],
  );
  const responses: moduleExecution.ModuleActionResponse[] = [];
  const options = {
    event: { url: "http://karst.test/_server", method: "POST" },
    onResponse: (response: moduleExecution.ModuleActionResponse) => {
      responses.push(response);
    },
  };
  const invoke = (
    mode: string,
    invokeOptions: Parameters<moduleExecution.ModuleExecutor["invoke"]>[3] = options,
  ) => executor!.invoke("helpers", "response-helper", [mode], invokeOptions);
  await expect(invoke("reload")).resolves.toBeUndefined();
  await expect(invoke("reload-omitted")).resolves.toBeUndefined();
  await expect(invoke("respond")).resolves.toEqual({ id: 1 });
  await expect(invoke("respond-keys")).resolves.toBe(2);
  await expect(invoke("respond-omitted")).resolves.toBe(3);
  await expect(invoke("plain")).resolves.toEqual({ plain: true });
  expect(responses).toEqual([
    { revalidate: "orders[1],customers" },
    {},
    { revalidate: "," },
    { revalidate: "orders" },
    {},
  ]);
  const refusal = (reason: string) => ({
    code: "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
    fault: "user",
    repair: { id: "use-supported-response-helper", params: { reason } },
  });
  for (const mode of [
    "redirect",
    "status",
    "header",
    "respond-status",
    "respond-header",
    "control",
    "delete",
    "nested-reload",
    "nested-respond",
  ]) {
    await expect(invoke(mode), mode).rejects.toMatchObject(refusal("unsupported-response"));
  }
  for (const mode of ["throw", "throw-respond"]) {
    const thrown = await invoke(mode).catch((error: unknown) => error);
    expect(thrown, mode).toMatchObject(refusal("thrown"));
    expect(moduleExecution.isModuleExecutorRefusal(thrown), mode).toBe(true);
  }
  // A thrown redirect is the action's outcome: no value, its status and Location as authored.
  await expect(invoke("throw-redirect")).resolves.toBeUndefined();
  await expect(invoke("throw-redirect-selected")).resolves.toBeUndefined();
  expect(responses.slice(5)).toEqual([
    { redirect: { status: 302, location: "/about" } },
    { redirect: { status: 303, location: "about" }, revalidate: "orders" },
  ]);
  for (const mode of ["throw-redirect-script", "throw-redirect-header"]) {
    await expect(invoke(mode), mode).rejects.toMatchObject(refusal("unsupported-response"));
  }
  await expect(invoke("throw-redirect-status")).rejects.toMatchObject(refusal("thrown"));
  // Only an invocation that records a selection (a server action) accepts a helper result.
  await expect(invoke("reload", { event: options.event })).rejects.toMatchObject(
    refusal("outside-action"),
  );
  await expect(invoke("throw-redirect", { event: options.event })).rejects.toMatchObject(
    refusal("outside-action"),
  );
  expect(responses).toHaveLength(7);
});
