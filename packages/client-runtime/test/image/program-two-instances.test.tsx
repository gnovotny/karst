// @vitest-environment jsdom
//
// Two mounts of one program, written by application code through the
// real `karst/programs` specifier, with the page's provider set to the served library's
// `Program` and a host that mounts the production program client runtime
// (`mountProgramClient`) under the owner of each mount position.
//
// Proves: each instance keeps its own `createSignal` state (component and program-module level);
// an application-exported store and the surrounding context provider are the same live instances
// for both mounts and for application UI; disposing one mount leaves the store, the other
// mount and the application running.
//
// The host slot is module state of the runtime: this file installs it once and is its only user.
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createRoot, createSignal, flush, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterAll, describe, expect, it, vi } from "vitest";

import type {
  ProgramClientImagePort,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  mountProgramClient,
  type ProgramClientMount,
} from "@karst/client-runtime/program-client-mount";
import { asReleaseImageId, type SlotId } from "@karst/atlas";

import { Program as SpecifiedProgram } from "../../src/programs/index";
import { moduleScopeBindingName, moduleScopeSlot } from "../../src/image-shared/module-scope-slot";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import { Program as LibraryProgram } from "../../src/image/program";
import {
  installProgramHost,
  type ProgramHost,
  type ProgramMountStatus,
} from "../../src/image/program-host";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import {
  PROGRAM_CLIENT_LIBRARY_ID,
  programClientSuccessorFor,
} from "./fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"7".repeat(32)}`);
const MAIN = "karst-programs/counter/Main.tsx";
const PROVIDER = Symbol.for("karst.programs.provider.v7");
/** The served library module: `@solidjs/web` and `solid-js` star-exported together. */
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/store.ts": `import { createContext, createSignal } from "solid-js";
export const ThemeContext = createContext("light");
export const [count, setCount] = createSignal(0);
`,
});

/** Component-local and program-module-level signals, the application store, and the page's context. */
const COUNTER = `import { createSignal, useContext } from "solid-js";
import { ThemeContext, count, setCount } from "../../src/store";

const [clicks, setClicks] = createSignal(0);

