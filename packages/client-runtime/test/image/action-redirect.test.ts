// @vitest-environment jsdom
//
// #1170: a server action that throws `redirect(...)` settles with the redirect as its outcome
// (no value). The real Router follows it, as it follows the export's `X-Server-Function-Redirect`.
import { action, createRouter, memoryHistory, useAction } from "@solidjs/router";
import { render } from "../../../solid-kernel/web/web.js";
import { afterEach, expect, test } from "vitest";
import { createHttpInvocationTransport } from "@karst/client-runtime";

import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation.js";
import { managedActionIdentities } from "./server-identities-fixture";

afterEach(() => {
  document.body.replaceChildren();
});

test.each([
  { name: "a path", carried: "302 /about", path: "/about" },
  // Upstream resolves a relative target against the data address the call used.
  {
    name: "a relative path",
    carried: "303 about?from=save",
    path: "/_server/data/about?from=save",
  },
] as const)(
  "Router navigates to $name from a committed thrown redirect",
  async ({ carried, path }) => {
    const requests: string[] = [];
    const transport = createHttpInvocationTransport({
      fetch: async (url) => {
        requests.push(url);
        return new Response("", {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:redirect",
            "x-karst-unit-result": "1",
            "x-karst-redirect": carried,
          },
        });
      },
    });
    const binding = {
      actionProjectionId: "action:redirect",
      declarationSiteId: "decl:redirect",
      callableKey: "key:redirect",
    };
    const runtime = createAdmittedServerOperationRuntime(transport, {
      identities: managedActionIdentities(binding, "ref:redirect"),
    });
    const source = runtime.bindManagedAction(binding);
    const save = action(source, "redirect-after-write");
    let run: ((id: string) => Promise<unknown>) | undefined;
    const history = memoryHistory();
    const Router = createRouter({
      history,
      routes: [
        {
          path: "/",
          component: () => {
            run = useAction(save);
            return document.createTextNode("home");
          },
        },
        { path: "*rest", component: () => document.createTextNode("elsewhere") },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(document.body.textContent).toBe("home");
      await expect(run!("id")).resolves.toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(requests).toEqual(["/_server/data/ref%3Aredirect"]);
      expect(history.get()).toBe(path);
      expect(document.body.textContent).toBe("elsewhere");
    } finally {
      dispose();
      runtime.retire();
    }
  },
);
