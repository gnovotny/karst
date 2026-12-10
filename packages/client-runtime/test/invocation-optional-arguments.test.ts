import { describe, expect, it } from "vitest";
import {
  decodeTransportTupleJson,
  TRANSPORT_CODEC_HEADER,
  type ServerCallableContract,
} from "@karst/server-operation";
import { createMemoryOperationHost } from "../../server-operation/src/host";
import { mintServerFunctionRef } from "../../server-operation/src/host-surface";
import { callableIdentityKey } from "../../server-operation/src/identity";
import { createHttpInvocationTransport } from "../src/invocation-transport";
import { SubmissionLedger } from "../src/submission-ledger";

const contract: ServerCallableContract = {
  callableId: "saveProject",
  version: "1",
  meaning: "save project",
  args: { elements: [{ kind: "string" }, { kind: "string" }], optionalFrom: 1 },
  result: { kind: "canonical" },
  effects: { direct: [], transitive: [] },
  authorization: { narrowing: [] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "test" },
};

function submission(args: readonly unknown[]) {
  return new SubmissionLedger().create({
    ownerId: "App",
    occurrenceId: "save",
    actionId: "save",
    instanceKey: { chain: ["App"] },
    decoderPin: "v1",
    args,
  });
}

describe("optional server arguments at the native client boundary", () => {
  it("preserves supplied length from client ledger through HTTP and durable host execution", async () => {
    const key = callableIdentityKey(contract);
    const host = createMemoryOperationHost({
      catalog: new Map([[key, contract]]),
      domainOps: new Map([
        [
          key,
          (args) => ({
            length: args.length,
            hasSecond: Object.hasOwn(args, 1),
            undefinedSecond: args[1] === undefined,
          }),
        ],
      ]),
    });
    const ref = mintServerFunctionRef({
      callableId: contract.callableId,
      version: contract.version,
    });
    const requests: { method: string; codec: string | null; length: number }[] = [];
    const port = createHttpInvocationTransport({
      fetch: async (url, init) => {
        const headers = new Headers(init.headers);
        const method = init.method!;
        const body =
          method === "GET"
            ? new URL(String(url), "http://localhost").searchParams.get("args")!
            : (init.body as string);
        const decoded = decodeTransportTupleJson(body, headers.get(TRANSPORT_CODEC_HEADER));
        if (!decoded.ok || !Array.isArray(decoded.value)) {
          throw Error("fixture native tuple decode failed");
        }
        requests.push({
          method,
          codec: headers.get(TRANSPORT_CODEC_HEADER),
          length: decoded.value.length,
        });
        const accepted = await host.acceptRun(ref, decoded.value);
        if (!accepted.ok) return new Response(JSON.stringify(accepted), { status: 400 });
        const driven = await host.execution.driveToTerminal(accepted.invocationId);
        if (!driven.ok || driven.outcome.kind !== "succeeded") {
          throw Error("fixture durable execution failed");
        }
        return new Response(JSON.stringify(driven.outcome.result), {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": accepted.invocationId,
          },
        });
      },
    });
    for (const transport of ["operation", "query"] as const) {
      for (const args of [["name"], ["name", undefined]]) {
        const retained = submission(args);
        expect(retained.accepted).toBe(true);
        if (!retained.accepted) throw Error("expected optional client preflight");
        expect(retained.transportInput).toEqual(args);
        const accepted = await port.acceptServerReference!({
          serverReferenceId: "native-save",
          transport,
          args: retained.transportInput,
          signal: new AbortController().signal,
        });
        expect(accepted.ok).toBe(true);
        if (!accepted.ok) throw Error("expected optional HTTP acceptance");
        await expect(accepted.settlement).resolves.toMatchObject({
          status: "succeeded",
          result: {
            length: args.length,
            hasSecond: args.length === 2,
            undefinedSecond: true,
          },
        });
      }
    }
    expect(requests).toEqual([
      { method: "POST", codec: null, length: 1 },
      { method: "POST", codec: "canonical-v1", length: 2 },
      { method: "GET", codec: null, length: 1 },
      { method: "GET", codec: "canonical-v1", length: 2 },
    ]);
  });

  it("preserves explicit undefined record fields in client preflight", () => {
    const args = ["name", { id: undefined }];
    const result = submission(args);
    expect(result.accepted).toBe(true);
    if (!result.accepted) throw Error("expected optional-record client preflight");
    expect(result.transportInput).toEqual(args);
    expect(result.transportInput[1]).toHaveProperty("id", undefined);
    expect(submission(["name", {}]).accepted).toBe(true);
  });

  it("keeps undefined array slots refused by client preflight", () => {
    const result = submission(["name", [undefined]]);
    expect(result).toMatchObject({
      accepted: false,
      diagnostic: {
        code: "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE",
        params: { argumentIndex: 1, reason: "unsupported-value" },
      },
    });
  });
});
