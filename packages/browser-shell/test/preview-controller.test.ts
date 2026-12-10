// The page bounds a preview response by the same message bytes the service bounds:
// the service refuses a successor message over PREVIEW_MAX_BYTES and splices an accepted
// one into a fixed head, so the page admits that message plus the head and refuses anything larger.
import { describe, expect, it } from "vitest";

import { clientModuleUrl } from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  createPreviewController,
  previewRefusalDiagnosticV1,
  type PreviewStylePortV1,
} from "../src/preview-controller";
import {
  PREVIEW_MAX_BYTES,
  PREVIEW_RESPONSE_MAX_BYTES,
  PREVIEW_STYLE_HEADER_V1,
  PREVIEW_STYLE_MAX_BYTES,
  PREVIEW_STYLE_PATH_V1,
} from "../src/preview-protocol";
import { ownPreviewFocusV1, previewPropsOfV1 } from "../src/preview-focus";
import type { PreviewFollowV1 } from "../src/preview-follow";
import type { ProjectBrowserReleaseV1 } from "../src/project-browser-protocol";

const release = {
  projectId: "p",
  versionId: "v",
  publicationRef: "pub",
  revision: { digest: "r" },
  stylesheet: { digest: "s" },
} as unknown as ProjectBrowserReleaseV1;
const HEAD = '{"revision":1,"kind":"preview","successor":';

/** A successor message of exactly `bytes` bytes (ASCII JSON). */
const messageOf = (bytes: number) => `{"pad":"${"x".repeat(bytes - 10)}"}`;

function controller(body: string) {
  const applied: unknown[] = [];
  const refused: unknown[] = [];
  const store = {};
  const preview = createPreviewController({
    fetch: (async () => new Response(body, { status: 200 })) as typeof fetch,
    browserClientId: "client",
    installed: () => release,
    eligible: () => true,
    stopped: (error) => {
      throw error;
    },
    refused: (error) => {
      refused.push(error);
    },
  });
  preview.bindLibrary({
    installedClientImagePort: {
      current: () => ({ installation: { _$clientStore: store } }),
    },
    interpretedRecordOf: () => null,
    previewInterpretedSuccessor: (_store: unknown, message: unknown) => {
      applied.push(message);
      return true;
    },
    revertClientPreview: () => undefined,
  });
  return { preview, applied, refused };
}

describe("preview response bound", () => {
  it("admits a message at the service bound inside its head, and refuses a larger response", async () => {
    expect(HEAD.length + 1).toBeLessThanOrEqual(PREVIEW_RESPONSE_MAX_BYTES - PREVIEW_MAX_BYTES);
    const message = messageOf(PREVIEW_MAX_BYTES);
    expect(message.length).toBe(PREVIEW_MAX_BYTES);
    const atBound = controller(`${HEAD}${message}}`);
    await atBound.preview.refresh();
    expect(atBound.refused).toEqual([]);
    expect(atBound.applied).toHaveLength(1);

    const over = controller(`${HEAD}${messageOf(PREVIEW_RESPONSE_MAX_BYTES)}}`);
    await over.preview.refresh();
    expect(over.applied).toEqual([]);
    expect(over.refused).toEqual([expect.any(RangeError)]);
  });
});

describe("preview replacement notices", () => {
  it("retains the displayed candidate while a replacement loads and invalidates an outstanding fetch on cancel", async () => {
    let visible = "saved";
    let answer: ((response: Response) => void) | undefined;
    let body = JSON.stringify({ revision: 1, kind: "preview", successor: { label: "first" } });
    let delayed = false;
    const preview = createPreviewController({
      fetch: (async () =>
        delayed
          ? new Promise<Response>((resolve) => {
              answer = resolve;
            })
          : new Response(body)) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
    });
    preview.bindLibrary({
      installedClientImagePort: {
        current: () => ({ installation: { _$clientStore: {} } }),
      },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: (_store: unknown, message: { label: string }) => {
        visible = message.label;
        return true;
      },
      revertClientPreview: () => {
        visible = "saved";
      },
    });
    try {
      await preview.refresh();
      expect(visible).toBe("first");
      delayed = true;
      const replacing = preview.refresh("changed");
      await Promise.resolve();
      expect(visible).toBe("first");
      body = JSON.stringify({ revision: 1, kind: "saved" });
      delayed = false;
      const cancelled = preview.refresh("invalidated");
      expect(visible).toBe("saved");
      answer!(
        new Response(
          JSON.stringify({ revision: 1, kind: "preview", successor: { label: "stale" } }),
        ),
      );
      await replacing;
      await cancelled;
      expect(visible).toBe("saved");
    } finally {
      preview.dispose();
    }
  });

  it("invalidates on a release install without a request and drops an outstanding fetch", async () => {
    // The page invalidates at install and fetches only once the gateway confirmed the install:
    // a fetch before that report is refused 409 `project-release-refused`.
    let visible = "saved";
    let fetches = 0;
    let answer: ((response: Response) => void) | undefined;
    const preview = createPreviewController({
      fetch: (async () => {
        fetches += 1;
        return fetches === 1
          ? new Response(
              JSON.stringify({ revision: 1, kind: "preview", successor: { label: "a" } }),
            )
          : new Promise<Response>((resolve) => {
              answer = resolve;
            });
      }) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
    });
    preview.bindLibrary({
      installedClientImagePort: {
        current: () => ({ installation: { _$clientStore: {} } }),
      },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: (_store: unknown, message: { label: string }) => {
        visible = message.label;
        return true;
      },
      revertClientPreview: () => {
        visible = "saved";
      },
    });
    try {
      await preview.refresh();
      expect(visible).toBe("a");
      const outstanding = preview.refresh("changed");
      await Promise.resolve();
      preview.invalidate();
      expect(visible).toBe("saved");
      expect(fetches).toBe(2);
      answer!(
        new Response(JSON.stringify({ revision: 1, kind: "preview", successor: { label: "b" } })),
      );
      await outstanding;
      expect(visible).toBe("saved");
      expect(fetches).toBe(2);
    } finally {
      preview.dispose();
    }
  });
});

