// @vitest-environment jsdom
import { installedEcosystem } from "./fixtures/installed-ecosystem";
/**
 * The catalog toast from interpreted program source.
 *
 * Production program client mount (`mountProgramClient`) over the real catalog toast and
 * `ConfirmedAction` modules as the `karst/catalog` ecosystem namespace, which the served ecosystem
 * bundle supplies as `export * from "karst/catalog"`. The program is normalized with the
 * accepted-source `karst/catalog` membership program admission uses.
 *
 * Proves: interpreted code calls `showToast` and `showToastPromise` (around a `"use server"` cell,
 * with interpreted success/error renderers returning text or JSX) and `ConfirmedAction`'s `onDone`,
 * and the toasts show; a non-entry child component reaches the same toaster. The mount renders the
 * namespace's `<Toaster />` beside each program (TEMPLATES 1.6), so a program without one shows its
 * toasts. The toast store is one module singleton of the catalog namespace, and only the first
 * mounted `<Toaster />` renders a region, so every toast shows once; disposing the mount whose
 * Toaster renders hands the region to a remaining one.
 *
 * Not proved here: assembly's client-package admission, the built ecosystem bundle, and Chrome
 * rendering. The toast store is module state and survives a test; each case closes its toasts.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  ProgramClientCrossHostCall,
  ProgramClientImagePort,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import { asReleaseImageId } from "@karst/atlas";

import * as confirmedAction from "../../../catalog/src/solid/composite/confirmed-action";
import * as toast from "../../../catalog/src/solid/ui/toast";
import * as callout from "../../../catalog/src/solid/ui/callout";
import * as loadingState from "../../../catalog/src/solid/composite/loading-state";
import { installCatalogDomShims } from "../../../catalog/test/solid-harness";
import { acceptedSourceAuthorImportableMembership } from "../../../authoring/src/accepted-source-membership";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_ECOSYSTEM_ID,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"6".repeat(32)}`);
/** The served library module: `@solidjs/web` and `solid-js` star-exported together. */
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;
/** The `karst/catalog` members these programs import, as the ecosystem namespace exposes them. */
const CATALOG = Object.freeze({
  ...toast,
  ...loadingState,
  ...callout,
  ...confirmedAction,
}) as unknown as Readonly<Record<string, unknown>>;

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => {
  restoreDom?.();
});

const stores: ClientExecutionContext[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const store of stores.splice(0)) store.dispose();
  flush();
  document.body.replaceChildren();
});

function imagePort(store: ClientExecutionContext): ProgramClientImagePort {
  const installed: ProgramClientInstalledImage = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
    ecosystem: installedEcosystem(
      { "karst/catalog": PROGRAM_CLIENT_ECOSYSTEM_ID },
      { "karst/catalog": CATALOG },
    ),
  };
  return {
    current: () => installed,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
}

async function mount(
  store: ClientExecutionContext,
  path: string,
  source: string,
  failures: ClientInterpreterFailure[],
  dispatch?: (call: ProgramClientCrossHostCall) => Promise<unknown>,
) {
  const host = document.body.appendChild(document.createElement("section"));
  const { bytes } = await programClientSuccessorFor({
    app: {},
    programPath: path,
    program: source,
    image: IMAGE,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  });
  const result = await mountProgramClient(bytes, {
    image: imagePort(store),
    container: host,
    ...(dispatch === undefined ? {} : { dispatch: { dispatch } }),
    onFailure: (failure) => {
      failures.push(failure);
    },
  });
  if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
  cleanups.push(() => result.mount.dispose());
  return Object.assign(host, { dispose: () => result.mount.dispose() });
}

function installApp(): ClientExecutionContext {
  const store = installClientExecution();
  stores.push(store);
  return store;
}

/** Text of each visible toast, per toaster region. */
const regions = (): string[][] =>
  [...document.querySelectorAll("[role=region]")].map((region) =>
    [...region.querySelectorAll("li")].map((item) => item.textContent ?? ""),
  );

const shown = (): string[] => regions().flat();

async function until(check: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    check();
  });
}

async function press(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy();
  (element as HTMLElement).click();
  flush();
  await Promise.resolve();
}

const button = (root: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );

/** Close one toast whose text contains `text` with its close button. */
async function closeToast(text: string): Promise<void> {
  const count = (): number => shown().filter((entry) => entry.includes(text)).length;
  const before = count();
  const item = [...document.querySelectorAll("[role=region] li")].find((candidate) =>
    candidate.textContent?.includes(text),
  );
  await press(item?.querySelector("button"));
  await until(() => expect(count()).toBe(before - 1));
}

const ACTIONS = `import { ConfirmedAction, Toaster, showToast, showToastPromise } from "karst/catalog";

async function save(n: number) { "use server"; return n + 1; }

function Child() {
  const notify = () => showToast({ title: "From child", description: <b class="child">bold</b> });
  return <button onClick={() => notify()}>child</button>;
}

export default function Main() {
  const saveOk = () => showToastPromise(() => save(1), {
    loading: "Saving...",
    success: (value) => <span class="ok">{"Saved " + value}</span>,
    error: (error) => "Failed: " + String(error),
  });
  const saveBad = () => showToastPromise(save(-1), {
    loading: "Saving...",
    success: (value) => "Saved " + value,
    error: (error) => "Failed: " + error.message,
  });
  return (
    <div>
      <button onClick={() => showToast({ title: "Saved", description: "plain toast", variant: "success" })}>plain</button>
      <button onClick={() => saveOk()}>ok</button>
      <button onClick={() => saveBad()}>bad</button>
      <ConfirmedAction label="Archive" confirmation="Archive it?" run={() => save(2)}
        onDone={() => showToast({ title: "Archived", variant: "success" })} />
      <Child />
      <Toaster />
    </div>
  );
}
`;

