import { describe, expect, it } from "vitest";
import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation";
import { createHttpInvocationTransport } from "../../src/invocation-transport";
import { callableIdentities } from "./server-identities-fixture";

/** The gateway's answer to a call during a release switch to the page: nothing ran. */
const transitionPending = (): Response =>
  new Response(
    JSON.stringify({
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      fault: "system",
      message: "server operations are closed: the page has not installed the served release",
      repair: { id: "retry-after", params: { reason: "transition-pending" } },
    }),
    {
      status: 409,
      headers: {
        "content-type": "application/json",
        "x-server-function-error": "true",
        "x-server-function-format": "8",
      },
    },
  );

describe("a server call refused during a release switch (BUGS #1365)", () => {
  it("reaches the caller as the not-run KST_IMAGE_TRANSITION_PENDING, never outcome-unknown", async () => {
    const sent: string[] = [];
    const runtime = createAdmittedServerOperationRuntime(
      createHttpInvocationTransport({
        fetch: async (path) => {
          sent.push(String(path));
          return transitionPending();
        },
      }),
      { identities: callableIdentities({ countTasks: "ref-a" }) },
    );
    const call = runtime.bind({ callableKey: "countTasks" }) as unknown as () => Promise<unknown>;
    await expect(call()).rejects.toMatchObject({
      code: "KST_IMAGE_TRANSITION_PENDING",
      fault: "system",
      params: { reason: "transition-pending" },
    });
    expect(sent).toEqual(["/_server/data/ref-a"]);
    runtime.retire();
  });
});
