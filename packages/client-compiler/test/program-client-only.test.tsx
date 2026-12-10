// @vitest-environment jsdom
//
// The program mount renders client-only after
// hydration. One page source (`fixtures/program-page.tsx`) is rendered by Solid's server
// build, then hydrated here through the runtime's own hydration session, with a fake installed
// `ProgramHost` (`fixtures/program-ssr.ts`).
//
// ORDER MATTERS: the host slot and the document's single hydration are module state (a second
// module graph would trip the single-reactive-instance guard), so the no-host case runs before
// the host is installed, only one case hydrates, and the Frame-claim case runs after it (Solid's
// document hydration has ended). Failed and thrown hydrations have files of their own.
import { createRoot, createSignal, flush } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { hydrate, insert, render } from "@solidjs/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import { documentHydrationPending } from "../../client-runtime/src/image/document-hydration";
import { openHydrationSession } from "../../client-runtime/src/image/hydration";
import { Program } from "../../client-runtime/src/image/program";
import type { ProgramMountStatus } from "../../client-runtime/src/image/program-host";
import { App, statuses as pageStatuses, Theme } from "./fixtures/program-page";
import {
  installFakeHost,
  RENDER_ID,
  serverRenderedRoot,
  THROWING_PROGRAM,
} from "./fixtures/program-ssr";

let mounts: ReturnType<typeof installFakeHost> = [];

afterEach(() => {
  document.body.innerHTML = "";
});