export default function Counter() {
  const [local, setLocal] = createSignal(0);
  const theme = useContext(ThemeContext);
  return (
    <div>
      <button class="local" onClick={() => { setLocal(local() + 1); setClicks(clicks() + 1); }}>local</button>
      <button class="shared" onClick={() => setCount(count() + 1)}>shared</button>
      <span class="local">{local()}</span>
      <span class="clicks">{clicks()}</span>
      <span class="shared">{count()}</span>
      <span class="theme">{theme}</span>
    </div>
  );
}
`;

const RUNNING: ProgramMountStatus = Object.freeze({
  phase: "running",
  settledHead: null,
  compatibility: "eligible",
  runningRevision: null,
  streaming: false,
  error: null,
  resetSignals: Object.freeze([]),
});
const STARTING: ProgramMountStatus = Object.freeze({
  ...RUNNING,
  phase: "starting",
  compatibility: null,
});

/** The application's live store, laid out as the compiler lays out `src/store.ts`. */
function installApp() {
  const store = installClientExecution();
  const [count, setCount] = createRoot(() => createSignal(0));
  const ThemeContext = solid.createContext("light");
  const record: Record<string, unknown> = {};
  const key = (name: string) => moduleScopeBindingName("src/store.ts", name);
  record[key("ThemeContext")] = ThemeContext;
  record[key("count")] = count;
  record[key("setCount")] = setCount;
  store._$define(moduleScopeSlot("src/store.ts") as SlotId, () => record);
  return { store, count, setCount, ThemeContext };
}

function imagePort(store: ClientExecutionContext): ProgramClientImagePort {
  const installed: ProgramClientInstalledImage = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
  };
  return {
    current: () => installed,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
}

/**
 * A page host standing in for the browser shell's lifecycle controller: one production program
 * client mount per request, under the request's owner, in the request's container.
 */
function programHost(image: ProgramClientImagePort, bytes: Uint8Array) {
  const mounts: Array<{
    programId: string;
    mount: ProgramClientMount | undefined;
    disposed: boolean;
  }> = [];
  const host: ProgramHost = {
    mount(request) {
      const row = {
        programId: request.programId!,
        mount: undefined as ProgramClientMount | undefined,
        disposed: false,
      };
      mounts.push(row);
      let status = STARTING;
      const listeners = new Set<(next: ProgramMountStatus) => void>();
      void mountProgramClient(bytes, {
        image,
        container: request.container,
        owner: request.owner,
        ...(request.entryId === undefined ? {} : { entryId: request.entryId }),
        onFailure: (failure) => {
          throw new Error(`mount stopped: ${JSON.stringify(failure.diagnostic)}`);
        },
      }).then((result) => {
        if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
        if (row.disposed) {
          result.mount.dispose();
          return;
        }
        row.mount = result.mount;
        status = Object.freeze({ ...RUNNING, runningRevision: result.mount.programRevisionId });
        for (const listener of [...listeners]) listener(status);
      });
      return {
        status: () => status,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        dispose() {
          row.disposed = true;
          row.mount?.dispose();
        },
      };
    },
  };
  return { host, mounts };
}

const text = (root: Element, selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((element) => element.textContent ?? "");

const click = (element: Element | null | undefined): void => {
  (element as HTMLButtonElement).click();
  flush();
};

afterAll(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[PROVIDER];
  document.body.replaceChildren();
});

describe("karst/programs: two mounts of one program", () => {
  it("keep independent local state and share the application's store and context; one disposes alone", async () => {
    const app = installApp();
    const bytes = (
      await programClientSuccessorFor({
        app: APP,
        programPath: MAIN,
        program: COUNTER,
        image: IMAGE,
      })
    ).bytes;
    const { host, mounts } = programHost(imagePort(app.store), bytes);
    installProgramHost(host);
    // What the browser shell installs in the library step before the application boots.
    (globalThis as Record<PropertyKey, unknown>)[PROVIDER] = Object.freeze({
      revision: 7,
      generate: async () => {
        throw new Error("not in this test");
      },
      status: async () => {
        throw new Error("not in this test");
      },
      cancel: async () => {
        throw new Error("not in this test");
      },
      repair: async () => {
        throw new Error("not in this test");
      },
      Program: LibraryProgram,
    });

    const [showFirst, setShowFirst] = createSignal(true);
    const statuses: string[][] = [[], []];
    const root = document.body.appendChild(document.createElement("div"));
    const Theme = app.ThemeContext as unknown as (props: {
      value: string;
      children?: unknown;
    }) => solid.Element;
    const dispose = render(
      () => (
        <Theme value="dark">
          <p id="app-count">{app.count()}</p>
          <Show when={showFirst()}>
            <section id="first">
              <SpecifiedProgram
                id="counter"
                onStatus={(status) => statuses[0]!.push(status.phase)}
              />
            </section>
          </Show>
          <section id="second">
            <SpecifiedProgram id="counter" onStatus={(status) => statuses[1]!.push(status.phase)} />
          </section>
        </Theme>
      ),
      root,
    );
    try {
      await vi.waitFor(() => {
        flush();
        expect(root.querySelectorAll("span.local")).toHaveLength(2);
      });
      const first = root.querySelector("#first")!;
      const second = root.querySelector("#second")!;
      expect(mounts.map((row) => row.programId)).toEqual(["counter", "counter"]);
      expect(statuses).toEqual([
        ["starting", "running"],
        ["starting", "running"],
      ]);
      // The surrounding provider reaches both programs through their mount positions' owner.
      expect(text(root, "span.theme")).toEqual(["dark", "dark"]);

      // Independent instance state: component-local and program-module-level signals.
      click(first.querySelector("button.local"));
      click(first.querySelector("button.local"));
      expect(text(first, "span.local")).toEqual(["2"]);
      expect(text(first, "span.clicks")).toEqual(["2"]);
      expect(text(second, "span.local")).toEqual(["0"]);
      expect(text(second, "span.clicks")).toEqual(["0"]);

      // One application store: a write from either mount reaches both and the application UI.
      click(second.querySelector("button.shared"));
      expect(app.count()).toBe(1);
      expect(text(root, "span.shared")).toEqual(["1", "1"]);
      expect(root.querySelector("#app-count")!.textContent).toBe("1");
      click(first.querySelector("button.shared"));
      expect(text(root, "span.shared")).toEqual(["2", "2"]);
      expect(root.querySelector("#app-count")!.textContent).toBe("2");

      // Disposing the first mount leaves the store, the second mount and the application live.
      setShowFirst(false);
      flush();
      expect(mounts[0]!.disposed).toBe(true);
      expect(mounts[1]!.disposed).toBe(false);
      expect(root.querySelector("#first")).toBeNull();
      app.setCount(5);
      flush();
      expect(text(root, "span.shared")).toEqual(["5"]);
      expect(root.querySelector("#app-count")!.textContent).toBe("5");
      click(second.querySelector("button.shared"));
      expect(app.count()).toBe(6);
      expect(text(second, "span.local")).toEqual(["0"]);
      expect(text(root, "span.theme")).toEqual(["dark"]);
    } finally {
      dispose();
      flush();
    }
    expect(mounts.every((row) => row.disposed)).toBe(true);
  });
});