describe("preview follow", () => {
  const CALL = `ati1_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const answer = (focus?: unknown) =>
    JSON.stringify({
      revision: 1,
      kind: "preview",
      ...(focus === undefined ? {} : { focus }),
      successor: { binding: { kind: "preview", callId: CALL } },
    });
  function followed() {
    let body = answer({ kind: "route", address: "/contacts", path: "src/routes/contacts.tsx" });
    const events: (readonly unknown[])[] = [];
    const refused: unknown[] = [];
    const preview = createPreviewController({
      fetch: (async () => new Response(body)) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      refused: (error) => refused.push(error),
      follow: {
        painted: (callId, focus) => events.push(["painted", callId, focus]),
        ended: (saved, follow) =>
          events.push(follow === undefined ? ["ended", saved] : ["ended", saved, follow]),
      },
    });
    preview.bindLibrary({
      installedClientImagePort: { current: () => ({ installation: { _$clientStore: {} } }) },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => true,
      revertClientPreview: () => undefined,
    });
    return {
      preview,
      events,
      refused,
      answer: (next: string) => {
        body = next;
      },
    };
  }

  it("tells the follower each installed candidate's call and focus", async () => {
    const { preview, events, answer: next } = followed();
    await preview.refresh("changed");
    next(answer());
    await preview.refresh("changed");
    expect(events).toEqual([
      ["painted", CALL, { kind: "route", address: "/contacts", path: "src/routes/contacts.tsx" }],
      ["painted", CALL, undefined],
    ]);
    preview.dispose();
  });

  it("ends the call unsaved on an invalidation the gateway answers saved, saved on a release", async () => {
    const { preview, events, answer: next } = followed();
    await preview.refresh("changed");
    next(JSON.stringify({ revision: 1, kind: "saved" }));
    // A saved answer to a change notice is a save landing before its release: no end yet.
    await preview.refresh("changed");
    expect(events.filter(([kind]) => kind === "ended")).toEqual([]);
    await preview.refresh("invalidated");
    expect(events.at(-1)).toEqual(["ended", false]);
    preview.released();
    expect(events.at(-1)).toEqual(["ended", true]);
    // A release's follow reaches the follower with the end.
    const follow = {
      callId: CALL,
      focus: { kind: "route", address: "/team", path: "src/routes/team.tsx" },
    } as const;
    preview.released(follow);
    expect(events.at(-1)).toEqual(["ended", true, follow]);
    preview.dispose();
  });

  it("refuses a malformed focus", async () => {
    const { preview, events, refused, answer: next } = followed();
    next(answer({ kind: "route", address: "contacts", path: "src/routes/contacts.tsx" }));
    await preview.refresh("changed");
    const path = "src/routes/index.tsx";
    for (const site of [{ component: "Home", ids: [] }, { component: "Home", ids: ["root"] }, {}]) {
      next(answer({ kind: "route", address: "/", path, site }));
      await preview.refresh("changed");
    }
    expect(events).toEqual([]);
    expect(refused).toEqual(Array(4).fill(expect.any(TypeError)));
    next(answer({ kind: "route", address: "/", path, site: { component: "Home", ids: ["s3"] } }));
    await preview.refresh("changed");
    expect(events).toEqual([
      [
        "painted",
        CALL,
        { kind: "route", address: "/", path, site: { component: "Home", ids: ["s3"] } },
      ],
    ]);
    preview.dispose();
  });
});

describe("stream indicator", () => {
  const CALL = `ati1_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const ROUTE = {
    kind: "route",
    address: "/",
    path: "src/routes/index.tsx",
    site: { component: "Home", ids: ["s2", "s0"] },
  };
  const answer = (focus?: unknown) =>
    JSON.stringify({
      revision: 1,
      kind: "preview",
      ...(focus === undefined ? {} : { focus }),
      successor: { binding: { kind: "preview", callId: CALL } },
    });
  function indicated(
    targets: (focus: unknown) => { element: Element; label: string; site: boolean } | undefined,
    scrolls?: () => boolean,
  ) {
    let body = answer(ROUTE);
    const calls: unknown[][] = [];
    const preview = createPreviewController({
      fetch: (async () => new Response(body)) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      ...(scrolls === undefined
        ? {}
        : { follow: { painted: () => undefined, ended: () => undefined, scrolls } }),
      indicator: {
        target: (focus) => {
          calls.push(["target", focus]);
          return targets(focus);
        },
        point: (element, label, scroll) => calls.push(["point", element, label, scroll]),
        rest: () => calls.push(["rest"]),
      },
    });
    const unbind = preview.bindLibrary({
      installedClientImagePort: { current: () => ({ installation: { _$clientStore: {} } }) },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => true,
      revertClientPreview: () => undefined,
    });
    return {
      preview,
      calls,
      unbind,
      answer: (next: string) => {
        body = next;
      },
    };
  }
  const element = { tagName: "H1" } as unknown as Element;

  it("points at each installed candidate's target, with its site, and rests where there is none", async () => {
    let target: { element: Element; label: string; site: boolean } | undefined = {
      element,
      label: "Writing Home · src/routes/index.tsx",
      site: true,
    };
    const { preview, calls, answer: next } = indicated(() => target);
    await preview.refresh("changed");
    expect(calls).toEqual([
      ["target", ROUTE],
      ["point", element, "Writing Home · src/routes/index.tsx", undefined],
    ]);
    // A focus this page shows nothing of.
    target = undefined;
    await preview.refresh("changed");
    expect(calls.slice(2)).toEqual([["target", ROUTE], ["rest"]]);
    // A step whose file has no component asks for no target.
    next(answer());
    await preview.refresh("changed");
    expect(calls.slice(4)).toEqual([["rest"]]);
    preview.dispose();
  });

  it("scrolls the target into view only while the follower scrolls for the candidate's call, as a site's element or the file's first", async () => {
    const target = { element, label: "Writing Home · src/routes/index.tsx", site: true };
    let scrolling = true;
    const {
      preview,
      calls,
      answer: next,
    } = indicated(
      () => target,
      () => scrolling,
    );
    const scrolled = () => calls.filter(([kind]) => kind === "point").map((call) => call[3]);
    await preview.refresh("changed");
    scrolling = false;
    await preview.refresh("changed");
    // A candidate with no call is no call the follower was told of.
    scrolling = true;
    next(JSON.stringify({ revision: 1, kind: "preview", focus: ROUTE, successor: {} }));
    await preview.refresh("changed");
    // The focus file's first element, standing in for a site's.
    next(answer(ROUTE));
    target.site = false;
    await preview.refresh("changed");
    expect(scrolled()).toEqual(["site", undefined, undefined, "element"]);
    preview.dispose();
  });

  it("rests at every end: an invalidation, a release, a saved answer, the last library's unbind", async () => {
    const target = { element, label: "Writing Home · src/routes/index.tsx", site: true };
    const { preview, calls, answer: next, unbind } = indicated(() => target);
    await preview.refresh("changed");
    calls.length = 0;
    preview.invalidate();
    expect(calls).toEqual([["rest"]]);
    await preview.refresh("changed");
    calls.length = 0;
    preview.released();
    expect(calls).toEqual([["rest"]]);
    await preview.refresh("changed");
    calls.length = 0;
    next(JSON.stringify({ revision: 1, kind: "saved" }));
    await preview.refresh("changed");
    expect(calls).toEqual([["rest"]]);
    next(answer(ROUTE));
    await preview.refresh("changed");
    calls.length = 0;
    unbind();
    expect(calls).toEqual([["rest"]]);
    preview.dispose();
  });

  it("hands the follower the installing library's overlay mount, bound to its installation; an overlaid focus is neither held open nor pointed at", async () => {
    const focus = {
      kind: "component",
      path: "src/card.tsx",
      routes: [],
      slot: "src/card.tsx#Card",
      name: "Card",
      props: { rows: [], onPick: { $karst: "fn" } },
      site: { component: "Card", ids: ["s1"] },
    };
    const installation = { _$clientStore: {} };
    const mounted: unknown[][] = [];
    const painted: Parameters<PreviewFollowV1["painted"]>[] = [];
    const calls: unknown[][] = [];
    let overlaid = false;
    const library = {
      installedClientImagePort: { current: () => ({ installation }) },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => true,
      revertClientPreview: () => undefined,
    };
    const preview = createPreviewController({
      fetch: (async () => new Response(answer(focus))) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      follow: {
        painted: (...args) => painted.push(args),
        ended: () => undefined,
        overlaid: () => overlaid,
      },
      indicator: {
        target: (target) => {
          calls.push(["target", target]);
          return undefined;
        },
        point: () => calls.push(["point"]),
        rest: () => calls.push(["rest"]),
      },
      reveal: {
        release: () => undefined,
        reverted: () => undefined,
        painted: (callId, held) => calls.push(["reveal", callId, held]),
      },
    });
    // A library released before the overlay has no mount.
    const unbind = preview.bindLibrary(library);
    await preview.refresh("changed");
    expect(painted[0]).toEqual([CALL, focus, undefined]);
    expect(calls).toEqual([["reveal", CALL, focus], ["target", focus], ["rest"]]);
    unbind();
    const dispose = (): void => undefined;
    preview.bindLibrary({
      ...library,
      mountPreviewOverlay: (...args: unknown[]) => {
        mounted.push(args);
        return dispose;
      },
    });
    overlaid = true;
    calls.length = 0;
    await preview.refresh("changed");
    const request = {
      slot: "src/card.tsx#Card",
      props: {},
      into: {} as Element,
      closed: () => undefined,
    };
    expect(painted[1]![2]!(request)).toBe(dispose);
    expect(mounted).toEqual([[installation, request]]);
    // The overlay shows the focus: the page under it holds nothing and the indicator rests.
    expect(calls).toEqual([["reveal", CALL, undefined], ["rest"]]);
    preview.dispose();
  });

  it("admits a component focus's chosen export and props, and refuses a slot that is not that export's", () => {
    const focus = { kind: "component", path: "src/card.tsx", routes: [] };
    const chosen = { ...focus, slot: "src/card.tsx#Card", name: "Card" };
    expect(ownPreviewFocusV1(focus)).toEqual(focus);
    expect(ownPreviewFocusV1(chosen)).toEqual(chosen);
    expect(ownPreviewFocusV1({ ...chosen, props: {} })).toEqual({ ...chosen, props: {} });
    for (const malformed of [
      { ...focus, slot: "src/card.tsx#Card" },
      { ...focus, name: "Card" },
      { ...focus, props: {} },
      { ...chosen, slot: "src/other.tsx#Card" },
      { ...chosen, props: [] },
      { ...chosen, props: null },
      { ...chosen, extra: 1 },
    ])
      expect(() => ownPreviewFocusV1(malformed), JSON.stringify(malformed)).toThrow(TypeError);
  });

  it("decodes empty props: a function tag is a function that returns nothing, at any depth", () => {
    const props = previewPropsOfV1({
      rows: [],
      title: "",
      selection: { kind: "contacts", onPick: { $karst: "fn" } },
      pair: [0, { $karst: "fn" }],
      // Not the tag: another key beside it.
      tagged: { $karst: "fn", more: 1 },
      nothing: null,
    }) as {
      selection: { kind: string; onPick: (...args: unknown[]) => unknown };
      pair: [number, () => unknown];
      [key: string]: unknown;
    };
    expect(props.rows).toEqual([]);
    expect(props.selection.kind).toBe("contacts");
    expect(props.selection.onPick(1, 2)).toBeUndefined();
    expect(props.pair[1]()).toBeUndefined();
    expect(props.tagged).toEqual({ $karst: "fn", more: 1 });
    expect(props.nothing).toBeNull();
  });
});

