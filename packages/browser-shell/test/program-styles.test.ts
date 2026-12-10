import { describe, expect, it, vi } from "vitest";
import {
  createProgramStyleRegistry,
  ProgramStyleEpochError,
  ProgramStyleRefusal,
  ownStyleRuleIndexV1,
  requestProgramStylesV1,
} from "../src/program-style-registry";
import { createProgramController, type ProgramRuntimeModule } from "../src/program-controller";
import {
  ProgramGatewayError,
  ownProgramOpenResponseV1,
  ownProgramStylesResponseV1,
  type ProgramGatewayPort,
  type ProgramStreamResponseV1,
} from "../src/program-protocol";
import type { ProgramClientMount } from "@karst/client-runtime/program-client-mount";
import { entry, index, key, payload, Sheet } from "./program-style-fixtures";

/** A fake program successor message that names its revision; the fake mounts read it back. */
const successorOf = (revision: string) => ({
  abi: "nf-successor/6",
  projection: "client",
  binding: { kind: "program-client", programRevisionId: revision },
});
const revisionOf = (message: unknown): string =>
  (message as { readonly binding: { readonly programRevisionId: string } }).binding
    .programRevisionId;

const setupResponsive = "@media (width >= 48rem){.md\\:w-auto{width:auto}}";
async function setup() {
  const registry = createProgramStyleRegistry();
  const responsive = {
    class: "md:w-auto",
    key: key("md:w-auto", 1, true),
    css: "@media (width >= 48rem){.md\\:w-auto{width:auto}}",
  };
  const sheet = new Sheet([responsive.css, ".authored{width:999px}"]);
  const refresh = vi.fn(async (epochId: string, classes: readonly string[]) => ({
    ...payload(classes.map((name) => entry(name))),
    epochId,
  }));
  (await registry.prepareRelease(sheet, index("epoch-1", [responsive]), refresh)).commit();
  return { registry, sheet, refresh, responsive };
}

