import { describe, expect, test, vi } from "vitest";

import {
  createLibrarySwapsV1,
  librarySwapAdoptionV1,
  librarySwapRefusedV1,
  type LibrarySwapChangesV1,
  type LibrarySwapPortsV1,
} from "../src/library-swap.js";

interface Candidate {
  readonly overlayRoot: string;
}

function ports(overrides: Partial<LibrarySwapPortsV1<Candidate>> = {}) {
  let view: "latest" | "historical" = "latest";
  const listeners = new Set<() => void>();
  const changes: LibrarySwapChangesV1 = { libraries: ["helm"], authority: true, shell: true };
  const deliver = vi.fn(async () => undefined);
  const settled = vi.fn();
  const base: LibrarySwapPortsV1<Candidate> = {
    waiting: async () => view === "historical",
    subscribeWaiting: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prepare: async (input) => ({ overlayRoot: input.overlayRoot }),
    changes: async () => changes,
    admit: vi.fn(async () => ({
      kind: "accepted" as const,
      acceptedRevisionId: "apr2_b3:a",
      deliver,
    })),
    replaceShell: vi.fn(),
    release: vi.fn(async () => undefined),
    servingOverlayRoot: () => "/serving",
    settled,
  };
  const all = { ...base, ...overrides };
  return {
    ports: all,
    deliver,
    settled,
    view(next: "latest" | "historical") {
      view = next;
      for (const listener of listeners) listener();
    },
  };
}