describe("preview declines and refusals", () => {
  it("reverts without a refusal when the running instance cannot take the candidate in place", async () => {
    const refused: unknown[] = [],
      statuses: string[] = [],
      changes: unknown[] = [];
    let reverts = 0;
    const preview = createPreviewController({
      fetch: (async () =>
        new Response(
          JSON.stringify({ revision: 1, kind: "preview", successor: {} }),
        )) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      refused: (error) => {
        refused.push(error);
      },
      status: (status) => {
        statuses.push(status);
      },
      change: (change) => {
        changes.push(change);
      },
    });
    preview.bindLibrary({
      installedClientImagePort: {
        current: () => ({ installation: { _$clientStore: {} } }),
      },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => false,
      revertClientPreview: () => {
        reverts++;
      },
    });
    try {
      await preview.refresh("changed");
      expect(refused).toEqual([]);
      expect(reverts).toBe(1);
      expect(statuses).toEqual(["saved"]);
      expect(changes).toEqual([{ phase: "begin" }, { phase: "end", committed: false }]);
    } finally {
      preview.dispose();
    }
  });

  it("says the page is saved again when the last library's unbind reverts a shown step", async () => {
    const statuses: string[] = [];
    let reverts = 0;
    const preview = createPreviewController({
      fetch: (async () =>
        new Response(
          JSON.stringify({ revision: 1, kind: "preview", successor: {} }),
        )) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      status: (status) => {
        statuses.push(status);
      },
    });
    const library = {
      installedClientImagePort: { current: () => ({ installation: { _$clientStore: {} } }) },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => true,
      revertClientPreview: () => {
        reverts++;
      },
    };
    const first = preview.bindLibrary(library);
    const second = preview.bindLibrary(library);
    try {
      await preview.refresh("changed");
      expect(statuses).toEqual(["streaming/unsaved"]);
      // Another binding of the same library still holds the step.
      second();
      expect(statuses).toEqual(["streaming/unsaved"]);
      first();
      expect(reverts).toBe(1);
      expect(statuses).toEqual(["streaming/unsaved", "saved"]);
    } finally {
      preview.dispose();
    }
  });

  it("stops delivery when reverting the installed preview owner fails", async () => {
    const failures: unknown[] = [];
    const failure = new Error("native transaction rollback failed");
    const preview = createPreviewController({
      fetch: (async () => {
        throw new Error("no release is installed, so nothing is fetched");
      }) as typeof fetch,
      browserClientId: "client",
      installed: () => undefined,
      eligible: () => true,
      stopped: (error) => {
        failures.push(error);
      },
    });
    preview.bindLibrary({
      installedClientImagePort: {
        current: () => ({ installation: { _$clientStore: {} } }),
      },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => true,
      revertClientPreview: () => {
        throw failure;
      },
    });
    try {
      await preview.refresh();
      expect(failures).toEqual([failure]);
    } finally {
      preview.dispose();
    }
  });

  it("reports the installed library's coded refusal with its own code and repair", () => {
    const coded = Object.assign(
      new Error(
        "KST_INTERPRETED_CLIENT_UPDATE_REFUSED: preview update refused (update-in-progress)",
      ),
      {
        code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED",
        fault: "system",
        repairId: "report-system-fault",
        params: { reason: "update-in-progress" },
      },
    );
    expect(previewRefusalDiagnosticV1(coded)).toEqual({
      code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED",
      fault: "system",
      repairId: "report-system-fault",
      message: coded.message,
      params: { reason: "update-in-progress" },
    });
    expect(previewRefusalDiagnosticV1(new TypeError("no owner"))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: "no owner",
      params: { reason: "preview-qualification" },
    });
  });
});