describe("page program rule lifetimes", () => {
  it("retains the empty generated slot after an authored prefix across removal and release rebuild", async () => {
    const registry = createProgramStyleRegistry();
    const prefix = ".foo{color:red}",
      tail = ".authored{width:999px}";
    const sheet = new Sheet([prefix, tail]);
    const retained = ownStyleRuleIndexV1({
      epochId: "epoch-1",
      utilityInsertionIndex: 1,
      rules: [],
    });
    const refresh = vi.fn();
    (await registry.prepareRelease(sheet, retained, refresh)).commit();
    const instance = {};
    const blue = { ...entry("foo"), css: ".foo{color:blue}" };
    (await registry.beginRevision(instance, payload([blue]))).commit();
    expect(sheet.text()).toEqual([prefix, blue.css, tail]);
    registry.release(instance);
    expect(sheet.text()).toEqual([prefix, tail]);
    (await registry.beginRevision(instance, payload([blue]))).commit();
    expect(sheet.text()).toEqual([prefix, blue.css, tail]);
    const successor = new Sheet([prefix, tail]);
    (await registry.prepareRelease(successor, retained, refresh)).commit();
    expect(successor.text()).toEqual([prefix, blue.css, tail]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("inserts by key before authored rules and retains prior rules until revision commit", async () => {
    const { registry, sheet, responsive } = await setup();
    const instance = {};
    const first = entry("w-13", 1),
      next = entry("rotate-12", 2);
    (await registry.beginRevision(instance, payload([first]))).commit();
    const replacing = await registry.beginRevision(instance, payload([next]));
    expect(sheet.text()).toEqual([first.css, next.css, responsive.css, ".authored{width:999px}"]);
    replacing.commit();
    expect(sheet.text()).toEqual([next.css, responsive.css, ".authored{width:999px}"]);
    registry.release(instance);
    expect(sheet.text()).toEqual([responsive.css, ".authored{width:999px}"]);
    expect(sheet.cssRules).toHaveLength(2); // Shared support survives the activation.
  });

  it("installs theme-variable support before the project's theme layer, so a project customization still wins", async () => {
    const registry = createProgramStyleRegistry();
    const sheet = new Sheet();
    // A project sheet: Tailwind's theme layer, then an authored theme-layer customization.
    const projectTheme = {
      name: "theme",
      cssText: "@layer theme{:root,:host{--color-primary:var(--primary)}}",
      cssRules: [],
    };
    const authoredTheme = {
      name: "theme",
      cssText: "@layer theme{:root{--color-primary:red}}",
      cssRules: [],
    };
    const keyframesNamedTheme = {
      name: "theme",
      cssText: "@keyframes theme{to{opacity:0}}",
      cssRules: [],
    };
    sheet.cssRules.unshift(keyframesNamedTheme, projectTheme, authoredTheme);
    (await registry.prepareRelease(sheet, index("epoch-1"), vi.fn())).commit();
    const theme = { id: "theme", css: "@layer theme{:root,:host{--color-primary:var(--primary)}}" };
    const property = {
      id: "property",
      css: "@property --program { syntax: '<number>'; inherits: false; initial-value: 0 }",
    };
    (
      await registry.beginRevision(
        {},
        { ...payload([entry("bg-primary")]), support: [theme, property] },
      )
    ).commit();
    expect(sheet.cssRules.map((rule) => rule.cssText ?? "@layer utilities")).toEqual([
      keyframesNamedTheme.cssText,
      theme.css,
      projectTheme.cssText,
      authoredTheme.cssText,
      "@layer utilities",
      property.css,
    ]);
  });

  it("counts separate mount and attachment instances, handles multi-rule classes and aborted candidates", async () => {
    const { registry, sheet } = await setup();
    const one = {},
      two = {};
    const rules = [
      entry("container"),
      { ...entry("container"), css: "@media(width >= 48rem){.container{width:48rem}}" },
    ];
    (await registry.beginRevision(one, payload(rules))).commit();
    (await registry.beginRevision(two, payload(rules))).commit();
    expect(sheet.text().filter((css) => css.includes("container"))).toHaveLength(2);
    registry.release(one);
    const preview = await registry.beginRevision(two, payload([entry("rotate-12")]));
    preview.rollback();
    expect(sheet.text().some((css) => css.includes("rotate-12"))).toBe(false);
    expect(sheet.text().filter((css) => css.includes("container"))).toHaveLength(2);
    registry.release(two);
    expect(sheet.text().some((css) => css.includes("container"))).toBe(false);
  });

  it("rebuilds from new artifact coverage without a program request, then refreshes once at epoch change", async () => {
    const { registry, refresh, responsive } = await setup();
    const name = entry("rotate-12");
    const instance = {};
    (await registry.beginRevision(instance, payload([name]))).commit();
    const added = new Sheet([name.css, responsive.css]);
    const release = await registry.prepareRelease(
      added,
      index("epoch-1", [name, responsive]),
      refresh,
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(added.text().filter((css) => css === name.css)).toHaveLength(1);
    release.commit();
    registry.release(instance);
    expect(added.text()).toContain(name.css); // Project coverage is never deleted.
    (await registry.beginRevision(instance, payload([name]))).commit();
    const themed = new Sheet([responsive.css]);
    const theme = await registry.prepareRelease(themed, index("epoch-2", [responsive]), refresh);
    expect(refresh).toHaveBeenCalledExactlyOnceWith("epoch-2", ["rotate-12"]);
    theme.commit();
    expect(themed.text()).toContain(name.css);
  });

  it("queues before first adoption and while a release activation is open; rollback keeps the predecessor", async () => {
    const registry = createProgramStyleRegistry();
    const first = entry("w-13");
    let began = false;
    const pending = registry.beginRevision({}, payload([first])).then((tx) => {
      began = true;
      tx.commit();
    });
    await Promise.resolve();
    expect(began).toBe(false);
    const sheet = new Sheet();
    const refresh = vi.fn();
    const initial = await registry.prepareRelease(sheet, index(), refresh);
    expect(began).toBe(false);
    initial.commit();
    await pending;
    const candidate = new Sheet();
    const replacement = await registry.prepareRelease(candidate, index(), refresh);
    let changed = false;
    const revision = registry.beginRevision({}, payload([entry("rotate-12")])).then((tx) => {
      changed = true;
      tx.commit();
    });
    await Promise.resolve();
    expect(changed).toBe(false);
    replacement.rollback();
    await revision;
    expect(sheet.text()).toEqual([entry("rotate-12").css, first.css]);
    expect(candidate.text()).toEqual([first.css]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refuses missing rules before execution and restores partial insertions after a CSSOM failure", async () => {
    const { registry, sheet, refresh } = await setup();
    // Still without a rule after asking the adopted release once: an invariant break.
    refresh.mockImplementationOnce(async (epochId: string) => ({
      ...payload([], epochId, ["missing"]),
      classes: ["missing"],
    }));
    await expect(
      registry.beginRevision({}, { ...payload([], "epoch-1", ["missing"]), classes: ["missing"] }),
    ).rejects.toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      reason: "coherence",
    });
    expect(refresh).toHaveBeenCalledExactlyOnceWith("epoch-1", ["missing"]);
    const original = sheet.layer.insertRule.bind(sheet.layer);
    vi.spyOn(sheet.layer, "insertRule").mockImplementation((css, position) => {
      if (css.includes("fail")) throw new Error("CSSOM refused");
      return original(css, position);
    });
    const before = sheet.text();
    await expect(
      registry.beginRevision({}, payload([entry("ok"), entry("fail")])),
    ).rejects.toMatchObject({ code: "KST_STYLE_ACTIVATION_FAILED" });
    expect(sheet.text()).toEqual(before);
  });

  it("commits a release whose refresh answers a class without its rule and stops only the activations using it", async () => {
    const { registry } = await setup();
    const stopped = vi.fn(),
      kept = vi.fn();
    const one = {},
      two = {};
    (await registry.beginRevision(one, payload([entry("w-13")]), stopped)).commit();
    (await registry.beginRevision(two, payload([entry("h-4", 3)]), kept)).commit();
    const successor = new Sheet();
    const release = await registry.prepareRelease(successor, index("epoch-2"), async (epochId) => ({
      ...payload([entry("h-4", 3)], epochId),
      classes: ["h-4", "w-13"],
      candidates: ["h-4", "w-13"],
    }));
    // Nothing stops before the release commits.
    expect(stopped).not.toHaveBeenCalled();
    release.commit();
    expect(stopped).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN", reason: "coherence" }),
    );
    expect(kept).not.toHaveBeenCalled();
    registry.release(one);
    expect(successor.text()).toEqual([entry("h-4", 3).css]);
  });

  it("uses refreshed epoch rules for queued messages and retries classes absent from the new epoch", async () => {
    const { registry, refresh } = await setup();
    const name = entry("w-13");
    (await registry.beginRevision({}, payload([name]))).commit();
    const sheet = new Sheet();
    const replacement = await registry.prepareRelease(sheet, index("epoch-2"), refresh);
    const pending = registry.beginRevision({}, payload([name]));
    replacement.commit();
    (await pending).commit();
    expect(sheet.text()).toEqual([name.css]);
    await expect(registry.beginRevision({}, payload([entry("rotate-12")]))).rejects.toMatchObject({
      code: "KST_STYLE_EPOCH_MISMATCH",
      repair: { id: "retry-after", params: { epochId: "epoch-1", currentEpochId: "epoch-2" } },
    });
  });
});

describe("page program candidates across releases", () => {
  it("fetches a class a same-epoch release no longer covers (accumulator compaction) in one batched request", async () => {
    const registry = createProgramStyleRegistry();
    const covered = entry("w-13"),
      program = entry("rotate-12", 2);
    const sheet = new Sheet([covered.css]);
    const refresh = vi.fn(async (epochId: string, classes: readonly string[]) => ({
      ...payload(classes.map((name) => entry(name, name === "w-13" ? 1 : 2))),
      epochId,
    }));
    (await registry.prepareRelease(sheet, index("epoch-1", [covered]), refresh)).commit();
    // The sheet covers w-13, so the delivery carries no entry for it; it is still rule-producing.
    (
      await registry.beginRevision(
        {},
        { ...payload([program], "epoch-1", ["rotate-12", "w-13"]), classes: ["rotate-12", "w-13"] },
      )
    ).commit();
    expect(sheet.text()).toEqual([covered.css, program.css]);
    // An ordinary same-epoch successor still covers w-13: nothing is requested.
    const grown = new Sheet([covered.css]);
    (await registry.prepareRelease(grown, index("epoch-1", [covered]), refresh)).commit();
    expect(refresh).not.toHaveBeenCalled();
    expect(grown.text()).toEqual([covered.css, program.css]);
    // Compaction rebuilt the accumulator under the same epoch and dropped w-13 from the project.
    const compacted = new Sheet();
    (await registry.prepareRelease(compacted, index("epoch-1"), refresh)).commit();
    expect(refresh).toHaveBeenCalledExactlyOnceWith("epoch-1", ["w-13"]);
    expect(compacted.text()).toEqual([covered.css, program.css]);
  });

  it("asks an epoch refresh for every live candidate, so one that starts producing a rule gets it", async () => {
    const { registry, refresh } = await setup();
    const brand = { ...entry("bg-brand", 3), css: ".bg-brand{background:var(--color-brand)}" };
    // Epoch 1 has no --color-brand: the delivery filtered bg-brand out of the rule-producing classes.
    (
      await registry.beginRevision({}, payload([entry("w-13")], "epoch-1", ["bg-brand", "w-13"]))
    ).commit();
    refresh.mockImplementationOnce(async (epochId: string) => ({
      ...payload([entry("w-13"), brand]),
      epochId,
    }));
    const themed = new Sheet();
    (await registry.prepareRelease(themed, index("epoch-2"), refresh)).commit();
    expect(refresh).toHaveBeenCalledExactlyOnceWith("epoch-2", ["bg-brand", "w-13"]);
    expect(themed.text()).toEqual([entry("w-13").css, brand.css]);
  });

  it("tolerates a live candidate that produces no rule in the new epoch and still inserts the rest", async () => {
    const { registry, refresh } = await setup();
    const brand = { ...entry("bg-brand", 3), css: ".bg-brand{background:var(--color-brand)}" };
    (
      await registry.beginRevision(
        {},
        payload([entry("w-13"), brand], "epoch-1", ["bg-brand", "w-13"]),
      )
    ).commit();
    refresh.mockImplementationOnce(async (epochId: string) => ({
      ...payload([entry("w-13")]),
      epochId,
    }));
    const themed = new Sheet();
    (await registry.prepareRelease(themed, index("epoch-2"), refresh)).commit();
    expect(themed.text()).toEqual([entry("w-13").css]);
    // A queued revision of the old epoch carrying the same candidates is now satisfied locally.
    (
      await registry.beginRevision(
        {},
        payload([entry("w-13"), brand], "epoch-1", ["bg-brand", "w-13"]),
      )
    ).commit();
    expect(themed.text()).toEqual([entry("w-13").css]);
  });

  it("settles revision commits and releases queued behind a release after it commits, reporting a CSSOM failure instead of throwing", async () => {
    const report = vi.fn();
    const registry = createProgramStyleRegistry({ report });
    const refresh = vi.fn();
    (await registry.prepareRelease(new Sheet(), index(), refresh)).commit();
    const one = {},
      two = {},
      three = {};
    (await registry.beginRevision(one, payload([entry("a", 1)]))).commit();
    (await registry.beginRevision(two, payload([entry("b", 2)]))).commit();
    const pending = await registry.beginRevision(three, payload([entry("c", 3)]));
    const successor = new Sheet();
    const release = await registry.prepareRelease(successor, index(), refresh);
    expect(successor.text()).toEqual([entry("a", 1).css, entry("b", 2).css, entry("c", 3).css]);
    // Queued while the release is open: nothing changes on either sheet yet.
    registry.release(one);
    registry.release(two);
    pending.commit();
    expect(successor.text()).toHaveLength(3);
    const original = successor.layer.deleteRule.bind(successor.layer);
    let failures = 1;
    successor.layer.deleteRule = (position: number) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("CSSOM refused");
      }
      original(position);
    };
    expect(() => release.commit()).not.toThrow();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: "KST_STYLE_ACTIVATION_FAILED",
        repairId: "report-system-fault",
      }),
    );
    // The failed first item neither skipped the second release nor the pending commit.
    expect(successor.text()).toEqual([entry("c", 3).css]);
  });
});