const NOTIFIER = `import { Toaster, showToast } from "karst/catalog";

export default function Main() {
  return <div><button onClick={() => showToast({ title: "Once" })}>notify</button><Toaster /></div>;
}
`;

/** A program that shows a toast and mounts no Toaster: the host's shows it. */
const HOSTED = `import { showToast } from "karst/catalog";

export default function Main() {
  return <button onClick={() => showToast({ title: "Hosted" })}>notify</button>;
}
`;

describe("catalog toast from interpreted program source", () => {
  it("the mount hosts the Toaster: a program without one shows its toast, and disposal removes it", async () => {
    const store = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const host = await mount(store, "karst-programs/hosted/Main.tsx", HOSTED, failures);
    await until(() => expect(regions()).toEqual([[]]));
    // The host Toaster portals its region into the body; the program's container holds only the program.
    expect(host.querySelector("[role=region]")).toBeNull();

    await press(button(host, "notify"));
    await until(() => expect(regions()).toEqual([["Hosted"]]));
    await closeToast("Hosted");

    host.dispose();
    flush();
    expect(regions()).toEqual([]);
    expect(failures).toEqual([]);
  });

  it("two programs, each mounting a Toaster beside the host's, show each toast once", async () => {
    const store = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const first = await mount(store, "karst-programs/first/Main.tsx", NOTIFIER, failures);
    await mount(store, "karst-programs/second/Main.tsx", NOTIFIER, failures);
    // Four mounted Toasters (two authored, two hosted); only the first renders a region.
    await until(() => expect(regions()).toEqual([[]]));

    await press(button(first, "notify"));
    await until(() => expect(regions()).toEqual([["Once"]]));
    await closeToast("Once");
    expect(regions()).toEqual([[]]);
    expect(failures).toEqual([]);
  });

  it("disposing the mount whose Toaster renders hands the region and its toasts to a remaining mount", async () => {
    const store = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const first = await mount(store, "karst-programs/first/Main.tsx", HOSTED, failures);
    const second = await mount(store, "karst-programs/second/Main.tsx", HOSTED, failures);
    await until(() => expect(regions()).toEqual([[]]));
    const rendering = document.querySelector("[role=region]");

    await press(button(first, "notify"));
    await until(() => expect(regions()).toEqual([["Hosted"]]));
    first.dispose();
    // The second mount's Toaster now renders a region of its own, showing the stored toast.
    await until(() => expect(regions()).toEqual([["Hosted"]]));
    expect(document.querySelector("[role=region]")).not.toBe(rendering);

    await press(button(second, "notify"));
    await until(() => expect(regions()).toEqual([["Hosted", "Hosted"]]));
    await closeToast("Hosted");
    await closeToast("Hosted");
    second.dispose();
    flush();
    expect(regions()).toEqual([]);
    expect(failures).toEqual([]);
  });

  it("renders showToast, showToastPromise around a server call, a child's toast and ConfirmedAction onDone", async () => {
    const store = installApp();
    const failures: ClientInterpreterFailure[] = [];
    const calls: ProgramClientCrossHostCall[] = [];
    const host = await mount(
      store,
      "karst-programs/actions/Main.tsx",
      ACTIONS,
      failures,
      async (call) => {
        calls.push(call);
        const n = call.args[0] as number;
        if (n < 0) throw new Error("negative");
        return n + 1;
      },
    );
    await until(() => expect(regions()).toHaveLength(1));

    await press(button(host, "plain"));
    await until(() => expect(shown()).toEqual(["Savedplain toast"]));

    // A non-entry component of the program; its description is interpreted JSX.
    await press(button(host, "child"));
    await until(() => expect(shown()).toContain("From childbold"));
    expect(document.querySelector("[role=region] b.child")?.textContent).toBe("bold");

    // Pending, then the interpreted success renderer's JSX with the server result.
    await press(button(host, "ok"));
    await until(() =>
      expect(document.querySelector("[role=region] span.ok")?.textContent).toBe("Saved 2"),
    );

    // The region shows at most three toasts; free two places.
    await closeToast("plain toast");
    await closeToast("From child");

    await press(button(host, "bad"));
    await until(() => expect(shown()).toContain("Failed: negative"));

    // ConfirmedAction: its Archive confirm button runs the server call, then onDone reports it.
    await press(button(host, "Archive"));
    await until(() => expect(document.querySelector("[role=alertdialog]")).not.toBeNull());
    await press(button(document.querySelector("[role=alertdialog]")!, "Archive"));
    await until(() => expect(shown()).toContain("Archived"));
    await until(() => expect(document.querySelector("[role=alertdialog]")).toBeNull());

    expect(calls.map((call) => call.args)).toEqual([[1], [-1], [2]]);
    expect(failures).toEqual([]);
  });
});