describe("preview libraries", () => {
  const hashOf = (text: string) => hashCanonicalId("b3:", new TextEncoder().encode(text));
  const ref = (text: string) => ({ url: clientModuleUrl(hashOf(text)), hash: hashOf(text) });
  const link = ref("link");
  const root = { ...ref("root"), specifier: "karst/catalog", installedLibraryId: hashOf("id") };
  const libraries = {
    binding: { partition: hashOf("partition") },
    link,
    modules: [link, root]
      .sort((a, b) => (a.url < b.url ? -1 : 1))
      .map(({ url, hash }) => ({ url, hash })),
    roots: [root],
  };
  const candidate = JSON.stringify({
    revision: 1,
    kind: "preview",
    carried: { libraries },
    successor: {},
  });

  /** A page whose library load fails with `failure`; the preview route answers `answers` (a body or a status) in turn. */
  function loading(
    failure: Error | undefined,
    answers: (string | number)[],
    libraryLoads?: (binding: unknown) => boolean,
  ) {
    const refused: unknown[] = [];
    const installed: unknown[] = [];
    const loads: unknown[] = [];
    let reverts = 0;
    const preview = createPreviewController({
      ...(libraryLoads === undefined ? {} : { libraryLoads }),
      fetch: (async () => {
        const next = answers.shift();
        return typeof next === "number" ? new Response(null, { status: next }) : new Response(next);
      }) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      refused: (error) => {
        refused.push(error);
      },
    });
    preview.bindLibrary({
      installedClientImagePort: {
        current: () => ({ installation: { _$clientStore: {} } }),
      },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: (
        _store: unknown,
        _message: unknown,
        _carried: unknown,
        namespaces: unknown,
      ) => {
        installed.push(namespaces);
        return true;
      },
      revertClientPreview: () => {
        reverts++;
      },
      prepareProgramLibraries: async (closure: unknown) => {
        loads.push(closure);
        if (failure !== undefined) throw failure;
        return new Map([
          ["karst/catalog", { installedLibraryId: root.installedLibraryId, namespace: { ok: 1 } }],
        ]);
      },
    });
    return { preview, refused, installed, loads, reverts: () => reverts };
  }

  it("holds a link this document cannot load in place: no load, no refusal, the last paint kept", async () => {
    // The page evaluated another extension (an earlier preview's), which the delivery cannot see.
    const asked: unknown[] = [];
    const page = loading(undefined, [candidate], (binding) => {
      asked.push(binding);
      return false;
    });
    // A changed candidate keeps the display while fetched: any revert would be the hold's.
    await page.preview.refresh("changed");
    expect(asked).toEqual([libraries.binding]);
    expect(page.loads).toEqual([]);
    expect(page.refused).toEqual([]);
    expect(page.installed).toEqual([]);
    expect(page.reverts()).toBe(0);
    page.preview.dispose();
  });

  it("installs the candidate with the namespaces its carried link loaded", async () => {
    const page = loading(undefined, [candidate]);
    await page.preview.refresh();
    expect(page.refused).toEqual([]);
    expect(page.installed).toEqual([new Map([[root.installedLibraryId, { ok: 1 }]])]);
    page.preview.dispose();
  });

  it("a load failing after the preview left reverts quietly; one whose link still stands refuses", async () => {
    // A release or cancel drops the served modules without a notice: the load sees HTTP 404.
    const missing = new Error(`library module ${root.url} failed with HTTP 404`);
    for (const after of [JSON.stringify({ revision: 1, kind: "saved" }), 409]) {
      const left = loading(missing, [candidate, after]);
      await left.preview.refresh();
      expect(left.refused).toEqual([]);
      expect(left.installed).toEqual([]);
      expect(left.reverts()).toBeGreaterThan(0);
      left.preview.dispose();
    }
    const stands = loading(missing, [candidate, candidate]);
    await stands.preview.refresh();
    expect(stands.refused).toEqual([missing]);
    expect(stands.installed).toEqual([]);
    stands.preview.dispose();
  });
});