describe("Program styles never gate a release (rulings 1, 3)", () => {
  const themeRefusal = {
    code: "KST_CATALOG_THEME_MISSING",
    fault: "user" as const,
    message: "bg-primary needs the catalog theme",
    repair: { id: "import-catalog-theme", params: { classes: ["bg-primary"] } },
  };
  const epochRefusal = {
    code: "KST_STYLE_EPOCH_MISMATCH",
    fault: "system" as const,
    message: "epoch moved",
    repair: {
      id: "retry-after",
      params: { reason: "style-epoch-mismatch", epochId: "epoch-2", currentEpochId: "epoch-3" },
    },
  };

  it("commits the release when the batch is refused and stops only the activations whose classes the server refuses", async () => {
    const { registry } = await setup();
    const themed = vi.fn(),
      plain = vi.fn();
    const one = {},
      two = {};
    (await registry.beginRevision(one, payload([entry("bg-primary")]), themed)).commit();
    (await registry.beginRevision(two, payload([entry("rotate-12", 2)]), plain)).commit();
    const asked: string[][] = [];
    const refresh = async (epochId: string, classes: readonly string[]) => {
      asked.push([...classes]);
      return requestProgramStylesV1(epochId, classes, async (_epoch, names) =>
        names.includes("bg-primary")
          ? { ok: false, diagnostics: [themeRefusal] }
          : { ok: true, styles: { ...payload(names.map((name) => entry(name, 2))), epochId } },
      );
    };
    const successor = new Sheet();
    const release = await registry.prepareRelease(successor, index("epoch-2"), refresh);
    // One batch, then one request per activation to attribute the refusal.
    expect(asked).toEqual([["bg-primary", "rotate-12"], ["bg-primary"], ["rotate-12"]]);
    expect(themed).not.toHaveBeenCalled();
    release.commit();
    expect(themed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "KST_CATALOG_THEME_MISSING", diagnostics: [themeRefusal] }),
    );
    expect(plain).not.toHaveBeenCalled();
    expect(successor.text()).toEqual([entry("rotate-12", 2).css]);
    // The stopped activation's owner releases it; the release keeps running the rest.
    registry.release(one);
    (await registry.beginRevision(two, payload([entry("rotate-12", 2)], "epoch-2"))).commit();
    expect(successor.text()).toEqual([entry("rotate-12", 2).css]);
  });

  it("stops the activations on a refresh transport failure, and stops none when the release rolls back", async () => {
    const { registry, sheet } = await setup();
    const stop = vi.fn();
    const instance = {};
    (await registry.beginRevision(instance, payload([entry("w-13")]), stop)).commit();
    const failing = vi.fn(async () => {
      throw new ProgramGatewayError(
        "gateway-unavailable",
        "/__karst/program/styles answered HTTP 413",
      );
    });
    (await registry.prepareRelease(new Sheet(), index("epoch-2"), failing)).rollback();
    expect(stop).not.toHaveBeenCalled();
    expect(sheet.text()).toContain(entry("w-13").css);
    (await registry.prepareRelease(new Sheet(), index("epoch-2"), failing)).commit();
    expect(stop).toHaveBeenCalledExactlyOnceWith(expect.any(ProgramGatewayError));
  });

  it("rejects a retry-after refusal so the release is prepared again, keeping the adopted sheet", async () => {
    const { registry, sheet } = await setup();
    const stop = vi.fn();
    const instance = {};
    (await registry.beginRevision(instance, payload([entry("w-13")]), stop)).commit();
    await expect(
      registry.prepareRelease(new Sheet(), index("epoch-2"), async () => {
        throw new ProgramStyleRefusal([epochRefusal]);
      }),
    ).rejects.toMatchObject({ code: "KST_STYLE_EPOCH_MISMATCH", repair: { id: "retry-after" } });
    expect(stop).not.toHaveBeenCalled();
    // The registry is unlocked and still serves the adopted sheet.
    (await registry.beginRevision(instance, payload([entry("rotate-12", 2)]), stop)).commit();
    expect(sheet.text()).toContain(entry("rotate-12", 2).css);
  });

  it("splits a refresh under the gateway's request bound and merges the answers", async () => {
    const sent: string[][] = [];
    const classes = Array.from({ length: 9 }, (_, n) => `w-${String(n)}`);
    const support = { id: "property", css: "@property --a { syntax: '*'; inherits: false }" };
    const styles = await requestProgramStylesV1(
      "epoch-1",
      classes,
      async (epochId, names) => {
        sent.push([...names]);
        expect(
          new TextEncoder().encode(JSON.stringify({ epochId, classes: names })).byteLength,
        ).toBeLessThanOrEqual(64);
        return {
          ok: true,
          styles: {
            epochId,
            candidates: [...names],
            classes: [...names],
            entries: names.map((name) => entry(name)),
            support: [support],
          },
        };
      },
      64,
    );
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.flat()).toEqual(classes);
    expect(styles).toMatchObject({
      epochId: "epoch-1",
      classes,
      candidates: classes,
      support: [support],
    });
    expect(styles.entries.map((row) => row.class)).toEqual(classes);
    // One refused part refuses the whole; a retry-after refusal wins over another failure.
    await expect(
      requestProgramStylesV1(
        "epoch-1",
        classes,
        async (_epochId, names) =>
          names.includes("w-0")
            ? { ok: false, diagnostics: [themeRefusal] }
            : { ok: false, diagnostics: [epochRefusal] },
        64,
      ),
    ).rejects.toMatchObject({ code: "KST_STYLE_EPOCH_MISMATCH" });
    await expect(
      requestProgramStylesV1(
        "epoch-1",
        classes,
        async (_epochId, names) => ({
          ok: true,
          styles: { ...payload(names.map((name) => entry(name))), epochId: "epoch-0" },
        }),
        64,
      ),
    ).rejects.toBeInstanceOf(ProgramStyleEpochError);
  });

  it("asks once for a class the response's basis sheet covered and a same-epoch compaction dropped", async () => {
    const registry = createProgramStyleRegistry();
    const covered = entry("w-13");
    const refresh = vi.fn(async (epochId: string, classes: readonly string[]) => ({
      ...payload(classes.map((name) => entry(name))),
      epochId,
    }));
    (
      await registry.prepareRelease(new Sheet([covered.css]), index("epoch-1", [covered]), refresh)
    ).commit();
    // Compaction: the same epoch, and w-13 is no longer in the project sheet.
    const compacted = new Sheet();
    (await registry.prepareRelease(compacted, index("epoch-1"), refresh)).commit();
    // An open answer computed against the old sheet: w-13 is rule-producing but carries no entry.
    const stale = { ...payload([], "epoch-1", ["w-13"]), classes: ["w-13"] };
    (await registry.beginRevision({}, stale)).commit();
    expect(refresh).toHaveBeenCalledExactlyOnceWith("epoch-1", ["w-13"]);
    expect(compacted.text()).toEqual([covered.css]);
    // A refused ask keeps its code for the activation (not a permanent coherence failure).
    refresh.mockRejectedValueOnce(new ProgramStyleRefusal([themeRefusal]));
    await expect(
      registry.beginRevision(
        {},
        { ...payload([], "epoch-1", ["bg-primary"]), classes: ["bg-primary"] },
      ),
    ).rejects.toMatchObject({ code: "KST_CATALOG_THEME_MISSING" });
  });

  it("stops a mount whose class the new epoch refuses, coded, and releases its rules", async () => {
    const { registry } = await setup();
    const base = payload([entry("bg-primary")]);
    const released: string[][] = [];
    const gateway: ProgramGatewayPort = {
      open: async () => ({
        revision: 1,
        kind: "opened",
        activationId: "a",
        revisionId: "base",
        successor: successorOf("base"),
        styles: base,
      }),
      release: async (ids) => {
        released.push([...ids]);
      },
      status: async () => [],
      rebind: async () => ({ revision: 1, kind: "rebound" }),
      update: async () => {
        throw new Error("unused");
      },
      updated: async () => ({ revision: 1, kind: "recorded" }),
      stream: async () => ({ revision: 1, kind: "idle" }),
      call: async () => {
        throw new Error("unused");
      },
    };
    let disposed = 0;
    const runtime: ProgramRuntimeModule = {
      async mountProgramClient() {
        const result = {
          ok: true as const,
          revisionId: "base",
          changed: [],
          removed: [],
          resets: [],
        };
        const mount = {
          programRevisionId: "base",
          dispose() {
            disposed += 1;
          },
          update: async () => result,
          preview: async () => result,
          revertPreview: async () => result,
        };
        return { ok: true, mount: mount as unknown as ProgramClientMount };
      },
    };
    const controller = createProgramController({
      gateway,
      loadRuntime: async () => runtime,
      styles: registry,
    });
    controller.bindLibrary({ installedClientImagePort: {}, installProgramHost() {} });
    const handle = controller.mount({ programId: "notes", container: {} as Element, owner: {} });
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    const successor = new Sheet();
    (
      await registry.prepareRelease(successor, index("epoch-2"), async () => {
        throw new ProgramStyleRefusal([themeRefusal]);
      })
    ).commit();
    expect(handle.status()).toMatchObject({
      phase: "stopped",
      error: [{ code: "KST_CATALOG_THEME_MISSING", repair: { id: "import-catalog-theme" } }],
    });
    expect(disposed).toBe(1);
    expect(released).toEqual([["a"]]);
    expect(successor.text()).toEqual([]);
  });

  it("does not re-count a mount's classes when it is disposed while restoring them behind a release", async () => {
    const { registry, refresh } = await setup();
    const base = payload([entry("w-13")]),
      streamed = payload([entry("rotate-12", 2)]);
    let directive: ProgramStreamResponseV1 = { revision: 1, kind: "idle" };
    const gateway: ProgramGatewayPort = {
      open: async () => ({
        revision: 1,
        kind: "opened",
        activationId: "a",
        revisionId: "base",
        successor: successorOf("base"),
        styles: base,
      }),
      release: async () => {},
      status: async () => [],
      rebind: async () => ({ revision: 1, kind: "rebound" }),
      update: async () => {
        throw new Error("unused");
      },
      updated: async () => ({ revision: 1, kind: "recorded" }),
      stream: async () => directive,
      call: async () => {
        throw new Error("unused");
      },
    };
    let previewed!: () => void;
    const previewGate = new Promise<void>((resolve) => {
      previewed = resolve;
    });
    const runtime: ProgramRuntimeModule = {
      async mountProgramClient() {
        const result = {
          ok: true as const,
          revisionId: "base",
          changed: [],
          removed: [],
          resets: [],
        };
        const mount = {
          programRevisionId: "base",
          dispose() {},
          update: async () => result,
          revertPreview: async () => result,
          // The preview fails: the instance stays on `base`, so its styles are restored.
          async preview() {
            await previewGate;
            return { ok: false as const, revisionId: "base", diagnostics: [] };
          },
        };
        return { ok: true, mount: mount as unknown as ProgramClientMount };
      },
    };
    const begin = vi.spyOn(registry, "beginRevision");
    const controller = createProgramController({
      gateway,
      loadRuntime: async () => runtime,
      styles: registry,
    });
    controller.bindLibrary({ installedClientImagePort: {}, installProgramHost() {} });
    const handle = controller.mount({ programId: "notes", container: {} as Element, owner: {} });
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    directive = {
      revision: 1,
      kind: "streamed",
      streamId: "s",
      seq: 1,
      revisionId: "stream",
      successor: successorOf("stream"),
      styles: streamed,
    };
    controller.programStreamed("notes");
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
    // A same-epoch release opens while the preview runs; the restore waits behind it.
    const successor = new Sheet();
    const release = await registry.prepareRelease(successor, index("epoch-1"), refresh);
    previewed();
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(3));
    handle.dispose();
    release.commit();
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(successor.text()).toEqual([]);
  });
});