describe("Program mount: client-only after hydration", () => {
  test("with no host installed the mount shows a coded stopped state, not a blank", () => {
    const root = document.body.appendChild(document.createElement("div"));
    const statuses: ProgramMountStatus[] = [];
    const dispose = render(
      () => <Program id="prog-x" onStatus={(status) => statuses.push(status)} />,
      root,
    );
    flush();
    const notice = root.querySelector("[data-program-stopped]");
    expect(notice?.getAttribute("data-program-stopped")).toBe("KST_PROGRAM_CLIENT_RENDER_REFUSED");
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.textContent).toContain("KST_PROGRAM_CLIENT_RENDER_REFUSED");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.phase).toBe("stopped");
    expect(statuses[0]!.error?.[0]?.repair).toEqual({
      id: "report-system-fault",
      params: { reason: "host-missing", detail: "prog-x" },
    });
    dispose();
  });

  test("an SSR page with an embedded mount hydrates without a mismatch, then shows the program", async () => {
    mounts = installFakeHost();
    const { root, html } = await serverRenderedRoot();
    // The server renders the placeholder only: no container, no program.
    expect(html).toContain("Loading program");
    expect(html).not.toContain("data-program-mount");
    const serverPlaceholder = root.querySelector("p.placeholder");
    const serverHeading = root.querySelector("h1");
    expect(serverPlaceholder).not.toBeNull();

    const session = openHydrationSession({
      renderId: RENDER_ID,
      clientOnlySlots: [],
      derivedRegions: [],
    });
    const dispose = session.hydrate((options) => hydrate(() => <App />, root, options));

    // Hydrating: the client rendered the identical placeholder and claimed the server's nodes.
    expect(documentHydrationPending()).toBeDefined();
    expect(root.querySelector("p.placeholder")).toBe(serverPlaceholder);
    expect(root.querySelector("h1")).toBe(serverHeading);
    expect(root.querySelector("[data-program-mount]")).toBeNull();
    expect(mounts).toHaveLength(0);
    expect(await session.rootOutcome).toEqual({ ok: true });

    // Native hydration ended with every server node claimed and no client node cloned.
    expect((await session.outcome).ok).toBe(true);
    expect(documentHydrationPending()).toBeUndefined();
    await vi.waitFor(() => {
      flush();
      expect(root.querySelector("span.program")?.textContent).toBe(
        "program prog-1 hello page-theme",
      );
    });
    expect(root.querySelector("p.placeholder")).toBeNull();
    expect(root.querySelector("h1")).toBe(serverHeading);
    expect(root.querySelector("footer")?.textContent).toBe("end");
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.request.programId).toBe("prog-1");
    expect(pageStatuses.map((status) => status.phase)).toEqual(["running"]);

    dispose();
    flush();
    expect(mounts[0]!.disposed).toBe(true);
  });

  test("created during a later Frame claim, the mount waits for that claim to end", async () => {
    mounts.length = 0;
    const root = document.body.appendChild(document.createElement("div"));
    let dispose!: () => void;
    let view: unknown;
    // What `@solidjs/web/frames` `claimRender` does around a Frame's render.
    sharedConfig.hydrating = true;
    try {
      createRoot(
        (done) => {
          dispose = done;
          view = <Program id="prog-frame" fallback="waiting" />;
        },
        { id: "fr" },
      );
    } finally {
      sharedConfig.hydrating = false;
    }
    createRoot(() => insert(root, view));
    flush();
    expect(mounts).toHaveLength(0);
    expect(root.textContent).toBe("waiting");
    await vi.waitFor(() => {
      flush();
      expect(root.querySelector("span.program")?.textContent).toBe(
        "program prog-frame undefined default-theme",
      );
    });
    expect(mounts).toHaveLength(1);
    dispose();
  });

  test("a CSR mount renders on mount, remounts on id change only, and forwards props live", () => {
    mounts.length = 0;
    const [program, setProgram] = createSignal({ id: "prog-a", label: "one" });
    const root = document.body.appendChild(document.createElement("div"));
    const statuses: ProgramMountStatus[] = [];
    const dispose = render(
      () => (
        <Theme value="csr-theme">
          <Program
            id={program().id}
            props={{ label: program().label }}
            fallback={<p class="placeholder">Loading</p>}
            onStatus={(status) => statuses.push(status)}
          />
        </Theme>
      ),
      root,
    );
    flush();
    expect(root.querySelector("p.placeholder")).toBeNull();
    expect(root.querySelector("span.program")?.textContent).toBe("program prog-a one csr-theme");
    expect(statuses.map((status) => status.settledHead)).toEqual(["prog-a@1"]);

    // The `id` getter re-runs (same object signal) but its value is unchanged: no remount.
    setProgram({ id: "prog-a", label: "two" });
    flush();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.disposed).toBe(false);
    expect(root.querySelector("span.program")?.textContent).toBe("program prog-a two csr-theme");

    setProgram({ id: "prog-b", label: "two" });
    flush();
    expect(mounts).toHaveLength(2);
    expect(mounts[0]!.disposed).toBe(true);
    expect(root.querySelectorAll("span.program")).toHaveLength(1);
    expect(root.querySelector("span.program")?.textContent).toBe("program prog-b two csr-theme");
    expect(statuses.map((status) => status.settledHead)).toEqual(["prog-a@1", "prog-b@1"]);

    dispose();
    flush();
    expect(mounts[1]!.disposed).toBe(true);
  });

  test("a host that throws at mount stops that mount only, with a coded notice", () => {
    mounts.length = 0;
    const root = document.body.appendChild(document.createElement("div"));
    const statuses: ProgramMountStatus[] = [];
    const dispose = render(
      () => (
        <>
          <Program id={THROWING_PROGRAM} onStatus={(status) => statuses.push(status)} />
          <Program id="prog-ok" />
        </>
      ),
      root,
    );
    flush();
    expect(root.querySelector("[data-program-stopped]")?.getAttribute("data-program-stopped")).toBe(
      "KST_PROGRAM_CLIENT_RENDER_REFUSED",
    );
    expect(statuses.map((status) => status.phase)).toEqual(["stopped"]);
    expect(statuses[0]!.error?.[0]?.repair).toEqual({
      id: "report-system-fault",
      params: { reason: "system-abort", detail: "TypeError: host exploded" },
    });
    expect(root.querySelector("span.program")?.textContent).toBe(
      "program prog-ok undefined default-theme",
    );
    dispose();
  });
});