describe("preview stylesheet", () => {
  const id = (fill: string) => `b3:${fill.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const KST_STYLE_ACTIVATION_FAILED = Object.freeze({
    code: "KST_STYLE_ACTIVATION_FAILED" as const,
    fault: "system" as const,
    reason: "cssom-apply-failure" as const,
    message: "project document host could not be established: adoption refused",
  });
  /**
   * A controller over one library and a document whose sheets are Helm's and the release's; the
   * port adopts a preview sheet in place of the release's and restores the exact snapshot.
   */
  function styled(adopt?: PreviewStylePortV1["adopt"]) {
    const events: string[] = [];
    const fetched: string[] = [];
    const refused: unknown[] = [];
    const stopped: unknown[] = [];
    const helm = { sheet: "helm" };
    const releaseSheet = { sheet: "release" };
    const initial: readonly object[] = [helm, releaseSheet];
    let sheets = initial;
    let open: { readonly snapshot: readonly object[]; readonly sheet: object } | undefined;
    let answer: Record<string, unknown> = {};
    let styleAnswer: ((asked: string) => Response | undefined) | undefined;
    const port: PreviewStylePortV1 = {
      async parse(css) {
        events.push(`parse ${css}`);
        return { css };
      },
      adopted: () => open?.sheet,
      adopt(cssContentId, sheet) {
        const refusal = adopt?.(cssContentId, sheet);
        if (refusal !== undefined) return refusal;
        if (open !== undefined) throw new Error("an adoption is open");
        events.push(`adopt ${cssContentId.slice(3, 4)}`);
        open = { snapshot: sheets, sheet };
        sheets = [...sheets.filter((row) => row !== releaseSheet), sheet];
        return { ok: true };
      },
      rollback() {
        if (open !== undefined) {
          events.push("rollback");
          sheets = open.snapshot;
          open = undefined;
        }
        return { ok: true };
      },
    };
    const preview = createPreviewController({
      fetch: (async (url: string, init?: RequestInit) => {
        if (url === PREVIEW_STYLE_PATH_V1) {
          const asked = new Headers(init?.headers).get(PREVIEW_STYLE_HEADER_V1)!;
          fetched.push(asked);
          return styleAnswer?.(asked) ?? new Response(`css-${asked.slice(3, 4)}`);
        }
        return new Response(JSON.stringify(answer));
      }) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        stopped.push(error);
      },
      refused: (error) => {
        refused.push(error);
      },
      style: port,
    });
    preview.bindLibrary({
      installedClientImagePort: {
        current: () => ({ installation: { _$clientStore: {} } }),
      },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: (_store: unknown, message: { label: string }) => {
        // The candidate's DOM is made under the sheet adopted for it.
        events.push(`install ${message.label} under ${open === undefined ? "release" : "preview"}`);
        return true;
      },
      revertClientPreview: () => {
        events.push("revert");
      },
    });
    return {
      preview,
      events,
      fetched,
      refused,
      stopped,
      initial,
      sheets: () => sheets,
      /** Answer the style route with `respond` instead, where it returns a response. */
      styleAnswers(respond: (asked: string) => Response | undefined) {
        styleAnswer = respond;
      },
      answer(label: string, style?: string) {
        answer = {
          revision: 1,
          kind: "preview",
          ...(style === undefined ? {} : { style: { cssContentId: id(style) } }),
          successor: { label },
        };
      },
    };
  }

  it("a preview with a style adopts it before installing the successor and a revert restores the exact sheets", async () => {
    const page = styled();
    try {
      page.answer("n", "a");
      await page.preview.refresh("changed");
      expect(page.events).toEqual(["parse css-a", "adopt a", "install n under preview"]);
      expect(page.sheets()).toEqual([{ sheet: "helm" }, { css: "css-a" }]);
      page.preview.invalidate();
      // The interpreter first, then the sheets, in one task.
      expect(page.events.slice(3)).toEqual(["revert", "rollback"]);
      expect(page.sheets()).toBe(page.initial);
      expect(page.refused).toEqual([]);
    } finally {
      page.preview.dispose();
    }
  });

  it("an equal style id fetches nothing; another replaces the open sheet; none restores the release's", async () => {
    const page = styled();
    try {
      page.answer("n", "a");
      await page.preview.refresh("changed");
      page.answer("n1", "a");
      await page.preview.refresh("changed");
      expect(page.fetched).toEqual([id("a")]);
      expect(page.events).toEqual([
        "parse css-a",
        "adopt a",
        "install n under preview",
        "install n1 under preview",
      ]);
      page.answer("n2", "b");
      await page.preview.refresh("changed");
      expect(page.events.slice(4)).toEqual([
        "parse css-b",
        "rollback",
        "adopt b",
        "install n2 under preview",
      ]);
      // A prefix that removes the class the open one added: the release's sheet again.
      page.answer("n3");
      await page.preview.refresh("changed");
      expect(page.events.slice(8)).toEqual(["rollback", "install n3 under release"]);
      expect(page.sheets()).toBe(page.initial);
      expect(page.fetched).toEqual([id("a"), id("b")]);
    } finally {
      page.preview.dispose();
    }
  });

  it("a style miss for a superseded refresh leaves the newer one's display; a current miss or an oversized sheet reverts", async () => {
    const page = styled();
    try {
      page.answer("n", "a");
      await page.preview.refresh("changed");
      // While `b`'s bytes are fetched, a newer prefix (style `a` again) supersedes it; the
      // gateway has already replaced `b`, so its fetch misses.
      let newer: Promise<void> | undefined;
      page.answer("n1", "b");
      page.styleAnswers(() => {
        page.answer("n2", "a");
        newer = page.preview.refresh("changed");
        return new Response("", { status: 404 });
      });
      await page.preview.refresh("changed");
      await newer;
      expect(page.events).toEqual([
        "parse css-a",
        "adopt a",
        "install n under preview",
        "install n2 under preview",
      ]);
      expect(page.refused).toEqual([]);
      // A current miss shows the saved page.
      page.styleAnswers(() => new Response("", { status: 404 }));
      page.answer("n3", "c");
      await page.preview.refresh("changed");
      expect(page.events.slice(4)).toEqual(["revert", "rollback"]);
      expect(page.sheets()).toBe(page.initial);
      expect(page.refused).toEqual([]);
      // Bytes past the bound refuse the preview before any parse.
      page.styleAnswers(() => new Response(new Uint8Array(PREVIEW_STYLE_MAX_BYTES + 1)));
      page.answer("n4", "d");
      await page.preview.refresh("changed");
      expect(page.events.slice(6)).toEqual(["revert"]);
      expect(page.refused).toEqual([new RangeError("preview stylesheet exceeds its bound")]);
    } finally {
      page.preview.dispose();
    }
  });

  it("a failed adoption refuses the preview and installs nothing", async () => {
    const page = styled(() => ({
      ok: false,
      diagnostic: KST_STYLE_ACTIVATION_FAILED,
      predecessorIntact: true,
    }));
    try {
      page.answer("n", "a");
      await page.preview.refresh("changed");
      expect(page.events).toEqual(["parse css-a", "revert"]);
      expect(page.sheets()).toBe(page.initial);
      expect(page.stopped).toEqual([]);
      expect(page.refused.map(previewRefusalDiagnosticV1)).toEqual([
        {
          code: "KST_STYLE_ACTIVATION_FAILED",
          fault: "system",
          repairId: "report-system-fault",
          message: KST_STYLE_ACTIVATION_FAILED.message,
          params: { reason: "cssom-apply-failure" },
        },
      ]);
    } finally {
      page.preview.dispose();
    }
    // Sheets it could not restore stop the page instead.
    const broken = styled(() => ({
      ok: false,
      diagnostic: KST_STYLE_ACTIVATION_FAILED,
      predecessorIntact: false,
    }));
    try {
      broken.answer("n", "a");
      await broken.preview.refresh("changed");
      expect(broken.events).toEqual(["parse css-a"]);
      expect(broken.refused).toEqual([]);
      expect(broken.stopped).toHaveLength(1);
    } finally {
      broken.preview.dispose();
    }
  });
});

describe("reveal", () => {
  const CALL = `ati1_b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const path = "src/routes/index.tsx";
  const focus = (site: unknown) => ({ kind: "route", address: "/", path, site });
  const HELD = focus({ component: "Home", ids: ["s5", "s4", "s1"], reveal: ["s4"] });
  const answer = (focused?: unknown) =>
    JSON.stringify({
      revision: 1,
      kind: "preview",
      ...(focused === undefined ? {} : { focus: focused }),
      successor: { binding: { kind: "preview", callId: CALL } },
    });
  function revealed() {
    let body = answer(HELD);
    const paint = { status: 200, install: (): boolean => true };
    const calls: unknown[][] = [];
    const refused: unknown[] = [];
    const preview = createPreviewController({
      fetch: (async () => new Response(body, { status: paint.status })) as typeof fetch,
      browserClientId: "client",
      installed: () => release,
      eligible: () => true,
      stopped: (error) => {
        throw error;
      },
      refused: (error) => refused.push(error),
      follow: {
        painted: (callId) => calls.push(["follow", callId]),
        ended: () => undefined,
      },
      indicator: {
        target: () => {
          calls.push(["target"]);
          return undefined;
        },
        point: () => undefined,
        rest: () => undefined,
      },
      reveal: {
        release: () => calls.push(["release"]),
        reverted: () => calls.push(["reverted"]),
        painted: (callId, focused) => calls.push(["painted", callId, focused]),
      },
    });
    preview.bindLibrary({
      installedClientImagePort: { current: () => ({ installation: { _$clientStore: {} } }) },
      interpretedRecordOf: () => null,
      previewInterpretedSuccessor: () => {
        calls.push(["install"]);
        return paint.install();
      },
      revertClientPreview: () => {
        calls.push(["revert"]);
      },
    });
    return {
      preview,
      calls,
      refused,
      paint,
      answer: (next: string) => {
        body = next;
      },
    };
  }

  it("releases before each install, then tells the reveal the focus after the follower and before the indicator", async () => {
    const { preview, calls, answer: next } = revealed();
    await preview.refresh("changed");
    expect(calls).toEqual([
      ["release"],
      ["install"],
      ["follow", CALL],
      ["painted", CALL, HELD],
      ["target"],
    ]);
    calls.length = 0;
    // A step whose file has no component is told too: what was held is released.
    next(answer());
    await preview.refresh("changed");
    expect(calls).toEqual([
      ["release"],
      ["install"],
      ["follow", CALL],
      ["painted", CALL, undefined],
    ]);
    preview.dispose();
  });

  it("tells the reveal before every revert: an invalidation, a release, a saved answer", async () => {
    const { preview, calls, answer: next } = revealed();
    await preview.refresh("changed");
    calls.length = 0;
    preview.invalidate();
    expect(calls).toEqual([["reverted"], ["revert"]]);
    await preview.refresh("changed");
    calls.length = 0;
    preview.released();
    expect(calls).toEqual([["reverted"], ["revert"]]);
    await preview.refresh("changed");
    calls.length = 0;
    next(JSON.stringify({ revision: 1, kind: "saved" }));
    await preview.refresh("changed");
    expect(calls).toEqual([["reverted"], ["revert"]]);
    preview.dispose();
  });

  it("tells the reveal of the revert a refused paint makes, which no end of the preview follows", async () => {
    const { preview, calls, refused, paint } = revealed();
    const painted = async (): Promise<void> => {
      Object.assign(paint, { status: 200, install: () => true });
      await preview.refresh("changed");
      expect(calls.at(-2)).toEqual(["painted", CALL, HELD]);
      calls.length = 0;
    };
    // The preview answer is not ok.
    await painted();
    paint.status = 500;
    await preview.refresh("changed");
    expect(calls).toEqual([["reverted"], ["revert"]]);
    // The running instance cannot take the candidate in place.
    await painted();
    paint.install = () => false;
    await preview.refresh("changed");
    expect(calls).toEqual([["release"], ["install"], ["reverted"], ["revert"]]);
    // The candidate throws while it installs.
    await painted();
    paint.install = () => {
      throw new TypeError("candidate failed");
    };
    await preview.refresh("changed");
    expect(calls).toEqual([["release"], ["install"], ["reverted"], ["revert"]]);
    expect(refused).toEqual([expect.any(TypeError)]);
    preview.dispose();
  });

  it("admits `reveal` only as distinct members of the site's ids", async () => {
    const { preview, calls, refused, answer: next } = revealed();
    for (const site of [
      { component: "Home", ids: ["s4"], reveal: [] },
      { component: "Home", ids: ["s4"], reveal: ["s9"] },
      { component: "Home", ids: ["s4"], reveal: ["s4", "s4"] },
      { component: "Home", ids: ["s4"], reveal: "s4" },
      { component: "Home", ids: ["s4"], reveal: ["s4"], extra: true },
    ]) {
      next(answer(focus(site)));
      await preview.refresh("changed");
    }
    expect(refused).toEqual(Array(5).fill(expect.any(TypeError)));
    expect(calls.filter(([kind]) => kind === "install" || kind === "painted")).toEqual([]);
    const nested = focus({ component: "Home", ids: ["s9", "s7", "s4"], reveal: ["s7", "s4"] });
    next(answer(nested));
    await preview.refresh("changed");
    expect(calls.at(-2)).toEqual(["painted", CALL, nested]);
    preview.dispose();
  });
});