describe("Program message style ordering", () => {
  it("checks the retained utility insertion position at the index asset boundary", () => {
    for (const utilityInsertionIndex of [-1, 0.5, undefined, "1"]) {
      expect(() =>
        ownStyleRuleIndexV1({ epochId: "epoch-1", utilityInsertionIndex, rules: [] }),
      ).toThrow("style index");
    }
    expect(() => ownStyleRuleIndexV1({ ...index(), unknown: true })).toThrow("style index");
    expect(ownStyleRuleIndexV1(index())).toEqual(index());
  });

  it("delivers checked styles, rejects malformed keys and preserves the batch refusal", () => {
    const styles = payload([entry("w-13")]);
    expect(
      ownProgramOpenResponseV1({
        revision: 1,
        kind: "opened",
        activationId: "a",
        revisionId: "r",
        successor: successorOf("r"),
        styles,
      }),
    ).toMatchObject({ styles });
    expect(() =>
      ownProgramStylesResponseV1({
        ok: true,
        styles: {
          ...styles,
          entries: [{ ...styles.entries[0], key: [[], ["wrong"], -1, "w-13"] }],
        },
      }),
    ).toThrow("style rule key");
    expect(
      ownProgramStylesResponseV1({
        ok: false,
        diagnostics: [
          {
            code: "KST_STYLE_ACTIVATION_FAILED",
            fault: "system",
            message: "moved",
            repair: { id: "retry-after" },
          },
        ],
      }),
    ).toMatchObject({ ok: false });
  });

  it("styles mounts and stream candidates before their code runs, and removes preview rules at stream end", async () => {
    const { registry, sheet } = await setup();
    const base = payload([entry("w-13")]),
      streamed = payload([entry("rotate-12")]);
    let directive: ProgramStreamResponseV1 = { revision: 1, kind: "idle" };
    const gateway: ProgramGatewayPort = {
      open: async () => ({
        revision: 1,
        kind: "opened",
        activationId: "a",
        revisionId: "base",
        successor: successorOf("base"),
        styles: base,
      }),
      release: async () => {},
      status: async () => [],
      rebind: async () => ({ revision: 1, kind: "rebound" }),
      update: async () => ({
        revision: 1,
        kind: "issued",
        revisionId: "base",
        successor: successorOf("base"),
        styles: base,
      }),
      updated: async () => ({ revision: 1, kind: "recorded" }),
      stream: async () => directive,
      call: async () => {
        throw new Error("unused");
      },
    };
    let running = "base";
    let updates = 0;
    const runtime: ProgramRuntimeModule = {
      async mountProgramClient() {
        expect(sheet.text()).toContain(base.entries[0]!.css);
        const update = async (message: unknown) => {
          const target = revisionOf(message);
          expect(sheet.text()).toContain((target === "stream" ? streamed : base).entries[0]!.css);
          running = target;
          updates += 1;
          return {
            ok: true as const,
            revisionId: running,
            changed: [],
            removed: [],
            resets: [],
          };
        };
        const mount = {
          get programRevisionId() {
            return running;
          },
          dispose() {},
          update,
          preview: update,
          async revertPreview() {
            running = "base";
            return {
              ok: true as const,
              revisionId: running,
              changed: [],
              removed: [],
              resets: [],
            };
          },
        };
        return { ok: true, mount: mount as unknown as ProgramClientMount };
      },
    };
    const controller = createProgramController({
      gateway,
      loadRuntime: async () => runtime,
      styles: registry,
    });
    controller.bindLibrary({ installedClientImagePort: {}, installProgramHost() {} });
    const handle = controller.mount({ programId: "notes", container: {} as Element, owner: {} });
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    directive = {
      revision: 1,
      kind: "streamed",
      streamId: "s",
      seq: 1,
      revisionId: "stream",
      successor: successorOf("stream"),
      styles: streamed,
    };
    controller.programStreamed("notes");
    await vi.waitFor(() => expect(handle.status().streaming).toBe(true));
    expect(sheet.text()).toContain(streamed.entries[0]!.css);
    directive = {
      revision: 1,
      kind: "ended",
      streamId: "s",
      outcome: "abandoned",
      revisionId: "base",
      successor: successorOf("base"),
      styles: base,
    };
    controller.programStreamed("notes");
    await vi.waitFor(() => expect(handle.status().streaming).toBe(false));
    expect(updates).toBe(2);
    expect(sheet.text()).not.toContain(streamed.entries[0]!.css);
    handle.dispose();
    expect(sheet.text()).not.toContain(base.entries[0]!.css);
  });

  it("swaps an admitted stream's classes for the saved head's at stream end", async () => {
    const { registry, sheet } = await setup();
    const base = payload([entry("w-13")]),
      streamed = payload([entry("rotate-12", 2)]);
    const head = payload([entry("rotate-12", 2), entry("h-4", 3)]);
    const byRevision: Record<string, typeof base> = { base, stream: streamed, head };
    let directive: ProgramStreamResponseV1 = { revision: 1, kind: "idle" };
    const gateway: ProgramGatewayPort = {
      open: async () => ({
        revision: 1,
        kind: "opened",
        activationId: "a",
        revisionId: "base",
        successor: successorOf("base"),
        styles: base,
      }),
      release: async () => {},
      status: async () => [],
      rebind: async () => ({ revision: 1, kind: "rebound" }),
      update: async () => ({
        revision: 1,
        kind: "issued",
        revisionId: "base",
        successor: successorOf("base"),
        styles: base,
      }),
      updated: async () => ({ revision: 1, kind: "recorded" }),
      stream: async () => directive,
      call: async () => {
        throw new Error("unused");
      },
    };
    let running = "base";
    const runtime: ProgramRuntimeModule = {
      async mountProgramClient() {
        const update = async (message: unknown) => {
          const target = revisionOf(message);
          for (const row of byRevision[target]!.entries) expect(sheet.text()).toContain(row.css);
          running = target;
          return {
            ok: true as const,
            revisionId: running,
            changed: [],
            removed: [],
            resets: [],
          };
        };
        const mount = {
          get programRevisionId() {
            return running;
          },
          dispose() {},
          update,
          preview: update,
          async revertPreview() {
            // The saved basis is styled while the preview reverts to it.
            expect(sheet.text()).toContain(base.entries[0]!.css);
            running = "base";
            return {
              ok: true as const,
              revisionId: running,
              changed: [],
              removed: [],
              resets: [],
            };
          },
        };
        return { ok: true, mount: mount as unknown as ProgramClientMount };
      },
    };
    const controller = createProgramController({
      gateway,
      loadRuntime: async () => runtime,
      styles: registry,
    });
    controller.bindLibrary({ installedClientImagePort: {}, installProgramHost() {} });
    const handle = controller.mount({ programId: "notes", container: {} as Element, owner: {} });
    await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
    directive = {
      revision: 1,
      kind: "streamed",
      streamId: "s",
      seq: 1,
      revisionId: "stream",
      successor: successorOf("stream"),
      styles: streamed,
    };
    controller.programStreamed("notes");
    await vi.waitFor(() => expect(handle.status().streaming).toBe(true));
    directive = {
      revision: 1,
      kind: "ended",
      streamId: "s",
      outcome: "admitted",
      revisionId: "head",
      successor: successorOf("head"),
      styles: head,
    };
    controller.programStreamed("notes");
    await vi.waitFor(() =>
      expect(handle.status()).toMatchObject({ streaming: false, runningRevision: "head" }),
    );
    expect(
      sheet.text().filter((css) => !css.includes("md\\:w-auto") && !css.includes("authored")),
    ).toEqual([entry("rotate-12", 2).css, entry("h-4", 3).css]);
    handle.dispose();
    expect(sheet.text()).toEqual([setupResponsive, ".authored{width:999px}"]);
  });
});
