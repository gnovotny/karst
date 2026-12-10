// @vitest-environment jsdom
import { action, createRouter, memoryHistory } from "@solidjs/router";
import { render } from "../../../solid-kernel/web/web.js";
import { afterEach, expect, test } from "vitest";
import { createInvocationTransportPort, type InvocationTransportPort } from "@karst/client-runtime";

import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation.js";
import { managedActionIdentities } from "./server-identities-fixture";

const binding = Object.freeze({
  actionProjectionId: "action:cancellation",
  declarationSiteId: "decl:cancellation",
  callableKey: "key:cancellation",
});

function admittedAction() {
  const requests: unknown[] = [];
  let invocation = 0;
  const accept: NonNullable<InvocationTransportPort["acceptServerReference"]> = async (request) => {
    requests.push(request);
    const invocationId = `inv:cancellation:${++invocation}` as never;
    return {
      ok: true,
      invocationId,
      settlement: Promise.resolve({ status: "succeeded", invocationId, result: "saved" }),
    } as never;
  };
  const port = createInvocationTransportPort(async () => {
    throw new Error("declaration transport must not run");
  }, accept);
  const runtime = createAdmittedServerOperationRuntime(port, {
    identities: managedActionIdentities(binding, "ref:cancellation"),
  });
  const source = runtime.bindManagedAction(binding);
  const dispatches: unknown[] = [];
  runtime.installManagedDispatch((event) => dispatches.push(event));
  return { source, requests, dispatches, runtime };
}

afterEach(() => {
  document.body.replaceChildren();
});

test("a throwing native onSubmit hook never reaches managed dispatch", async () => {
  const { source, requests, dispatches, runtime } = admittedAction();
  const native = action(source, "canceled-hook");
  native.onSubmit(() => {
    throw new Error("cancel before mutation");
  });
  const router = {
    navigatorFactory: () => undefined,
    submissions: [() => [], () => undefined],
  };
  try {
    await expect(native.apply({ r: router }, ["value"])).rejects.toThrow("cancel before mutation");
    expect(dispatches).toEqual([]);
    expect(requests).toEqual([]);
  } finally {
    runtime.retire();
  }
});

test("prevented form submit has no token; the next real submit dispatches once", async () => {
  const { source, requests, dispatches, runtime } = admittedAction();
  const native = action(source, "canceled-form");
  const form = document.createElement("form");
  form.method = "post";
  form.setAttribute("action", native.url);
  const input = document.createElement("input");
  input.name = "value";
  input.value = "one";
  form.append(input);
  const Router = createRouter({
    history: memoryHistory(),
    routes: [{ path: "/", component: () => form }],
  });
  const dispose = render(() => Router({}), document.body);
  const prevent = (event: Event) => event.preventDefault();
  form.addEventListener("submit", prevent);
  try {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(dispatches).toEqual([]);
    expect(requests).toEqual([]);

    form.removeEventListener("submit", prevent);
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dispatches).toHaveLength(1);
    expect(requests).toHaveLength(1);
  } finally {
    dispose();
    runtime.retire();
  }
});