describe("library swaps", () => {
  test("an accepted swap admits one library revision, delivers it and keeps the candidate", async () => {
    const lane = ports();
    const swaps = createLibrarySwapsV1(lane.ports);
    expect(await swaps.swap({ overlayRoot: "/overlay" })).toEqual({
      outcome: "accepted",
      acceptedRevisionId: "apr2_b3:a",
      libraries: ["helm"],
      servingOverlayRoot: "/serving",
    });
    expect(lane.ports.admit).toHaveBeenCalledWith({ overlayRoot: "/overlay" }, ["helm"]);
    expect(lane.deliver).toHaveBeenCalledOnce();
    expect(lane.ports.release).not.toHaveBeenCalled();
  });

  test("a failed preparation refuses with KST_SWAP_ADOPTION_FAILED and the error's own code; nothing is admitted", async () => {
    const lane = ports({
      prepare: async () => {
        throw Object.assign(new Error("theme differs"), {
          code: "KST_STYLE_COMPILER_PIN_MISMATCH",
          fault: "system",
          path: "/overlay/dist/catalog/theme.css",
        });
      },
    });
    const result = await createLibrarySwapsV1(lane.ports).swap({ overlayRoot: "/overlay" });
    expect(result).toMatchObject({
      outcome: "refused",
      servingOverlayRoot: "/serving",
      diagnostics: [
        {
          code: "KST_SWAP_ADOPTION_FAILED",
          fault: "system",
          repair: { id: "report-system-fault", params: { component: "library-swap" } },
        },
        { code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" },
      ],
    });
    expect(lane.ports.admit).not.toHaveBeenCalled();
    expect(lane.ports.release).not.toHaveBeenCalled();
  });

  test("the swap refusal's fault and code follow the cause; a coded cause keeps its repair and string params", () => {
    const coded = Object.assign(new Error("module does not link"), {
      code: "KST_TEST_UNKNOWN",
      fault: "user",
      repair: { id: "fix-import", params: { specifier: "karst/helm", depth: 2 } },
    });
    expect(librarySwapRefusedV1(coded)).toMatchObject([
      { code: "KST_SWAP_ADOPTION_REFUSED", fault: "user", repair: { id: "fix-build", params: {} } },
      { code: "KST_TEST_UNKNOWN", fault: "user", repair: { id: "fix-import", params: {} } },
    ]);
    const stringParams = Object.assign(new Error("x"), {
      code: "KST_TEST_UNKNOWN",
      fault: "user",
      repair: { id: "fix-import", params: { specifier: "karst/helm" } },
    });
    expect(librarySwapRefusedV1(stringParams)[1]).toMatchObject({
      repair: { params: { specifier: "karst/helm" } },
    });
    // A file of the overlay that cannot be read is the build's to fix.
    const missing = Object.assign(new Error("ENOENT"), {
      code: "ENOENT",
      path: "/overlay/dist/helm/index.js",
    });
    expect(librarySwapRefusedV1(missing)).toMatchObject([
      {
        code: "KST_SWAP_ADOPTION_REFUSED",
        fault: "user",
        repair: { id: "fix-build", params: { path: "/overlay/dist/helm/index.js" } },
      },
    ]);
    // A non-coded internal error is a system fault.
    expect(librarySwapRefusedV1(new TypeError("undefined is not a function"))).toEqual([
      expect.objectContaining({
        code: "KST_SWAP_ADOPTION_FAILED",
        fault: "system",
        repair: { id: "report-system-fault", params: { component: "library-swap" } },
      }),
    ]);
  });

  test("a refused admission reports KST_SWAP_ADOPTION_REFUSED before its rows and releases the candidate", async () => {
    const row = {
      code: "KST_TEST_UNKNOWN",
      fault: "user" as const,
      message: "a module no longer links",
      repair: { id: "fix-build", params: {} },
    };
    const lane = ports({
      admit: vi.fn(async () => ({ kind: "refused" as const, diagnostics: [row] })),
    });
    const result = await createLibrarySwapsV1(lane.ports).swap({ overlayRoot: "/overlay" });
    expect(result).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SWAP_ADOPTION_REFUSED" }, row],
    });
    expect(lane.ports.release).toHaveBeenCalledOnce();
  });

  test("an unchanged build or a shell-only change takes no revision", async () => {
    // Changed library trees under an equal installed identity take no revision either.
    const unchanged = ports({
      changes: async () => ({ libraries: ["helm"], authority: false, shell: false }),
    });
    expect(await createLibrarySwapsV1(unchanged.ports).swap({ overlayRoot: "/a" })).toEqual({
      outcome: "unchanged",
      servingOverlayRoot: "/serving",
    });
    expect(unchanged.ports.admit).not.toHaveBeenCalled();
    expect(unchanged.ports.release).toHaveBeenCalledOnce();

    const shell = ports({
      changes: async () => ({ libraries: [], authority: false, shell: true }),
    });
    expect(await createLibrarySwapsV1(shell.ports).swap({ overlayRoot: "/a" })).toEqual({
      outcome: "shell-replaced",
      servingOverlayRoot: "/serving",
    });
    expect(shell.ports.replaceShell).toHaveBeenCalledOnce();
    expect(shell.ports.admit).not.toHaveBeenCalled();
  });

  test("a historical view defers the swap; the latest one runs on return to latest", async () => {
    const lane = ports();
    const swaps = createLibrarySwapsV1(lane.ports);
    lane.view("historical");
    expect(await swaps.swap({ overlayRoot: "/first" })).toEqual({
      outcome: "deferred",
      servingOverlayRoot: "/serving",
    });
    expect(await swaps.swap({ overlayRoot: "/second" })).toEqual({
      outcome: "deferred",
      servingOverlayRoot: "/serving",
    });
    expect(lane.ports.admit).not.toHaveBeenCalled();
    lane.view("latest");
    await vi.waitFor(() => expect(lane.settled).toHaveBeenCalledOnce());
    expect(lane.ports.admit).toHaveBeenCalledOnce();
    expect(lane.ports.admit).toHaveBeenCalledWith({ overlayRoot: "/second" }, ["helm"]);
    expect(lane.settled).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "accepted", servingOverlayRoot: "/serving" }),
    );
  });

  test("a return to latest heard while the swap is still deciding to defer runs the deferral", async () => {
    let view: "latest" | "historical" = "historical";
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let reads = 0;
    const lane = ports({
      waiting: async () => {
        reads += 1;
        // The swap's own read sees the historical view; the view changes before it answers.
        if (reads === 1) {
          const seen = view === "historical";
          await answered;
          return seen;
        }
        return view === "historical";
      },
    });
    const swaps = createLibrarySwapsV1(lane.ports);
    const result = swaps.swap({ overlayRoot: "/a" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    view = "latest";
    lane.view("latest");
    answer();
    expect(await result).toMatchObject({ outcome: "deferred" });
    await vi.waitFor(() =>
      expect(lane.settled).toHaveBeenCalledWith(expect.objectContaining({ outcome: "accepted" })),
    );
  });

  test("a wait begun while the gate drains defers without adopting", async () => {
    const lane = ports({ admit: vi.fn(async () => ({ kind: "waiting" as const })) });
    expect(await createLibrarySwapsV1(lane.ports).swap({ overlayRoot: "/a" })).toEqual({
      outcome: "deferred",
      servingOverlayRoot: "/serving",
    });
    expect(lane.ports.release).toHaveBeenCalledOnce();
  });

  test("swaps run one at a time, in call order", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const lane = ports({
      prepare: async (input) => {
        order.push(`prepare ${input.overlayRoot}`);
        if (input.overlayRoot === "/first") await first;
        return { overlayRoot: input.overlayRoot };
      },
    });
    const swaps = createLibrarySwapsV1(lane.ports);
    const a = swaps.swap({ overlayRoot: "/first" });
    const b = swaps.swap({ overlayRoot: "/second" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["prepare /first"]);
    releaseFirst();
    await Promise.all([a, b]);
    expect(order).toEqual(["prepare /first", "prepare /second"]);
    await swaps.close();
    expect(await swaps.swap({ overlayRoot: "/third" })).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SWAP_ADOPTION_FAILED" }],
    });
  });

  test("a candidate prepared on owners a dependency change has replaced is released and prepared again", async () => {
    const release = vi.fn(async () => undefined);
    const prepareAgain = vi.fn(async (serving: string) => `swap on ${serving}`);
    const prepared = { owner: "swap on A", basis: "A" };
    expect(await librarySwapAdoptionV1({ prepared, serving: "A", release, prepareAgain })).toBe(
      "swap on A",
    );
    expect(release).not.toHaveBeenCalled();
    expect(await librarySwapAdoptionV1({ prepared, serving: "B", release, prepareAgain })).toBe(
      "swap on B",
    );
    expect(release).toHaveBeenCalledWith(prepared);
    expect(prepareAgain).toHaveBeenCalledWith("B");
  });
});
