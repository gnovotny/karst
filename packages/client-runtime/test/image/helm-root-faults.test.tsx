// @vitest-environment jsdom
// The generated Helm root's boundary against the real revision boot:
// automatic component containment keeps the panel through first and later render failures;
// module initialization failures still reject the candidate and retain last good.
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetErrorHalt } from "@solidjs/signals";
import { createSignal, Errored, flush, type Component } from "solid-js";
import { createInvocationTransportPort } from "@karst/client-runtime";
import { asReleaseImageId, clientModuleUrl, type RevisionManifest } from "@karst/atlas";

import { createConversationsChannel, setHelmPageChannel } from "../../../chat/src/binding";
import { createHelmRoot } from "../../../helm/src/panel";
import {
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
} from "../../src/image-shared/module-execution";
import { bootClientRevision, resetBootState, type ClientBootPorts } from "../../src/image/boot";
import { currentClient, type ClientModuleExecutionContext } from "../../src/image/install";
import { clearSiteTables } from "../../src/image/sites";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";

const hash = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const ROOT = "helm-faults#host-helm-root";
const APP = "app/main.tsx#App";

type Report = Parameters<ClientBootPorts["report"]>[0];

function manifest(image: string, cold: string): RevisionManifest {
  const imageId = asReleaseImageId(hash(image));
  return {
    imageId,
    compilerExecutionId: imageId,
    projectId: PROJECT_ID,
    library: [{ url: clientModuleUrl(hash("a")), hash: hash("a") }],
    cold: { url: clientModuleUrl(hash(cold)), hash: hash(cold) },
    entry: ROOT,
    ecosystemTouched: [],
  };
}

/** The generated initializer's shape: the authored App wrapped by `createHelmRoot`. */
function rootedEntry(App: () => unknown) {
  return (client: ClientModuleExecutionContext) => {
    client._$define(APP, App);
    client._$define(
      ROOT,
      createHelmRoot(
        client._$ref(APP) as never,
        client[GENERATED_ROOT_FAULT_PORT],
        client[GENERATED_ROOT_CLIENT_ONLY],
      ),
    );
  };
}

function ports(m: RevisionManifest, entry: ReturnType<typeof rootedEntry>) {
  const reports: Report[] = [];
  const mount = document.createElement("div");
  const main = document.createElement("main");
  main.setAttribute("data-project-application", "");
  // The shell marks the release that runs in its container.
  main.setAttribute("data-project-version", "v1");
  main.append(mount);
  document.body.append(main);
  const modules: Record<string, unknown> = {
    [m.library[0]!.url]: {},
    [m.cold.url]: { default: entry },
  };
  const value: ClientBootPorts = {
    moduleBroker: Object.freeze({
      importServed: async (ref: { readonly url: string }) => modules[ref.url],
      importAuthored: async () => {
        throw new Error("no authored import table");
      },
    }) as unknown as ClientBootPorts["moduleBroker"],
    mount,
    report: (report) => void reports.push(report),
    invocation: createInvocationTransportPort(async () => {
      throw new Error("no invocation");
    }),
  };
  return { ports: value, reports, mount };
}

function panel(): Element | null {
  return document.querySelector("[data-helm] [data-helm-panel]");
}

/** The embedded panel renders in the task after the application's first paint. */
async function painted(): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  flush();
}

beforeEach(() => {
  setHelmPageChannel(
    createConversationsChannel({
      fetch: () => new Promise<Response>(() => undefined),
      clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
    }),
  );
});

afterEach(() => {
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
  setHelmPageChannel(undefined);
  document.body.replaceChildren();
});

