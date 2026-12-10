// @vitest-environment jsdom
// The running application stopped after its mount settled (an interpreted instance stop): its root
// unmounted and the page shows nothing. The client publishes the stop's diagnostic, then hands the
// stop and its fault to the boot's `stopped` port; the shell reloads the page for a system fault.
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { afterEach, describe, expect, it } from "vitest";
import { resetErrorHalt } from "@solidjs/signals";
import { flush } from "solid-js";
import { createInvocationTransportPort } from "@karst/client-runtime";
import { asReleaseImageId, clientModuleUrl, type RevisionManifest } from "@karst/atlas";
import { bootClientRevision, resetBootState, type ClientBootPorts } from "../../src/image/boot";
import {
  publishClientStop,
  setClientDiagnosticSink,
  setClientStopSink,
} from "../../src/image/faults";
import {
  currentClient,
  installClientExecution,
  type ClientModuleExecutionContext,
} from "../../src/image/install";
import { clearSiteTables } from "../../src/image/sites";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clientInterpreterRenderDiagnostic } from "../../src/shared-client-adapter";

const hash = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const APP = "app/main.tsx#App";

afterEach(() => {
  setClientDiagnosticSink(undefined);
  setClientStopSink(undefined);
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  flush();
  document.body.replaceChildren();
});

describe("an application stop after render", () => {
  it("publishes the stop's diagnostic, then the stop with its fault", () => {
    const seen: string[] = [];
    setClientDiagnosticSink((diagnostic) => seen.push(`diagnostic ${diagnostic.code}`));
    setClientStopSink((fault) => seen.push(`stopped ${fault}`));
    const store = installClientExecution()._$clientStore!;
    store.onStopped!(
      clientInterpreterRenderDiagnostic(
        "system-abort",
        "KST_INTERPRETER_EVALUATION_INVALID: closure has no module evaluator",
      ),
    );
    store.onStopped!({
      code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
      fault: "user",
      reason: "uncaught-error",
      repair: {
        id: "resubmit-program",
        params: {
          reason: "uncaught-error",
          activationId: "a",
          programRevisionId: "r",
          causeCode: null,
        },
      },
    });
    expect(seen).toEqual([
      "diagnostic KST_PROGRAM_CLIENT_RENDER_REFUSED",
      "stopped system",
      "diagnostic KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
      "stopped user",
    ]);
  });

  it("reaches the boot's port only once its mount settled, until the boot is disposed", async () => {
    const imageId = asReleaseImageId(hash("1"));
    const m: RevisionManifest = {
      imageId,
      compilerExecutionId: imageId,
      projectId: `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      library: [{ url: clientModuleUrl(hash("a")), hash: hash("a") }],
      cold: { url: clientModuleUrl(hash("b")), hash: hash("b") },
      entry: APP,
      ecosystemTouched: [],
    };
    const stops: string[] = [];
    const mount = document.createElement("div");
    document.body.append(mount);
    // A stop during the first render: the boot's own failure reports it; the page is not reloaded.
    const entry = (client: ClientModuleExecutionContext) => {
      client._$define(APP, () => {
        publishClientStop("system");
        return "rendered";
      });
    };
    const modules: Record<string, unknown> = {
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: entry },
    };
    const ports: ClientBootPorts = {
      moduleBroker: Object.freeze({
        importServed: async (ref: { readonly url: string }) => modules[ref.url],
        importAuthored: async () => {
          throw new Error("no authored import table");
        },
      }) as unknown as ClientBootPorts["moduleBroker"],
      mount,
      report: () => undefined,
      stopped: (fault) => void stops.push(fault),
      invocation: createInvocationTransportPort(async () => {
        throw new Error("no invocation");
      }),
    };
    const booted = await bootClientRevision(m, ports);
    expect(mount.textContent).toBe("rendered");
    expect(stops).toEqual([]);
    publishClientStop("user");
    expect(stops).toEqual(["user"]);
    booted.dispose?.();
    publishClientStop("system");
    expect(stops).toEqual(["user"]);
  });
});