describe("generated Helm root under the revision boot", () => {
  it("contains a candidate component's first render failure and keeps the panel", async () => {
    const good = manifest("1", "b");
    const predecessor = ports(
      good,
      rootedEntry(() => "last good"),
    );
    await bootClientRevision(good, predecessor.ports);
    expect(predecessor.mount.textContent).toBe("last good");
    expect(predecessor.reports).toEqual([]);

    const broken = manifest("2", "c");
    const candidate = ports(
      broken,
      rootedEntry(() => {
        throw new Error("entry exploded");
      }),
    );
    const prepared = await bootClientRevision.prepareCold(broken, candidate.ports);
    expect(() => prepared.reveal()).not.toThrow();

    expect(candidate.reports).toEqual([
      expect.objectContaining({
        code: "KST_UNCAUGHT_REACTIVE_ERROR",
        fault: "user",
        repairId: "fix-node-body",
        params: expect.objectContaining({ slot: APP }),
      }),
    ]);
    expect(candidate.mount.querySelector(`[data-component-error="${APP}"]`)).not.toBeNull();
    expect(candidate.mount.querySelector("[data-project-failure]")).toBeNull();
    await painted();
    expect(panel()).not.toBeNull();
  });

  it("hands a child component's render failure to an authored Errored, not to the Helm root, and reports it as the child's", async () => {
    const m = manifest("1", "b");
    const CHILD = "app/main.tsx#Child";
    const booted = ports(m, (client) => {
      client._$define(CHILD, () => {
        throw new Error("child exploded");
      });
      const Child = client._$ref(CHILD) as Component;
      rootedEntry(() => (
        <Errored fallback={<p id="authored">caught</p>}>
          <Child />
        </Errored>
      ))(client);
    });
    await bootClientRevision(m, booted.ports);
    expect(booted.mount.querySelector("#authored")).not.toBeNull();
    expect(booted.mount.querySelector("[data-component-error]")).toBeNull();
    expect(booted.mount.querySelector("[data-project-failure]")).toBeNull();
    expect(booted.reports).toEqual([
      expect.objectContaining({
        code: "KST_UNCAUGHT_REACTIVE_ERROR",
        params: expect.objectContaining({ slot: CHILD }),
        contained: true,
      }),
    ]);
  });

  it.each(["initializer", "component scope read"])(
    "rejects a module initialization failure at %s and keeps the last good release",
    async (origin) => {
      const good = manifest("1", "b");
      const predecessor = ports(
        good,
        rootedEntry(() => "last good"),
      );
      await bootClientRevision(good, predecessor.ports);
      const broken = manifest("2", "c");
      const fail = () => {
        throw new Error("module exploded");
      };
      const candidate = ports(
        broken,
        origin === "initializer"
          ? fail
          : (client) => {
              const scope = "app/data.ts#<module-scope>";
              client._$define(scope, fail);
              rootedEntry(() => (client._$ref(scope)({}) as () => unknown)())(client);
            },
      );
      const prepared = await bootClientRevision.prepareCold(broken, candidate.ports);
      expect(() => prepared.reveal()).toThrow("module exploded");
      expect(candidate.mount.querySelector("[data-component-error]")).toBeNull();
      expect(predecessor.mount.textContent).toBe("last good");
      await painted();
      expect(panel()).not.toBeNull();
    },
  );

  it("contains a render throw after the mount settled, keeps the panel, and reports it once", async () => {
    const [broken, setBroken] = createSignal(false);
    const m = manifest("1", "b");
    const booted = ports(
      m,
      rootedEntry(() => (
        <p>
          {(() => {
            if (broken()) throw new Error("project exploded");
            return "healthy";
          })()}
        </p>
      )),
    );
    await bootClientRevision(m, booted.ports);
    expect(booted.mount.textContent).toBe("healthy");
    expect(booted.reports).toEqual([]);

    setBroken(true);
    flush();
    const failure = booted.mount.querySelector(`[data-component-error="${APP}"]`);
    expect(failure?.textContent).toBe("This section could not render.");
    await painted();
    expect(panel()?.isConnected).toBe(true);
    const reported = booted.reports.filter(
      (report) => report.code === "KST_UNCAUGHT_REACTIVE_ERROR",
    );
    expect(reported).toHaveLength(1);
    expect(booted.reports).toHaveLength(1);
    expect(reported[0]!.params).toEqual(expect.objectContaining({ line: expect.any(String) }));
  });
});
